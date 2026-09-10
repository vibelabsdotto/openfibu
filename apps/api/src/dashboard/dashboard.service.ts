import { Injectable } from '@nestjs/common';
import { toEur } from '../money';
import { DatabaseService } from '../database/database.service';
import { BilanzService } from '../bilanz/bilanz.service';
import { currentTenant, tenantId } from '../common/tenant';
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

/** EUR journal P&L summary. It is neither cashflow nor an approved annual account. */
@Injectable()
export class DashboardService {
  constructor(private readonly database: DatabaseService) {}

  async getDashboard(
    year: number,
    accountId?: string,
  ): Promise<{
    year: number;
    report_scope: 'journal-pnl-eur';
    annual_accounts: false;
    skipped_foreign: number;
    monthly: DashboardMonth[];
    totals: DashboardTotals;
    monthly_services: MonthlyReport;
    blocking_issues: MonthlyReportIssue[];
  }> {
    const { movements, skipped_foreign } = await new BilanzService(
      this.database,
    ).pnlMovements(`${year}-01-01`, `${year}-12-31`, accountId);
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
    const monthlyServices = await readMonthlyTaxReport(
      this.database.db,
      { tenant_id: tenantId(), actor: currentTenant().email },
      `${year}-01-01`,
      `${year}-12-31`,
      'soll',
    );
    return {
      year,
      report_scope: 'journal-pnl-eur',
      annual_accounts: false,
      skipped_foreign,
      monthly_services: monthlyServices,
      blocking_issues: monthlyServices.blocking_issues,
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
}
