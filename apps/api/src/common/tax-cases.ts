import { BadRequestException } from '@nestjs/common';
import {
  multiply,
  roundMinor,
  taxCentsFromGross,
  taxFromGross,
  taxFromNet,
} from '../money';
import {
  CAPITAL_CASES,
  capitalCase,
  isOwnerSettlementAccount,
  PARTNER_REMUNERATION,
} from './capital-cases';

export const TAX_MODEL_VERSION = 'datev-v1';
export const TAX_RULE_VERSION = 'datev-v1-2026.1';
// Existing writers and historical snapshots retain .1 unchanged.
export const NO_VAT_PURCHASE_RULE_VERSION = 'datev-v1-2026.2';
/** Tax dates in 2027. Same rules as 2026.1 plus 2026.2 for every supported
 * case: § 12 and § 13b UStG are unchanged at 1.1.2027 and the DATEV
 * Steuerschlüssel-Tabelle 2027 (16.10.2026) lists no change. Recheck before
 * 31.12.2026 (JStG 2026, DATEV 15.2, SKR04 2026/2027), see docs/CONTRACT.md.
 */
export const TAX_RULE_VERSION_2027 = 'datev-v1-2027.1';
/** Tax years with a released rule version. Other years stay blocked with
 * tax_rule_period_unsupported and keep the 2026 stamp as before. */
export const TAX_RULE_YEARS: readonly string[] = ['2026', '2027'];
/** Every version the server stamps. The database only checks the form
 * (bookings_tax_version_check, migrations 0068/0069). */
export const TAX_RULE_VERSIONS: readonly string[] = [
  TAX_RULE_VERSION,
  NO_VAT_PURCHASE_RULE_VERSION,
  TAX_RULE_VERSION_2027,
];
export const DATEV_ADAPTER_VERSION = 'datev-bu-2026.1';
export const DATEV_ADAPTER_VERSION_2027 = 'datev-bu-2027.1';

const ruleYear = (date: unknown): string | null =>
  typeof date === 'string' && /^\d{4}-/.test(date) ? date.slice(0, 4) : null;

/** Server stamp. The rule version follows the tax date (tax_date, else
 * booking_date). 2026 and every unreleased year keep the 2026 stamps. */
export function taxRuleVersionFor(
  fields: Partial<TaxFields>,
  taxDate: string | null | undefined,
): string {
  if (ruleYear(taxDate) === '2027') return TAX_RULE_VERSION_2027;
  return isNoVatPurchaseFields(fields)
    ? NO_VAT_PURCHASE_RULE_VERSION
    : TAX_RULE_VERSION;
}

/** No-VAT purchase rows of any released year (no SQL calculator exists). */
export function isNoVatPurchaseRuleRow(
  version: unknown,
  fields: Partial<TaxFields>,
): boolean {
  return (
    version === NO_VAT_PURCHASE_RULE_VERSION ||
    (version === TAX_RULE_VERSION_2027 && isNoVatPurchaseFields(fields))
  );
}

/** Keep historical report/export versions exact when no new-rule source occurs.
 * 2027 sources append their own version; pure 2026 sets are unchanged. */
export function taxRuleVersionForRows(
  rows: readonly { [key: string]: unknown; tax_rule_version?: unknown }[],
): string {
  const legacy = rows.some(
    (row) => row.tax_rule_version === NO_VAT_PURCHASE_RULE_VERSION,
  )
    ? NO_VAT_PURCHASE_RULE_VERSION
    : TAX_RULE_VERSION;
  if (!rows.some((row) => row.tax_rule_version === TAX_RULE_VERSION_2027))
    return legacy;
  return rows.some((row) => row.tax_rule_version !== TAX_RULE_VERSION_2027)
    ? `${legacy}+${TAX_RULE_VERSION_2027}`
    : TAX_RULE_VERSION_2027;
}

/** Accepts what taxRuleVersionForRows can produce, nothing else. */
export function taxRuleVersionSetSupported(value: unknown): boolean {
  if (typeof value !== 'string' || value === '') return false;
  const parts = value.split('+');
  return (
    parts.length <= 2 &&
    parts.every((part) => TAX_RULE_VERSIONS.includes(part)) &&
    (parts.length === 1 ||
      (parts[0] !== TAX_RULE_VERSION_2027 &&
        parts[1] === TAX_RULE_VERSION_2027))
  );
}

export interface TaxFields {
  tax_category: string | null;
  tax_subcase: string | null;
  tax_rate_status: 'known' | 'not-applicable' | 'unknown';
  tax_rate: number | null;
  input_tax_deduction:
    | 'deductible'
    | 'not-deductible'
    | 'to-apportion'
    | 'not-applicable'
    | 'unknown';
  input_tax_deduction_percent: number | null;
  input_tax_deduction_basis: string | null;
  input_tax_deduction_reason: string | null;
  tax_context: Record<string, unknown>;
  tax_model_version: string;
  tax_rule_version: string;
}

type Deduction = TaxFields['input_tax_deduction'];
export interface TaxSubcase {
  id: string;
  label: string;
  required_fields?: string[];
  /** Only where it differs from the case. */
  support?: TaxCase['support'];
  /** As on the case, where the value depends on the subcase. */
  context_defaults?: Record<string, string>;
}
export interface TaxCase {
  id: string;
  label: string;
  kind: 'transaction' | 'correction';
  subcases: TaxSubcase[];
  allowed_rates: number[];
  /** Selectable rates are capture parameters, not released calculations. */
  selectable_rate: boolean;
  rate_statuses: TaxFields['tax_rate_status'][];
  input_tax_deductions: Deduction[];
  required_fields: string[];
  support: {
    capture: boolean;
    posting: boolean;
    correction: boolean;
    ustva: boolean;
    datev: boolean;
  };
  blocking_reason: string | null;
  /** Suggested values for required context fields. The client sends them;
   * the server never fills a missing fact on its own. */
  context_defaults?: Record<string, string>;
  sources: string[];
  datev: { path: 'key' | 'account'; reference_keys: string[] };
  /** Meaning of a required field where its name alone is ambiguous. */
  field_hints?: Record<string, string>;
  /** Report adapters fed by this case: UStVA Kennzahlen, ZM Art der Leistung. */
  reporting?: { ustva?: string[]; zm?: 'L' | 'D' | 'S' };
}
export const EU_PURCHASE_MARGIN_LEGAL_BASIS = '§ 25a Abs. 7 Nr. 2 UStG';
/** The pair 6300/4830 takes what rounding leaves on another account. */
export const ROUNDING_DIFFERENCE_SUBCASE = 'rounding-difference';
/** 5 EUR. More than that is no rounding and needs its own case. */
export const ROUNDING_DIFFERENCE_LIMIT = 50000;
/** Minimum length of the stated reason for other-non-exchange. */
export const OTHER_NON_EXCHANGE_REASON_MIN = 10;

const INPUT: Deduction[] = ['deductible', 'not-deductible', 'to-apportion'];
const OUTPUT: Deduction[] = ['not-applicable'];
const SOURCE =
  'st63880282379_de.xlsx / Tabelle1; Modellauftrag 3db8f86d-c2d3-818a-9cd2-e6d040b27167';
const sub = (
  id: string,
  label: string,
  required_fields?: string[],
): TaxSubcase => ({
  id,
  label,
  ...(required_fields ? { required_fields } : {}),
});
const context = (...fields: string[]) => fields.map((f) => `tax_context.${f}`);
function entry(
  id: string,
  label: string,
  options: Partial<Omit<TaxCase, 'id' | 'label'>> = {},
): TaxCase {
  const result: TaxCase = {
    id,
    label,
    kind: 'transaction',
    subcases: [],
    allowed_rates: [],
    selectable_rate: false,
    rate_statuses: ['not-applicable'],
    input_tax_deductions: OUTPUT,
    required_fields: context('legal_basis'),
    support: {
      capture: true,
      posting: false,
      correction: false,
      ustva: false,
      datev: false,
    },
    blocking_reason: 'tax_case_capture_only',
    sources: [SOURCE],
    datev: { path: 'key', reference_keys: [] },
    ...options,
  };
  if (
    result.subcases.length > 1 &&
    !['domestic-sale', 'rc-incoming-foreign-service'].includes(id)
  ) {
    result.required_fields = [
      ...new Set(['tax_subcase', ...result.required_fields]),
    ];
  }
  return result;
}
const CAPTURE_ONLY: TaxCase['support'] = {
  capture: true,
  posting: false,
  correction: false,
  ustva: false,
  datev: false,
};
const CORE_SUPPORT: TaxCase['support'] = {
  capture: true,
  posting: true,
  correction: true,
  ustva: true,
  // A keyed mapping is not a validated production DATEV export release.
  datev: false,
};
/** Outgoing B2B service to a VAT-identified business in another EU state,
 * place of supply there (§ 3a Abs. 2 UStG), the recipient owes the tax. No
 * German VAT and no tax components: net revenue SKR04 4336 (SKR03 8336) only.
 * UStVA Kz 21 (§ 18b Satz 1 Nr. 2), ZM as sonstige Leistung (§ 18a UStG).
 */
export const EU_B2B_SERVICE_LEGAL_BASIS = '§ 3a Abs. 2 UStG';
const EU_B2B_SERVICE_RELEASE: Partial<TaxCase> = {
  support: { ...CORE_SUPPORT },
  blocking_reason: null,
  context_defaults: {
    legal_basis: EU_B2B_SERVICE_LEGAL_BASIS,
    reporting_scheme: 'ustva-zm',
  },
  field_hints: {
    'tax_context.vat_id':
      'USt-IdNr. des Leistungsempfängers mit Länderkennzeichen (Griechenland EL), z. B. IE6388047V. Erscheint so in der Zusammenfassenden Meldung.',
    'tax_context.customer_country':
      'Sitzstaat des Leistungsempfängers, EU-Mitgliedstaat außer DE.',
    'tax_context.tax_country':
      'Leistungsort nach § 3a Abs. 2 UStG, gleich customer_country.',
    'tax_context.reporting_scheme': 'ustva-zm (ustva wird gleich behandelt).',
    'tax_context.legal_basis': 'Muss § 3a Abs. 2 UStG nennen.',
  },
  reporting: { ustva: ['21'], zm: 'S' },
  sources: [
    SOURCE,
    'UStG § 3a Abs. 2, § 13b Abs. 1 und 5, § 18a, § 18b Satz 1 Nr. 2',
    'DATEV-Kontenrahmen SKR 04: 4336 Erlöse aus im anderen EU-Land steuerpflichtigen sonstigen Leistungen, für die der Leistungsempfänger die Umsatzsteuer schuldet',
  ],
};
/** Domestic supply of a small business. Tax-free, no input tax deduction and
 * not part of the advance return; revenue SKR04 4185 only. */
export const SMALL_BUSINESS_LEGAL_BASIS = '§ 19 Abs. 1 UStG';
const incoming = (legalBasis: string): Partial<TaxCase> => ({
  allowed_rates: [7, 19],
  rate_statuses: ['known'],
  input_tax_deductions: INPUT,
  required_fields: [
    'tax_date',
    ...context(
      'legal_basis',
      'supplier_country',
      'tax_country',
      'reporting_scheme',
    ),
  ],
  sources: [SOURCE, legalBasis],
});

/** The 52 ticket labels are preserved verbatim; later cases are appended at the
 * end. Support is combination-specific; a reference key never grants permission
 * to post, report or export a special case.
 */
