import { sql } from 'drizzle-orm';
import { bookingStatesSql } from '../bookings/booking-states';
import type { DbExecutor } from '../common/audit';
import { tenantId } from '../common/tenant';
import type { FiscalYear } from '../legal-forms/profile';
import { workflowRecordFilter } from '../common/workflow-removal';

/** Everything a frozen closing rests on, up to the last day of the fiscal
 * year. The rows and their order are part of the hash of stored versions, so
 * both queries only ever get additions. Files stay out: versions from before
 * 0080 carry them and are compared through `withoutFiles`. They replace the SQL functions
 * closing_live_sources and closing_capture_sources, which end every year on
 * the 31 December. */
export async function closingLiveSources<T>(
  tx: DbExecutor,
  range: Pick<FiscalYear, 'year' | 'to' | 'part'>,
): Promise<T> {
  const tenant = sql`${tenantId()}::uuid`;
  const until = range.to;
  const result = await tx.execute(sql`SELECT jsonb_build_object(
  'bookings', COALESCE((SELECT jsonb_agg(journal_booking_json(b) ORDER BY b.id) FROM bookings b WHERE b.tenant_id=${tenant} AND b.type='entry' AND b.booking_date<=${until}::date AND b.status IN ('posted','reversed')), '[]'::jsonb),
  'drafts', COALESCE((SELECT jsonb_agg(journal_booking_json(b) ORDER BY b.id) FROM bookings b WHERE b.tenant_id=${tenant} AND b.type='entry' AND b.booking_date<=${until}::date AND b.status='draft' AND ${workflowRecordFilter('booking', sql`b.id`)}), '[]'::jsonb),
  'accounts', COALESCE((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM chart_of_accounts c WHERE c.tenant_id=${tenant}), '[]'::jsonb),
  'assets', COALESCE((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM assets a WHERE a.tenant_id=${tenant} AND a.acquired_at<=${until}::date), '[]'::jsonb),
  'depreciations', COALESCE((SELECT jsonb_agg(to_jsonb(d) ORDER BY d.asset_id,d.year,d.part) FROM asset_depreciations d JOIN assets a ON a.tenant_id=d.tenant_id AND a.id=d.asset_id WHERE d.tenant_id=${tenant} AND (d.year<${range.year} OR (d.year=${range.year} AND d.part<=${range.part ?? 0})) AND a.acquired_at<=${until}::date), '[]'::jsonb),
  'asset_categories', COALESCE((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM asset_categories c WHERE EXISTS(SELECT 1 FROM assets a WHERE a.tenant_id=${tenant} AND a.category_id=c.id AND a.acquired_at<=${until}::date)), '[]'::jsonb),
  'document_links', COALESCE((SELECT jsonb_agg(to_jsonb(d) ORDER BY d.booking_id,d.document_id) FROM booking_documents d JOIN bookings b ON b.tenant_id=d.tenant_id AND b.id=d.booking_id WHERE d.tenant_id=${tenant} AND b.type='entry' AND b.booking_date<=${until}::date AND b.status IN ('posted','reversed')), '[]'::jsonb),
  'documents', COALESCE((SELECT jsonb_agg(to_jsonb(d)-'path' ORDER BY d.id) FROM documents d WHERE d.tenant_id=${tenant} AND EXISTS(SELECT 1 FROM booking_documents bd JOIN bookings b ON b.tenant_id=bd.tenant_id AND b.id=bd.booking_id WHERE bd.tenant_id=${tenant} AND bd.document_id=d.id AND b.type='entry' AND b.booking_date<=${until}::date AND b.status IN ('posted','reversed'))), '[]'::jsonb),
 'asset_disposals', COALESCE((SELECT jsonb_agg(to_jsonb(d) ORDER BY d.id) FROM asset_disposals d WHERE d.tenant_id=${tenant} AND d.disposed_at<=${until}::date),'[]'::jsonb),
 'invoices', COALESCE((SELECT jsonb_agg(to_jsonb(i)-ARRAY['finalized_pdf_b64','finalized_xml'] ORDER BY i.id) FROM invoices i WHERE i.tenant_id=${tenant} AND EXISTS(SELECT 1 FROM bookings b WHERE b.tenant_id=${tenant} AND b.invoice_id=i.id AND b.type='entry' AND b.status IN ('posted','reversed') AND b.booking_date<=${until}::date)),'[]'::jsonb),
 'invoice_items', COALESCE((SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) FROM invoice_items i WHERE i.tenant_id=${tenant} AND EXISTS(SELECT 1 FROM bookings b WHERE b.tenant_id=${tenant} AND b.invoice_id=i.invoice_id AND b.type='entry' AND b.status IN ('posted','reversed') AND b.booking_date<=${until}::date)),'[]'::jsonb),
 'invoice_corrections', COALESCE((SELECT jsonb_agg(to_jsonb(i)-ARRAY['finalized_pdf_b64','finalized_xml'] ORDER BY i.id) FROM invoice_corrections i WHERE i.tenant_id=${tenant} AND EXISTS(SELECT 1 FROM bookings b WHERE b.tenant_id=${tenant} AND b.invoice_correction_id=i.id AND b.type='entry' AND b.status IN ('posted','reversed') AND b.booking_date<=${until}::date)),'[]'::jsonb)
 ) as sources`);
  return (result.rows[0] as { sources: T }).sources;
}

