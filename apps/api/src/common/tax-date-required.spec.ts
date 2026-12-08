import {
  missingTaxDateIssue,
  requiredTaxFields,
  TAX_CASES,
  taxCaseIssues,
  type TaxCaseRow,
} from './tax-cases';

const fields = (
  tax_category: string | null,
  tax_subcase: string | null = null,
) => ({
  tax_category,
  tax_subcase,
});

describe('explicit tax date for cases that require one', () => {
  it('blocks both postable reverse-charge cases without a stored date', () => {
    for (const id of ['rc-incoming-eu-service', 'rc-incoming-foreign-service'])
      expect(missingTaxDateIssue(fields(id), null)?.code).toBe(
        'reverse_charge_tax_date_required',
      );
  });

  it('accepts a stored date and never derives one', () => {
    expect(
      missingTaxDateIssue(fields('rc-incoming-eu-service'), '2026-11-30'),
    ).toBeNull();
  });

  it('uses the catalog: every case listing tax_date, nothing else', () => {
    for (const c of TAX_CASES) {
      const required = requiredTaxFields(c, null).includes('tax_date');
      const issue = missingTaxDateIssue(fields(c.id), null);
      expect([c.id, issue !== null]).toEqual([c.id, required]);
      if (issue)
        expect(issue.code).toBe(
          c.id.startsWith('rc-incoming-')
            ? 'reverse_charge_tax_date_required'
            : 'tax_context_required',
        );
    }
    expect(missingTaxDateIssue(fields(null), null)).toBeNull();
    expect(missingTaxDateIssue(fields('domestic-purchase'), null)).toBeNull();
  });

  it('matches the blocker the period gate reports later', () => {
    const row = {
      type: 'entry',
      booking_date: '2026-11-03',
      tax_date: null,
      amount: 1000000,
      tax_amount: 190000,
      currency: 'EUR',
      posting_kind: 'manual',
      tax_category: 'rc-incoming-eu-service',
      tax_subcase: null,
      tax_rate_status: 'known',
      tax_rate: 19,
      input_tax_deduction: 'deductible',
      input_tax_deduction_percent: null,
      input_tax_deduction_basis: null,
      input_tax_deduction_reason: null,
      tax_context: {
        legal_basis: '§ 13b Abs. 1 UStG',
        supplier_country: 'IE',
        tax_country: 'DE',
        reporting_scheme: 'ustva',
      },
      tax_model_version: 'datev-v1',
      tax_rule_version: 'datev-v1-2026.1',
    } as unknown as TaxCaseRow;
    const later = taxCaseIssues(row, 'posting').map((i) => i.code);
    expect(later).toContain('reverse_charge_tax_date_required');
    expect(missingTaxDateIssue(fields(row.tax_category), null)?.code).toBe(
      'reverse_charge_tax_date_required',
    );
    const dated = taxCaseIssues({ ...row, tax_date: '2026-11-03' }, 'posting');
    expect(dated.map((i) => i.code)).not.toContain(
      'reverse_charge_tax_date_required',
    );
  });
});
