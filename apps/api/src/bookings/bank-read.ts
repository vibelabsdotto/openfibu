import { BadRequestException, NotFoundException } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { toEur } from '../money';
import {
  readNoVatPurchasePlans,
  type NoVatPurchasePlans,
} from './no-vat-purchase';
import type { DbExecutor } from '../common/audit';
import {
  readWorkflowRemoval,
  readWorkflowRemovals,
  workflowRemovalOf,
  workflowRecordFilter,
} from '../common/workflow-removal';
import { readTaxFields } from '../ustva/tax-source';
import type { TaxFields } from '../common/tax-cases';
import {
  bankAccountSql,
  draftTaxPlanSql,
  type BankAllocationEntryEffect,
} from './bank-allocation';

type RemovalState = Awaited<ReturnType<typeof readWorkflowRemoval>>;

/**
 * Tabellenfähiges Lesemodell für erfasste Bankquellen (CONTRACT §2/`bookings`).
 *
 * Eine Zeile je `bookings.type='bank'` aller Importläufe. Die fachlichen
 * Statuswerte stammen ausschließlich aus dem vorhandenen SQL-Vertrag
 * `booking_bank_lifecycle(bookings)`; der bankwirksame Rest wird mit derselben
 * signierten Pair-Ledger-Regel samt Stornoketten abgeleitet. Noch nicht
 * materialisierte Steuerzeilen werden für Entwürfe reserviert. Keine neue
 * Tabelle, keine Zusammenführung roher Importvorschauen.
 */

export type AllocationStatus = 'unassigned' | 'partial' | 'complete';
export type JournalStatus = 'unposted' | 'partial' | 'posted';

export interface BankAccountRef {
  id: string;
  name: string;
  skr_account: string;
  /** SKR-Konto der Bankseite, aufgelöst über `bank_accounts.skr_account`. */
  coa_id: string | null;
}

export interface BankTransactionDocument {
  id: string;
  kind: 'document' | 'bank_source' | 'invoice_attachment';
  number: string;
  date: string;
  filename: string;
  info: string;
}

/** Beleg an einer zugeordneten Buchung des Umsatzes (Herkunft „über Buchung“). */
export interface BankTransactionEntryDocument extends BankTransactionDocument {
  booking_id: string;
}

/**
 * Belegstatus eines Umsatzes: direkte Belege am Bankkopf plus Belege aller
 * aktiven zugeordneten Buchungen, jeweils nur gewöhnliche Belege
 * (`kind='document'`). Bankimport-Nachweise und Rechnungsanhänge zählen
 * nicht; ein Rechnungsanhang ist kein Buchungsoriginal. Eine
 * zugeordnete Rechnungszahlung ist durch die Rechnung selbst belegt. Spalte
 * (`has_documents`) und Filter (`documents=present|missing`) verwenden genau
 * diesen Ausdruck.
 */
export function bankHasDocumentsSql(bank: SQL = sql`b`): SQL {
  return sql`(exists(select 1 from booking_documents bd
    join documents d on d.tenant_id=bd.tenant_id and d.id=bd.document_id
    where bd.tenant_id=${bank}.tenant_id and d.kind='document'
      and (bd.booking_id=${bank}.id or exists(select 1 from bookings e
        where e.tenant_id=${bank}.tenant_id and e.id=bd.booking_id and e.type='entry'
          and e.parent_booking_id=${bank}.id and ${workflowRecordFilter('booking', sql`e.id`)})))
    or exists(select 1 from invoice_payments p where p.tenant_id=${bank}.tenant_id and p.booking_id=${bank}.id)
    or exists(select 1 from bookings e where e.tenant_id=${bank}.tenant_id and e.type='entry'
      and e.parent_booking_id=${bank}.id and (e.invoice_id is not null or e.invoice_payment_id is not null)
      and ${workflowRecordFilter('booking', sql`e.id`)}))`;
}

