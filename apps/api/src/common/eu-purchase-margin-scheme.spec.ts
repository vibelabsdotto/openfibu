import { aggregateUstva, USTVA_MONEY_FIELDS, type UstvaInput } from './tax';
import {
  datevTaxMapping,
  EU_PURCHASE_MARGIN_LEGAL_BASIS,
  normalizeTaxFields,
  TAX_CASES,
  TAX_RULE_VERSION,
  taxCaseById,
  taxCaseIssues,
} from './tax-cases';

/** Purchase from an EU reseller under the margin scheme (§ 25a Abs. 7 Nr. 2
 * UStG): iPad Air from a Romanian refurbisher, 700,99 EUR, GWG 6260 against
 * payables. No tax leg, no UStVA figure. */
const ID = '44444444-4444-4444-8444-444444444444';
const purchase = (overrides: Partial<UstvaInput> = {}): UstvaInput => ({
  id: ID,
  type: 'entry',
  posting_kind: 'manual',
  amount: 7009900,
  tax_amount: 0,
  currency: 'EUR',
  booking_date: '2026-11-01',
  tax_date: null,
  reversal_of: null,
  status: 'draft',
  tax_category: 'eu-purchase-margin-scheme',
  tax_subcase: null,
  tax_rate_status: 'not-applicable',
  tax_rate: null,
  input_tax_deduction: 'not-deductible',
  input_tax_deduction_percent: null,
  input_tax_deduction_basis: null,
  input_tax_deduction_reason: null,
  tax_context: {
    legal_basis: EU_PURCHASE_MARGIN_LEGAL_BASIS,
    supplier_country: 'RO',
  },
  tax_model_version: 'datev-v1',
  tax_rule_version: TAX_RULE_VERSION,
  coa_framework: '04',
  coa_number: '6260',
  counter_coa_framework: '04',
  counter_coa_number: '3300',
  ...overrides,
});
const codes = (row: UstvaInput, step: 'posting' | 'ustva' | 'datev') =>
  taxCaseIssues(row, step).map((issue) => issue.code);

