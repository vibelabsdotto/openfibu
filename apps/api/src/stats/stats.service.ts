import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { toEur } from '../money';
import { tenantId } from '../common/tenant';
import { BilanzService } from '../bilanz/bilanz.service';
import { DatabaseService } from '../database/database.service';
import { workflowRecordFilter } from '../common/workflow-removal';

export interface StatsShape {
  bookings: number;
  openBookings: number;
  invoicesOpen: number;
  revenueYtd: number;
  skipped_foreign: number;
  revenueYtd_eur: string;
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
};

/**
 * Dashboard-Kennzahlen (CONTRACT §4 `GET /v1/stats`) via raw SQL.
 * Assumed pg tables: bookings(id, type, parent_booking_id, booking_date,
 * amount), invoices(id, status, issue_date, gross_total).
 */
@Injectable()
export class StatsService {
  constructor(private readonly database: DatabaseService) {}

  private get db(): DatabaseService['db'] {
    return this.database.db;
  }

  async stats(): Promise<StatsShape> {
    const tid = tenantId();
    const bookingsRes = await this.db.execute(
      sql`select count(*)::int as c from bookings where tenant_id = ${tid}
        and ${workflowRecordFilter('booking', sql`bookings.id`)}`,
    );
    const openRes = await this.db.execute(
      sql`select count(*)::int as c from bookings b
        where b.tenant_id = ${tid} and b.type = 'bank'
        and ${workflowRecordFilter('booking', sql`b.id`)}
        and not exists (select 1 from bookings k where k.parent_booking_id = b.id and k.tenant_id = ${tid} and k.status in ('posted', 'reversed'))`,
    );
    const invoicesRes = await this.db.execute(
      sql`select count(*)::int as c from invoices where tenant_id = ${tid} and document_type = 'invoice' and status in ('final', 'sent', 'partial', 'overdue')`,
    );
    const dates = await this.db.execute<{ from_date: string; to_date: string }>(
      sql`select to_char(date_trunc('year', current_date), 'YYYY-MM-DD') as from_date,
        to_char(current_date, 'YYYY-MM-DD') as to_date`,
    );
    const { from_date, to_date } = dates.rows[0];
    const income = await new BilanzService(this.database).incomeStatement(
      from_date,
      to_date,
    );
    const bookings = num(bookingsRes.rows[0]?.c);
    const openBookings = num(openRes.rows[0]?.c);
    const invoicesOpen = num(invoicesRes.rows[0]?.c);
    const revenueYtd = income.erloese.total;
    return {
      bookings,
      openBookings,
      invoicesOpen,
      revenueYtd,
      skipped_foreign: income.skipped_foreign,
      revenueYtd_eur: toEur(revenueYtd),
    };
  }
}