export async function closingCaptureSources<T>(
  tx: DbExecutor,
  until: string,
): Promise<T> {
  const tenant = sql`${tenantId()}::uuid`;
  const result = await tx.execute(sql`WITH RECURSIVE relevant AS MATERIALIZED (
    SELECT b.* FROM bookings b
    LEFT JOIN LATERAL (SELECT a.after->>'booking_date' AS business_date FROM audit_events a
      WHERE a.tenant_id=b.tenant_id AND a.entity_id=b.id AND a.action='booking.db.insert'
      ORDER BY a.occurred_at,a.id LIMIT 1) cap ON true
    WHERE b.tenant_id=${tenant} AND ${workflowRecordFilter('booking', sql`b.id`)} AND (COALESCE(cap.business_date,b.booking_date::text)<=${until}::text
      OR (b.type='entry' AND b.booking_date<=${until}::date AND b.status IN ('draft','posted','reversed')))
  ), allocation_family AS (
    SELECT e.id,e.reversed_by FROM bookings e WHERE e.tenant_id=${tenant} AND ${workflowRecordFilter('booking', sql`e.id`)} AND e.parent_booking_id IN (SELECT id FROM relevant WHERE type='bank')
    UNION
    SELECT r.id,r.reversed_by FROM bookings r JOIN allocation_family f ON r.id=f.reversed_by WHERE r.tenant_id=${tenant}
  ), states AS MATERIALIZED (
    SELECT * FROM ${bookingStatesSql(tenantId(), sql`SELECT id FROM relevant`, until)} s
  )
  SELECT jsonb_build_object(
    'lifecycle_version','bank-source-v2',
    'bank_accounts',COALESCE((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM bank_accounts a WHERE a.tenant_id=${tenant}),'[]'::jsonb),
    'allocation_inputs',COALESCE((SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM bookings e WHERE e.tenant_id=${tenant} AND
      e.id IN (SELECT id FROM allocation_family)),'[]'::jsonb),
    'bank_lifecycles',COALESCE((SELECT jsonb_agg(jsonb_build_object('booking_id',l.id,'allocation_status',l.allocation_status,'journal_status',l.journal_status) ORDER BY l.id)
      FROM states l WHERE l.allocation_status IS NOT NULL),'[]'::jsonb),
    'bookings',COALESCE((SELECT jsonb_agg(journal_booking_json(b) ORDER BY b.id) FROM relevant b),'[]'::jsonb),
    'policies',COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.created_at,p.id) FROM booking_capture_policies p WHERE p.tenant_id=${tenant}),'[]'::jsonb),
    'reviews',COALESCE((SELECT jsonb_agg(to_jsonb(e)-'content_base64' ORDER BY e.reviewed_at,e.id)
      FROM booking_evidence e WHERE e.tenant_id=${tenant} AND e.booking_id IN (SELECT id FROM relevant)),'[]'::jsonb),
    'approval_blocking_ids',COALESCE((SELECT jsonb_agg(b.id ORDER BY b.id) FROM relevant b JOIN states s ON s.id=b.id
      WHERE (b.type='entry' AND b.status IN ('draft')) OR s.evidence_status='missing' OR s.journal_status<>'posted'),'[]'::jsonb)) as capture`);
  return (result.rows[0] as { capture: T }).capture;
}

/** Entries created from the proposals of a closing, found by their number. */
export async function closingEntries(tx: DbExecutor, prefix: string) {
  const { rows } = await tx.execute(
    sql`select b.id, b.status, b.amount, b.document_number,
        d.number as debit, c.number as credit from bookings b
      left join chart_of_accounts d on d.tenant_id=b.tenant_id and d.id=b.coa_id
      left join chart_of_accounts c on c.tenant_id=b.tenant_id and c.id=b.counter_coa_id
      where b.tenant_id=${tenantId()} and b.type='entry' and b.reversal_of is null
        and b.status in ('draft','posted') and b.document_number like ${`${prefix}%`}
        and (b.status='posted' or ${workflowRecordFilter('booking', sql`b.id`)})
      order by (b.status='draft'), b.created_at, b.id`,
  );
  return (rows as Array<Record<string, unknown>>).map((b) => ({
    id: String(b.id),
    status: String(b.status),
    amount: Number(b.amount),
    debit: String(b.debit),
    credit: String(b.credit),
    document_number: String(b.document_number),
  }));
}