export const TAX_CASES: TaxCase[] = [
  entry('domestic-sale', 'Steuerpflichtiger Inlandsumsatz', {
    subcases: [
      sub('ordinary', 'Gewöhnlicher Inlandsumsatz'),
      sub(
        'zero-rated-pv',
        'Nullsteuersatz für Photovoltaik nach § 12 Abs. 3',
        context('legal_basis'),
      ),
    ],
    allowed_rates: [0, 7, 19],
    selectable_rate: true,
    rate_statuses: ['known'],
    required_fields: [],
    support: { ...CORE_SUPPORT },
    blocking_reason: null,
    datev: { path: 'key', reference_keys: ['101', '102', '100'] },
  }),
  entry('domestic-purchase', 'Eingangsrechnung Inland', {
    subcases: [sub('ordinary', 'Gewöhnliche Eingangsrechnung Inland')],
    allowed_rates: [0, 7, 19],
    selectable_rate: true,
    rate_statuses: ['known', 'not-applicable'],
    input_tax_deductions: INPUT,
    required_fields: [],
    support: { ...CORE_SUPPORT },
    blocking_reason: null,
    datev: {
      path: 'key',
      reference_keys: ['400', '401', '402', '490', '9401', '9402'],
    },
    sources: [SOURCE, 'src/seed/tax_keys.json'],
  }),
  entry(
    'exempt-sale-with-deduction',
    'Steuerfreier Umsatz mit Vorsteuerabzugsrecht',
    {
      subcases: [
        sub(
          'export',
          'Ausfuhrlieferung',
          context('origin_country', 'destination_country'),
        ),
        sub('section-4-nos-2-7', 'Steuerbefreiung nach § 4 Nr. 2–7'),
        sub('offshore-agreement', 'Offshore-Abkommen'),
        sub('third-country-travel', 'Steuerfreie Drittlands-Reiseleistung'),
      ],
      required_fields: ['tax_subcase', ...context('legal_basis')],
    },
  ),
  entry(
    'exempt-sale-without-deduction',
    'Steuerfreier Umsatz ohne Vorsteuerabzugsrecht',
    {
      subcases: [
        {
          ...sub(
            'section-4-nos-8-following',
            'Zinsen, Steuerbefreiung nach § 4 Nr. 8',
          ),
          context_defaults: { legal_basis: '§ 4 Nr. 8 UStG' },
        },
        {
          ...sub('section-4-no-12', 'Grundstücksvermietung nach § 4 Nr. 12'),
          context_defaults: { legal_basis: '§ 4 Nr. 12 UStG' },
        },
        {
          ...sub(
            'included-in-total-turnover',
            'In den Gesamtumsatz einzubeziehender steuerfreier Umsatz',
            context('total_turnover_treatment'),
          ),
          support: CAPTURE_ONLY,
        },
        {
          ...sub(
            'excluded-from-total-turnover',
            'Nicht in den Gesamtumsatz einzubeziehender steuerfreier Umsatz',
            context('total_turnover_treatment'),
          ),
          support: CAPTURE_ONLY,
        },
      ],
      required_fields: ['tax_subcase', ...context('legal_basis')],
      // Advance return Kz 48.
      support: CORE_SUPPORT,
      blocking_reason: null,
      sources: [
        SOURCE,
        'UStG § 4 Nr. 8, Nr. 12',
        'DATEV-Kontenrahmen SKR 04: 7100 Sonstige Zinsen und ähnliche Erträge, 4860 Grundstückserträge, 7630 Kapitalertragsteuer, 7633 Solidaritätszuschlag darauf',
      ],
    },
  ),
  entry('small-business-sale', 'Kleinunternehmerumsatz', {
    subcases: [
      sub('domestic', 'Kleinunternehmerumsatz im Inland'),
      sub(
        'eu-abroad',
        'Kleinunternehmerumsatz im EU-Ausland',
        context('tax_country', 'reporting_scheme'),
      ),
    ],
    required_fields: [
      'tax_subcase',
      ...context('legal_basis', 'tax_profile_id', 'tax_profile_valid_from'),
    ],
    support: { ...CORE_SUPPORT },
    blocking_reason: null,
    context_defaults: { legal_basis: SMALL_BUSINESS_LEGAL_BASIS },
    field_hints: {
      'tax_context.tax_profile_id':
        'id des Unternehmensprofils mit vat_status small_business (GET /v1/company-tax/vat, defaults.sale).',
      'tax_context.tax_profile_valid_from': 'valid_from dieses Profils.',
      'tax_context.legal_basis': 'Muss § 19 UStG nennen.',
    },
    sources: [
      SOURCE,
      'UStG § 19 Abs. 1, UStDV § 34a',
      'DATEV-Kontenrahmen SKR 04: 4185 Erlöse als Kleinunternehmer nach § 19 Abs. 1 UStG',
    ],
  }),
  entry('eu-supply', 'Innergemeinschaftliche Lieferung', {
    subcases: [
      sub('ordinary', 'Gewöhnliche innergemeinschaftliche Lieferung'),
      sub(
        'new-vehicle',
        'Innergemeinschaftliche Lieferung eines neuen Fahrzeugs',
      ),
      sub(
        'foreign-origin',
        'Innergemeinschaftliche Lieferung mit ausländischem Ursprung',
      ),
    ],
    required_fields: [
      'tax_subcase',
      ...context(
        'legal_basis',
        'origin_country',
        'destination_country',
        'customer_country',
        'vat_id',
        'reporting_scheme',
      ),
    ],
  }),
  entry(
    'eu-own-goods-transfer',
    'Innergemeinschaftliche Verbringung eigener Waren',
    {
      subcases: [sub('outgoing', 'Ausgangsverbringung eigener Waren')],
      required_fields: [
        ...context(
          'legal_basis',
          'origin_country',
          'destination_country',
          'vat_id',
          'reporting_scheme',
        ),
      ],
    },
  ),
  entry('eu-distance-sale', 'EU-Fernverkauf von Waren', {
    subcases: [
      sub(
        'de-origin-foreign-destination',
        'Deutscher Ursprung, anderes EU-Bestimmungsland',
      ),
      sub(
        'foreign-origin-de-destination-oss',
        'Ausländischer Ursprung, Deutschland, nur OSS',
      ),
      sub(
        'foreign-origin-de-destination-ustva',
        'Ausländischer Ursprung, Deutschland, nur UStVA',
      ),
      sub(
        'foreign-origin-foreign-destination',
        'Ausländischer Ursprung und ausländisches Bestimmungsland',
      ),
    ],
    rate_statuses: ['known'],
    selectable_rate: true,
    required_fields: [
      'tax_subcase',
      ...context(
        'legal_basis',
        'origin_country',
        'destination_country',
        'tax_country',
        'customer_type',
        'reporting_scheme',
      ),
    ],
    datev: { path: 'key', reference_keys: ['285', '290'] },
  }),
  entry(
    'eu-foreign-taxable-goods-vat-id',
    'Im anderen EU-Land steuerpflichtige Warenlieferung an Abnehmer mit USt-IdNr.',
    {
      subcases: [
        sub(
          'vat-identified-customer',
          'Warenlieferung an Abnehmer mit USt-IdNr.',
        ),
      ],
      rate_statuses: ['known'],
      selectable_rate: true,
      required_fields: context(
        'legal_basis',
        'origin_country',
        'destination_country',
        'tax_country',
        'vat_id',
        'reporting_scheme',
      ),
    },
  ),
  entry(
    'eu-foreign-taxable-service',
    'Im anderen EU-Land steuerpflichtige Dienstleistung',
    {
      subcases: [
        sub(
          'electronic-b2c',
          'Elektronische Dienstleistung an Nichtunternehmer',
        ),
        sub('electronic-b2b', 'Elektronische Dienstleistung an Unternehmer'),
        sub('other-b2c', 'Sonstige Dienstleistung an Nichtunternehmer'),
        sub(
          'other-b2b-special-place',
          'Dienstleistung an Unternehmer mit besonderem Leistungsort',
        ),
      ],
      rate_statuses: ['known', 'not-applicable'],
      selectable_rate: true,
      required_fields: [
        'tax_subcase',
        ...context(
          'legal_basis',
          'customer_country',
          'customer_type',
          'service_type',
          'tax_country',
          'reporting_scheme',
        ),
      ],
    },
  ),
  entry('eu-b2b-service', 'EU-B2B-Dienstleistung nach § 18b Satz 1 Nr. 2', {
    subcases: [
      sub('section-18b-no-2', 'Sonstige B2B-Leistung nach § 18b Satz 1 Nr. 2'),
    ],
    required_fields: context(
      'legal_basis',
      'customer_country',
      'tax_country',
      'vat_id',
      'reporting_scheme',
    ),
    ...EU_B2B_SERVICE_RELEASE,
  }),
  entry(
    'foreign-sale-net',
    'Im Inland nicht steuerbarer Auslandsumsatz mit Nettoerfassung',
    {
      subcases: [
        sub('goods', 'Auslandswarenlieferung mit Nettoerfassung'),
        sub('service', 'Auslandsdienstleistung mit Nettoerfassung'),
      ],
      required_fields: [
        'tax_subcase',
        ...context(
          'legal_basis',
          'tax_country',
          'customer_country',
          'reporting_scheme',
        ),
      ],
    },
  ),
  entry(
    'eu-triangular-transaction',
    'Innergemeinschaftliches Dreiecksgeschäft',
    {
      subcases: [
        sub('first-customer-acquisition', 'Erwerb des ersten Abnehmers'),
        sub(
          'first-customer-onward-supply',
          'Weiterlieferung des ersten Abnehmers',
        ),
        sub('last-customer-acquisition', 'Erwerb des letzten Abnehmers'),
      ],
      rate_statuses: ['known', 'not-applicable'],
      allowed_rates: [7, 19],
      input_tax_deductions: [...INPUT, ...OUTPUT],
      required_fields: [
        'tax_subcase',
        ...context(
          'legal_basis',
          'supplier_country',
          'customer_country',
          'origin_country',
          'destination_country',
          'tax_country',
          'vat_id',
          'reporting_scheme',
        ),
      ],
    },
  ),
  entry('eu-acquisition', 'Steuerpflichtiger innergemeinschaftlicher Erwerb', {
    subcases: [sub('ordinary', 'Steuerpflichtiger Erwerb von Waren')],
    allowed_rates: [0, 7, 19],
    rate_statuses: ['known'],
    input_tax_deductions: INPUT,
    required_fields: [
      'tax_date',
      ...context(
        'legal_basis',
        'supplier_country',
        'origin_country',
        'destination_country',
        'vat_id',
        'reporting_scheme',
      ),
    ],
  }),
  entry(
    'eu-new-vehicle-acquisition',
    'Innergemeinschaftlicher Erwerb neuer Fahrzeuge',
    {
      subcases: [
        sub(
          'vat-identified-supplier',
          'Neues Fahrzeug von Lieferer mit USt-IdNr.',
        ),
        sub('other-supplier', 'Neues Fahrzeug von anderem Lieferer'),
      ],
      allowed_rates: [19],
      rate_statuses: ['known'],
      input_tax_deductions: INPUT,
      required_fields: [
        'tax_subcase',
        'tax_date',
        ...context(
          'legal_basis',
          'supplier_country',
          'origin_country',
          'destination_country',
          'vehicle_id',
          'reporting_scheme',
        ),
      ],
    },
  ),
  entry(
    'eu-exempt-acquisition',
    'Steuerfreier innergemeinschaftlicher Erwerb',
    {
      subcases: [sub('section-4b', 'Steuerbefreiung des Erwerbs nach § 4b')],
      input_tax_deductions: ['not-applicable'],
      required_fields: context(
        'legal_basis',
        'origin_country',
        'destination_country',
        'reporting_scheme',
      ),
    },
  ),
  entry(
    'eu-own-goods-acquisition',
    'Innergemeinschaftlicher Verbringungserwerb eigener Waren',
    {
      subcases: [sub('incoming', 'Erwerb durch Verbringung eigener Waren')],
      allowed_rates: [0, 7, 19],
      rate_statuses: ['known'],
      input_tax_deductions: INPUT,
      required_fields: [
        'tax_date',
        ...context(
          'legal_basis',
          'origin_country',
          'destination_country',
          'vat_id',
          'reporting_scheme',
        ),
      ],
    },
  ),
  entry('foreign-eu-input-tax', 'Vorsteuer eines anderen EU-Landes', {
    subcases: [
      sub('foreign-return', 'Vorsteuer in ausländischer Steuererklärung'),
      sub('refund-procedure', 'Ausländisches Vorsteuervergütungsverfahren'),
    ],
    selectable_rate: true,
    rate_statuses: ['known'],
    input_tax_deductions: INPUT,
    required_fields: [
      'tax_subcase',
      ...context('legal_basis', 'tax_country', 'reporting_scheme'),
    ],
  }),
  entry('import-vat', 'Einfuhrumsatzsteuer', {
    subcases: [sub('customs-assessment', 'Einfuhrumsatzsteuer laut Zollbeleg')],
    allowed_rates: [0, 7, 19],
    rate_statuses: ['known'],
    input_tax_deductions: INPUT,
    required_fields: [
      'tax_date',
      ...context(
        'legal_basis',
        'origin_country',
        'destination_country',
        'customs_document_id',
      ),
    ],
    datev: { path: 'account', reference_keys: [] },
  }),
  entry('rc-outgoing', 'Reverse Charge Ausgangsleistung nach § 13b', {
    subcases: [
      sub(
        'foreign-recipient',
        'Leistung mit Steuerschuld des ausländischen Leistungsempfängers',
      ),
      sub(
        'domestic-recipient',
        'Leistung mit Steuerschuld des inländischen Leistungsempfängers',
      ),
    ],
    required_fields: [
      'tax_subcase',
      ...context(
        'legal_basis',
        'customer_country',
        'tax_country',
        'service_type',
        'reporting_scheme',
      ),
    ],
  }),
  entry(
    'rc-incoming-eu-service',
    'Reverse Charge Eingangsleistung: EU-Dienstleistung nach § 13b Abs. 1',
    {
      ...incoming('UStG § 3a Abs. 2, § 13b Abs. 1, § 15 Abs. 1 Nr. 4'),
      subcases: [
        sub('b2b-service', 'Sonstige EU-B2B-Leistung nach § 13b Abs. 1'),
      ],
      allowed_rates: [19],
      support: { ...CORE_SUPPORT },
      blocking_reason: null,
      datev: { path: 'key', reference_keys: ['506', '6506', '9506'] },
    },
  ),
  entry(
    'rc-incoming-foreign-service',
    'Reverse Charge Eingangsleistung: Leistung ausländischer Unternehmer nach § 13b Abs. 2 Nr. 1',
    {
      ...incoming('UStG § 13b Abs. 2 Nr. 1, § 15 Abs. 1 Nr. 4'),
      subcases: [
        sub(
          'other-service',
          'Sonstige Leistung eines ausländischen Unternehmers',
        ),
        sub('work-supply', 'Werklieferung eines ausländischen Unternehmers'),
      ],
      allowed_rates: [19],
      support: { ...CORE_SUPPORT, datev: false },
      blocking_reason: null,
      datev: { path: 'key', reference_keys: ['510', '511'] },
    },
  ),
  entry(
    'rc-incoming-security-transfer',
    'Reverse Charge Eingangsleistung: Sicherungsübereignete Gegenstände',
    {
      ...incoming('UStG § 13b Abs. 2 Nr. 2'),
      subcases: [
        sub(
          'security-realisation',
          'Lieferung sicherungsübereigneter Gegenstände',
        ),
      ],
    },
  ),
  entry(
    'rc-incoming-real-estate',
    'Reverse Charge Eingangsleistung: Grundstücksumsätze',
    {
      ...incoming('UStG § 13b Abs. 2 Nr. 3'),
      subcases: [
        sub('taxable-real-estate', 'Steuerpflichtiger Grundstücksumsatz'),
      ],
    },
  ),
  entry(
    'rc-incoming-construction',
    'Reverse Charge Eingangsleistung: Bauleistungen',
    {
      ...incoming('UStG § 13b Abs. 2 Nr. 4'),
      subcases: [
        sub(
          'construction-service',
          'Bauleistung mit Steuerschuld des Leistungsempfängers',
        ),
      ],
    },
  ),
  entry(
    'rc-incoming-energy-foreign',
    'Reverse Charge Eingangsleistung: Gas/Elektrizität ausländischer Unternehmer',
    {
      ...incoming('UStG § 13b Abs. 2 Nr. 5'),
      subcases: [
        sub('gas', 'Gaslieferung ausländischer Unternehmer'),
        sub('electricity', 'Elektrizitätslieferung ausländischer Unternehmer'),
      ],
    },
  ),
  entry(
    'rc-incoming-energy-domestic',
    'Reverse Charge Eingangsleistung: Gas/Elektrizität inländischer Unternehmer',
    {
      ...incoming('UStG § 13b Abs. 2 Nr. 5'),
      subcases: [
        sub('gas-reseller', 'Inländische Gaslieferung an Wiederverkäufer'),
        sub(
          'electricity-reseller',
          'Inländische Elektrizitätslieferung an Wiederverkäufer',
        ),
      ],
    },
  ),
  entry(
    'rc-incoming-emissions',
    'Reverse Charge Eingangsleistung: Emissionszertifikate',
    {
      ...incoming('UStG § 13b Abs. 2 Nr. 6'),
      subcases: [
        sub('emission-certificates', 'Übertragung von Emissionsberechtigungen'),
      ],
    },
  ),
  entry(
    'rc-incoming-scrap',
    'Reverse Charge Eingangsleistung: Altstoffe nach Anlage 3',
    {
      ...incoming('UStG § 13b Abs. 2 Nr. 7'),
      subcases: [sub('annex-3-goods', 'Altstoffe nach Anlage 3')],
    },
  ),
  entry(
    'rc-incoming-cleaning',
    'Reverse Charge Eingangsleistung: Gebäudereinigung',
    {
      ...incoming('UStG § 13b Abs. 2 Nr. 8'),
      subcases: [sub('building-cleaning', 'Gebäudereinigungsleistung')],
    },
  ),
  entry('rc-incoming-gold', 'Reverse Charge Eingangsleistung: Gold', {
    ...incoming('UStG § 13b Abs. 2 Nr. 9'),
    subcases: [
      sub('qualifying-gold', 'Gold mit gesetzlich bestimmtem Feingehalt'),
    ],
  }),
  entry(
    'rc-incoming-electronics',
    'Reverse Charge Eingangsleistung: Mobilfunkgeräte, Tablets, Spielekonsolen und integrierte Schaltkreise',
    {
      ...incoming('UStG § 13b Abs. 2 Nr. 10'),
      subcases: [
        sub('mobile-devices', 'Mobilfunkgeräte'),
        sub('tablets', 'Tablet-Computer'),
        sub('game-consoles', 'Spielekonsolen'),
        sub('integrated-circuits', 'Integrierte Schaltkreise'),
      ],
    },
  ),
  entry(
    'rc-incoming-annex-4',
    'Reverse Charge Eingangsleistung: Gegenstände nach Anlage 4',
    {
      ...incoming('UStG § 13b Abs. 2 Nr. 11'),
      subcases: [sub('annex-4-goods', 'Gegenstände nach Anlage 4')],
    },
  ),
  entry(
    'rc-incoming-telecommunications',
    'Reverse Charge Eingangsleistung: Telekommunikationsleistungen',
    {
      ...incoming('UStG § 13b Abs. 2 Nr. 12'),
      subcases: [
        sub(
          'telecommunications-reseller',
          'Telekommunikationsleistung an Wiederverkäufer',
        ),
      ],
    },
  ),
  entry('deemed-goods-withdrawal', 'Unentgeltliche Entnahme von Gegenständen', {
    subcases: [
      sub('private-withdrawal', 'Entnahme für unternehmensfremde Zwecke'),
    ],
    allowed_rates: [7, 19],
    rate_statuses: ['known'],
    required_fields: context(
      'legal_basis',
      'valuation_basis',
      'reference_object_id',
    ),
  }),
  entry('deemed-goods-use', 'Unentgeltliche Verwendung von Gegenständen', {
    subcases: [
      sub('private-use', 'Unternehmensfremde Verwendung eines Gegenstands'),
    ],
    allowed_rates: [19],
    rate_statuses: ['known'],
    required_fields: context(
      'legal_basis',
      'valuation_basis',
      'reference_object_id',
    ),
  }),
  entry('deemed-other-service', 'Unentgeltliche sonstige Leistung', {
    subcases: [
      sub('private-service', 'Sonstige Leistung für unternehmensfremde Zwecke'),
    ],
    allowed_rates: [7, 19],
    rate_statuses: ['known'],
    required_fields: context('legal_basis', 'valuation_basis'),
  }),
  entry('deemed-gift', 'Unentgeltliche Zuwendung', {
    subcases: [
      sub('staff-gift', 'Zuwendung an Personal'),
      sub('business-gift', 'Sonstige unentgeltliche Zuwendung'),
    ],
    allowed_rates: [7, 19],
    rate_statuses: ['known'],
    required_fields: [
      'tax_subcase',
      ...context('legal_basis', 'valuation_basis', 'recipient_type'),
    ],
  }),
  entry(
    'agriculture-output-flat-rate',
    'Land-/Forstwirtschaft: Ausgangsumsätze bei Pauschalierung mit Regelbesteuerung',
    {
      subcases: [
        sub('agriculture', 'Landwirtschaftlicher Ausgangsumsatz'),
        sub('forestry', 'Forstwirtschaftlicher Ausgangsumsatz'),
        sub(
          'regular-tax-component',
          'Regelbesteuerter Ausgangsumsatz im Pauschalierungsbetrieb',
        ),
      ],
      selectable_rate: true,
      rate_statuses: ['known'],
      required_fields: [
        'tax_subcase',
        ...context(
          'legal_basis',
          'calculation_basis',
          'tax_components',
          'tax_profile_id',
        ),
      ],
      datev: { path: 'key', reference_keys: ['352'] },
    },
  ),
  entry(
    'agriculture-input-flat-rate',
    'Land-/Forstwirtschaft: Eingangsumsätze bei Pauschalierung mit Regelbesteuerung',
    {
      subcases: [
        sub('agriculture', 'Landwirtschaftlicher Eingangsumsatz'),
        sub('forestry', 'Forstwirtschaftlicher Eingangsumsatz'),
        sub(
          'regular-tax-component',
          'Regelbesteuerter Eingangsumsatz im Pauschalierungsbetrieb',
        ),
      ],
      selectable_rate: true,
      rate_statuses: ['known'],
      input_tax_deductions: INPUT,
      required_fields: [
        'tax_subcase',
        ...context(
          'legal_basis',
          'calculation_basis',
          'tax_components',
          'tax_profile_id',
        ),
      ],
    },
  ),
  entry(
    'agriculture-incorrect-vat',
    'Land-/Forstwirtschaft: Pauschalierung und unrichtig ausgewiesene Umsatzsteuer',
    {
      subcases: [
        sub('incorrect-vat', 'Unrichtiger Steuerausweis bei Pauschalierung'),
      ],
      selectable_rate: true,
      rate_statuses: ['known'],
      required_fields: context(
        'legal_basis',
        'calculation_basis',
        'tax_components',
        'tax_profile_id',
      ),
    },
  ),
  entry('travel-margin', 'Steuerpflichtige Reiseleistungen nach § 25', {
    subcases: [
      sub('individual-margin', 'Einzelmarge für Reiseleistungen'),
      sub(
        'eligible-global-margin',
        'Gesamtmarge für Reiseleistungen nach maßgeblicher Regel',
      ),
    ],
    allowed_rates: [19],
    rate_statuses: ['known'],
    required_fields: [
      'tax_subcase',
      ...context('legal_basis', 'calculation_basis', 'tax_components'),
    ],
    datev: { path: 'key', reference_keys: ['391'] },
  }),
  entry('differential-margin', 'Differenzbesteuerung nach § 25a', {
    subcases: [
      sub('individual-margin', 'Einzeldifferenz'),
      sub('global-margin', 'Gesamtdifferenz'),
    ],
    allowed_rates: [19],
    rate_statuses: ['known'],
    required_fields: [
      'tax_subcase',
      ...context('legal_basis', 'calculation_basis', 'tax_components'),
    ],
    datev: { path: 'key', reference_keys: ['396'] },
  }),
  entry('used-parts-output-tax', 'Altteilesteuer auf Ausgangsumsätze', {
    subcases: [sub('exchange-parts', 'Altteilesteuer beim Austauschverfahren')],
    allowed_rates: [19],
    rate_statuses: ['known'],
    required_fields: context(
      'legal_basis',
      'calculation_basis',
      'tax_components',
    ),
  }),
  entry('used-parts-input-tax', 'Vorsteuer auf Altteile', {
    subcases: [
      sub('exchange-parts', 'Vorsteuer auf Altteile beim Austauschverfahren'),
    ],
    allowed_rates: [19],
    rate_statuses: ['known'],
    input_tax_deductions: INPUT,
    required_fields: context(
      'legal_basis',
      'calculation_basis',
      'tax_components',
    ),
  }),
  entry(
    'vat-warehouse-release',
    'Steuerschuld bei Auslagerung nach § 13a Abs. 1 Nr. 6',
    {
      subcases: [
        sub('warehouse-release', 'Auslagerung aus einem Umsatzsteuerlager'),
      ],
      allowed_rates: [7, 19],
      rate_statuses: ['known'],
      input_tax_deductions: INPUT,
      required_fields: [
        'tax_date',
        ...context('legal_basis', 'reference_object_id', 'calculation_basis'),
      ],
    },
  ),
  entry(
    'general-average-input-tax',
    'Vorsteuer nach allgemeinen Durchschnittssätzen',
    {
      subcases: [
        sub(
          'general-average',
          'Vorsteuer nach maßgeblichem allgemeinen Durchschnittssatz',
        ),
      ],
      selectable_rate: true,
      rate_statuses: ['known'],
      input_tax_deductions: INPUT,
      required_fields: context('legal_basis', 'calculation_basis'),
      datev: { path: 'account', reference_keys: [] },
    },
  ),
  entry('input-tax-adjustment-15a', 'Vorsteuerberichtigung nach § 15a', {
    kind: 'correction',
    subcases: [
      sub('change-of-use', 'Änderung der Verhältnisse'),
      sub(
        'sale-or-withdrawal',
        'Veräußerung oder Entnahme im Berichtigungszeitraum',
      ),
    ],
    input_tax_deductions: INPUT,
    required_fields: [
      'tax_subcase',
      'tax_date',
      ...context(
        'legal_basis',
        'adjustment_reason',
        'asset_type',
        'reference_object_id',
        'correction_direction',
        'original_tax_period',
        'calculation_basis',
      ),
    ],
    datev: { path: 'account', reference_keys: [] },
  }),
  entry('oss-reporting-correction', 'OSS-Meldekorrektur', {
    kind: 'correction',
    subcases: [sub('prior-period', 'Berichtigung einer früheren OSS-Meldung')],
    selectable_rate: true,
    rate_statuses: ['known'],
    required_fields: [
      'tax_date',
      ...context(
        'legal_basis',
        'tax_country',
        'reporting_scheme',
        'original_tax_period',
        'reference_object_id',
        'correction_direction',
      ),
    ],
  }),
  entry('subsequent-tax', 'Nachsteuer', {
    kind: 'correction',
    subcases: [
      sub(
        'statutory-subsequent-tax',
        'Nachsteuer nach konkretem gesetzlichem Tatbestand',
      ),
    ],
    required_fields: [
      'tax_date',
      ...context(
        'legal_basis',
        'reference_object_id',
        'original_tax_period',
        'calculation_basis',
      ),
    ],
    datev: { path: 'account', reference_keys: [] },
  }),
  entry(
    'incorrect-or-unauthorised-vat',
    'Unrichtig oder unberechtigt ausgewiesene Umsatzsteuer',
    {
      kind: 'correction',
      subcases: [
        sub(
          'incorrect-section-14c-1',
          'Unrichtiger Steuerausweis nach § 14c Abs. 1',
        ),
        sub(
          'unauthorised-section-14c-2',
          'Unberechtigter Steuerausweis nach § 14c Abs. 2',
        ),
      ],
      required_fields: [
        'tax_subcase',
        'tax_date',
        ...context(
          'legal_basis',
          'reference_object_id',
          'correction_direction',
          'calculation_basis',
        ),
      ],
      datev: { path: 'account', reference_keys: [] },
    },
  ),
  entry(
    'non-taxable-outside-exchange',
    'Nicht umsatzsteuerbarer Vorgang außerhalb eines Leistungsaustauschs',
    {
      subcases: [
        sub('share-capital-contribution', 'Stammkapitaleinzahlung'),
        sub(
          'realized-exchange-difference',
          'Realisierte Kursdifferenz bei Ausgleich in Fremdwährung',
        ),
        sub(
          'shareholder-clearing',
          'Verrechnung mit dem Gesellschafter: Forderung, Verbindlichkeit, Darlehen oder von ihm bezahlte Rechnung',
        ),
        sub(
          'closing-entry',
          'Abschlussbuchung: Steuern, Rückstellung, Abgrenzung oder Rücklage',
        ),
        sub(ROUNDING_DIFFERENCE_SUBCASE, 'Rundungsdifferenz bis 5 Euro'),
        sub(
          'other-non-exchange',
          'Sonstiger nicht steuerbarer Vorgang ohne Leistungsaustausch',
          context('reason'),
        ),
        ...CAPITAL_CASES.map((c) => sub(c.id, c.label)),
        sub(
          'member-contribution',
          'Mitgliedsbeitrag, Spende, Zuschuss oder Hausgeld ohne Gegenleistung',
        ),
      ],
      required_fields: ['tax_subcase'],
      support: { ...CORE_SUPPORT },
      blocking_reason: null,
      field_hints: {
        'tax_context.reason': `Nur für other-non-exchange: warum keine Leistung gegen Entgelt vorliegt (mindestens ${OTHER_NON_EXCHANGE_REASON_MIN} Zeichen), z. B. Testüberweisung zur Kontoprüfung, echter Schadensersatz oder Erstattung ohne Leistungsbezug. Entgeltminderungen, Zinsen und Zuschüsse sind kein Fall hierfür.`,
      },
      datev: { path: 'account', reference_keys: [] },
    },
  ),
  // The employee's work is not a taxable supply (§ 1, § 2 UStG): salary is
  // personnel expense, never input VAT. Contribution liability and payroll
  // tax are not derived here; the payslip supplies every amount.
  entry(
    'non-taxable-payroll',
    'Nicht umsatzsteuerbarer Lohn- und Gehaltsaufwand',
    {
      subcases: [
        sub(
          'payroll-accrual',
          'Lohn- und Gehaltsabrechnung (Aufwand an Verbindlichkeit)',
        ),
        sub(PARTNER_REMUNERATION.id, PARTNER_REMUNERATION.label),
      ],
      required_fields: ['tax_subcase'],
      support: { ...CORE_SUPPORT },
      blocking_reason: null,
      sources: [
        SOURCE,
        'DATEV-Kontenrahmen SKR 04, Art.-Nr. 11175, gültig für 2025: 6020, 6024, 6027, 6110, 3720, 3730, 3740',
      ],
      datev: { path: 'account', reference_keys: [] },
    },
  ),
  // The EU supplier taxed the supply under its margin scheme, so the
  // acquisition is not taxable here (§ 25a Abs. 7 Nr. 2 UStG): no acquisition
  // tax, no input VAT, no UStVA or ZM figure. The full price is the expense.
  entry(
    'eu-purchase-margin-scheme',
    'Eingangsrechnung EU mit Differenzbesteuerung des Lieferers',
    {
      input_tax_deductions: ['not-deductible'],
      required_fields: context('legal_basis', 'supplier_country'),
      context_defaults: { legal_basis: EU_PURCHASE_MARGIN_LEGAL_BASIS },
      support: { ...CORE_SUPPORT },
      blocking_reason: null,
      sources: [SOURCE, '§ 25a Abs. 7 Nr. 2 UStG', 'Art. 314 MwStSystRL'],
      datev: { path: 'account', reference_keys: [] },
    },
  ),
];

