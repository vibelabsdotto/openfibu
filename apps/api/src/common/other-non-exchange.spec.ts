import { CAPITAL_CASES } from './capital-cases';
import { aggregateUstva, USTVA_MONEY_FIELDS, type UstvaInput } from './tax';
import {
  datevTaxMapping,
  missingReasonIssue,
  normalizeTaxFields,
  OTHER_NON_EXCHANGE_EXPENSE_SKR04,
  OTHER_NON_EXCHANGE_INCOME_SKR04,
  requiredTaxFields,
  TAX_RULE_VERSION,
  taxCaseById,
  taxCaseIssues,
} from './tax-cases';
import { zmReport } from '../ustva/zm';

/** Account verification test deposit: 0,16 EUR from a payment provider to the
 * company bank account, no supply in return. Bank split Soll 1800 an Haben
 * 4830, outside the UStVA. */
const ID = '55555555-5555-4555-8555-555555555555';
const REASON =
  'Testüberweisung zur Verifizierung des Bankkontos im Zahlungsprofil, kein Entgelt für eine Leistung.';
const deposit = (overrides: Partial<UstvaInput> = {}): UstvaInput => ({
  id: ID,
  type: 'entry',
  posting_kind: 'manual',
  amount: 1600,
  tax_amount: 0,
  currency: 'EUR',
  booking_date: '2026-11-05',
  tax_date: null,
  reversal_of: null,
  status: 'draft',
  tax_category: 'non-taxable-outside-exchange',
  tax_subcase: 'other-non-exchange',
  tax_rate_status: 'not-applicable',
  tax_rate: null,
  input_tax_deduction: 'not-applicable',
  input_tax_deduction_percent: null,
  input_tax_deduction_basis: null,
  input_tax_deduction_reason: null,
  tax_context: { reason: REASON },
  tax_model_version: 'datev-v1',
  tax_rule_version: TAX_RULE_VERSION,
  coa_framework: '04',
  coa_number: '1800',
  counter_coa_framework: '04',
  counter_coa_number: '4830',
  ...overrides,
});
const codes = (row: UstvaInput, step: 'posting' | 'ustva' | 'datev') =>
  taxCaseIssues(row, step).map((issue) => issue.code);

