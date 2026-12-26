import { BadRequestException, NotFoundException } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { isAcquisitionSql } from '../assets/acquisition-sql';
import type { DbExecutor } from '../common/audit';
import { ordinaryAdvanceEvidence } from '../common/invoice-source-evidence';
import {
  readWorkflowRemoval,
  readWorkflowRemovals,
  workflowRemovalOf,
  workflowRecordFilter,
} from '../common/workflow-removal';
import { toEur } from '../money';
import type { TaxFields } from '../common/tax-cases';
import { readTaxFields } from '../ustva/tax-source';
import {
  capitalDisplayProjection,
  validateCapitalDisplay,
  type CapitalDisplaySource,
} from './capital-classification';

type RemovalState = Awaited<ReturnType<typeof readWorkflowRemoval>>;

export type JournalLifecycle = 'draft' | 'posted' | 'reversed';
export type JournalOrigin =
  | 'manual'
  | 'invoice'
  | 'payment'
  | 'asset'
  | 'import'
  | 'correction'
  | 'other';

/** HTTP query values are validated here, including arrays/objects at runtime. */
export interface JournalQuery {
  archived?: string;
  search?: string;
  lifecycle?: string;
  from?: string;
  to?: string;
  coa?: string;
  origin?: string;
  currency?: string;
  page?: string | number;
  limit?: string | number;
  sort?: string;
  direction?: string;
}

export interface JournalAccountRef {
  id: string;
  number: string;
  name: string;
}
export interface JournalDocumentRef {
  id: string;
  number: string | null;
  filename: string | null;
  date: string | null;
}
export interface JournalSource {
  kind: 'invoice' | 'booking' | 'bank' | 'asset' | 'document' | 'import';
  id: string;
  label: string;
}
export interface JournalRow extends TaxFields, RemovalState {
  id: string;
  booking_date: string;
  tax_date: string | null;
  document_number: string;
  notes: string;
  /** Derivation kept apart from the short booking text. */
  rationale: string;
  currency: string;
  /** Signed ledger effect, including the inherited import direction. */
  amount: number;
  amount_eur: string;
  /** Retained tax metadata; never used to create another ledger leg. */
  tax_amount: number;
  tax_amount_eur: string;
  tax_rate: number | null;
  lifecycle: JournalLifecycle;
  journal_draft_version: string | null;
  journal_group_id: string | null;
  posting_kind: string;
  origin: JournalOrigin;
  created_at: string;
  updated_at: string;
  posted_at: string | null;
  reversal_of: string | null;
  reversed_by: string | null;
  tax_category: string | null;
  effective_tax_category: string | null;
  tax_source_booking_id: string | null;
  tax_component_ids: string[];
  capital_classification_id: string | null;
  debit_account: JournalAccountRef | null;
  credit_account: JournalAccountRef | null;
  contact: { id: string; name: string } | null;
  sources: JournalSource[];
  documents: JournalDocumentRef[];
}
export interface JournalList {
  items: JournalRow[];
  total: number;
  page: number;
  page_size: number;
  years: number[];
}
export interface JournalHistoryEvent {
  id: string;
  action: string;
  actor: string;
  created_at: string;
  reason: string;
}
export interface JournalIssue {
  code: string;
  message: string;
}
export interface JournalDetail extends JournalRow {
  history: JournalHistoryEvent[];
  issues: JournalIssue[];
  /** Draft reversal waiting for its month lock; `reversed_by` is set only once it is posted. */
  reversal_draft_id?: string | null;
}

async function reversalDraft(
  tx: DbExecutor,
  tenant: string,
  id: string,
): Promise<string | null> {
  const result = await tx.execute(sql`select id from bookings
    where tenant_id=${tenant} and reversal_of=${id}::uuid and status='draft'
    order by created_at limit 1`);
  const found = result.rows[0] as { id?: unknown } | undefined;
  return typeof found?.id === 'string' ? found.id : null;
}