describe('eu-purchase-margin-scheme', () => {
  it('is a posting-supported catalog case without input VAT or rate', () => {
    const item = taxCaseById('eu-purchase-margin-scheme')!;
    expect(item).toBeDefined();
    // Appended after the 52 ticket labels, existing ids keep their place.
    expect(TAX_CASES.at(-1)?.id).toBe('eu-purchase-margin-scheme');
    expect(item.support).toEqual({
      capture: true,
      posting: true,
      correction: true,
      ustva: true,
      datev: false,
    });
    expect(item.blocking_reason).toBeNull();
    expect(item.allowed_rates).toEqual([]);
    expect(item.rate_statuses).toEqual(['not-applicable']);
    expect(item.input_tax_deductions).toEqual(['not-deductible']);
    expect(item.required_fields).toEqual([
      'tax_context.legal_basis',
      'tax_context.supplier_country',
    ]);
    expect(item.context_defaults).toEqual({
      legal_basis: '§ 25a Abs. 7 Nr. 2 UStG',
    });
  });

  it('rejects VAT facts at capture', () => {
    const base = purchase();
    expect(() =>
      normalizeTaxFields({ ...base, tax_rate_status: 'known', tax_rate: 19 }),
    ).toThrow();
    expect(() =>
      normalizeTaxFields({ ...base, input_tax_deduction: 'deductible' }),
    ).toThrow();
    expect(() => normalizeTaxFields({ ...base, tax_subcase: 'x' })).toThrow();
    // The server stamps the existing rule version, it does not fill context.
    const fields = normalizeTaxFields(
      { ...base, tax_context: { supplier_country: 'RO' } },
      {},
      '2026-11-01',
    );
    expect(fields.tax_context).toEqual({ supplier_country: 'RO' });
    expect(fields.tax_rule_version).toBe(TAX_RULE_VERSION);
  });

  it('passes the posting and UStVA gates for the documented booking', () => {
    expect(codes(purchase(), 'posting')).toEqual([]);
    expect(codes(purchase(), 'ustva')).toEqual([]);
    expect(codes(purchase({ counter_coa_number: '1800' }), 'posting')).toEqual(
      [],
    );
    // A posted 2027 row carries the 2027 stamp.
    expect(
      codes(
        purchase({
          booking_date: '2027-01-05',
          tax_rule_version: 'datev-v1-2027.1',
        }),
        'posting',
      ),
    ).toEqual([]);
  });

  it('blocks DATEV export until a separate release', () => {
    expect(codes(purchase(), 'datev')).toContain('datev_tax_case_unsupported');
    const row = purchase();
    const mapping = datevTaxMapping({
      ...row,
      booking_date: row.booking_date!,
    });
    expect(mapping.supported).toBe(false);
    expect(mapping.key).toBeNull();
    expect(mapping.path).toBe('account');
  });

  it.each([
    [
      'domestic supplier',
      {
        tax_context: {
          legal_basis: '§ 25a Abs. 7 Nr. 2 UStG',
          supplier_country: 'DE',
        },
      },
      'eu_purchase_margin_scheme_supplier_country_invalid',
    ],
    [
      'third-country supplier',
      {
        tax_context: {
          legal_basis: '§ 25a Abs. 7 Nr. 2 UStG',
          supplier_country: 'CH',
        },
      },
      'eu_purchase_margin_scheme_supplier_country_invalid',
    ],
    [
      'missing supplier country',
      { tax_context: { legal_basis: '§ 25a Abs. 7 Nr. 2 UStG' } },
      'tax_context_required',
    ],
    [
      'foreign legal basis',
      {
        tax_context: {
          legal_basis: '§ 13b Abs. 1 UStG',
          supplier_country: 'RO',
        },
      },
      'eu_purchase_margin_scheme_legal_basis_mismatch',
    ],
    [
      'missing legal basis',
      { tax_context: { supplier_country: 'RO' } },
      'tax_context_required',
    ],
    ['a tax amount', { tax_amount: 1119200 }, 'unexpected_tax_without_rate'],
    [
      'a revenue account',
      { coa_number: '3300', counter_coa_number: '4400' },
      'invalid_eu_purchase_margin_scheme',
    ],
    [
      'a tax account as counterpart',
      { counter_coa_number: '1406' },
      'invalid_eu_purchase_margin_scheme',
    ],
    [
      'SKR03',
      { coa_framework: '03', counter_coa_framework: '03' },
      'invalid_eu_purchase_margin_scheme',
    ],
    [
      'a foreign currency',
      { currency: 'RON' },
      'invalid_eu_purchase_margin_scheme',
    ],
    [
      'an import role',
      { posting_kind: 'import' },
      'invalid_eu_purchase_margin_scheme',
    ],
    [
      'a negative amount without reversal',
      { amount: -7009900 },
      'eu_purchase_margin_scheme_reversal_reference_required',
    ],
    [
      'the exchange difference account',
      { coa_number: '6880' },
      'exchange_difference_account_reserved',
    ],
  ] as const)('blocks %s', (_name, overrides, code) => {
    expect(
      codes(purchase(overrides as Partial<UstvaInput>), 'posting'),
    ).toContain(code);
  });

  it('accepts the legal basis in common spellings', () => {
    for (const legal_basis of [
      '§25a Abs.7 Nr.2 UStG',
      '§ 25a (7) Nr. 2 UStG',
      '§ 25a Abs. 7 Satz 1 Nr. 2 UStG',
    ])
      expect(
        codes(
          purchase({ tax_context: { legal_basis, supplier_country: 'AT' } }),
          'posting',
        ),
      ).toEqual([]);
  });

  it('adds no UStVA figure and no blocker, as draft and as posted', () => {
    for (const status of ['draft', 'posted']) {
      const sums = aggregateUstva(
        [purchase({ status })],
        '2026-11',
        'soll',
        'tenant-test',
      );
      for (const field of USTVA_MONEY_FIELDS) expect(sums[field]).toBe(0);
      expect(sums.booking_count).toBe(0);
      expect(sums.draft_ids).toEqual([]);
      expect(sums.blocking_issues).toEqual([]);
    }
  });

  it('still blocks the UStVA when the facts are malformed', () => {
    const sums = aggregateUstva(
      [
        purchase({
          tax_context: {
            legal_basis: EU_PURCHASE_MARGIN_LEGAL_BASIS,
            supplier_country: 'DE',
          },
        }),
      ],
      '2026-11',
      'soll',
      'tenant-test',
    );
    expect(sums.blocking_issues.map((issue) => issue.reason)).toContain(
      'eu_purchase_margin_scheme_supplier_country_invalid',
    );
  });
});
