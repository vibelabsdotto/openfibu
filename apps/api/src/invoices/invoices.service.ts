import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { getTableColumns, sql } from 'drizzle-orm';
import { textArray } from '../common/sql-arrays';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { readDocumentOriginal } from '../documents/document-storage';
import { DocumentsService } from '../documents/documents.service';
import { emailConfig } from '../common/ses';
import {
  auditedEmailAttempts,
  deliverAuditedEmail,
  lockEmailQuota,
  reserveEmailAttempt,
} from '../emails/audited-email';
import { renderInvoicePdf } from './invoice-pdf';
import { loadInvoiceLogo } from './invoice-logo';
import {
  assertEditorFinalization,
  discountField,
  monthlyServiceDiscountIssues,
  optionalText,
  type DocumentSettings,
  type Recipient,
  type Discount,
} from './document-settings';
import {
  fail,
  issue,
  record,
  RequiredFieldsError,
  type FieldIssue,
} from './required-fields/errors';
import { DatabaseService } from '../database/database.service';
import { writeAudit, type DbExecutor } from '../common/audit';
import { assertPeriodOpen } from '../common/periods';
import {
  EU_B2B_SERVICE_REVENUE,
  taxCaseIssues,
  type TaxFields,
} from '../common/tax-cases';
import { invoicePostingTaxFields } from './posting-tax-fields';
import {
  invoiceJournalState,
  readInvoiceJournal,
  readInvoiceJournals,
} from './journal-state';
import { currentTenant, tenantId } from '../common/tenant';
import {
  assertWorkflowRecordActive,
  deleteWorkflowRecord,
  readWorkflowRemoval,
  readWorkflowRemovals,
  workflowRemovalOf,
  workflowRecordFilter,
  type WorkflowDeleteResult,
} from '../common/workflow-removal';
import {
  resolveRecipient,
  resolveCopies,
  allowFreeRecipientsFromEnv,
  INVOICE_COPY_LIMIT,
  EMAIL_RE,
} from '../emails/email-policy';
import type { bookings } from '../db/ledger';
import { invoices as invoicesTable } from '../db/sales';
import {
  formatPlain,
  rateToPct,
  roundMinor,
  taxFromNet,
  toEur,
  toMinor,
} from '../money';
import type {
  CreateInvoiceDto,
  PreviewInvoiceDto,
  CorrectionDto,
  RefundDto,
  PaymentDto,
  UpdateInvoiceDto,
} from './dto';
import {
  berlinDate,
  EU_REVERSE_CHARGE,
  isEuReverseCharge,
  isSmallBusiness,
  sellerNumbers,
  SMALL_INVOICE_GROSS,
  allowsMissingBuyer,
} from './pdf-invoice-policy';
import {
  assertEuReverseChargeScope,
  REVERSE_CHARGE_STATEMENT,
} from './eu-reverse-charge';
import {
  assertSmallBusinessScope,
  SMALL_BUSINESS_STATEMENT,
  smallBusinessSettings,
} from './small-business';
import {
  letterDetails,
  LegalFormsService,
  today,
} from '../legal-forms/legal-forms.service';
import { explainingProfile } from '../legal-forms/profile';
import type {
  FinalizeInvoiceDto,
  SendCorrectionDto,
  SendInvoiceDto,
} from './dto';
import type { AuthContext } from '../auth/auth.types';
import { assertTaxSupplementWrite } from './invoice-write-policy';
import { expectedVersion, RequiredFieldsStore } from './required-fields/store';
import { findPaymentMatches, type PaymentMatch } from './payment-matching';
import {
  invoiceAttachmentFile,
  readInvoiceAttachmentsFor,
  verifiedInvoiceAttachments,
  type InvoiceAttachment,
} from './invoice-attachments';
import {
  assertCompletedOriginal,
  assertCompletedPdfScope,
  assertOrdinaryTiming,
  storedMinor,
} from './invoice-lifecycle-policy';
import {
  inspectRequiredFields,
  prepareDraft,
  hasAmounts,
  recheckInvoice,
} from './required-fields/validation';
import { effectivePeriod } from './service-period';
import { buildZugferdHybrid, buildZugferdXml } from './zugferd-format';
import {
  accountingReferenceXml,
  lineAllowanceXml,
  xmlInvoiceContent,
} from './e-invoice-content';
import {
  appendMonthlyEventTx,
  registerMonthlyContractTx,
  readMonthlyLedger,
  readMonthlyEventJournal,
} from './monthly-services/persistence';
import {
  assertMonthlyOriginal,
  assertRegisteredMonthlyOriginal,
  assertMonthlyPdfScope,
  assertServiceCommand,
  invoicePeriodView,
  invoiceTaxMethod,
  isMonthlyInvoice,
  monthlyInvoiceIds,
  loadServiceEvidence,
  monthlyBalances,
  monthlyBoundary,
  monthlyContext,
  serviceItems,
} from './monthly-lifecycle';
import type { ServiceEventDto } from './dto';
import {
  invoiceSendAttempts,
  invoiceSendAttemptsFor,
  invoiceSendReplay,
  invoiceDeliveryState,
  invoiceSentStatus,
  type InvoiceDeliveryStatus,
  type InvoiceSendAttempt,
} from './invoice-send-state';
import {
  acceptPendingTax,
  monthlyTaxDeadlines,
  assertPendingOwner,
  acceptOwnerTaxOverride,
  needsSellerTaxOverride,
  pendingTaxFingerprint,
  pendingTaxReads,
  type PendingTax,
  type TaxCompletionStatus,
} from './pending-tax';
import {
  assertInvoiceTransition,
  computeTotals,
  computeInvoiceAmounts,
  invoiceLineNet,
  DEBTOR_ACCOUNT_NUMBER,
  rateKey,
  REVENUE_ACCOUNT_BY_RATE,
} from './invoice-math';

/** Bookings-Zeilen (Ledger-Slice) — nur als Typ genutzt, Zugriff via SQL. */
type BookingRow = typeof bookings.$inferSelect;
/** Typ-Verankerung für den Ledger-Import (type-only, kein Laufzeit-Import). */
export type SettlementBooking = BookingRow;

const IDEMPOTENCY_KEY =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function assertIdempotencyKey(value: string): void {
  if (typeof value !== 'string' || !IDEMPOTENCY_KEY.test(value))
    throw new BadRequestException({
      error: 'bad_request',
      field: 'idempotency_key',
    });
}
/** Deterministischer Befehlsinhalt: gleicher Schlüssel + gleicher Inhalt = Replay. */
function paymentCommandHash(
  invoiceId: string,
  dto: PaymentDto,
  amount: number,
  paidAt: string,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        invoice_id: invoiceId,
        amount,
        paid_at: paidAt,
        booking_id: dto.booking_id ?? null,
        bank_account_id: dto.bank_account_id ?? null,
        source_bank_id: dto.source_bank_id ?? null,
      }),
    )
    .digest('hex');
}
interface PaymentCommand {
  invoice_id: string;
  payment_id: string;
  hash: string;
  amount: number;
  paid_at: string;
  booking_id: string | null;
  groups: number;
  excess: number;
}

interface ExecResult {
  rows: unknown[];
}
interface SalesDb {
  execute(query: unknown): Promise<ExecResult>;
}

function salesDb(dbService: DatabaseService): SalesDb {
  return dbService.db;
}

export interface InvoiceItemShape {
  name?: string | null;
  discount?: Discount | null;
  base_net?: number;
  discount_amount?: number;
  document_discount_amount?: number;
  id: string;
  position: number;
  article_id: string | null;
  description: string;
  quantity: string | null;
  unit: string;
  net_price: number | null;
  net_price_eur: string | null;
  tax_rate: string | null;
  service_period_start?: string | null;
  service_period_end?: string | null;
  tax_exemption_reason?: string | null;
  line_net: number | null;
  line_net_eur: string | null;
  line_tax: number | null;
  line_tax_eur: string | null;
  line_gross: number | null;
  line_gross_eur: string | null;
}

export interface InvoiceShape extends Partial<
  ReturnType<typeof invoiceJournalState>
> {
  archived?: boolean;
  archived_at?: string | null;
  can_delete?: boolean;
  delete_block_reason?: string | null;
  totals_complete: boolean;
  document_ids: string[];
  attachments: InvoiceAttachment[];
  document_settings?: DocumentSettings | null;
  recipient?: Recipient | null;
  id: string;
  document_type: string;
  number: string;
  status: string;
  seller_snapshot: Record<string, unknown>;
  buyer_snapshot: Record<string, unknown>;
  contact_id: string | null;
  seller_contact_id?: string | null;
  payment_terms?: unknown;
  draft_version?: number;
  /** Drafts: details the legal form needs on letters and the profile lacks. */
  letterhead_missing?: { field: string; message: string }[];
  required_field_issues?: FieldIssue[];
  /** Write-free: what a finalize with `monthly_services` would reject (discounts). */
  monthly_service_issues?: FieldIssue[];
  monthly_service?: boolean;
  tax_completion_deadlines?: ReturnType<
    typeof monthlyTaxDeadlines
  >['tax_completion_deadlines'];
  tax_completion_due_date?: string;
  payment_request_remaining?: number;
  recognized_receivable_remaining?: number;
  refund_due?: number;
  source_quote_id: string | null;
  source_template_id?: string | null;
  template_month?: string | null;
  idempotency_key?: string | null;
  issue_date: string | null;
  due_date: string | null;
  valid_until: string | null;
  delivery_date: string | null;
  service_period_start?: string | null;
  service_period_end?: string | null;
  invoice_format?: string;
  pdf_business_case?: string | null;
  pdf_recipient_consent?: boolean;
  pending_tax?: PendingTax | null;
  pending_tax_fingerprint?: string | null;
  tax_completion_status?: TaxCompletionStatus;
  delivery_status?: InvoiceDeliveryStatus;
  delivery_attempt?: InvoiceSendAttempt | null;
  finalized_xml: string | null;
  finalized_pdf_b64: string | null;
  xml_sha256: string | null;
  pdf_sha256: string | null;
  notes: string;
  net_total: number | null;
  net_total_eur: string | null;
  tax_total: number | null;
  tax_total_eur: string | null;
  gross_total: number | null;
  gross_total_eur: string | null;
  buyer_name: string | null;
  paid_sum: number;
  paid_sum_eur: string;
  remaining: number | null;
  remaining_eur: string | null;
  created_at: string;
  updated_at: string;
  items: InvoiceItemShape[];
  payments: Record<string, unknown>[];
  reminders: Record<string, unknown>[];
  send_attempts?: InvoiceSendAttempt[];
  correction_of?: { id: string; number: string };
}

interface CorrectionRow {
  id: string;
  original_invoice_id: string;
  number: string;
  issue_date: string;
  reason: string;
  net_total: string;
  tax_total: string;
  gross_total: string;
  finalized_xml: string | null;
  finalized_pdf_b64: string;
  xml_sha256: string | null;
  pdf_sha256: string;
}