type Timestamp = Date | string;
interface StoredRow {
  [key: string]: unknown;
  tax_source_booking_id: string | null;
  tax_component_ids: string[];
  id: string;
  booking_date: Timestamp;
  tax_date: Timestamp | null;
  document_number: string;
  notes: string;
  rationale: string;
  currency: string;
  amount: number | string;
  tax_amount: number | string;
  tax_rate: number | string;
  status: JournalLifecycle;
  journal_draft_version: string | null;
  journal_group_id: string | null;
  posting_kind: string;
  origin: JournalOrigin;
  created_at: Timestamp;
  updated_at: Timestamp;
  posted_at: Timestamp | null;
  reversal_of: string | null;
  reversed_by: string | null;
  tax_category: string;
  capital_display: CapitalDisplaySource | null;
  debit_account: JournalAccountRef | null;
  credit_account: JournalAccountRef | null;
  contact: { id: string; name: string } | null;
}
interface SourceBundle {
  booking_id: string;
  sources: JournalSource[];
  documents: JournalDocumentRef[];
  has_invoice_original: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const QUERY_FIELDS = new Set([
  'archived',
  'search',
  'lifecycle',
  'from',
  'to',
  'coa',
  'origin',
  'currency',
  'page',
  'limit',
  'sort',
  'direction',
]);
function invalid(field: string): never {
  throw new BadRequestException({ error: 'bad_request', field });
}
function uuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID.test(value)) invalid(field);
  return value;
}
function text(value: unknown, field: string, max = 100): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length > max || value.includes('\0'))
    invalid(field);
  return value;
}
function choice<T extends string>(
  value: unknown,
  field: string,
  options: readonly T[],
): T | undefined {
  const result = text(value, field);
  if (result === undefined) return undefined;
  if (!options.includes(result as T)) invalid(field);
  return result as T;
}
function date(value: unknown, field: string): string | undefined {
  const result = text(value, field, 10);
  if (result === undefined) return undefined;
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(result)) invalid(field);
  const parsed = new Date(`${result}T00:00:00.000Z`);
  if (
    !Number.isFinite(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== result
  )
    invalid(field);
  return result;
}
function positiveInteger(
  value: unknown,
  field: string,
  fallback: number,
  max: number,
): number {
  if (value === undefined) return fallback;
  if (
    typeof value !== 'number' &&
    (typeof value !== 'string' || !/^[1-9]\d*$/.test(value))
  )
    invalid(field);
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 1 || result > max)
    invalid(field);
  return result;
}
function queryValues(query: JournalQuery) {
  if (!query || typeof query !== 'object' || Array.isArray(query))
    invalid('query');
  for (const field of Object.keys(query))
    if (!QUERY_FIELDS.has(field)) invalid(field);
  const from = date(query.from, 'from');
  const to = date(query.to, 'to');
  if (from && to && from > to) invalid('to');
  const page = positiveInteger(query.page, 'page', 1, 2147483647);
  const limit = positiveInteger(query.limit, 'limit', 25, 100);
  return {
    archived:
      choice(query.archived, 'archived', ['true', 'false'] as const) === 'true',
    search: text(query.search, 'search', 1000),
    lifecycle: choice(query.lifecycle, 'lifecycle', [
      'draft',
      'posted',
      'reversed',
    ] as const),
    from,
    to,
    coa: query.coa === undefined ? undefined : uuid(query.coa, 'coa'),
    origin: choice(query.origin, 'origin', [
      'manual',
      'invoice',
      'payment',
      'asset',
      'import',
      'correction',
      'other',
    ] as const),
    currency: choice(query.currency, 'currency', [
      'EUR',
      'USD',
      'GBP',
      'CHF',
    ] as const),
    page,
    limit,
    sort:
      choice(query.sort, 'sort', [
        'booking_date',
        'amount',
        'document_number',
      ] as const) ?? 'booking_date',
    direction:
      choice(query.direction, 'direction', ['asc', 'desc'] as const) ?? 'desc',
  };
}
function selection(ids: string[]): string[] {
  if (!Array.isArray(ids) || ids.length > 100) invalid('ids');
  // PostgreSQL UUID identity is case-insensitive; preserve the submitted tokens.
  const unique = new Map<string, string>();
  for (const id of ids) unique.set(uuid(id, 'ids').toLowerCase(), id);
  return [...unique.values()];
}
function uuidArray(ids: string[]): SQL {
  return sql`ARRAY[${sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  )}]::uuid[]`;
}
function minor(value: number | string): number {
  const result = Number(value);
  if (!Number.isSafeInteger(result))
    throw new RangeError('unsafe_money_amount');
  return result;
}
const day = (value: Timestamp): string =>
  value instanceof Date ? value.toISOString().slice(0, 10) : value.slice(0, 10);
const timestamp = (value: Timestamp): string =>
  value instanceof Date ? value.toISOString() : value;

/** Same root polarity and fixed account sides as BilanzService. UNION also
 * terminates malformed historic cycles; filtering never cuts off an ancestor. */
export function importDirections(tenant: string): SQL {
  return sql`import_directions(id,direction) as (
    select id,case when amount<0 then -1 else 1 end from bookings
    where tenant_id=${tenant} and posting_kind='import' and reversal_of is null
    union
    select b.id,d.direction from bookings b join import_directions d on b.reversal_of=d.id
    where b.tenant_id=${tenant} and b.posting_kind='import'
  )`;
}

