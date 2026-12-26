import { ledgerFacts } from '../nonprofit/facts';
import { ustvaOfficialForm2026 } from '../ustva/official-form-2026';
import { aggregateUstva, type UstvaInput } from './tax';
import type { DbExecutor } from './audit';
import { TAX_RULE_VERSION, taxCaseIssues } from './tax-cases';
import { runWithTenant } from './tenant';

/** Interest and rent without VAT, § 4 Nr. 8 and Nr. 12 UStG. */
const income = (overrides: Partial<UstvaInput> = {}): UstvaInput => ({
  id: '55555555-5555-4555-8555-555555555555',
  type: 'entry',
  posting_kind: 'manual',
  amount: 17_670_000,
  tax_amount: 0,
  currency: 'EUR',
  booking_date: '2026-11-02',
  tax_date: null,
  reversal_of: null,
  status: 'posted',
  tax_category: 'exempt-sale-without-deduction',
  tax_subcase: 'section-4-nos-8-following',
  tax_rate_status: 'not-applicable',
  tax_rate: null,
  input_tax_deduction: 'not-applicable',
  input_tax_deduction_percent: null,
  input_tax_deduction_basis: null,
  input_tax_deduction_reason: null,
  tax_context: { legal_basis: '§ 4 Nr. 8 UStG' },
  tax_model_version: 'datev-v1',
  tax_rule_version: TAX_RULE_VERSION,
  coa_framework: '04',
  coa_number: '1800',
  counter_coa_framework: '04',
  counter_coa_number: '7100',
  ...overrides,
});
const rent = (overrides: Partial<UstvaInput> = {}) =>
  income({
    id: '66666666-6666-4666-8666-666666666666',
    amount: 5_000_000,
    tax_subcase: 'section-4-no-12',
    tax_context: { legal_basis: '§ 4 Nr. 12 Buchst. a UStG' },
    counter_coa_number: '4860',
    ...overrides,
  });
const codes = (row: UstvaInput) =>
  taxCaseIssues(row, 'posting').map((issue) => issue.code);

describe('exempt-sale-without-deduction', () => {
  it('posts interest, the tax withheld from it, and rent', () => {
    expect(codes(income())).toEqual([]);
    expect(codes(income({ coa_number: '7630' }))).toEqual([]);
    expect(codes(income({ coa_number: '7633' }))).toEqual([]);
    expect(codes(rent())).toEqual([]);
  });

  it('refuses accounts and facts of another case', () => {
    expect(codes(income({ counter_coa_number: '4860' }))).toEqual([
      'invalid_exempt_income',
    ]);
    // Withheld tax belongs to interest, not to rent.
    expect(codes(rent({ coa_number: '7630' }))).toEqual([
      'invalid_exempt_income',
    ]);
    // 7600 corporate tax is no withheld tax.
    expect(codes(income({ coa_number: '7600' }))).toEqual([
      'invalid_exempt_income',
    ]);
    expect(
      codes(rent({ tax_context: { legal_basis: '§ 4 Nr. 8 UStG' } })),
    ).toEqual(['exempt_income_legal_basis_mismatch']);
    expect(codes(income({ amount: -1 }))).toEqual([
      'exempt_income_reversal_reference_required',
    ]);
    expect(
      codes(
        income({
          tax_subcase: 'included-in-total-turnover',
          tax_context: {
            legal_basis: '§ 4 Nr. 14 UStG',
            total_turnover_treatment: 'included',
          },
        }),
      ),
    ).toEqual(['tax_subcase_capture_only']);
  });

  it('reports them in Kz 48 and nothing without them', () => {
    const sums = aggregateUstva(
      [
        income(),
        income({
          id: '77777777-7777-4777-8777-777777777777',
          amount: 6_000_000,
          coa_number: '7630',
        }),
        rent(),
      ],
      '2026-Q4',
      'soll',
    );
    expect(sums.blocking_issues).toEqual([]);
    expect(sums).toMatchObject({
      kz48_exempt_basis: 28_670_000,
      kz48_rent_basis: 5_000_000,
      kz83_balance: 0,
      exempt_review_sum: 0,
    });
    const form = ustvaOfficialForm2026(sums)!;
    expect(form.blocked).toBe(false);
    expect(form.fields.find((f) => f.kz === '48')).toMatchObject({
      line: 23,
      value: '2867',
    });
    expect(form.not_modelled).not.toContain('48');

    const none = aggregateUstva([], '2026-Q4', 'soll');
    expect(none).not.toHaveProperty('kz48_exempt_basis');
    expect(ustvaOfficialForm2026(none)!.not_modelled).toContain('48');
  });

  it('counts withheld tax in the spheres as income and as tax paid', async () => {
    const row = {
      id: 'a',
      booking_date: '2026-12-31',
      status: 'posted',
      posting_kind: 'manual',
      amount: '6000000',
      tax_amount: '0',
      tax_category: 'exempt-sale-without-deduction',
      notes: '',
      document_number: '',
      contact_id: null,
      contact: null,
      category_id: null,
      debit_number: '7630',
      debit_name: 'Kapitalertragsteuer',
      credit_number: '7100',
      credit_name: 'Zinsen',
      revenue_number: null,
      revenue_name: null,
      sphere: 'assets',
      assigned_at: null,
    };
    const results = [{ rows: [row] }, { rows: [] }];
    const exec = {
      execute: () => Promise.resolve(results.shift()),
    } as unknown as DbExecutor;
    const { facts } = await runWithTenant(
      { tenantId: 'test', email: 'test', role: 'owner' },
      () => ledgerFacts(exec, '2026-01-01', '2026-12-31', true),
    );
    expect(
      facts.map((f) => [f.direction, f.account, f.gross, f.second ?? false]),
    ).toEqual([
      ['income', '7100', 6_000_000, false],
      ['expense', '7630', 6_000_000, true],
    ]);
  });
});
