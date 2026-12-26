import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import {
  TAX_CASES,
  TAX_MODEL_VERSION,
  TAX_RULE_VERSION,
  taxRuleVersionForRows,
  NON_TAX_TECHNICAL_KINDS,
  deductibleTaxAmount,
  isPairedReverseCharge,
  reverseChargeAmounts,
  taxCaseIssues,
  type TaxFields,
} from './tax-cases';

/** Case identities never encode rate, entitlement, payment or review status. */
export const TAX_CATEGORIES = TAX_CASES.map((c) => c.id);
export type TaxCategory = (typeof TAX_CATEGORIES)[number];

export const POSTING_KINDS = [
  'manual-tax',
  'monthly-service-receipt',
  'monthly-service-complete',
  'monthly-service-cancel',
  'monthly-service-refund',
  'invoice-revenue',
  'invoice-vat',
  'invoice-payment',
  'invoice-vat-transfer',
  'invoice-advance',
  'invoice-advance-settlement',
  'invoice-advance-vat',
  'invoice-overpayment',
  'invoice-cancellation',
  'invoice-credit-unpaid',
  'invoice-credit-paid',
  'invoice-credit-vat',
  'invoice-credit-vat-pending',
  'invoice-credit-liability',
  'invoice-refund',
  'invoice-refund-vat',
  'invoice-overpayment-refund',
  'asset-depreciation',
  'asset-disposal-depreciation',
  'asset-disposal-residual',
  'receivable',
  'settlement',
  'payment',
  'manual',
  'import',
] as const;
export type PostingKind = (typeof POSTING_KINDS)[number];

export function isTaxCategory(value: unknown): value is TaxCategory {
  return typeof value === 'string' && TAX_CATEGORIES.includes(value);
}
export function isPostingKind(value: unknown): value is PostingKind {
  return (
    typeof value === 'string' &&
    (POSTING_KINDS as readonly string[]).includes(value)
  );
}

/** Only the domestic invoice producer may use this helper after checking place
 * of supply and invoice prerequisites. It does not classify arbitrary bookings.
 */
export function outputCategoryByRate(ratePct: number): TaxCategory {
  void ratePct;
  return 'domestic-sale';
}
/** Original import keys/context stay in the import source. A rate or a coarse
 * USt/VSt label does not resolve a legal case, especially historical functions.
 */
export function importCategory(
  taxType: string | null,
  ratePct: number | null,
): TaxCategory | null {
  void taxType;
  void ratePct;
  return null;
}
export function defaultCategoryByRate(ratePct: number): TaxCategory | null {
  void ratePct;
  return null;
}

/** Calculation version, not a persisted filing schema or historical rehash. */
export const USTVA_MAPPING_VERSION = 'ust-1a-2026-datev-v1-2026.1';
export const INCOMING_SERVICE_CASES = {
  'rc-incoming-eu-service': {
    direction: 'incoming',
    supplier: 'eu',
    legal_ground: 'UStG §3a(2), §13b(1)',
    rate: 19,
    entitlement: 'same-transaction-confirmed-deduction',
    basis_key: '46',
    tax_key: '47',
    input_tax_key: '67',
  },
  'rc-incoming-foreign-service': {
    direction: 'incoming',
    supplier: 'foreign',
    legal_ground: 'UStG §13b(2) Nr.1',
    rate: 19,
    entitlement: 'same-transaction-confirmed-deduction',
    basis_key: '84',
    tax_key: '85',
    input_tax_key: '67',
  },
} as const;
export const isIncomingServiceCase = (
  category: string | null | undefined,
): boolean => isPairedReverseCharge(category);

/** Historical capital-classification reader only. Do not use for new cases. */
export interface CapitalBookingContext {
  type?: string;
  currency?: string;
  tax_rate_pct: number;
  tax_amount: number;
  coa_id?: string | null;
  counter_coa_id?: string | null;
  coa_framework?: string | null;
  coa_number?: string | null;
  counter_coa_framework?: string | null;
  counter_coa_number?: string | null;
}
export function isValidNonTaxableCapital(row: CapitalBookingContext): boolean {
  return (
    row.type === 'entry' &&
    row.currency === 'EUR' &&
    row.tax_rate_pct === 0 &&
    row.tax_amount === 0 &&
    !!row.coa_id &&
    !!row.counter_coa_id &&
    row.coa_id !== row.counter_coa_id &&
    row.coa_framework === '04' &&
    row.coa_number === '1298' &&
    row.counter_coa_framework === '04' &&
    row.counter_coa_number === '2900'
  );
}