interface InvoiceRow {
  document_settings?: DocumentSettings | null;
  recipient?: Recipient | null;
  id: string;
  document_type: string | null;
  number: string;
  status: string;
  seller_snapshot: Record<string, unknown>;
  buyer_snapshot: Record<string, unknown>;
  contact_id: string | null;
  seller_contact_id?: string | null;
  payment_terms?: unknown;
  draft_version?: number;
  /** Drafts: details the legal form needs on letters and the profile lacks. */
  letterhead_missing?: { field: string; message: string }[];
  required_field_issues?: FieldIssue[];
  /** Write-free: what a finalize with `monthly_services` would reject (discounts). */
  monthly_service_issues?: FieldIssue[];
  monthly_service?: boolean;
  tax_completion_deadlines?: ReturnType<
    typeof monthlyTaxDeadlines
  >['tax_completion_deadlines'];
  tax_completion_due_date?: string;
  payment_request_remaining?: number;
  recognized_receivable_remaining?: number;
  refund_due?: number;
  source_quote_id: string | null;
  source_template_id?: string | null;
  template_month?: string | null;
  idempotency_key?: string | null;
  issue_date: string | null;
  due_date: string | null;
  valid_until: string | null;
  delivery_date: string | null;
  service_period_start?: string | null;
  service_period_end?: string | null;
  invoice_format?: string;
  pdf_business_case?: string | null;
  pdf_recipient_consent?: boolean;
  pending_tax?: PendingTax | null;
  pending_tax_fingerprint?: string | null;
  tax_completion_status?: TaxCompletionStatus;
  delivery_status?: InvoiceDeliveryStatus;
  delivery_attempt?: InvoiceSendAttempt | null;
  finalized_xml: string | null;
  finalized_pdf_b64: string | null;
  xml_sha256: string | null;
  pdf_sha256: string | null;
  notes: string | null;
  net_total: string | number | null;
  tax_total: string | number | null;
  gross_total: string | number | null;
  buyer_name?: string | null;
  paid_sum?: string | number | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface ItemRow {
  name?: string | null;
  discount?: Discount | null;
  id: string;
  invoice_id: string;
  position: number;
  article_id: string | null;
  description: string;
  quantity: string | number | null;
  unit: string | null;
  net_price: string | number | null;
  tax_rate: string | number | null;
  service_period_start?: string | null;
  service_period_end?: string | null;
  tax_exemption_reason?: string | null;
}

interface RefundAllocation {
  source_booking_id: string;
  rate: number;
  gross: number;
  net: number;
  tax: number;
}
interface RefundRow extends Record<string, unknown> {
  id: string;
  amount: string | number;
  refunded_at: string;
  allocations: RefundAllocation[];
}

interface PaymentRow {
  id: string;
  invoice_id: string;
  booking_id: string | null;
  amount: string | number;
  paid_at: string | null;
}

const num = (v: unknown): number => Number(v ?? 0);
const str = (v: unknown, fallback = ''): string => {
  if (
    typeof v === 'string' ||
    typeof v === 'number' ||
    typeof v === 'boolean' ||
    typeof v === 'bigint' ||
    typeof v === 'symbol'
  ) {
    return String(v);
  }
  return fallback;
};
const iso = (v: Date | string): string =>
  v instanceof Date ? v.toISOString() : String(v);
/** Calendar day in Europe/Berlin, like period locks, reversals and reminders. */
const todayIso = (): string => berlinDate();
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseMinorInput(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value))
    throw new BadRequestException({ error: `invalid_${field}` });
  return value;
}
function parseEuroInput(value: unknown, field: string): number {
  try {
    if (typeof value !== 'string' && typeof value !== 'number')
      throw new Error();
    return toMinor(value);
  } catch {
    throw new BadRequestException({ error: `invalid_${field}` });
  }
}
export function assertDate(
  value: string | null | undefined,
  field: string,
): void {
  if (
    !value ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw new BadRequestException({ error: `invalid_${field}` });
}
function taxMethod(
  header: Pick<InvoiceRow, 'seller_snapshot'>,
): 'soll' | 'ist' {
  return invoiceTaxMethod(header.seller_snapshot);
}
function dueVat(rate: number): string {
  return rate === 7 ? '3801' : '3806';
}
/** de-DE date for the mail body; ISO date in, dd.mm.yyyy out. */
function emailDate(value: string): string {
  return value.replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$3.$2.$1');
}
/** de-DE amount for the mail body: EUR decimal comma, two decimals. */
function emailAmount(value: string | number): string {
  const plain =
    typeof value === 'number' ? value.toFixed(2) : Number(value).toFixed(2);
  const [integer, fraction = ''] = plain.split('.');
  return `${integer.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${fraction}`;
}
/** Absendername kommt aus den Firmendaten der Rechnung; Env bleibt Adressbasis. */
function composeEmailFrom(
  envFrom: string,
  sellerName: string | undefined,
): string {
  const match = envFrom.match(/^(.*)<([^<]+)>$/);
  const address = (match ? match[2] : envFrom).trim();
  const name = sellerName?.trim();
  if (!name) return address;
  return `${name.replace(/[<>@\r\n]/g, '').trim()} <${address}>`;
}
/** Mailtext: Anrede, Anbei-Satz (mit Termin) und Grußformel mit Firmenname. */
function composeEmailText(
  kind: 'Angebot' | 'Rechnung',
  number: string,
  issueDate: string | null,
  grossEur: string | number,
  deadline: { label: string; date: string } | null,
  sellerName: string | undefined,
  incomplete = false,
  details = '',
): string {
  const article = kind === 'Angebot' ? 'das' : 'die';
  const reference = `${kind} ${number}${
    issueDate ? ` vom ${emailDate(issueDate)}` : ''
  } über ${emailAmount(grossEur)} EUR`;
  const sentence = deadline
    ? `anbei ${article} ${reference} (${deadline.label} ${emailDate(deadline.date)}).`
    : `anbei ${article} ${reference}.`;
  const notice = incomplete
    ? '\n\nDie Rechnung ist formal unvollständig. Die fehlende Steuernummer oder USt-IdNr. ist separat zu ergänzen. § 31 Absatz 5 UStDV ermöglicht die Berichtigung, befreit aber nicht von der Pflichtangabe. Keine Zusage zum Vorsteuerabzug.'
    : '';
  return `Guten Tag,\n\n${sentence}${notice}\n\nMit freundlichen Grüßen\n${sellerName ?? ''}${details}`.trimEnd();
}
/** Mailtext des Stornobelegs mit Bezug auf die ursprüngliche Rechnung. */
function composeCorrectionEmailText(
  number: string,
  issueDate: string,
  originalNumber: string,
  originalIssueDate: string | null,
  cancelled: boolean,
  sellerName: string | undefined,
  details = '',
): string {
  const original = `Rechnung ${originalNumber}${
    originalIssueDate ? ` vom ${emailDate(originalIssueDate)}` : ''
  }`;
  const notice = cancelled
    ? ` Die Rechnung ${originalNumber} ist damit vollständig storniert.`
    : '';
  return `Guten Tag,\n\nanbei die Stornorechnung ${number} vom ${emailDate(issueDate)} zur ${original}.${notice}\n\nMit freundlichen Grüßen\n${sellerName ?? ''}${details}`.trimEnd();
}
function deferredVat(rate: number): string {
  return rate === 7 ? '3811' : '3816';
}
function roundRatio(
  value: number,
  numerator: number,
  denominator: number,
): number {
  return Number(
    (BigInt(value) * BigInt(numerator) * 2n + BigInt(denominator)) /
      (2n * BigInt(denominator)),
  );
}
/** Allocate only remaining consideration; residual units go to largest remainders. */
function allocateProportionally(amount: number, weights: number[]): number[] {
  const total = weights.reduce((a, b) => a + b, 0);
  if (amount === 0) return weights.map(() => 0);
  if (total < amount || weights.some((w) => w < 0))
    throw new ConflictException({
      error: 'invoice_payment_reconciliation_required',
    });
  const den = BigInt(total);
  const shares = weights.map((w, i) => {
    const n = BigInt(w) * BigInt(amount);
    return { i, amount: Number(n / den), remainder: n % den };
  });
  let residual = amount - shares.reduce((s, v) => s + v.amount, 0);
  for (const share of [...shares].sort((a, b) =>
    a.remainder === b.remainder
      ? a.i - b.i
      : a.remainder > b.remainder
        ? -1
        : 1,
  )) {
    if (residual-- <= 0) break;
    share.amount++;
  }
  return shares.map((s) => s.amount);
}

/** Eine Steuergruppe: je Satz genau ein Forderungs-/Umbuchungspaar (P1-03). */
interface RateGroup {
  rateKey: number;
  ratePct: number;
  net: number;
  tax: number;
  gross: number;
  service?: {
    version: 'ordinary-service-v1';
    item_id: string;
    service_date: string;
  };
}

/** Preserve source items; never split an arbitrary interval into invented monthly services. */
function serviceGroups(header: InvoiceRow, items: ItemRow[]): RateGroup[] {
  const cumulative = new Map<number, { net: number; tax: number }>();
  // Line nets after line and allocated document discounts, as in PDF/XML.
  const nets = discountedLineNets(items, header.document_settings?.discount);
  return items.map((item, index) => {
    const group = { ...rateGroups([item])[0], net: nets[index] };
    const prior = cumulative.get(group.rateKey) ?? { net: 0, tax: 0 };
    const totalTax = roundMinor(
      taxFromNet(prior.net + group.net, group.ratePct),
      2,
    );
    const tax = totalTax - prior.tax;
    cumulative.set(group.rateKey, {
      net: prior.net + group.net,
      tax: totalTax,
    });
    return {
      ...group,
      tax,
      gross: group.net + tax,
      service: {
        version: 'ordinary-service-v1',
        item_id: item.id,
        service_date: effectivePeriod(header, item).service_period_end!,
      },
    };
  });
}

type GroupItem = {
  quantity: string | number | null;
  net_price: string | number | null;
  tax_rate: string | number | null;
  discount?: Discount | null;
};

/** Line nets after line discounts and the allocated document discount. */
function discountedLineNets(
  items: GroupItem[],
  documentDiscount?: Discount | null,
): number[] {
  for (const it of items)
    if (it.quantity === null || it.net_price === null || it.tax_rate === null)
      throw new BadRequestException({ error: 'incomplete_invoice_items' });
  return computeInvoiceAmounts(
    items.map((it) => ({
      quantity: str(it.quantity, '1'),
      net_price: num(it.net_price),
      tax_rate: str(it.tax_rate),
      discount: it.discount ?? null,
    })),
    documentDiscount ?? null,
  ).lines.map((line) => line.line_net);
}

/**
 * Positionen je Steuersatz gruppieren — exakt dieselbe Zeilenmathematik wie
 * `computeInvoiceAmounts` (Positions- und anteiliger Gesamtrabatt, netto je
 * Zeile, Steuer HALF_UP). Wirft bei unbekanntem Satz statt still falsch zu buchen.
 */
function rateGroups(
  items: GroupItem[],
  documentDiscount?: Discount | null,
): RateGroup[] {
  const map = new Map<number, { ratePct: number; net: number; tax: number }>();
  const nets = discountedLineNets(items, documentDiscount);
  for (const [index, it] of items.entries()) {
    const key = rateKey(it.tax_rate);
    if (key === null) throw new BadRequestException({ error: 'bad_tax_rate' });
    const pct = rateToPct(it.tax_rate);
    const lineNet = nets[index];
    const group = map.get(key) ?? { ratePct: pct, net: 0, tax: 0 };
    group.net += lineNet;
    group.tax = roundMinor(taxFromNet(group.net, pct), 2);
    map.set(key, group);
  }
  return [...map.entries()].map(([groupKey, g]) => ({
    rateKey: groupKey,
    ratePct: g.ratePct,
    net: g.net,
    tax: g.tax,
    gross: g.net + g.tax,
  }));
}

function assertParty(
  snap: Record<string, unknown> | null | undefined,
  prefix: string,
): void {
  if (!snap || typeof snap !== 'object' || Array.isArray(snap)) {
    throw new BadRequestException({ error: `missing_${prefix}` });
  }
  if (!snapStr(snap, 'name')) {
    throw new BadRequestException({ error: `missing_${prefix}_name` });
  }
  if (
    !snapStr(snap, 'street') ||
    !snapStr(snap, 'zip') ||
    !snapStr(snap, 'city')
  ) {
    throw new BadRequestException({ error: `missing_${prefix}_address` });
  }
}

/**
 * §14/§14a-Freigabe vor Finalisierung (P1-02): vollständige Adressen beider
 * Parteien, Steuernummer/USt-IdNr. des Leistenden, Leistungsdatum,
 * mindestens eine Position. Angebote sind keine Steuerrechnungen und
 * brauchen das Gate nicht.
 */
function assertFinalizable(
  header: InvoiceRow,
  items: ItemRow[],
  pdf = false,
): void {
  if ((header.document_type ?? 'invoice') !== 'invoice') return;
  if (!str(header.issue_date)) {
    throw new BadRequestException({ error: 'missing_issue_date' });
  }
  assertDate(header.issue_date, 'issue_date');
  // Every ordinary output uses the same explicit/effective timing gate.
  assertOrdinaryTiming(header, items);
  if (items.length === 0) {
    throw new BadRequestException({ error: 'empty_items' });
  }
  const seller = header.seller_snapshot;
  const buyer = header.buyer_snapshot;
  assertParty(seller, 'seller');
  if (!allowsMissingBuyer(header)) assertParty(buyer, 'buyer');
  sellerNumbers(seller);
  if (isEuReverseCharge(header)) assertEuReverseChargeScope(header, items);
  else if (isSmallBusiness(header)) {
    assertSmallBusinessScope(header, items);
    if (pdf) assertCompletedPdfScope(header, items);
  } else if (pdf) {
    assertCompletedPdfScope(header, items);
    if (items.some((item) => ![7, 19].includes(Number(item.tax_rate))))
      throw new BadRequestException({ error: 'unsupported_pdf_business_case' });
  }
  if (
    !header.pending_tax &&
    !(pdf && num(header.gross_total) <= SMALL_INVOICE_GROSS) &&
    !snapStr(seller, 'tax_number') &&
    !snapStr(seller, 'tax_id')
  ) {
    throw new BadRequestException({ error: 'missing_seller_tax_id' });
  }
}

/** Format options of finalize and draft send. The EU reverse charge is an
 * explicit choice for PDF or ZUGFeRD without the domestic PDF consent. */
function invalidFormatOptions(dto: {
  format?: string;
  business_case?: string;
  recipient_consent?: boolean;
  pending_tax?: unknown;
  monthly_services?: unknown;
  force?: boolean;
}): boolean {
  if (![undefined, 'xrechnung', 'pdf', 'zugferd'].includes(dto.format))
    return true;
  if (dto.business_case === EU_REVERSE_CHARGE)
    return (
      dto.format === 'xrechnung' ||
      dto.recipient_consent !== undefined ||
      dto.pending_tax !== undefined ||
      dto.monthly_services !== undefined ||
      dto.force === true
    );
  return (
    (dto.format !== 'pdf' &&
      (dto.business_case !== undefined ||
        dto.recipient_consent !== undefined ||
        dto.pending_tax !== undefined ||
        dto.monthly_services !== undefined)) ||
    (dto.format === 'pdf' &&
      (dto.business_case !== 'domestic-standard' ||
        dto.recipient_consent !== true))
  );
}

function assertSendFormat(header: InvoiceRow, dto: SendInvoiceDto): void {
  if (header.status === 'draft') {
    if (invalidFormatOptions(dto))
      throw new BadRequestException({
        error: 'invalid_invoice_format_options',
      });
  } else if (
    ![undefined, 'pdf', 'xrechnung', 'zugferd'].includes(dto.format) ||
    (dto.format !== 'pdf' &&
      dto.business_case !== undefined &&
      dto.business_case !== EU_REVERSE_CHARGE) ||
    (dto.format !== 'pdf' && dto.recipient_consent !== undefined)
  )
    throw new BadRequestException({ error: 'invalid_invoice_format_options' });
  else if (
    (dto.format !== undefined && dto.format !== header.invoice_format) ||
    (dto.business_case !== undefined &&
      dto.business_case !==
        (isEuReverseCharge(header)
          ? EU_REVERSE_CHARGE
          : header.pdf_business_case)) ||
    (dto.recipient_consent !== undefined &&
      dto.recipient_consent !== header.pdf_recipient_consent)
  ) {
    throw new ConflictException({ error: 'invoice_format_locked' });
  }
}

function escXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Responses never carry the archived PDF and XML (several MB of base64). The
 * download routes serve them hash-checked. */
export type InvoiceResponse = Omit<
  InvoiceShape,
  'finalized_xml' | 'finalized_pdf_b64'
>;
function withoutOriginals(shape: InvoiceShape): InvoiceResponse {
  const { finalized_xml: _xml, finalized_pdf_b64: _pdf, ...response } = shape;
  void [_xml, _pdf];
  return response;
}

/** Header columns except the archived PDF/XML originals (multi-MB base64). */
const INVOICE_COLUMNS_WITHOUT_ORIGINALS = sql.join(
  Object.values(getTableColumns(invoicesTable))
    .map((column) => column.name)
    .filter((name) => name !== 'finalized_xml' && name !== 'finalized_pdf_b64')
    .map((name) => sql`i.${sql.identifier(name)}`),
  sql`, `,
);

/**
 * Rechnungen + Angebote (document_type) über src/db/sales.ts.
 * Nummern aus dem invoice-Nummernkreis (atomares UPDATE…RETURNING),
 * Summen serverseitig recomputed, Status-Flow erzwungen.
 * Finalisierung, Nummernvergabe und Journalbuchungen erfolgen atomar;
 * fehlende Konten lassen die gesamte Transaktion fehlschlagen.
 */
@Injectable()
export class InvoicesService {
  private readonly requiredFields: RequiredFieldsStore;
  constructor(private readonly databaseService: DatabaseService) {
    this.requiredFields = new RequiredFieldsStore(databaseService);
  }

  private get db(): SalesDb {
    return salesDb(this.databaseService);
  }

  // -- lesen ---------------------------------------------------------------

  async list(query: {
    status?: string;
    type?: string;
    overdue?: string | boolean;
    archived?: string | boolean;
  }): Promise<InvoiceResponse[]> {
    const type = (query.type ?? 'invoice').trim() || 'invoice';
    if (!['invoice', 'quote'].includes(type)) {
      throw new BadRequestException({ error: 'bad_request' });
    }
    const typeCond =
      type === 'quote'
        ? sql`i.document_type = 'quote'`
        : sql`(i.document_type = 'invoice' or i.document_type is null)`;
    const conds = [
      typeCond,
      sql`i.tenant_id = ${tenantId()}`,
      workflowRecordFilter(
        'invoice',
        sql`i.id`,
        query.archived === true || query.archived === 'true',
      ),
    ];
    if (query.status) {
      conds.push(sql`${invoiceSentStatus('i')} = ${query.status}`);
    }
    if (query.overdue === true || query.overdue === 'true') {
      conds.push(
        sql`i.due_date is not null and i.due_date < ${todayIso()} and i.status in ('final','sent','partial','overdue')`,
      );
    }
    // Only IDs here; the entries share the detail read model, without originals.
    const result = await this.db.execute(
      sql`select i.id from invoices i
        where ${conds.reduce((a, b) => sql`${a} and ${b}`)}
        order by i.issue_date desc nulls last, i.number desc`,
    );
    const shapes = await this.readShapes(
      (result.rows as Array<{ id: string }>).map((r) => r.id),
      this.db,
      false,
      false,
    );
    return shapes.map(withoutOriginals);
  }

  async get(id: string, exec: DbExecutor = this.db): Promise<InvoiceResponse> {
    const [shape] = await this.readShapes([id], exec, false);
    if (shape.status === 'draft')
      shape.letterhead_missing =
        (
          await new LegalFormsService(this.databaseService).letterhead(
            shape.seller_snapshot,
            today(),
            exec,
          )
        )?.missing ?? [];
    return withoutOriginals(shape);
  }

  /** The invoice with its archived PDF and XML, for the download routes. */
  private async withOriginals(
    id: string,
    exec: DbExecutor,
  ): Promise<InvoiceShape> {
    const [shape] = await this.readShapes([id], exec, true);
    return shape;
  }

  /**
   * One read model for detail and list. Every part is loaded for all ids in
   * one query each, so a list costs the same number of queries as a detail.
   * Only monthly-service invoices replay their ledger individually.
   */
  private async readShapes(
    ids: string[],
    exec: DbExecutor,
    originals: boolean,
    // List: attachment verdicts from stored metadata, no storage reads.
    verifyAttachments = true,
  ): Promise<InvoiceShape[]> {
    if (ids.length === 0) return [];
    const tenant = tenantId();
    const invoiceIds = sql`${textArray(ids)}::uuid[]`;
    const [
      headers,
      itemsRes,
      payRes,
      remRes,
      journals,
      removals,
      attachments,
      requestKeys,
      monthly,
      pendingTax,
      sendAttempts,
    ] = await Promise.all([
      this.loadHeaders(ids, exec, originals),
      // Per-invoice subqueries keep each detail query's plan and tie order.
      exec.execute(
        sql`select r.* from unnest(${invoiceIds}) x(id) cross join lateral (select * from invoice_items where invoice_id = x.id and tenant_id = ${tenant} order by position asc) r`,
      ),
      exec.execute(
        sql`select r.* from unnest(${invoiceIds}) x(id) cross join lateral (select * from invoice_payments where invoice_id = x.id and tenant_id = ${tenant} order by paid_at asc nulls last, id asc) r`,
      ),
      exec.execute(
        sql`select r.* from unnest(${invoiceIds}) x(id) cross join lateral (select * from reminders where invoice_id = x.id and tenant_id = ${tenant} order by level asc) r`,
      ),
      readInvoiceJournals(exec, tenant, ids),
      readWorkflowRemovals(exec, 'invoice', ids),
      readInvoiceAttachmentsFor(exec, ids, verifyAttachments),
      this.requiredFields.draftRequestKeys(ids, exec),
      monthlyInvoiceIds(exec, ids),
      pendingTaxReads(exec, ids),
      invoiceSendAttemptsFor(exec, ids),
    ]);
    const byInvoice = <T extends { invoice_id: unknown }>(rows: T[]) => {
      const groups = new Map<string, T[]>();
      for (const row of rows) {
        const key = String(row.invoice_id).toLowerCase();
        groups.set(key, [...(groups.get(key) ?? []), row]);
      }
      return groups;
    };
    const items = byInvoice(itemsRes.rows as ItemRow[]);
    const payments = byInvoice(payRes.rows as PaymentRow[]);
    const reminders = byInvoice(
      remRes.rows as Array<Record<string, unknown> & { invoice_id: unknown }>,
    );
    return Promise.all(
      ids.map(async (id) => {
        const key = id.toLowerCase();
        const header = headers.get(key);
        if (!header) throw new NotFoundException({ error: 'not_found' });
        const itemRows = items.get(key) ?? [];
        const shape = this.mapHeader(header);
        const journal = journals.get(key)!;
        Object.assign(shape, journal);
        Object.assign(shape, workflowRemovalOf(removals, id));
        shape.attachments = attachments.get(id)!;
        shape.document_ids = shape.attachments.map(
          (attachment) => attachment.document_id,
        );
        shape.idempotency_key = requestKeys.get(key) ?? shape.idempotency_key;
        shape.items = mapItems(itemRows, header.document_settings?.discount);
        shape.payments = (payments.get(key) ?? []).map((p) => ({
          id: p.id,
          booking_id: p.booking_id,
          amount: num(p.amount),
          amount_eur: toEur(num(p.amount)),
          paid_at: p.paid_at,
          ...invoiceJournalState(
            journal.journal.filter(
              (r) => r.invoice_payment_id === p.id && !r.invoice_refund_id,
            ),
          ),
        }));
        shape.reminders = reminders.get(key) ?? [];
        shape.required_field_issues =
          header.document_type === 'quote'
            ? []
            : inspectRequiredFields(
                {
                  ...header,
                  items: itemRows.map((i) => ({
                    ...i,
                    net_price: i.net_price === null ? null : num(i.net_price),
                  })),
                },
                'draft',
              );
        // Write-free pre-check of the monthly route: the same rule finalize
        // and the contract registration apply, readable before issuing.
        shape.monthly_service_issues =
          header.document_type === 'quote' || header.status !== 'draft'
            ? []
            : monthlyServiceDiscountIssues(header.document_settings, itemRows);
        shape.monthly_service = monthly.has(key);
        if (shape.monthly_service) {
          const ledger = await monthlyBoundary(() =>
            readMonthlyLedger(
              exec,
              { tenant_id: tenant, actor: currentTenant().email },
              id,
            ),
          );
          const balance = monthlyBalances(ledger.state);
          if (shape.pending_tax?.service_scope === 'monthly_services')
            Object.assign(shape, monthlyTaxDeadlines(ledger));
          Object.assign(shape, {
            remaining: balance.remaining,
            remaining_eur: toEur(balance.remaining),
            payment_request_remaining: balance.requested,
            recognized_receivable_remaining: balance.recognized,
            refund_due: balance.refund_due,
          });
        }
        if (shape.pending_tax) Object.assign(shape, pendingTax.get(key));
        Object.assign(
          shape,
          invoiceDeliveryState(shape.status, sendAttempts.get(key) ?? []),
        );
        return shape;
      }),
    );
  }

  // -- schreiben -------------------------------------------------------------

  async create(
    dto: CreateInvoiceDto,
    actor: string,
    forcedType?: string,
  ): Promise<InvoiceResponse> {
    const documentType = forcedType ?? dto.document_type ?? 'invoice';
    if (!['invoice', 'quote'].includes(documentType)) {
      throw new BadRequestException({ error: 'bad_request' });
    }
    if (documentType === 'invoice') {
      const saved = await this.requiredFields.createDraft({ ...dto }, actor);
      return this.get(String(saved.id));
    }
    // Quote drafts share the invoice draft command identity: same key and
    // same content replays the draft; the hash includes document_type, so an
    // invoice POST with a quote's key (or vice versa) is a conflict.
    this.quoteSettings(dto);
    const id = randomUUID();
    const number = `DRAFT-${id}`;
    const saved = await this.databaseService.transaction(async (tx) => {
      await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
      const request = await this.requiredFields.commandRequest(
        tx,
        { ...dto, document_type: documentType },
        'draft.create',
      );
      if (request.existing) return request.existing;
      const quote = await this.quoteContent(tx, dto);
      const { items, totals } = quote;
      if (dto.contact_id)
        await assertWorkflowRecordActive(tx, 'contact', dto.contact_id);
      if (dto.seller_contact_id)
        await assertWorkflowRecordActive(tx, 'contact', dto.seller_contact_id);
      await tx.execute(
        sql`insert into invoices (id, tenant_id, document_type, number, status, seller_snapshot, buyer_snapshot,
            contact_id, seller_contact_id, payment_terms, source_quote_id, issue_date, due_date, valid_until, delivery_date, notes, document_settings, net_total, tax_total, gross_total)
          values (${id}, ${tenantId()}, ${documentType}, ${number}, 'draft',
            ${JSON.stringify(quote.seller)}, ${JSON.stringify(quote.buyer)},
            ${quote.contact_id}, ${quote.seller_contact_id}, ${quote.payment_terms == null ? null : JSON.stringify(quote.payment_terms)}, ${null}, ${quote.issue_date},
            ${quote.due_date}, ${quote.valid_until}, ${quote.delivery_date}, ${quote.notes}, ${quote.settings ? JSON.stringify(quote.settings) : null},
            ${totals.net_total}, ${totals.tax_total}, ${totals.gross_total})`,
      );
      await this.insertItems(id, items, tx);
      await this.requiredFields.recordCommand(tx, request, 'draft.create', id);
      await writeAudit(tx, {
        actor,
        action: 'invoice.create',
        entity: 'invoice',
        entityId: id,
        after: {
          number,
          document_type: documentType,
          gross: totals.gross_total,
          idempotency_key: request.key,
        },
      });
      return id;
    });
    return this.get(saved);
  }

  /** Quote seller: explicit own company or the single own company. */
  private async quoteSellerSnapshot(
    dto: CreateInvoiceDto,
  ): Promise<Record<string, unknown>> {
    const context = await this.requiredFields.currentContext(
      this.db,
      null,
      dto.seller_contact_id ?? undefined,
      'draft',
      false,
    );
    if (!context.seller)
      throw new BadRequestException({ error: 'missing_seller' });
    return context.seller;
  }

  async update(
    id: string,
    dto: UpdateInvoiceDto,
    actor: string,
  ): Promise<InvoiceResponse> {
    const current = await this.loadHeader(id);
    // Reject unsupported quote fields before any lock or status branch.
    if (current.document_type === 'quote') this.quoteSettings(dto);
    if (
      dto.cancel_reason !== undefined &&
      (dto.status !== 'cancelled' || current.status === 'draft')
    )
      throw new BadRequestException({ error: 'cancel_reason_requires_cancel' });
    const content = Object.entries(dto).some(
      ([key, value]) =>
        key !== 'status' && key !== 'cancel_reason' && value !== undefined,
    );
    if (
      (current.document_type ?? 'invoice') === 'invoice' &&
      (dto.status === undefined || dto.status === current.status)
    ) {
      if (content || dto.status === undefined) {
        const patch = { ...dto };
        delete patch.status;
        const saved = await this.requiredFields.updateDraft(id, patch, actor);
        return this.get(String(saved.id));
      }
    }
    await this.databaseService.transaction(async (tx) => {
      const header = await this.lockHeader(tx, id);
      const docType = header.document_type ?? 'invoice';
      if (dto.contact_id)
        await assertWorkflowRecordActive(tx, 'contact', dto.contact_id);
      if (dto.seller_contact_id)
        await assertWorkflowRecordActive(tx, 'contact', dto.seller_contact_id);
      const { status, cancel_reason: cancelReason, ...rest } = dto;
      if (status !== undefined && status !== header.status) {
        await this.assertNotMonthly(tx, id);
        if (Object.values(rest).some((v) => v !== undefined)) {
          throw new BadRequestException({
            error: 'status_update_must_be_separate',
          });
        }
        if (
          docType === 'invoice' &&
          ['final', 'partial', 'paid'].includes(status)
        ) {
          throw new BadRequestException({ error: 'use_invoice_action' });
        }
        assertInvoiceTransition(header.status, status, docType);
        if (status === 'cancelled' && header.status !== 'draft')
          await this.cancelTx(
            tx,
            header,
            actor,
            cancelReason?.trim() || undefined,
          );
        if (
          docType === 'quote' &&
          header.status === 'draft' &&
          status === 'sent'
        ) {
          await this.freezeTx(tx, header, actor, 'sent');
          return;
        }
        await tx.execute(
          sql`update invoices set status = ${status}, updated_at = now() where id = ${id} and tenant_id = ${tenantId()}`,
        );
        await writeAudit(tx, {
          actor,
          action: 'invoice.status',
          entity: 'invoice',
          entityId: id,
          before: { status: header.status },
          after: { status },
        });
        return;
      }
      if (header.status !== 'draft') {
        if (
          status === header.status &&
          Object.values(rest).every((v) => v === undefined)
        )
          return;
        throw new BadRequestException({ error: 'invoice_locked' });
      }
      // Content edits on this legacy path are quote drafts only; invoice
      // drafts went through RequiredFieldsStore.updateDraft above. Like
      // invoice drafts, every content edit names the version it was based on.
      expectedVersion(header.draft_version, dto.expected_version, 'draft');
      const quote = await this.quoteContent(tx, dto, header);
      const { totals } = quote;
      if (dto.items !== undefined) {
        await tx.execute(
          sql`delete from invoice_items where invoice_id = ${id} and tenant_id = ${tenantId()}`,
        );
        await this.insertItems(id, quote.items, tx);
      }
      await tx.execute(sql`update invoices set
        contact_id = ${quote.contact_id},
        seller_snapshot = ${JSON.stringify(quote.seller)}, buyer_snapshot = ${JSON.stringify(quote.buyer)},
        seller_contact_id = ${quote.seller_contact_id},
        payment_terms = ${quote.payment_terms == null ? null : JSON.stringify(quote.payment_terms)},
        issue_date = ${quote.issue_date}, due_date = ${quote.due_date},
        valid_until = ${quote.valid_until}, delivery_date = ${quote.delivery_date},
        notes = ${quote.notes}, document_settings = ${quote.settings ? JSON.stringify(quote.settings) : null},
        net_total = ${totals.net_total}, tax_total = ${totals.tax_total}, gross_total = ${totals.gross_total},
        draft_version = draft_version + 1,
        updated_at = now() where id = ${id} and tenant_id = ${tenantId()}`);
      await writeAudit(tx, {
        actor,
        action: 'invoice.update',
        entity: 'invoice',
        entityId: id,
        before: header,
        after: dto,
      });
    });
    return this.get(id);
  }

  /** Physische Löschung eines nie ausgestellten Rechnungs- oder Angebotentwurfs. */
  async delete(id: string, actor: string): Promise<WorkflowDeleteResult> {
    return this.databaseService.transaction((tx) =>
      deleteWorkflowRecord(tx, 'invoice', id, actor),
    );
  }

  async finalize(
    id: string,
    actor: string,
    dto: FinalizeInvoiceDto = {},
    auth?: AuthContext,
  ): Promise<InvoiceResponse> {
    if (dto.force !== undefined && typeof dto.force !== 'boolean')
      throw new BadRequestException({ error: 'invalid_force' });
    if (dto.force === true) {
      assertPendingOwner();
      if (auth) assertTaxSupplementWrite(auth);
      if (dto.pending_tax !== undefined || dto.monthly_services !== undefined)
        throw new BadRequestException({
          error: 'force_combination_unsupported',
        });
    }
    if (invalidFormatOptions(dto))
      throw new BadRequestException({
        error: 'invalid_invoice_format_options',
      });
    if (
      dto.pending_tax !== undefined &&
      (dto.pending_tax?.service_scope === 'monthly_services') !==
        (dto.monthly_services !== undefined)
    )
      throw new BadRequestException({
        error: 'pending_tax_service_scope_mismatch',
      });
    if (dto.monthly_services !== undefined) monthlyContext(auth);
    if (dto.pending_tax !== undefined) assertPendingOwner();
    const freeze = () =>
      this.databaseService.transaction(async (tx) => {
        await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
        if (dto.pending_tax !== undefined)
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtextextended(${`pending-tax-finalize:${tenantId()}`},0))`,
          );
        const header = await this.lockHeader(tx, id);
        if (header.status !== 'draft') {
          if (dto.monthly_services && (await isMonthlyInvoice(tx, id))) {
            const prior = await tx.execute(
              sql`select after->'monthly_services_request' request from audit_events where tenant_id=${tenantId()} and entity_id=${id} and action='invoice.finalize' order by occurred_at limit 1`,
            );
            const same = await tx.execute(
              sql`select ${JSON.stringify((prior.rows[0] as { request?: unknown })?.request ?? null)}::jsonb = ${JSON.stringify(dto)}::jsonb same`,
            );
            if (!(same.rows[0] as { same: boolean }).same)
              throw new ConflictException({ error: 'idempotency_conflict' });
            await assertRegisteredMonthlyOriginal(
              tx,
              header,
              serviceItems(await this.loadItems(id, tx)),
            );
            return;
          }
          if (
            header.pending_tax &&
            (dto.pending_tax !== undefined || dto.force === true)
          ) {
            if (header.pending_tax.service_scope === 'monthly_services')
              throw new ConflictException({ error: 'idempotency_conflict' });
            if (header.pending_tax_fingerprint !== pendingTaxFingerprint(dto))
              throw new ConflictException({ error: 'idempotency_conflict' });
            assertCompletedOriginal(header, await this.loadItems(id, tx));
            return;
          }
          throw new ConflictException({ error: 'invoice_locked' });
        }
        if (dto.pending_tax !== undefined) {
          const known = await tx.execute(
            sql`select id from invoices where tenant_id=${tenantId()} and lower(pending_tax->>'idempotency_key')=lower(${dto.pending_tax?.idempotency_key ?? ''})`,
          );
          if (known.rows.length)
            throw new ConflictException({ error: 'idempotency_conflict' });
        }
        await this.freezeTx(
          tx,
          header,
          actor,
          header.document_type === 'quote' ? 'sent' : 'final',
          dto,
        );
      });
    await (dto.monthly_services ? monthlyBoundary(freeze) : freeze());
    return this.get(id);
  }

  private async freezeTx(
    tx: DbExecutor,
    header: InvoiceRow,
    actor: string,
    status: string,
    dto: FinalizeInvoiceDto = {},
  ): Promise<void> {
    // Without an explicit choice the draft keeps its stored format: new drafts
    // are created as ZUGFeRD, older drafts keep their stored XRechnung default.
    const format: 'pdf' | 'xrechnung' | 'zugferd' =
      dto.format ??
      (header.invoice_format === 'zugferd' ? 'zugferd' : 'xrechnung');
    const reverseCharge = dto.business_case === EU_REVERSE_CHARGE;
    header = {
      ...header,
      invoice_format: format,
      pdf_business_case: format === 'pdf' ? dto.business_case : null,
      pdf_recipient_consent: format === 'pdf' && dto.recipient_consent === true,
    };
    if (
      (format === 'pdf' || dto.format === 'zugferd' || reverseCharge) &&
      header.document_type !== 'invoice'
    )
      throw new BadRequestException({ error: 'unsupported_pdf_business_case' });
    if (reverseCharge) {
      if (format === 'xrechnung')
        throw new BadRequestException({
          error: 'eu_reverse_charge_format_unsupported',
        });
      const settings = header.document_settings ?? {};
      if (
        settings.tax_regime != null &&
        !['domestic', 'reverse_charge_eu'].includes(settings.tax_regime)
      )
        throw new BadRequestException({
          error: 'eu_reverse_charge_tax_regime_conflict',
        });
      // The issued original carries the reverse charge as its tax regime.
      header.document_settings = {
        ...settings,
        tax_regime: 'reverse_charge_eu',
        tax_exemption_reason: settings.tax_exemption_reason?.trim()
          ? settings.tax_exemption_reason
          : REVERSE_CHARGE_STATEMENT,
      };
    } else if (isEuReverseCharge(header) && header.document_type !== 'quote')
      throw new BadRequestException({
        error: 'eu_reverse_charge_business_case_required',
      });
    const rawItems = await this.loadItems(header.id, tx);
    const items = rawItems.map((item) =>
      dto.monthly_services
        ? item
        : { ...item, ...effectivePeriod(header, item) },
    );
    if (header.document_type !== 'quote' && isSmallBusiness(header))
      header = await this.smallBusinessHeader(tx, header, items, dto);
    else if (reverseCharge)
      await this.assertNoSmallBusinessTx(tx, header, items);
    else if (header.document_type !== 'quote')
      await this.assertNotTaxedTx(tx, header, items);
    // With monthly_services the discount rule runs here, before pending-tax
    // acceptance, numbering and PDF; the contract registration repeats it.
    if (header.document_type !== 'quote')
      assertEditorFinalization(
        header,
        items,
        format,
        dto.monthly_services !== undefined,
      );
    if (
      header.source_template_id &&
      [header.notes ?? '', ...items.map((it) => it.description)].some((text) =>
        /\[[^\]\r\n]+\]/.test(text),
      )
    )
      throw new BadRequestException({
        error: 'unresolved_template_placeholder',
      });
    if (dto.force === true) {
      if (header.document_type !== 'invoice')
        throw new BadRequestException({ error: 'force_invoice_only' });
      header.pending_tax = acceptOwnerTaxOverride(header, items);
      if (header.pending_tax) {
        header.pending_tax_fingerprint = pendingTaxFingerprint(dto);
        await assertPeriodOpen(tx, str(header.issue_date));
      }
    }
    if (dto.pending_tax !== undefined) {
      header.pending_tax = acceptPendingTax(
        header,
        dto.pending_tax,
        dto.monthly_services
          ? { items: serviceItems(items), request: dto.monthly_services }
          : undefined,
      );
      header.pending_tax_fingerprint = pendingTaxFingerprint(dto);
      await assertPeriodOpen(tx, str(header.issue_date));
    }
    if (header.document_type !== 'quote') {
      recheckInvoice(
        {
          ...header,
          items: rawItems.map((i) => ({
            ...i,
            net_price: storedMinor(i.net_price),
          })),
        },
        'finalization',
        {
          authoritative: () =>
            dto.monthly_services
              ? assertMonthlyPdfScope(
                  header,
                  serviceItems(items),
                  dto.monthly_services,
                  true,
                  header.pending_tax?.service_scope === 'monthly_services',
                )
              : assertFinalizable(header, items, format === 'pdf'),
        },
      );
    }
    const completed = new Set<string>();
    const attachmentOriginals = await verifiedInvoiceAttachments(tx, header.id);
    for (const attachment of attachmentOriginals)
      await assertWorkflowRecordActive(
        tx,
        'document',
        attachment.metadata.document_id,
      );
    for (const attestation of dto.monthly_services?.completed_items ?? []) {
      if (
        completed.has(attestation.item_id) ||
        !items.some((i) => i.id === attestation.item_id)
      )
        throw new BadRequestException({ error: 'invalid_completed_item' });
      completed.add(attestation.item_id);
    }
    const number = await this.nextNumberTx(
      tx,
      header.document_type === 'quote' ? 'quote' : 'invoice',
    );
    // The company data can be completed after the draft was made.
    const letterhead = await new LegalFormsService(
      this.databaseService,
    ).letterhead(header.seller_snapshot, todayIso(), tx);
    const frozen = {
      ...header,
      number,
      status,
      seller_snapshot: {
        ...header.seller_snapshot,
        tax_method: taxMethod(header),
        ...(letterhead?.lines.length
          ? { letterhead: letterhead.lines.join('\n') }
          : {}),
      },
    };
    const shape = this.mapHeader(frozen);
    shape.items = mapItems(
      header.document_settings?.service_timing ? rawItems : items,
      header.document_settings?.discount,
    );
    const plainPdf = await pdfkitBuffer(
      invoicePeriodView(shape, dto.monthly_services ? completed : undefined),
    );
    const zugferdHybrid =
      format === 'zugferd' && header.document_type === 'invoice'
        ? await buildZugferdHybrid(shape, plainPdf)
        : null;
    const xml =
      header.document_type === 'quote' || format === 'pdf'
        ? null
        : (zugferdHybrid?.xml ?? buildXrechnungXml(shape));
    const pdf = zugferdHybrid?.pdf ?? plainPdf;
    const xmlHash =
      xml === null ? null : createHash('sha256').update(xml).digest('hex');
    const pdfHash = createHash('sha256').update(pdf).digest('hex');
    if (header.document_type !== 'quote' && !dto.monthly_services)
      await this.postReceivableTx(tx, frozen, items, actor);
    if (
      reverseCharge ||
      (header.document_type !== 'quote' && isSmallBusiness(header))
    )
      await tx.execute(
        sql`update invoices set document_settings = ${JSON.stringify(header.document_settings)} where id = ${header.id} and tenant_id = ${tenantId()}`,
      );
    await tx.execute(sql`update invoices set number = ${number}, status = ${status}, seller_snapshot = ${JSON.stringify(frozen.seller_snapshot)},
      invoice_format=${header.invoice_format}, pdf_business_case=${header.pdf_business_case ?? null}, pdf_recipient_consent=${header.pdf_recipient_consent ?? false},
      pending_tax = ${header.pending_tax ? JSON.stringify(header.pending_tax) : null}, pending_tax_fingerprint = ${header.pending_tax_fingerprint ?? null},
      finalized_xml = ${xml}, finalized_pdf_b64 = ${pdf.toString('base64')}, xml_sha256 = ${xmlHash}, pdf_sha256 = ${pdfHash}, updated_at = now()
      where id = ${header.id} and tenant_id = ${tenantId()}`);
    if (dto.monthly_services) {
      const context = monthlyContext();
      const request = dto.monthly_services;
      await registerMonthlyContractTx(tx, context, {
        invoice_id: header.id,
        idempotency_key: request.idempotency_key,
        domestic_monthly_service_confirmed:
          request.domestic_monthly_service_confirmed,
        separately_agreed_periods_confirmed:
          request.separately_agreed_periods_confirmed,
        evidence: await loadServiceEvidence(tx, request.evidence),
      });
      for (const attestation of request.completed_items ?? []) {
        const item = items.find((i) => i.id === attestation.item_id)!;
        await appendMonthlyEventTx(tx, context, {
          invoice_id: header.id,
          idempotency_key: attestation.idempotency_key,
          command: {
            type: 'complete',
            item_id: item.id,
            date: item.service_period_end,
            completed_confirmed: true,
          },
          evidence: await loadServiceEvidence(tx, attestation.evidence),
        });
      }
    }
    await writeAudit(tx, {
      actor,
      action: 'invoice.finalize',
      entity: 'invoice',
      entityId: header.id,
      before: { status: header.status },
      after: {
        status,
        number,
        xml_sha256: xmlHash,
        pdf_sha256: pdfHash,
        tax_method: taxMethod(frozen),
        invoice_format: header.invoice_format,
        pdf_business_case: header.pdf_business_case,
        pdf_recipient_consent: header.pdf_recipient_consent,
        ...(reverseCharge
          ? {
              business_case: EU_REVERSE_CHARGE,
              document_settings: header.document_settings,
            }
          : {}),
        pending_tax: header.pending_tax ?? null,
        pending_tax_fingerprint: header.pending_tax_fingerprint ?? null,
        monthly_services_request: dto.monthly_services ? dto : null,
        attachments: attachmentOriginals.map(
          (attachment) => attachment.metadata,
        ),
      },
    });
  }

  /** The EU service posts into the recapitulative statement, which a small
   * business does not file (§ 18a Abs. 4 UStG). */
  private async assertNoSmallBusinessTx(
    tx: DbExecutor,
    header: InvoiceRow,
    items: ItemRow[],
  ): Promise<void> {
    const profiles = await new LegalFormsService(this.databaseService).profiles(
      tx,
    );
    if (
      items.some(
        (item) =>
          explainingProfile(
            profiles,
            str(item.service_period_end) || str(header.delivery_date),
          )?.vat_status === 'small_business',
      )
    )
      throw new BadRequestException({
        error: 'small_business_abroad_unsupported',
        message:
          'Als Kleinunternehmer lassen sich Dienstleistungen an Unternehmen im Ausland noch nicht abrechnen.',
      });
  }

  /** VAT on an invoice of a small business is owed although it is not due,
   * § 14c UStG. */
  private async assertNotTaxedTx(
    tx: DbExecutor,
    header: InvoiceRow,
    items: ItemRow[],
  ): Promise<void> {
    const taxed = items.filter((item) => Number(item.tax_rate) > 0);
    if (!taxed.length) return;
    const profiles = await new LegalFormsService(this.databaseService).profiles(
      tx,
    );
    if (
      taxed.some(
        (item) =>
          explainingProfile(
            profiles,
            str(item.service_period_end) || str(header.delivery_date),
          )?.vat_status === 'small_business',
      )
    )
      throw new BadRequestException({
        error: 'small_business_taxed_line',
        message:
          'Laut Unternehmensprofil gilt am Leistungsdatum die Kleinunternehmerregelung. Setze die Umsatzsteuer der Positionen auf 0 %.',
      });
  }

  /** § 19 UStG needs a profile that says so on every service date. Without any
   * profile the tax regime stays closed as before. */
  private async smallBusinessHeader(
    tx: DbExecutor,
    header: InvoiceRow,
    items: ItemRow[],
    dto: FinalizeInvoiceDto,
  ): Promise<InvoiceRow> {
    const profiles = await new LegalFormsService(this.databaseService).profiles(
      tx,
    );
    if (!profiles.length)
      throw new RequiredFieldsError('finalization', [
        issue('document_settings.tax_regime', 'unsupported', 'format'),
      ]);
    if (dto.monthly_services)
      throw new BadRequestException({
        error: 'small_business_monthly_services_unsupported',
        message:
          'Monatsleistungen lassen sich nicht mit der Kleinunternehmerregelung verbinden.',
      });
    const states = items.map((item) =>
      explainingProfile(
        profiles,
        str(item.service_period_end) || str(header.delivery_date),
      ),
    );
    const state = states[0];
    if (!state || states.some((p) => p?.vat_status !== 'small_business'))
      throw new BadRequestException({
        error: 'small_business_profile_required',
        message:
          'Laut Unternehmensprofil gilt die Kleinunternehmerregelung am Leistungsdatum nicht. Prüfe die Steuerregelung der Rechnung.',
      });
    const settings = header.document_settings ?? {};
    return {
      ...header,
      document_settings: {
        ...settings,
        tax_exemption_reason: settings.tax_exemption_reason?.trim()
          ? settings.tax_exemption_reason
          : SMALL_BUSINESS_STATEMENT,
      },
      seller_snapshot: {
        ...header.seller_snapshot,
        tax_profile_id: state.id,
        // The first state also covers the days before it.
        tax_profile_valid_from: [
          state.valid_from,
          str(header.delivery_date),
          ...items.map((item) => str(item.service_period_end)),
        ]
          .filter(Boolean)
          .sort()[0],
      },
    };
  }

  private async assertNotMonthly(tx: DbExecutor, id: string) {
    if (await isMonthlyInvoice(tx, id))
      throw new ConflictException({ error: 'use_monthly_service_events' });
  }
  async serviceLedger(id: string) {
    return monthlyBoundary(async () => {
      const context = { tenant_id: tenantId(), actor: currentTenant().email };
      const ledger = await readMonthlyLedger(this.db, context, id);
      return {
        ...ledger,
        events: await Promise.all(
          ledger.events.map(async (event) => ({
            ...event,
            journal_state: await readMonthlyEventJournal(
              this.db,
              context,
              event,
            ),
          })),
        ),
      };
    });
  }
  private async appendServiceTx(
    tx: DbExecutor,
    id: string,
    dto: ServiceEventDto,
    auth?: AuthContext,
  ) {
    const context = monthlyContext(auth);
    assertServiceCommand(dto.command);
    const header = await this.lockHeader(tx, id);
    await assertRegisteredMonthlyOriginal(
      tx,
      header,
      serviceItems(await this.loadItems(id, tx)),
    );
    const event = await appendMonthlyEventTx(tx, context, {
      invoice_id: id,
      idempotency_key: dto.idempotency_key,
      command: { ...dto.command },
      source_bank_id: dto.source_bank_id,
      evidence: await loadServiceEvidence(tx, dto.evidence),
    });
    const ledger = await readMonthlyLedger(tx, context, id);
    const balance = monthlyBalances(ledger.state);
    const paid = ledger.state.receipts.reduce(
      (n, r) => n + BigInt(r.gross),
      0n,
    );
    const status =
      balance.remaining === 0 ? 'paid' : paid > 0n ? 'partial' : header.status;
    if (status !== header.status)
      await tx.execute(
        sql`update invoices set status=${status},updated_at=now() where id=${id} and tenant_id=${tenantId()}`,
      );
    return event;
  }
  async serviceEvent(id: string, dto: ServiceEventDto, auth?: AuthContext) {
    monthlyContext(auth);
    return monthlyBoundary(() =>
      this.databaseService.transaction(async (tx) => {
        await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
        return this.appendServiceTx(tx, id, dto, auth);
      }),
    );
  }

  // -- Zahlungszuordnung aus Bankumsätzen --------------------------------

  /** Schreibfreie Prüfung, welche Bankeingänge zu welchen offenen Rechnungen passen. */
  async paymentMatches(bankId?: string): Promise<{
    matches: PaymentMatch[];
    summary: { auto: number; proposal: number; none: number };
  }> {
    if (bankId !== undefined && !UUID_RE.test(bankId))
      throw new BadRequestException({ error: 'invalid_bank_id' });
    const matches = await this.databaseService.transaction((tx) =>
      findPaymentMatches(tx, bankId === undefined ? null : [bankId]),
    );
    if (bankId !== undefined && !matches.length)
      throw new NotFoundException({ error: 'not_found' });
    const count = (d: PaymentMatch['decision']) =>
      matches.filter((m) => m.decision === d).length;
    return {
      matches,
      summary: {
        auto: count('auto'),
        proposal: count('proposal'),
        none: count('none'),
      },
    };
  }

  /**
   * Bucht genau einen eindeutigen Treffer über den bestehenden Zahlungsvertrag.
   * Bereits zugeordnete Bankköpfe liefern ihre vorhandene Zahlung zurück, ohne
   * erneut zu schreiben; Vorschläge werden abgewiesen.
   */
  async applyPaymentMatch(
    bankId: string,
    actor: string,
    auth?: AuthContext,
  ): Promise<Record<string, unknown>> {
    if (!UUID_RE.test(bankId))
      throw new BadRequestException({ error: 'invalid_bank_id' });
    const existing = await this.db.execute(
      sql`select id, invoice_id, booking_id, amount::text as amount, paid_at::text as paid_at from invoice_payments where tenant_id = ${tenantId()} and booking_id = ${bankId}`,
    );
    if (existing.rows.length)
      return { status: 'already_allocated', payments: existing.rows };
    const [match] = await this.databaseService.transaction((tx) =>
      findPaymentMatches(tx, [bankId]),
    );
    if (!match) throw new NotFoundException({ error: 'not_found' });
    if (match.decision !== 'auto' || !match.payment)
      throw new ConflictException({
        error: 'payment_match_not_unique',
        decision: match.decision,
        reasons: match.reasons,
        candidates: match.candidates,
      });
    const dto: PaymentDto = {
      booking_id: bankId,
      amount: match.payment.amount,
      paid_at: match.payment.paid_at,
      // Der Bankkopf ist der natürliche Wiederholungsschlüssel: ein zweiter
      // Apply-Aufruf ist ein Replay derselben Zahlung, nie eine zweite.
      idempotency_key: bankId,
    };
    const result = await this.addPayment(
      match.payment.invoice_id,
      dto,
      actor,
      auth,
    );
    return { status: 'applied', match, ...result };
  }

  /**
   * Nach einem Bankimport: eindeutige Treffer der neu importierten Bankköpfe
   * zuordnen. Fehler einzelner Zuordnungen brechen den Import nicht ab.
   */
  async applyImportedPaymentMatches(
    bankIds: string[],
    actor: string,
    auth?: AuthContext,
  ): Promise<
    Array<{
      bank_id: string;
      status: 'applied' | 'proposal' | 'error';
      invoice_id?: string;
      reasons?: string[];
      error?: string;
    }>
  > {
    if (!bankIds.length) return [];
    const matches = await this.databaseService.transaction((tx) =>
      findPaymentMatches(tx, bankIds),
    );
    const out: Array<{
      bank_id: string;
      status: 'applied' | 'proposal' | 'error';
      invoice_id?: string;
      reasons?: string[];
      error?: string;
    }> = [];
    for (const m of matches) {
      if (m.decision === 'none' || m.reasons.includes('bank_already_allocated'))
        continue;
      if (m.decision === 'proposal' || !m.payment) {
        out.push({
          bank_id: m.bank_id,
          status: 'proposal',
          reasons: m.reasons,
        });
        continue;
      }
      try {
        await this.applyPaymentMatch(m.bank_id, actor, auth);
        out.push({
          bank_id: m.bank_id,
          status: 'applied',
          invoice_id: m.payment.invoice_id,
        });
      } catch (error) {
        const body =
          error instanceof Error && 'getResponse' in error
            ? (error as { getResponse(): unknown }).getResponse()
            : null;
        const code =
          body && typeof body === 'object' && 'error' in body
            ? String(body.error)
            : 'payment_failed';
        out.push({
          bank_id: m.bank_id,
          status: 'error',
          invoice_id: m.payment.invoice_id,
          error: code,
        });
      }
    }
    return out;
  }

  async addPayment(
    id: string,
    dto: PaymentDto,
    actor: string,
    auth?: AuthContext,
  ): Promise<{
    payment: Record<string, unknown>;
    invoice: InvoiceResponse;
    settlement: {
      bank_booked: boolean;
      groups: number;
      journal_status: string;
      posted: boolean;
      journal_ids: string[];
    };
    replayed: boolean;
    warnings: string[];
  }> {
    const monthlyPayment = await monthlyBoundary(() =>
      this.databaseService.transaction(async (tx) => {
        await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
        const header = await this.lockHeader(tx, id);
        if (!(await isMonthlyInvoice(tx, id))) return null;
        monthlyContext(auth);
        if (dto.booking_id !== undefined || dto.bank_account_id !== undefined)
          throw new BadRequestException({ error: 'use_monthly_bank_source' });
        if (
          !dto.idempotency_key ||
          !dto.evidence ||
          !dto.allocations?.length ||
          !dto.paid_at
        )
          throw new BadRequestException({
            error: 'monthly_receipt_fields_required',
          });
        if (
          dto.allocations.some(
            (a) => !Number.isSafeInteger(a.gross) || a.gross <= 0,
          )
        )
          throw new BadRequestException({ error: 'invalid_amount' });
        const amount = Number(
          dto.allocations.reduce((n, a) => n + BigInt(a.gross), 0n),
        );
        if (
          !Number.isSafeInteger(amount) ||
          (dto.amount !== undefined &&
            parseMinorInput(dto.amount, 'amount') !== amount) ||
          (dto.amount_eur !== undefined &&
            parseEuroInput(dto.amount_eur, 'amount') !== amount)
        )
          throw new BadRequestException({
            error: 'monthly_allocation_total_mismatch',
          });
        const event = await this.appendServiceTx(
          tx,
          id,
          {
            idempotency_key: dto.idempotency_key,
            source_bank_id: dto.source_bank_id,
            evidence: dto.evidence,
            command: {
              type: 'receipt',
              date: dto.paid_at,
              allocations: dto.allocations,
            },
          },
          auth,
        );
        return { event, amount, header };
      }),
    );
    if (monthlyPayment)
      return {
        payment: {
          id: monthlyPayment.event.invoice_payment_id,
          booking_id: monthlyPayment.event.source_bank_id,
          amount: monthlyPayment.amount,
          amount_eur: toEur(monthlyPayment.amount),
          paid_at: dto.paid_at,
        },
        invoice: await this.get(id),
        settlement: {
          ...monthlyPayment.event.journal_state,
          bank_booked: monthlyPayment.event.journal_state.posted,
          groups: monthlyPayment.event.pairs.length,
        },
        replayed: monthlyPayment.event.replayed,
        warnings: [],
      };
    const amount =
      dto.amount !== undefined
        ? parseMinorInput(dto.amount, 'amount')
        : parseEuroInput(dto.amount_eur, 'amount');
    if (!Number.isSafeInteger(amount) || amount <= 0)
      throw new BadRequestException({ error: 'invalid_amount' });
    const paidAt = dto.paid_at ?? todayIso();
    assertDate(paidAt, 'paid_at');
    if (paidAt > todayIso())
      throw new BadRequestException({ error: 'future_payment_date' });
    const paymentId = randomUUID();
    // Dauerhafter Befehls-Replay wie beim Posting-Vertrag: derselbe Schlüssel
    // mit demselben Inhalt liefert das bestätigte Ergebnis; derselbe Schlüssel
    // mit anderem Inhalt wird abgewiesen. Ein unklares Netzwerkresultat führt
    // damit nie zu einer zweiten Zahlung.
    if (dto.idempotency_key !== undefined)
      assertIdempotencyKey(dto.idempotency_key);
    const commandHash = paymentCommandHash(id, dto, amount, paidAt);
    const result = await this.databaseService.transaction(async (tx) => {
      // Der Monatscheck hat seine Transaktion bereits beendet. Replay und
      // Zahlung müssen unter derselben Mandantensperre geprüft werden,
      // bevor Rechnungs- oder Bankzeilen gesperrt werden.
      await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
      if (dto.idempotency_key !== undefined) {
        const previous = await this.paymentCommand(tx, dto.idempotency_key);
        if (previous) {
          if (previous.invoice_id !== id || previous.hash !== commandHash)
            throw new ConflictException({ error: 'idempotency_conflict' });
          if (
            !Number.isSafeInteger(previous.amount) ||
            previous.amount !== amount ||
            previous.paid_at !== paidAt
          )
            throw new ConflictException({ error: 'idempotency_conflict' });
          return {
            bookingId: previous.booking_id,
            groups: previous.groups,
            excess: previous.excess,
            replayed: true,
            paymentId: previous.payment_id,
          };
        }
      }
      const header = await this.lockHeader(tx, id);
      await this.assertNotMonthly(tx, id);
      if (
        header.document_type === 'quote' ||
        !['final', 'sent', 'partial', 'overdue', 'paid'].includes(header.status)
      )
        throw new BadRequestException({ error: 'invoice_not_payable' });
      const items = await this.loadItems(id, tx);
      assertCompletedOriginal(header, items);
      if (
        paidAt <
        (header.pending_tax?.service_period_end ?? str(header.issue_date))
      )
        throw new BadRequestException({
          error: 'prepayment_requires_separate_workflow',
        });
      await assertPeriodOpen(tx, paidAt);
      const marked = await tx.execute(
        sql`select 1 from bookings where tenant_id=${tenantId()} and invoice_id=${id} and posting_kind='invoice-revenue' and tax_context->'invoice_service'->>'version'='ordinary-service-v1' limit 1`,
      );
      const groups = marked.rows.length
        ? serviceGroups(header, items)
        : rateGroups(items, header.document_settings?.discount).sort(
            (a, b) => a.rateKey - b.rateKey,
          );
      await this.assertInvoiceSourcesTx(tx, header);
      // The reverse-charge consideration is reported for the service period;
      // an advance would need its own reporting rule.
      if (
        isEuReverseCharge(header) &&
        groups.some((g) => !g.service || paidAt < g.service.service_date)
      )
        throw new BadRequestException({
          error: 'prepayment_requires_separate_workflow',
        });
      const paidRes = await tx.execute(
        sql`select coalesce(sum(amount), 0) as paid from invoice_payments where invoice_id = ${id} and tenant_id = ${tenantId()}`,
      );
      const paid = num((paidRes.rows[0] as { paid: unknown }).paid);
      const gross = num(header.gross_total);
      const allocated = Math.min(amount, Math.max(0, gross - paid));
      const excess = amount - allocated;
      const bank = await this.paymentBankTx(tx, dto, amount, paidAt);
      const debtor = await this.requireCoa(tx, DEBTOR_ACCOUNT_NUMBER);
      const existing = await tx.execute(
        sql`select tax_rate, tax_context->'invoice_service'->>'item_id' as item_id, sum(amount) as gross, sum(tax_amount) as tax from bookings where tenant_id = ${tenantId()} and invoice_id = ${header.id} and posting_kind = 'invoice-payment' and (status='posted' or (status='draft' and journal_draft_version='period-lock-v1' and journal_group_id is not null)) and reversal_of is null group by tax_rate,tax_context->'invoice_service'->>'item_id'`,
      );
      const prior = new Map(
        (
          existing.rows as Array<{
            tax_rate: string;
            item_id: string | null;
            gross: string;
            tax: string;
          }>
        ).map((r) => [
          r.item_id ?? String(r.tax_rate),
          { gross: num(r.gross), tax: num(r.tax) },
        ]),
      );
      const remaining = groups.map(
        (g) =>
          g.gross -
          (prior.get(g.service?.item_id ?? String(g.ratePct))?.gross ?? 0),
      );
      const parts = allocateProportionally(allocated, remaining);
      let firstBooking: string | null = null;
      for (let i = 0; i < groups.length; i++) {
        const group = groups[i];
        const part = parts[i];
        if (!group || !part) continue;
        const prev = prior.get(
          group.service?.item_id ?? String(group.ratePct),
        ) ?? { gross: 0, tax: 0 };
        const tax =
          roundRatio(group.tax, prev.gross + part, group.gross) - prev.tax;
        const booking = await this.postPairTx(tx, header, actor, {
          date: paidAt,
          debit: bank,
          credit: debtor,
          amount: part,
          tax,
          rate: group.ratePct,
          kind: 'invoice-payment',
          service: group.service,
          paymentId,
          parent: dto.booking_id,
        });
        firstBooking ??= booking;
        // The advance accounts belong to 7 % and 19 %. An early receipt of a
        // small business stays a credit balance of the customer until then.
        if (
          group.service &&
          paidAt < group.service.service_date &&
          !isSmallBusiness(header)
        ) {
          const advances = await this.requireCoa(
            tx,
            group.ratePct === 7 ? '3260' : '3272',
          );
          const base = { paymentId, service: group.service };
          if (part - tax) {
            await this.postPairTx(tx, header, actor, {
              ...base,
              date: paidAt,
              debit: debtor,
              credit: advances,
              amount: part - tax,
              kind: 'invoice-advance',
            });
            await this.postPairTx(tx, header, actor, {
              ...base,
              date: group.service.service_date,
              debit: advances,
              credit: debtor,
              amount: part - tax,
              kind: 'invoice-advance-settlement',
              groupId: group.service.item_id,
            });
          }
          if (tax) {
            await this.postPairTx(tx, header, actor, {
              ...base,
              date: paidAt,
              debit: debtor,
              credit: await this.requireCoa(tx, dueVat(group.ratePct)),
              amount: tax,
              kind: 'invoice-advance-vat',
            });
            await this.postPairTx(tx, header, actor, {
              ...base,
              date: group.service.service_date,
              debit: await this.requireCoa(
                tx,
                taxMethod(header) === 'ist'
                  ? deferredVat(group.ratePct)
                  : dueVat(group.ratePct),
              ),
              credit: debtor,
              amount: tax,
              kind: 'invoice-advance-settlement',
              groupId: group.service.item_id,
            });
          }
        } else if (taxMethod(header) === 'ist' && tax !== 0) {
          await this.postPairTx(tx, header, actor, {
            date: paidAt,
            debit: await this.requireCoa(tx, deferredVat(group.ratePct)),
            credit: await this.requireCoa(tx, dueVat(group.ratePct)),
            amount: tax,
            kind: 'invoice-vat-transfer',
            paymentId,
          });
        }
      }
      if (excess > 0) {
        const booking = await this.postPairTx(tx, header, actor, {
          date: paidAt,
          debit: bank,
          credit: await this.requireCoa(tx, '3500'),
          amount: excess,
          kind: 'invoice-overpayment',
          paymentId,
          parent: dto.booking_id,
        });
        firstBooking ??= booking;
      }
      const bookingId = dto.booking_id ?? firstBooking;
      await tx.execute(
        sql`insert into invoice_payments (id, tenant_id, invoice_id, booking_id, amount, paid_at) values (${paymentId}, ${tenantId()}, ${id}, ${bookingId}, ${amount}, ${paidAt})`,
      );
      const status = paid + amount >= gross ? 'paid' : 'partial';
      await tx.execute(
        sql`update invoices set status = ${status}, updated_at = now() where id = ${id} and tenant_id = ${tenantId()}`,
      );
      await writeAudit(tx, {
        actor,
        action: 'invoice.payment',
        entity: 'invoice',
        entityId: id,
        after: {
          payment: paymentId,
          booking_id: bookingId,
          amount,
          paid_at: paidAt,
          allocated,
          overpayment: excess,
          status,
        },
      });
      if (dto.idempotency_key !== undefined)
        await writeAudit(tx, {
          actor,
          action: 'invoice.payment.committed',
          entity: 'invoice_payment_command',
          entityId: dto.idempotency_key,
          after: {
            invoice_id: id,
            payment_id: paymentId,
            hash: commandHash,
            amount,
            paid_at: paidAt,
            booking_id: bookingId,
            groups: groups.length,
            excess,
          } satisfies PaymentCommand,
        });
      return {
        bookingId,
        groups: groups.length,
        excess,
        replayed: false,
        paymentId,
      };
    });
    const journal = await readInvoiceJournal(
      this.db,
      tenantId(),
      sql`invoice_id=${id} and invoice_payment_id=${result.paymentId} and posting_kind in ('invoice-payment','invoice-overpayment','invoice-vat-transfer','invoice-advance','invoice-advance-vat')`,
    );
    return {
      payment: {
        id: result.paymentId,
        booking_id: result.bookingId,
        amount,
        amount_eur: toEur(amount),
        paid_at: paidAt,
      },
      invoice: await this.get(id),
      settlement: {
        ...journal,
        bank_booked: journal.posted,
        groups: result.groups,
      },
      replayed: result.replayed,
      warnings: result.excess > 0 ? ['overpayment'] : [],
    };
  }

  async convertToInvoice(id: string, actor: string): Promise<InvoiceResponse> {
    const invoiceId = await this.databaseService.transaction(async (tx) => {
      const header = await this.lockHeader(tx, id);
      if (header.document_type !== 'quote')
        throw new BadRequestException({ error: 'not_a_quote' });
      const existing = await tx.execute(
        sql`select id from invoices where source_quote_id = ${id} and tenant_id = ${tenantId()}`,
      );
      if (existing.rows.length) {
        const targetId = (existing.rows[0] as { id: string }).id;
        if ((await readWorkflowRemoval(tx, 'invoice', targetId)).archived)
          throw new ConflictException({
            error: 'command_result_deleted',
            id: targetId,
            archived: true,
            deleted: true,
          });
        await assertWorkflowRecordActive(tx, 'invoice', targetId);
        return targetId;
      }
      if (!['draft', 'sent', 'accepted'].includes(header.status))
        throw new BadRequestException({ error: 'quote_not_convertible' });
      const items = await this.loadItems(id, tx);
      const context = await this.requiredFields.currentContext(
        tx,
        header.contact_id,
        header.seller_contact_id ?? undefined,
      );
      const prepared = prepareDraft(
        {
          contact_id: header.contact_id,
          seller_contact_id: header.seller_contact_id ?? undefined,
          issue_date: header.issue_date,
          delivery_date: header.delivery_date,
          payment_terms: header.payment_terms,
          ...(header.due_date ? { due_date: header.due_date } : {}),
          notes: header.notes ?? '',
          // Quote texts and the document discount carry over to the invoice.
          ...(header.document_settings
            ? { document_settings: header.document_settings }
            : {}),
          buyer_reference: header.buyer_snapshot.buyer_reference,
          items: items.map((it) => ({
            ...it,
            net_price: Number(it.net_price),
          })),
        },
        context,
      );
      const target = await this.requiredFields.withProfile(tx, prepared);
      target.seller_snapshot.tax_method = invoiceTaxMethod(
        target.seller_snapshot,
      );
      if (header.status === 'draft')
        await this.freezeTx(tx, header, actor, 'sent');
      const newId = randomUUID();
      const number = `DRAFT-${newId}`;
      // New invoices default to ZUGFeRD, like POST and template copies.
      await tx.execute(sql`insert into invoices (id, tenant_id, document_type, number, status, invoice_format, seller_snapshot, buyer_snapshot, contact_id, seller_contact_id, payment_terms, source_quote_id, issue_date, due_date, delivery_date, notes, document_settings, net_total, tax_total, gross_total)
        values (${newId}, ${tenantId()}, 'invoice', ${number}, 'draft', 'zugferd', ${JSON.stringify(target.seller_snapshot)}, ${JSON.stringify(target.buyer_snapshot)}, ${target.contact_id}, ${target.seller_contact_id}, ${target.payment_terms == null ? null : JSON.stringify(target.payment_terms)}, ${id}, ${target.issue_date}, ${target.due_date}, ${target.delivery_date ?? null}, ${target.notes}, ${target.document_settings ? JSON.stringify(target.document_settings) : null}, ${target.net_total}, ${target.tax_total}, ${target.gross_total})`);
      await this.insertItems(newId, target.items, tx);
      await tx.execute(
        sql`update invoices set status = 'accepted', updated_at = now() where id = ${id} and tenant_id = ${tenantId()}`,
      );
      await writeAudit(tx, {
        actor,
        action: 'invoice.convert',
        entity: 'invoice',
        entityId: newId,
        after: { source_quote_id: id, number },
      });
      return newId;
    });
    return this.get(invoiceId);
  }

  // -- PDF / XRechnung / Versand ----------------------------------------------

  /**
   * Quotes are PDF offers, not e-invoices: they take the text and discount
   * part of document_settings (subject, header_text, footer_text, discount)
   * and nothing that belongs to issuing an invoice. undefined keeps the
   * stored settings, null clears them, an object replaces them.
   */
  private quoteSettings(
    dto: CreateInvoiceDto | UpdateInvoiceDto,
  ): DocumentSettings | null | undefined {
    for (const key of ['recipient', 'document_ids'] as const)
      if (dto[key] !== undefined && dto[key] !== null)
        fail('draft', key, 'unsupported');
    const raw = dto.document_settings as unknown;
    if (raw === undefined || raw === null) return raw;
    const object = record(raw);
    if (!object) fail('draft', 'document_settings', 'invalid');
    const issues: FieldIssue[] = [];
    for (const key of Object.keys(object))
      if (
        !QUOTE_SETTING_KEYS.includes(key as (typeof QUOTE_SETTING_KEYS)[number])
      )
        issues.push(issue(`document_settings.${key}`, 'unsupported'));
    const settings: DocumentSettings = {};
    for (const [key, max] of [
      ['subject', 300],
      ['header_text', 10000],
      ['footer_text', 10000],
    ] as const) {
      const text = optionalText(
        object[key],
        `document_settings.${key}`,
        max,
        issues,
      );
      if (text) settings[key] = text;
    }
    const discount = discountField(
      object.discount,
      'document_settings.discount',
      issues,
    );
    if (discount) settings.discount = discount;
    if (issues.length) throw new RequiredFieldsError('draft', issues);
    return Object.keys(settings).length ? settings : null;
  }

  /**
   * One merge rule for quote create, update and preview: undefined keeps the
   * stored value, null clears it. A sent contact_id refreshes the buyer
   * address with the same reader as invoice drafts (billing address first).
   */
  private async quoteContent(
    exec: DbExecutor,
    dto: CreateInvoiceDto | UpdateInvoiceDto,
    header?: InvoiceRow,
  ) {
    const settingsInput = this.quoteSettings(dto);
    const chosen =
      settingsInput === undefined
        ? (header?.document_settings ?? null)
        : settingsInput;
    const seller =
      dto.seller_snapshot ??
      header?.seller_snapshot ??
      (await this.quoteSellerSnapshot(dto));
    const contactId =
      dto.contact_id !== undefined
        ? dto.contact_id
        : (header?.contact_id ?? null);
    let buyerBase = dto.buyer_snapshot;
    if (!buyerBase && header && dto.contact_id === undefined)
      buyerBase = header.buyer_snapshot;
    else if (!buyerBase && contactId) {
      buyerBase = await this.requiredFields.party(
        exec,
        contactId,
        'customer',
        false,
      );
      if (!buyerBase) throw new NotFoundException({ error: 'not_found' });
    }
    const storedReference = header?.buyer_snapshot?.buyer_reference;
    const buyer = withBuyerReference(
      buyerBase ?? {},
      dto.buyer_reference ??
        (typeof storedReference === 'string' &&
        buyerBase !== header?.buyer_snapshot
          ? storedReference
          : undefined),
    );
    assertSnapshots(seller, buyer);
    const items =
      dto.items !== undefined || !header
        ? this.normalizeItems(dto.items ?? [])
        : (await this.loadItems(header.id, exec)).map((it) => ({
            article_id: it.article_id,
            name: it.name ?? null,
            discount: it.discount ?? null,
            description: it.description,
            quantity: str(it.quantity),
            unit: str(it.unit, 'Stk'),
            net_price: num(it.net_price),
            tax_rate: str(it.tax_rate),
            service_period_start: it.service_period_start ?? null,
            service_period_end: it.service_period_end ?? null,
            tax_exemption_reason: it.tax_exemption_reason ?? null,
          }));
    // A new quote of a small business names the exemption like its invoice.
    const smallBusiness = header
      ? isSmallBusiness(header)
      : explainingProfile(
          await new LegalFormsService(this.databaseService).profiles(exec),
          dto.issue_date ?? todayIso(),
        )?.vat_status === 'small_business';
    const settings = smallBusiness
      ? smallBusinessSettings(
          chosen && {
            ...chosen,
            tax_regime: undefined,
            tax_exemption_reason:
              header?.document_settings?.tax_exemption_reason,
          },
          items,
        )
      : chosen;
    const totals = computeTotals(items, settings?.discount);
    const keep = <T>(value: T | undefined, current: T): T =>
      value !== undefined ? value : current;
    return {
      settings,
      seller,
      buyer,
      items,
      totals,
      contact_id: contactId,
      seller_contact_id:
        dto.seller_contact_id ?? header?.seller_contact_id ?? null,
      issue_date: keep(dto.issue_date, header?.issue_date ?? null),
      due_date: keep(dto.due_date, header?.due_date ?? null),
      valid_until: keep(dto.valid_until, header?.valid_until ?? null),
      delivery_date: keep(dto.delivery_date, header?.delivery_date ?? null),
      payment_terms: keep(
        dto.payment_terms as unknown,
        header?.payment_terms ?? null,
      ),
      notes:
        dto.notes !== undefined ? (dto.notes ?? '') : str(header?.notes ?? ''),
    };
  }

  /** Live PDF of an unsaved quote; writes nothing. */
  async previewQuote(dto: PreviewInvoiceDto): Promise<Buffer> {
    for (const key of ['idempotency_key', 'expected_version'])
      if ((dto as Record<string, unknown>)[key] !== undefined)
        fail('draft', key, 'forbidden');
    let header: InvoiceRow | undefined;
    if (dto.invoice_id !== undefined) {
      header = await this.loadHeader(String(dto.invoice_id));
      if (header.document_type !== 'quote' || header.status !== 'draft')
        throw new ConflictException({ error: 'invoice_locked' });
    }
    const quote = await this.quoteContent(this.db, dto, header);
    const invoice = this.mapHeader({
      ...(header ?? {}),
      id: header?.id ?? '',
      document_type: 'quote',
      number: '',
      status: 'draft',
      source_quote_id: null,
      seller_snapshot: quote.seller,
      buyer_snapshot: quote.buyer,
      contact_id: quote.contact_id,
      seller_contact_id: quote.seller_contact_id,
      payment_terms: quote.payment_terms,
      issue_date: quote.issue_date,
      due_date: quote.due_date,
      valid_until: quote.valid_until,
      delivery_date: quote.delivery_date,
      notes: quote.notes,
      document_settings: quote.settings,
      net_total: quote.totals.net_total,
      tax_total: quote.totals.tax_total,
      gross_total: quote.totals.gross_total,
      finalized_xml: null,
      finalized_pdf_b64: null,
      xml_sha256: null,
      pdf_sha256: null,
      created_at: '',
      updated_at: '',
    });
    invoice.items = mapItems(
      quote.items.map((item, index) => ({
        ...item,
        id: '',
        invoice_id: '',
        position: index + 1,
      })),
      quote.settings?.discount,
    );
    return buildPdfBuffer(invoicePeriodView(invoice));
  }

  async preview(dto: PreviewInvoiceDto): Promise<Buffer> {
    if (dto.document_type === 'quote') return this.previewQuote(dto);
    const fields = await this.requiredFields.previewDraft({ ...dto });
    const invoice = this.mapHeader({
      ...fields,
      id: dto.invoice_id ?? '',
      document_type: 'invoice',
      number: '',
      status: 'draft',
      source_quote_id: null,
      valid_until: fields.valid_until,
      delivery_date: fields.delivery_date ?? null,
      finalized_xml: null,
      finalized_pdf_b64: null,
      xml_sha256: null,
      pdf_sha256: null,
      created_at: '',
      updated_at: '',
    });
    invoice.items = mapItems(
      fields.items.map((item, index) => ({
        ...item,
        id: '',
        invoice_id: '',
        position: index + 1,
      })),
      fields.document_settings?.discount,
    );
    return buildPdfBuffer(invoicePeriodView(invoice));
  }

  async listAttachments() {
    return new DocumentsService(this.databaseService).list(
      'invoice_attachment',
    );
  }

  async uploadAttachment(file: Express.Multer.File) {
    return new DocumentsService(this.databaseService).uploadInvoiceAttachment(
      file,
    );
  }

  async getAttachmentFile(id: string, documentId: string) {
    return this.databaseService.transaction((tx) =>
      invoiceAttachmentFile(tx, id, documentId),
    );
  }

  async getPdf(
    id: string,
    exec: DbExecutor = this.db,
  ): Promise<{ filename: string; buffer: Buffer }> {
    const invoice = await this.withOriginals(id, exec);
    const filename = `${invoice.document_type === 'quote' ? 'Angebot' : 'Rechnung'}-${invoice.number}.pdf`;
    if (invoice.status === 'draft')
      return {
        filename,
        buffer: await buildPdfBuffer(invoicePeriodView(invoice)),
      };
    if (!invoice.finalized_pdf_b64 || !invoice.pdf_sha256)
      throw new ConflictException({ error: 'invoice_original_missing' });
    const buffer = Buffer.from(invoice.finalized_pdf_b64, 'base64');
    if (
      createHash('sha256').update(buffer).digest('hex') !== invoice.pdf_sha256
    )
      throw new ConflictException({ error: 'invoice_original_corrupt' });
    return { filename, buffer };
  }

  async getZugferd(
    id: string,
    exec: DbExecutor = this.db,
  ): Promise<{ filename: string; buffer: Buffer }> {
    const invoice = await this.withOriginals(id, exec);
    if (invoice.document_type === 'quote')
      throw new BadRequestException({ error: 'zugferd_invoice_only' });
    const filename = `Rechnung-${invoice.number}.pdf`;
    if (invoice.status === 'draft') {
      const plain = await buildPdfBuffer(invoicePeriodView(invoice));
      return {
        filename,
        buffer: (await buildZugferdHybrid(invoice, plain)).pdf,
      };
    }
    if (invoice.invoice_format !== 'zugferd')
      throw new BadRequestException({ error: 'invoice_format_not_supported' });
    if (!invoice.finalized_pdf_b64 || !invoice.pdf_sha256)
      throw new ConflictException({ error: 'invoice_original_missing' });
    const buffer = Buffer.from(invoice.finalized_pdf_b64, 'base64');
    if (
      createHash('sha256').update(buffer).digest('hex') !== invoice.pdf_sha256
    )
      throw new ConflictException({ error: 'invoice_original_corrupt' });
    return { filename, buffer };
  }

  async getZugferdXml(id: string, exec: DbExecutor = this.db): Promise<string> {
    const invoice = await this.withOriginals(id, exec);
    if (invoice.document_type === 'quote')
      throw new BadRequestException({ error: 'zugferd_invoice_only' });
    if (invoice.status === 'draft') {
      assertEditorFinalization(invoice, invoice.items, 'zugferd');
      return buildZugferdXml(invoice);
    }
    if (invoice.invoice_format !== 'zugferd')
      throw new BadRequestException({ error: 'invoice_format_not_supported' });
    if (!invoice.finalized_xml || !invoice.xml_sha256)
      throw new ConflictException({ error: 'invoice_original_missing' });
    if (
      createHash('sha256').update(invoice.finalized_xml).digest('hex') !==
      invoice.xml_sha256
    )
      throw new ConflictException({ error: 'invoice_original_corrupt' });
    return invoice.finalized_xml;
  }

  async getXrechnung(id: string, exec: DbExecutor = this.db): Promise<string> {
    const invoice = await this.withOriginals(id, exec);
    if (invoice.document_type === 'quote')
      throw new BadRequestException({ error: 'xrechnung_invoice_only' });
    // A draft's stored format is only its default; both previews stay available.
    if (invoice.status === 'draft') {
      assertEditorFinalization(invoice, invoice.items, 'xrechnung');
      return buildXrechnungXml(invoice);
    }
    if (
      invoice.invoice_format === 'pdf' ||
      invoice.invoice_format === 'zugferd'
    )
      throw new BadRequestException({ error: 'invoice_format_not_supported' });
    if (!invoice.finalized_xml || !invoice.xml_sha256)
      throw new ConflictException({ error: 'invoice_original_missing' });
    if (
      createHash('sha256').update(invoice.finalized_xml).digest('hex') !==
      invoice.xml_sha256
    )
      throw new ConflictException({ error: 'invoice_original_corrupt' });
    return invoice.finalized_xml;
  }

  private async recheckSendTx(tx: DbExecutor, id: string, dto: SendInvoiceDto) {
    const header = await this.lockHeader(tx, id);
    if (
      !['final', 'sent', 'partial', 'paid', 'overdue', 'accepted'].includes(
        header.status,
      )
    )
      throw new BadRequestException({ error: 'invoice_not_sendable' });
    const items = (await this.loadItems(id, tx)).map((item) => ({
      ...item,
      ...effectivePeriod(header, item),
    }));
    const to = resolveRecipient({
      requestedTo: dto.to,
      buyerEmail: header.buyer_snapshot.email,
      allowFree:
        currentTenant().role === 'owner' &&
        allowFreeRecipientsFromEnv(process.env),
    });
    const copies = resolveCopies({
      cc: dto.cc,
      bcc: dto.bcc,
      buyerEmail: header.buyer_snapshot.email,
      to,
      allowFree:
        currentTenant().role === 'owner' &&
        allowFreeRecipientsFromEnv(process.env),
      limit: INVOICE_COPY_LIMIT,
    });
    if (header.document_type !== 'quote') {
      const monthly = await isMonthlyInvoice(tx, id);
      const pendingMonthly =
        header.pending_tax?.service_scope === 'monthly_services';
      if (pendingMonthly)
        await assertRegisteredMonthlyOriginal(tx, header, undefined, true);
      recheckInvoice(
        {
          ...header,
          items: items.map((item) => ({
            ...item,
            net_price: storedMinor(item.net_price),
          })),
        },
        'send',
        {
          channel: 'email',
          to,
          authoritative: () => {
            if (pendingMonthly) return; // Registration and deadline were verified above.
            if (monthly) {
              assertMonthlyOriginal(header, serviceItems(items));
              assertMonthlyPdfScope(header, serviceItems(items));
            } else {
              assertCompletedOriginal(header, items);
              assertFinalizable(header, items, header.invoice_format === 'pdf');
            }
          },
        },
      );
    }
    return {
      invoice: { ...this.mapHeader(header), items: items.map(mapItem) },
      to,
      copies,
      linkedAttachments: await verifiedInvoiceAttachments(tx, id),
    };
  }

  async send(
    id: string,
    dto: SendInvoiceDto,
    actor: string,
    auth?: AuthContext,
  ): Promise<{
    ok: true;
    delivery_status?: InvoiceDeliveryStatus;
    delivery_attempt?: InvoiceSendAttempt;
  }> {
    if (dto.force !== undefined && typeof dto.force !== 'boolean')
      throw new BadRequestException({ error: 'invalid_force' });
    if (dto.force === true) {
      assertPendingOwner();
      if (auth) assertTaxSupplementWrite(auth);
    }
    if (dto.idempotency_key !== undefined)
      assertIdempotencyKey(dto.idempotency_key);
    // Commit the reservation before provider IO. The audit also binds retries.
    const reservation = await this.databaseService.transaction(async (tx) => {
      await lockEmailQuota(tx);
      let header = await this.lockHeader(tx, id);
      assertSendFormat(header, dto);
      if (
        header.pending_tax ||
        (dto.force === true &&
          header.status === 'draft' &&
          needsSellerTaxOverride({
            ...header,
            invoice_format:
              dto.format ??
              (header.invoice_format === 'zugferd' ? 'zugferd' : 'xrechnung'),
          }))
      ) {
        assertPendingOwner();
        if (auth) assertTaxSupplementWrite(auth);
        if (!dto.idempotency_key)
          throw new BadRequestException({ error: 'invalid_idempotency_key' });
      }
      const known = await invoiceSendReplay(
        tx,
        id,
        dto,
        header.buyer_snapshot.email,
        !header.pending_tax,
      );
      if (known) return { kind: 'known' as const, known };
      // Ausstehender Versand stellt einen Rechnungsentwurf zuerst aus (draft→
      // final→sent): Nummer, Originale und Forderungsbuchung entstehen atomar
      // mit der Versandreservierung. Scheitert der Provider, bleibt die
      // Rechnung ausgestellt (final) und kann erneut versandt werden.
      if (header.status === 'draft' && !header.pending_tax) {
        if ((header.document_type ?? 'invoice') !== 'invoice')
          throw new BadRequestException({ error: 'invoice_not_sendable' });
        await this.assertNotMonthly(tx, id);
        await this.freezeTx(tx, header, actor, 'final', {
          force: dto.force,
          format: dto.format,
          business_case: dto.business_case,
          recipient_consent: dto.recipient_consent,
        });
        header = await this.lockHeader(tx, id);
      }
      const { invoice, to, copies, linkedAttachments } =
        await this.recheckSendTx(tx, id, dto);
      const config = emailConfig();
      const { filename, buffer } = await this.getPdf(id, tx);
      const attachments: Array<{
        filename: string;
        content: Buffer | string;
        contentType: string;
      }> = [{ filename, content: buffer, contentType: 'application/pdf' }];
      if (
        invoice.document_type === 'invoice' &&
        invoice.invoice_format === 'xrechnung'
      )
        attachments.push({
          filename: `Rechnung-${invoice.number}.xml`,
          content: await this.getXrechnung(id, tx),
          contentType: 'application/xml',
        });
      const attempt = await reserveEmailAttempt(
        tx,
        { entity: 'invoice', id, actor },
        {
          to,
          cc: copies.cc,
          bcc: copies.bcc,
          idempotencyKey: dto.idempotency_key,
          evidence: {
            pdf_sha256: invoice.pdf_sha256,
            xml_sha256: invoice.xml_sha256,
            attachments: linkedAttachments.map(
              (attachment) => attachment.metadata,
            ),
          },
        },
      );
      return {
        kind: 'reserved' as const,
        invoice,
        to,
        copies,
        config,
        attachments,
        attempt,
      };
    });
    if (reservation.kind === 'known')
      return {
        ok: true,
        delivery_status: reservation.known.status,
        delivery_attempt: reservation.known,
      };
    const { invoice, to, copies, config, attachments, attempt } = reservation;
    await deliverAuditedEmail(
      this.databaseService,
      { entity: 'invoice', id, actor },
      attempt,
      config,
      async (tx) => {
        const { invoice: header, linkedAttachments: verifiedAttachments } =
          await this.recheckSendTx(tx, id, dto);
        const sellerName = snapStr(invoice.seller_snapshot, 'name');
        const isQuote = invoice.document_type === 'quote';
        const deadline = isQuote
          ? invoice.valid_until
            ? { label: 'gültig bis', date: invoice.valid_until }
            : null
          : invoice.due_date
            ? { label: 'fällig am', date: invoice.due_date }
            : null;
        return {
          from: composeEmailFrom(config.from, sellerName),
          message: {
            to,
            cc: copies.cc,
            bcc: copies.bcc,
            subject: `${isQuote ? 'Angebot' : 'Rechnung'} ${invoice.number} – ${sellerName}`,
            text: composeEmailText(
              isQuote ? 'Angebot' : 'Rechnung',
              invoice.number,
              invoice.issue_date,
              invoice.gross_total_eur ?? '',
              deadline,
              sellerName,
              !!invoice.pending_tax,
              await letterDetails(tx, invoice.seller_snapshot),
            ),
            attachments: [...attachments, ...verifiedAttachments],
          },
          evidence: {
            pdf_sha256: invoice.pdf_sha256,
            xml_sha256: invoice.xml_sha256,
            attachments: verifiedAttachments.map(
              (attachment) => attachment.metadata,
            ),
          },
          onAccepted: async () => {
            // The lock prevents sending from overwriting a concurrent payment.
            if (header.status === 'final')
              await tx.execute(
                sql`update invoices set status = 'sent', updated_at = now() where id = ${id} and tenant_id = ${tenantId()}`,
              );
          },
        };
      },
    );
    if (!dto.idempotency_key) return { ok: true };
    const deliveryAttempt = (await invoiceSendAttempts(this.db, id)).find(
      (entry) => entry.attempt === attempt,
    );
    if (!deliveryAttempt || deliveryAttempt.status !== 'provider_accepted')
      throw new ConflictException({ error: 'email_delivery_state_unknown' });
    return {
      ok: true,
      delivery_status: deliveryAttempt.status,
      delivery_attempt: deliveryAttempt,
    };
  }

  // -- Nummernkreis ------------------------------------------------------------

  /**
   * Atomare Vergabe je Art (P1-07): Transaktion + Row-Lock, Jahreswechsel
   * ohne Race, fehlender Kreis wird angelegt. Angebote haben einen eigenen
   * Kreis (`quote`) und verbrauchen den Rechnungskreis nicht mehr.
   */
  private async nextNumberTx(exec: DbExecutor, kind: string): Promise<string> {
    // Calendar year in Berlin: the number range turns over at midnight there.
    const year = Number(todayIso().slice(0, 4));
    await exec.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
    await exec.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`number-range:${tenantId()}:${kind}`}, 0))`,
    );
    const sel = await exec.execute(
      sql`select id, prefix, letter, year, current from number_ranges
        where kind = ${kind} and tenant_id = ${tenantId()} and ${workflowRecordFilter('number_range', sql`number_ranges.id`)} order by year desc nulls last limit 1 for update`,
    );
    const row = sel.rows[0] as
      | {
          id: string;
          prefix: string | null;
          letter: string | null;
          year: number | null;
          current: number;
        }
      | undefined;
    const fmt = (
      yr: number,
      letter: string,
      prefix: string,
      seq: number,
    ): string =>
      `${String(yr).slice(-2)}${letter}${prefix}${String(seq).padStart(3, '0')}`;
    if (!row) {
      const id = randomUUID();
      await exec.execute(
        sql`insert into number_ranges (id, tenant_id, kind, prefix, letter, current, year)
          values (${id}, ${tenantId()}, ${kind}, ${kind === 'quote' ? 'Q' : 'R'}, '', 1, ${year})`,
      );
      return fmt(year, '', kind === 'quote' ? 'Q' : 'R', 1);
    }
    const letter = row.letter ?? '';
    const prefix = row.prefix ?? '';
    if (row.year !== year) {
      await exec.execute(
        sql`insert into number_ranges (id,tenant_id,kind,prefix,letter,year,current)
          values (${randomUUID()},${tenantId()},${kind},${prefix},${letter},${year},1)`,
      );
      return fmt(year, letter, prefix, 1);
    }
    const upd = await exec.execute(
      sql`update number_ranges set current = current + 1 where id = ${row.id} returning current`,
    );
    const seq = Number(
      (upd.rows[0] as { current: number } | undefined)?.current ??
        row.current + 1,
    );
    return fmt(year, letter, prefix, seq);
  }

  // Every invoice leg is a real balanced account pair, not a report adjustment.
  private async postReceivableTx(
    exec: DbExecutor,
    header: InvoiceRow,
    items: ItemRow[],
    actor: string,
  ): Promise<void> {
    const debtor = await this.requireCoa(exec, DEBTOR_ACCOUNT_NUMBER);
    const reverseCharge = isEuReverseCharge(header);
    const taxFree = reverseCharge || isSmallBusiness(header);
    for (const group of serviceGroups(header, items)) {
      const day =
        header.pending_tax?.service_period_end ?? group.service!.service_date;
      await assertPeriodOpen(exec, day);
      if (taxFree ? group.ratePct !== 0 : ![7, 19].includes(group.ratePct))
        throw new BadRequestException({
          error: 'unsupported_invoice_tax_case',
        });
      await this.postPairTx(exec, header, actor, {
        date: day,
        debit: debtor,
        credit: await this.requireCoa(
          exec,
          reverseCharge
            ? EU_B2B_SERVICE_REVENUE['04']
            : REVENUE_ACCOUNT_BY_RATE[group.ratePct],
        ),
        amount: group.net,
        tax: group.tax,
        rate: group.ratePct,
        kind: 'invoice-revenue',
        service: group.service,
        groupId: group.service!.item_id,
      });
      if (group.tax !== 0)
        await this.postPairTx(exec, header, actor, {
          date: day,
          debit: debtor,
          credit: await this.requireCoa(
            exec,
            taxMethod(header) === 'ist'
              ? deferredVat(group.ratePct)
              : dueVat(group.ratePct),
          ),
          amount: group.tax,
          kind: 'invoice-vat',
          service: group.service,
          groupId: group.service!.item_id,
        });
    }
  }

  private async postPairTx(
    exec: DbExecutor,
    header: InvoiceRow,
    actor: string,
    v: {
      date: string;
      debit: string;
      credit: string;
      amount: number;
      kind: string;
      tax?: number;
      rate?: number;
      paymentId?: string;
      parent?: string;
      reversalOf?: string;
      correctionId?: string;
      refundId?: string;
      documentId?: string;
      service?: RateGroup['service'];
      groupId?: string;
    },
  ): Promise<string> {
    if (
      v.debit === v.credit ||
      !Number.isSafeInteger(v.amount) ||
      v.amount === 0
    )
      throw new BadRequestException({ error: 'invalid_posting' });
    await assertPeriodOpen(exec, v.date);
    const id = randomUUID();
    const groupId =
      v.groupId ?? v.refundId ?? v.correctionId ?? v.paymentId ?? header.id;
    let fields = invoicePostingTaxFields(
      v.rate,
      header.seller_snapshot,
      header.buyer_snapshot,
      v.date,
      header.document_settings?.tax_regime,
    );
    if (v.reversalOf) {
      // General reversals preserve the source's exact tax facts and versions.
      // Never normalize an archived rule version into today's version.
      const result =
        await exec.execute(sql`select tax_category,tax_subcase,tax_rate_status,tax_rate::float8 as tax_rate,
        input_tax_deduction,input_tax_deduction_percent::float8 as input_tax_deduction_percent,input_tax_deduction_basis,input_tax_deduction_reason,
        tax_context,tax_model_version,tax_rule_version from bookings
        where tenant_id=${tenantId()} and id=${v.reversalOf} and invoice_id=${header.id}`);
      const source = result.rows[0] as TaxFields | undefined;
      if (!source)
        throw new ConflictException({ error: 'reversal_source_missing' });
      fields = source;
    }
    if (v.service)
      fields.tax_context = {
        ...fields.tax_context,
        invoice_service: v.service,
      };
    const issues = taxCaseIssues(
      {
        ...fields,
        type: 'entry',
        currency: 'EUR',
        posting_kind: v.kind,
        booking_date: v.date,
        tax_date: v.date,
        amount: v.amount,
        tax_amount: v.tax ?? 0,
        invoice_id: header.id,
        invoice_payment_id: v.paymentId ?? null,
        invoice_correction_id: v.correctionId ?? null,
        invoice_refund_id: v.refundId ?? null,
        reversal_of: v.reversalOf ?? null,
      },
      'posting',
    );
    if (issues.length)
      throw new BadRequestException({
        error: 'invoice_tax_case_invalid',
        issues,
      });
    await exec.execute(sql`insert into bookings (id, tenant_id, type, parent_booking_id, booking_date, tax_date, coa_id, counter_coa_id,
      tax_rate, tax_amount, amount, currency, contact_id, document_number, notes, tax_category, posting_kind, status, posted_at, journal_draft_version, journal_group_id, reversal_of, invoice_id, invoice_payment_id, invoice_correction_id, invoice_refund_id,
      tax_subcase,tax_rate_status,input_tax_deduction,input_tax_deduction_percent,input_tax_deduction_basis,input_tax_deduction_reason,tax_context,tax_model_version,tax_rule_version)
      values (${id}, ${tenantId()}, 'entry', ${v.parent ?? null}, ${v.date}, ${v.date}, ${v.debit}, ${v.credit}, ${fields.tax_rate}, ${v.tax ?? 0}, ${v.amount},
      'EUR', ${header.contact_id}, ${header.number}, ${`${v.kind} ${header.number}`}, ${fields.tax_category}, ${v.kind}, 'draft', null, 'period-lock-v1', ${groupId}, ${v.reversalOf ?? null}, ${header.id}, ${v.paymentId ?? null}, ${v.correctionId ?? null}, ${v.refundId ?? null},
      ${fields.tax_subcase},${fields.tax_rate_status},${fields.input_tax_deduction},${fields.input_tax_deduction_percent},${fields.input_tax_deduction_basis},${fields.input_tax_deduction_reason},${JSON.stringify(fields.tax_context)}::jsonb,${fields.tax_model_version},${fields.tax_rule_version})`);
    if (v.documentId)
      await exec.execute(
        sql`insert into booking_documents(tenant_id,booking_id,document_id) values(${tenantId()},${id},${v.documentId})`,
      );
    await writeAudit(exec, {
      actor,
      action: v.kind,
      entity: 'booking',
      entityId: id,
      after: {
        invoice: header.id,
        payment: v.paymentId ?? null,
        date: v.date,
        debit: v.debit,
        credit: v.credit,
        amount: v.amount,
        tax: v.tax ?? 0,
        ...fields,
        reversal_of: v.reversalOf ?? null,
        status: 'draft',
        journal_draft_version: 'period-lock-v1',
        journal_group_id: groupId,
      },
    });
    return id;
  }

  private async requireCoa(exec: DbExecutor, number: string): Promise<string> {
    const result = await exec.execute(
      sql`select id from chart_of_accounts where tenant_id = ${tenantId()} and number = ${number} and ${workflowRecordFilter('skr', sql`chart_of_accounts.id`)}`,
    );
    if (result.rows.length !== 1)
      throw new BadRequestException({
        error: 'missing_or_ambiguous_account',
        account: number,
      });
    return (result.rows[0] as { id: string }).id;
  }

  private async paymentBankTx(
    exec: DbExecutor,
    dto: PaymentDto,
    amount: number,
    date: string,
  ): Promise<string> {
    if (dto.booking_id) {
      await assertWorkflowRecordActive(exec, 'booking', dto.booking_id);
      const result = await exec.execute(
        sql`select * from bookings where id = ${dto.booking_id} and tenant_id = ${tenantId()} for update`,
      );
      const row = result.rows[0] as
        | {
            id: string;
            type: string;
            coa_id: string | null;
            bank_account_id: string | null;
            amount: string;
            booking_date: string;
            currency: string;
            status: string;
          }
        | undefined;
      if (
        !row ||
        row.type !== 'bank' ||
        row.currency !== 'EUR' ||
        num(row.amount) !== amount ||
        str(row.booking_date) !== date ||
        row.status !== 'draft'
      )
        throw new BadRequestException({ error: 'invalid_payment_booking' });
      const used =
        await exec.execute(sql`select id from invoice_payments where tenant_id = ${tenantId()} and booking_id = ${dto.booking_id}
        union all select id from bookings where tenant_id = ${tenantId()} and parent_booking_id = ${dto.booking_id}`);
      if (used.rows.length)
        throw new ConflictException({ error: 'payment_booking_already_used' });
      // Eine FinTS-erfasste Bankquelle hat kein `coa_id`, sondern die
      // gespeicherte `bank_account_id`. Die Bankseite wird deshalb über die
      // echte Quellenidentität aufgelöst: bevorzugt über das zugeordnete
      // Fachkonto (SKR-Konto des Bankkontos), sonst über ein bereits
      // gesetztes `coa_id`. Das Bankoriginal wird nicht nachträglich
      // umgeschrieben.
      const bank = row.bank_account_id
        ? await exec.execute(
            sql`select c.id from bank_accounts b join chart_of_accounts c
            on c.number = b.skr_account and c.tenant_id = b.tenant_id
            where b.tenant_id = ${tenantId()} and b.id = ${row.bank_account_id}`,
          )
        : await exec.execute(
            sql`select c.id from chart_of_accounts c
            where c.tenant_id = ${tenantId()} and c.id = ${row.coa_id}
              and exists(select 1 from bank_accounts b where b.tenant_id = c.tenant_id and b.skr_account = c.number)`,
          );
      if (bank.rows.length !== 1)
        throw new BadRequestException({ error: 'invalid_bank_account' });
      return (bank.rows[0] as { id: string }).id;
    }
    const banks = await exec.execute(
      sql`select c.id from bank_accounts b join chart_of_accounts c on c.number = b.skr_account and c.tenant_id = b.tenant_id where b.tenant_id = ${tenantId()} and ${workflowRecordFilter('bank_account', sql`b.id`)} and ${workflowRecordFilter('skr', sql`c.id`)} and ${dto.bank_account_id ? sql`b.id = ${dto.bank_account_id}` : sql`b.is_cash = false`}`,
    );
    if (banks.rows.length !== 1)
      throw new BadRequestException({ error: 'bank_account_required' });
    return (banks.rows[0] as { id: string }).id;
  }

  /** An archived original proves provenance, not the truth of the user's legal facts. */
  private async refundEvidenceTx(
    exec: DbExecutor,
    id: string,
  ): Promise<string> {
    await assertWorkflowRecordActive(exec, 'document', id);
    const result = await exec.execute(
      sql`select path,bytes,content_sha256 from documents where tenant_id=${tenantId()} and id=${id} for share`,
    );
    const doc = result.rows[0] as
      | {
          path: string;
          bytes: number;
          content_sha256: string;
        }
      | undefined;
    if (!doc)
      throw new NotFoundException({ error: 'refund_evidence_not_found' });
    if (!doc.path || !doc.content_sha256 || num(doc.bytes) <= 0)
      throw new ConflictException({ error: 'refund_evidence_required' });
    const bytes = await readDocumentOriginal(
      doc.path,
      tenantId(),
      Number(doc.bytes),
    ).catch(() => null);
    if (
      !bytes ||
      bytes.length !== num(doc.bytes) ||
      createHash('sha256').update(bytes).digest('hex') !== doc.content_sha256
    )
      throw new ConflictException({
        error: 'refund_evidence_integrity_failed',
      });
    return doc.content_sha256;
  }

  private async refundScopeTx(
    exec: DbExecutor,
    header: InvoiceRow,
  ): Promise<RateGroup[]> {
    // Credits and refunds of paid invoices prove a tax rate; without one the
    // step stays closed. Cancelling an unpaid invoice works.
    if (isSmallBusiness(header))
      throw new BadRequestException({
        error: 'small_business_refund_unsupported',
        message:
          'Erstattungen zu bezahlten Kleinunternehmerrechnungen werden noch nicht unterstützt.',
      });
    if (
      header.document_type !== 'invoice' ||
      (header.invoice_format !== 'pdf' && !header.finalized_xml) ||
      !header.finalized_pdf_b64 ||
      snapStr(header.seller_snapshot, 'country') !== 'DE' ||
      snapStr(header.buyer_snapshot, 'country') !== 'DE'
    )
      throw new ConflictException({ error: 'unsupported_refund_tax_scope' });
    taxMethod(header);
    if (
      (header.invoice_format !== 'pdf' &&
        createHash('sha256').update(header.finalized_xml!).digest('hex') !==
          header.xml_sha256) ||
      createHash('sha256')
        .update(Buffer.from(header.finalized_pdf_b64, 'base64'))
        .digest('hex') !== header.pdf_sha256
    )
      throw new ConflictException({ error: 'invoice_original_corrupt' });
    const items = await this.loadItems(header.id, exec);
    const marked = await exec.execute(
      sql`select 1 from bookings where tenant_id=${tenantId()} and invoice_id=${header.id} and posting_kind='invoice-revenue' and tax_context->'invoice_service'->>'version'='ordinary-service-v1' limit 1`,
    );
    const groups = marked.rows.length
      ? serviceGroups(header, items)
      : rateGroups(items, header.document_settings?.discount).sort(
          (a, b) => a.ratePct - b.ratePct,
        );
    if (!groups.length || groups.some((g) => ![7, 19].includes(g.ratePct)))
      throw new ConflictException({ error: 'unsupported_refund_tax_scope' });
    await this.assertInvoiceSourcesTx(exec, header);
    return groups;
  }

  /** Frozen originals alone do not reconcile the legacy transit-account journal. */
  private async assertInvoiceSourcesTx(
    exec: DbExecutor,
    header: InvoiceRow,
  ): Promise<void> {
    const sources = await exec.execute(
      sql`select b.*, c.framework as debit_framework, cc.framework as credit_framework from bookings b join chart_of_accounts c on c.tenant_id=b.tenant_id and c.id=b.coa_id join chart_of_accounts cc on cc.tenant_id=b.tenant_id and cc.id=b.counter_coa_id where b.tenant_id=${tenantId()} and b.invoice_id=${header.id} and b.posting_kind in ('invoice-revenue','invoice-vat','invoice-payment','invoice-overpayment') and (b.reversal_of is null or b.tax_context->'invoice_service' is null)`,
    );
    const rows = sources.rows as Array<{
      amount: string;
      tax_amount: string;
      tax_rate: string;
      posting_kind: string;
      status: string;
      journal_draft_version: string | null;
      journal_group_id: string | null;
      invoice_payment_id: string | null;
      reversal_of: string | null;
      tax_context: { invoice_service?: RateGroup['service'] };
      debit_framework: string;
      credit_framework: string;
    }>;
    if (
      rows.some(
        (r) =>
          !(
            r.status === 'posted' ||
            (r.status === 'reversed' &&
              !!r.tax_context?.invoice_service &&
              header.status === 'cancelled') ||
            (r.status === 'draft' &&
              r.journal_draft_version === 'period-lock-v1' &&
              r.journal_group_id)
          ) ||
          (r.journal_draft_version === 'period-lock-v1' &&
            r.journal_group_id !==
              (r.invoice_payment_id ??
                r.tax_context?.invoice_service?.item_id ??
                header.id)) ||
          r.reversal_of ||
          r.debit_framework !== '04' ||
          r.credit_framework !== '04',
      ) ||
      rateGroups(
        await this.loadItems(header.id, exec),
        header.document_settings?.discount,
      ).some(
        (g) =>
          rows
            .filter(
              (r) =>
                r.posting_kind === 'invoice-revenue' &&
                num(r.tax_rate) === g.ratePct,
            )
            .reduce((s, r) => s + num(r.amount), 0) !== g.net,
      )
    )
      throw new ConflictException({ error: 'legacy_invoice_requires_review' });
    const total = await exec.execute(
      sql`select coalesce(sum(amount),0) as paid from invoice_payments where tenant_id=${tenantId()} and invoice_id=${header.id}`,
    );
    if (
      num((total.rows[0] as { paid: string }).paid) !==
      rows
        .filter((r) =>
          ['invoice-payment', 'invoice-overpayment'].includes(r.posting_kind),
        )
        .reduce((s, r) => s + num(r.amount), 0)
    )
      throw new ConflictException({
        error: 'invoice_payment_reconciliation_required',
      });
  }

  async createPaidCorrection(id: string, dto: CorrectionDto, actor: string) {
    assertDate(dto.issue_date, 'issue_date');
    if (dto.legal_ground !== 'agreed_repayment' || !dto.reason?.trim())
      throw new BadRequestException({ error: 'unsupported_correction_ground' });
    // Same command replay as payments: the same key with the same content
    // returns the confirmed correction, other content is rejected. A lost
    // answer therefore never leads to a second correction attempt.
    if (dto.idempotency_key !== undefined)
      assertIdempotencyKey(dto.idempotency_key);
    const commandHash = createHash('sha256')
      .update(
        JSON.stringify([
          id,
          dto.issue_date,
          dto.legal_ground,
          dto.reason,
          dto.document_id,
          dto.vat_pending_account_id,
        ]),
      )
      .digest('hex');
    await this.databaseService.transaction(async (tx) => {
      // Tenant lock first, as for payments, so the replay check and the
      // correction run under the same lock.
      await tx.execute(sql`select journal_lock_tenant(${tenantId()})`);
      if (dto.idempotency_key !== undefined) {
        const prior = await tx.execute(
          sql`select after from audit_events where tenant_id=${tenantId()}
          and entity='invoice_correction_command' and action='invoice.correction.committed'
          and entity_id=${dto.idempotency_key}::uuid order by occurred_at,id limit 1`,
        );
        const known = (
          prior.rows[0] as
            { after: { invoice_id?: string; hash?: string } | null } | undefined
        )?.after;
        if (known) {
          if (known.invoice_id !== id || known.hash !== commandHash)
            throw new ConflictException({ error: 'idempotency_conflict' });
          return;
        }
      }
      const header = await this.lockHeader(tx, id);
      await this.assertNotMonthly(tx, id);
      if (
        !['final', 'sent', 'partial', 'paid', 'overdue'].includes(header.status)
      )
        throw new ConflictException({ error: 'invoice_not_correctable' });
      const groups = await this.refundScopeTx(tx, header);
      const latest = await tx.execute(
        sql`select max(paid_at)::text as day from invoice_payments where tenant_id=${tenantId()} and invoice_id=${id}`,
      );
      if (
        dto.issue_date < str(header.issue_date) ||
        dto.issue_date > todayIso() ||
        dto.issue_date < str((latest.rows[0] as { day: string | null }).day)
      )
        throw new BadRequestException({ error: 'invalid_correction_date' });
      await assertPeriodOpen(tx, dto.issue_date);
      const documentSha = await this.refundEvidenceTx(tx, dto.document_id);
      const pending = await tx.execute(
        sql`select id from chart_of_accounts where tenant_id=${tenantId()} and id=${dto.vat_pending_account_id} and framework='04' and number='1300'`,
      );
      if (pending.rows.length !== 1)
        throw new BadRequestException({ error: 'invalid_vat_pending_account' });
      const correctionId = await this.createCorrectionTx(
        tx,
        header,
        actor,
        dto.issue_date,
        { ...dto, document_sha256: documentSha },
      );
      const paid = await tx.execute(
        sql`select tax_rate,tax_context->'invoice_service'->>'item_id' as item_id,sum(amount) as gross,sum(tax_amount) as tax from bookings where tenant_id=${tenantId()} and invoice_id=${id} and posting_kind='invoice-payment' and (status='posted' or (status='draft' and journal_draft_version='period-lock-v1' and journal_group_id is not null)) and reversal_of is null group by tax_rate,tax_context->'invoice_service'->>'item_id'`,
      );
      const payments = paid.rows as Array<{
        item_id: string | null;
        tax_rate: string;
        gross: string;
        tax: string;
      }>;
      const debtor = await this.requireCoa(tx, '10000');
      const liability = await this.requireCoa(tx, '3500');
      for (const g of groups) {
        const p = payments.find(
          (r) =>
            num(r.tax_rate) === g.ratePct &&
            (!g.service || r.item_id === g.service.item_id),
        );
        const gross = num(p?.gross),
          tax = num(p?.tax),
          net = gross - tax;
        if (gross > g.gross || tax > g.tax || net > g.net)
          throw new ConflictException({
            error: 'invoice_payment_reconciliation_required',
          });
        const base = {
          date: dto.issue_date,
          correctionId,
          documentId: dto.document_id,
          service: g.service,
        };
        if (g.service && g.service.service_date > dto.issue_date) {
          // A cancelled executory service never becomes current revenue. Retain
          // scheduled sources and add equal opposite legs in their own group.
          const scheduled =
            await tx.execute(sql`select * from bookings where tenant_id=${tenantId()} and invoice_id=${id}
            and tax_context->'invoice_service'->>'item_id'=${g.service.item_id}
            and posting_kind in ('invoice-revenue','invoice-vat','invoice-advance-settlement') and reversal_of is null`);
          for (const row of scheduled.rows as Array<{
            id: string;
            coa_id: string;
            counter_coa_id: string;
            amount: string;
            tax_amount: string;
            tax_rate: string | null;
            posting_kind: string;
            invoice_payment_id: string | null;
          }>)
            await this.postPairTx(tx, header, actor, {
              ...base,
              date: g.service.service_date,
              debit: row.coa_id,
              credit: row.counter_coa_id,
              amount: -num(row.amount),
              tax: -num(row.tax_amount),
              rate: row.tax_rate == null ? undefined : num(row.tax_rate),
              kind: row.posting_kind,
              reversalOf: row.id,
              paymentId: row.invoice_payment_id ?? undefined,
              groupId: g.service.item_id,
            });
          if (net)
            await this.postPairTx(tx, header, actor, {
              ...base,
              debit: await this.requireCoa(
                tx,
                g.ratePct === 7 ? '3260' : '3272',
              ),
              credit: liability,
              amount: net,
              kind: 'invoice-credit-liability',
            });
          if (tax)
            await this.postPairTx(tx, header, actor, {
              ...base,
              debit: dto.vat_pending_account_id,
              credit: liability,
              amount: tax,
              kind: 'invoice-credit-vat-pending',
            });
          continue;
        }
        const revenue = await this.requireCoa(
          tx,
          REVENUE_ACCOUNT_BY_RATE[g.ratePct],
        );
        if (g.net - net)
          await this.postPairTx(tx, header, actor, {
            ...base,
            debit: debtor,
            credit: revenue,
            amount: -(g.net - net),
            tax: -(g.tax - tax),
            rate: g.ratePct,
            kind: 'invoice-credit-unpaid',
          });
        if (net)
          await this.postPairTx(tx, header, actor, {
            ...base,
            debit: debtor,
            credit: revenue,
            amount: -net,
            kind: 'invoice-credit-paid',
          });
        if (g.tax - tax)
          await this.postPairTx(tx, header, actor, {
            ...base,
            debit: debtor,
            credit: await this.requireCoa(
              tx,
              taxMethod(header) === 'ist'
                ? deferredVat(g.ratePct)
                : dueVat(g.ratePct),
            ),
            amount: -(g.tax - tax),
            kind: 'invoice-credit-vat',
          });
        if (tax)
          await this.postPairTx(tx, header, actor, {
            ...base,
            debit: dto.vat_pending_account_id,
            credit: debtor,
            amount: tax,
            kind: 'invoice-credit-vat-pending',
          });
        if (gross)
          await this.postPairTx(tx, header, actor, {
            ...base,
            debit: debtor,
            credit: liability,
            amount: gross,
            kind: 'invoice-credit-liability',
          });
      }
      await tx.execute(
        sql`update invoices set status='cancelled',updated_at=now() where tenant_id=${tenantId()} and id=${id}`,
      );
      await writeAudit(tx, {
        actor,
        action: 'invoice.credit',
        entity: 'invoice',
        entityId: id,
        reason: dto.reason,
        after: {
          correction_id: correctionId,
          legal_ground: dto.legal_ground,
          issue_date: dto.issue_date,
          document_id: dto.document_id,
          document_sha256: documentSha,
          cash_refunded: 0,
        },
      });
      if (dto.idempotency_key !== undefined)
        await writeAudit(tx, {
          actor,
          action: 'invoice.correction.committed',
          entity: 'invoice_correction_command',
          entityId: dto.idempotency_key,
          after: {
            invoice_id: id,
            correction_id: correctionId,
            hash: commandHash,
          },
        });
    });
    return this.getCorrection(id);
  }

  async getRefunds(id: string) {
    const header = await this.loadHeader(id);
    const result = await this.db.execute(
      sql`select * from invoice_refunds where tenant_id=${tenantId()} and invoice_id=${id} order by refunded_at,id`,
    );
    const refunds = await Promise.all(
      (result.rows as RefundRow[]).map(async (r) => ({
        ...r,
        amount: num(r.amount),
        amount_eur: toEur(num(r.amount)),
        ...(await readInvoiceJournal(
          this.db,
          tenantId(),
          sql`invoice_refund_id=${r.id}`,
        )),
      })),
    );
    const refunded = refunds.reduce((s, r) => s + r.amount, 0);
    const credit =
      (header.status === 'cancelled'
        ? num(header.paid_sum)
        : Math.max(0, num(header.paid_sum) - num(header.gross_total))) -
      refunded;
    return {
      refunds,
      refunded_sum: refunded,
      refunded_sum_eur: toEur(refunded),
      credit_outstanding: credit,
      credit_outstanding_eur: toEur(credit),
    };
  }

  async addRefund(id: string, dto: RefundDto, actor: string) {
    const amount = parseEuroInput(dto.amount_eur, 'amount');
    assertDate(dto.refunded_at, 'refunded_at');
    if (
      amount <= 0 ||
      !Number.isSafeInteger(amount) ||
      !dto.reason?.trim() ||
      !dto.reference?.trim() ||
      dto.reference !== dto.reference.trim()
    )
      throw new BadRequestException({ error: 'invalid_refund' });
    if (
      !['consideration', 'overpayment'].includes(dto.kind) ||
      (dto.kind === 'consideration') !== !!dto.correction_id
    )
      throw new BadRequestException({ error: 'refund_correction_required' });
    const refundId = randomUUID();
    await this.databaseService.transaction(async (tx) => {
      const header = await this.lockHeader(tx, id);
      await this.assertNotMonthly(tx, id);
      if (isEuReverseCharge(header))
        throw new BadRequestException({
          error: 'eu_reverse_charge_correction_unsupported',
        });
      await tx.execute(sql`select journal_lock_tenant(${tenantId()})`);
      await this.refundScopeTx(tx, header);
      const source = await tx.execute(
        sql`select * from invoice_payments where tenant_id=${tenantId()} and invoice_id=${id} and id=${dto.source_payment_id}`,
      );
      const payment = source.rows[0] as PaymentRow | undefined;
      if (!payment)
        throw new NotFoundException({ error: 'refund_source_not_found' });
      if (
        dto.refunded_at < str(payment.paid_at) ||
        dto.refunded_at > todayIso()
      )
        throw new BadRequestException({ error: 'invalid_refund_date' });
      await assertPeriodOpen(tx, dto.refunded_at);
      const existing = await tx.execute(
        sql`select id from invoice_refunds where tenant_id=${tenantId()} and (idempotency_key=${dto.idempotency_key} or (bank_account_id=${dto.bank_account_id} and reference=${dto.reference}) or (${dto.booking_id ?? null}::uuid is not null and source_booking_id=${dto.booking_id ?? null}))`,
      );
      if (existing.rows.length)
        throw new ConflictException({ error: 'refund_already_recorded' });
      let pending: string | undefined;
      if (dto.kind === 'consideration') {
        const c = await tx.execute(
          sql`select * from invoice_corrections where tenant_id=${tenantId()} and original_invoice_id=${id} and id=${dto.correction_id}`,
        );
        const correction = c.rows[0] as
          | {
              legal_ground: string;
              issue_date: string;
              vat_pending_account_id: string;
              document_id: string;
              document_sha256: string;
            }
          | undefined;
        if (
          !correction ||
          header.status !== 'cancelled' ||
          correction.legal_ground !== 'agreed_repayment'
        )
          throw new ConflictException({ error: 'refund_correction_required' });
        if (dto.refunded_at < correction.issue_date)
          throw new BadRequestException({ error: 'invalid_refund_date' });
        if (
          (await this.refundEvidenceTx(tx, correction.document_id)) !==
          correction.document_sha256
        )
          throw new ConflictException({
            error: 'refund_evidence_integrity_failed',
          });
        pending = correction.vat_pending_account_id;
      }
      const documentSha = await this.refundEvidenceTx(tx, dto.document_id);
      const bankResult = await tx.execute(
        sql`select c.id,c.number from bank_accounts b join chart_of_accounts c on c.tenant_id=b.tenant_id and c.number=b.skr_account where b.tenant_id=${tenantId()} and b.id=${dto.bank_account_id} and c.framework='04'`,
      );
      const bank = bankResult.rows[0] as
        { id: string; number: string } | undefined;
      if (
        bankResult.rows.length !== 1 ||
        !bank ||
        !/^(16[0-2][0-9]|18[0-5][0-9])$/.test(bank.number)
      )
        throw new BadRequestException({ error: 'invalid_refund_bank' });
      if (dto.booking_id) {
        const b = await this.paymentBankTx(
          tx,
          { booking_id: dto.booking_id },
          -amount,
          dto.refunded_at,
        );
        if (b !== bank.id)
          throw new BadRequestException({ error: 'refund_bank_mismatch' });
      }
      const sources = await tx.execute(
        sql`select id,amount,tax_amount,tax_rate,tax_context from bookings where tenant_id=${tenantId()} and invoice_id=${id} and invoice_payment_id=${dto.source_payment_id} and posting_kind=${dto.kind === 'consideration' ? 'invoice-payment' : 'invoice-overpayment'} and (status='posted' or (status='draft' and journal_draft_version='period-lock-v1' and journal_group_id is not null)) and reversal_of is null order by tax_rate,id`,
      );
      const legs = sources.rows as Array<{
        tax_context: { invoice_service?: RateGroup['service'] };
        id: string;
        amount: string;
        tax_amount: string;
        tax_rate: string;
      }>;
      const previous = await tx.execute(
        sql`select allocations from invoice_refunds where tenant_id=${tenantId()} and source_payment_id=${dto.source_payment_id} and kind=${dto.kind}`,
      );
      const prior = (
        previous.rows as Array<{ allocations: RefundAllocation[] }>
      ).flatMap((r) => r.allocations);
      const prev = legs.map((l) =>
        prior
          .filter((a) => a.source_booking_id === l.id)
          .reduce(
            (s, a) => ({ gross: s.gross + a.gross, tax: s.tax + a.tax }),
            { gross: 0, tax: 0 },
          ),
      );
      const weights = legs.map((l, i) => num(l.amount) - prev[i].gross);
      if (!legs.length || amount > weights.reduce((s, v) => s + v, 0))
        throw new ConflictException({ error: 'refund_exceeds_source' });
      const shares = allocateProportionally(amount, weights);
      const allocations = legs.flatMap((l, i): RefundAllocation[] => {
        const gross = shares[i];
        if (!gross) return [];
        const tax =
          roundRatio(num(l.tax_amount), prev[i].gross + gross, num(l.amount)) -
          prev[i].tax;
        return [
          {
            source_booking_id: l.id,
            rate: num(l.tax_rate),
            gross,
            net: gross - tax,
            tax,
          },
        ];
      });
      await tx.execute(sql`insert into invoice_refunds(id,tenant_id,invoice_id,source_payment_id,correction_id,kind,amount,refunded_at,bank_account_id,bank_coa_id,document_id,document_sha256,reference,reason,idempotency_key,source_booking_id,allocations)
        values(${refundId},${tenantId()},${id},${dto.source_payment_id},${dto.correction_id ?? null},${dto.kind},${amount},${dto.refunded_at},${dto.bank_account_id},${bank.id},${dto.document_id},${documentSha},${dto.reference},${dto.reason},${dto.idempotency_key},${dto.booking_id ?? null},${JSON.stringify(allocations)}::jsonb)`);
      const liability = await this.requireCoa(tx, '3500');
      for (const a of allocations) {
        const base = {
          date: dto.refunded_at,
          refundId,
          correctionId: dto.correction_id,
          paymentId: dto.source_payment_id,
          documentId: dto.document_id,
        };
        await this.postPairTx(tx, header, actor, {
          ...base,
          debit: bank.id,
          credit: liability,
          amount: -a.gross,
          tax: -a.tax,
          rate: dto.kind === 'consideration' ? a.rate : undefined,
          service: legs.find((l) => l.id === a.source_booking_id)?.tax_context
            ?.invoice_service,
          kind:
            dto.kind === 'consideration'
              ? 'invoice-refund'
              : 'invoice-overpayment-refund',
          parent: dto.booking_id,
        });
        if (a.tax && pending)
          await this.postPairTx(tx, header, actor, {
            ...base,
            debit: await this.requireCoa(tx, dueVat(a.rate)),
            credit: pending,
            amount: a.tax,
            kind: 'invoice-refund-vat',
          });
      }
      await writeAudit(tx, {
        actor,
        action: 'invoice.refund',
        entity: 'invoice',
        entityId: id,
        reason: dto.reason,
        after: {
          refund_id: refundId,
          source_payment_id: dto.source_payment_id,
          correction_id: dto.correction_id ?? null,
          kind: dto.kind,
          amount,
          refunded_at: dto.refunded_at,
          document_id: dto.document_id,
          document_sha256: documentSha,
          reference: dto.reference,
          allocations,
        },
      });
    });
    const state = await this.getRefunds(id);
    return { ...state, refund: state.refunds.find((r) => r.id === refundId) };
  }

  private async cancelTx(
    exec: DbExecutor,
    header: InvoiceRow,
    actor: string,
    userReason?: string,
  ): Promise<void> {
    await this.assertNotMonthly(exec, header.id);
    const payments = await exec.execute(
      sql`select id from invoice_payments where invoice_id=${header.id} and tenant_id=${tenantId()} limit 1`,
    );
    if (payments.rows.length)
      throw new ConflictException({
        error: 'paid_cancellation_requires_refund',
      });
    const date = todayIso();
    await assertPeriodOpen(exec, date);
    const result = await exec.execute(
      sql`select * from bookings where tenant_id = ${tenantId()} and invoice_id = ${header.id} and posting_kind in ('invoice-revenue', 'invoice-vat', 'invoice-vat-transfer') and (status = 'posted' or (status='draft' and journal_draft_version='period-lock-v1' and journal_group_id is not null)) and reversal_of is null for update`,
    );
    if (!result.rows.length)
      throw new ConflictException({ error: 'legacy_invoice_requires_review' });
    const correctionId = await this.createCorrectionTx(
      exec,
      header,
      actor,
      date,
      undefined,
      userReason,
    );
    for (const row of result.rows as Array<{
      id: string;
      coa_id: string;
      counter_coa_id: string;
      amount: string;
      tax_amount: string;
      tax_rate: string | null;
      posting_kind: string;
      tax_category: string | null;
      tax_context: { invoice_service?: RateGroup['service'] };
    }>) {
      const service = row.tax_context?.invoice_service;
      await this.postPairTx(exec, header, actor, {
        date:
          service && service.service_date > date ? service.service_date : date,
        groupId:
          service && service.service_date > date ? service.item_id : undefined,
        debit: row.coa_id,
        credit: row.counter_coa_id,
        amount: -num(row.amount),
        tax: -num(row.tax_amount),
        rate: row.tax_rate === null ? undefined : num(row.tax_rate),
        kind: row.posting_kind,
        reversalOf: row.id,
        correctionId,
      });
      // The period lock posts the reversal and changes the original atomically.
    }
  }

  private async createCorrectionTx(
    exec: DbExecutor,
    header: InvoiceRow,
    actor: string,
    date: string,
    evidence?: CorrectionDto & { document_sha256: string },
    userReason?: string,
  ): Promise<string> {
    // Cancellation, credit and refund of an EU reverse charge need their own
    // Kz 21/ZM correction rule; until then the step stays explicitly closed.
    if (isEuReverseCharge(header))
      throw new BadRequestException({
        error: 'eu_reverse_charge_correction_unsupported',
      });
    if (
      (header.invoice_format !== 'pdf' && !header.finalized_xml) ||
      !header.finalized_pdf_b64
    )
      throw new ConflictException({ error: 'invoice_original_missing' });
    const id = randomUUID();
    const number = await this.nextNumberTx(exec, 'invoice');
    const fullCancellation = `Vollständige Stornierung der Rechnung ${header.number} vom ${header.issue_date}.`;
    const reason =
      evidence?.reason ??
      (userReason
        ? `${fullCancellation} Grund: ${userReason}`
        : fullCancellation);
    // The cancellation keeps texts, discounts and the language, but never the
    // cash discount or the direct-debit announcement of the original. A debit
    // is refunded by credit transfer (BT-81 58), which needs a valid IBAN;
    // without one the PDF names no payment method.
    const original = header.document_settings ?? null;
    let sellerIban = true;
    if (original?.payment_method === 'direct_debit')
      try {
        sellerIbanOf(header.seller_snapshot);
      } catch {
        sellerIban = false;
      }
    const settings: DocumentSettings | null = original && {
      ...original,
      cash_discount: null,
      ...(original.payment_method === 'direct_debit'
        ? { payment_method: sellerIban ? 'bank_transfer' : undefined }
        : {}),
      ...(original.service_timing?.mode === 'issue_date'
        ? { service_timing: { mode: 'date' as const } }
        : {}),
    };
    const shape = this.mapHeader({
      ...header,
      id,
      number,
      issue_date: date,
      document_settings: settings,
      ...(original?.service_timing?.mode === 'issue_date'
        ? { delivery_date: header.issue_date }
        : {}),
      due_date: date,
      notes: reason,
      paid_sum: 0,
    });
    shape.items = mapItems(
      (await this.loadItems(header.id, exec)).map((item) =>
        header.document_settings?.service_timing?.mode === 'issue_date'
          ? { ...item, ...effectivePeriod(header, item) }
          : item,
      ),
      header.document_settings?.discount,
    );
    shape.correction_of = { id: header.id, number: header.number };
    const correctionPlainPdf = await pdfkitBuffer(invoicePeriodView(shape));
    const correctionHybrid =
      header.invoice_format === 'zugferd'
        ? await buildZugferdHybrid(shape, correctionPlainPdf)
        : null;
    const xml =
      header.invoice_format === 'pdf'
        ? null
        : (correctionHybrid?.xml ?? buildXrechnungXml(shape));
    const pdf = correctionHybrid?.pdf ?? correctionPlainPdf;
    const xmlHash =
      xml === null ? null : createHash('sha256').update(xml).digest('hex');
    const pdfHash = createHash('sha256').update(pdf).digest('hex');
    await exec.execute(sql`insert into invoice_corrections (id,tenant_id,original_invoice_id,number,issue_date,reason,net_total,tax_total,gross_total,finalized_xml,finalized_pdf_b64,xml_sha256,pdf_sha256,legal_ground,document_id,document_sha256,vat_pending_account_id)
      values (${id},${tenantId()},${header.id},${number},${date},${reason},${shape.net_total},${shape.tax_total},${shape.gross_total},${xml},${pdf.toString('base64')},${xmlHash},${pdfHash},${evidence?.legal_ground ?? null},${evidence?.document_id ?? null},${evidence?.document_sha256 ?? null},${evidence?.vat_pending_account_id ?? null})`);
    await writeAudit(exec, {
      actor,
      action: 'invoice.correction',
      entity: 'invoice',
      entityId: header.id,
      after: {
        correction_id: id,
        number,
        reason,
        xml_sha256: xmlHash,
        pdf_sha256: pdfHash,
      },
    });
    return id;
  }

  /** Archived correction of an invoice with verified original bytes. */
  private async readCorrection(exec: DbExecutor, id: string) {
    const result = await exec.execute(
      sql`select * from invoice_corrections where original_invoice_id=${id} and tenant_id=${tenantId()}`,
    );
    const row = result.rows[0] as CorrectionRow | undefined;
    if (!row) throw new NotFoundException({ error: 'correction_not_found' });
    if (
      (row.finalized_xml === null
        ? row.xml_sha256 !== null
        : createHash('sha256').update(row.finalized_xml).digest('hex') !==
          row.xml_sha256) ||
      createHash('sha256')
        .update(Buffer.from(row.finalized_pdf_b64, 'base64'))
        .digest('hex') !== row.pdf_sha256
    )
      throw new ConflictException({ error: 'invoice_original_corrupt' });
    return row;
  }

  async getCorrection(id: string) {
    const row = await this.readCorrection(this.db, id);
    const attempts = await auditedEmailAttempts(
      this.db,
      'invoice_correction',
      row.id,
    );
    return {
      ...row,
      ...(await readInvoiceJournal(
        this.db,
        tenantId(),
        sql`invoice_correction_id=${row.id}`,
      )),
      net_total: num(row.net_total),
      tax_total: num(row.tax_total),
      gross_total: num(row.gross_total),
      net_total_eur: toEur(num(row.net_total)),
      tax_total_eur: toEur(num(row.tax_total)),
      gross_total_eur: toEur(num(row.gross_total)),
      send_attempts: attempts,
      delivery_status: attempts.at(-1)?.status ?? 'not_sent',
      delivery_attempt: attempts.at(-1) ?? null,
    };
  }

  /** The correction mail as it would be sent now: archived bytes, recipients
   * and text. `allowFree` is true only for reading back a known attempt. */
  private async prepareCorrectionEmailTx(
    tx: DbExecutor,
    id: string,
    dto: SendCorrectionDto,
    allowFree: boolean,
  ) {
    const header = await this.lockHeader(tx, id);
    const correction = await this.readCorrection(tx, id);
    const to = resolveRecipient({
      requestedTo: dto.to,
      buyerEmail: header.buyer_snapshot.email,
      allowFree,
    });
    const copies = resolveCopies({
      cc: dto.cc,
      bcc: dto.bcc,
      buyerEmail: header.buyer_snapshot.email,
      to,
      allowFree,
      limit: INVOICE_COPY_LIMIT,
    });
    const attachments: Array<{
      filename: string;
      content: Buffer | string;
      contentType: string;
    }> = [
      {
        filename: `Stornorechnung-${correction.number}.pdf`,
        content: Buffer.from(correction.finalized_pdf_b64, 'base64'),
        contentType: 'application/pdf',
      },
    ];
    // ZUGFeRD embeds the CII in the hybrid PDF; XRechnung sends it beside.
    if (header.invoice_format === 'xrechnung' && correction.finalized_xml)
      attachments.push({
        filename: `Stornorechnung-${correction.number}.xml`,
        content: correction.finalized_xml,
        contentType: 'application/xml',
      });
    const sellerName = snapStr(header.seller_snapshot, 'name');
    const evidence = {
      document: 'invoice_correction',
      invoice_id: header.id,
      invoice_number: header.number,
      correction_id: correction.id,
      correction_number: correction.number,
      invoice_format: header.invoice_format,
      pdf_sha256: correction.pdf_sha256,
      xml_sha256: attachments.length > 1 ? correction.xml_sha256 : null,
    };
    return {
      correctionId: correction.id,
      from: sellerName,
      message: {
        to,
        cc: copies.cc,
        bcc: copies.bcc,
        subject: `Stornorechnung ${correction.number} zur Rechnung ${header.number} – ${sellerName}`,
        text: composeCorrectionEmailText(
          correction.number,
          correction.issue_date,
          header.number,
          header.issue_date,
          header.status === 'cancelled',
          sellerName,
          await letterDetails(tx, header.seller_snapshot),
        ),
        attachments,
      },
      evidence,
    };
  }

  /** Explicit send of the archived Stornobeleg over the shared audited SES
   * path: recipient policy, copies, quota, one attempt per key, no retry. */
  async sendCorrection(id: string, dto: SendCorrectionDto, actor: string) {
    assertIdempotencyKey(dto.idempotency_key);
    const key = dto.idempotency_key.toLowerCase();
    const reservation = await this.databaseService.transaction(async (tx) => {
      await lockEmailQuota(tx);
      const correction = await this.readCorrection(tx, id);
      const attempts = await auditedEmailAttempts(
        tx,
        'invoice_correction',
        correction.id,
      );
      const known = attempts.find((a) => a.idempotency_key === key);
      if (known) {
        // Reading a past outcome does not grant permission for another submission.
        const { message } = await this.prepareCorrectionEmailTx(
          tx,
          id,
          dto,
          true,
        );
        if (
          message.to !== known.to ||
          !isDeepStrictEqual(message.cc, known.cc) ||
          !isDeepStrictEqual(message.bcc, known.bcc)
        )
          throw new ConflictException({ error: 'idempotency_conflict' });
        return { kind: 'known' as const, attempt: known };
      }
      const used = await tx.execute(sql`select 1 from audit_events
        where tenant_id=${tenantId()} and action='invoice.send_attempt'
          and lower(after->>'idempotency_key')=${key}
          and not (entity='invoice_correction' and entity_id=${correction.id}::uuid)
        limit 1`);
      if (used.rows.length)
        throw new ConflictException({ error: 'idempotency_conflict' });
      if (
        attempts.some((a) => a.status === 'sending' || a.status === 'unknown')
      )
        throw new ConflictException({ error: 'correction_send_blocked' });
      const prepared = await this.prepareCorrectionEmailTx(
        tx,
        id,
        dto,
        currentTenant().role === 'owner' &&
          allowFreeRecipientsFromEnv(process.env),
      );
      const config = emailConfig();
      const attempt = await reserveEmailAttempt(
        tx,
        { entity: 'invoice_correction', id: prepared.correctionId, actor },
        {
          to: prepared.message.to,
          cc: prepared.message.cc,
          bcc: prepared.message.bcc,
          idempotencyKey: dto.idempotency_key,
          evidence: prepared.evidence,
        },
      );
      return { kind: 'reserved' as const, prepared, config, attempt };
    });
    if (reservation.kind === 'known')
      return {
        ok: true as const,
        delivery_status: reservation.attempt.status,
        delivery_attempt: reservation.attempt,
      };
    const { prepared, config, attempt } = reservation;
    const target = {
      entity: 'invoice_correction' as const,
      id: prepared.correctionId,
      actor,
    };
    await deliverAuditedEmail(
      this.databaseService,
      target,
      attempt,
      config,
      async (tx) => {
        const current = await this.prepareCorrectionEmailTx(
          tx,
          id,
          dto,
          currentTenant().role === 'owner' &&
            allowFreeRecipientsFromEnv(process.env),
        );
        if (!isDeepStrictEqual(current, prepared))
          throw new ConflictException({ error: 'correction_send_changed' });
        return {
          from: composeEmailFrom(config.from, current.from),
          message: current.message,
          evidence: current.evidence,
        };
      },
    );
    const confirmed = (
      await auditedEmailAttempts(this.db, 'invoice_correction', target.id)
    ).find((entry) => entry.attempt === attempt);
    if (!confirmed || confirmed.status !== 'provider_accepted')
      throw new ConflictException({ error: 'email_delivery_state_unknown' });
    return {
      ok: true as const,
      delivery_status: confirmed.status,
      delivery_attempt: confirmed,
    };
  }

  private async lockHeader(exec: DbExecutor, id: string): Promise<InvoiceRow> {
    await assertWorkflowRecordActive(exec, 'invoice', id);
    const result = await exec.execute(
      sql`select * from invoices where id = ${id} and tenant_id = ${tenantId()} for update`,
    );
    const header = result.rows[0] as InvoiceRow | undefined;
    if (!header) throw new NotFoundException({ error: 'not_found' });
    return header;
  }

  /** Gespeicherter Zahlungsauftrag unter seinem Wiederholungsschlüssel. */
  private async paymentCommand(
    exec: DbExecutor,
    idempotencyKey: string,
  ): Promise<PaymentCommand | null> {
    assertIdempotencyKey(idempotencyKey);
    const result = await exec.execute(
      sql`select after from audit_events where tenant_id=${tenantId()}
      and entity='invoice_payment_command' and action='invoice.payment.committed'
      and entity_id=${idempotencyKey}::uuid order by occurred_at,id limit 1`,
    );
    return (
      (result.rows[0] as { after: PaymentCommand } | undefined)?.after ?? null
    );
  }

  /** Klärung eines ungewissen Zahlungsergebnisses ohne neue Zahlung. */
  async paymentStatus(idempotencyKey: string) {
    const command = await this.paymentCommand(this.db, idempotencyKey);
    if (!command) return null;
    const journal = await this.db.execute(
      sql`select b.id,b.status,b.journal_draft_version,b.journal_group_id,b.invoice_id,b.invoice_payment_id,b.invoice_refund_id,b.invoice_correction_id,b.monthly_service_event_id from invoice_payments p
        join bookings b on b.tenant_id=p.tenant_id and b.invoice_payment_id=p.id
        where p.tenant_id=${tenantId()} and p.id=${command.payment_id}::uuid
          and p.invoice_id=${command.invoice_id}::uuid and p.amount=${command.amount}
          and p.paid_at=${command.paid_at}::date
          and p.booking_id is not distinct from ${command.booking_id}::uuid
          and b.invoice_id=p.invoice_id and (b.status='posted' or (b.status='draft' and b.journal_draft_version='period-lock-v1' and b.journal_group_id is not null)) and b.reversal_of is null
          and b.posting_kind in ('invoice-payment','invoice-overpayment','invoice-vat-transfer','invoice-advance','invoice-advance-vat')
        order by b.id`,
    );
    return {
      invoice_id: command.invoice_id,
      payment_id: command.payment_id,
      amount: command.amount,
      amount_eur: toEur(command.amount),
      paid_at: command.paid_at,
      booking_id: command.booking_id,
      ...invoiceJournalState(
        journal.rows as unknown as Parameters<typeof invoiceJournalState>[0],
      ),
      booked: invoiceJournalState(
        journal.rows as unknown as Parameters<typeof invoiceJournalState>[0],
      ).posted,
      replayed: true,
    };
  }

  // -- Loader / Mapper -----------------------------------------------------------

  private async loadHeader(id: string, exec?: DbExecutor): Promise<InvoiceRow> {
    const row = (await this.loadHeaders([id], exec ?? this.db, true)).get(
      id.toLowerCase(),
    );
    if (!row) throw new NotFoundException({ error: 'not_found' });
    return row;
  }

  /** Header rows keyed by lowercase id; originals only when requested. */
  private async loadHeaders(
    ids: readonly string[],
    exec: DbExecutor,
    originals: boolean,
  ): Promise<Map<string, InvoiceRow>> {
    const result = await exec.execute(
      sql`select ${originals ? sql`i.*` : INVOICE_COLUMNS_WITHOUT_ORIGINALS}, c.display_name as buyer_name,
        coalesce((select sum(p.amount) from invoice_payments p where p.invoice_id = i.id and p.tenant_id = ${tenantId()}), 0) as paid_sum
        from invoices i left join contacts c on c.id = i.contact_id and c.tenant_id = ${tenantId()}
        where i.id = any(${textArray(ids)}::uuid[]) and i.tenant_id = ${tenantId()}`,
    );
    return new Map(
      (result.rows as InvoiceRow[]).map((row) => [String(row.id), row]),
    );
  }

  private mapHeader(r: InvoiceRow): InvoiceShape {
    const gross = r.gross_total === null ? null : num(r.gross_total);
    const paid = num(r.paid_sum ?? 0);
    const remaining =
      r.status === 'cancelled' ? 0 : gross === null ? null : gross - paid;
    return {
      id: r.id,
      document_type: r.document_type ?? 'invoice',
      invoice_format: r.invoice_format ?? 'xrechnung',
      pdf_business_case: r.pdf_business_case ?? null,
      pdf_recipient_consent: r.pdf_recipient_consent ?? false,
      pending_tax: r.pending_tax ?? null,
      tax_completion_status: r.pending_tax
        ? 'needs_supplement'
        : 'not_required',
      number: r.number,
      status: r.status,
      seller_snapshot: r.seller_snapshot,
      buyer_snapshot: r.buyer_snapshot,
      contact_id: r.contact_id,
      seller_contact_id: r.seller_contact_id ?? null,
      payment_terms: r.payment_terms ?? null,
      document_settings: r.document_settings ?? null,
      recipient: r.recipient ?? null,
      draft_version: r.draft_version ?? 1,
      monthly_service: false,
      required_field_issues: [],
      source_quote_id: r.source_quote_id,
      source_template_id: r.source_template_id ?? null,
      template_month: r.template_month ?? null,
      idempotency_key: r.idempotency_key ?? null,
      issue_date: r.issue_date,
      due_date: r.due_date,
      valid_until: r.valid_until,
      delivery_date: r.delivery_date,
      service_period_start: r.service_period_start ?? null,
      service_period_end: r.service_period_end ?? null,
      finalized_xml: r.finalized_xml,
      finalized_pdf_b64: r.finalized_pdf_b64,
      xml_sha256: r.xml_sha256,
      pdf_sha256: r.pdf_sha256,
      notes: str(r.notes),
      net_total: r.net_total === null ? null : num(r.net_total),
      net_total_eur: r.net_total === null ? null : toEur(num(r.net_total)),
      tax_total: r.tax_total === null ? null : num(r.tax_total),
      tax_total_eur: r.tax_total === null ? null : toEur(num(r.tax_total)),
      totals_complete:
        r.net_total !== null && r.tax_total !== null && r.gross_total !== null,
      gross_total: gross,
      gross_total_eur: gross === null ? null : toEur(gross),
      buyer_name:
        r.recipient?.name ?? r.buyer_name ?? snapStr(r.buyer_snapshot, 'name'),
      paid_sum: paid,
      paid_sum_eur: toEur(paid),
      remaining,
      remaining_eur: remaining === null ? null : toEur(remaining),
      created_at: iso(r.created_at),
      updated_at: iso(r.updated_at),
      items: [],
      document_ids: [],
      attachments: [],
      payments: [],
      reminders: [],
    };
  }

  private async coaIdByNumber(
    number: string,
    exec?: DbExecutor,
  ): Promise<string | null> {
    const res = await (exec ?? this.db).execute(
      sql`select id from chart_of_accounts where number = ${number} and tenant_id = ${tenantId()} limit 1`,
    );
    const row = res.rows[0] as { id: string } | undefined;
    return row?.id ?? null;
  }

  private async loadItems(
    invoiceId: string,
    exec?: DbExecutor,
  ): Promise<ItemRow[]> {
    const res = await (exec ?? this.db).execute(
      sql`select * from invoice_items where invoice_id = ${invoiceId} and tenant_id = ${tenantId()} order by position asc`,
    );
    return res.rows as ItemRow[];
  }

  normalizeItems(
    raw: {
      article_id?: string | null;
      name?: string | null;
      discount?: Discount | null;
      description?: string;
      quantity?: string | number | null;
      unit?: string;
      net_price?: number | null;
      net_price_eur?: string | number | null;
      tax_rate?: string | number | null;
      service_period_start?: string | null;
      service_period_end?: string | null;
      tax_exemption_reason?: string | null;
    }[],
  ): {
    article_id: string | null;
    name: string | null;
    discount: Discount | null;
    description: string;
    quantity: string;
    unit: string;
    net_price: number;
    tax_rate: string;
    service_period_start?: string | null;
    service_period_end?: string | null;
    tax_exemption_reason?: string | null;
  }[] {
    if (!Array.isArray(raw) || raw.length > 200)
      throw new BadRequestException({ error: 'too_many_invoice_items' });
    const issues: FieldIssue[] = [];
    const items = raw.map((it, index) => {
      // Title and line discount follow the invoice item rules.
      const name =
        optionalText(it.name, `items.${index}.name`, 300, issues)?.trim() ||
        null;
      const discount = discountField(
        it.discount,
        `items.${index}.discount`,
        issues,
      );
      const description =
        typeof it.description === 'string' ? it.description : '';
      if (!name && !description.trim()) {
        throw new BadRequestException({ error: 'invalid_item_description' });
      }
      const quantity = str(it.quantity ?? '1', '1') || '1';
      if (
        quantity.length > 32 ||
        !/^[+]?(\d+([.,]\d{0,4})?|[.,]\d{1,4})$/.test(quantity.trim())
      ) {
        throw new BadRequestException({ error: 'invalid_quantity' });
      }
      const netPrice =
        it.net_price !== undefined
          ? parseMinorInput(it.net_price, 'net_price')
          : parseEuroInput(it.net_price_eur ?? 0, 'net_price');
      const pct = rateToPct(it.tax_rate ?? '19');
      if (
        ![0, 7, 19].includes(pct) ||
        Number(quantity.replace(',', '.')) <= 0 ||
        Number(quantity.replace(',', '.')) > 99999999 ||
        !Number.isSafeInteger(netPrice) ||
        netPrice < 0 ||
        description.length > 2000 ||
        (it.unit?.length ?? 0) > 32
      )
        throw new BadRequestException({ error: 'invalid_invoice_item' });
      return {
        article_id: it.article_id ?? null,
        name,
        discount,
        description,
        // Canonicalize only after the legacy quote grammar and bounds pass.
        quantity: (() => {
          const [whole, fraction = ''] = quantity
            .trim()
            .replace(/^\+/, '')
            .replace(',', '.')
            .split('.');
          return `${BigInt(whole || '0')}.${fraction.padEnd(4, '0')}`;
        })(),
        unit: it.unit ?? 'Stk',
        net_price: netPrice,
        tax_rate: String(pct),
        service_period_start: it.service_period_start,
        service_period_end: it.service_period_end,
        tax_exemption_reason: it.tax_exemption_reason,
      };
    });
    if (issues.length) throw new RequiredFieldsError('draft', issues);
    return items;
  }

  async insertItems(
    invoiceId: string,
    items: {
      article_id: string | null;
      name?: string | null;
      discount?: Discount | null;
      description: string;
      quantity: string | null;
      unit: string;
      net_price: number | null;
      tax_rate: string | null;
      service_period_start?: string | null;
      service_period_end?: string | null;
      tax_exemption_reason?: string | null;
    }[],
    exec?: DbExecutor,
  ): Promise<void> {
    const db = exec ?? this.db;
    await assertWorkflowRecordActive(db, 'invoice', invoiceId);
    let pos = 0;
    for (const it of items) {
      if (it.article_id)
        await assertWorkflowRecordActive(db, 'article', it.article_id);
      pos += 1;
      await db.execute(
        sql`insert into invoice_items (id, tenant_id, invoice_id, position, article_id, name, discount, description, quantity, unit, net_price, tax_rate, service_period_start, service_period_end, tax_exemption_reason)
          values (${randomUUID()}, ${tenantId()}, ${invoiceId}, ${pos}, ${it.article_id}, ${it.name ?? null}, ${it.discount ? JSON.stringify(it.discount) : null}, ${it.description},
            ${it.quantity}, ${it.unit}, ${it.net_price}, ${it.tax_rate}, ${it.service_period_start ?? null}, ${it.service_period_end ?? null}, ${it.tax_exemption_reason ?? null})`,
      );
    }
  }
}

/** document_settings keys a quote accepts (see quoteSettings). */
const QUOTE_SETTING_KEYS = [
  'subject',
  'header_text',
  'footer_text',
  'discount',
] as const;

export function assertSnapshots(seller: unknown, buyer: unknown): void {
  for (const snap of [seller, buyer]) {
    if (typeof snap !== 'object' || snap === null || Array.isArray(snap)) {
      throw new BadRequestException({ error: 'missing_snapshot' });
    }
    if (
      Object.keys(snap).length > 32 ||
      JSON.stringify(snap).length > 16000 ||
      Object.values(snap).some(
        (v) =>
          typeof v !== 'string' ||
          v.length > 4000 ||
          [...v].some(
            (c) =>
              c.charCodeAt(0) < 32 && ![9, 10, 13].includes(c.charCodeAt(0)),
          ),
      )
    )
      throw new BadRequestException({ error: 'invalid_snapshot' });
  }
}

/** Allocate group rounding and document discounts back onto returned lines. */
function mapItems(
  rows: ItemRow[],
  discount?: Discount | null,
): InvoiceItemShape[] {
  const items = rows.map(mapItem);
  if (!items.every(hasAmounts))
    return items.map((item) => ({
      ...item,
      line_net: null,
      line_tax: null,
      line_gross: null,
      line_net_eur: null,
      line_tax_eur: null,
      line_gross_eur: null,
    }));
  const amounts = computeInvoiceAmounts(items, discount);
  return items.map((item, index) => ({
    ...item,
    ...amounts.lines[index],
    line_net_eur: toEur(amounts.lines[index].line_net),
    line_tax_eur: toEur(amounts.lines[index].line_tax),
    line_gross_eur: toEur(amounts.lines[index].line_gross),
  }));
}

export function mapItem(r: ItemRow): InvoiceItemShape {
  const qty = r.quantity === null ? null : str(r.quantity);
  const net = r.net_price === null ? null : num(r.net_price);
  const rate = r.tax_rate === null ? null : str(r.tax_rate);
  const lineNet =
    net === null || qty === null ? null : invoiceLineNet(net, qty, r.discount);
  const lineTax =
    lineNet === null || rate === null
      ? null
      : roundMinor(taxFromNet(lineNet, rateToPct(rate)), 2);
  const lineGross =
    lineNet === null || lineTax === null ? null : lineNet + lineTax;
  return {
    id: r.id,
    position: r.position,
    article_id: r.article_id,
    description: r.description,
    name: r.name ?? null,
    discount: r.discount ?? null,
    quantity: qty,
    unit: str(r.unit, 'Stk'),
    net_price: net,
    net_price_eur: net === null ? null : toEur(net),
    tax_rate: rate,
    service_period_start: r.service_period_start ?? null,
    service_period_end: r.service_period_end ?? null,
    tax_exemption_reason: r.tax_exemption_reason ?? null,
    line_net: lineNet,
    line_net_eur: lineNet === null ? null : toEur(lineNet),
    line_tax: lineTax,
    line_tax_eur: lineTax === null ? null : toEur(lineTax),
    line_gross: lineGross,
    line_gross_eur: lineGross === null ? null : toEur(lineGross),
  };
}

export function completeAmount(value: number | null): number {
  if (value === null)
    throw new BadRequestException({ error: 'incomplete_invoice_amounts' });
  return value;
}

export function snapStr(
  snap: Record<string, unknown>,
  ...keys: string[]
): string {
  for (const k of keys) {
    const v = snap[k];
    if (typeof v === 'string' && v.trim()) return v;
  }
  return '';
}

/** Preview and originals fail closed; an incomplete replacement is not an invoice. */
export async function buildPdfBuffer(invoice: InvoiceShape): Promise<Buffer> {
  return pdfkitBuffer(invoice);
}

async function pdfkitBuffer(invoice: InvoiceShape): Promise<Buffer> {
  return renderInvoicePdf(
    invoice,
    invoice.items.every(hasAmounts)
      ? computeInvoiceAmounts(
          invoice.items,
          invoice.document_settings?.discount,
        ).groups
      : [],
    await loadInvoiceLogo(invoice.seller_snapshot),
  );
}

/** Käufer-Referenz (BT-10) in den Buyer-Snapshot einbetten. */
function withBuyerReference(
  snap: Record<string, unknown>,
  ref: string | undefined,
): Record<string, unknown> {
  if (ref === undefined) return snap;
  const next = { ...snap };
  if (ref === '') delete next['buyer_reference'];
  else next['buyer_reference'] = ref;
  return next;
}

/** IBAN prüfen (Format + Mod-97, BT-84). Leere → null, ungültige → throw. */
export function sellerIbanOf(seller: Record<string, unknown>): string {
  const raw = snapStr(seller, 'iban').replace(/[\s-]/g, '').toUpperCase();
  if (!raw) {
    throw new BadRequestException({ error: 'missing_seller_iban' });
  }
  if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/.test(raw)) {
    throw new BadRequestException({ error: 'bad_seller_iban' });
  }
  const rearranged = raw.slice(4) + raw.slice(0, 4);
  const digits = [...rearranged]
    .map((ch) => (ch >= 'A' && ch <= 'Z' ? String(ch.charCodeAt(0) - 55) : ch))
    .join('');
  let rest = 0;
  for (const d of digits) rest = (rest * 10 + Number(d)) % 97;
  if (rest !== 1) {
    throw new BadRequestException({ error: 'bad_seller_iban' });
  }
  return raw;
}