const CASES = new Map(TAX_CASES.map((c) => [c.id, c]));
export const taxCaseById = (
  id: string | null | undefined,
): TaxCase | undefined => (id == null ? undefined : CASES.get(id));

/** Required facts of a case including those of the chosen subcase. */
export function requiredTaxFields(
  selected: TaxCase,
  subcase: string | null | undefined,
): string[] {
  return [
    ...selected.required_fields,
    ...(selected.subcases.find((s) => s.id === subcase)?.required_fields ?? []),
  ];
}

/**
 * Writers store the stated reason with the classification itself: a catch-all
 * without it would only move an unexplained receipt out of the UStVA. Returns
 * the 422 issue, or null.
 */
export function missingReasonIssue(
  fields: Pick<TaxFields, 'tax_category' | 'tax_subcase' | 'tax_context'>,
): TaxIssue | null {
  if (
    fields.tax_category !== 'non-taxable-outside-exchange' ||
    fields.tax_subcase !== 'other-non-exchange'
  )
    return null;
  const reason = fields.tax_context.reason;
  if (
    typeof reason === 'string' &&
    reason.trim().length >= OTHER_NON_EXCHANGE_REASON_MIN
  )
    return null;
  return {
    code: 'other_non_exchange_reason_required',
    message: `Ein sonstiger nicht steuerbarer Vorgang braucht tax_context.reason: mindestens ${OTHER_NON_EXCHANGE_REASON_MIN} Zeichen, warum kein Leistungsaustausch vorliegt (z. B. Testüberweisung zur Kontoprüfung).`,
  };
}

/**
 * Writers store an explicit tax date for every case whose catalog requires
 * one (§ 13b: the date follows the service, not the booking). Returns the
 * blocker the period preview would report later, or null.
 */
export function missingTaxDateIssue(
  fields: Pick<TaxFields, 'tax_category' | 'tax_subcase'>,
  storedTaxDate: string | null,
): TaxIssue | null {
  const selected = taxCaseById(fields.tax_category);
  if (
    storedTaxDate !== null ||
    !selected ||
    !requiredTaxFields(selected, fields.tax_subcase).includes('tax_date')
  )
    return null;
  return selected.id.startsWith('rc-incoming-')
    ? {
        code: 'reverse_charge_tax_date_required',
        message: `${selected.label}: Steuerdatum fehlt. Reverse Charge braucht es ausdrücklich (Tag der Leistung bzw. Ende des Leistungszeitraums); es wird nicht aus dem Buchungsdatum übernommen. Bitte tax_date angeben.`,
      }
    : {
        code: 'tax_context_required',
        message: `Für ${selected.label} fehlt tax_date. Das Steuerdatum muss ausdrücklich angegeben werden und wird nicht aus dem Buchungsdatum übernommen.`,
      };
}