export interface UstvaInput
  extends TaxFields, Omit<CapitalBookingContext, 'tax_rate_pct'> {
  id: string;
  posting_kind: string;
  amount: number;
  tax_amount: number;
  /** Historical convenience only; never a fallback for tax_rate/null. */
  tax_rate_pct?: number;
  currency?: string;
  import_direction?: number;
  reversal_of?: string | null;
  booking_date?: string;
  tax_date?: string | null;
  status?: string;
  invoice_tax_method?: string | null;
  invoice_id?: string | null;
  parent_booking_id?: string | null;
  invoice_payment_id?: string | null;
  invoice_correction_id?: string | null;
  invoice_refund_id?: string | null;
  monthly_service_event_id?: string;
  asset_id?: string | null;
  asset_disposal_id?: string | null;
  /** Complete posted/reversed early payment sources for this service item. */
  invoice_service_payments?: UstvaInput[];
  invoice_adjustment_evidence?: { valid: boolean; source: unknown };
  tax_case_evidence?: { valid: boolean; documents: unknown[] };
  /** Retained source metadata is not applied by the new-model calculator. */
  capital_classification?: {
    valid: boolean;
    decision: import('../bookings/capital-classification').CapitalClassification;
  };
  [key: string]: unknown;
}

/** Versioned per-item identity; unmarked historical sources retain old semantics. */
export function ordinaryInvoiceService(row: { tax_context?: unknown }): {
  version: 'ordinary-service-v1';
  item_id: string;
  service_date: string;
} | null {
  const context = row.tax_context;
  if (!context || typeof context !== 'object') return null;
  const service = (context as Record<string, unknown>).invoice_service;
  if (!service || typeof service !== 'object') return null;
  const value = service as Record<string, unknown>;
  return value.version === 'ordinary-service-v1' &&
    typeof value.item_id === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value.item_id,
    ) &&
    typeof value.service_date === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(value.service_date)
    ? (value as {
        version: 'ordinary-service-v1';
        item_id: string;
        service_date: string;
      })
    : null;
}
/** Rows that carry the consideration of an EU B2B service (Kz 21, ZM).
 * The service is reported for the period it was performed in, under Soll
 * and Ist alike (§ 13b Abs. 1, § 18a Abs. 8 UStG); an invoice payment only
 * settles the receivable. */
export function isEuB2bServiceSupply(
  row: Pick<UstvaInput, 'tax_category' | 'posting_kind'>,
): boolean {
  return (
    row.tax_category === 'eu-b2b-service' &&
    (row.posting_kind === 'manual' || row.posting_kind === 'invoice-revenue')
  );
}
export function isEarlyInvoicePayment(row: UstvaInput): boolean {
  const service = ordinaryInvoiceService(row);
  return (
    row.posting_kind === 'invoice-payment' &&
    !!service &&
    !!row.booking_date &&
    row.booking_date < service.service_date
  );
}

/** Kennziffern je Anteil: festgeschrieben (`posted`/`reversed`) vs. Entwurf (`draft`).
 * Die Summen beider Anteile ergeben die kombinierten Gesamtwerte. */
export const USTVA_MONEY_FIELDS = [
  'kz81_basis_19',
  'kz81_tax_19',
  'kz86_basis_7',
  'kz86_tax_7',
  'kz35_basis_other',
  'kz36_tax_other',
  'kz87_basis_zero',
  'kz41_eu_supply',
  'kz43_export',
  'kz89_acquisition_basis',
  'kz93_acquisition_basis_7',
  'kz90_acquisition_basis_zero',
  'kz95_acquisition_basis_other',
  'kz98_acquisition_tax_other',
  'acquisition_tax_19',
  'acquisition_tax_7',
  'kz46_eu_service_basis',
  'kz47_eu_service_tax',
  'kz84_rc_basis',
  'kz85_rc_tax',
  'kz21_eu_b2b_service_basis',
  'kz66_input_tax',
  'kz61_input_eu_acquisition',
  'kz62_input_eu_import',
  'kz67_input_rc',
  'exempt_review_sum',
  'kz83_balance',
] as const;
export type UstvaMoneyField = (typeof USTVA_MONEY_FIELDS)[number];
/** Exempt sales without input tax (Kz 48), only where such a source exists:
 * earlier calculations and snapshots carry no field. */
