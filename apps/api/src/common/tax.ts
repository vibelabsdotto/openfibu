import { createHash } from 'node:crypto';

/**
 * Steuerkategorien je Buchung (P0-06-Grundlage) + UStVA-Kennziffern
 * nach BMF-Vordruckmuster 2026 (USt 1 A).
 *
 * - `tax_category`: explizite steuerliche Einordnung jeder Buchung.
 *   Die Invoice-Engine stempelt je Steuergruppe, manuelle Buchungen
 *   wählen (Default aus Steuersatz), der Import mappt Steuerschlüssel.
 * - `posting_kind`: buchungstechnische Rolle. Entscheidet, welche Zeilen
 *   der UStVA-Arbeitsnachweis zählt:
 *   - Soll-Versteuerung (Regelfall): `receivable` + `manual` + `import`,
 *   - Ist-Versteuerung (nur mit Genehmigung): `settlement` + `manual` + `import`,
 *   - `payment` (reine Zahlungsbewegung) zählt nie.
 */
export const TAX_CATEGORIES = [
  'domestic-standard', // 19 %, Kz 81 (BMG), Steuer 19 %
  'domestic-reduced', // 7 %, Kz 86 (BMG), Steuer 7 %
  'domestic-other', // anderer Satz, Kz 35 (BMG) + 36 (Steuer)
  'domestic-zero', // 0 %-Satz, Kz 87 (BMG)
  'eu-supply', // innerg. Lieferung, Kz 41 (ZM-Pflicht gesondert prüfen)
  'export', // Ausfuhrlieferung, Kz 43
  'eu-acquisition', // innerg. Erwerb, Kz 89 + 93/95 nach Satz
  'reverse-charge', // Alt-Kategorie ohne Richtung: zwingender Klärungsfall
  'rc-incoming-eu-service', // §3a(2), §13b(1): recipient liability only
  'rc-incoming-third-country-service', // §3a(2), §13b(2) Nr.1
  'input-rc-eu-service', // separately declared full §15(1) Nr.4 entitlement
  'input-rc-third-country-service',
  'input-standard', // Vorsteuer 19 %, Kz 66
  'input-reduced', // Vorsteuer 7 %, Kz 66
  'input-other', // Vorsteuer anderer Satz, Kz 66
  'input-eu-acquisition', // Vorsteuer innerg. Erwerb, Kz 61
  'input-eu-import', // Einfuhrumsatzsteuer, Kz 62
  'input-reverse-charge', // Vorsteuer §13b, Kz 67
  'exempt-review', // steuerfrei/ohne Zuordnung → Klärungsbedarf, keine Auto-Kz
  'payment', // reine Zahlungsbewegung, zählt nie
  'non-taxable-capital', // SKR04 1298 an 2900, keine Lieferung/Leistung
] as const;

export type TaxCategory = (typeof TAX_CATEGORIES)[number];

export const POSTING_KINDS = [
  'monthly-service-receipt',
  'monthly-service-complete',
  'monthly-service-cancel',
  'monthly-service-refund',
  'invoice-revenue', // net receivable against revenue; separate VAT pair
  'invoice-vat',
  'invoice-payment', // gross allocated cash against debtor, tax metadata
  'invoice-vat-transfer',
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
  'asset-disposal-depreciation',
  'asset-disposal-residual',
  'receivable', // Forderung (Engine, sent)
  'settlement', // Umbuchung Wartekonto→Erlös (Engine, paid)
  'payment', // Bank an Debitor (Engine, nur mit Bankverknüpfung)
  'manual', // manuell erfasst (netto in amount, Steuer in tax_amount)
  'import', // Bank-/WISO-Import (brutto in amount, Steuer in tax_amount)
] as const;

export type PostingKind = (typeof POSTING_KINDS)[number];

export function isTaxCategory(v: unknown): v is TaxCategory {
  return (
    typeof v === 'string' && (TAX_CATEGORIES as readonly string[]).includes(v)
  );
}

export function isPostingKind(v: unknown): v is PostingKind {
  return (
    typeof v === 'string' && (POSTING_KINDS as readonly string[]).includes(v)
  );
}

/** Output-Kategorie aus Steuersatz (19/7/0/sonst). Input wählt der Nutzer. */
export function outputCategoryByRate(ratePct: number): TaxCategory {
  if (ratePct === 19) return 'domestic-standard';
  if (ratePct === 7) return 'domestic-reduced';
  if (ratePct === 0) return 'exempt-review';
  return 'domestic-other';
}

/**
 * Import-Kategorie aus BU-Schlüssel-Typ + Satz (WISO/tax_keys.json).
 * Unbekannt/ohne Satz → `exempt-review` (Klärungsbedarf statt Raten).
 */