/** Role priority is explicit, never inferred from notes or amount signs. */
const originProjection = sql`case
  when bookings.reversal_of is not null or bookings.invoice_correction_id is not null
    or bookings.posting_kind like 'invoice-credit-%'
    or (bookings.monthly_service_event_id is not null and exists(
      select 1 from invoice_service_events e where e.tenant_id=bookings.tenant_id
      and e.id=bookings.monthly_service_event_id and e.command->>'type'='cancel')) then 'correction'
  when bookings.invoice_payment_id is not null or bookings.invoice_refund_id is not null
    or bookings.posting_kind in ('payment','invoice-payment','invoice-overpayment','invoice-vat-transfer','invoice-refund','invoice-refund-vat','invoice-overpayment-refund')
    or exists(select 1 from invoice_payments p where p.tenant_id=bookings.tenant_id and p.booking_id=bookings.id)
    or exists(select 1 from invoice_service_events e where e.tenant_id=bookings.tenant_id
      and e.id=bookings.monthly_service_event_id and e.command->>'type' in ('receipt','refund')) then 'payment'
  when bookings.posting_kind like 'asset-%'
    or exists(select 1 from assets a where a.tenant_id=bookings.tenant_id and ${isAcquisitionSql('a', sql`bookings.id`)})
    or exists(select 1 from asset_depreciations d where d.tenant_id=bookings.tenant_id and d.booking_id=bookings.id)
    or exists(select 1 from asset_disposals d where d.tenant_id=bookings.tenant_id
      and bookings.id in (d.depreciation_booking_id,d.residual_booking_id,d.sale_revenue_booking_id)) then 'asset'
  when bookings.invoice_id is not null or bookings.monthly_service_event_id is not null
    or bookings.posting_kind like 'invoice-%' then 'invoice'
  when bookings.posting_kind='import' then 'import'
  when bookings.posting_kind='manual' then 'manual'
  else 'other' end`;

/** Only upstream relationships are followed. In particular, an invoice does
 * not expand into all of its payments, and a bank does not expand into children.
 * UNION deduplicates each root/kind/id and terminates reversal/acquisition cycles.
 * Every edge and every final object is resolved inside the supplied tenant. */