function fail(code: string, message: string, field?: string): never {
  throw new BadRequestException({
    error: code,
    code,
    message,
    ...(field ? { field } : {}),
  });
}
function plainObject(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    [Object.prototype, null].includes(
      Object.getPrototypeOf(value) as object | null,
    )
  );
}
const text = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= 4000;
const dateValid = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return false;
  const date = new Date(`${value}T00:00:00Z`);
  return (
    Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
};
/** EU member states (ISO 3166-1 alpha-2). */
export const EU = new Set(
  'AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE'.split(
    ' ',
  ),
);
const COUNTRIES = new Set(
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'.split(
    ' ',
  ),
);
const CONTEXT_ENUMS: Record<string, readonly string[]> = {
  reporting_scheme: [
    'ustva',
    'zm',
    'ustva-zm',
    'oss',
    'ioss',
    'foreign-return',
    'foreign-refund',
    'none',
  ],
  customer_type: ['business', 'consumer', 'public-body'],
  recipient_type: ['staff', 'business', 'other'],
  service_type: [
    'service',
    'electronic-service',
    'telecommunications',
    'work-supply',
    'goods',
  ],
  correction_direction: ['increase', 'decrease'],
  asset_type: ['movable', 'immovable', 'other-service', 'other'],
  total_turnover_treatment: ['included', 'excluded'],
  // Set by the server only (bookings/tax-input): the deductible share of the
  // VAT is rounded to cents. Bookings without it keep their finer share.
  deduction_rounding: ['cent'],
};
const CONTEXT_TEXT = new Set([
  'legal_basis',
  'reason',
  'vat_id',
  'valuation_basis',
  'calculation_basis',
  'adjustment_reason',
  'reference_object_id',
  'customs_document_id',
  'vehicle_id',
  'tax_profile_id',
]);
const COUNTRY_FIELDS = new Set([
  'supplier_country',
  'customer_country',
  'origin_country',
  'destination_country',
  'tax_country',
]);
function validateContext(value: unknown): Record<string, unknown> {
  if (!plainObject(value))
    fail(
      'invalid_tax_context',
      'Steuerkontext muss ein Objekt sein.',
      'tax_context',
    );
  const result: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value)) {
    let valid = false;
    if (COUNTRY_FIELDS.has(key))
      valid = typeof field === 'string' && COUNTRIES.has(field);
    else if (Object.hasOwn(CONTEXT_ENUMS, key))
      valid = typeof field === 'string' && CONTEXT_ENUMS[key].includes(field);
    else if (key === 'vat_id')
      valid =
        typeof field === 'string' && /^[A-Z]{2}[A-Z0-9]{2,12}$/.test(field);
    else if (CONTEXT_TEXT.has(key)) valid = text(field);
    else if (['tax_profile_valid_from', 'tax_profile_valid_to'].includes(key))
      valid = dateValid(field);
    else if (key === 'original_tax_period')
      valid =
        typeof field === 'string' &&
        /^\d{4}-(?:0[1-9]|1[0-2]|Q[1-4])$/.test(field);
    else if (key === 'invoice_service') {
      valid =
        plainObject(field) &&
        Object.keys(field).length === 3 &&
        field.version === 'ordinary-service-v1' &&
        typeof field.item_id === 'string' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          field.item_id,
        ) &&
        dateValid(field.service_date);
    } else if (key === 'tax_components') {
      valid =
        Array.isArray(field) &&
        field.length > 0 &&
        field.length <= 20 &&
        field.every(
          (component: unknown) =>
            plainObject(component) &&
            Object.keys(component).every((k) =>
              ['kind', 'basis', 'rate', 'tax'].includes(k),
            ) &&
            text(component.kind) &&
            Number.isSafeInteger(component.basis) &&
            Number.isSafeInteger(component.tax) &&
            typeof component.rate === 'number' &&
            Number.isFinite(component.rate) &&
            component.rate >= 0 &&
            component.rate <= 100,
        );
    }
    if (!valid)
      fail(
        'invalid_tax_context_field',
        `Unbekannte oder ungültige Kontextangabe: ${key}.`,
        `tax_context.${key}`,
      );
    result[key] = structuredClone(field);
  }
  if (
    typeof result.tax_profile_valid_from === 'string' &&
    typeof result.tax_profile_valid_to === 'string' &&
    result.tax_profile_valid_from > result.tax_profile_valid_to
  )
    fail(
      'invalid_tax_profile_period',
      'Der Gültigkeitszeitraum des Steuerprofils ist widersprüchlich.',
    );
  return result;
}

/** Capture validation only. Missing facts remain unknown. Context replaces the
 * previous object atomically; stale country/profile facts are never deep-merged.
 * Writer stamps are fixed, not a client-selectable historical rule version.
 * Writers pass the effective tax date; the rule version follows it. Without a
 * date (re-reading a stored row) the stored version must still be a stamp the
 * server issues for these facts.
 */
export function normalizeTaxFields(
  input: Partial<TaxFields>,
  previous: Partial<TaxFields> = {},
  taxDate?: string | null,
): TaxFields {
  if (!plainObject(input) || !plainObject(previous))
    fail('invalid_tax_fields', 'Steuerangaben müssen ein Objekt sein.');
  const defaults: TaxFields = {
    tax_category: null,
    tax_subcase: null,
    tax_rate_status: 'unknown',
    tax_rate: null,
    input_tax_deduction: 'unknown',
    input_tax_deduction_percent: null,
    input_tax_deduction_basis: null,
    input_tax_deduction_reason: null,
    tax_context: {},
    tax_model_version: TAX_MODEL_VERSION,
    tax_rule_version: TAX_RULE_VERSION,
  };
  const result = { ...defaults };
  for (const key of Object.keys(defaults) as (keyof TaxFields)[]) {
    const value = input[key] !== undefined ? input[key] : previous[key];
    if (value !== undefined) Object.assign(result, { [key]: value });
  }
  const expected = taxRuleVersionFor(result, taxDate);
  const rule =
    taxDate === undefined && input.tax_rule_version === TAX_RULE_VERSION_2027
      ? TAX_RULE_VERSION_2027
      : expected;
  if (
    result.tax_model_version !== TAX_MODEL_VERSION ||
    (input.tax_rule_version !== undefined && input.tax_rule_version !== rule)
  )
    fail(
      'tax_version_not_writable',
      'Modell- und Regelversion werden vom Server festgelegt.',
    );
  result.tax_rule_version = rule;
  const selected = taxCaseById(result.tax_category);
  if (result.tax_category !== null && (!text(result.tax_category) || !selected))
    fail(
      'invalid_tax_category',
      'Unbekannter Steuerfall. Ungeklärte Vorgänge mit tax_category=null erfassen.',
      'tax_category',
    );
  if (
    result.tax_subcase !== null &&
    (!selected || !selected.subcases.some((s) => s.id === result.tax_subcase))
  )
    fail(
      'invalid_tax_subcase',
      'Der Unterfall gehört nicht zum gewählten Steuerfall.',
      'tax_subcase',
    );
  if (!['known', 'not-applicable', 'unknown'].includes(result.tax_rate_status))
    fail(
      'invalid_tax_rate_status',
      'Ungültiger Steuersatzstatus.',
      'tax_rate_status',
    );
  if (result.tax_rate_status === 'known') {
    if (
      typeof result.tax_rate !== 'number' ||
      !Number.isFinite(result.tax_rate) ||
      result.tax_rate < 0 ||
      result.tax_rate > 100 ||
      !/^\d+(?:\.\d{1,2})?$/.test(String(result.tax_rate))
    )
      fail(
        'invalid_tax_rate',
        'Bekannter Steuersatz erfordert eine Prozentzahl von 0 bis 100 mit höchstens zwei Nachkommastellen.',
        'tax_rate',
      );
    if (
      selected &&
      !selected.selectable_rate &&
      !selected.allowed_rates.includes(result.tax_rate)
    )
      fail(
        'tax_category_rate_mismatch',
        'Dieser Steuersatz ist für den Fall nicht vorgesehen.',
        'tax_rate',
      );
  } else if (result.tax_rate !== null)
    fail(
      'tax_rate_status_mismatch',
      'Unbekannter oder nicht anwendbarer Steuersatz muss null sein.',
      'tax_rate',
    );
  if (
    selected &&
    result.tax_rate_status !== 'unknown' &&
    !selected.rate_statuses.includes(result.tax_rate_status)
  )
    fail(
      'tax_category_rate_status_mismatch',
      'Der Steuersatzstatus widerspricht dem Steuerfall.',
      'tax_rate_status',
    );
  if (![...INPUT, ...OUTPUT, 'unknown'].includes(result.input_tax_deduction))
    fail(
      'invalid_input_tax_deduction',
      'Ungültige Vorsteuerbehandlung.',
      'input_tax_deduction',
    );
  if (
    selected &&
    result.input_tax_deduction !== 'unknown' &&
    !selected.input_tax_deductions.includes(result.input_tax_deduction)
  )
    fail(
      'tax_category_deduction_mismatch',
      'Die Vorsteuerbehandlung passt nicht zum Steuerfall.',
      'input_tax_deduction',
    );
  if (
    result.tax_category === 'domestic-purchase' &&
    result.tax_rate_status === 'not-applicable' &&
    result.input_tax_deduction !== 'not-deductible'
  )
    fail(
      'tax_category_deduction_mismatch',
      'Eingangsaufwand ohne Umsatzsteuer erfordert ausdrücklich keinen Vorsteuerabzug.',
      'input_tax_deduction',
    );
  const percent = result.input_tax_deduction_percent;
  if (
    percent !== null &&
    (typeof percent !== 'number' ||
      !Number.isFinite(percent) ||
      percent < 0 ||
      percent > 100 ||
      !/^\d+(?:\.\d{1,4})?$/.test(String(percent)))
  )
    fail(
      'invalid_input_tax_deduction_percent',
      'Abziehbarer Anteil muss zwischen 0 und 100 mit höchstens vier Nachkommastellen liegen.',
      'input_tax_deduction_percent',
    );
  for (const key of [
    'input_tax_deduction_basis',
    'input_tax_deduction_reason',
  ] as const)
    if (result[key] !== null && !text(result[key]))
      fail(
        'invalid_input_tax_deduction_context',
        'Grundlage und Begründung müssen nichtleere Texte sein.',
        key,
      );
  if (
    (['not-applicable', 'unknown'].includes(result.input_tax_deduction) &&
      percent !== null) ||
    (result.input_tax_deduction === 'not-deductible' &&
      percent !== null &&
      percent !== 0)
  )
    fail(
      'input_tax_deduction_percent_mismatch',
      'Abziehbarer Anteil und Vorsteuerbehandlung widersprechen sich.',
    );
  result.tax_context = validateContext(result.tax_context);
  return result;
}

export interface TaxCaseRow extends TaxFields {
  type?: string;
  posting_kind: string;
  currency?: string;
  amount: number;
  tax_amount: number;
  tax_date?: string | null;
  booking_date?: string;
  coa_number?: string | null;
  counter_coa_number?: string | null;
  coa_framework?: string | null;
  counter_coa_framework?: string | null;
  parent_booking_id?: string | null;
  invoice_id?: string | null;
  [key: string]: unknown;
}
export interface TaxIssue {
  code: string;
  message: string;
}
/** Explicit fact, never inferred from amount, vendor, account or a BU key. */
export function isNoVatPurchaseFields(fields: Partial<TaxFields>): boolean {
  return (
    fields.tax_category === 'domestic-purchase' &&
    (fields.tax_subcase === null || fields.tax_subcase === 'ordinary') &&
    fields.tax_rate_status === 'not-applicable' &&
    fields.tax_rate === null &&
    fields.input_tax_deduction === 'not-deductible'
  );
}
/** Ordinary expense or a fixed asset, never tax accounts or pure exchange
 * differences. */
function noVatExpensePair(row: TaxCaseRow): boolean {
  return (
    sameFramework(row, '04') &&
    /^(?:[5-7]\d{3}|0\d{3}|470|500|670)$/.test(row.coa_number ?? '') &&
    !['6880', '6881'].includes(row.coa_number ?? '') &&
    /^(?:[0-3]\d{3}|[1-9]\d{4})$/.test(row.counter_coa_number ?? '') &&
    !['1401', '1406', '1407', '3801', '3806', '3837'].includes(
      row.counter_coa_number ?? '',
    )
  );
}
/** Purchase without a tax leg: SKR04 expense, asset or stock account debited
 * against bank, transit/clearing, payables, a personal account or the
 * shareholder who paid it (3510). Tax accounts are never a counterpart. */
function incomingExpensePair(row: TaxCaseRow): boolean {
  const debit = row.coa_number ?? '',
    credit = row.counter_coa_number ?? '';
  return (
    sameFramework(row, '04') &&
    debit !== credit &&
    /^(?:[5-7]\d{3}|0\d{3}|1[01]\d{2}|470|500|670)$/.test(debit) &&
    (bank(credit, '04') ||
      ['1360', '1460', '3300', '3510'].includes(credit) ||
      /^[1-9]\d{4}$/.test(credit))
  );
}
export type TaxStep = 'posting' | 'ustva' | 'datev';
const RC = new Set(['rc-incoming-eu-service', 'rc-incoming-foreign-service']);
export function isPairedReverseCharge(
  category: string | null | undefined,
): boolean {
  return category != null && RC.has(category);
}
export const NON_TAX_TECHNICAL_KINDS = [
  'manual-tax',
  'invoice-vat',
  'invoice-vat-transfer',
  'invoice-advance',
  'invoice-advance-settlement',
  'invoice-advance-vat',
  'invoice-overpayment',
  'invoice-credit-paid',
  'invoice-credit-vat',
  'invoice-credit-vat-pending',
  'invoice-credit-liability',
  'invoice-refund-vat',
  'invoice-overpayment-refund',
  'asset-depreciation',
  'asset-disposal-depreciation',
  'asset-disposal-residual',
  'monthly-service-receipt',
  'monthly-service-complete',
  'monthly-service-cancel',
  'monthly-service-refund',
] as const;
const TECHNICAL = new Set<string>(NON_TAX_TECHNICAL_KINDS);
const ALL_KINDS = new Set([
  ...NON_TAX_TECHNICAL_KINDS,
  'invoice-revenue',
  'invoice-payment',
  'invoice-cancellation',
  'invoice-credit-unpaid',
  'invoice-refund',
  'receivable',
  'settlement',
  'manual',
  'import',
  'payment',
]);
function provenanceIssues(row: TaxCaseRow): TaxIssue[] {
  const missing: string[] = [];
  const kind = row.posting_kind;
  if (
    kind === 'manual-tax' &&
    (!text(row.tax_source_booking_id) || row.tax_components_valid !== true)
  )
    missing.push('tax_source_booking_id/verified_components');
  if (
    kind.startsWith('invoice-') ||
    ['receivable', 'settlement'].includes(kind)
  ) {
    if (!text(row.invoice_id)) missing.push('invoice_id');
    if (
      [
        'invoice-payment',
        'invoice-vat-transfer',
        'invoice-advance',
        'invoice-advance-settlement',
        'invoice-advance-vat',
        'invoice-overpayment',
      ].includes(kind) &&
      !text(row.invoice_payment_id)
    )
      missing.push('invoice_payment_id');
    if (kind.startsWith('invoice-credit-') && !text(row.invoice_correction_id))
      missing.push('invoice_correction_id');
    if (
      [
        'invoice-refund',
        'invoice-refund-vat',
        'invoice-overpayment-refund',
      ].includes(kind) &&
      !text(row.invoice_refund_id)
    )
      missing.push('invoice_refund_id');
  }
  if (
    kind.startsWith('monthly-service-') &&
    (!text(row.invoice_id) || !text(row.monthly_service_event_id))
  )
    missing.push('invoice_id/monthly_service_event_id');
  if (kind.startsWith('asset-') && !text(row.asset_id))
    missing.push('asset_id');
  if (kind.startsWith('asset-disposal-') && !text(row.asset_disposal_id))
    missing.push('asset_disposal_id');
  return missing.map((field) => ({
    code: 'tax_role_provenance_required',
    message: `Die technische Buchungsrolle benötigt den serverseitig geprüften Ursprung ${field}.`,
  }));
}
function sameFramework(row: TaxCaseRow, framework: string): boolean {
  return (
    row.coa_framework === framework && row.counter_coa_framework === framework
  );
}
function pair(row: TaxCaseRow, debit: string, credit: string): boolean {
  return row.coa_number === debit && row.counter_coa_number === credit;
}
function bank(number: string | null | undefined, framework: string): boolean {
  return (
    typeof number === 'string' &&
    (framework === '04'
      ? /^18\d{2}$/.test(number)
      : framework === '03' && /^12\d{2}$/.test(number))
  );
}
/** SKR04 balance accounts settled by a pure bank payment, besides transit,
 * clearing, capital and payables: receivable from and liability to the GmbH
 * shareholder (1307 to 1309, 3510 to 3518 incl. an own loan account), other
 * liabilities (3500), taxes and duties (3700), payroll liabilities (3720 net pay, 3730 wage and
 * church tax incl. solidarity surcharge, 3740 social security), VAT
 * prepayments (3820), and income taxes against their provision or refund claim
 * (3035, 3040, 1435, 1450). DATEV-Kontenrahmen SKR 04, Art.-Nr. 11175. The tax
 * effect lies in the booking that created the item, never in its settlement.
 */
