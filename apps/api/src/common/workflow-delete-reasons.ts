import { sql, type SQL } from 'drizzle-orm';
import { isAcquisitionSql } from '../assets/acquisition-sql';
import { auditMentions } from '../db/audit-mentions';
import { removableReversalSql } from './reversal-draft';

const MENTIONS = auditMentions(sql`r.before`, sql`r.after`);

/**
 * Set-based form of `va_workflow_delete_reason` for documents, invoices and
 * bookings.
 *
 * Lists need the advisory delete reason of every row. Calling the database
 * function per row scans the tenant's audit history (and, for invoices, builds
 * a JSON image of each header including its archived originals) once per
 * row. These statements evaluate the same conditions, in the same order, for
 * a whole ID set and read each audit and snapshot row once. DELETE itself
 * still decides with `va_workflow_delete_reason` under its write locks.
 *
 * `ids` must yield one uuid column. Result rows: `id uuid, reason text`
 * (`null` = deletable, `not_found` = no such record).
 */
export function workflowDeleteReasonsSql(
  kind: 'document' | 'invoice' | 'booking',
  tenant: string,
  ids: SQL,
): SQL {
  return kind === 'document'
    ? documentDeleteReasons(sql`${tenant}::uuid`, ids)
    : kind === 'invoice'
      ? invoiceDeleteReasons(sql`${tenant}::uuid`, ids)
      : bookingDeleteReasons(sql`${tenant}::uuid`, ids);
}

function removed(t: SQL, kind: string, id: SQL): SQL {
  return sql`exists(select 1 from workflow_removals wr where wr.tenant_id=${t}
    and wr.entity_kind=${kind} and wr.entity_id=${id} and wr.restored_at is null)`;
}

