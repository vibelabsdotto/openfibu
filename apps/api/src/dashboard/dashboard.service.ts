import { Injectable, NotFoundException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { toEur } from '../money';
import { DatabaseService } from '../database/database.service';
import { BilanzService } from '../bilanz/bilanz.service';
import { currentTenant, tenantId } from '../common/tenant';
import { workflowRecordFilter } from '../common/workflow-removal';
import { readDashboardWorklist, type DashboardWorklist } from './worklist';
import {
  readMonthlyTaxReport,
  type MonthlyReport,
  type MonthlyReportIssue,
} from '../invoices/monthly-services/reporting';

export const MONTH_LABELS_DE = [
  'Jan',
  'Feb',
  'Mär',
  'Apr',
  'Mai',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Okt',
  'Nov',
  'Dez',
] as const;

export interface DashboardMonth {
  year_month: string;
  label: string;
  income: number;
  income_eur: string;
  private: number;
  private_eur: string;
  expense: number;
  expense_eur: string;
}

export interface DashboardTotals {
  income: number;
  income_eur: string;
  private: number;
  private_eur: string;
  expense: number;
  expense_eur: string;
  balance: number;
  balance_eur: string;
}

interface MonthRow {
  ym: string;
  income: string | number | null;
  private: string | number | null;
  expense: string | number | null;
}

const num = (v: string | number | null | undefined): number => {
  const n = Number(v ?? 0);
  if (!Number.isSafeInteger(n)) throw new RangeError('unsafe_money_amount');
  return n;
};

/** Separate EUR cashflow and journal P&L views, never annual accounts. */
@Injectable()
export class DashboardService {
  constructor(private readonly database: DatabaseService) {}

  worklist(): Promise<DashboardWorklist> {
    return readDashboardWorklist(this.database);
  }

  async getDashboard(
    year: number,
    accountId?: string,
    basis: 'bank' | 'journal' = 'journal',
    includeDrafts = false,
  ): Promise<{
    year: number;
    report_scope:
      'journal-pnl-eur' | 'journal-pnl-preview-eur' | 'bank-cashflow-eur';
    annual_accounts: false;
    includes_drafts: boolean;
    draft_count: number;
    draft_issues: Array<{ booking_id: string; reason: string }>;
    transaction_count: number;
    skipped_foreign: number;
    monthly: DashboardMonth[];
    totals: DashboardTotals;
    monthly_services: MonthlyReport | null;
    blocking_issues: MonthlyReportIssue[];
  }> {
    const from = `${year}-01-01`;
    const to = `${year}-12-31`;
    const includesDrafts = basis === 'journal' && includeDrafts;
    const summary =
      basis === 'bank'
        ? await this.bankMovements(from, to, accountId)
        : await new BilanzService(this.database).pnlMovements(
            from,
            to,
            accountId,
            includesDrafts,
          );
    const { movements, skipped_foreign } = summary;
    const grouped = new Map<string, MonthRow>();
    for (const movement of movements) {
      const ym = movement.date.slice(0, 7);
      const row = grouped.get(ym) ?? { ym, income: 0, expense: 0, private: 0 };
      row.income = num(num(row.income) + movement.income);
      row.expense = num(num(row.expense) + movement.expense);
      grouped.set(ym, row);
    }
    const rows = [...grouped.values()];
    const byMonth = new Map<string, MonthRow>();
    for (const r of rows) {
      if (r?.ym) byMonth.set(String(r.ym), r);
    }

    const monthly: DashboardMonth[] = [];
    let tIncome = 0;
    let tPrivate = 0;
    let tExpense = 0;
    for (let m = 1; m <= 12; m++) {
      const ym = `${year}-${String(m).padStart(2, '0')}`;
      const row = byMonth.get(ym);
      const income = num(row?.income);
      const privateAmt = num(row?.private);
      const expense = num(row?.expense);
      tIncome = num(tIncome + income);
      tPrivate = num(tPrivate + privateAmt);
      tExpense = num(tExpense + expense);
      monthly.push({
        year_month: ym,
        label: MONTH_LABELS_DE[m - 1],
        income,
        income_eur: toEur(income),
        private: privateAmt,
        private_eur: toEur(privateAmt),
        expense,
        expense_eur: toEur(expense),
      });
    }
    const balance = num(tIncome + tPrivate + tExpense);
    // Supplemental cash and completion status never change journal P&L. The
    // monthly ledger is tenant-wide, even for an account-filtered P&L view.
    const monthlyServices =
      basis === 'bank'
        ? null
        : await readMonthlyTaxReport(
            this.database.db,
            { tenant_id: tenantId(), actor: currentTenant().email },
            from,
            to,
            'soll',
          );
    return {
      year,
      report_scope:
        basis === 'bank'
          ? 'bank-cashflow-eur'
          : includesDrafts
            ? 'journal-pnl-preview-eur'
            : 'journal-pnl-eur',
      annual_accounts: false,
      includes_drafts: includesDrafts,
      draft_count: summary.draft_count,
      draft_issues: summary.draft_issues,
      transaction_count: summary.transaction_count,
      skipped_foreign,
      monthly_services: monthlyServices,
      blocking_issues: monthlyServices?.blocking_issues ?? [],
      monthly,
      totals: {
        income: tIncome,
        income_eur: toEur(tIncome),
        private: tPrivate,
        private_eur: toEur(tPrivate),
        expense: tExpense,
        expense_eur: toEur(tExpense),
        balance,
        balance_eur: toEur(balance),
      },
    };
  }

  private async bankMovements(from: string, to: string, accountId?: string) {
    const tid = tenantId();
    if (accountId) {
      const account = await this.database.db.execute(
        sql`select id from bank_accounts where tenant_id=${tid} and id=${accountId}`,
      );
      if (!account.rows.length)
        throw new NotFoundException({ error: 'bank_account_not_found' });
    }
    // Read each active imported source once, never its journal children. A
    // draft/unallocated bank source still represents an actual bank movement.
    const result = await this.database.db.execute<{
      date: string;
      amount: string;
      currency: string;
    }>(sql`select b.booking_date::text as date, b.amount, b.currency
      from bookings b where b.tenant_id=${tid} and b.type='bank'
        and b.parent_booking_id is null and b.reversal_of is null
        and b.reversed_by is null and b.status<>'reversed'
        and ${workflowRecordFilter('booking', sql`b.id`)}
        and b.booking_date>=${from} and b.booking_date<=${to}
        ${accountId ? sql`and b.bank_account_id=${accountId}` : sql``}
      order by b.booking_date,b.id`);
    const movements: Array<{ date: string; income: number; expense: number }> =
      [];
    let skippedForeign = 0;
    for (const row of result.rows) {
      if (row.currency !== 'EUR') {
        skippedForeign++;
        continue;
      }
      const amount = num(row.amount);
      movements.push({
        date: row.date,
        income: Math.max(amount, 0),
        expense: Math.min(amount, 0),
      });
    }
    return {
      movements,
      skipped_foreign: skippedForeign,
      transaction_count: movements.length,
      draft_count: 0,
      draft_issues: [],
    };
  }
}
