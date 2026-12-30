import { BadRequestException } from '@nestjs/common';
import { formatPlain } from '../money';
import { withoutHighlight } from './highlight';
import { computeInvoiceAmounts, type InvoiceDiscount } from './invoice-math';
import type { InvoiceShape } from './invoices.service';

/**
 * Gemeinsamer Inhalt für ZUGFeRD (Factur-X EN16931) und XRechnung (CII).
 * Beide Writer serialisieren dieselben Beträge, Rabatte, Texte und
 * Zahlungsangaben; die Rechenbasis ist `computeInvoiceAmounts`, also
 * dieselbe wie bei PDF, Buchung und Entwurfssummen.
 */
export type XmlInvoiceFormat = 'zugferd' | 'xrechnung';

/** All amounts are SCALE4 minor units rounded to cents. */
export interface XmlAllowance {
  amount: number;
  reason: string;
  /** BT-138 / BT-94, two or four decimals as stored. */
  percent: string | null;
  /** BT-137 / BT-93. */
  base: number | null;
}

export interface XmlLine {
  /** BT-153 */
  name: string;
  /** BT-154 */
  description: string | null;
  /** BT-131: quantity × price − line allowance (before document allowances). */
  lineNet: number;
  /** BG-27 */
  allowance: XmlAllowance | null;
  rate: number;
}

export interface XmlDocumentAllowance {
  rate: number;
  amount: number;
  reason: string;
}

export interface XmlContent {
  lines: XmlLine[];
  /** BG-20 je Steuersatz (BT-95/BT-96). */
  documentAllowances: XmlDocumentAllowance[];
  /** BG-23 */
  groups: { rate: number; net: number; tax: number }[];
  /** BT-106 */
  lineTotal: number;
  /** BT-107 */
  allowanceTotal: number;
  /** BT-109 */
  taxBasisTotal: number;
  /** BT-110 */
  taxTotal: number;
  /** BT-112 */
  grandTotal: number;
  /** BT-22, in Lesereihenfolge. */
  notes: string[];
  /** BT-81 (UNTDID 4461). */
  paymentMeansCode: '58' | '10';
  /** BT-20 ohne Fälligkeitsdatum; leer, wenn nichts anzugeben ist. */
  termsText: string;
  /** BT-41 */
  contactPerson: string | null;
  /** BT-19 */
  accountingReference: string | null;
}

/**
 * Direct debit (59) is not mapped: the model has no mandate reference (BT-89)
 * and no creditor ID (BT-90). assertEditorFinalization keeps it PDF-only.
 */
const PAYMENT_MEANS: Record<string, '58' | '10'> = {
  bank_transfer: '58',
  cash: '10',
};

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** Human-readable number in the invoice language (en: 2.5, de: 2,5). */
function localNumber(value: string, english: boolean): string {
  return Number(value).toLocaleString(english ? 'en-GB' : 'de-DE', {
    maximumFractionDigits: 4,
  });
}

function discountReason(
  label: string,
  discount: InvoiceDiscount | null | undefined,
  english: boolean,
): string {
  return discount?.kind === 'percent'
    ? `${label} ${localNumber(discount.value, english)} %`
    : label;
}

/** XRechnung BR-DE-18 only allows two decimals; never round a legal condition. */
function skontoPercent(percent: string): string {
  const [integer, fraction = ''] = percent.split('.');
  if (fraction.replace(/0+$/, '').length > 2)
    throw new BadRequestException({
      error: 'xrechnung_cash_discount_precision',
    });
  return `${Number(integer)}.${fraction.padEnd(2, '0').slice(0, 2)}`;
}