/** XRechnung-Leitweg-Kennung des Käufers (BT-10, BR-DE-15: Pflicht). */
export function buyerReferenceOf(
  buyer: Record<string, unknown>,
): string | null {
  const v = snapStr(
    buyer,
    'buyer_reference',
    'leitweg_id',
    'leitwegid',
    'reference',
  );
  return v === '' ? null : v;
}

/** Ländercode normalisieren (BT-55/80): 'Deutschland'→DE, 2-letter direkt. */
export function countryCodeOf(
  snap: Record<string, unknown>,
  role: string,
): string {
  const raw = snapStr(snap, 'country').trim();
  if (/^[A-Za-z]{2}$/.test(raw)) return raw.toUpperCase();
  const lower = raw.toLowerCase();
  const map: Record<string, string> = {
    deutschland: 'DE',
    germany: 'DE',
    österreich: 'AT',
    oesterreich: 'AT',
    austria: 'AT',
    schweiz: 'CH',
    switzerland: 'CH',
    frankreich: 'FR',
    france: 'FR',
    niederlande: 'NL',
    netherlands: 'NL',
    belgien: 'BE',
    belgium: 'BE',
    italien: 'IT',
    italy: 'IT',
    spanien: 'ES',
    spain: 'ES',
    polen: 'PL',
    poland: 'PL',
  };
  const hit = map[lower];
  if (!hit) {
    throw new BadRequestException({ error: `bad_${role}_country` });
  }
  return hit;
}