export const SETTLEMENT_ACCOUNTS_SKR04 = [
  '1307',
  '1435',
  '1450',
  '3035',
  '3040',
  '3500',
  '3510',
  '3700',
  '3720',
  '3730',
  '3740',
  '3820',
] as const;
const SETTLEMENT_SKR04 = new Set<string>(SETTLEMENT_ACCOUNTS_SKR04);
/** Receivables from and debts to the GmbH shareholder, DATEV SKR04: 1307 to
 * 1309 and 3510 to 3518. 3519 is the distribution of profit. */
const isShareholderAccount = (number: string | null | undefined): boolean =>
  /^(?:130[789]|351[0-8])$/.test(number ?? '');
/** An unpaid supplier bill: 3300 or a creditor's personal account. */
const isPayable = (number: string | null | undefined): boolean =>
  /^(?:3300|[7-9]\d{4})$/.test(number ?? '');
/** Provisions other than income taxes, DATEV SKR04 3070 to 3099. */
const isOtherProvision = (number: string | null | undefined): boolean =>
  /^30[7-9]\d$/.test(number ?? '');
/** Between two accounts of the shareholder, or a bill the shareholder paid. */
function shareholderClearingPair(row: TaxCaseRow): boolean {
  const [debit, credit] = [row.coa_number, row.counter_coa_number];
  return (
    sameFramework(row, '04') &&
    debit !== credit &&
    ((isShareholderAccount(debit) &&
      (isShareholderAccount(credit) || isPayable(credit))) ||
      (isPayable(debit) && isShareholderAccount(credit)))
  );
}
/** What rounding leaves on an account goes to 6300 or 4830. Whole cents only
 * against a balance account other than money; the bank statement is right.
 * Less than one cent may sit on any account, from times before 0082. */
function roundingDifferencePair(row: TaxCaseRow): boolean {
  if (!sameFramework(row, '04')) return false;
  const [debit, credit] = [row.coa_number ?? '', row.counter_coa_number ?? ''];
  if (debit === credit) return false;
  const difference = (n: string) => n === '6300' || n === '4830';
  const other = difference(debit) ? credit : debit;
  if (!difference(debit) && !difference(credit)) return false;
  if (Math.abs(row.amount) < 100) return true;
  return (
    Math.abs(row.amount) <= ROUNDING_DIFFERENCE_LIMIT &&
    /^(?:[0-3]\d{3}|[1-9]\d{4})$/.test(other) &&
    !/^1[678]\d{2}$/.test(other)
  );
}
/** Only a bank/clearing or bank/personal-account balance pair is a payment.
 * Account numbers/frameworks are supplied by same-tenant DB joins, not a DTO.
 */
function paymentPair(row: TaxCaseRow): boolean {
  const framework = row.coa_framework;
  if (
    !framework ||
    !sameFramework(row, framework) ||
    !['03', '04'].includes(framework) ||
    row.coa_number === row.counter_coa_number
  )
    return false;
  const counterpart = (number: string | null | undefined) =>
    typeof number === 'string' &&
    (/^[1-9]\d{4}$/.test(number) ||
      bank(number, framework) ||
      (framework === '04'
        ? ['1298', '1360', '1460', '3300'].includes(number) ||
          SETTLEMENT_SKR04.has(number) ||
          isShareholderAccount(number) ||
          isOtherProvision(number) ||
          isOwnerSettlementAccount(number)
        : ['1360'].includes(number)));
  return (
    (bank(row.coa_number, framework) && counterpart(row.counter_coa_number)) ||
    (bank(row.counter_coa_number, framework) && counterpart(row.coa_number))
  );
}
/** SKR04 accounts reserved for exchange differences (Währungsumrechnung). */
const EXCHANGE_DIFFERENCE_ACCOUNTS = ['4840', '6880'];
/** Other non-exchange receipts and payments, DATEV SKR04: sonstige betriebliche
 * Erträge without VAT (4830, 4835, 4837, 4839), Versicherungsentschädigungen
 * und Schadenersatzleistungen (4970); sonstige betriebliche Aufwendungen
 * (6300). Never revenue (4000-4799), taxable other income (4836), asset
 * disposals, interest, subsidies or purchase expense accounts.
 */
export const OTHER_NON_EXCHANGE_INCOME_SKR04 = [
  '4830',
  '4835',
  '4837',
  '4839',
  '4970',
] as const;
export const OTHER_NON_EXCHANGE_EXPENSE_SKR04 = ['6300'] as const;
/** The bank, Geldtransit 1360, Verrechnung 1460 or a personal account. */
function otherNonExchangePair(row: TaxCaseRow): boolean {
  if (!sameFramework(row, '04') || row.coa_number === row.counter_coa_number)
    return false;
  const counterpart = (number: string | null | undefined) =>
    typeof number === 'string' &&
    (/^[1-9]\d{4}$/.test(number) ||
      bank(number, '04') ||
      ['1360', '1460'].includes(number));
  const income: readonly string[] = OTHER_NON_EXCHANGE_INCOME_SKR04;
  const expense: readonly string[] = OTHER_NON_EXCHANGE_EXPENSE_SKR04;
  return (
    (income.includes(row.counter_coa_number ?? '') &&
      counterpart(row.coa_number)) ||
    (expense.includes(row.coa_number ?? '') &&
      counterpart(row.counter_coa_number))
  );
}
/** Year-end entries without money and without a supply, DATEV SKR04: income
 * taxes against provisions or refund claims, provisions against expenses,
 * deferrals against expenses or revenue (VAT stays with the invoice), and
 * appropriation of the result against reserves. Never a bank or a personal
 * account, never revenue against anything but the deferral 3900.
 */
const CLOSING_PAIRS_SKR04: ReadonlyArray<
  readonly [readonly [number, number][], readonly [number, number][]]
> = [
  [
    [[7600, 7649]],
    [
      [3020, 3060],
      [1434, 1435],
      [1450, 1450],
    ],
  ],
  [[[6000, 6969]], [[3070, 3099]]],
  // The bill for a provision arrives: it becomes a debt.
  [
    [[3070, 3099]],
    [
      [3300, 3300],
      [3500, 3500],
    ],
  ],
  [[[1900, 1940]], [[5000, 6969]]],
  [[[3900, 3900]], [[4000, 4999]]],
  [
    [[7730, 7780]],
    [
      [2920, 2928],
      [2930, 2966],
    ],
  ],
];
function closingPair(row: TaxCaseRow): boolean {
  if (!sameFramework(row, '04')) return false;
  const within = (
    number: string | null | undefined,
    ranges: readonly [number, number][],
  ) =>
    typeof number === 'string' &&
    /^\d{4}$/.test(number) &&
    ranges.some(([from, to]) => Number(number) >= from && Number(number) <= to);
  return CLOSING_PAIRS_SKR04.some(
    ([a, b]) =>
      (within(row.coa_number, a) && within(row.counter_coa_number, b)) ||
      (within(row.coa_number, b) && within(row.counter_coa_number, a)),
  );
}
/** Income without a supply in return: genuine membership fees, donations,
 * grants (Abschn. 1.4 and 10.2 UStAE) and payments of co-owners to their
 * community. Accounts are created with the legal form (legal-forms/accounts). */
export const MEMBER_CONTRIBUTION_SKR04 = [
  '4090',
  '4091',
  '4092',
  '4093',
  '4094',
  '4095',
] as const;
function memberContributionPair(row: TaxCaseRow): boolean {
  const debit = row.coa_number ?? '';
  const credit: string = row.counter_coa_number ?? '';
  return (
    sameFramework(row, '04') &&
    (MEMBER_CONTRIBUTION_SKR04 as readonly string[]).includes(credit) &&
    (bank(debit, '04') ||
      /^16[0-2]\d$/.test(debit) ||
      ['1360', '1460'].includes(debit) ||
      /^[1-9]\d{4}$/.test(debit))
  );
}
/** Payroll accrual, DATEV SKR04 (Art.-Nr. 11175): Gehälter, Geschäftsführer-
 * gehälter der GmbH-Gesellschafter, Geschäftsführergehälter; employer social
 * security 6110 only against 3740. Whether a contribution is owed at all
 * (e.g. a controlling shareholder-director) is a fact of the payslip.
 */
const PAYROLL_EXPENSE_SKR04 = ['6020', '6024', '6027'];
const PAYROLL_SOCIAL_EXPENSE_SKR04 = '6110';
const PAYROLL_LIABILITY_SKR04 = ['3720', '3730', '3740'];
/** Realised exchange difference: loss Soll 6880 or gain Haben 4840 against the
 * bank, transit/clearing or personal/payables account whose foreign-currency
 * item was settled: the original payment counterparts, without capital 1298
 * and without the later settlement accounts (SETTLEMENT_SKR04).
 */
function exchangeDifferencePair(row: TaxCaseRow): boolean {
  if (!sameFramework(row, '04') || row.coa_number === row.counter_coa_number)
    return false;
  const counterpart = (number: string | null | undefined) =>
    typeof number === 'string' &&
    (/^[1-9]\d{4}$/.test(number) ||
      bank(number, '04') ||
      ['1360', '1460', '3300'].includes(number));
  return (
    (row.coa_number === '6880' && counterpart(row.counter_coa_number)) ||
    (row.counter_coa_number === '4840' && counterpart(row.coa_number))
  );
}
function deductionIssues(fields: TaxFields): TaxIssue[] {
  const issues: TaxIssue[] = [];
  const mode = fields.input_tax_deduction,
    percent = fields.input_tax_deduction_percent;
  if (mode === 'unknown')
    issues.push({
      code: 'input_tax_deduction_unknown',
      message: 'Die Vorsteuerbehandlung ist noch ungeklärt.',
    });
  if (mode === 'to-apportion' && percent === null)
    issues.push({
      code: 'input_tax_apportionment_unconfirmed',
      message:
        'Aufzuteilende Vorsteuer benötigt einen bestätigten abziehbaren Anteil.',
    });
  if (
    (mode === 'to-apportion' ||
      (mode === 'deductible' && percent !== null && percent < 100)) &&
    (!fields.input_tax_deduction_basis || !fields.input_tax_deduction_reason)
  )
    issues.push({
      code: 'input_tax_apportionment_evidence_required',
      message:
        'Teilabzug benötigt bestätigte Berechnungsgrundlage und Begründung.',
    });
  return issues;
}

/** Check supplied, DB-resolved accounts without deriving a tax case from them.
 * Missing ordinary-account metadata is checked by the posting reader; payment
 * and capital, whose exclusion depends on it, always require a proven pair.
 */
function commercialAccountPair(row: TaxCaseRow, sale: boolean): boolean {
  const framework = row.coa_framework;
  if (
    !framework ||
    !sameFramework(row, framework) ||
    !['03', '04'].includes(framework)
  )
    return false;
  const balance = (number: string) =>
    /^[1-9]\d{4}$/.test(number) ||
    (framework === '04'
      ? /^[0-3]\d{3}$/.test(number)
      : /^[01]\d{3}$/.test(number));
  const commercial = (number: string) =>
    sale
      ? framework === '04'
        ? /^4\d{3}$/.test(number)
        : /^8\d{3}$/.test(number)
      : framework === '04'
        ? /^(?:[5-7]\d{3}|0\d{3}|1[01]\d{2}|470|500|670)$/.test(number)
        : /^(?:[3-6]\d{3}|0[0-7]\d{2})$/.test(number);
  const debit = row.coa_number ?? '',
    credit = row.counter_coa_number ?? '';
  return (
    debit !== credit &&
    ((commercial(debit) && balance(credit)) ||
      (commercial(credit) && balance(debit)))
  );
}

/** Released cases whose revenue account is credited (Erlöse). */
const OUTGOING_CASES = new Set([
  'domestic-sale',
  'eu-b2b-service',
  'small-business-sale',
]);
/** VAT-ID prefix per member state; Greece uses EL, not its ISO code. */
export const vatIdPrefix = (country: string): string =>
  country === 'GR' ? 'EL' : country;
/** Revenue account of the released EU B2B service per framework. */
export const EU_B2B_SERVICE_REVENUE: Record<string, string> = {
  '04': '4336',
  '03': '8336',
};
/** Roles of the EU B2B service: a manual booking or an issued invoice's
 * receivable (consideration) and its payment (settlement only). */
const EU_B2B_SERVICE_KINDS = new Set([
  'manual',
  'invoice-revenue',
  'invoice-payment',
]);

/** EU B2B service (§ 3a Abs. 2, § 18b Satz 1 Nr. 2): net revenue in EUR
 * without German VAT, credited to 4336 (SKR03 8336) against a balance
 * account, recipient VAT ID of the customer's member state. Missing facts
 * stay blockers; nothing is inferred from vendor, account or amount.
 */
