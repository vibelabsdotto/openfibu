import { BadRequestException } from '@nestjs/common';
import {
  EU,
  EU_B2B_SERVICE_LEGAL_BASIS,
  vatIdPrefix,
  type TaxFields,
} from '../common/tax-cases';
import { VAT_ID_RE } from './pdf-invoice-policy';

/** Mandatory wording of § 14a Abs. 5 UStG. */
export const REVERSE_CHARGE_STATEMENT =
  'Steuerschuldnerschaft des Leistungsempfängers';
/** EN 16931 exemption reason code for category AE. */
export const EU_REVERSE_CHARGE_VATEX = 'VATEX-EU-AE';

/** Same shape as the tax context's vat_id. */
const FOREIGN_VAT_ID_RE = /^[A-Z]{2}[A-Z0-9]{2,12}$/;

interface ReverseChargeSource {
  document_type?: string | null;
  document_settings?: {
    tax_regime?: string | null;
    currency?: string | null;
    tax_exemption_reason?: string | null;
  } | null;
  seller_snapshot: Record<string, unknown>;
  buyer_snapshot: Record<string, unknown>;
  gross_total?: number | string | null;
  pending_tax?: unknown;
}

const text = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : '';

/** Facts the invoice itself must prove. Nothing is inferred from the
 * customer's name, the currency or a zero tax amount. */
export function euReverseChargeIssues(
  source: ReverseChargeSource,
  items: { tax_rate?: unknown; tax_exemption_reason?: string | null }[],
): { path: string; code: string; message: string }[] {
  const issues: { path: string; code: string; message: string }[] = [];
  const add = (path: string, code: string, message: string) =>
    issues.push({ path, code, message });
  const seller = source.seller_snapshot;
  const buyer = source.buyer_snapshot;
  const buyerCountry = text(buyer.country);
  const buyerVatId = text(buyer.tax_id);
  if ((source.document_type ?? 'invoice') !== 'invoice')
    add(
      'document_type',
      'unsupported',
      'Reverse Charge gilt nur für Rechnungen.',
    );
  if (seller.country !== 'DE')
    add(
      'seller_snapshot.country',
      'unsupported',
      'Der leistende Unternehmer muss in Deutschland ansässig sein.',
    );
  if (typeof seller.tax_id !== 'string' || !VAT_ID_RE.test(seller.tax_id))
    add(
      'seller_snapshot.tax_id',
      'required',
      'Die deutsche USt-IdNr. des leistenden Unternehmers (DE und neun Ziffern) ist Pflichtangabe.',
    );
  if (!EU.has(buyerCountry) || buyerCountry === 'DE')
    add(
      'buyer_snapshot.country',
      'unsupported',
      'Der Leistungsempfänger muss in einem anderen EU-Mitgliedstaat ansässig sein.',
    );
  if (
    !FOREIGN_VAT_ID_RE.test(buyerVatId) ||
    (EU.has(buyerCountry) && !buyerVatId.startsWith(vatIdPrefix(buyerCountry)))
  )
    add(
      'buyer_snapshot.tax_id',
      'required',
      'Die USt-IdNr. des Leistungsempfängers mit dem Länderkennzeichen seines Sitzstaats (Griechenland EL) ist Pflichtangabe.',
    );
  const currency = source.document_settings?.currency;
  if (
    (currency != null && currency !== 'EUR') ||
    [seller.currency, buyer.currency].some(
      (c) => c !== undefined && c !== 'EUR',
    )
  )
    add(
      'document_settings.currency',
      'unsupported',
      'Reverse-Charge-Rechnungen werden nur in EUR unterstützt.',
    );
  if (source.pending_tax)
    add(
      'pending_tax',
      'unsupported',
      'Eine ausstehende Steuernummer ist mit Reverse Charge nicht kombinierbar.',
    );
  if (
    !Number.isSafeInteger(Number(source.gross_total)) ||
    Number(source.gross_total) <= 0
  )
    add(
      'gross_total',
      'invalid',
      'Der Rechnungsbetrag muss positiv sein; Gutschriften laufen über den Korrekturweg.',
    );
  if (!items.length)
    add('items', 'required', 'Mindestens eine Position ist erforderlich.');
  items.forEach((item, index) => {
    if (
      item.tax_rate == null ||
      item.tax_rate === '' ||
      Number(item.tax_rate) !== 0
    )
      add(
        `items.${index}.tax_rate`,
        'conflict',
        'Alle Positionen müssen 0 % ausweisen; die Steuer schuldet der Leistungsempfänger.',
      );
    if (
      !text(item.tax_exemption_reason) &&
      !text(source.document_settings?.tax_exemption_reason)
    )
      add(
        `items.${index}.tax_exemption_reason`,
        'required',
        'Jede 0-%-Position braucht einen Befreiungs- beziehungsweise Reverse-Charge-Hinweis.',
      );
  });
  return issues;
}

export function assertEuReverseChargeScope(
  source: ReverseChargeSource,
  items: { tax_rate?: unknown; tax_exemption_reason?: string | null }[],
): void {
  const issues = euReverseChargeIssues(source, items);
  if (issues.length)
    throw new BadRequestException({
      error: 'eu_reverse_charge_requirements',
      issues,
    });
}

/** Tax facts of every receivable and payment leg of an issued EU
 * reverse-charge invoice: tax case eu-b2b-service, no German VAT. */
export function euReverseChargeTaxFields(
  buyer: Record<string, unknown>,
  base: TaxFields,
): TaxFields {
  const country = text(buyer.country);
  return {
    ...base,
    tax_category: 'eu-b2b-service',
    tax_subcase: 'section-18b-no-2',
    tax_context: {
      legal_basis: EU_B2B_SERVICE_LEGAL_BASIS,
      supplier_country: 'DE',
      customer_country: country,
      tax_country: country,
      vat_id: text(buyer.tax_id),
      reporting_scheme: 'ustva-zm',
    },
  };
}
