import { sql, type SQL } from 'drizzle-orm';
import type { DbExecutor } from '../common/audit';
import { textArray } from '../common/sql-arrays';

export interface BankLifecycle {
  allocation_status: 'unassigned' | 'partial' | 'complete' | null;
  journal_status: 'unposted' | 'partial' | 'posted' | null;
}

/** `booking_evidence_snapshot(b)`: what a review confirmed about the booking. */
export const bookingSnapshotSql = (b: SQL) =>
  sql`(to_jsonb(${b})-(array['status','posted_at','updated_at','reversed_by']
    ||case when ${b}.journal_draft_version is null then array['journal_draft_version','journal_group_id'] else array[]::text[] end
    ||case when ${b}.bank_account_id is null then array['bank_account_id'] else array[]::text[] end))`;

const protectedDraft = (b: SQL) =>
  sql`coalesce(${b}.type='entry' and ${b}.status='draft' and ${b}.posted_at is null
    and ${b}.journal_draft_version='period-lock-v1' and ${b}.journal_group_id is not null,false)`;

/** `booking_evidence_generated(b)` for every kind but `manual-tax`. */
const generatedSql = (b: SQL) => sql`(
    (${b}.reversal_of is not null and exists(select 1 from bookings s where s.tenant_id=${b}.tenant_id and s.id=${b}.reversal_of
      and ((s.reversed_by=${b}.id and s.status='reversed')
        or (${protectedDraft(b)} and (s.status='posted' or ${protectedDraft(sql`s`)}) and s.reversed_by is null))))
    or (${b}.posting_kind in ('invoice-revenue','invoice-vat') and exists(select 1 from invoices i where i.tenant_id=${b}.tenant_id and i.id=${b}.invoice_id
      and i.status<>'draft' and i.pdf_sha256 is not null and (i.xml_sha256 is not null
        or (i.invoice_format='pdf' and i.pdf_business_case='domestic-standard' and i.pdf_recipient_consent))))
    or (${b}.posting_kind in ('invoice-payment','invoice-overpayment','invoice-vat-transfer') and exists(select 1 from invoice_payments p
      where p.tenant_id=${b}.tenant_id and p.id=${b}.invoice_payment_id and p.invoice_id=${b}.invoice_id))
    or (${b}.posting_kind in ('invoice-credit-unpaid','invoice-credit-paid','invoice-credit-vat','invoice-credit-vat-pending','invoice-credit-liability')
      and exists(select 1 from invoice_corrections c where c.tenant_id=${b}.tenant_id and c.id=${b}.invoice_correction_id and c.original_invoice_id=${b}.invoice_id))
    or (${b}.posting_kind in ('invoice-refund','invoice-refund-vat','invoice-overpayment-refund') and exists(select 1 from invoice_refunds r
      where r.tenant_id=${b}.tenant_id and r.id=${b}.invoice_refund_id and r.invoice_id=${b}.invoice_id))
    or (${b}.posting_kind='asset-depreciation' and exists(select 1 from asset_depreciations a where a.tenant_id=${b}.tenant_id and a.booking_id=${b}.id))
    or (${b}.posting_kind='asset-disposal-depreciation' and exists(select 1 from asset_disposals a where a.tenant_id=${b}.tenant_id and a.depreciation_booking_id=${b}.id))
    or (${b}.posting_kind='asset-disposal-residual' and exists(select 1 from asset_disposals a where a.tenant_id=${b}.tenant_id and a.residual_booking_id=${b}.id)))`;

/** Steps that yield `evidence_status(id,status)` for the bookings `ids`. A tax
 * leg has the evidence of its source, so the sources are decided with them. */