/** Mengeneinheit → UNECE-REC-21-Code (BT-130). */
export function unitCodeOf(unit: string): string {
  const u = unit.trim().toLowerCase();
  if (u === '' || u === 'stk' || u === 'stück' || u === 'stueck' || u === 'c62')
    return 'C62';
  if (
    u === 'std' ||
    u === 'stunde' ||
    u === 'stunden' ||
    u === 'h' ||
    u === 'hur'
  )
    return 'HUR';
  if (u === 'tag' || u === 'tage' || u === 'day') return 'DAY';
  if (u === 'monat' || u === 'monate') return 'MON';
  if (['kg', 'kgm'].includes(u)) return 'KGM';
  if (['liter', 'ltr', 'l'].includes(u)) return 'LTR';
  if (['m', 'mtr'].includes(u)) return 'MTR';
  throw new BadRequestException({ error: 'unsupported_invoice_unit' });
}

/** Steuersatz → EN-16931-Kategorie (BT-151): S/E. */
export function vatCategoryOf(ratePct: number): 'S' {
  if (![7, 19].includes(ratePct))
    throw new BadRequestException({ error: 'unsupported_invoice_tax_case' });
  return 'S';
}

/**
 * XRechnung 3.0 (CII-Syntax, EN 16931).
 * Wirft 400 mit spezifischem Code, wenn Pflichtangaben fehlen —
 * finalize() fängt das ab (Rechnung bleibt Entwurf).
 */
