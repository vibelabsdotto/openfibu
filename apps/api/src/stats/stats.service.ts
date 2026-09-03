import { Inject, Injectable, Optional } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { toEur } from '../money';

const DB_TOKEN: unknown = (() => {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('../database/database.service').DatabaseService;
  } catch {
    return 'DatabaseService';
  }
})();

export interface StatsShape {
  bookings: number;
  openBookings: number;
  invoicesOpen: number;
  revenueYtd: number;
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
  constructor(
    @Optional() @Inject(DB_TOKEN as never) private readonly database?: { db: any },
  ) {}

  private get db(): any {
    const d = this.database as any;
    return d?.db ?? d;
  }

  async stats(): Promise<StatsShape> {
    const bookingsRes = await (this.db as any).execute(
      sql`select count(*)::int as c from bookings`,
    );
    const openRes = await (this.db as any).execute(
      sql`select count(*)::int as c from bookings b
        where b.type = 'bank'
        and not exists (select 1 from bookings k where k.parent_booking_id = b.id)`,
    );
    const invoicesRes = await (this.db as any).execute(
      sql`select count(*)::int as c from invoices where status in ('sent', 'partial')`,
    );
    const revenueRes = await (this.db as any).execute(
      sql`select coalesce(sum(amount), 0)::bigint as s from bookings
        where type = 'entry' and amount > 0
        and booking_date >= date_trunc('year', current_date)::date`,
    );
    const bookings = num(bookingsRes.rows[0]?.c);
    const openBookings = num(openRes.rows[0]?.c);
    const invoicesOpen = num(invoicesRes.rows[0]?.c);
    const revenueYtd = num(revenueRes.rows[0]?.s);
    return {
      bookings,
      openBookings,
      invoicesOpen,
      revenueYtd,
      revenueYtd_eur: toEur(revenueYtd),
    };
  }
}