function sourceCtes(tenant: string, ids: string[]): SQL {
  return sql`source_edges(from_kind,from_id,kind,id) as not materialized (
    select 'booking',b.id,v.kind,v.id from bookings b
    cross join lateral (values
      ('booking',b.parent_booking_id),('booking',b.reversal_of),('booking',b.tax_source_booking_id),
      ('invoice',b.invoice_id),('invoice_payment',b.invoice_payment_id),
      ('invoice_correction',b.invoice_correction_id),('invoice_refund',b.invoice_refund_id),
      ('monthly_service_event',b.monthly_service_event_id)
    ) v(kind,id) where b.tenant_id=${tenant} and v.id is not null
    union all
    select 'booking',l.booking_id,'document',l.document_id from booking_documents l where l.tenant_id=${tenant}
    union all
    select 'booking',e.booking_id,'booking_evidence',e.id from booking_evidence e where e.tenant_id=${tenant}
    union all
    select 'booking_evidence',e.id,'document',e.document_id from booking_evidence e where e.tenant_id=${tenant}
    union all
    select 'booking',c.booking_id,'capital_classification',c.id from booking_capital_classifications c where c.tenant_id=${tenant}
    union all
    select 'capital_classification',c.id,'document',c.document_id from booking_capital_classifications c where c.tenant_id=${tenant}
    union all
    select 'booking',p.booking_id,'invoice_payment',p.id from invoice_payments p where p.tenant_id=${tenant} and p.booking_id is not null
    union all
    select 'invoice_payment',p.id,v.kind,v.id from invoice_payments p
    cross join lateral (values ('invoice',p.invoice_id),('booking',p.booking_id)) v(kind,id)
    where p.tenant_id=${tenant} and v.id is not null
    union all
    select 'invoice_refund',r.id,v.kind,v.id from invoice_refunds r
    cross join lateral (values ('invoice',r.invoice_id),('invoice_payment',r.source_payment_id),
      ('invoice_correction',r.correction_id),('booking',r.source_booking_id),('document',r.document_id)) v(kind,id)
    where r.tenant_id=${tenant} and v.id is not null
    union all
    select 'invoice_correction',c.id,v.kind,v.id from invoice_corrections c
    cross join lateral (values ('invoice',c.original_invoice_id),('document',c.document_id)) v(kind,id)
    where c.tenant_id=${tenant} and v.id is not null
    union all
    select 'monthly_service_event',e.id,v.kind,v.id from invoice_service_events e
    cross join lateral (values ('invoice',e.invoice_id),('booking',e.source_bank_id),
      ('invoice_payment',e.invoice_payment_id),('document',e.document_id),
      ('monthly_service_event',e.previous_event_id)) v(kind,id)
    where e.tenant_id=${tenant} and v.id is not null
    union all
    select 'invoice',c.invoice_id,'monthly_service_contract',c.id from invoice_service_contracts c where c.tenant_id=${tenant}
    union all
    select 'monthly_service_contract',c.id,'document',c.document_id from invoice_service_contracts c where c.tenant_id=${tenant}
    union all
    select 'invoice',a.invoice_id,'document',a.document_id from invoice_attachments a where a.tenant_id=${tenant}
    union all
    select 'booking',a.booking_id,'asset',a.id from assets a where a.tenant_id=${tenant} and a.booking_id is not null
    union all
    select 'booking',x.id::uuid,'asset',a.id from assets a cross join lateral jsonb_array_elements_text(a.plan_snapshot->0->'extra_booking_ids') x(id) where a.tenant_id=${tenant}
    union all
    select 'booking',d.booking_id,'asset',d.asset_id from asset_depreciations d where d.tenant_id=${tenant} and d.booking_id is not null
    union all
    select 'asset',a.id,'booking',a.booking_id from assets a where a.tenant_id=${tenant} and a.booking_id is not null
    union all
    select 'asset',a.id,'booking',x.id::uuid from assets a cross join lateral jsonb_array_elements_text(a.plan_snapshot->0->'extra_booking_ids') x(id) where a.tenant_id=${tenant}
    union all
    select 'booking',v.id,'asset_disposal',d.id from asset_disposals d
    cross join lateral (values (d.depreciation_booking_id),(d.residual_booking_id),(d.sale_revenue_booking_id)) v(id)
    where d.tenant_id=${tenant} and v.id is not null
    union all
    select 'asset_disposal',d.id,v.kind,v.id from asset_disposals d
    cross join lateral (values ('asset',d.asset_id),('document',d.document_id),
      ('invoice',d.sale_invoice_id),('booking',d.sale_revenue_booking_id)) v(kind,id)
    where d.tenant_id=${tenant} and v.id is not null
    union all
    select 'booking',t.booking_id,'bank_transactions',t.id from bank_transactions t where t.tenant_id=${tenant} and t.booking_id is not null
    union all
    select 'bank_transactions',t.id,'bank_sources',t.source_id from bank_transactions t where t.tenant_id=${tenant}
    union all
    select 'bank_sources',s.id,'document',s.document_id from bank_sources s where s.tenant_id=${tenant}
    union all
    -- WISO has no import-batch table. The committed audit relation is its ID.
    -- Join as text rather than casting an unvalidated historic JSON value.
    select 'booking',a.entity_id,'import',batch.entity_id from audit_events a
    join audit_events batch on batch.tenant_id=a.tenant_id and batch.entity='import'
      and batch.action='committed' and batch.entity_id::text=a.after->>'batch_id'
    where a.tenant_id=${tenant} and a.entity='booking' and a.action in ('import','import-enrichment')
  ), source_nodes(booking_id,kind,id) as (
    select b.id,'booking'::text,b.id from bookings b
    where b.tenant_id=${tenant} and b.type='entry' and b.id=any(${uuidArray(ids)})
    union
    select n.booking_id,e.kind,e.id from source_nodes n
    join source_edges e on e.from_kind=n.kind and e.from_id=n.id
  )`;
}