function documentDeleteReasons(t: SQL, ids: SQL): SQL {
  return sql`with req as (select distinct s.id from (${ids}) s(id)),
  recs as (
    select d.id, d.kind, d.path, (exists(select 1 from bank_sources r where r.tenant_id=${t} and r.document_id=d.id)
      or exists(select 1 from booking_documents r where r.tenant_id=${t} and r.document_id=d.id)
      or exists(select 1 from booking_evidence r where r.tenant_id=${t} and r.document_id=d.id)
      or exists(select 1 from booking_capital_classifications r where r.tenant_id=${t} and r.document_id=d.id)
      or exists(select 1 from invoice_attachments r where r.tenant_id=${t} and r.document_id=d.id)
      or exists(select 1 from invoice_corrections r where r.tenant_id=${t} and r.document_id=d.id)
      or exists(select 1 from invoice_refunds r where r.tenant_id=${t} and r.document_id=d.id)
      or exists(select 1 from invoice_service_contracts r where r.tenant_id=${t} and r.document_id=d.id)
      or exists(select 1 from invoice_service_events r where r.tenant_id=${t} and r.document_id=d.id)
      or exists(select 1 from asset_disposals r where r.tenant_id=${t} and r.document_id=d.id)
      or exists(select 1 from closing_documents r where r.tenant_id=${t} and r.document_id=d.id)
      or exists(select 1 from filing_events r where r.tenant_id=${t} and r.document_id=d.id)) as used
    from documents d join req on req.id=d.id
    where d.tenant_id=${t}
  ),
  -- The searches through history cost per document, so they only run for
  -- those the relations above do not decide already.
  undecided as (select id, path from recs where kind='document' and not used),
  vars as (
    select jsonb_build_object(
      'ids', coalesce((select jsonb_agg(id::text) from undecided), '[]'::jsonb),
      'paths', coalesce((select jsonb_agg(path) from undecided where path is not null), '[]'::jsonb)
    ) as v
  ),
  -- Foreign audit rows naming a document, looked up by the IDs each row names.
  audit_found as materialized (
    select r.entity, r.entity_id, r.action,
      coalesce(r.before,r.after)->'booking_snapshot'->>'id' as snapshot_booking,
      coalesce(r.before->>'booking_id',r.after->>'booking_id') as booking_key,
      ${MENTIONS} as found
    from audit_events r where r.tenant_id=${t}
      and (r.entity_id = any(array(select id from undecided))
        or ${MENTIONS} ?| array(select id::text from undecided))
  ),
  linked as materialized (
    select distinct booking_key::uuid as id from audit_found
    where entity in ('booking_document','booking_evidence')
      and booking_key ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
  ),
  live_bookings as materialized (
    select b.id::text as id from bookings b join linked l on l.id=b.id where b.tenant_id=${t}
  ),
  purged_drafts as materialized (
    select d.entity_id::text as id from audit_events d join linked l on l.id=d.entity_id
    where d.tenant_id=${t} and d.entity='booking'
      and d.action in ('booking.purge','booking.delete')
      and d.before->>'status'='draft' and d.before->>'posted_at' is null
      and (d.after->>'purged'='true' or d.after->>'deleted'='true')
  ),
  posted_history as materialized (
    select h.entity_id::text as id from audit_events h join linked l on l.id=h.entity_id
    where h.tenant_id=${t} and h.entity='booking'
      and (h.before->>'status' in ('posted','reversed')
        or h.after->>'status' in ('posted','reversed')
        or h.before->>'posted_at' is not null or h.after->>'posted_at' is not null)
  ),
  audit_hits as materialized (
    select distinct x.id
    from audit_found r
    join undecided x on r.entity_id=x.id or r.found ? x.id::text
    where not (r.entity='document' and r.entity_id=x.id and r.action in ('create','update'))
      -- Link rows of a purged, never-posted draft booking are not a use.
      and not (
        ((r.entity='booking_document' and r.action in ('booking_document.db.insert','booking_document.db.delete'))
          or (r.entity='booking_evidence' and r.action in ('booking_evidence.db.insert','booking_evidence.db.delete')
            and r.snapshot_booking=r.booking_key))
        and not exists(select 1 from live_bookings b where b.id=r.booking_key)
        and exists(select 1 from purged_drafts d where d.id=r.booking_key)
        and not exists(select 1 from posted_history h where h.id=r.booking_key))
  ),
  -- Archived closing/filing snapshots and asset plans naming id or path.
  snapshot_hits as materialized (
    select x.id from (
      select jsonb_path_query_array(r.snapshot, '$.** ? (@ == $ids[*] || @ == $paths[*])', (select v from vars)) as found
        from closing_records r where r.tenant_id=${t} and exists(select 1 from undecided)
      union all
      select jsonb_path_query_array(r.snapshot, '$.** ? (@ == $ids[*] || @ == $paths[*])', (select v from vars))
        from filing_records r where r.tenant_id=${t} and exists(select 1 from undecided)
      offset 0
    ) s join undecided x on s.found @> to_jsonb(x.id::text)
      or (x.path is not null and s.found @> to_jsonb(x.path))
    union
    select x.id from (
      select jsonb_path_query_array(r.plan_snapshot, '$.** ? (@ == $ids[*])', (select v from vars)) as found
        from assets r where r.tenant_id=${t} and exists(select 1 from undecided)
      offset 0
    ) s join undecided x on s.found @> to_jsonb(x.id::text)
  )
  select req.id, case
    when x.id is null then 'not_found'
    when ${removed(t, 'document', sql`x.id`)} then 'archived'
    when x.kind is distinct from 'document' then 'document_bank_source'
    when x.used then 'retained_evidence'
    when exists(select 1 from audit_hits h where h.id=x.id) then 'retained_evidence'
    when exists(select 1 from snapshot_hits h where h.id=x.id) then 'retained_snapshot'
    end as reason
  from req left join recs x on x.id=req.id`;
}