describe('non-taxable-outside-exchange / other-non-exchange', () => {
  it('is a subcase of the released case that requires a reason', () => {
    const item = taxCaseById('non-taxable-outside-exchange')!;
    expect(item.subcases.map((s) => s.id)).toEqual([
      'share-capital-contribution',
      'realized-exchange-difference',
      'shareholder-clearing',
      'closing-entry',
      'rounding-difference',
      'other-non-exchange',
      ...CAPITAL_CASES.map((c) => c.id),
      'member-contribution',
    ]);
    expect(requiredTaxFields(item, 'other-non-exchange')).toEqual([
      'tax_subcase',
      'tax_context.reason',
    ]);
    // The other subcases keep their facts.
    expect(requiredTaxFields(item, 'shareholder-clearing')).toEqual([
      'tax_subcase',
    ]);
    expect(item.support).toMatchObject({ posting: true, datev: false });
    expect(item.rate_statuses).toEqual(['not-applicable']);
    expect(item.input_tax_deductions).toEqual(['not-applicable']);
    expect(item.field_hints?.['tax_context.reason']).toContain(
      'Testüberweisung',
    );
  });

  it('rejects VAT, input VAT and a rate at capture', () => {
    const base = deposit();
    expect(() =>
      normalizeTaxFields({ ...base, tax_rate_status: 'known', tax_rate: 19 }),
    ).toThrow();
    expect(() =>
      normalizeTaxFields({ ...base, tax_rate_status: 'known', tax_rate: 0 }),
    ).toThrow();
    expect(() =>
      normalizeTaxFields({ ...base, input_tax_deduction: 'deductible' }),
    ).toThrow();
    expect(() =>
      normalizeTaxFields({ ...base, input_tax_deduction: 'not-deductible' }),
    ).toThrow();
    expect(() =>
      normalizeTaxFields({ ...base, tax_context: { reason: 42 } }),
    ).toThrow();
    const fields = normalizeTaxFields(base, {}, '2026-11-05');
    expect(fields.tax_context).toEqual({ reason: REASON });
    expect(fields.tax_rule_version).toBe(TAX_RULE_VERSION);
  });

  it('passes the posting and UStVA gates for income and expense', () => {
    expect(codes(deposit(), 'posting')).toEqual([]);
    expect(codes(deposit(), 'ustva')).toEqual([]);
    for (const income of OTHER_NON_EXCHANGE_INCOME_SKR04)
      for (const counterpart of ['1800', '1360', '1460', '70001'])
        expect(
          codes(
            deposit({
              coa_number: counterpart,
              counter_coa_number: income,
            }),
            'posting',
          ),
        ).toEqual([]);
    for (const expense of OTHER_NON_EXCHANGE_EXPENSE_SKR04)
      expect(
        codes(
          deposit({ coa_number: expense, counter_coa_number: '1800' }),
          'posting',
        ),
      ).toEqual([]);
    // A documented reversal of the deposit.
    expect(
      codes(deposit({ amount: -1600, reversal_of: ID }), 'posting'),
    ).toEqual([]);
  });

  it('blocks DATEV export like the other subcases of the case', () => {
    expect(codes(deposit(), 'datev')).toContain('datev_tax_case_unsupported');
    const row = deposit();
    const mapping = datevTaxMapping({
      ...row,
      booking_date: row.booking_date!,
    });
    expect(mapping.supported).toBe(false);
    expect(mapping.key).toBeNull();
  });

  it.each([
    ['a missing reason', { tax_context: {} }, 'tax_context_required'],
    [
      'an empty reason',
      { tax_context: { reason: '   ' } },
      'invalid_tax_context_field',
    ],
    [
      'a reason without substance',
      { tax_context: { reason: 'Test' } },
      'other_non_exchange_reason_too_short',
    ],
    [
      'a revenue account',
      { counter_coa_number: '4400' },
      'invalid_other_non_exchange',
    ],
    [
      'a tax-free revenue account',
      { counter_coa_number: '4100' },
      'invalid_other_non_exchange',
    ],
    [
      'taxable other income',
      { counter_coa_number: '4836' },
      'invalid_other_non_exchange',
    ],
    [
      'a sale of fixed assets',
      { counter_coa_number: '4845' },
      'invalid_other_non_exchange',
    ],
    [
      'interest income',
      { counter_coa_number: '7100' },
      'invalid_other_non_exchange',
    ],
    [
      'a purchase expense account',
      { coa_number: '6810', counter_coa_number: '1800' },
      'invalid_other_non_exchange',
    ],
    [
      'the income account debited',
      { coa_number: '4830', counter_coa_number: '1800' },
      'invalid_other_non_exchange',
    ],
    [
      'the exchange difference account',
      { counter_coa_number: '4840' },
      'invalid_other_non_exchange',
    ],
    [
      'a payables counterpart',
      { coa_number: '3300' },
      'invalid_other_non_exchange',
    ],
    ['SKR03', { coa_framework: '03' }, 'invalid_other_non_exchange'],
    ['a foreign currency', { currency: 'USD' }, 'invalid_other_non_exchange'],
    [
      'the payment role',
      { posting_kind: 'payment' },
      'invalid_other_non_exchange',
    ],
    [
      'the import role',
      { posting_kind: 'import' },
      'invalid_other_non_exchange',
    ],
    ['a tax amount', { tax_amount: 300 }, 'unexpected_tax_without_rate'],
    [
      'a negative amount without reversal',
      { amount: -1600 },
      'other_non_exchange_reversal_reference_required',
    ],
    [
      'a zero amount',
      { amount: 0 },
      'other_non_exchange_reversal_reference_required',
    ],
  ] as const)('blocks %s', (_name, overrides, code) => {
    expect(
      codes(deposit(overrides as Partial<UstvaInput>), 'posting'),
    ).toContain(code);
  });

  it('requires the reason at write time', () => {
    const fields = (context: Record<string, unknown>) =>
      normalizeTaxFields({ ...deposit(), tax_context: context });
    expect(missingReasonIssue(fields({}))?.code).toBe(
      'other_non_exchange_reason_required',
    );
    expect(missingReasonIssue(fields({ reason: 'kurz' }))?.code).toBe(
      'other_non_exchange_reason_required',
    );
    expect(missingReasonIssue(fields({ reason: REASON }))).toBeNull();
    // Other subcases are not affected.
    expect(
      missingReasonIssue(
        normalizeTaxFields({
          ...deposit(),
          tax_subcase: 'shareholder-clearing',
          tax_context: {},
        }),
      ),
    ).toBeNull();
  });

  it('adds no UStVA or ZM figure and no blocker, as draft and as posted', () => {
    for (const status of ['draft', 'posted']) {
      const sums = aggregateUstva(
        [deposit({ status })],
        '2026-11',
        'soll',
        'tenant-test',
      );
      for (const field of USTVA_MONEY_FIELDS) expect(sums[field]).toBe(0);
      expect(sums.booking_count).toBe(0);
      expect(sums.draft_ids).toEqual([]);
      expect(sums.blocking_issues).toEqual([]);
      const zm = zmReport(sums);
      expect(zm.lines).toEqual([]);
      expect(zm.blocking_issues).toEqual([]);
    }
  });

  it('still blocks the UStVA when the facts are malformed', () => {
    const sums = aggregateUstva(
      [deposit({ counter_coa_number: '4400' })],
      '2026-11',
      'soll',
      'tenant-test',
    );
    expect(sums.blocking_issues.map((issue) => issue.reason)).toContain(
      'invalid_other_non_exchange',
    );
    const missing = aggregateUstva(
      [deposit({ tax_context: {} })],
      '2026-11',
      'soll',
      'tenant-test',
    );
    expect(missing.blocking_issues.map((issue) => issue.reason)).toContain(
      'tax_context_required',
    );
  });
});