async function sourceBundles(
  tx: DbExecutor,
  tenant: string,
  ids: string[],
): Promise<Map<string, SourceBundle>> {
  if (!ids.length) return new Map();
  const result = await tx.execute(sql`with recursive ${sourceCtes(tenant, ids)},
    ref_candidates as (
      select n.booking_id,case when b.type='bank' then 'bank' else 'booking' end as kind,b.id,
        coalesce(nullif(b.document_number,''),case when b.type='bank' then 'Bankbewegung' else 'Buchung' end) as label
      from source_nodes n join bookings b on n.kind='booking' and b.id=n.id and b.tenant_id=${tenant}
      where b.id<>n.booking_id
      union
      select b.id,'booking',r.id,coalesce(nullif(r.document_number,''),'Stornobuchung')
      from bookings b join bookings r on r.id=b.reversed_by and r.tenant_id=b.tenant_id
      where b.tenant_id=${tenant} and b.id=any(${uuidArray(ids)})
      union
      select n.booking_id,'invoice',i.id,coalesce(nullif(i.number,''),'Rechnung')
      from source_nodes n join invoices i on n.kind='invoice' and i.id=n.id and i.tenant_id=${tenant}
      union
      select n.booking_id,'asset',a.id,concat_ws(' · ',nullif(a.inventory_number,''),nullif(a.name,''))
      from source_nodes n join assets a on n.kind='asset' and a.id=n.id and a.tenant_id=${tenant}
      union
      select n.booking_id,'document',d.id,coalesce(nullif(d.number,''),nullif(d.filename,''),'Beleg')
      from source_nodes n join documents d on n.kind='document' and d.id=n.id and d.tenant_id=${tenant}
      union
      select n.booking_id,'import',a.entity_id,'Import'
      from source_nodes n join audit_events a on n.kind='import' and a.entity_id=n.id
        and a.tenant_id=${tenant} and a.entity='import' and a.action='committed'
    ), refs as (
      select distinct on (booking_id,kind,id) booking_id,kind,id,label
      from ref_candidates order by booking_id,kind,id,label
    ), source_documents as (
      select distinct n.booking_id,d.id,nullif(d.number,'') as number,nullif(d.filename,'') as filename,d.date
      from source_nodes n join documents d on n.kind='document' and d.id=n.id and d.tenant_id=${tenant}
    )
    select b.id as booking_id,
      coalesce((select jsonb_agg(jsonb_build_object('kind',r.kind,'id',r.id,'label',r.label) order by r.kind,r.id)
        from refs r where r.booking_id=b.id),'[]'::jsonb) as sources,
      coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'number',d.number,'filename',d.filename,'date',d.date) order by d.date nulls last,d.id)
        from source_documents d where d.booking_id=b.id),'[]'::jsonb) as documents,
      (exists(select 1 from source_nodes n join invoices i on n.kind='invoice' and i.id=n.id and i.tenant_id=${tenant}
        where n.booking_id=b.id and (i.pdf_sha256 is not null or i.xml_sha256 is not null))
      or exists(select 1 from source_nodes n join invoice_corrections c on n.kind='invoice_correction' and c.id=n.id and c.tenant_id=${tenant}
        where n.booking_id=b.id and (c.pdf_sha256 is not null or c.xml_sha256 is not null))) as has_invoice_original
    from bookings b where b.tenant_id=${tenant} and b.type='entry' and b.id=any(${uuidArray(ids)})`);
  return new Map(
    (result.rows as SourceBundle[]).map((row) => [row.booking_id, row]),
  );
}

/** IDs of the documents behind active entries, the same as in `documents` of
 * their journal rows. */
export async function journalDocumentIds(
  tx: Pick<DbExecutor, 'execute'>,
  tenant: string,
  ids: string[],
): Promise<Map<string, string[]>> {
  if (!ids.length) return new Map();
  const result = await tx.execute(sql`with recursive ${sourceCtes(tenant, ids)}
    select n.booking_id,array_agg(distinct d.id)::text[] as documents
    from source_nodes n join documents d on n.kind='document' and d.id=n.id and d.tenant_id=${tenant}
    where ${workflowRecordFilter('booking', sql`n.booking_id`)}
    group by n.booking_id`);
  return new Map(
    (result.rows as Array<{ booking_id: string; documents: string[] }>).map(
      (row) => [row.booking_id, row.documents],
    ),
  );
}

/** Documents and invoices behind entries, reached upstream through payment,
 * bank line, reversed entry, tax source or asset. Attachments of an invoice
 * are no bookkeeping evidence. */
export async function journalOriginals(
  tx: Pick<DbExecutor, 'execute'>,
  tenant: string,
  ids: string[],
): Promise<Map<string, { documents: string[]; invoices: string[] }>> {
  if (!ids.length) return new Map();
  const result = await tx.execute(sql`with recursive ${sourceCtes(tenant, ids)}
    select n.booking_id,
      coalesce(array_agg(distinct d.id::text) filter (where d.id is not null),'{}') as documents,
      coalesce(array_agg(distinct n.id::text) filter (where n.kind in ('invoice','invoice_correction')),'{}') as invoices
    from source_nodes n left join documents d on n.kind='document' and d.id=n.id and d.tenant_id=${tenant}
      and d.kind<>'invoice_attachment'
    group by n.booking_id`);
  return new Map(
    (
      result.rows as Array<{
        booking_id: string;
        documents: string[];
        invoices: string[];
      }>
    ).map(({ booking_id, ...originals }) => [booking_id, originals]),
  );
}

