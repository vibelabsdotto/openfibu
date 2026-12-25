import { sql } from 'drizzle-orm';
import type { DatabaseService } from '../database/database.service';
import { isLiquidAccount } from '../common/account-class';
import { MEMBER_CONTRIBUTION_SKR04 } from '../common/tax-cases';
import { tenantId } from '../common/tenant';
import { workflowRecordFilter } from '../common/workflow-removal';

/** Interim accounts for sales that are not final yet. */
export const INTERIM_ACCOUNTS: ReadonlySet<string> = new Set([
  '10000',
  '4340',
  '4345',
  '4405',
]);

/** SKR04 4000–4799: sales, own use and reductions. Other income
 * (4800 ff.) stays out, in particular the sale of fixed assets (§ 19 Abs. 2
 * Satz 2 UStG). Membership fees, donations and grants are no supply. */
export const isTurnoverAccount = (number: string | null | undefined) =>
  !!number &&
  /^4[0-7]\d{2}$/.test(number) &&
  !INTERIM_ACCOUNTS.has(number) &&
  !(MEMBER_CONTRIBUTION_SKR04 as readonly string[]).includes(number);

export interface CashRow {
  amount: number;
  tax_amount: number;
  posting_kind: string;
  tax_category: string | null;
  import_direction: number | null;
  debit: string | null;
  credit: string | null;
}

/** Turnover by receipts (§ 19 Abs. 2, § 20 UStG), net of tax. Services taxed
 * abroad are not taxable here and do not count. */
export function cashTurnover(
  rows: readonly CashRow[],
  banks: ReadonlySet<string>,
): number {
  const cash = (n: string | null) =>
    n !== null && (banks.has(n) || isLiquidAccount(n));
  let total = 0;
  for (const r of rows) {
    if (r.tax_category === 'eu-b2b-service') continue;
    if (
      r.posting_kind === 'invoice-payment' ||
      r.posting_kind === 'invoice-refund'
    ) {
      total += r.amount - r.tax_amount;
      continue;
    }
    if (r.posting_kind !== 'manual' && r.posting_kind !== 'import') continue;
    const [inflow, outflow] = [cash(r.debit), cash(r.credit)];
    if (inflow === outflow) continue;
    if (!isTurnoverAccount(inflow ? r.credit : r.debit)) continue;
    const amount =
      r.posting_kind === 'import'
        ? r.amount * (r.import_direction ?? 1) - r.tax_amount
        : r.amount;
    total += inflow ? amount : -amount;
  }
  return total;
}

/** Receipts of a calendar year, active drafts included. */
export async function readCashTurnover(
  db: DatabaseService['db'],
  year: number,
): Promise<number> {
  const tenant = tenantId();
  const [rows, banks] = await Promise.all([
    db.execute<Record<string, unknown>>(sql`
      with recursive import_directions as (
        select id, case when amount < 0 then -1 else 1 end as direction
        from bookings where tenant_id = ${tenant} and posting_kind = 'import' and reversal_of is null
        union all
        select b.id, d.direction from bookings b join import_directions d on b.reversal_of = d.id
        where b.tenant_id = ${tenant} and b.posting_kind = 'import'
      )
      select b.amount, b.tax_amount, b.posting_kind, b.tax_category,
        i.direction as import_direction, d.number as debit, c.number as credit
      from bookings b
      left join import_directions i on i.id = b.id
      left join chart_of_accounts d on d.tenant_id = b.tenant_id and d.id = b.coa_id
      left join chart_of_accounts c on c.tenant_id = b.tenant_id and c.id = b.counter_coa_id
      where b.tenant_id = ${tenant} and b.type = 'entry'
        and b.posting_kind in ('manual', 'import', 'invoice-payment', 'invoice-refund')
        and coalesce(b.currency, 'EUR') = 'EUR'
        and (b.status in ('posted', 'reversed')
          or (b.status = 'draft' and ${workflowRecordFilter('booking', sql`b.id`)}))
        and b.booking_date between ${`${year}-01-01`} and ${`${year}-12-31`}`),
    db.execute<{ skr_account: string }>(
      sql`select skr_account from bank_accounts where tenant_id = ${tenant}`,
    ),
  ]);
  return cashTurnover(
    rows.rows.map((r) => ({
      ...(r as unknown as CashRow),
      amount: Number(r.amount),
      tax_amount: Number(r.tax_amount ?? 0),
      import_direction:
        r.import_direction == null ? null : Number(r.import_direction),
    })),
    new Set(banks.rows.map((b) => b.skr_account)),
  );
}