function euB2bServiceIssues(row: TaxCaseRow, fields: TaxFields): TaxIssue[] {
  const issues: TaxIssue[] = [];
  const add = (code: string, message: string) => issues.push({ code, message });
  const ctx = fields.tax_context;
  const framework = row.coa_framework ?? '';
  const revenue = EU_B2B_SERVICE_REVENUE[framework];
  // The invoice writer checks its legs before the accounts are resolved;
  // every stored row is checked again with its accounts.
  const accounts =
    row.posting_kind === 'manual' ||
    row.coa_number != null ||
    row.counter_coa_number != null;
  const accountEffect =
    !accounts ||
    (!!revenue &&
      sameFramework(row, framework) &&
      row.coa_number !== revenue &&
      (row.posting_kind === 'invoice-payment'
        ? row.counter_coa_number !== revenue
        : row.counter_coa_number === revenue));
  if (
    row.type !== 'entry' ||
    !EU_B2B_SERVICE_KINDS.has(row.posting_kind) ||
    fields.tax_rate_status !== 'not-applicable' ||
    fields.input_tax_deduction !== 'not-applicable' ||
    row.tax_amount !== 0 ||
    !accountEffect
  )
    add(
      'invalid_eu_b2b_service',
      'Die EU-B2B-Dienstleistung erfordert eine manuelle Buchung oder eine ausgestellte Reverse-Charge-Rechnung in EUR ohne deutsche Umsatzsteuer: Soll Bank/Forderung an Haben 4336 (SKR03 8336), Zahlungseingänge ohne Erlöskonto, Steuersatz und Vorsteuerabzug nicht anwendbar, Steuer 0.',
    );
  const customer = ctx.customer_country;
  if (typeof customer === 'string' && (!EU.has(customer) || customer === 'DE'))
    add(
      'eu_b2b_service_customer_country_invalid',
      'Der Leistungsempfänger muss in einem anderen EU-Mitgliedstaat ansässig sein.',
    );
  if (
    typeof customer === 'string' &&
    ctx.tax_country !== undefined &&
    ctx.tax_country !== customer
  )
    add(
      'eu_b2b_service_tax_country_mismatch',
      'Leistungsort nach § 3a Abs. 2 UStG ist der Sitzstaat des Leistungsempfängers (tax_country gleich customer_country).',
    );
  if (
    typeof customer === 'string' &&
    typeof ctx.vat_id === 'string' &&
    !ctx.vat_id.startsWith(vatIdPrefix(customer))
  )
    add(
      'eu_b2b_service_vat_id_country_mismatch',
      'Die USt-IdNr. des Leistungsempfängers muss mit dem Länderkennzeichen seines Sitzstaats beginnen (Griechenland EL).',
    );
  if (
    ctx.reporting_scheme !== undefined &&
    ctx.reporting_scheme !== 'ustva' &&
    ctx.reporting_scheme !== 'ustva-zm'
  )
    add(
      'eu_b2b_service_reporting_scheme_mismatch',
      'Die EU-B2B-Dienstleistung gehört in UStVA Kz 21 und die Zusammenfassende Meldung (reporting_scheme ustva-zm).',
    );
  const legal = (typeof ctx.legal_basis === 'string' ? ctx.legal_basis : '')
    .replace(/\s/g, '')
    .toLowerCase();
  if (ctx.legal_basis !== undefined && !/3a(?:abs\.?2|\(2\))/.test(legal))
    add(
      'eu_b2b_service_legal_basis_mismatch',
      'Die erklärte Rechtsgrundlage muss § 3a Abs. 2 UStG nennen.',
    );
  if (row.amount === 0 || (row.amount < 0 && !text(row.reversal_of)))
    add(
      'eu_b2b_service_reversal_reference_required',
      'Ein negativer Erlös benötigt den belegten Stornobezug; ein Nullbetrag ist keine Leistung.',
    );
  return issues;
}

/** Interest and rent without VAT, SKR04. Tax the bank keeps back is income as
 * well (§ 20 EStG counts the full amount): 7630 or 7633 then stands in place
 * of the money. */
const INTEREST_SKR04 = /^71[0-3]\d$/;
const RENT_SKR04 = /^486\d$/;
const WITHHELD_SKR04 = ['7630', '7633'];
/** Withheld tax against its interest: income and tax without a payment. */
export const isWithheldInterest = (
  debit: string | null | undefined,
  credit: string | null | undefined,
): boolean =>
  WITHHELD_SKR04.includes(debit ?? '') && INTEREST_SKR04.test(credit ?? '');
function exemptIncomeIssues(row: TaxCaseRow, fields: TaxFields): TaxIssue[] {
  const issues: TaxIssue[] = [];
  const add = (code: string, message: string) => issues.push({ code, message });
  const interest = fields.tax_subcase === 'section-4-nos-8-following';
  if (!interest && fields.tax_subcase !== 'section-4-no-12') {
    add(
      'tax_subcase_capture_only',
      'Buchbar sind Zinsen (§ 4 Nr. 8 UStG) und Grundstücksvermietung (§ 4 Nr. 12 UStG).',
    );
    return issues;
  }
  const debit = row.coa_number ?? '';
  if (
    row.type !== 'entry' ||
    row.posting_kind !== 'manual' ||
    row.currency !== 'EUR' ||
    fields.tax_rate_status !== 'not-applicable' ||
    fields.input_tax_deduction !== 'not-applicable' ||
    row.tax_amount !== 0 ||
    !sameFramework(row, '04') ||
    !(interest ? INTEREST_SKR04 : RENT_SKR04).test(
      row.counter_coa_number ?? '',
    ) ||
    !(
      bank(debit, '04') ||
      /^16[0-2]\d$/.test(debit) ||
      ['1300', '1350', '1360', '1460'].includes(debit) ||
      /^[1-9]\d{4}$/.test(debit) ||
      isWithheldInterest(debit, row.counter_coa_number)
    )
  )
    add(
      'invalid_exempt_income',
      interest
        ? 'Zinsen erfordern eine manuelle EUR-Buchung im SKR04 ohne Umsatzsteuer: Soll Bank, Kasse, 1300, 1350, 1360, 1460 oder Personenkonto an Haben 7100 bis 7139. Von der Bank einbehaltene Steuer: Soll 7630 oder 7633 an dasselbe Zinskonto.'
        : 'Miete und Pacht erfordern eine manuelle EUR-Buchung im SKR04 ohne Umsatzsteuer: Soll Bank, Kasse, 1300, 1350, 1360, 1460 oder Personenkonto an Haben 4860 bis 4869.',
    );
  const legal = (
    typeof fields.tax_context.legal_basis === 'string'
      ? fields.tax_context.legal_basis
      : ''
  )
    .replace(/\s/g, '')
    .toLowerCase();
  if (legal && !(interest ? /4nr\.?8/ : /4nr\.?12/).test(legal))
    add(
      'exempt_income_legal_basis_mismatch',
      `Die Rechtsgrundlage muss ${interest ? '§ 4 Nr. 8' : '§ 4 Nr. 12'} UStG nennen.`,
    );
  if (row.amount === 0 || (row.amount < 0 && !text(row.reversal_of)))
    add(
      'exempt_income_reversal_reference_required',
      'Ein negativer Betrag benötigt den belegten Stornobezug; ein Nullbetrag ist kein Vorgang.',
    );
  return issues;
}

export const SMALL_BUSINESS_REVENUE: Record<string, string> = {
  '04': '4185',
};
/** Small business sale (§ 19 Abs. 1 UStG): the consideration is the revenue,
 * credited to 4185 against a balance account, without any tax. */
function smallBusinessIssues(row: TaxCaseRow, fields: TaxFields): TaxIssue[] {
  const issues: TaxIssue[] = [];
  const add = (code: string, message: string) => issues.push({ code, message });
  if (fields.tax_subcase === 'eu-abroad')
    add(
      'tax_subcase_capture_only',
      'Die Kleinunternehmerregelung in einem anderen EU-Staat (§ 19a UStG) kann noch nicht gebucht werden.',
    );
  const revenue = SMALL_BUSINESS_REVENUE[row.coa_framework ?? ''];
  // As above: the invoice writer checks its legs before accounts are resolved.
  const accounts =
    row.posting_kind === 'manual' ||
    row.coa_number != null ||
    row.counter_coa_number != null;
  if (
    row.type !== 'entry' ||
    !EU_B2B_SERVICE_KINDS.has(row.posting_kind) ||
    row.currency !== 'EUR' ||
    fields.tax_rate_status !== 'not-applicable' ||
    fields.input_tax_deduction !== 'not-applicable' ||
    row.tax_amount !== 0 ||
    (accounts &&
      (!revenue ||
        !sameFramework(row, row.coa_framework ?? '') ||
        row.coa_number === revenue ||
        (row.counter_coa_number === revenue) ===
          (row.posting_kind === 'invoice-payment')))
  )
    add(
      'invalid_small_business_sale',
      'Ein Kleinunternehmerumsatz erfordert eine Buchung in EUR ohne Umsatzsteuer: Soll Bank/Forderung an Haben 4185, Steuersatz und Vorsteuerabzug nicht anwendbar, Steuer 0.',
    );
  const legal = fields.tax_context.legal_basis;
  if (
    typeof legal === 'string' &&
    !/§19(?!\d|a(?!bs))/.test(legal.replace(/\s/g, '').toLowerCase())
  )
    add(
      'small_business_legal_basis_mismatch',
      'Die Rechtsgrundlage muss § 19 UStG nennen.',
    );
  if (row.amount === 0 || (row.amount < 0 && !text(row.reversal_of)))
    add(
      'small_business_reversal_reference_required',
      'Ein negativer Erlös benötigt den belegten Stornobezug; ein Nullbetrag ist keine Leistung.',
    );
  return issues;
}

/** Pure semantic gate. It does not replace original-document, producer, profile,
 * permission or period-lock checks in the transaction-bound posting reader.
 * Validation always precedes role exclusions, including capital and payment.
 */
