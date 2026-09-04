import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { aggregateUstva, type UstvaSums } from '../common/tax';
import { tenantId } from '../common/tenant';

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

interface PreviewRow {
  id: string;
  posting_kind: string;
  tax_category: string;
  amount: number;
  tax_amount: number;
  tax_rate_pct: number;
}

/**
 * UStVA-Arbeitsnachweis (P0-06/Z-35/Z-38): aggregiert festgeschriebene
 * Buchungen je Kalendermonat nach Kennziffern (BMF 2026). Reine
 * Lese-/Rechenfunktion — die Abgabe selbst läuft über ELSTER/StB;
 * `snapshot_hash` bindet den Nachweis an den Datenstand.
 */
@Injectable()
export class UstvaService {
  private readonly logger = new Logger(UstvaService.name);

  constructor(private readonly databaseService: DatabaseService) {}

  async preview(month: string, method: string): Promise<UstvaSums> {
    if (!MONTH_RE.test(month)) {
      throw new BadRequestException({ error: 'bad_period' });
    }
    const m: 'soll' | 'ist' = method === 'ist' ? 'ist' : 'soll';
    const tid = tenantId();
    const res = await this.databaseService.db.execute(
      sql`select id, posting_kind, tax_category, amount, tax_amount,
          coalesce(tax_rate, '0') as tax_rate
        from bookings
        where tenant_id = ${tid} and status = 'posted'
          and coalesce(tax_date, booking_date) >= (${month} || '-01')::date
          and coalesce(tax_date, booking_date) < ((${month} || '-01')::date + interval '1 month')::date`,
    );
    const rows = res.rows.map((r) => ({
      id: String(r.id),
      posting_kind: String(r.posting_kind ?? 'manual'),
      tax_category: String(r.tax_category ?? 'domestic-standard'),
      amount: Number(r.amount ?? 0),
      tax_amount: Number(r.tax_amount ?? 0),
      tax_rate_pct: Math.round(Number(r.tax_rate ?? 0)),
    })) as PreviewRow[];
    const sums = aggregateUstva(rows, month, m);
    this.logger.debug(
      `ustva preview ${month} (${m}): ${sums.booking_count} bookings, kz83=${sums.kz83_balance}`,
    );
    return sums;
  }
}
