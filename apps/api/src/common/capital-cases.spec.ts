import { offeredCases } from './capital-cases';
import { TAX_CASES, taxCaseIssues, type TaxCaseRow } from './tax-cases';

const row = (
  subcase: string | null,
  debit: string,
  credit: string,
  values: Partial<TaxCaseRow> = {},
): TaxCaseRow => ({
  type: 'entry',
  posting_kind: 'manual',
  currency: 'EUR',
  amount: 10000,
  tax_amount: 0,
  booking_date: '2026-05-01',
  tax_category: 'non-taxable-outside-exchange',
  tax_subcase: subcase,
  tax_rate_status: 'not-applicable',
  tax_rate: null,
  input_tax_deduction: 'not-applicable',
  input_tax_deduction_percent: null,
  input_tax_deduction_basis: null,
  input_tax_deduction_reason: null,
  tax_context: {},
  tax_model_version: 'datev-v1',
  tax_rule_version: 'datev-v1-2026.1',
  coa_framework: '04',
  coa_number: debit,
  counter_coa_framework: '04',
  counter_coa_number: credit,
  ...values,
});
const codes = (r: TaxCaseRow) => taxCaseIssues(r, 'posting').map((i) => i.code);

it.each([
  ['partner-contribution', '1800', '2181', '2900'],
  ['partner-withdrawal', '2100', '1800', '4400'],
  ['partner-withdrawal', '2501', '1800', '6300'],
  ['limited-partner-contribution', '1800', '2050', '2010'],
  ['capital-reserve-contribution', '1800', '2920', '2930'],
  ['cooperative-share', '1800', '2901', '2900'],
  ['endowment', '1800', '2041', '4091'],
  ['profit-appropriation', '7800', '2010', '1800'],
  ['profit-appropriation', '2970', '3519', '1800'],
])('%s allows %s an %s but not %s', (subcase, debit, credit, wrong) => {
  expect(codes(row(subcase, debit, credit))).toEqual([]);
  expect(codes(row(subcase, debit, wrong))).toEqual([
    'invalid_capital_booking',
  ]);
});

it('pays the loan of a partner without a tax case, but not a withdrawal', () => {
  const payment = { tax_category: null, posting_kind: 'payment' };
  expect(codes(row(null, '2020', '1800', payment))).toEqual([]);
  expect(codes(row(null, '1800', '2071', payment))).toEqual([]);
  expect(codes(row(null, '2100', '1800', payment))).toEqual([
    'payment_balance_pair_required',
  ]);
});

it('keeps the remuneration of a partner apart from wages', () => {
  const pay = { tax_category: 'non-taxable-payroll' };
  expect(codes(row('partner-remuneration', '6028', '2010', pay))).toEqual([]);
  expect(codes(row('partner-remuneration', '6020', '2010', pay))).toEqual([
    'invalid_payroll_accrual',
  ]);
  expect(codes(row('payroll-accrual', '6028', '3720', pay))).toEqual([
    'invalid_payroll_accrual',
  ]);
});

it('offers what fits the legal form and nothing new without a profile', () => {
  const ids = (profile: Parameters<typeof offeredCases>[1]) =>
    offeredCases(TAX_CASES, profile).flatMap((c) =>
      c.offered
        ? [c.id, ...c.subcases.filter((s) => s.offered).map((s) => s.id)]
        : [],
    );
  const gmbh = ids({
    capital: 'share_capital',
    private_accounts: false,
    charitable: false,
  });
  expect(gmbh).toContain('share-capital-contribution');
  expect(gmbh).not.toContain('partner-withdrawal');
  expect(gmbh).not.toContain('member-contribution');
  expect(
    ids({
      capital: 'share_capital',
      private_accounts: false,
      charitable: true,
    }),
  ).toContain('member-contribution');
  expect(gmbh).not.toContain('deemed-goods-withdrawal');
  const kg = ids({
    capital: 'limited_partners',
    private_accounts: true,
    charitable: false,
  });
  expect(kg).toEqual(
    expect.arrayContaining([
      'limited-partner-contribution',
      'partner-remuneration',
      'deemed-goods-withdrawal',
    ]),
  );
  expect(kg).not.toContain('share-capital-contribution');
  const none = ids(null);
  expect(none).toContain('share-capital-contribution');
  expect(none).toContain('deemed-goods-withdrawal');
  expect(none).not.toContain('partner-contribution');
});