export function taxCaseIssues(row: TaxCaseRow, step: TaxStep): TaxIssue[] {
  const issues: TaxIssue[] = [];
  const add = (code: string, message: string) => issues.push({ code, message });
  let fields: TaxFields;
  const effectiveDate = row.tax_date ?? row.booking_date;
  try {
    // The stored version is compared below against the stamp for its date.
    fields = normalizeTaxFields(
      { ...row, tax_rule_version: undefined },
      {},
      effectiveDate ?? null,
    );
  } catch (error) {
    if (!(error instanceof BadRequestException)) throw error;
    const response = error.getResponse();
    const body =
      typeof response === 'object' ? (response as Record<string, unknown>) : {};
    return [
      {
        code:
          typeof body.code === 'string'
            ? body.code
            : typeof body.error === 'string'
              ? body.error
              : 'invalid_tax_fields',
        message:
          typeof body.message === 'string' ? body.message : error.message,
      },
    ];
  }
  // A reversal copies its original's facts and rule stamp (2026 original,
  // 2027 reversal date); the stamp then stays the 2026 one for these facts.
  const reversalKeepsStamp =
    row.reversal_of != null &&
    row.tax_rule_version === taxRuleVersionFor(fields, null);
  if (
    row.tax_model_version !== TAX_MODEL_VERSION ||
    (row.tax_rule_version !== fields.tax_rule_version && !reversalKeepsStamp)
  )
    add(
      'tax_rule_version_unsupported',
      'Für diese Modell-/Regelversion ist der Berechnungsschritt nicht freigegeben.',
    );
  if (
    !Number.isSafeInteger(row.amount) ||
    !Number.isSafeInteger(row.tax_amount)
  ) {
    add(
      'unsafe_money_amount',
      'Beträge müssen sichere SCALE=4-Ganzzahlen sein.',
    );
    return issues;
  }
  if (!ALL_KINDS.has(row.posting_kind))
    add('invalid_posting_kind', 'Unbekannte buchungstechnische Rolle.');
  issues.push(...provenanceIssues(row));
  if (!dateValid(effectiveDate))
    add(
      'tax_date_required',
      'Ein gültiges Steuer- oder Buchungsdatum ist erforderlich.',
    );
  else if (!TAX_RULE_YEARS.includes(effectiveDate.slice(0, 4)))
    add(
      'tax_rule_period_unsupported',
      'Die Steuerregeln sind nur für 2026 und 2027 freigegeben.',
    );
  if (row.booking_date !== undefined && !dateValid(row.booking_date))
    add('invalid_booking_date', 'Ungültiges Buchungsdatum.');
  if (
    step === 'datev' &&
    (!dateValid(row.booking_date) ||
      !TAX_RULE_YEARS.includes(row.booking_date.slice(0, 4)))
  )
    add(
      'datev_period_unsupported',
      'Der DATEV-Adapter gilt ausschließlich für Buchungsdaten in 2026 und 2027.',
    );
  if ((row.currency ?? 'EUR') !== 'EUR')
    add(
      'foreign_currency_without_eur_basis',
      'Ohne belegte EUR-Bemessungsgrundlage wird diese Währung nicht berechnet.',
    );
  if (fields.tax_rate_status === 'unknown')
    add('tax_rate_unknown', 'Der Steuersatz ist noch ungeklärt.');
  issues.push(...deductionIssues(fields));
  if (fields.tax_rate_status !== 'known' && row.tax_amount !== 0)
    add(
      'unexpected_tax_without_rate',
      'Nicht anwendbarer oder unbekannter Steuersatz erlaubt keinen Steuerbetrag.',
    );
  if (fields.tax_rate === 0 && row.tax_amount !== 0)
    add(
      'unexpected_tax_on_zero_rate',
      'Ein echter Nullsteuersatz erlaubt keinen Steuerbetrag.',
    );
  if (row.posting_kind === 'invoice-cancellation')
    add(
      'paid_cancellation_requires_refund_evidence',
      'Eine Stornierung bezahlten Entgelts ist ohne tatsächliche Rückzahlung keine Steuerkorrektur.',
    );

  if (
    step !== 'posting' &&
    row.posting_kind === 'manual' &&
    [
      'domestic-sale',
      'domestic-purchase',
      'rc-incoming-eu-service',
      'rc-incoming-foreign-service',
    ].includes(fields.tax_category ?? '') &&
    row.tax_components_valid !== true
  )
    add(
      'tax_components_incomplete',
      'Die gebuchten Steuerkomponenten der Quelle sind nicht vollständig oder widersprüchlich.',
    );
  const selected = taxCaseById(fields.tax_category);
  const technical = TECHNICAL.has(row.posting_kind);
  const purePayment = row.posting_kind === 'payment';
  if (technical) {
    if (
      fields.tax_category !== null ||
      fields.tax_subcase !== null ||
      fields.tax_rate_status !== 'not-applicable' ||
      fields.input_tax_deduction !== 'not-applicable' ||
      row.tax_amount !== 0
    )
      add(
        'invalid_technical_tax_fields',
        'Nicht steuerliche Komponenten benötigen keinen Steuerfall, nicht anwendbaren Satz/Vorsteuerabzug und Steuerbetrag null.',
      );
    if (step === 'datev')
      add(
        'datev_component_export_unsupported',
        'Explizite Steuer-/Anlagenkomponenten benötigen einen geprüften Kontenexport ohne doppelte Steuerautomatik.',
      );
    return issues;
  }
  if (purePayment) {
    if (
      fields.tax_rate_status !== 'not-applicable' ||
      fields.input_tax_deduction !== 'not-applicable' ||
      row.tax_amount !== 0
    )
      add(
        'unexpected_tax_on_payment',
        'Eine reine Zahlung benötigt nicht anwendbaren Steuersatz/Vorsteuerabzug und Steuerbetrag null.',
      );
    if (row.type !== 'entry' || !paymentPair(row))
      add(
        'payment_balance_pair_required',
        'Reine Zahlung erfordert ein geprüftes Bank-/Bestandskontenpaar ohne Erlös oder Aufwand.',
      );
    if (
      fields.tax_category !== null &&
      fields.tax_category !== 'non-taxable-outside-exchange'
    )
      add(
        'payment_tax_case_mismatch',
        'Ein Steuerfall darf nicht durch die Rolle payment aus der Prüfung entfernt werden.',
      );
  }
  if (!selected) {
    if (!purePayment)
      add(
        'tax_case_unknown',
        'Steuerfall ungeklärt. Fall bestimmen, bevor gebucht, gemeldet oder exportiert wird.',
      );
    return issues;
  }
  for (const name of requiredTaxFields(selected, fields.tax_subcase)) {
    const value = name.startsWith('tax_context.')
      ? fields.tax_context[name.slice('tax_context.'.length)]
      : row[name];
    if (value == null || value === '')
      add('tax_context_required', `Für ${selected.label} fehlt ${name}.`);
  }
  if (!selected.support[step])
    add(
      `${step}_tax_case_unsupported`,
      `${selected.label}: ${step} ist nicht freigegeben. Entwurf ergänzen oder fachlich unterstützten Bearbeitungsweg wählen.`,
    );
  if (
    fields.tax_category === 'non-taxable-outside-exchange' &&
    fields.tax_subcase === 'realized-exchange-difference'
  ) {
    // Not a supply, not a payment and never a UStVA amount: the settled
    // foreign-currency item is booked separately. Balance-date valuation
    // (§ 256a HGB) is a different, unsupported case.
    if (
      row.type !== 'entry' ||
      row.posting_kind !== 'manual' ||
      row.currency !== 'EUR' ||
      fields.tax_rate_status !== 'not-applicable' ||
      fields.input_tax_deduction !== 'not-applicable' ||
      row.tax_amount !== 0 ||
      !exchangeDifferencePair(row)
    )
      add(
        'invalid_exchange_difference',
        'Eine realisierte Kursdifferenz erfordert eine manuelle EUR-Buchung im SKR04: Verlust Soll 6880 oder Gewinn Haben 4840 gegen Bank, Geldtransit/Verrechnung oder Personen-/Verbindlichkeitskonto, ohne Umsatzsteuer.',
      );
    if (row.amount === 0 || (row.amount < 0 && !text(row.reversal_of)))
      add(
        'exchange_difference_reversal_reference_required',
        'Eine negative Kursdifferenz benötigt den belegten Stornobezug; ein Nullbetrag ist keine Kursdifferenz.',
      );
    return issues;
  }
  if (fields.tax_category === 'non-taxable-outside-exchange') {
    const nonTaxable =
      row.type === 'entry' &&
      row.currency === 'EUR' &&
      fields.tax_rate_status === 'not-applicable' &&
      fields.input_tax_deduction === 'not-applicable' &&
      row.tax_amount === 0;
    if (fields.tax_subcase === 'other-non-exchange') {
      // Catch-all for money moved without a supply (account test deposit,
      // genuine damages, refund without a supply). Kept narrow: a stated
      // reason, no revenue account, never a payment role or UStVA amount.
      if (
        !nonTaxable ||
        row.posting_kind !== 'manual' ||
        !otherNonExchangePair(row)
      )
        add(
          'invalid_other_non_exchange',
          `Ein sonstiger nicht steuerbarer Vorgang erfordert eine manuelle EUR-Buchung im SKR04: Ertrag Soll Bank, Geldtransit 1360, Verrechnung 1460 oder Personenkonto an Haben ${OTHER_NON_EXCHANGE_INCOME_SKR04.join(', ')}, Aufwand Soll ${OTHER_NON_EXCHANGE_EXPENSE_SKR04.join(', ')} an Haben eines dieser Konten, ohne Umsatzsteuer. Umsatzerlöskonten sind ausgeschlossen.`,
        );
      const reason = fields.tax_context.reason;
      if (
        typeof reason === 'string' &&
        reason.trim().length < OTHER_NON_EXCHANGE_REASON_MIN
      )
        add(
          'other_non_exchange_reason_too_short',
          `Die Begründung (tax_context.reason) muss mindestens ${OTHER_NON_EXCHANGE_REASON_MIN} Zeichen haben und erklären, warum kein Leistungsaustausch vorliegt.`,
        );
      if (row.amount === 0 || (row.amount < 0 && !text(row.reversal_of)))
        add(
          'other_non_exchange_reversal_reference_required',
          'Ein negativer Betrag benötigt den belegten Stornobezug; ein Nullbetrag ist kein Vorgang.',
        );
      return issues;
    }
    const capital = capitalCase(fields.tax_subcase);
    if (capital) {
      if (
        !nonTaxable ||
        row.posting_kind !== 'manual' ||
        !sameFramework(row, '04') ||
        !capital.pair(row.coa_number ?? '', row.counter_coa_number ?? '')
      )
        add(
          'invalid_capital_booking',
          `${capital.label}: ${capital.message} Manuelle EUR-Buchung im SKR04 ohne Umsatzsteuer.`,
        );
      if (row.amount === 0 || (row.amount < 0 && !text(row.reversal_of)))
        add(
          'capital_reversal_reference_required',
          'Ein negativer Betrag benötigt den belegten Stornobezug; ein Nullbetrag ist kein Vorgang.',
        );
      return issues;
    }
    if (fields.tax_subcase === 'member-contribution') {
      if (
        !nonTaxable ||
        row.posting_kind !== 'manual' ||
        !memberContributionPair(row)
      )
        add(
          'invalid_member_contribution',
          `Beiträge, Spenden, Zuschüsse und Hausgeld erfordern eine manuelle EUR-Buchung im SKR04: Soll Bank, Kasse, Geldtransit 1360, Verrechnung 1460 oder Personenkonto an Haben ${MEMBER_CONTRIBUTION_SKR04.join(', ')}, ohne Umsatzsteuer.`,
        );
      if (row.amount === 0 || (row.amount < 0 && !text(row.reversal_of)))
        add(
          'member_contribution_reversal_reference_required',
          'Ein negativer Betrag benötigt den belegten Stornobezug; ein Nullbetrag ist kein Vorgang.',
        );
      return issues;
    }
    if (fields.tax_subcase === 'closing-entry') {
      if (!nonTaxable || row.posting_kind !== 'manual' || !closingPair(row))
        add(
          'invalid_closing_entry',
          'Eine Abschlussbuchung erfordert eine manuelle EUR-Buchung im SKR04 ohne Umsatzsteuer: Ertragsteuern gegen Steuerrückstellung (3020–3060) oder Erstattung (1434, 1435, 1450), Aufwand gegen Rückstellung (3070–3099), Rückstellung gegen Verbindlichkeit (3300, 3500), Aufwand gegen aktive Abgrenzung (1900), Erlös gegen passive Abgrenzung (3900) oder Rücklagen gegen 7730–7780. Bank- und Personenkonten sind ausgeschlossen.',
        );
      if (row.amount === 0 || (row.amount < 0 && !text(row.reversal_of)))
        add(
          'closing_entry_reversal_reference_required',
          'Ein negativer Betrag benötigt den belegten Stornobezug; ein Nullbetrag ist keine Abschlussbuchung.',
        );
      return issues;
    }
    if (fields.tax_subcase === ROUNDING_DIFFERENCE_SUBCASE) {
      if (
        !nonTaxable ||
        row.posting_kind !== 'manual' ||
        !roundingDifferencePair(row)
      )
        add(
          'invalid_rounding_difference',
          'Eine Rundungsdifferenz erfordert eine manuelle EUR-Buchung im SKR04 ohne Umsatzsteuer, höchstens 5,00 €: 6300 (Aufwand) oder 4830 (Ertrag) gegen ein Bestandskonto, zum Beispiel 3806, 1406, 3820 oder 3300. Bank- und Kassenkonten sind ausgeschlossen, dort gilt der Kontoauszug.',
        );
      if (row.amount === 0 || (row.amount < 0 && !text(row.reversal_of)))
        add(
          'rounding_difference_reversal_reference_required',
          'Ein negativer Betrag benötigt den belegten Stornobezug; ein Nullbetrag ist keine Differenz.',
        );
      return issues;
    }
    if (fields.tax_subcase === 'shareholder-clearing') {
      // Bank settlements of these accounts stay pure payments.
      if (
        !nonTaxable ||
        row.posting_kind !== 'manual' ||
        !shareholderClearingPair(row)
      )
        add(
          'invalid_shareholder_clearing',
          'Die Gesellschafter-Verrechnung erfordert eine manuelle EUR-Buchung im SKR04 ohne Umsatzsteuer: zwischen zwei Gesellschafterkonten (3510 bis 3518, 1307 bis 1309, zum Beispiel Verrechnungskonto 3510 und Darlehen 3511) oder zwischen einem davon und 3300 oder einem Kreditor (70000 bis 99999). Zahlungen über die Bank sind die Rolle payment ohne Steuerfall.',
        );
      if (row.amount === 0 || (row.amount < 0 && !text(row.reversal_of)))
        add(
          'shareholder_clearing_reversal_reference_required',
          'Eine negative Verrechnung benötigt den belegten Stornobezug; ein Nullbetrag ist keine Verrechnung.',
        );
      return issues;
    }
    const emergence =
      row.posting_kind === 'manual' &&
      sameFramework(row, '04') &&
      pair(row, '1298', '2900');
    const contribution =
      purePayment && sameFramework(row, '04') && pair(row, '1800', '1298');
    if (
      !nonTaxable ||
      fields.tax_subcase !== 'share-capital-contribution' ||
      (!emergence && !contribution)
    )
      add(
        'invalid_non_taxable_capital',
        'Stammkapital erfordert SKR04 1298 an 2900 als manual oder 1800 an 1298 als payment, EUR und nicht anwendbare Steuerangaben.',
      );
    if (row.amount === 0 || (row.amount < 0 && !text(row.reversal_of)))
      add(
        'capital_reversal_reference_required',
        'Kapitalminderung benötigt den belegten Stornobezug; ein Nullbetrag ist kein Kapitalvorgang.',
      );
    return issues;
  }
  if (fields.tax_category === 'non-taxable-payroll') {
    // Accrual from the payslip only. Paying net pay, wage tax or social
    // security is a pure payment (SETTLEMENT_SKR04), without a tax case.
    const debit = row.coa_number ?? '',
      credit = row.counter_coa_number ?? '';
    const remuneration = fields.tax_subcase === PARTNER_REMUNERATION.id;
    const accrual = remuneration
      ? PARTNER_REMUNERATION.pair(debit, credit)
      : (PAYROLL_EXPENSE_SKR04.includes(debit) &&
          PAYROLL_LIABILITY_SKR04.includes(credit)) ||
        (debit === PAYROLL_SOCIAL_EXPENSE_SKR04 && credit === '3740');
    if (
      row.type !== 'entry' ||
      row.posting_kind !== 'manual' ||
      row.currency !== 'EUR' ||
      (!remuneration && fields.tax_subcase !== 'payroll-accrual') ||
      fields.tax_rate_status !== 'not-applicable' ||
      fields.input_tax_deduction !== 'not-applicable' ||
      row.tax_amount !== 0 ||
      !sameFramework(row, '04') ||
      !accrual
    )
      add(
        'invalid_payroll_accrual',
        remuneration
          ? 'Die Vergütung an einen Mitunternehmer erfordert eine manuelle EUR-Buchung im SKR04: Soll 6028 an Haben Kapital-, Privat- oder Verrechnungskonto des Gesellschafters, Verbindlichkeit oder Bank, ohne Umsatzsteuer.'
          : 'Lohn- und Gehaltsaufwand erfordert eine manuelle EUR-Buchung im SKR04: Soll 6020, 6024 oder 6027 an Haben 3720, 3730 oder 3740, beziehungsweise Soll 6110 an Haben 3740, ohne Umsatzsteuer. Auszahlung und Abführung sind die Rolle payment ohne Steuerfall.',
      );
    if (row.amount === 0 || (row.amount < 0 && !text(row.reversal_of)))
      add(
        'payroll_reversal_reference_required',
        'Ein negativer Lohnaufwand benötigt den belegten Stornobezug; ein Nullbetrag ist keine Lohnbuchung.',
      );
    return issues;
  }
  if (
    sameFramework(row, '04') &&
    (EXCHANGE_DIFFERENCE_ACCOUNTS.includes(row.coa_number ?? '') ||
      EXCHANGE_DIFFERENCE_ACCOUNTS.includes(row.counter_coa_number ?? ''))
  )
    add(
      'exchange_difference_account_reserved',
      'Die Konten 4840/6880 sind realisierten Kursdifferenzen vorbehalten. Steuerfall non-taxable-outside-exchange mit Unterfall realized-exchange-difference wählen.',
    );
  if (purePayment) return issues;
  if (selected.id === 'exempt-sale-without-deduction')
    return [...issues, ...exemptIncomeIssues(row, fields)];
  if (fields.tax_category === 'eu-purchase-margin-scheme') {
    // The gross price is the expense; there is no tax leg to post or report.
    const ctx = fields.tax_context;
    if (
      row.type !== 'entry' ||
      row.posting_kind !== 'manual' ||
      row.currency !== 'EUR' ||
      fields.tax_rate_status !== 'not-applicable' ||
      fields.input_tax_deduction !== 'not-deductible' ||
      row.tax_amount !== 0 ||
      row.tax_source_booking_id != null ||
      !incomingExpensePair(row)
    )
      add(
        'invalid_eu_purchase_margin_scheme',
        'Eine EU-Eingangsrechnung mit Differenzbesteuerung erfordert eine manuelle EUR-Buchung im SKR04: Soll Aufwands-, Anlage- oder Warenkonto an Haben Bank, Verbindlichkeit oder Personenkonto, ohne Umsatzsteuer und ohne Vorsteuerabzug.',
      );
    if (
      typeof ctx.supplier_country !== 'string' ||
      !EU.has(ctx.supplier_country) ||
      ctx.supplier_country === 'DE'
    )
      add(
        'eu_purchase_margin_scheme_supplier_country_invalid',
        'Der Lieferer muss in einem anderen EU-Mitgliedstaat ansässig sein.',
      );
    const legal = (typeof ctx.legal_basis === 'string' ? ctx.legal_basis : '')
      .replace(/\s/g, '')
      .toLowerCase();
    if (!/25a(?:abs\.?7|\(7\))(?:satz1)?nr\.?2/.test(legal))
      add(
        'eu_purchase_margin_scheme_legal_basis_mismatch',
        `Die Rechtsgrundlage muss ${EU_PURCHASE_MARGIN_LEGAL_BASIS} benennen.`,
      );
    if (row.amount === 0 || (row.amount < 0 && !text(row.reversal_of)))
      add(
        'eu_purchase_margin_scheme_reversal_reference_required',
        'Ein negativer Einkauf benötigt den belegten Stornobezug; ein Nullbetrag ist kein Einkauf.',
      );
    return issues;
  }
  if (isNoVatPurchaseFields(fields)) {
    if (
      row.type !== 'entry' ||
      row.posting_kind !== 'manual' ||
      row.tax_source_booking_id != null ||
      [
        'invoice_id',
        'invoice_payment_id',
        'invoice_correction_id',
        'invoice_refund_id',
        'monthly_service_event_id',
      ].some((key) => row[key] != null)
    )
      add(
        'tax_component_source_invalid',
        'Eingangsaufwand ohne Umsatzsteuer benötigt eine eigenständige manuelle Aufwandsbuchung.',
      );
    if (!noVatExpensePair(row))
      add(
        'tax_case_account_effect_mismatch',
        'Ein Einkauf ohne Umsatzsteuer benötigt Soll Aufwand oder Anlagenkonto (470, 500, 670) an Haben Bestandskonto im SKR04. Reine Kursdifferenzen sind kein Eingangsaufwand.',
      );
    if (row.amount === 0 || (row.amount < 0 && !text(row.reversal_of)))
      add(
        'tax_component_reversal_required',
        'Ein negativer Aufwand benötigt den belegten Stornobezug; der Betrag darf nicht null sein.',
      );
  }
  if (
    selected.support.posting &&
    !OUTGOING_CASES.has(selected.id) &&
    !['manual', 'import'].includes(row.posting_kind)
  )
    add(
      'tax_case_posting_role_mismatch',
      'Eingangsleistungen dürfen nicht als ausgehende Rechnungs- oder Zahlungsbestandteile gebucht werden.',
    );
  if (
    selected.support.posting &&
    ['manual', 'import'].includes(row.posting_kind) &&
    (row.coa_number != null || row.counter_coa_number != null) &&
    !commercialAccountPair(row, OUTGOING_CASES.has(selected.id))
  )
    add(
      'tax_case_account_effect_mismatch',
      'Der Steuerfall benötigt ein passendes Erlös- beziehungsweise Aufwands-/Anlagenkonto und ein Bestandsgegenkonto.',
    );
  if (
    selected.support.posting &&
    fields.tax_rate_status === 'known' &&
    ![7, 19].includes(fields.tax_rate!)
  )
    add(
      'tax_rate_combination_unsupported',
      'Dieser Satz ist erfassbar, aber für die Berechnung und Festschreibung noch nicht freigegeben.',
    );
  if (
    fields.tax_category === 'domestic-sale' &&
    fields.tax_subcase === 'zero-rated-pv'
  )
    add(
      'tax_subcase_capture_only',
      'Photovoltaik-Nullsteuersatz benötigt eine gesondert freigegebene Sachverhaltsprüfung.',
    );
  const ctx = fields.tax_context;
  if (
    selected.support.posting &&
    [
      'tax_components',
      'calculation_basis',
      'valuation_basis',
      'correction_direction',
      'original_tax_period',
    ].some((key) => Object.hasOwn(ctx, key))
  )
    add(
      'special_tax_calculation_unsupported',
      'Sonderberechnungen und eigenständige Steuerkorrekturen dürfen nicht als gewöhnlicher Kernfall berechnet werden.',
    );
  if (['domestic-sale', 'domestic-purchase'].includes(selected.id)) {
    if (ctx.tax_country !== undefined && ctx.tax_country !== 'DE')
      add(
        'domestic_tax_country_mismatch',
        'Der Inlandsfall benötigt Deutschland als Steuerland.',
      );
    if (ctx.reporting_scheme !== undefined && ctx.reporting_scheme !== 'ustva')
      add(
        'domestic_reporting_scheme_mismatch',
        'Dieser Inlandsfall gehört zur UStVA, nicht zu einem Sondermeldeweg.',
      );
  }
  if (isPairedReverseCharge(selected.id)) {
    if (fields.tax_rate !== 19)
      add(
        'reverse_charge_service_rate_unsupported',
        'Freigegeben ist derzeit ausschließlich der Satz 19 %.',
      );
    if (ctx.tax_country !== 'DE' || ctx.reporting_scheme !== 'ustva')
      add(
        'reverse_charge_reporting_context_invalid',
        'Eingangs-RC benötigt Steuerland DE und Meldeweg ustva.',
      );
    if (
      ctx.supplier_country === 'DE' ||
      typeof ctx.supplier_country !== 'string'
    )
      add(
        'reverse_charge_supplier_country_invalid',
        'Der Lieferant muss nach erklärtem Sachverhalt im Ausland ansässig sein.',
      );
    if (
      selected.id === 'rc-incoming-eu-service' &&
      (!EU.has(String(ctx.supplier_country)) || ctx.supplier_country === 'DE')
    )
      add(
        'reverse_charge_eu_supplier_required',
        '§ 13b Abs. 1 erfordert einen Lieferanten aus einem anderen EU-Mitgliedstaat.',
      );
    const legal = (typeof ctx.legal_basis === 'string' ? ctx.legal_basis : '')
      .replace(/\s/g, '')
      .toLowerCase();
    const legalValid =
      selected.id === 'rc-incoming-eu-service'
        ? /§?13b(?:abs\.?1|\(1\))/.test(legal)
        : /§?13b(?:abs\.?2|\(2\))(?:nr\.?1)/.test(legal);
    if (!legalValid)
      add(
        'reverse_charge_legal_basis_mismatch',
        'Die erklärte Rechtsgrundlage muss den ausgewählten §-13b-Tatbestand konkret benennen.',
      );
    if (
      selected.id === 'rc-incoming-foreign-service' &&
      fields.tax_subcase === 'work-supply'
    )
      add(
        'tax_subcase_capture_only',
        'Werklieferungen benötigen eine gesonderte Sachverhaltsprüfung; freigegeben ist die sonstige Eingangsleistung.',
      );
    if (!dateValid(row.tax_date))
      add(
        'reverse_charge_tax_date_required',
        'Reverse Charge benötigt ein ausdrücklich bestimmtes Steuerdatum.',
      );
    if (step === 'ustva') {
      const evidence = row.tax_case_evidence;
      if (
        !plainObject(evidence) ||
        evidence.valid !== true ||
        !Array.isArray(evidence.documents) ||
        evidence.documents.length === 0
      )
        add(
          'reverse_charge_case_evidence_required',
          'Reverse Charge benötigt serverseitig geprüfte Originalbelege.',
        );
    }
  }
  if (selected.id === 'eu-distance-sale') {
    if (fields.tax_subcase?.endsWith('-oss') && ctx.reporting_scheme !== 'oss')
      add(
        'distance_sale_reporting_scheme_mismatch',
        'Dieser Unterfall ist ausschließlich OSS zugeordnet.',
      );
    if (
      fields.tax_subcase?.endsWith('-ustva') &&
      ctx.reporting_scheme !== 'ustva'
    )
      add(
        'distance_sale_reporting_scheme_mismatch',
        'Dieser Unterfall ist ausschließlich UStVA zugeordnet.',
      );
  }
  if (selected.id === 'eu-b2b-service')
    issues.push(...euB2bServiceIssues(row, fields));
  if (selected.id === 'small-business-sale')
    issues.push(...smallBusinessIssues(row, fields));
  if (
    typeof ctx.tax_profile_valid_from === 'string' &&
    dateValid(effectiveDate) &&
    ctx.tax_profile_valid_from > effectiveDate
  )
    add(
      'tax_profile_period_mismatch',
      'Das angegebene Steuerprofil gilt am Steuerdatum noch nicht.',
    );
  if (
    typeof ctx.tax_profile_valid_to === 'string' &&
    dateValid(effectiveDate) &&
    ctx.tax_profile_valid_to < effectiveDate
  )
    add(
      'tax_profile_period_mismatch',
      'Das angegebene Steuerprofil gilt am Steuerdatum nicht mehr.',
    );
  // Producer-specific invoice allocations are checked against their immutable
  // originals separately; rounding an allocated payment anew loses cents.
  if (
    ['manual', 'import'].includes(row.posting_kind) &&
    selected.support.posting &&
    fields.tax_rate !== null
  ) {
    const expected =
      row.posting_kind === 'import' && !isPairedReverseCharge(selected.id)
        ? taxFromGross(row.amount, fields.tax_rate)
        : taxFromNet(row.amount, fields.tax_rate);
    // A receipt that only states gross yields net plus tax from the gross, both
    // in full cents (§ 35 Abs. 1 UStDV): 9,99 EUR is 8,39 plus 1,60. Until 0081
    // the tax was rounded twice, 0,72 EUR gave 0,12 instead of 0,11; those
    // bookings stay valid.
    const gross = row.amount + row.tax_amount;
    const fromGross =
      row.posting_kind === 'manual' && !isPairedReverseCharge(selected.id)
        ? [
            taxCentsFromGross(gross, fields.tax_rate),
            roundMinor(taxFromGross(gross, fields.tax_rate), 2),
          ]
        : [];
    if (
      row.tax_amount !== expected &&
      row.tax_amount !== roundMinor(expected, 2) &&
      !fromGross.includes(row.tax_amount)
    )
      add(
        'tax_amount_inconsistent',
        'Der Steuerbetrag stimmt nicht mit Bemessungsgrundlage und Satz überein.',
      );
  }
  if (step === 'datev' && fields.input_tax_deduction === 'to-apportion')
    add(
      'datev_apportionment_export_unsupported',
      'DATEV-Aufteilungsschlüssel ist bekannt, die Übergabe der bestätigten Aufteilung aber noch nicht freigegeben.',
    );
  if (
    step === 'datev' &&
    fields.input_tax_deduction === 'deductible' &&
    fields.input_tax_deduction_percent !== null &&
    fields.input_tax_deduction_percent !== 100
  )
    add(
      'datev_partial_deduction_export_unsupported',
      'Die DATEV-Übergabe eines bestätigten Teilabzugs ist noch nicht freigegeben.',
    );
  return issues;
}