export function evidenceStepsSql(tenant: string, ids: SQL): SQL {
  return sql`evidence_wanted as materialized (
    select x.id,x.posting_kind='manual-tax' as tax_leg,x.tax_source_booking_id as source_id
    from bookings x where x.tenant_id=${tenant}::uuid and x.id in (${ids})
  ), evidence_target as materialized (
    select x.id,x.type='entry' and x.posting_kind is distinct from 'manual-tax' and ${generatedSql(sql`x`)} as generated
    from bookings x where x.tenant_id=${tenant}::uuid
      and x.id in (select id from evidence_wanted union select source_id from evidence_wanted where tax_leg)
  ), evidence as materialized (
    select distinct on (e.booking_id) e.booking_id,
      case e.kind when 'original' then 'verified_original' else 'internal_exception' end as status
      from evidence_target t join booking_evidence e on e.tenant_id=${tenant}::uuid and e.booking_id=t.id
      join bookings x on x.tenant_id=e.tenant_id and x.id=e.booking_id
      join documents d on d.tenant_id=e.tenant_id and d.id=e.document_id
        and d.content_sha256=e.document_sha256 and d.bytes=e.document_bytes and d.path<>''
      join booking_documents l on l.tenant_id=e.tenant_id and l.document_id=e.document_id and l.booking_id=e.booking_id
      where t.generated is not true and e.kind in ('original','internal_exception')
        and e.booking_snapshot=${bookingSnapshotSql(sql`x`)}
      order by e.booking_id,case e.kind when 'internal_exception' then 0 else 1 end,e.reviewed_at desc
  ), evidence_own as materialized (
    select t.id,case when t.generated then 'generated_source' else coalesce(v.status,'missing') end as status
    from evidence_target t left join evidence v on v.booking_id=t.id
  ), evidence_source as materialized (
    -- offset 0: check the tax rows of these sources only, not of every booking.
    select q.id from (select s.id,s as source from evidence_own o join bookings s on s.tenant_id=${tenant}::uuid and s.id=o.id
      where o.status<>'missing' and o.id in (select source_id from evidence_wanted where tax_leg) offset 0) q
    where booking_tax_components_valid(q.source)
  ), evidence_status as materialized (
    select w.id,case when w.tax_leg and s.id is not null then 'generated_source' else o.status end as status
    from evidence_wanted w join evidence_own o on o.id=w.id left join evidence_source s on s.id=w.source_id
  )`;
}

/**
 * `booking_evidence_status` for many bookings at once: rows `(id, status)`.
 * `ids` yields the booking IDs. The database function stays the rule for one
 * row; both have to change together.
 */
export function evidenceStatusSql(tenant: string, ids: SQL): SQL {
  return sql`(with ${evidenceStepsSql(tenant, ids)} select id,status from evidence_status)`;
}

/**
 * `booking_bank_lifecycle` for many bank heads at once: rows `(id,
 * allocation_status, journal_status, evidence_status)`. `ids` yields the
 * booking IDs, other rows than bank heads are left out. `cutoff` bounds the
 * journal dates of the allocation. The same rules as in the database function,
 * in the same order.
 */
export const bankLifecycleSql = (
  tenant: string,
  ids: SQL,
  cutoff: string | null = null,
): SQL => statesSql(tenant, ids, cutoff, false);

/** The same rows, plus one with only `evidence_status` for every entry. */
export const bookingStatesSql = (
  tenant: string,
  ids: SQL,
  cutoff: string | null = null,
): SQL => statesSql(tenant, ids, cutoff, true);