export interface BankTransactionRow extends RemovalState {
  id: string;
  booking_date: string;
  amount: number;
  amount_eur: string;
  currency: string;
  notes: string;
  document_number: string;
  counterparty_name: string;
  counterparty_iban: string;
  purpose: string;
  bank_reference: string | null;
  /** Importlauf, aus dem der Umsatz stammt (`bank_transactions.run_id`); null ohne Bankabruf. */
  import_run_id: string | null;
  bank_account: BankAccountRef | null;
  /** Effektive Bankseite nach derselben Auflösung wie `booking_bank_lifecycle`. */
  bank_coa_id: string | null;
  documents: BankTransactionDocument[];
  /** Belege an zugeordneten Buchungen, ohne Bankimport-Nachweis. */
  entry_documents: BankTransactionEntryDocument[];
  /** Direkter Beleg oder Beleg an einer zugeordneten Buchung vorhanden. */
  has_documents: boolean;
  allocation_status: AllocationStatus;
  journal_status: JournalStatus;
  /** Gespeicherter Nachweisstatus der Bankquelle, keine neue Byteprüfung. */
  source_evidence_status: string;
  /** Signierte Journalwirkung samt noch nicht materialisierter Entwurfssteuer. */
  allocated: number;
  ledger_allocated: number;
  reserved_tax: number;
  allocation_valid: boolean;
  remainder: number;
  remainder_eur: string;
  created_at: string;
  updated_at: string;
}

export interface BankTransactionEntry extends TaxFields {
  id: string;
  parent_booking_id: string | null;
  lifecycle: string;
  journal_draft_version: string | null;
  journal_group_id: string | null;
  posting_kind: string;
  booking_date: string;
  amount: number;
  amount_eur: string;
  tax_amount: number;
  tax_amount_eur: string;
  currency: string;
  document_number: string;
  notes: string;
  /** Herleitung, getrennt vom Buchungstext (`bookings.rationale`). */
  rationale: string;
  coa_id: string | null;
  counter_coa_id: string | null;
  debit_account: { id: string; number: string; name: string } | null;
  credit_account: { id: string; number: string; name: string } | null;
  posted_at: string | null;
  /** Tatsächlich am Satz verknüpfte Belege (nicht über den Kopf geerbt). */
  document_ids: string[];
  allocation_effect: number;
}

export interface BankTransactionDetail extends BankTransactionRow {
  entries: BankTransactionEntry[];
  import_source: {
    run_id: string;
    transaction_id: string;
    document_id: string;
  } | null;
}

export interface BankTransactionList {
  items: BankTransactionRow[];
  total: number;
  page: number;
  page_size: number;
}