/** Exact decimal factor, ROUND_HALF_UP, in cents unless the booking is older
 * than `deduction_rounding`. Unknown is never zero. Same rule as the SQL
 * `booking_tax_component_plan` since 0082. */
export function deductibleTaxAmount(
  tax: number,
  fields: Pick<
    TaxFields,
    'input_tax_deduction' | 'input_tax_deduction_percent'
  > & { tax_context?: Record<string, unknown> },
): number {
  if (!Number.isSafeInteger(tax)) throw new RangeError('unsafe_money_amount');
  const percent = fields.input_tax_deduction_percent;
  if (fields.input_tax_deduction === 'unknown')
    fail('input_tax_deduction_unknown', 'Vorsteuerabzug ist noch ungeklärt.');
  if (
    fields.input_tax_deduction === 'not-applicable' ||
    fields.input_tax_deduction === 'not-deductible'
  ) {
    if (
      percent !== null &&
      !(fields.input_tax_deduction === 'not-deductible' && percent === 0)
    )
      fail(
        'input_tax_deduction_percent_mismatch',
        'Vorsteueranteil widerspricht der Abzugsbehandlung.',
      );
    return 0;
  }
  if (!['deductible', 'to-apportion'].includes(fields.input_tax_deduction))
    fail('invalid_input_tax_deduction', 'Ungültige Vorsteuerbehandlung.');
  if (percent === null) {
    if (fields.input_tax_deduction === 'deductible') return tax;
    fail(
      'input_tax_apportionment_unconfirmed',
      'Aufzuteilende Vorsteuer benötigt einen bestätigten Anteil.',
    );
  }
  if (
    !Number.isFinite(percent) ||
    percent < 0 ||
    percent > 100 ||
    !/^\d+(?:\.\d{1,4})?$/.test(String(percent))
  )
    fail('invalid_input_tax_deduction_percent', 'Ungültiger Vorsteueranteil.');
  // Shift the decimal string, rather than divide a binary float by 100.
  const [whole, fraction = ''] = String(percent).split('.');
  const digits = whole.padStart(3, '0');
  const factor = `${digits.slice(0, -2)}.${digits.slice(-2)}${fraction}`;
  const share = multiply(tax, factor);
  return fields.tax_context?.deduction_rounding === 'cent'
    ? roundMinor(share, 2)
    : share;
}

export interface ReverseChargeAmounts {
  basis: number;
  tax_liability: number;
  deductible_input_tax: number;
  non_deductible_tax: number;
}
/** One source, paired liability and input VAT. An optional checked tax amount
 * preserves the source invoice's accepted cent rounding, also on reversal.
 */
export function reverseChargeAmounts(
  net: number,
  fields: TaxFields,
  taxAmount?: number,
): ReverseChargeAmounts {
  const normalized = normalizeTaxFields(fields);
  if (
    !isPairedReverseCharge(normalized.tax_category) ||
    normalized.tax_rate_status !== 'known' ||
    normalized.tax_rate !== 19
  )
    fail(
      'reverse_charge_combination_unsupported',
      'Dieser Reverse-Charge-Rechenfall ist nicht freigegeben.',
    );
  const issue = deductionIssues(normalized)[0];
  if (issue) fail(issue.code, issue.message);
  const expected = taxFromNet(net, normalized.tax_rate);
  const liability = taxAmount ?? expected;
  if (
    !Number.isSafeInteger(liability) ||
    (liability !== expected && liability !== roundMinor(expected, 2))
  )
    fail(
      'tax_amount_inconsistent',
      'Die Reverse-Charge-Steuerschuld entspricht nicht der Bemessungsgrundlage.',
    );
  const input = deductibleTaxAmount(liability, normalized);
  return {
    basis: net,
    tax_liability: liability,
    deductible_input_tax: input,
    non_deductible_tax: liability - input,
  };
}

export interface DatevTaxMapping {
  version: string;
  key: string | null;
  rate: number | null;
  path: 'key' | 'account';
  supported: boolean;
  blocking_reason: string | null;
}
/** Versioned mapping, not an EXTF export approval. A known reference key is
 * returned even for a blocked combination, preserving the distinction between
 * 100/101/102, 506/6506/9506 and OSS-only 285 versus UStVA-only 290.
 */
export function datevTaxMapping(
  row: TaxFields & { booking_date: string; [key: string]: unknown },
): DatevTaxMapping {
  const selected = taxCaseById(row.tax_category);
  let key: string | null = null;
  let path: 'key' | 'account' = selected?.datev.path ?? 'key';
  if (row.tax_category === 'domestic-sale')
    key =
      row.tax_rate === 19
        ? '101'
        : row.tax_rate === 7
          ? '102'
          : row.tax_rate_status === 'known'
            ? '100'
            : null;
  const partial =
    row.input_tax_deduction === 'deductible' &&
    row.input_tax_deduction_percent !== null &&
    row.input_tax_deduction_percent !== 100;
  const apportion = row.input_tax_deduction === 'to-apportion' || partial;
  if (row.tax_category === 'domestic-purchase') {
    if (apportion)
      key = row.tax_rate === 19 ? '9401' : row.tax_rate === 7 ? '9402' : null;
    else if (row.input_tax_deduction === 'not-deductible') key = '490';
    else if (row.input_tax_deduction === 'deductible')
      key =
        row.tax_rate === 19
          ? '401'
          : row.tax_rate === 7
            ? '402'
            : row.tax_rate_status === 'known'
              ? '400'
              : null;
  }
  if (row.tax_category === 'rc-incoming-eu-service' && row.tax_rate === 19) {
    key = apportion
      ? '9506'
      : row.input_tax_deduction === 'deductible'
        ? '506'
        : row.input_tax_deduction === 'not-deductible'
          ? '6506'
          : row.input_tax_deduction === 'to-apportion'
            ? '9506'
            : null;
  }
  if (row.tax_category === 'eu-distance-sale') {
    if (
      row.tax_subcase === 'foreign-origin-de-destination-oss' &&
      row.tax_context?.reporting_scheme === 'oss'
    )
      key = '285';
    if (
      row.tax_subcase === 'foreign-origin-de-destination-ustva' &&
      row.tax_context?.reporting_scheme === 'ustva'
    )
      key = '290';
  }
  if (row.tax_category === 'travel-margin' && row.tax_rate === 19) key = '391';
  if (row.tax_category === 'differential-margin' && row.tax_rate === 19)
    key = '396';
  if (row.posting_kind === 'payment' || TECHNICAL.has(String(row.posting_kind)))
    path = 'account';
  const issues = taxCaseIssues(
    {
      ...row,
      posting_kind:
        typeof row.posting_kind === 'string' ? row.posting_kind : '',
      amount: row.amount as number,
      tax_amount: row.tax_amount as number,
    },
    'datev',
  );
  let reason = issues[0]?.code ?? null;
  if (!reason && partial) reason = 'datev_partial_deduction_export_unsupported';
  if (!reason && path === 'key' && key === null)
    reason = 'datev_key_mapping_unverified';
  return {
    version:
      typeof row.booking_date === 'string' &&
      row.booking_date.startsWith('2027-')
        ? DATEV_ADAPTER_VERSION_2027
        : DATEV_ADAPTER_VERSION,
    key,
    rate: row.tax_rate_status === 'known' ? row.tax_rate : null,
    path,
    supported: reason === null,
    blocking_reason: reason,
  };
}