function invoiceDeleteReasons(t: SQL, ids: SQL): SQL {
  return sql`with req as (select distinct s.id from (${ids}) s(id)),
  recs as (
    select i.id, i.status, i.xml_sha256, i.pdf_sha256,
      i.pending_tax is not null and jsonb_typeof(i.pending_tax)<>'null' as has_pending_tax
    from invoices i join req on req.id=i.id where i.tenant_id=${t}
  ),
  issued_audit as materialized (
    select distinct a.entity_id as id from audit_events a
    where a.tenant_id=${t} and a.entity in ('invoice','quote')
      and a.entity_id in (select id from recs) and (
        a.action in ('invoice.finalize','invoice.send','quote.send')
        or a.before->>'status' in ('final','sent','paid','partial','overdue','accepted','declined','expired')
        or a.after->>'status' in ('final','sent','paid','partial','overdue','accepted','declined','expired'))
  )
  select req.id, case
    when x.id is null then 'not_found'
    when ${removed(t, 'invoice', sql`x.id`)} then 'archived'
    when coalesce(x.status,'') not in ('draft','cancelled')
      or x.xml_sha256 is not null or x.pdf_sha256 is not null
      or exists(select 1 from issued_audit a where a.id=x.id) then 'issued_invoice'
    when x.has_pending_tax then 'final_use'
    when exists(select 1 from invoices r where r.tenant_id=${t} and r.source_quote_id=x.id) then 'quote_in_use'
    when exists(select 1 from bookings r where r.tenant_id=${t} and r.invoice_id=x.id)
      or exists(select 1 from invoice_payments r where r.tenant_id=${t} and r.invoice_id=x.id)
      or exists(select 1 from invoice_attachments r where r.tenant_id=${t} and r.invoice_id=x.id)
      or exists(select 1 from invoice_corrections r where r.tenant_id=${t} and r.original_invoice_id=x.id)
      or exists(select 1 from invoice_refunds r where r.tenant_id=${t} and r.invoice_id=x.id)
      or exists(select 1 from invoice_service_contracts r where r.tenant_id=${t} and r.invoice_id=x.id)
      or exists(select 1 from invoice_service_events r where r.tenant_id=${t} and r.invoice_id=x.id)
      or exists(select 1 from invoice_tax_supplements r where r.tenant_id=${t} and r.invoice_id=x.id)
      or exists(select 1 from invoice_tax_supplement_attempts r where r.tenant_id=${t} and r.invoice_id=x.id)
      or exists(select 1 from invoice_pending_tax_attempts r where r.tenant_id=${t} and r.invoice_id=x.id)
      or exists(select 1 from asset_disposals r where r.tenant_id=${t} and r.sale_invoice_id=x.id)
      then 'final_use'
    when exists(select 1 from reminders r where r.tenant_id=${t} and r.invoice_id=x.id and r.sent_at is not null)
      then 'sent_record'
    when exists(select 1 from reminders r where r.tenant_id=${t} and r.invoice_id=x.id
      and ${removed(t, 'reminder', sql`r.id`)}) then 'has_children'
    end as reason
  from req left join recs x on x.id=req.id`;
}

/**
 * The function's booking branch: plain column and existence checks.
 *
 * One deliberate difference: a bank head with a `bank_transactions` row came
 * from a bank import (`run_id` is NOT NULL there). The function reports it as
 * `has_children` or `final_use`; this read reports `bank_import`, because the
 * only way to remove it is withdrawing the whole import. Both block the same
 * rows, DELETE still decides with the function.
 *
 * A reversal draft is deletable here: DELETE clears its protection and its
 * links as one group before the function sees the rows.
 */
function bookingDeleteReasons(t: SQL, ids: SQL): SQL {
  return sql`with req as (select distinct s.id from (${ids}) s(id))
  select req.id, case
    when x.id is null then 'not_found'
    when ${removed(t, 'booking', sql`x.id`)} then 'archived'
    when ${removableReversalSql(t, sql`x`)} then null
    when x.journal_draft_version is not null or exists(select 1 from bookings c
      where c.tenant_id=${t} and c.journal_draft_version='period-lock-v1'
        and (c.tax_source_booking_id=x.id or c.parent_booking_id=x.id)) then 'generated_draft'
    when x.status is distinct from 'draft' or x.posted_at is not null then 'posted_booking'
    when x.reversal_of is not null or x.reversed_by is not null
      or x.tax_source_booking_id is not null then 'posted_booking'
    when exists(select 1 from bank_transactions r where r.tenant_id=${t} and r.booking_id=x.id)
      then 'bank_import'
    when exists(select 1 from bookings c where c.tenant_id=${t} and c.parent_booking_id=x.id)
      then 'has_children'
    when x.invoice_id is not null or x.invoice_payment_id is not null
      or x.invoice_correction_id is not null or x.monthly_service_event_id is not null
      or exists(select 1 from invoice_payments r where r.tenant_id=${t} and r.booking_id=x.id)
      or exists(select 1 from booking_capital_classifications r where r.tenant_id=${t} and r.booking_id=x.id)
      or exists(select 1 from invoice_service_events r where r.tenant_id=${t} and r.source_bank_id=x.id)
      or exists(select 1 from asset_disposals r where r.tenant_id=${t}
        and (r.sale_revenue_booking_id=x.id or r.depreciation_booking_id=x.id or r.residual_booking_id=x.id))
      or exists(select 1 from assets r where r.tenant_id=${t} and ${isAcquisitionSql('r', sql`x.id`)})
      or exists(select 1 from booking_documents bd join invoice_service_events se
        on se.tenant_id=bd.tenant_id and se.document_id=bd.document_id
        where bd.tenant_id=${t} and bd.booking_id=x.id)
      then 'final_use'
    end as reason
  from req left join bookings x on x.tenant_id=${t} and x.id=req.id`;
}