export function buildXrechnungXml(invoice: InvoiceShape): string {
  assertEditorFinalization(invoice, invoice.items, 'xrechnung');
  if ((invoice.document_type ?? 'invoice') !== 'invoice') {
    throw new BadRequestException({ error: 'xrechnung_invoice_only' });
  }
  const seller = invoice.seller_snapshot;
  const buyer = invoice.buyer_snapshot;
  const sellerName =
    snapStr(seller, 'company', 'name') || snapStr(seller, 'name');
  const buyerName = snapStr(buyer, 'company', 'name') || snapStr(buyer, 'name');
  if (!sellerName) throw new BadRequestException({ error: 'missing_seller' });
  if (!buyerName) throw new BadRequestException({ error: 'missing_buyer' });
  const sellerStreet = snapStr(seller, 'street');
  const sellerZip = snapStr(seller, 'zip', 'postal_code');
  const sellerCity = snapStr(seller, 'city');
  const buyerStreet = snapStr(buyer, 'street');
  const buyerZip = snapStr(buyer, 'zip', 'postal_code');
  const buyerCity = snapStr(buyer, 'city');
  if (!sellerStreet || !sellerZip || !sellerCity) {
    throw new BadRequestException({ error: 'missing_seller_address' });
  }
  if (!buyerStreet || !buyerZip || !buyerCity) {
    throw new BadRequestException({ error: 'missing_buyer_address' });
  }
  const sellerCountry = countryCodeOf(seller, 'seller');
  const buyerCountry = countryCodeOf(buyer, 'buyer');
  // § 34a UStDV: tax-free, category E with the reason in words (BR-E-10).
  const smallBusiness = isSmallBusiness(invoice);
  if (smallBusiness) assertSmallBusinessScope(invoice, invoice.items);
  const categoryOf = (rate: number) =>
    smallBusiness ? 'E' : vatCategoryOf(rate);
  if (sellerCountry !== 'DE' || (buyerCountry !== 'DE' && !smallBusiness))
    throw new BadRequestException({
      error: 'unsupported_cross_border_tax_case',
    });
  assertDate(invoice.due_date, 'due_date');
  const sellerEmail = snapStr(seller, 'email');
  if (!sellerEmail) {
    throw new BadRequestException({ error: 'missing_seller_email' });
  }
  const sellerPhone = snapStr(seller, 'phone', 'tel', 'telefon');
  if (!sellerPhone) {
    throw new BadRequestException({ error: 'missing_seller_phone' });
  }
  const buyerEmail = snapStr(buyer, 'email');
  if (!EMAIL_RE.test(sellerEmail) || !EMAIL_RE.test(buyerEmail))
    throw new BadRequestException({ error: 'invalid_invoice_email' });
  const { vat_id: sellerVatId, tax_number: sellerTaxNo } =
    sellerNumbers(seller);
  if (!sellerVatId && !sellerTaxNo) {
    throw new BadRequestException({ error: 'missing_seller_tax_id' });
  }
  if (invoice.items.length === 0) {
    throw new BadRequestException({ error: 'empty_items' });
  }
  const content = xmlInvoiceContent(
    invoice,
    'xrechnung',
    'xrechnung_amounts_inconsistent',
  );
  // BT-84 is mandatory only for credit transfers (BR-61, BR-DE-23).
  const sellerIban =
    content.paymentMeansCode === '58' ? sellerIbanOf(seller) : '';
  const sellerBic = sellerIban
    ? snapStr(seller, 'bic').replace(/\s/g, '').toUpperCase()
    : '';
  const buyerExtra = snapStr(buyer, 'address_extra');
  const buyerRef = buyerReferenceOf(buyer);
  if (!buyerRef) {
    throw new BadRequestException({ error: 'missing_buyer_reference' });
  }
  const timingMode = invoice.document_settings?.service_timing?.mode;
  const periodXml = (
    start: string | null | undefined,
    end: string | null | undefined,
  ) => {
    assertDate(start, 'service_period_start');
    assertDate(end, 'service_period_end');
    if (start! > end!)
      throw new BadRequestException({ error: 'invalid_service_period' });
    return `<ram:BillingSpecifiedPeriod><ram:StartDateTime><udt:DateTimeString format="102">${start!.replaceAll('-', '')}</udt:DateTimeString></ram:StartDateTime><ram:EndDateTime><udt:DateTimeString format="102">${end!.replaceAll('-', '')}</udt:DateTimeString></ram:EndDateTime></ram:BillingSpecifiedPeriod>`;
  };
  let billingPeriod = '';
  let timingNote = '';
  let delivery = '';
  const english = invoice.document_settings?.language === 'en';
  if (timingMode === 'month') {
    const month = invoice.document_settings?.service_timing?.month;
    if (!month || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month))
      throw new BadRequestException({ error: 'invalid_performance_month' });
    const start = `${month}-01`;
    const last = new Date(`${start}T00:00:00Z`);
    last.setUTCMonth(last.getUTCMonth() + 1, 0);
    billingPeriod = periodXml(start, last.toISOString().slice(0, 10));
    const label = new Intl.DateTimeFormat(english ? 'en-GB' : 'de-DE', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(`${start}T00:00:00Z`));
    timingNote = english
      ? `Service month: ${label}. The billing period limits only represent the calendar month in machine-readable form, not exact actual service dates. The month does not confirm completion of the service. Deviating service periods are stated per line.`
      : `Leistungsmonat: ${label}. Die Grenzen des Abrechnungszeitraums bilden ausschließlich den Kalendermonat maschinell ab, keine taggenauen tatsächlichen Leistungsdaten. Die Monatsangabe bestätigt keinen Leistungsabschluss. Abweichende Leistungszeiträume sind je Position angegeben.`;
  } else if (
    timingMode === 'range' ||
    (!timingMode &&
      (invoice.service_period_start != null ||
        invoice.service_period_end != null))
  ) {
    billingPeriod = periodXml(
      invoice.service_period_start,
      invoice.service_period_end,
    );
  } else {
    const day =
      timingMode === 'issue_date' ? invoice.issue_date : invoice.delivery_date;
    delivery = (day ?? '').replaceAll('-', '');
    if (!/^\d{8}$/.test(delivery)) {
      if (
        timingMode ||
        !invoice.items.length ||
        invoice.items.some(
          (it) => !it.service_period_start || !it.service_period_end,
        )
      )
        throw new BadRequestException({ error: 'missing_delivery_date' });
      delivery = '';
    }
    if (timingMode === 'issue_date')
      timingNote = english
        ? 'Date of supply equals invoice date. This date does not confirm completion of the service.'
        : 'Leistungsdatum entspricht Rechnungsdatum. Diese Datumsangabe bestätigt keinen Leistungsabschluss.';
  }
  const issue = (invoice.issue_date ?? '').replaceAll('-', '');
  if (!/^\d{8}$/.test(issue)) {
    throw new BadRequestException({ error: 'missing_issue_date' });
  }
  if (invoice.items.length === 0) {
    throw new BadRequestException({ error: 'empty_items' });
  }
  const sellerRegs: string[] = [];
  for (const [value, scheme] of [
    [sellerVatId, 'VA'],
    [sellerTaxNo, 'FC'],
  ]) {
    if (value) {
      sellerRegs.push(
        `        <ram:SpecifiedTaxRegistration><ram:ID schemeID="${scheme}">${escXml(value)}</ram:ID></ram:SpecifiedTaxRegistration>`,
      );
    }
  }
  for (const it of invoice.items)
    if (!Number.isFinite(Number(it.tax_rate)))
      throw new BadRequestException({ error: 'bad_tax_rate' });
  const taxBlocks = [...content.groups]
    .sort((a, b) => a.rate - b.rate)
    .map(({ rate, ...v }) => {
      const cat = categoryOf(rate);
      const reason = smallBusiness
        ? `\n      <ram:ExemptionReason>${escXml(invoice.document_settings?.tax_exemption_reason?.trim() || SMALL_BUSINESS_STATEMENT)}</ram:ExemptionReason>`
        : '';
      return `    <ram:ApplicableTradeTax>
      <ram:CalculatedAmount>${formatPlain(v.tax)}</ram:CalculatedAmount>
      <ram:TypeCode>VAT</ram:TypeCode>${reason}
      <ram:BasisAmount>${formatPlain(v.net)}</ram:BasisAmount>
      <ram:CategoryCode>${cat}</ram:CategoryCode>
      <ram:RateApplicablePercent>${String(rate)}</ram:RateApplicablePercent>
    </ram:ApplicableTradeTax>`;
    })
    .join('\n');
  const lines = invoice.items
    .map((it, index) => {
      const line = content.lines[index];
      const rate = Number(it.tax_rate);
      const cat = categoryOf(rate);
      const qty = String(it.quantity).trim();
      if (!qty || !Number.isFinite(Number(qty))) {
        throw new BadRequestException({ error: 'bad_quantity' });
      }
      const linePeriod =
        it.service_period_start != null || it.service_period_end != null
          ? periodXml(it.service_period_start, it.service_period_end)
          : '';
      return `    <ram:IncludedSupplyChainTradeLineItem>
      <ram:AssociatedDocumentLineDocument><ram:LineID>${it.position}</ram:LineID></ram:AssociatedDocumentLineDocument>
      <ram:SpecifiedTradeProduct><ram:Name>${escXml(line.name)}</ram:Name>${line.description ? `<ram:Description>${escXml(line.description)}</ram:Description>` : ''}</ram:SpecifiedTradeProduct>
      <ram:SpecifiedLineTradeAgreement><ram:NetPriceProductTradePrice><ram:ChargeAmount>${formatPlain(completeAmount(it.net_price), 4)}</ram:ChargeAmount></ram:NetPriceProductTradePrice></ram:SpecifiedLineTradeAgreement>
      <ram:SpecifiedLineTradeDelivery><ram:BilledQuantity unitCode="${unitCodeOf(it.unit)}">${escXml(qty)}</ram:BilledQuantity></ram:SpecifiedLineTradeDelivery>
      <ram:SpecifiedLineTradeSettlement>
        <ram:ApplicableTradeTax><ram:TypeCode>VAT</ram:TypeCode><ram:CategoryCode>${cat}</ram:CategoryCode><ram:RateApplicablePercent>${String(rate)}</ram:RateApplicablePercent></ram:ApplicableTradeTax>${linePeriod}${lineAllowanceXml(line.allowance)}
        <ram:SpecifiedTradeSettlementLineMonetarySummation><ram:LineTotalAmount>${formatPlain(line.lineNet)}</ram:LineTotalAmount></ram:SpecifiedTradeSettlementLineMonetarySummation>
      </ram:SpecifiedLineTradeSettlement>
    </ram:IncludedSupplyChainTradeLineItem>`;
    })
    .join('\n');
  const paid = Math.max(0, Math.round(Number(invoice.paid_sum ?? 0)));
  const gross = content.grandTotal;
  const prepaid =
    paid > 0
      ? `\n        <ram:TotalPrepaidAmount>${formatPlain(paid)}</ram:TotalPrepaidAmount>`
      : '';
  const dueDate = (invoice.due_date ?? '').replaceAll('-', '');
  // One BG-? terms element (CII-SR-452): BT-20 text and BT-9 together.
  const termsDue = /^\d{8}$/.test(dueDate) && !paid;
  const paymentTerms =
    termsDue || content.termsText
      ? `\n      <ram:SpecifiedTradePaymentTerms>${content.termsText ? `<ram:Description>${escXml(content.termsText)}</ram:Description>` : ''}${termsDue ? `<ram:DueDateDateTime><udt:DateTimeString format="102">${dueDate}</udt:DateTimeString></ram:DueDateDateTime>` : ''}</ram:SpecifiedTradePaymentTerms>`
      : '';
  const documentAllowances = content.documentAllowances
    .map(
      (allowance) =>
        `\n      <ram:SpecifiedTradeAllowanceCharge><ram:ChargeIndicator><udt:Indicator>false</udt:Indicator></ram:ChargeIndicator><ram:ActualAmount>${formatPlain(allowance.amount)}</ram:ActualAmount><ram:ReasonCode>95</ram:ReasonCode><ram:Reason>${escXml(allowance.reason)}</ram:Reason><ram:CategoryTradeTax><ram:TypeCode>VAT</ram:TypeCode><ram:CategoryCode>${categoryOf(allowance.rate)}</ram:CategoryCode><ram:RateApplicablePercent>${String(allowance.rate)}</ram:RateApplicablePercent></ram:CategoryTradeTax></ram:SpecifiedTradeAllowanceCharge>`,
    )
    .join('');
  const notes = [...content.notes, ...(timingNote ? [timingNote] : [])]
    .map(
      (note) =>
        `\n    <ram:IncludedNote><ram:Content>${escXml(note)}</ram:Content></ram:IncludedNote>`,
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100" xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">
  <rsm:ExchangedDocumentContext><ram:BusinessProcessSpecifiedDocumentContextParameter><ram:ID>urn:factur-x.eu:1p0:basic</ram:ID></ram:BusinessProcessSpecifiedDocumentContextParameter><ram:GuidelineSpecifiedDocumentContextParameter><ram:ID>urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0</ram:ID></ram:GuidelineSpecifiedDocumentContextParameter></rsm:ExchangedDocumentContext>
  <rsm:ExchangedDocument>
    <ram:ID>${escXml(invoice.number)}</ram:ID>
    <ram:TypeCode>${invoice.correction_of ? '381' : '380'}</ram:TypeCode>
    <ram:IssueDateTime><udt:DateTimeString format="102">${issue}</udt:DateTimeString></ram:IssueDateTime>${notes}
  </rsm:ExchangedDocument>
  <rsm:SupplyChainTradeTransaction>
${lines}
    <ram:ApplicableHeaderTradeAgreement>
      <ram:BuyerReference>${escXml(buyerRef)}</ram:BuyerReference>
      <ram:SellerTradeParty>
        <ram:ID>${escXml(sellerVatId || sellerTaxNo)}</ram:ID>
        <ram:Name>${escXml(sellerName)}</ram:Name>
        <ram:DefinedTradeContact><ram:PersonName>${escXml(content.contactPerson ?? sellerName)}</ram:PersonName><ram:TelephoneUniversalCommunication><ram:CompleteNumber>${escXml(sellerPhone)}</ram:CompleteNumber></ram:TelephoneUniversalCommunication><ram:EmailURIUniversalCommunication><ram:URIID schemeID="EM">${escXml(sellerEmail)}</ram:URIID></ram:EmailURIUniversalCommunication></ram:DefinedTradeContact>
        <ram:PostalTradeAddress><ram:PostcodeCode>${escXml(sellerZip)}</ram:PostcodeCode><ram:LineOne>${escXml(sellerStreet)}</ram:LineOne><ram:CityName>${escXml(sellerCity)}</ram:CityName><ram:CountryID>${sellerCountry}</ram:CountryID></ram:PostalTradeAddress>
        <ram:URIUniversalCommunication><ram:URIID schemeID="EM">${escXml(sellerEmail)}</ram:URIID></ram:URIUniversalCommunication>
${sellerRegs.join('\n')}
      </ram:SellerTradeParty>
      <ram:BuyerTradeParty>
        <ram:Name>${escXml(buyerName)}</ram:Name>
        <ram:PostalTradeAddress><ram:PostcodeCode>${escXml(buyerZip)}</ram:PostcodeCode><ram:LineOne>${escXml(buyerStreet)}</ram:LineOne>${buyerExtra ? `<ram:LineTwo>${escXml(buyerExtra)}</ram:LineTwo>` : ''}<ram:CityName>${escXml(buyerCity)}</ram:CityName><ram:CountryID>${buyerCountry}</ram:CountryID></ram:PostalTradeAddress>
${buyerEmail ? `        <ram:URIUniversalCommunication><ram:URIID schemeID="EM">${escXml(buyerEmail)}</ram:URIID></ram:URIUniversalCommunication>\n` : ''}      </ram:BuyerTradeParty>
    </ram:ApplicableHeaderTradeAgreement>
    <ram:ApplicableHeaderTradeDelivery>
      ${delivery ? `<ram:ActualDeliverySupplyChainEvent><ram:OccurrenceDateTime><udt:DateTimeString format="102">${delivery}</udt:DateTimeString></ram:OccurrenceDateTime></ram:ActualDeliverySupplyChainEvent>` : ''}
    </ram:ApplicableHeaderTradeDelivery>
    <ram:ApplicableHeaderTradeSettlement>
      <ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>
      <ram:SpecifiedTradeSettlementPaymentMeans>
        <ram:TypeCode>${content.paymentMeansCode}</ram:TypeCode>${sellerIban ? `\n        <ram:PayeePartyCreditorFinancialAccount><ram:IBANID>${sellerIban}</ram:IBANID></ram:PayeePartyCreditorFinancialAccount>` : ''}${sellerBic ? `\n        <ram:PayeeSpecifiedCreditorFinancialInstitution><ram:BICID>${escXml(sellerBic)}</ram:BICID></ram:PayeeSpecifiedCreditorFinancialInstitution>` : ''}
      </ram:SpecifiedTradeSettlementPaymentMeans>
${taxBlocks}${billingPeriod ? `\n      ${billingPeriod}` : ''}${documentAllowances}${paymentTerms}
      <ram:SpecifiedTradeSettlementHeaderMonetarySummation>
        <ram:LineTotalAmount>${formatPlain(content.lineTotal)}</ram:LineTotalAmount>${content.allowanceTotal ? `\n        <ram:AllowanceTotalAmount>${formatPlain(content.allowanceTotal)}</ram:AllowanceTotalAmount>` : ''}
        <ram:TaxBasisTotalAmount>${formatPlain(content.taxBasisTotal)}</ram:TaxBasisTotalAmount>
        <ram:TaxTotalAmount currencyID="EUR">${formatPlain(content.taxTotal)}</ram:TaxTotalAmount>
        <ram:GrandTotalAmount>${formatPlain(content.grandTotal)}</ram:GrandTotalAmount>${prepaid}
        <ram:DuePayableAmount>${formatPlain(Math.max(0, gross - paid))}</ram:DuePayableAmount>
      </ram:SpecifiedTradeSettlementHeaderMonetarySummation>${
        invoice.correction_of
          ? `
      <ram:InvoiceReferencedDocument><ram:IssuerAssignedID>${escXml(invoice.correction_of.number)}</ram:IssuerAssignedID></ram:InvoiceReferencedDocument>`
          : ''
      }${content.accountingReference ? `\n      ${accountingReferenceXml(content.accountingReference)}` : ''}
    </ram:ApplicableHeaderTradeSettlement>
  </rsm:SupplyChainTradeTransaction>
</rsm:CrossIndustryInvoice>`;
}