export function importCategory(
  taxType: string | null,
  ratePct: number | null,
): TaxCategory {
  if (taxType === 'VSt') {
    if (ratePct === 19) return 'input-standard';
    if (ratePct === 7) return 'input-reduced';
    if (ratePct !== null) return 'input-other';
    return 'exempt-review';
  }
  if (taxType === 'USt') {
    if (ratePct === null) return 'exempt-review';
    return outputCategoryByRate(ratePct);
  }
  if (taxType === '§13b') return 'reverse-charge';
  return 'exempt-review';
}

/** Manuelle Buchung ohne Kategorie: Default aus Satz (Input bleibt Handarbeit). */
export function defaultCategoryByRate(ratePct: number): TaxCategory {
  return outputCategoryByRate(ratePct);
}

/** Versioned calculation rules, not a persisted filing snapshot. SCALE=4. */
export const USTVA_MAPPING_VERSION = 'ust-1a-2026-v6-capital-classification';

export const INCOMING_SERVICE_CASES = {
  'rc-incoming-eu-service': {
    direction: 'incoming',
    supplier: 'eu',
    legal_ground: 'UStG §3a(2), §13b(1)',
    rate: 19,
    entitlement: 'not-claimed',
    basis_key: '46',
    tax_key: '47',
  },
  'rc-incoming-third-country-service': {
    direction: 'incoming',
    supplier: 'third-country',
    legal_ground: 'UStG §3a(2), §13b(2) Nr.1',
    rate: 19,
    entitlement: 'not-claimed',
    basis_key: '84',
    tax_key: '85',
  },
  'input-rc-eu-service': {
    direction: 'incoming',
    supplier: 'eu',
    legal_ground: 'UStG §15(1) Nr.4, §13b(1)',
    rate: 19,
    entitlement: 'separately-declared-full-business-deduction',
    tax_key: '67',
  },
  'input-rc-third-country-service': {
    direction: 'incoming',
    supplier: 'third-country',
    legal_ground: 'UStG §15(1) Nr.4, §13b(2) Nr.1',
    rate: 19,
    entitlement: 'separately-declared-full-business-deduction',
    tax_key: '67',
  },
} as const;
export const isIncomingServiceCase = (category: string) =>
  Object.hasOwn(INCOMING_SERVICE_CASES, category);

/** Account metadata must come from same-tenant lookups, never client claims. */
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

export interface UstvaInput extends CapitalBookingContext {
  id: string;
  posting_kind: string;
  tax_category: string;
  amount: number;
  tax_amount: number;
  tax_rate_pct: number;
  currency?: string;
  import_direction?: number;
  reversal_of?: string | null;
  booking_date?: string;
  tax_date?: string | null;
  status?: string;
  invoice_tax_method?: string | null;
  invoice_id?: string | null;
  invoice_payment_id?: string | null;
  invoice_correction_id?: string | null;
  invoice_refund_id?: string | null;
  monthly_service_event_id?: string;
  invoice_adjustment_evidence?: { valid: boolean; source: unknown };
  tax_case_evidence?: { valid: boolean; documents: unknown[] };
  capital_classification?: {
    valid: boolean;
    decision: import('../bookings/capital-classification').CapitalClassification;
  };
}

export interface UstvaSums {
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
  kz66_input_tax: number;
  kz61_input_eu_acquisition: number;
  kz62_input_eu_import: number;
  kz67_input_rc: number;
  exempt_review_sum: number;
  kz83_balance: number;
  booking_count: number;
  skipped_foreign: number;
  snapshot_hash: string;
  source_rows: UstvaInput[];
  monthly_services?: import('../invoices/monthly-services/reporting').MonthlyReport;
  blocking_issues: Array<{
    id: string;
    reason: string;
    invoice_id?: string;
    item_id?: string;
  }>;
  warn: string[];
}

/**
 * BMF USt 1 A 2026, 29.12.2025: Kz 89/93/90/95 are acquisition bases,
 * Kz 98 is tax at other rates. Input-tax entitlement is a separate posting.
 * Generic reverse-charge does not determine supplier/recipient, §13b(1)/(2),
 * or entitlement, so it is never mapped by guesswork.
 * https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/2025-12-29-vordruckmuster-USt-voranmeldung-2026.pdf
 */