async function storedRows(
  tx: DbExecutor,
  tenant: string,
  ids: string[],
  includeArchived = false,
): Promise<StoredRow[]> {
  const result = await tx.execute(sql`with recursive ${importDirections(tenant)}
    select bookings.id,bookings.booking_date,bookings.tax_date,bookings.document_number,bookings.notes,
      bookings.rationale,bookings.currency,bookings.amount::numeric*coalesce(d.direction,1) as amount,
      bookings.tax_amount,bookings.tax_rate,bookings.status,bookings.posting_kind,${originProjection} as origin,
      bookings.journal_draft_version,bookings.journal_group_id,
      bookings.created_at,bookings.updated_at,bookings.posted_at,bookings.reversal_of,bookings.reversed_by,
      bookings.tax_category,bookings.tax_subcase,bookings.tax_rate_status,bookings.input_tax_deduction,
      bookings.input_tax_deduction_percent,bookings.input_tax_deduction_basis,bookings.input_tax_deduction_reason,
      bookings.tax_context,bookings.tax_model_version,bookings.tax_rule_version,bookings.tax_source_booking_id,
      ARRAY(select c.id from bookings c where c.tenant_id=bookings.tenant_id and c.tax_source_booking_id=bookings.id and ${workflowRecordFilter('booking', sql`c.id`)} order by c.id) as tax_component_ids,${capitalDisplayProjection},
      case when debit.id is null then null else jsonb_build_object('id',debit.id,'number',debit.number,'name',debit.name) end as debit_account,
      case when credit.id is null then null else jsonb_build_object('id',credit.id,'number',credit.number,'name',credit.name) end as credit_account,
      case when c.id is null then null else jsonb_build_object('id',c.id,'name',c.display_name) end as contact
    from bookings left join import_directions d on d.id=bookings.id
    left join chart_of_accounts debit on debit.id=bookings.coa_id and debit.tenant_id=bookings.tenant_id
    left join chart_of_accounts credit on credit.id=bookings.counter_coa_id and credit.tenant_id=bookings.tenant_id
    left join contacts c on c.id=bookings.contact_id and c.tenant_id=bookings.tenant_id
    where bookings.tenant_id=${tenant} and bookings.type='entry' and bookings.id=any(${uuidArray(ids)})
      and ${includeArchived ? sql`true` : workflowRecordFilter('booking', sql`bookings.id`)}
    order by array_position(${uuidArray(ids)},bookings.id),bookings.id`);
  const rows = result.rows as StoredRow[];
  validateCapitalDisplay(rows);
  return rows;
}
function publicRow(
  row: StoredRow,
  bundle: SourceBundle | undefined,
  removal: RemovalState,
): JournalRow {
  const amount = minor(row.amount);
  const tax = minor(row.tax_amount);
  const fields = readTaxFields(row);
  return {
    ...removal,
    id: row.id,
    booking_date: day(row.booking_date),
    tax_date: row.tax_date === null ? null : day(row.tax_date),
    document_number: row.document_number,
    notes: row.notes,
    rationale: row.rationale ?? '',
    currency: row.currency,
    amount,
    amount_eur: toEur(amount),
    tax_amount: tax,
    tax_amount_eur: toEur(tax),
    ...fields,
    tax_source_booking_id: row.tax_source_booking_id,
    tax_component_ids: row.tax_component_ids,
    lifecycle: row.status,
    journal_draft_version: row.journal_draft_version,
    journal_group_id: row.journal_group_id,
    posting_kind: row.posting_kind,
    origin: row.origin,
    created_at: timestamp(row.created_at),
    updated_at: timestamp(row.updated_at),
    posted_at: row.posted_at === null ? null : timestamp(row.posted_at),
    reversal_of: row.reversal_of,
    reversed_by: row.reversed_by,
    tax_category: row.tax_category,
    effective_tax_category: row.capital_display?.valid
      ? 'non-taxable-capital'
      : row.tax_category,
    capital_classification_id: row.capital_display?.id ?? null,
    debit_account: row.debit_account,
    credit_account: row.credit_account,
    contact: row.contact,
    sources: bundle?.sources ?? [],
    documents: bundle?.documents ?? [],
  };
}

/** Read-only, at most 100 IDs, deduplicated in selection order. Missing/foreign
 * IDs, removed entries and bank heads are omitted; exact-coverage callers must check.
 * Retained details and the archive list explicitly include archived selections.
 * The caller owns the transaction and its repeatable-read/read-only settings. */
export async function journalRows(
  tx: DbExecutor,
  tenant: string,
  ids: string[],
  includeArchived = false,
): Promise<JournalRow[]> {
  uuid(tenant, 'tenant');
  const selected = selection(ids);
  if (!selected.length) return [];
  const rows = await storedRows(tx, tenant, selected, includeArchived);
  const bundles = await sourceBundles(
    tx,
    tenant,
    rows.map((row) => row.id),
  );
  const removals = await readWorkflowRemovals(
    tx,
    'booking',
    rows.map((row) => row.id),
  );
  return rows.map((row) =>
    publicRow(row, bundles.get(row.id), workflowRemovalOf(removals, row.id)),
  );
}