function statesSql(
  tenant: string,
  ids: SQL,
  cutoff: string | null,
  entries: boolean,
): SQL {
  const active = (id: SQL) =>
    sql`not exists(select 1 from workflow_removals wr where wr.tenant_id=${tenant}::uuid and wr.entity_kind='booking' and wr.entity_id=${id} and wr.restored_at is null)`;
  const onBank = (coa: SQL) =>
    sql`${coa} in (select ba.id from bank_account ba where ba.bank_id=f.bank_id)`;
  return sql`(with recursive bank as materialized (
    select b.* from bookings b where b.tenant_id=${tenant}::uuid and b.type='bank' and b.id in (${ids})
  ), mapped_account as materialized (
    select ba.id as bank_account_id,a.id from bank_accounts ba
      join chart_of_accounts a on a.tenant_id=ba.tenant_id and a.number=ba.skr_account
      where ba.tenant_id=${tenant}::uuid
  ), bank_account as materialized (
    select b.id as bank_id,a.id from bank b join chart_of_accounts a on a.tenant_id=b.tenant_id and a.id=b.coa_id
    union
    select b.id,m.id from bank b join mapped_account m on m.bank_account_id=b.bank_account_id
      where b.coa_id is null
  ), family as (
    select b.id as bank_id,e.id as root_id,e.id as node_id,e.reversed_by as next_id,array[e.id] as path,
      case when e.posting_kind='import' and e.amount<0 then -1 else 1 end as direction,
      e.posting_kind='import' as import_chain
    from bank b join bookings e on e.tenant_id=b.tenant_id and e.parent_booking_id=b.id
    where e.reversal_of is null and ${active(sql`e.id`)}
    union all
    select f.bank_id,f.root_id,r.id,r.reversed_by,f.path||r.id,
      case when f.import_chain and r.posting_kind='import' then f.direction else 1 end,
      f.import_chain and r.posting_kind='import'
    from family f join bookings r on r.tenant_id=${tenant}::uuid and r.id=f.next_id
    where not r.id=any(f.path)
  ), evaluated as materialized (
    select f.bank_id,f.root_id,e.id,${cutoff}::date is null or e.booking_date<=${cutoff}::date as included,
      case when ${onBank(sql`e.coa_id`)} then f.direction*e.amount::numeric
        when ${onBank(sql`e.counter_coa_id`)} then -f.direction*e.amount::numeric else 0 end as effect,
      case when e.status='draft' and e.reversal_of is null and e.tax_source_booking_id is null
        and e.posting_kind in ('manual','import')
        and e.tax_category in ('domestic-sale','domestic-purchase','rc-incoming-eu-service','rc-incoming-foreign-service')
        and not exists(select 1 from bookings tc where tc.tenant_id=e.tenant_id and tc.tax_source_booking_id=e.id and ${active(sql`tc.id`)})
      then (select coalesce(sum(case when ${onBank(sql`p.coa_id`)} then p.amount
          when ${onBank(sql`p.counter_coa_id`)} then -p.amount else 0 end),0)
        from jsonb_to_recordset(booking_tax_component_plan(e)->'components') as p(coa_id uuid,counter_coa_id uuid,amount numeric,parent_booking_id uuid)
        where p.parent_booking_id=f.bank_id) else 0 end as tax_effect,
      (e.type='entry' and e.currency=b.currency and e.amount<>0 and e.coa_id<>e.counter_coa_id
       and exists(select 1 from chart_of_accounts a where a.tenant_id=e.tenant_id and a.id=e.coa_id)
       and exists(select 1 from chart_of_accounts a where a.tenant_id=e.tenant_id and a.id=e.counter_coa_id)
       and not exists(select 1 from bookings c where c.tenant_id=e.tenant_id and c.parent_booking_id=e.id and ${active(sql`c.id`)})
       and (e.reversal_of is null or exists(select 1 from bookings s where s.tenant_id=e.tenant_id and s.id=e.reversal_of
         and s.status='reversed' and s.reversed_by=e.id and e.booking_date>=s.booking_date
         and e.amount::numeric=-s.amount::numeric and e.tax_amount::numeric=-s.tax_amount::numeric
         and row(e.type,e.coa_id,e.counter_coa_id,e.currency) is not distinct from row(s.type,s.coa_id,s.counter_coa_id,s.currency)))
       and ((e.status in ('draft','posted') and e.reversed_by is null and (e.status<>'draft' or e.reversal_of is null))
         or (e.status='reversed' and exists(select 1 from bookings r where r.tenant_id=e.tenant_id and r.id=e.reversed_by
           and r.reversal_of=e.id and r.status in ('posted','reversed') and r.booking_date>=e.booking_date
           and not r.id=any(f.path) and r.amount::numeric=-e.amount::numeric and r.tax_amount::numeric=-e.tax_amount::numeric
           and row(r.type,r.coa_id,r.counter_coa_id,r.currency) is not distinct from row(e.type,e.coa_id,e.counter_coa_id,e.currency))))) is true as valid,
      e.status in ('posted','reversed') as posted_status
    from family f join bank b on b.id=f.bank_id join bookings e on e.tenant_id=b.tenant_id and e.id=f.node_id
  ), ${evidenceStepsSql(
    tenant,
    sql`select id from bank union select id from evaluated where posted_status
      ${entries ? sql`union (${ids})` : sql``}`,
  )}, roots as (
    select v.bank_id,v.root_id,coalesce(sum(v.effect+v.tax_effect) filter(where v.included),0) as effect,
      coalesce(sum(v.effect) filter(where v.included and v.valid and v.posted),0) as posted_effect,
      coalesce(bool_and(v.valid) filter(where v.included),true) as valid,
      coalesce(bool_and(v.valid and v.posted) filter(where v.included),true) as posted
    from (select v.*,v.posted_status and s.status<>'missing' as posted
      from evaluated v left join evidence_status s on s.id=v.id) v
    group by v.bank_id,v.root_id
  ), children as (
    select b.id as bank_id,count(*) as total,
      bool_and(exists(select 1 from evaluated v where v.bank_id=b.id and v.id=e.id)) as all_evaluated
    from bank b join bookings e on e.tenant_id=b.tenant_id and e.parent_booking_id=b.id
    where ${active(sql`e.id`)} group by b.id
  ), state as (
    select b.id,b.amount,coalesce(c.total,0) as total,
      count(r.root_id) filter(where r.posted_effect<>0) as posted,
      (count(r.root_id)>0 and b.amount<>0 and b.parent_booking_id is null and b.reversal_of is null and b.reversed_by is null
       and b.status<>'reversed' and (select count(*) from bank_account ba where ba.bank_id=b.id)=1
       and coalesce(c.all_evaluated,true)
       and bool_and(r.valid and (r.effect=0 or sign(r.effect)=sign(b.amount::numeric)))
       and sum(r.effect)=b.amount::numeric) is true as complete,
      bool_and(r.posted) is true as journal_complete
    from bank b left join roots r on r.bank_id=b.id left join children c on c.bank_id=b.id
    group by b.id,b.amount,b.parent_booking_id,b.reversal_of,b.reversed_by,b.status,c.total,c.all_evaluated
  )
  select st.id,case when st.complete then 'complete' when st.total=0 then 'unassigned' else 'partial' end as allocation_status,
    case when st.complete and st.journal_complete and es.status<>'missing' then 'posted'
      when st.posted>0 then 'partial' else 'unposted' end as journal_status,
    es.status as evidence_status
  from state st join evidence_status es on es.id=st.id
  ${
    entries
      ? sql`union all select es.id,null,null,es.status from evidence_status es
    where es.id in (${ids}) and es.id not in (select id from bank)`
      : sql``
  })`;
}

/** Sets `bank_lifecycle` on the bank heads among the rows; entries have none. */
export async function addBankLifecycles(
  tx: DbExecutor,
  tenant: string,
  rows: ReadonlyArray<{
    id: unknown;
    type: unknown;
    bank_lifecycle?: BankLifecycle;
  }>,
): Promise<void> {
  const heads = rows.filter((row) => row.type === 'bank');
  if (!heads.length) return;
  const result = await tx.execute(
    sql`select id,allocation_status,journal_status from ${bankLifecycleSql(
      tenant,
      sql`select unnest(${textArray(heads.map((row) => String(row.id)))}::uuid[])`,
    )} l`,
  );
  const lifecycles = new Map(
    (result.rows as Array<BankLifecycle & { id: string }>).map(
      ({ id, ...lifecycle }) => [id, lifecycle],
    ),
  );
  for (const row of heads) row.bank_lifecycle = lifecycles.get(String(row.id));
}