export function xmlInvoiceContent(
  invoice: InvoiceShape,
  format: XmlInvoiceFormat,
  inconsistentError: string,
): XmlContent {
  const settings = invoice.document_settings ?? null;
  const english = settings?.language === 'en';
  const discount = settings?.discount ?? null;
  const amounts = computeInvoiceAmounts(invoice.items, discount);
  // Never serialize stale draft totals as an original.
  if (
    amounts.net_total !== invoice.net_total ||
    amounts.tax_total !== invoice.tax_total ||
    amounts.gross_total !== invoice.gross_total ||
    amounts.lines.some(
      (line, index) =>
        invoice.items[index].line_net != null &&
        line.line_net !== invoice.items[index].line_net,
    )
  )
    throw new BadRequestException({ error: inconsistentError });

  const lines: XmlLine[] = invoice.items.map((item, index) => {
    const line = amounts.lines[index];
    const title = text(item.name);
    const description = text(item.description);
    const name = title ?? description;
    if (!name) throw new BadRequestException({ error: 'missing_item_name' });
    return {
      name: title ?? item.description,
      description:
        title && description && description !== title ? item.description : null,
      lineNet: line.base_net - line.discount_amount,
      allowance: item.discount
        ? {
            amount: line.discount_amount,
            reason: discountReason(
              english ? 'Discount' : 'Rabatt',
              item.discount,
              english,
            ),
            percent:
              item.discount.kind === 'percent' ? item.discount.value : null,
            base: item.discount.kind === 'percent' ? line.base_net : null,
          }
        : null,
      rate: Number(item.tax_rate),
    };
  });

  const byRate = new Map<number, number>();
  invoice.items.forEach((item, index) => {
    const rate = Number(item.tax_rate);
    byRate.set(
      rate,
      (byRate.get(rate) ?? 0) + amounts.lines[index].document_discount_amount,
    );
  });
  const documentAllowances: XmlDocumentAllowance[] = discount
    ? [...byRate.entries()]
        .filter(([, amount]) => amount !== 0)
        .sort((a, b) => a[0] - b[0])
        .map(([rate, amount]) => ({
          rate,
          amount,
          reason: discountReason(
            english ? 'Invoice discount' : 'Gesamtrabatt',
            discount,
            english,
          ),
        }))
    : [];
  const lineTotal = lines.reduce((sum, line) => sum + line.lineNet, 0);
  const allowanceTotal = documentAllowances.reduce(
    (sum, allowance) => sum + allowance.amount,
    0,
  );
  if (lineTotal - allowanceTotal !== amounts.net_total)
    throw new BadRequestException({ error: inconsistentError });

  const notes: string[] = [];
  const subject = text(settings?.subject);
  if (subject) notes.push(`${english ? 'Subject' : 'Betreff'}: ${subject}`);
  for (const value of [
    settings?.header_text,
    invoice.notes,
    settings?.footer_text,
  ]) {
    const note = text(value);
    if (note) notes.push(withoutHighlight(note));
  }

  // A cancellation/correction (TypeCode 381) never announces a debit or a
  // cash discount of the original. Money flows back by credit transfer.
  const correction = Boolean(invoice.correction_of);
  const method = settings?.payment_method ?? 'bank_transfer';
  const paymentMeansCode =
    correction && method === 'direct_debit' ? '58' : PAYMENT_MEANS[method];
  if (!paymentMeansCode)
    throw new BadRequestException({
      error: 'unsupported_invoice_payment_method',
    });

  const terms: string[] = [];
  const termsText = text(
    invoice.payment_terms && typeof invoice.payment_terms === 'object'
      ? (invoice.payment_terms as { text?: unknown }).text
      : null,
  );
  if (termsText) terms.push(termsText);
  const cash = correction ? null : (settings?.cash_discount ?? null);
  if (cash) {
    if (format === 'xrechnung')
      // BR-DE-18: structured line with a decimal point, then a line break.
      terms.push(
        `#SKONTO#TAGE=${cash.days}#PROZENT=${skontoPercent(cash.percent)}#\n`,
      );
    else
      terms.push(
        english
          ? `For payment within ${cash.days} days of the invoice date: ${localNumber(cash.percent, true)} % early payment discount.`
          : `Bei Zahlung innerhalb von ${cash.days} Tagen ab Rechnungsdatum: ${localNumber(cash.percent, false)} % Skonto.`,
      );
  }

  return {
    lines,
    documentAllowances,
    groups: amounts.groups.map((group) => ({
      rate: group.rate,
      net: group.net,
      tax: group.tax,
    })),
    lineTotal,
    allowanceTotal,
    taxBasisTotal: amounts.net_total,
    taxTotal: amounts.tax_total,
    grandTotal: amounts.gross_total,
    notes,
    paymentMeansCode,
    termsText: terms.join('\n'),
    contactPerson: text(settings?.contact_person),
    accountingReference: text(settings?.cost_center),
  };
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** CII BG-27 line allowance (ram:SpecifiedTradeAllowanceCharge in line settlement). */
export function lineAllowanceXml(allowance: XmlAllowance | null): string {
  if (!allowance) return '';
  const percent =
    allowance.percent !== null && allowance.base !== null
      ? `<ram:CalculationPercent>${allowance.percent}</ram:CalculationPercent><ram:BasisAmount>${formatPlain(allowance.base)}</ram:BasisAmount>`
      : '';
  return `<ram:SpecifiedTradeAllowanceCharge><ram:ChargeIndicator><udt:Indicator>false</udt:Indicator></ram:ChargeIndicator>${percent}<ram:ActualAmount>${formatPlain(allowance.amount)}</ram:ActualAmount><ram:ReasonCode>95</ram:ReasonCode><ram:Reason>${escapeXml(allowance.reason)}</ram:Reason></ram:SpecifiedTradeAllowanceCharge>`;
}

/** CII BT-19 (ram:ReceivableSpecifiedTradeAccountingAccount, last in header settlement). */
export function accountingReferenceXml(reference: string | null): string {
  return reference
    ? `<ram:ReceivableSpecifiedTradeAccountingAccount><ram:ID>${escapeXml(reference)}</ram:ID></ram:ReceivableSpecifiedTradeAccountingAccount>`
    : '';
}