/** Filters/count/pagination are SQL operations over entries, never merged bank
 * rows. Years cover the tenant's entire journal independently of filters/pages. */
export async function journalList(
  tx: DbExecutor,
  tenant: string,
  query: JournalQuery,
): Promise<JournalList> {
  uuid(tenant, 'tenant');
  const q = queryValues(query);
  const filters: SQL[] = [];
  if (q.lifecycle) filters.push(sql`j.status=${q.lifecycle}`);
  if (q.from) filters.push(sql`j.booking_date>=${q.from}::date`);
  if (q.to) filters.push(sql`j.booking_date<=${q.to}::date`);
  if (q.coa)
    filters.push(
      sql`(j.coa_id=${q.coa}::uuid or j.counter_coa_id=${q.coa}::uuid)`,
    );
  if (q.origin) filters.push(sql`j.origin=${q.origin}`);
  if (q.currency) filters.push(sql`j.currency=${q.currency}`);
  if (q.search) {
    // Treat SQL wildcard characters as text, not a second search language.
    const needle = `%${q.search.replace(/[\\%_]/g, '\\$&')}%`;
    filters.push(sql`(j.document_number ilike ${needle} or j.notes ilike ${needle}
      or exists(select 1 from contacts c where c.tenant_id=${tenant} and c.id=j.contact_id and c.display_name ilike ${needle})
      or exists(select 1 from chart_of_accounts a where a.tenant_id=${tenant} and a.id in (j.coa_id,j.counter_coa_id)
        and (a.number ilike ${needle} or a.name ilike ${needle})))`);
  }
  const sort = {
    booking_date: sql`j.booking_date`,
    amount: sql`j.amount`,
    document_number: sql`j.document_number`,
  }[q.sort];
  const direction = q.direction === 'asc' ? sql`asc` : sql`desc`;
  const result =
    await tx.execute(sql`with recursive ${importDirections(tenant)},
    journal as (
      select bookings.id,bookings.booking_date,bookings.document_number,bookings.notes,bookings.status,
        bookings.coa_id,bookings.counter_coa_id,bookings.contact_id,bookings.currency,
        bookings.amount::numeric*coalesce(d.direction,1) as amount,${originProjection} as origin
      from bookings left join import_directions d on d.id=bookings.id
      where bookings.tenant_id=${tenant} and bookings.type='entry'
        and ${workflowRecordFilter('booking', sql`bookings.id`, q.archived)}
    ), filtered as (select j.* from journal j where ${filters.length ? sql.join(filters, sql` and `) : sql`true`}),
    page_rows as (select j.id,row_number() over(order by ${sort} ${direction},j.id ${direction}) as position
      from filtered j order by ${sort} ${direction},j.id ${direction} limit ${q.limit} offset ${(q.page - 1) * q.limit})
    select (select count(*) from filtered) as total,
      coalesce((select jsonb_agg(id order by position) from page_rows),'[]'::jsonb) as ids,
      coalesce((select jsonb_agg(year order by year desc) from (
        select distinct extract(year from booking_date)::int as year from bookings
        where tenant_id=${tenant} and type='entry'
          and ${workflowRecordFilter('booking', sql`bookings.id`, q.archived)}
      ) available),'[]'::jsonb) as years`);
  const page = result.rows[0] as {
    total: string | number;
    ids: string[];
    years: number[];
  };
  return {
    items: await journalRows(tx, tenant, page.ids, q.archived),
    total: minor(page.total),
    page: q.page,
    page_size: q.limit,
    years: page.years,
  };
}

async function history(
  tx: DbExecutor,
  tenant: string,
  id: string,
): Promise<JournalHistoryEvent[]> {
  // Only events of this booking itself. Origin events (invoice, bank source)
  // stay on the origin record and are reached through its link.
  const result =
    await tx.execute(sql`select a.id,a.action,a.actor,a.occurred_at as created_at,a.reason from audit_events a
    where a.tenant_id=${tenant} and (
      (a.entity in ('booking','booking_document') and a.entity_id=${id}::uuid)
      or (a.entity in ('booking_document','capital_classification')
        and (a.before->>'booking_id'=${id} or a.after->>'booking_id'=${id}))
      or (a.entity='period_lock' and a.action='period.lock.committed'
        and jsonb_typeof(a.after->'ids')='array' and jsonb_exists(a.after->'ids', ${id}))
      or (a.entity='booking' and exists(select 1 from bookings b where b.tenant_id=${tenant} and b.id=${id}::uuid and b.reversed_by=a.entity_id))
      or (a.entity='booking' and a.action='booking.reversal.draft' and a.after->>'reversal_of'=${id})
    ) order by a.occurred_at,a.id`);
  // Deliberate allowlist. Audit before/after can contain originals and secrets.
  return (
    result.rows as Array<
      Omit<JournalHistoryEvent, 'created_at'> & { created_at: Timestamp }
    >
  ).map((event) => ({
    id: event.id,
    action: event.action,
    actor: event.actor,
    created_at: timestamp(event.created_at),
    reason: event.reason,
  }));
}

