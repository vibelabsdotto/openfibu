import { aggregateUstva, type UstvaInput } from './tax';
import { TAX_RULE_VERSION, taxCaseIssues } from './tax-cases';

/** Year-end entries: no money, no supply, only the released account pairs. */
const entry = (
  debit: string,
  credit: string,
  overrides: Partial<UstvaInput> = {},
): UstvaInput => ({
  id: '55555555-5555-4555-8555-555555555556',
  type: 'entry',
  posting_kind: 'manual',
  amount: 19_390_000,
  tax_amount: 0,
  currency: 'EUR',
  booking_date: '2026-12-31',
  tax_date: null,
  reversal_of: null,
  status: 'posted',
  tax_category: 'non-taxable-outside-exchange',
  tax_subcase: 'closing-entry',
  tax_rate_status: 'not-applicable',
  tax_rate: null,
  input_tax_deduction: 'not-applicable',
  input_tax_deduction_percent: null,
  input_tax_deduction_basis: null,
  input_tax_deduction_reason: null,
  tax_context: {},
  tax_model_version: 'datev-v1',
  tax_rule_version: TAX_RULE_VERSION,
  coa_framework: '04',
  coa_number: debit,
  counter_coa_framework: '04',
  counter_coa_number: credit,
  ...overrides,
});
const codes = (row: UstvaInput) =>
  taxCaseIssues(row, 'posting').map((i) => i.code);

describe('closing entries', () => {
  it.each([
    ['7600', '3040'],
    ['1450', '7600'],
    ['7610', '3035'],
    ['6827', '3095'],
    ['3095', '6827'],
    ['1900', '6430'],
    ['4400', '3900'],
    ['7765', '2930'],
    ['2930', '7735'],
  ])('posts %s to %s without any VAT effect', (debit, credit) => {
    expect(codes(entry(debit, credit))).toEqual([]);
    const sums = aggregateUstva([entry(debit, credit)], '2026-12', 'soll');
    expect(sums.blocking_issues).toEqual([]);
    expect(sums.booking_count).toBe(0);
  });

  it.each([
    ['1800', '4400'],
    ['6827', '1800'],
    ['7600', '1800'],
    ['1200', '4400'],
    ['1900', '4400'],
    ['6827', '70001'],
  ])('does not hide %s to %s from the tax check', (debit, credit) => {
    expect(codes(entry(debit, credit))).toEqual(['invalid_closing_entry']);
  });

  it('needs a reference for a negative amount', () => {
    expect(codes(entry('7600', '3040', { amount: -1 }))).toEqual([
      'closing_entry_reversal_reference_required',
    ]);
  });
});