export function aggregateUstva(
  rows: UstvaInput[],
  period: string,
  method: 'soll' | 'ist',
  tenant = '',
): UstvaSums {
  const s: UstvaSums = {
    schema: '2026',
    mapping_version: USTVA_MAPPING_VERSION,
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
    kz66_input_tax: 0,
    kz61_input_eu_acquisition: 0,
    kz62_input_eu_import: 0,
    kz67_input_rc: 0,
    exempt_review_sum: 0,
    kz83_balance: 0,
    booking_count: 0,
    skipped_foreign: 0,
    snapshot_hash: '',
    source_rows: [],
    blocking_issues: [],
    warn: [
      'Nur Rechenvorschau. Keine archivierte Abgabe, kein Annahmeprotokoll. Besteuerungsart, Vorsteuerberechtigung und Abgabefrequenz sind nicht verifiziert.',
    ],
  };
  const block = (r: UstvaInput, reason: string) =>
    s.blocking_issues.push({ id: r.id, reason });
  for (const r of rows) {
    if (
      !Number.isSafeInteger(r.amount) ||
      !Number.isSafeInteger(r.tax_amount)
    ) {
      throw new RangeError('unsafe_money_amount');
    }
    if (r.capital_classification) {
      if (
        !r.capital_classification.valid ||
        r.tax_category !== 'exempt-review' ||
        !isValidNonTaxableCapital(r)
      )
        block(r, 'invalid_capital_classification');
      continue;
    }
    const kind = r.posting_kind;
    // Validate before role exclusions: malformed explicit capital must never
    // disappear by using a payment, invoice-VAT or other excluded role.
    if (r.tax_category === 'non-taxable-capital') {
      if (!isValidNonTaxableCapital(r)) block(r, 'invalid_non_taxable_capital');
      continue;
    }
    if (
      r.tax_category === 'payment' &&
      ['manual', 'import', 'payment'].includes(kind) &&
      (r.tax_rate_pct !== 0 || r.tax_amount !== 0)
    ) {
      block(r, 'unexpected_tax_on_payment');
      continue;
    }
    // UStAE 17.1(2): reclassifying paid consideration to a refund liability
    // is not an actual return of consideration. Neither method may treat
    // this as a tax correction without a dated refund/correction record.
    if (kind === 'invoice-cancellation') {
      block(r, 'paid_cancellation_requires_refund_evidence');
      continue;
    }
    if (
      kind === 'asset-disposal-depreciation' ||
      kind === 'asset-disposal-residual'
    )
      continue;
    const adjustment =
      kind === 'invoice-refund' || kind === 'invoice-credit-unpaid';
    if (adjustment && !r.invoice_adjustment_evidence?.valid) {
      block(r, 'invoice_correction_refund_evidence_invalid');
      continue;
    }
    if (
      [
        'invoice-vat',
        'invoice-vat-transfer',
        'invoice-overpayment',
        'invoice-credit-paid',
        'invoice-credit-vat',
        'invoice-credit-vat-pending',
        'invoice-credit-liability',
        'invoice-refund-vat',
        'invoice-overpayment-refund',
      ].includes(kind)
    )
      continue;
    if (kind === 'payment' || r.tax_category === 'payment') continue;
    const input = r.tax_category.startsWith('input-');
    const inScope =
      kind === 'manual' ||
      kind === 'import' ||
      kind === 'invoice-refund' ||
      input ||
      (method === 'soll' &&
        (kind === 'receivable' ||
          kind === 'invoice-revenue' ||
          kind === 'invoice-credit-unpaid')) ||
      (method === 'ist' &&
        (kind === 'settlement' || kind === 'invoice-payment'));
    if (!inScope) continue;
    s.booking_count += 1;
    if (
      kind !== 'invoice-refund' &&
      r.invoice_tax_method &&
      r.invoice_tax_method !== method
    ) {
      block(r, 'invoice_tax_method_mismatch');
      continue;
    }
    if ((r.currency ?? 'EUR') !== 'EUR') {
      s.skipped_foreign += 1;
      block(r, 'foreign_currency_without_eur_basis');
      continue;
    }
    const explicitService = isIncomingServiceCase(r.tax_category);
    if (explicitService && (!r.tax_date || !r.tax_case_evidence?.valid)) {
      block(r, 'reverse_charge_case_evidence_required');
      continue;
    }
    if (explicitService && r.tax_rate_pct !== 19) {
      block(r, 'reverse_charge_service_rate_unsupported');
      continue;
    }
    const dir =
      kind === 'import' ? (r.import_direction ?? (input ? -1 : 1)) : 1;
    const amount = r.amount * dir;
    const steuer = r.tax_amount * dir;
    // Invoice revenue is net. Allocated payments are gross.
    const basis =
      !explicitService &&
      (kind === 'import' ||
        kind === 'receivable' ||
        kind === 'invoice-payment' ||
        kind === 'invoice-refund')
        ? amount - steuer
        : amount;
    const c = r.tax_category;
    const expectedRate =
      c === 'domestic-standard' || c === 'input-standard'
        ? 19
        : c === 'domestic-reduced' || c === 'input-reduced'
          ? 7
          : c === 'domestic-zero'
            ? 0
            : null;
    if (
      !Number.isFinite(r.tax_rate_pct) ||
      r.tax_rate_pct < 0 ||
      (expectedRate !== null && r.tax_rate_pct !== expectedRate)
    ) {
      block(r, 'tax_category_rate_mismatch');
      continue;
    }
    switch (c) {
      case 'domestic-standard':
        s.kz81_basis_19 += basis;
        s.kz81_tax_19 += steuer;
        break;
      case 'domestic-reduced':
        s.kz86_basis_7 += basis;
        s.kz86_tax_7 += steuer;
        break;
      case 'domestic-other':
        s.kz35_basis_other += basis;
        s.kz36_tax_other += steuer;
        break;
      case 'domestic-zero':
        if (steuer !== 0) {
          block(r, 'unexpected_tax_on_zero_rated_supply');
          break;
        }
        s.kz87_basis_zero += basis;
        break;
      case 'eu-supply':
      case 'export':
        if (steuer !== 0) {
          block(r, 'unexpected_tax_on_exempt_supply');
          break;
        }
        if (c === 'eu-supply') s.kz41_eu_supply += basis;
        else s.kz43_export += basis;
        break;
      case 'eu-acquisition':
        if (r.tax_rate_pct === 19) {
          s.kz89_acquisition_basis += basis;
          s.acquisition_tax_19 += steuer;
        } else if (r.tax_rate_pct === 7) {
          s.kz93_acquisition_basis_7 += basis;
          s.acquisition_tax_7 += steuer;
        } else if (r.tax_rate_pct === 0) s.kz90_acquisition_basis_zero += basis;
        else {
          s.kz95_acquisition_basis_other += basis;
          s.kz98_acquisition_tax_other += steuer;
        }
        break;
      case 'rc-incoming-eu-service':
        s.kz46_eu_service_basis += basis;
        s.kz47_eu_service_tax += steuer;
        break;
      case 'rc-incoming-third-country-service':
        s.kz84_rc_basis += basis;
        s.kz85_rc_tax += steuer;
        break;
      case 'input-rc-eu-service':
      case 'input-rc-third-country-service':
        s.kz67_input_rc += steuer;
        break;
      case 'reverse-charge':
        block(r, 'reverse_charge_direction_required');
        break;
      case 'input-standard':
      case 'input-reduced':
      case 'input-other':
        s.kz66_input_tax += steuer;
        break;
      case 'input-eu-acquisition':
        s.kz61_input_eu_acquisition += steuer;
        break;
      case 'input-eu-import':
        s.kz62_input_eu_import += steuer;
        break;
      case 'input-reverse-charge':
        block(r, 'reverse_charge_entitlement_and_case_required');
        break;
      default:
        s.exempt_review_sum += basis;
        block(r, 'exempt-review');
    }
    for (const value of Object.values(s)) {
      if (typeof value === 'number' && !Number.isSafeInteger(value))
        throw new RangeError('unsafe_money_total');
    }
  }
  s.kz83_balance = Number(
    [
      s.kz81_tax_19,
      s.kz86_tax_7,
      s.kz36_tax_other,
      s.acquisition_tax_19,
      s.acquisition_tax_7,
      s.kz98_acquisition_tax_other,
      s.kz47_eu_service_tax,
      s.kz85_rc_tax,
      -s.kz66_input_tax,
      -s.kz61_input_eu_acquisition,
      -s.kz62_input_eu_import,
      -s.kz67_input_rc,
    ].reduce((total, value) => total + BigInt(value), 0n),
  );
  for (const value of Object.values(s)) {
    if (typeof value === 'number' && !Number.isSafeInteger(value))
      throw new RangeError('unsafe_money_total');
  }
  if (s.kz41_eu_supply !== 0)
    s.warn.push('eu-supply: Zusammenfassende Meldung gesondert prüfen');
  if (s.blocking_issues.length)
    s.warn.push(...new Set(s.blocking_issues.map((i) => i.reason)));
  // Include all source rows, including excluded/blocked rows; later classification
  // or metadata changes must change the fingerprint as well.
  s.source_rows = rows
    .map((r) => ({ ...r }))
    .sort((a, b) => a.id.localeCompare(b.id));
  s.snapshot_hash = createHash('sha256')
    .update(
      JSON.stringify({
        tenant,
        period,
        method,
        mapping_version: USTVA_MAPPING_VERSION,
        rows: s.source_rows,
      }),
    )
    .digest('hex');
  return s;
}