/** Detail hints are not a posting approval or a general document-byte check.
 * Capital decisions and ordinary advance provenance use their shared proof readers. */
export async function journalDetail(
  tx: DbExecutor,
  tenant: string,
  id: string,
): Promise<JournalDetail> {
  uuid(tenant, 'tenant');
  uuid(id, 'id');
  const stored = (await storedRows(tx, tenant, [id], true))[0];
  if (!stored) throw new NotFoundException({ error: 'not_found' });
  const bundle = (await sourceBundles(tx, tenant, [id])).get(stored.id);
  const row = publicRow(
    stored,
    bundle,
    await readWorkflowRemoval(tx, 'booking', id),
  );
  const state =
    await tx.execute(sql`select booking_evidence_status(b) as evidence_status,
    exists(select 1 from accounting_periods p where p.tenant_id=b.tenant_id and p.locked
      and p.period in (to_char(b.booking_date,'YYYY-MM'),to_char(coalesce(b.tax_date,b.booking_date),'YYYY-MM'))) as period_locked
    from bookings b where b.tenant_id=${tenant} and b.type='entry' and b.id=${id}::uuid`);
  const flags = state.rows[0] as {
    evidence_status: string;
    period_locked: boolean;
  };
  const issues: JournalIssue[] = [];
  const add = (code: string, message: string) => issues.push({ code, message });
  if (row.archived)
    return {
      ...row,
      history: await history(tx, tenant, id),
      issues: [
        {
          code: 'record_removed',
          message:
            'Diese Buchung wurde aus der aktiven Bearbeitung entfernt und bleibt nur lesbar.',
        },
      ],
    };
  if (!row.debit_account || !row.credit_account)
    add(
      'booking_accounts_required',
      'Für die Buchung fehlen vorhandene Soll- oder Habenkonten.',
    );
  else if (row.debit_account.id === row.credit_account.id)
    add(
      'booking_accounts_distinct',
      'Soll- und Habenkonto müssen verschieden sein.',
    );
  if (row.amount === 0)
    add('booking_amount_required', 'Der Buchungsbetrag ist null.');
  if (row.lifecycle === 'draft' && flags.period_locked)
    add('period_locked', 'Die Buchungs- oder Steuerperiode ist gesperrt.');
  if (
    row.tax_rate_status === 'unknown' ||
    row.input_tax_deduction === 'unknown' ||
    (row.tax_category === null && row.posting_kind === 'manual')
  )
    add(
      'tax_review_required',
      'Die steuerliche Einordnung ist noch zu prüfen.',
    );
  if (stored.capital_display && !stored.capital_display.valid)
    add(
      'capital_classification_evidence_invalid',
      'Die Kapital-Klassifikation ist nicht durch einen gültigen Originalnachweis bestätigt.',
    );
  if (row.currency !== 'EUR')
    add(
      'foreign_currency_not_converted',
      'Diese Währung wird in EUR-Auswertungen nicht automatisch umgerechnet.',
    );
  // The legacy source graph checks only the presence of archived invoice fields.
  // New advance roles need the same hash, tenant and creation-audit proof as
  // controls and posting, not an invoice link that can hide a missing proof.
  const advance = [
    'invoice-advance',
    'invoice-advance-vat',
    'invoice-advance-settlement',
  ].includes(row.posting_kind);
  const hasInvoiceOriginal = advance
    ? (await ordinaryAdvanceEvidence(tx, tenant, [id])).has(id)
    : bundle?.has_invoice_original;
  if (flags.evidence_status === 'missing' && advance && hasInvoiceOriginal)
    flags.evidence_status = 'generated_source';
  if (!row.documents.length && !hasInvoiceOriginal)
    add(
      'booking_evidence_required',
      'Über die vorhandenen Beziehungen ist kein Originalbeleg erreichbar. Den Ursprung und seine Nachweise prüfen.',
    );
  else if (flags.evidence_status === 'missing' && !hasInvoiceOriginal)
    add(
      'booking_evidence_review_required',
      'Belege sind verknüpft. Die erforderliche Nachweisprüfung ist damit noch nicht bestätigt.',
    );
  return {
    ...row,
    history: await history(tx, tenant, id),
    issues,
    reversal_draft_id: await reversalDraft(tx, tenant, id),
  };
}
