import { UnprocessableEntityException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { DbExecutor } from '../common/audit';
import {
  taxCaseIssues,
  type TaxCaseRow,
  type TaxIssue,
} from '../common/tax-cases';

/** The chosen case cannot be booked on these accounts or with this tax. More
 * facts do not help, so neither create nor update stores it. Everything else
 * may stay an unfinished draft and is returned as `draft_issues`. */
const CONTRADICTIONS = new Set([
  'exchange_difference_account_reserved',
  'invalid_capital_booking',
  'invalid_closing_entry',
  'invalid_eu_purchase_margin_scheme',
  'invalid_exchange_difference',
  'invalid_exempt_income',
  'invalid_member_contribution',
  'invalid_non_taxable_capital',
  'invalid_other_non_exchange',
  'invalid_payroll_accrual',
  'invalid_rounding_difference',
  'invalid_shareholder_clearing',
  'payment_balance_pair_required',
  'payment_tax_case_mismatch',
  'tax_amount_inconsistent',
  'tax_case_account_effect_mismatch',
]);

export type DraftRow = TaxCaseRow & {
  coa_id: string | null;
  counter_coa_id: string | null;
};

/** What still keeps this entry out of the books. */
export async function draftIssues(
  tx: DbExecutor,
  tenant: string,
  row: DraftRow,
): Promise<TaxIssue[]> {
  if (row.type !== 'entry' || !['manual', 'payment'].includes(row.posting_kind))
    return [];
  if (!row.coa_id || !row.counter_coa_id)
    return [
      { code: 'accounts_required', message: 'Soll- und Habenkonto fehlen.' },
    ];
  const found = await tx.execute(sql`select id, number, framework
    from chart_of_accounts where tenant_id=${tenant}
      and id in (${row.coa_id}::uuid, ${row.counter_coa_id}::uuid)`);
  const accounts = found.rows as Array<{
    id: string;
    number: string;
    framework: string;
  }>;
  const debit = accounts.find((a) => a.id === row.coa_id);
  const credit = accounts.find((a) => a.id === row.counter_coa_id);
  return taxCaseIssues(
    {
      ...row,
      coa_number: debit?.number,
      coa_framework: debit?.framework,
      counter_coa_number: credit?.number,
      counter_coa_framework: credit?.framework,
    },
    'posting',
  );
}

/** The same check for a new and for a changed entry. */
export async function assertDraftFits(
  tx: DbExecutor,
  tenant: string,
  row: DraftRow,
): Promise<void> {
  // An open rate is a missing fact. The accounts can be judged without it.
  const untaxed =
    row.posting_kind === 'payment' ||
    row.tax_category?.startsWith('non-taxable-');
  const settled: DraftRow = {
    ...row,
    ...(untaxed && row.tax_rate_status === 'unknown'
      ? { tax_rate_status: 'not-applicable' }
      : {}),
    ...(untaxed && row.input_tax_deduction === 'unknown'
      ? { input_tax_deduction: 'not-applicable' }
      : {}),
  };
  const refused = (await draftIssues(tx, tenant, settled)).filter((issue) =>
    CONTRADICTIONS.has(issue.code),
  );
  if (refused.length)
    throw new UnprocessableEntityException({
      error: refused[0].code,
      message: refused[0].message,
      blocking_issues: refused,
    });
}
