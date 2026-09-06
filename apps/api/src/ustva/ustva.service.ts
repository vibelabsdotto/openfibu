import { BadRequestException, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { aggregateUstva, type UstvaInput, type UstvaSums } from '../common/tax';
import { tenantId } from '../common/tenant';
import {
  attachInvoiceAdjustmentSources,
  attachTaxCaseEvidence,
} from './invoice-adjustment-source';

/** Read-only 2026 calculation. A fingerprint is not an archived submission. */
@Injectable()
export class UstvaService {
  constructor(private readonly databaseService: DatabaseService) {}

  async preview(period: string, method: string): Promise<UstvaSums> {
    const match = /^2026-(?:(0[1-9]|1[0-2])|Q([1-4]))$/.exec(period);
    if (!match)
      throw new BadRequestException({
        error: 'bad_period',
        supported_schema: '2026',
      });
    if (method !== 'soll' && method !== 'ist')
      throw new BadRequestException({ error: 'bad_tax_method' });
    const month = match[1] ? Number(match[1]) : (Number(match[2]) - 1) * 3 + 1;
    const from = `2026-${String(month).padStart(2, '0')}-01`;
    const length = match[1] ? 1 : 3;
    const tid = tenantId();
    const result = await this.databaseService.db.execute<
      Record<string, string | number | null>
    >(
      sql`with recursive import_directions as (
          select id, case when amount < 0 then -1 else 1 end as direction
          from bookings where tenant_id = ${tid} and posting_kind = 'import' and reversal_of is null
          union all
          select b.id, d.direction from bookings b join import_directions d on b.reversal_of = d.id
          where b.tenant_id = ${tid} and b.posting_kind = 'import'
        )
        select b.id, b.posting_kind, b.tax_category, b.amount, b.tax_amount,
          b.tax_rate, b.currency, b.reversal_of, b.booking_date, b.tax_date, b.status,
          b.invoice_id, b.invoice_payment_id, b.invoice_correction_id, b.invoice_refund_id,
          d.direction as import_direction, i.seller_snapshot->>'tax_method' as invoice_tax_method
        from bookings b left join import_directions d on d.id = b.id
        left join invoices i on i.tenant_id = b.tenant_id and i.id = b.invoice_id
          and b.posting_kind like 'invoice-%'
        where b.tenant_id = ${tid} and b.type = 'entry' and b.status in ('posted', 'reversed')
          and coalesce(b.tax_date, b.booking_date) >= ${from}::date
          and coalesce(b.tax_date, b.booking_date) < (${from}::date + ${length} * interval '1 month')::date
        order by b.id`,
    );
    const rows: UstvaInput[] = result.rows.map((r) => ({
      id: String(r.id),
      posting_kind: String(r.posting_kind ?? 'manual'),
      tax_category: String(r.tax_category ?? 'exempt-review'),
      amount: Number(r.amount ?? 0),
      tax_amount: Number(r.tax_amount ?? 0),
      tax_rate_pct: Number(r.tax_rate ?? 0),
      currency: String(r.currency ?? 'EUR'),
      import_direction:
        r.import_direction == null ? undefined : Number(r.import_direction),
      reversal_of: r.reversal_of == null ? null : String(r.reversal_of),
      booking_date: String(r.booking_date ?? ''),
      tax_date: r.tax_date == null ? null : String(r.tax_date),
      status: String(r.status ?? ''),
      invoice_id: r.invoice_id == null ? null : String(r.invoice_id),
      invoice_payment_id:
        r.invoice_payment_id == null ? null : String(r.invoice_payment_id),
      invoice_correction_id:
        r.invoice_correction_id == null
          ? null
          : String(r.invoice_correction_id),
      invoice_refund_id:
        r.invoice_refund_id == null ? null : String(r.invoice_refund_id),
      invoice_tax_method:
        r.invoice_tax_method == null ? null : String(r.invoice_tax_method),
    }));
    const adjusted = await attachInvoiceAdjustmentSources(
      this.databaseService.db,
      rows,
      tid,
    );
    return aggregateUstva(
      await attachTaxCaseEvidence(this.databaseService.db, adjusted, tid),
      period,
      method,
      tid,
    );
  }
}
