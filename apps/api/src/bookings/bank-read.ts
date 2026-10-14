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
  bankAllocationSql,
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
  bank_account: BankAccountRef | null;
  /** Effektive Bankseite nach derselben Auflösung wie `booking_bank_lifecycle`. */
  bank_coa_id: string | null;
  documents: BankTransactionDocument[];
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

export interface BankQueryValues {
  archived: boolean;
  search?: string;
  from?: string;
  to?: string;
  bankAccount?: string;
  allocation?: AllocationStatus;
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
    allocation: choice(query.allocation, 'allocation', ALLOCATION),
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
 * Eine Zeile je Bankquelle; derselbe Allokationskern wie Vorschau und Writer.
 */
function rowProjection(plans: NoVatPurchasePlans): SQL {
  return sql`select b.id,b.booking_date,b.amount,b.currency,b.bank_account_id,b.coa_id,b.notes,
    b.document_number,b.foreign_iban,b.created_at,b.updated_at,
    alloc.bank_coa_id,
    booking_bank_lifecycle(b) as bank_lifecycle,
    booking_evidence_status(b) as source_evidence_status,
    bt.value_date,bt.counterparty_name,bt.purpose,bt.bank_reference,
    case when ba.id is null then null else jsonb_build_object('id',ba.id,'name',ba.name,'skr_account',ba.skr_account,'coa_id',alloc.bank_coa_id) end as bank_account,
    coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'kind',d.kind,'number',d.number,'date',d.date,'filename',d.filename,'info',d.info) order by d.date desc,d.id)
      from booking_documents bd join documents d on d.tenant_id=bd.tenant_id and d.id=bd.document_id
      where bd.tenant_id=b.tenant_id and bd.booking_id=b.id),'[]'::jsonb) as documents,
    alloc.allocated,alloc.ledger_allocated,alloc.reserved_tax,alloc.valid as allocation_valid,alloc.entry_effects
  from bookings b
  cross join lateral (${bankAllocationSql(plans)}) alloc
  left join bank_accounts ba on ba.tenant_id=b.tenant_id and ba.id=b.bank_account_id
  left join bank_transactions bt on bt.tenant_id=b.tenant_id and bt.booking_id=b.id`;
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
  bank_account: BankAccountRef | null;
  bank_coa_id: string | null;
  documents: BankTransactionDocument[] | null;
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
  return {
    ...removal,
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
  if (q.allocation)
    conditions.push(
      sql`booking_bank_lifecycle(b)->>'allocation_status'=${q.allocation}`,
    );
  if (q.journal)
    conditions.push(
      sql`booking_bank_lifecycle(b)->>'journal_status'=${q.journal}`,
    );
  if (q.documents === 'present')
    conditions.push(
      sql`exists(select 1 from booking_documents bd
        join documents d on d.tenant_id=bd.tenant_id and d.id=bd.document_id
        where bd.tenant_id=b.tenant_id and bd.booking_id=b.id and d.kind='document')`,
    );
  if (q.documents === 'missing')
    conditions.push(
      sql`not exists(select 1 from booking_documents bd
        join documents d on d.tenant_id=bd.tenant_id and d.id=bd.document_id
        where bd.tenant_id=b.tenant_id and bd.booking_id=b.id and d.kind='document')`,
    );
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
  const result =
    await tx.execute(sql`${rowProjection(await readNoVatPurchasePlans(tx, tenant))} where ${where}
    order by ${sort} ${direction},b.id ${direction} limit ${q.limit} offset ${(q.page - 1) * q.limit}`);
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
    coalesce((select jsonb_agg(bd.document_id) from booking_documents bd where bd.tenant_id=e.tenant_id and bd.booking_id=e.id),'[]'::jsonb) as document_ids,
    booking_bank_lifecycle(e) as child_lifecycle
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
    sql`${rowProjection(await readNoVatPurchasePlans(tx, tenant))} where b.tenant_id=${tenant} and b.type='bank' and b.id=${id}::uuid`,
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