export interface BankTransactionQuery {
  archived?: string;
  search?: string;
  from?: string;
  to?: string;
  bank_account?: string;
  allocation?: string;
  journal?: string;
  documents?: string;
  sort?: string;
  direction?: string;
  page?: string | number;
  limit?: string | number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const QUERY_FIELDS = new Set([
  'archived',
  'search',
  'from',
  'to',
  'bank_account',
  'allocation',
  'journal',
  'documents',
  'sort',
  'direction',
  'page',
  'limit',
]);
const ALLOCATION: readonly AllocationStatus[] = [
  'unassigned',
  'partial',
  'complete',
];
const JOURNAL: readonly JournalStatus[] = ['unposted', 'partial', 'posted'];

function invalid(field: string): never {
  throw new BadRequestException({ error: 'bad_request', field });
}
function uuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID.test(value)) invalid(field);
  return value;
}
function optionalText(
  value: unknown,
  field: string,
  max = 200,
): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length > max || value.includes('\0'))
    invalid(field);
  return value;
}
function day(value: unknown, field: string): string | undefined {
  const result = optionalText(value, field, 10);
  if (result === undefined) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(result)) invalid(field);
  const parsed = new Date(`${result}T00:00:00.000Z`);
  if (
    !Number.isFinite(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== result
  )
    invalid(field);
  return result;
}
function choice<T extends string>(
  value: unknown,
  field: string,
  options: readonly T[],
): T | undefined {
  const result = optionalText(value, field);
  if (result === undefined) return undefined;
  if (!options.includes(result as T)) invalid(field);
  return result as T;
}
export function positiveInteger(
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

export interface BankQueryValues {
  archived: boolean;
  search?: string;
  from?: string;
  to?: string;
  bankAccount?: string;
  /** `open` = noch nicht vollständig zugeordnet (unassigned oder partial). */
  allocation?: AllocationStatus | 'open';
  journal?: JournalStatus;
  documents?: 'present' | 'missing';
  sort: 'booking_date' | 'amount';
  direction: 'asc' | 'desc';
  page: number;
  limit: number;
}

export function bankQueryValues(query: BankTransactionQuery): BankQueryValues {
  if (!query || typeof query !== 'object' || Array.isArray(query))
    invalid('query');
  for (const field of Object.keys(query))
    if (!QUERY_FIELDS.has(field)) invalid(field);
  const from = day(query.from, 'from');
  const to = day(query.to, 'to');
  if (from && to && from > to) invalid('to');
  return {
    archived:
      choice(query.archived, 'archived', ['true', 'false'] as const) === 'true',
    search: optionalText(query.search, 'search', 200),
    from,
    to,
    bankAccount:
      query.bank_account === undefined
        ? undefined
        : uuid(query.bank_account, 'bank_account'),
    allocation: choice(query.allocation, 'allocation', [
      ...ALLOCATION,
      'open',
    ] as const),
    journal: choice(query.journal, 'journal', JOURNAL),
    documents: choice(query.documents, 'documents', [
      'present',
      'missing',
    ] as const),
    sort:
      choice(query.sort, 'sort', ['booking_date', 'amount'] as const) ??
      'booking_date',
    direction:
      choice(query.direction, 'direction', ['asc', 'desc'] as const) ?? 'desc',
    page: positiveInteger(query.page, 'page', 1, 2147483647),
    limit: positiveInteger(query.limit, 'limit', 25, 100),
  };
}

const minor = (value: number | string | null | undefined): number =>
  Math.trunc(Number(value ?? 0));
const timestamp = (value: Date | string): string =>
  value instanceof Date ? value.toISOString() : String(value);
const isoDay = (value: Date | string): string =>
  value instanceof Date
    ? value.toISOString().slice(0, 10)
    : String(value).slice(0, 10);

/**
 * Rows for a page of bank sources, set-based: one statement for all rows,
 * no per-row `booking_bank_lifecycle` / `booking_evidence_status` call.
 *
 * - Allocation: the same family/evaluated/roots/state rules as
 *   `bankAllocationSql` without exclusion; the write-only snapshot and
 *   fingerprint are not built.
 * - Lifecycle: `booking_bank_lifecycle(b)` without cutoff. Its family follows
 *   reversal chains through archived rows; the allocation family stops there.
 *   One recursion carries both, `retained` marks the allocation subset. Like
 *   the SQL function (drizzle/0075), completeness counts the reserved draft
 *   tax legs (`projected.tax_effect`), never for the journal status.
 * - Evidence: `booking_evidence_status`, evaluated once per needed booking
 *   (bank rows and posted/reversed family rows). The stored original is
 *   decoded and hashed only for candidates that pass every other check.
 *
 * `page` yields `(id, ord)` of bookings of this tenant; output is in `ord`.
 */
function bankRowsSql(
  plans: NoVatPurchasePlans,
  tenant: string,
  page: SQL,
): SQL {
  const active = (id: SQL) => workflowRecordFilter('booking', id);
  const onBank = (bank: SQL, coa: SQL) =>
    sql`${coa} in (select ba.id from bank_account ba where ba.bank_id=${bank})`;
  return sql`with recursive page as materialized (${page}),
  bank as materialized (
    select p.ord,b.* from page p join bookings b on b.tenant_id=${tenant} and b.id=p.id
  ), bank_account as materialized (
    select b.id as bank_id,a.id from bank b join chart_of_accounts a on a.tenant_id=b.tenant_id and
      (a.id=b.coa_id or (b.coa_id is null and exists(
        select 1 from bank_accounts ba where ba.tenant_id=b.tenant_id and ba.id=b.bank_account_id and ba.skr_account=a.number)))
  ), family as (
    select b.id as bank_id,e.id as root_id,e.id as node_id,e.reversed_by as next_id,array[e.id] as path,
      case when e.posting_kind='import' and e.amount<0 then -1 else 1 end as direction,
      e.posting_kind='import' as import_chain,true as retained
    from bank b join bookings e on e.tenant_id=b.tenant_id and e.parent_booking_id=b.id
    where e.reversal_of is null and ${active(sql`e.id`)}
    union all
    select f.bank_id,f.root_id,r.id,r.reversed_by,f.path||r.id,
      case when f.import_chain and r.posting_kind='import' then f.direction else 1 end,
      f.import_chain and r.posting_kind='import',
      f.retained and ${active(sql`r.id`)}
    from family f join bookings r on r.tenant_id=${tenant} and r.id=f.next_id
    where not r.id=any(f.path)
  ), evaluated as materialized (
    select f.bank_id,f.root_id,f.retained,e.id,
      case when ${onBank(sql`f.bank_id`, sql`e.coa_id`)} then f.direction*e.amount::numeric
        when ${onBank(sql`f.bank_id`, sql`e.counter_coa_id`)} then -f.direction*e.amount::numeric else 0 end as effect,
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
      e.status in ('posted','reversed') as posted_status,
      case when f.retained then ${draftTaxPlanSql(sql`e`, plans)} end as tax_plan
    from family f join bank b on b.id=f.bank_id join bookings e on e.tenant_id=b.tenant_id and e.id=f.node_id
  ), projected as materialized (
    select v.bank_id,v.root_id,v.id,v.effect,v.valid,v.tax_plan,
      coalesce((select sum(case when ${onBank(sql`v.bank_id`, sql`p.coa_id`)} then p.amount
        when ${onBank(sql`v.bank_id`, sql`p.counter_coa_id`)} then -p.amount else 0 end)
        from jsonb_to_recordset(v.tax_plan->'components') as p(coa_id uuid,counter_coa_id uuid,amount numeric,parent_booking_id uuid)
        where p.parent_booking_id=v.bank_id),0) as tax_effect
    from evaluated v where v.retained
  ), alloc_roots as (
    select bank_id,root_id,coalesce(sum(effect),0) as effect,coalesce(bool_and(valid),true) as valid,
      coalesce(sum(tax_effect),0) as tax_effect,
      bool_and(jsonb_array_length(tax_plan->'blocking_issues')=0) as tax_valid
    from projected group by bank_id,root_id
  ), evidence_target as materialized (
    select x.id,x.type='entry' and booking_evidence_generated(x) as generated,x
    from bookings x where x.tenant_id=${tenant}
      and x.id in (select id from bank union select id from evaluated where posted_status)
  ), evidence as materialized (
    select c.booking_id,c.kind,c.reviewed_at from (
      select e.booking_id,e.kind,e.reviewed_at,e.document_bytes,e.document_sha256,
        decode(e.content_base64,'base64') as content
      from evidence_target t join booking_evidence e on e.tenant_id=(t.x).tenant_id and e.booking_id=t.id
      where not t.generated and e.kind in ('original','internal_exception')
        and e.booking_snapshot=booking_evidence_snapshot(t.x)
        and exists(select 1 from documents d join booking_documents l on l.tenant_id=d.tenant_id and l.document_id=d.id
          where d.tenant_id=e.tenant_id and d.id=e.document_id and l.booking_id=e.booking_id
            and d.content_sha256=e.document_sha256 and d.bytes=e.document_bytes and d.path<>'')
      offset 0) c
    where octet_length(c.content)=c.document_bytes and encode(sha256(c.content),'hex')=c.document_sha256
  ), evidence_status as materialized (
    select t.id,case when t.generated then 'generated_source' else coalesce((
      select case v.kind when 'original' then 'verified_original' else 'internal_exception' end
      from evidence v where v.booking_id=t.id
      order by case v.kind when 'internal_exception' then 0 else 1 end,v.reviewed_at desc limit 1),'missing') end as status
    from evidence_target t
  ), life_roots as (
    select v.bank_id,v.root_id,coalesce(sum(v.effect+v.tax_effect),0) as effect,
      coalesce(sum(v.effect) filter(where v.valid and v.posted),0) as posted_effect,
      coalesce(bool_and(v.valid),true) as valid,coalesce(bool_and(v.valid and v.posted),true) as posted
    from (select v.bank_id,v.root_id,v.effect,coalesce(p.tax_effect,0) as tax_effect,v.valid,v.posted_status and s.status<>'missing' as posted
      from evaluated v left join evidence_status s on s.id=v.id
      left join projected p on p.bank_id=v.bank_id and p.id=v.id) v
    group by v.bank_id,v.root_id
  ), state as (
    select b.id as bank_id,alloc.*,life.*,
      (select id from bank_account ba where ba.bank_id=b.id order by id limit 1) as bank_coa_id,
      (select coalesce(jsonb_agg(jsonb_build_object('id',v.id,'root_id',v.root_id,'source_effect',v.effect,'tax_effect',v.tax_effect,
        'effect',v.effect+v.tax_effect,'valid',v.valid) order by v.root_id,v.id),'[]'::jsonb) from projected v where v.bank_id=b.id) as entry_effects
    from bank b
    cross join lateral (
      select coalesce(sum(r.effect),0) as ledger_allocated,coalesce(sum(r.tax_effect),0) as reserved_tax,
        (${active(sql`b.id`)}
         and b.amount<>0 and b.parent_booking_id is null and b.reversal_of is null and b.reversed_by is null
         and b.status<>'reversed' and (select count(*) from bank_account ba where ba.bank_id=b.id)=1
         and not exists(select 1 from bookings e where e.tenant_id=b.tenant_id and e.parent_booking_id=b.id
           and ${active(sql`e.id`)} and not exists(select 1 from projected v where v.bank_id=b.id and v.id=e.id))
         and coalesce(bool_and(r.valid and r.tax_valid and (r.effect+r.tax_effect=0 or sign(r.effect+r.tax_effect)=sign(b.amount::numeric))),true)) is true as valid
      from alloc_roots r where r.bank_id=b.id) alloc
    cross join lateral (
      select (select count(*) from bookings e where e.tenant_id=b.tenant_id and e.parent_booking_id=b.id and ${active(sql`e.id`)}) as total,
        count(*) filter(where r.posted_effect<>0) as posted,
        (count(*)>0 and b.amount<>0 and b.parent_booking_id is null and b.reversal_of is null and b.reversed_by is null
         and b.status<>'reversed' and (select count(*) from bank_account ba where ba.bank_id=b.id)=1
         and not exists(select 1 from bookings e where e.tenant_id=b.tenant_id and e.parent_booking_id=b.id
           and ${active(sql`e.id`)} and not exists(select 1 from evaluated v where v.bank_id=b.id and v.id=e.id))
         and bool_and(r.valid and (r.effect=0 or sign(r.effect)=sign(b.amount::numeric)))
         and sum(r.effect)=b.amount::numeric) is true as complete,
        bool_and(r.posted) is true as journal_complete
      from life_roots r where r.bank_id=b.id) life
  )
  select b.id,b.booking_date,b.amount,b.currency,b.bank_account_id,b.coa_id,b.notes,
    b.document_number,b.foreign_iban,b.created_at,b.updated_at,
    st.bank_coa_id,
    case when b.type<>'bank' then jsonb_build_object('allocation_status',null,'journal_status',null)
      else jsonb_build_object(
        'allocation_status',case when st.complete then 'complete' when st.total=0 then 'unassigned' else 'partial' end,
        'journal_status',case when st.complete and st.journal_complete and es.status<>'missing' then 'posted'
          when st.posted>0 then 'partial' else 'unposted' end) end as bank_lifecycle,
    es.status as source_evidence_status,
    bt.value_date,bt.counterparty_name,bt.purpose,bt.bank_reference,bt.run_id as import_run_id,
    case when ba.id is null then null else jsonb_build_object('id',ba.id,'name',ba.name,'skr_account',ba.skr_account,'coa_id',st.bank_coa_id) end as bank_account,
    coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'kind',d.kind,'number',d.number,'date',d.date,'filename',d.filename,'info',d.info) order by d.date desc,d.id)
      from booking_documents bd join documents d on d.tenant_id=bd.tenant_id and d.id=bd.document_id
      where bd.tenant_id=b.tenant_id and bd.booking_id=b.id),'[]'::jsonb) as documents,
    coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'kind',d.kind,'number',d.number,'date',d.date,'filename',d.filename,'info',d.info,'booking_id',e.id) order by d.date desc,d.id,e.id)
      from bookings e join booking_documents bd on bd.tenant_id=e.tenant_id and bd.booking_id=e.id
      join documents d on d.tenant_id=bd.tenant_id and d.id=bd.document_id
      where e.tenant_id=b.tenant_id and e.type='entry' and e.parent_booking_id=b.id and ${active(sql`e.id`)}
        and d.kind='document'),'[]'::jsonb) as entry_documents,
    ${bankHasDocumentsSql(sql`b`)} as has_documents,
    st.ledger_allocated+st.reserved_tax as allocated,st.ledger_allocated,st.reserved_tax,st.valid as allocation_valid,st.entry_effects
  from bank b
  join state st on st.bank_id=b.id
  left join evidence_status es on es.id=b.id
  left join bank_accounts ba on ba.tenant_id=b.tenant_id and ba.id=b.bank_account_id
  left join bank_transactions bt on bt.tenant_id=b.tenant_id and bt.booking_id=b.id
  order by b.ord`;
}

interface RawRow {
  id: string;
  booking_date: Date | string;
  amount: number | string;
  currency: string;
  bank_lifecycle: {
    allocation_status: AllocationStatus | null;
    journal_status: JournalStatus | null;
  } | null;
  source_evidence_status: string;
  value_date: Date | string | null;
  counterparty_name: string | null;
  purpose: string | null;
  bank_reference: string | null;
  import_run_id: string | null;
  bank_account: BankAccountRef | null;
  bank_coa_id: string | null;
  documents: BankTransactionDocument[] | null;
  entry_documents: BankTransactionEntryDocument[] | null;
  has_documents: boolean | null;
  allocated: number | string;
  ledger_allocated: number | string;
  reserved_tax: number | string;
  allocation_valid: boolean;
  entry_effects: BankAllocationEntryEffect[];
  notes: string | null;
  document_number: string | null;
  foreign_iban: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

function mapRow(row: RawRow, removal: RemovalState): BankTransactionRow {
  const amount = minor(row.amount);
  const allocated = minor(row.allocated);
  const remainder = amount - allocated;
  const importRunId =
    row.import_run_id === null || row.import_run_id === undefined
      ? null
      : String(row.import_run_id);
  return {
    ...removal,
    // `bank_import` (workflow-delete-reasons): der Rückweg ist der ganze Lauf.
    delete_block_source:
      removal.delete_block_reason === 'bank_import' && importRunId
        ? { type: 'bank_import', id: importRunId }
        : (removal.delete_block_source ?? null),
    id: String(row.id),
    booking_date: isoDay(row.booking_date),
    amount,
    amount_eur: toEur(amount),
    currency: String(row.currency ?? 'EUR'),
    notes: String(row.notes ?? ''),
    document_number: String(row.document_number ?? ''),
    counterparty_name: String(row.counterparty_name ?? ''),
    counterparty_iban: String(row.foreign_iban ?? ''),
    purpose: String(row.purpose ?? ''),
    bank_reference:
      row.bank_reference === null ? null : String(row.bank_reference),
    import_run_id: importRunId,
    bank_account: row.bank_account ?? null,
    bank_coa_id:
      row.bank_coa_id === null || row.bank_coa_id === undefined
        ? null
        : String(row.bank_coa_id),
    documents: (row.documents ?? []).map((d) => ({
      id: String(d.id),
      kind: d.kind,
      number: String(d.number ?? ''),
      date: d.date === null ? '' : isoDay(d.date),
      filename: String(d.filename ?? ''),
      info: String(d.info ?? ''),
    })),
    entry_documents: (row.entry_documents ?? []).map((d) => ({
      id: String(d.id),
      kind: d.kind,
      number: String(d.number ?? ''),
      date: d.date === null ? '' : isoDay(d.date),
      filename: String(d.filename ?? ''),
      info: String(d.info ?? ''),
      booking_id: String(d.booking_id),
    })),
    has_documents: row.has_documents === true,
    allocation_status: row.bank_lifecycle?.allocation_status ?? 'unassigned',
    journal_status: row.bank_lifecycle?.journal_status ?? 'unposted',
    source_evidence_status: row.source_evidence_status,
    allocated,
    ledger_allocated: minor(row.ledger_allocated),
    reserved_tax: minor(row.reserved_tax),
    allocation_valid: row.allocation_valid,
    remainder,
    remainder_eur: toEur(remainder),
    created_at: timestamp(row.created_at),
    updated_at: timestamp(row.updated_at),
  };
}

function filters(tenant: string, q: BankQueryValues): SQL[] {
  const conditions: SQL[] = [
    sql`b.tenant_id=${tenant}`,
    sql`b.type='bank'`,
    workflowRecordFilter('booking', sql`b.id`, q.archived),
  ];
  if (q.from) conditions.push(sql`b.booking_date>=${q.from}`);
  if (q.to) conditions.push(sql`b.booking_date<=${q.to}`);
  if (q.bankAccount)
    conditions.push(sql`b.bank_account_id=${q.bankAccount}::uuid`);
  if (q.allocation === 'open')
    conditions.push(
      sql`booking_bank_lifecycle(b)->>'allocation_status'<>'complete'`,
    );
  else if (q.allocation)
    conditions.push(
      sql`booking_bank_lifecycle(b)->>'allocation_status'=${q.allocation}`,
    );
  if (q.journal)
    conditions.push(
      sql`booking_bank_lifecycle(b)->>'journal_status'=${q.journal}`,
    );
  if (q.documents === 'present') conditions.push(bankHasDocumentsSql(sql`b`));
  if (q.documents === 'missing')
    conditions.push(sql`not ${bankHasDocumentsSql(sql`b`)}`);
  if (q.search) {
    // SQL-Platzhalter bleiben Text, damit die Suche keine zweite Sprache wird.
    const needle = `%${q.search.replace(/[\\%_]/g, '\\$&')}%`;
    conditions.push(sql`(b.notes ilike ${needle} or b.document_number ilike ${needle}
      or b.foreign_iban ilike ${needle}
      or exists(select 1 from bank_transactions bt2 where bt2.tenant_id=b.tenant_id and bt2.booking_id=b.id
        and (bt2.counterparty_name ilike ${needle} or bt2.purpose ilike ${needle} or bt2.bank_reference ilike ${needle}))
      or exists(select 1 from booking_documents bd join documents d on d.tenant_id=bd.tenant_id and d.id=bd.document_id
        join bookings linked on linked.tenant_id=bd.tenant_id and linked.id=bd.booking_id
        where bd.tenant_id=b.tenant_id and (linked.id=b.id or linked.parent_booking_id=b.id)
          and (d.number ilike ${needle} or d.filename ilike ${needle}))
      or exists(select 1 from bookings e where e.tenant_id=b.tenant_id and e.parent_booking_id=b.id
        and e.document_number ilike ${needle})
      or exists(select 1 from invoices i where i.tenant_id=b.tenant_id and i.number ilike ${needle} and (
        exists(select 1 from invoice_payments p where p.tenant_id=b.tenant_id and p.invoice_id=i.id and p.booking_id=b.id)
        or exists(select 1 from invoice_service_events ev where ev.tenant_id=b.tenant_id and ev.invoice_id=i.id and ev.source_bank_id=b.id)
        or exists(select 1 from bookings e where e.tenant_id=b.tenant_id and e.parent_booking_id=b.id and (
          e.invoice_id=i.id
          or exists(select 1 from invoice_payments p where p.tenant_id=e.tenant_id and p.invoice_id=i.id
            and (p.id=e.invoice_payment_id or p.booking_id=e.id))
          or exists(select 1 from invoice_service_events ev where ev.tenant_id=e.tenant_id and ev.invoice_id=i.id
            and ev.id=e.monthly_service_event_id))))))`);
  }
  return conditions;
}

/** Serverseitige Pagination über den gesamten gefilterten Bestand. */
export async function bankTransactionList(
  tx: DbExecutor,
  tenant: string,
  query: BankTransactionQuery,
): Promise<BankTransactionList> {
  uuid(tenant, 'tenant');
  const q = bankQueryValues(query);
  const where = sql.join(filters(tenant, q), sql` and `);
  const sort = q.sort === 'amount' ? sql`b.amount` : sql`b.booking_date`;
  const direction = q.direction === 'asc' ? sql`asc` : sql`desc`;
  const count = await tx.execute(
    sql`select count(*)::int as total from bookings b where ${where}`,
  );
  const total = Number((count.rows[0] as { total: number }).total);
  const plans = await readNoVatPurchasePlans(tx, tenant);
  const result = await tx.execute(
    bankRowsSql(
      plans,
      tenant,
      sql`select b.id,row_number() over (order by ${sort} ${direction},b.id ${direction}) as ord
      from bookings b where ${where}
      order by ${sort} ${direction},b.id ${direction} limit ${q.limit} offset ${(q.page - 1) * q.limit}`,
    ),
  );
  const rows = result.rows as RawRow[];
  const removals = await readWorkflowRemovals(
    tx,
    'booking',
    rows.map((row) => row.id),
  );
  return {
    items: rows.map((row) => mapRow(row, workflowRemovalOf(removals, row.id))),
    total,
    page: q.page,
    page_size: q.limit,
  };
}

interface RawEntryRow {
  [key: string]: unknown;
  id: string;
  status: string | null;
  journal_draft_version: string | null;
  journal_group_id: string | null;
  posting_kind: string | null;
  parent_booking_id: string | null;
  booking_date: Date | string;
  amount: number | string;
  tax_amount: number | string;
  currency: string | null;
  document_number: string | null;
  notes: string | null;
  coa_id: string | null;
  counter_coa_id: string | null;
  posted_at: Date | string | null;
  debit_account: BankTransactionEntry['debit_account'] | null;
  credit_account: BankTransactionEntry['credit_account'] | null;
  document_ids: string[] | null;
}

async function entryRows(
  tx: DbExecutor,
  tenant: string,
  bankId: string,
  entryEffects: BankAllocationEntryEffect[],
): Promise<BankTransactionEntry[]> {
  const effects = new Map(entryEffects.map((e) => [e.id, Number(e.effect)]));
  const familyIds = entryEffects.map((e) => e.id);
  const result = await tx.execute(sql`select e.*,
    case when a.id is null then null else jsonb_build_object('id',a.id,'number',a.number,'name',a.name) end as debit_account,
    case when k.id is null then null else jsonb_build_object('id',k.id,'number',k.number,'name',k.name) end as credit_account,
    coalesce((select jsonb_agg(bd.document_id) from booking_documents bd where bd.tenant_id=e.tenant_id and bd.booking_id=e.id),'[]'::jsonb) as document_ids
    from bookings e
    left join chart_of_accounts a on a.tenant_id=e.tenant_id and a.id=e.coa_id
    left join chart_of_accounts k on k.tenant_id=e.tenant_id and k.id=e.counter_coa_id
    where e.tenant_id=${tenant} and e.type='entry'
      and ${workflowRecordFilter('booking', sql`e.id`)}
      and (e.parent_booking_id=${bankId}::uuid or e.id=any(array[${sql.join(
        familyIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      )}]::uuid[]))
    order by e.created_at,e.id`);
  return (result.rows as RawEntryRow[]).map((row) => {
    const amount = minor(row.amount);
    const taxAmount = minor(row.tax_amount);
    const coaId = row.coa_id === null ? null : String(row.coa_id);
    const counterCoaId =
      row.counter_coa_id === null ? null : String(row.counter_coa_id);
    const effect = effects.get(row.id) ?? 0;
    return {
      ...readTaxFields(row),
      id: String(row.id),
      parent_booking_id:
        row.parent_booking_id === null ? null : String(row.parent_booking_id),
      lifecycle: row.status ?? 'draft',
      journal_draft_version: row.journal_draft_version ?? null,
      journal_group_id: row.journal_group_id ?? null,
      posting_kind: row.posting_kind ?? 'manual',
      booking_date: isoDay(row.booking_date),
      amount,
      amount_eur: toEur(amount),
      tax_amount: taxAmount,
      tax_amount_eur: toEur(taxAmount),
      currency: row.currency ?? 'EUR',
      document_number: row.document_number ?? '',
      notes: row.notes ?? '',
      rationale: typeof row.rationale === 'string' ? row.rationale : '',
      coa_id: coaId,
      counter_coa_id: counterCoaId,
      debit_account: row.debit_account ?? null,
      credit_account: row.credit_account ?? null,
      posted_at:
        row.posted_at === null || row.posted_at === undefined
          ? null
          : timestamp(row.posted_at),
      document_ids: Array.isArray(row.document_ids)
        ? row.document_ids.map(String)
        : [],
      allocation_effect: effect,
    };
  });
}

/** Einzelne Bankquelle mit Kindern. Fremde IDs bleiben `not_found`. */
export async function bankTransactionDetail(
  tx: DbExecutor,
  tenant: string,
  id: string,
): Promise<BankTransactionDetail> {
  uuid(tenant, 'tenant');
  uuid(id, 'id');
  const result = await tx.execute(
    bankRowsSql(
      await readNoVatPurchasePlans(tx, tenant),
      tenant,
      sql`select b.id,1 as ord from bookings b where b.tenant_id=${tenant} and b.type='bank' and b.id=${id}::uuid`,
    ),
  );
  const row = (result.rows as RawRow[])[0];
  if (!row) throw new NotFoundException({ error: 'not_found' });
  const mapped = mapRow(row, await readWorkflowRemoval(tx, 'booking', row.id));
  const entries = await entryRows(tx, tenant, id, row.entry_effects);
  const source =
    await tx.execute(sql`select t.run_id,t.id as transaction_id,s.document_id
    from bank_transactions t
    join bank_sources s on s.tenant_id=t.tenant_id and s.id=t.source_id and s.run_id=t.run_id
    where t.tenant_id=${tenant} and t.booking_id=${id}::uuid`);
  const importSource = source.rows[0] as
    BankTransactionDetail['import_source'] | undefined;
  return { ...mapped, entries, import_source: importSource ?? null };
}

/** Effektive Bankseite eines Bankkopfs — dieselbe Auflösung wie im Lesemodell. */
export async function bankSourceCoaId(
  tx: DbExecutor,
  tenant: string,
  bookingId: string,
): Promise<string | null> {
  const result =
    await tx.execute(sql`select bank_coa.id as coa_id from bookings b
    left join lateral (${bankAccountSql()} order by a.id limit 1) bank_coa on true
    where b.tenant_id=${tenant} and b.type='bank' and b.id=${bookingId}::uuid
      and ${workflowRecordFilter('booking', sql`b.id`)}`);
  const row = result.rows[0] as { coa_id: string | null } | undefined;
  return row?.coa_id ?? null;
}