export interface UstvaExemptTotals {
  kz48_exempt_basis?: number;
  /** Rent in it (§ 4 Nr. 12 UStG); the annual return has a line of its own. */
  kz48_rent_basis?: number;
}
export type UstvaMoneyTotals = Record<UstvaMoneyField, number> &
  UstvaExemptTotals;

export interface UstvaSums extends UstvaExemptTotals {
  schema: '2026';
  mapping_version: string;
  status: 'preview';
  submission_ready: false;
  method: 'soll' | 'ist';
  period: string;
  kz81_basis_19: number;
  kz81_tax_19: number;
  kz86_basis_7: number;
  kz86_tax_7: number;
  kz35_basis_other: number;
  kz36_tax_other: number;
  kz87_basis_zero: number;
  kz41_eu_supply: number;
  kz43_export: number;
  kz89_acquisition_basis: number;
  kz93_acquisition_basis_7: number;
  kz90_acquisition_basis_zero: number;
  kz95_acquisition_basis_other: number;
  kz98_acquisition_tax_other: number;
  acquisition_tax_19: number;
  acquisition_tax_7: number;
  kz46_eu_service_basis: number;
  kz47_eu_service_tax: number;
  kz84_rc_basis: number;
  kz85_rc_tax: number;
  /** Nicht steuerbare sonstige Leistungen nach § 18b Satz 1 Nr. 2 UStG. */
  kz21_eu_b2b_service_basis: number;
  kz66_input_tax: number;
  kz61_input_eu_acquisition: number;
  kz62_input_eu_import: number;
  kz67_input_rc: number;
  exempt_review_sum: number;
  kz83_balance: number;
  booking_count: number;
  locked_booking_count: number;
  draft_booking_count: number;
  /** IDs der gezählten Entwürfe (exakt `draft_booking_count` Einträge). */
  draft_ids: string[];
  locked_totals: UstvaMoneyTotals;
  draft_totals: UstvaMoneyTotals;
  skipped_foreign: number;
  snapshot_hash: string;
  source_rows: UstvaInput[];
  monthly_services?: import('../invoices/monthly-services/reporting').MonthlyReport;
  blocking_issues: Array<{
    id: string;
    reason: string;
    message?: string;
    invoice_id?: string;
    item_id?: string;
  }>;
  warn: string[];
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    if (value instanceof Date) return value.toISOString();
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, child]) => [key, canonical(child)]),
    );
  }
  return value;
}
function checked(value: number): number {
  if (!Number.isSafeInteger(value)) throw new RangeError('unsafe_money_total');
  return value;
}
const TECHNICAL = new Set<string>(NON_TAX_TECHNICAL_KINDS);

const zeroMoneyTotals = (): UstvaMoneyTotals =>
  Object.fromEntries(USTVA_MONEY_FIELDS.map((field) => [field, 0])) as Record<
    UstvaMoneyField,
    number
  >;

/** Kz 83 aus den Steuerbeträgen minus den abziehbaren Vorsteuern. */
function ustvaBalanceOf(t: UstvaMoneyTotals): number {
  return checked(
    Number(
      [
        t.kz81_tax_19,
        t.kz86_tax_7,
        t.kz36_tax_other,
        t.acquisition_tax_19,
        t.acquisition_tax_7,
        t.kz98_acquisition_tax_other,
        t.kz47_eu_service_tax,
        t.kz85_rc_tax,
        -t.kz66_input_tax,
        -t.kz61_input_eu_acquisition,
        -t.kz62_input_eu_import,
        -t.kz67_input_rc,
      ].reduce((sum, value) => sum + BigInt(value), 0n),
    ),
  );
}

/**
 * BMF USt 1 A 2026. Incoming RC liability and deductible input VAT share one
 * source row. No legacy category inference and no separate input-rc entries.
 * Unsupported cases block, including when their chosen role would be excluded.
 * Invoice adjustment proofs and Soll/Ist allocation semantics remain unchanged.
 * Monthly-service events are added once by the transaction-bound report reader;
 * their technical journal components are only included in the source hash here.
 * https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/2025-12-29-vordruckmuster-USt-voranmeldung-2026.pdf
 */
