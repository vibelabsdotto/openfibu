import { BadRequestException, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { aggregateUstva, type UstvaInput, type UstvaSums } from '../common/tax';
import { currentTenant, tenantId } from '../common/tenant';
import {
  readMonthlyTaxReport,
  monthlyMoneySum,
  monthlyReportHash,
} from '../invoices/monthly-services/reporting';
import {
  capitalOriginalValid,
  type CapitalClassification,
} from '../bookings/capital-classification';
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
        select b.id, b.type, b.coa_id, b.counter_coa_id,
          debit.framework as coa_framework, debit.number as coa_number,
          credit.framework as counter_coa_framework, credit.number as counter_coa_number,
          b.posting_kind, b.tax_category, b.amount, b.tax_amount,
          b.tax_rate, b.currency, b.reversal_of, b.booking_date, b.tax_date, b.status,
          b.invoice_id, b.invoice_payment_id, b.invoice_correction_id, b.invoice_refund_id, b.monthly_service_event_id,
          to_jsonb(cc)::text as classification_json, capital_classification_valid(cc)::text as classification_valid, cd.path as classification_path, ce.document_sha256 as classification_sha256, ce.document_bytes as classification_bytes,
          d.direction as import_direction, i.seller_snapshot->>'tax_method' as invoice_tax_method
        from bookings b left join import_directions d on d.id = b.id
        left join booking_capital_classifications cc on cc.tenant_id=b.tenant_id and cc.booking_id=b.id
        left join booking_evidence ce on ce.tenant_id=cc.tenant_id and ce.id=cc.evidence_id
        left join documents cd on cd.tenant_id=cc.tenant_id and cd.id=cc.document_id
        left join chart_of_accounts debit on debit.tenant_id=b.tenant_id and debit.id=b.coa_id
        left join chart_of_accounts credit on credit.tenant_id=b.tenant_id and credit.id=b.counter_coa_id
        left join invoices i on i.tenant_id = b.tenant_id and i.id = b.invoice_id
          and b.posting_kind like 'invoice-%'
        where b.tenant_id = ${tid} and (b.type = 'entry' or b.tax_category = 'non-taxable-capital') and b.status in ('posted', 'reversed')
          and coalesce(b.tax_date, b.booking_date) >= ${from}::date
          and coalesce(b.tax_date, b.booking_date) < (${from}::date + ${length} * interval '1 month')::date
        order by b.id`,
    );
    const rows: UstvaInput[] = result.rows.map((r) => ({
      id: String(r.id),
      type: r.type == null ? undefined : String(r.type),
      coa_id: r.coa_id == null ? null : String(r.coa_id),
      counter_coa_id:
        r.counter_coa_id == null ? null : String(r.counter_coa_id),
      coa_framework: r.coa_framework == null ? null : String(r.coa_framework),
      coa_number: r.coa_number == null ? null : String(r.coa_number),
      counter_coa_framework:
        r.counter_coa_framework == null
          ? null
          : String(r.counter_coa_framework),
      counter_coa_number:
        r.counter_coa_number == null ? null : String(r.counter_coa_number),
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
      ...(r.monthly_service_event_id == null
        ? {}
        : { monthly_service_event_id: String(r.monthly_service_event_id) }),
    }));
    for (const [index, raw] of result.rows.entries()) {
      if (!raw.classification_json) continue;
      rows[index].capital_classification = {
        decision: JSON.parse(
          String(raw.classification_json),
        ) as CapitalClassification,
        valid:
          raw.classification_valid === 'true' &&
          (await capitalOriginalValid(
            {
              path: String(raw.classification_path ?? ''),
              document_sha256: String(raw.classification_sha256 ?? ''),
              document_bytes: Number(raw.classification_bytes),
            },
            tid,
          )),
      };
    }
    const adjusted = await attachInvoiceAdjustmentSources(
      this.databaseService.db,
      rows,
      tid,
    );
    const resultTotals = aggregateUstva(
      await attachTaxCaseEvidence(this.databaseService.db, adjusted, tid),
      period,
      method,
      tid,
    );
    const to = new Date(Date.UTC(2026, month - 1 + length, 0))
      .toISOString()
      .slice(0, 10);
    const monthly = await readMonthlyTaxReport(
      this.databaseService.db,
      { tenant_id: tid, actor: currentTenant().email },
      from,
      to,
      method,
      { unsupportedAsBlocker: true },
    );
    // Preserve legacy fingerprints for tenants with no monthly contract.
    if (!monthly.sources.length) return resultTotals;
    resultTotals.kz81_basis_19 = monthlyMoneySum(
      resultTotals.kz81_basis_19,
      monthly.kz81_basis_19,
    );
    resultTotals.kz81_tax_19 = monthlyMoneySum(
      resultTotals.kz81_tax_19,
      monthly.kz81_tax_19,
    );
    resultTotals.kz83_balance = monthlyMoneySum(
      resultTotals.kz83_balance,
      monthly.kz81_tax_19,
    );
    resultTotals.monthly_services = monthly;
    resultTotals.blocking_issues.push(
      ...monthly.blocking_issues.map((issue) => ({
        ...issue,
        id: issue.item_id ?? issue.invoice_id,
      })),
    );
    resultTotals.warn.push(
      ...new Set(monthly.blocking_issues.map((issue) => issue.reason)),
    );
    resultTotals.mapping_version += '+monthly-v2';
    resultTotals.snapshot_hash = monthlyReportHash({
      journal_snapshot_hash: resultTotals.snapshot_hash,
      monthly_services: monthly,
    });
    return resultTotals;
  }
}