export function aggregateUstva(
  rows: UstvaInput[],
  period: string,
  method: 'soll' | 'ist',
  tenant = '',
): UstvaSums {
  if (!/^2026-(?:0[1-9]|1[0-2]|Q[1-4])$/.test(period))
    throw new BadRequestException({
      error: 'bad_period',
      supported_schema: '2026',
    });
  if (!['soll', 'ist'].includes(method))
    throw new BadRequestException({ error: 'bad_tax_method' });
  const s: UstvaSums = {
    schema: '2026',
    mapping_version:
      `ust-1a-2026-${taxRuleVersionForRows(rows)}` +
      (rows.some(ordinaryInvoiceService) ? '+ordinary-service-v1' : '') +
      // Kz 21 is a new calculation for these sources; earlier results for
      // the same rows were blocked, so the fingerprint must differ.
      (rows.some((row) => row.tax_category === 'eu-b2b-service')
        ? '+eu-b2b-kz21-v1'
        : '') +
      (rows.some((row) => row.tax_category === 'exempt-sale-without-deduction')
        ? '+exempt-kz48-v1'
        : ''),
    status: 'preview',
    submission_ready: false,
    method,
    period,
    kz81_basis_19: 0,
    kz81_tax_19: 0,
    kz86_basis_7: 0,
    kz86_tax_7: 0,
    kz35_basis_other: 0,
    kz36_tax_other: 0,
    kz87_basis_zero: 0,
    kz41_eu_supply: 0,
    kz43_export: 0,
    kz89_acquisition_basis: 0,
    kz93_acquisition_basis_7: 0,
    kz90_acquisition_basis_zero: 0,
    kz95_acquisition_basis_other: 0,
    kz98_acquisition_tax_other: 0,
    acquisition_tax_19: 0,
    acquisition_tax_7: 0,
    kz46_eu_service_basis: 0,
    kz47_eu_service_tax: 0,
    kz84_rc_basis: 0,
    kz85_rc_tax: 0,
    kz21_eu_b2b_service_basis: 0,
    kz66_input_tax: 0,
    kz61_input_eu_acquisition: 0,
    kz62_input_eu_import: 0,
    kz67_input_rc: 0,
    exempt_review_sum: 0,
    kz83_balance: 0,
    booking_count: 0,
    locked_booking_count: 0,
    draft_booking_count: 0,
    draft_ids: [],
    locked_totals: zeroMoneyTotals(),
    draft_totals: zeroMoneyTotals(),
    skipped_foreign: 0,
    snapshot_hash: '',
    source_rows: [],
    blocking_issues: [],
    warn: [
      'Nur Rechenvorschau. Keine archivierte Abgabe, kein Annahmeprotokoll. Besteuerungsart, Vorsteuerberechtigung und Abgabefrequenz sind nicht verifiziert.',
    ],
  };
  const block = (r: UstvaInput, reason: string, message?: string) =>
    s.blocking_issues.push({
      id: r.id,
      reason,
      ...(message ? { message } : {}),
    });
  const seen = new Set<string>();
  for (const r of rows) {
    if (!Number.isSafeInteger(r.amount) || !Number.isSafeInteger(r.tax_amount))
      throw new RangeError('unsafe_money_amount');
    if (seen.has(r.id)) {
      block(
        r,
        'duplicate_tax_source',
        'Die Steuerquelle wurde mehrfach an die Berechnung übergeben.',
      );
      continue;
    }
    seen.add(r.id);
    // Festgeschrieben vs. Entwurf: jede gezählte Zeile trägt zu genau einem
    // Anteil bei. `reversed` zählt zum festgeschriebenen Anteil, nur `draft`
    // zum Entwurf. `draft_ids` enthält daher exakt die gezählten Entwürfe.
    const share = r.status === 'draft' ? s.draft_totals : s.locked_totals;
    const kind = r.posting_kind;
    // Do not allow a role or historical classification to hide malformed facts.
    const issues = taxCaseIssues(r, 'ustva');
    for (const issue of issues) block(r, issue.code, issue.message);
    if (r.capital_classification)
      block(
        r,
        'historical_tax_classification_not_new_model',
        'Historische Kapitalentscheidungen werden nicht in das neue Modell umgedeutet.',
      );
    const input =
      r.tax_category === 'domestic-purchase' ||
      isIncomingServiceCase(r.tax_category);
    const euService = r.tax_category === 'eu-b2b-service';
    const inScope =
      !TECHNICAL.has(kind) &&
      kind !== 'payment' &&
      r.tax_category !== 'non-taxable-outside-exchange' &&
      r.tax_category !== 'non-taxable-payroll' &&
      r.tax_category !== 'eu-purchase-margin-scheme' &&
      // § 19 UStG: no line in the advance return.
      r.tax_category !== 'small-business-sale' &&
      (euService
        ? isEuB2bServiceSupply(r)
        : kind === 'manual' ||
          kind === 'import' ||
          kind === 'invoice-refund' ||
          input ||
          (method === 'soll' &&
            ['receivable', 'invoice-revenue', 'invoice-credit-unpaid'].includes(
              kind,
            )) ||
          (method === 'ist' &&
            ['settlement', 'invoice-payment'].includes(kind)) ||
          (method === 'soll' && isEarlyInvoicePayment(r)));
    if (inScope) s.booking_count = checked(s.booking_count + 1);
    if (inScope) {
      if (r.status === 'draft') {
        s.draft_booking_count = checked(s.draft_booking_count + 1);
        s.draft_ids.push(r.id);
      } else s.locked_booking_count = checked(s.locked_booking_count + 1);
    }
    // Keep the report's unresolved-basis field without inventing an exempt case.
    if (inScope && r.tax_category === null && (r.currency ?? 'EUR') === 'EUR') {
      const direction = kind === 'import' && r.import_direction === -1 ? -1 : 1;
      const unresolvedBasis = [
        'import',
        'receivable',
        'invoice-payment',
        'invoice-refund',
      ].includes(kind)
        ? checked(r.amount - r.tax_amount)
        : r.amount;
      s.exempt_review_sum = checked(
        s.exempt_review_sum + checked(unresolvedBasis * direction),
      );
      share.exempt_review_sum = checked(
        share.exempt_review_sum + checked(unresolvedBasis * direction),
      );
    }
    if ((r.currency ?? 'EUR') !== 'EUR' && inScope)
      s.skipped_foreign = checked(s.skipped_foreign + 1);
    const adjustment =
      kind === 'invoice-refund' || kind === 'invoice-credit-unpaid';
    if (adjustment && !r.invoice_adjustment_evidence?.valid)
      block(r, 'invoice_correction_refund_evidence_invalid');
    if (
      issues.length ||
      r.capital_classification ||
      (adjustment && !r.invoice_adjustment_evidence?.valid) ||
      !inScope
    )
      continue;
    if (
      kind !== 'invoice-refund' &&
      !euService &&
      r.invoice_tax_method &&
      r.invoice_tax_method !== method
    ) {
      block(r, 'invoice_tax_method_mismatch');
      continue;
    }
    if (
      kind === 'import' &&
      r.import_direction !== undefined &&
      ![1, -1].includes(r.import_direction)
    ) {
      block(r, 'invalid_import_direction');
      continue;
    }
    const dir =
      kind === 'import' ? (r.import_direction ?? (input ? -1 : 1)) : 1;
    let amount = checked(r.amount * dir),
      tax = checked(r.tax_amount * dir);
    const service = ordinaryInvoiceService(r);
    if (
      method === 'soll' &&
      kind === 'invoice-revenue' &&
      service &&
      !euService
    ) {
      const payments = r.invoice_service_payments;
      if (!Array.isArray(payments)) {
        block(r, 'invoice_service_payment_sources_missing');
        continue;
      }
      const revenueDirection = r.amount < 0 ? -1 : 1;
      const paymentIds = new Set<string>();
      let invalid = false;
      for (const payment of payments) {
        const identity = ordinaryInvoiceService(payment);
        if (
          paymentIds.has(payment.id) ||
          !isEarlyInvoicePayment(payment) ||
          payment.invoice_id !== r.invoice_id ||
          identity?.item_id !== service.item_id ||
          identity.service_date !== service.service_date ||
          !['posted', 'reversed', 'draft'].includes(payment.status ?? '') ||
          payment.tax_rate !== r.tax_rate ||
          payment.tax_category !== r.tax_category ||
          payment.currency !== r.currency ||
          taxCaseIssues(payment, 'ustva').length
        ) {
          invalid = true;
          break;
        }
        paymentIds.add(payment.id);
        amount = checked(
          amount -
            checked(
              checked(payment.amount - payment.tax_amount) * revenueDirection,
            ),
        );
        tax = checked(tax - checked(payment.tax_amount * revenueDirection));
      }
      if (invalid) {
        block(r, 'invoice_service_payment_sources_invalid');
        continue;
      }
    }
    const rc = isIncomingServiceCase(r.tax_category);
    const basis =
      !rc &&
      ['import', 'receivable', 'invoice-payment', 'invoice-refund'].includes(
        kind,
      )
        ? checked(amount - tax)
        : amount;
    switch (r.tax_category) {
      case 'domestic-sale':
        if (r.tax_rate === 19) {
          s.kz81_basis_19 = checked(s.kz81_basis_19 + basis);
          s.kz81_tax_19 = checked(s.kz81_tax_19 + tax);
          share.kz81_basis_19 = checked(share.kz81_basis_19 + basis);
          share.kz81_tax_19 = checked(share.kz81_tax_19 + tax);
        } else if (r.tax_rate === 7) {
          s.kz86_basis_7 = checked(s.kz86_basis_7 + basis);
          s.kz86_tax_7 = checked(s.kz86_tax_7 + tax);
          share.kz86_basis_7 = checked(share.kz86_basis_7 + basis);
          share.kz86_tax_7 = checked(share.kz86_tax_7 + tax);
        } else block(r, 'tax_rate_combination_unsupported');
        break;
      case 'domestic-purchase':
        s.kz66_input_tax = checked(
          s.kz66_input_tax + deductibleTaxAmount(tax, r),
        );
        share.kz66_input_tax = checked(
          share.kz66_input_tax + deductibleTaxAmount(tax, r),
        );
        break;
      case 'rc-incoming-eu-service':
      case 'rc-incoming-foreign-service': {
        const paired = reverseChargeAmounts(basis, r, tax);
        if (r.tax_category === 'rc-incoming-eu-service') {
          s.kz46_eu_service_basis = checked(
            s.kz46_eu_service_basis + paired.basis,
          );
          s.kz47_eu_service_tax = checked(
            s.kz47_eu_service_tax + paired.tax_liability,
          );
          share.kz46_eu_service_basis = checked(
            share.kz46_eu_service_basis + paired.basis,
          );
          share.kz47_eu_service_tax = checked(
            share.kz47_eu_service_tax + paired.tax_liability,
          );
        } else {
          s.kz84_rc_basis = checked(s.kz84_rc_basis + paired.basis);
          s.kz85_rc_tax = checked(s.kz85_rc_tax + paired.tax_liability);
          share.kz84_rc_basis = checked(share.kz84_rc_basis + paired.basis);
          share.kz85_rc_tax = checked(share.kz85_rc_tax + paired.tax_liability);
        }
        s.kz67_input_rc = checked(
          s.kz67_input_rc + paired.deductible_input_tax,
        );
        share.kz67_input_rc = checked(
          share.kz67_input_rc + paired.deductible_input_tax,
        );
        break;
      }
      case 'eu-b2b-service':
        // Net consideration, no German tax and no input tax.
        s.kz21_eu_b2b_service_basis = checked(
          s.kz21_eu_b2b_service_basis + basis,
        );
        share.kz21_eu_b2b_service_basis = checked(
          share.kz21_eu_b2b_service_basis + basis,
        );
        break;
      case 'exempt-sale-without-deduction':
        for (const total of [s, share]) {
          total.kz48_exempt_basis = checked(
            (total.kz48_exempt_basis ?? 0) + basis,
          );
          if (r.tax_subcase === 'section-4-no-12')
            total.kz48_rent_basis = checked(
              (total.kz48_rent_basis ?? 0) + basis,
            );
        }
        break;
      default:
        // Schema compatibility only: no invented tax-free/zero/payment fallback.
        s.exempt_review_sum = checked(s.exempt_review_sum + basis);
        share.exempt_review_sum = checked(share.exempt_review_sum + basis);
        block(r, 'ustva_tax_case_unsupported');
    }
  }
  s.kz83_balance = ustvaBalanceOf(s);
  s.locked_totals.kz83_balance = ustvaBalanceOf(s.locked_totals);
  s.draft_totals.kz83_balance = ustvaBalanceOf(s.draft_totals);
  s.draft_ids.sort();
  if (s.draft_ids.length)
    s.warn.push(
      'Die Vorschau enthält Entwürfe. Festgeschriebener Anteil und Entwurfs-Anteil sind getrennt ausgewiesen; erst der Perioden-Lock schreibt die Entwürfe fest.',
    );
  if (s.blocking_issues.length)
    s.warn.push(...new Set(s.blocking_issues.map((i) => i.reason)));
  // Every source, including excluded/blocked/duplicate rows, affects this new
  // version's fingerprint. No historical snapshot is rewritten or rehashed.
  s.source_rows = rows
    .map((r) => structuredClone(r))
    .sort((a, b) => a.id.localeCompare(b.id));
  s.snapshot_hash = createHash('sha256')
    .update(
      JSON.stringify(
        canonical({
          tenant,
          period,
          method,
          mapping_version: s.mapping_version,
          tax_model_version: TAX_MODEL_VERSION,
          tax_rule_version: TAX_RULE_VERSION,
          rows: s.source_rows,
        }),
      ),
    )
    .digest('hex');
  return s;
}
