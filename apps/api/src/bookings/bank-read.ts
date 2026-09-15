import { BadRequestException, NotFoundException } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { toEur } from '../money';
import type { DbExecutor } from '../common/audit';
import { readTaxFields } from '../ustva/tax-source';
import type { TaxFields } from '../common/tax-cases';

/**
 * Tabellenfähiges Lesemodell für erfasste Bankquellen (CONTRACT §2/`bookings`).
 *
 * Eine Zeile je `bookings.type='bank'` aller Importläufe. Die fachlichen
 * Statuswerte stammen ausschließlich aus dem vorhandenen SQL-Vertrag
 * `booking_bank_lifecycle(bookings)`; der bankwirksame Rest wird mit derselben
 * Vorzeichenregel (Bankkonto auf Soll = +|Betrag|, auf Haben = -|Betrag|)
 * abgeleitet und ist reine Anzeige. Keine zweite Statuslogik, keine neue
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
  number: string;
  date: string;
  filename: string;
  info: string;
}

export interface BankTransactionRow {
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
  /** Summe der bankwirksamen Kindbeträge (Vorzeichen wie die Quelle). */
  allocated: number;
  remainder: number;
  remainder_eur: string;
  created_at: string;
  updated_at: string;
}

export interface BankTransactionEntry extends TaxFields {
  id: string;
  parent_booking_id: string | null;
  lifecycle: string;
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
}

export interface BankTransactionList {
  items: BankTransactionRow[];
  total: number;
  page: number;
  page_size: number;
}

export interface BankTransactionQuery {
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
 * Effektive Bankseite — exakt die Semantik von `booking_bank_lifecycle`:
 * bevorzugt das gespeicherte `coa_id` der Bankquelle; nur wenn dieses fehlt
 * (FinTS-Commit), wird über die zugeordnete `bank_account_id` und deren
 * SKR-Konto aufgelöst. Keine zweite, abweichende Deutung der Bankseite.
 */
const BANK_COA_LATERAL = sql`left join lateral (
    select c.id as coa_id from chart_of_accounts c
    where c.tenant_id=b.tenant_id and (
      c.id=b.coa_id
      or (b.coa_id is null and b.bank_account_id is not null and exists(
        select 1 from bank_accounts ba2 where ba2.tenant_id=b.tenant_id
          and ba2.id=b.bank_account_id and ba2.skr_account=c.number)))
    order by c.id limit 1
  ) bank_coa on true`;

/**
 * Eine Zeile je erfasster Bankquelle. `bank_coa` löst die Bankseite wie der
 * SQL-Fachvertrag auf; `alloc` bildet die Vorzeichenregel aus
 * `booking_bank_lifecycle` nach.
 */
function rowProjection(): SQL {
  return sql`select b.id,b.booking_date,b.amount,b.currency,b.bank_account_id,b.coa_id,b.notes,
    b.document_number,b.foreign_iban,b.created_at,b.updated_at,
    bank_coa.coa_id as bank_coa_id,
    booking_bank_lifecycle(b) as bank_lifecycle,
    bt.value_date,bt.counterparty_name,bt.purpose,bt.bank_reference,
    case when ba.id is null then null else jsonb_build_object('id',ba.id,'name',ba.name,'skr_account',ba.skr_account,'coa_id',bank_coa.coa_id) end as bank_account,
    coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'number',d.number,'date',d.date,'filename',d.filename,'info',d.info) order by d.date desc,d.id)
      from booking_documents bd join documents d on d.tenant_id=bd.tenant_id and d.id=bd.document_id
      where bd.tenant_id=b.tenant_id and bd.booking_id=b.id),'[]'::jsonb) as documents,
    coalesce(alloc.effect,0) as allocated
  from bookings b
  ${BANK_COA_LATERAL}
  left join bank_accounts ba on ba.tenant_id=b.tenant_id and ba.id=b.bank_account_id
  left join bank_transactions bt on bt.tenant_id=b.tenant_id and bt.booking_id=b.id
  left join lateral (
    select sum(case when e.coa_id=bank_coa.coa_id then abs(e.amount::numeric)
      when e.counter_coa_id=bank_coa.coa_id then -abs(e.amount::numeric) else 0 end) as effect
    from bookings e where e.tenant_id=b.tenant_id and e.parent_booking_id=b.id and e.type='entry'
      and e.status in ('draft','posted') and e.reversal_of is null and e.reversed_by is null
      and e.amount<>0 and e.currency=b.currency and e.coa_id<>e.counter_coa_id
      and exists(select 1 from chart_of_accounts a where a.tenant_id=e.tenant_id and a.id=e.coa_id)
      and exists(select 1 from chart_of_accounts a where a.tenant_id=e.tenant_id and a.id=e.counter_coa_id)
      and not exists(select 1 from bookings g where g.tenant_id=e.tenant_id and g.parent_booking_id=e.id)
  ) alloc on true`;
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
  value_date: Date | string | null;
  counterparty_name: string | null;
  purpose: string | null;
  bank_reference: string | null;
  bank_account: BankAccountRef | null;
  bank_coa_id: string | null;
  documents: BankTransactionDocument[] | null;
  allocated: number | string;
  notes: string | null;
  document_number: string | null;
  foreign_iban: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

function mapRow(row: RawRow): BankTransactionRow {
  const amount = minor(row.amount);
  const allocated = minor(row.allocated);
  const remainder = amount - allocated;
  return {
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
      number: String(d.number ?? ''),
      date: d.date === null ? '' : isoDay(d.date),
      filename: String(d.filename ?? ''),
      info: String(d.info ?? ''),
    })),
    allocation_status: row.bank_lifecycle?.allocation_status ?? 'unassigned',
    journal_status: row.bank_lifecycle?.journal_status ?? 'unposted',
    allocated,
    remainder,
    remainder_eur: toEur(remainder),
    created_at: timestamp(row.created_at),
    updated_at: timestamp(row.updated_at),
  };
}

function filters(tenant: string, q: BankQueryValues): SQL[] {
  const conditions: SQL[] = [sql`b.tenant_id=${tenant}`, sql`b.type='bank'`];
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
      sql`exists(select 1 from booking_documents bd where bd.tenant_id=b.tenant_id and bd.booking_id=b.id)`,
    );
  if (q.documents === 'missing')
    conditions.push(
      sql`not exists(select 1 from booking_documents bd where bd.tenant_id=b.tenant_id and bd.booking_id=b.id)`,
    );
  if (q.search) {
    // SQL-Platzhalter bleiben Text, damit die Suche keine zweite Sprache wird.
    const needle = `%${q.search.replace(/[\\%_]/g, '\\$&')}%`;
    conditions.push(sql`(b.notes ilike ${needle} or b.document_number ilike ${needle}
      or b.foreign_iban ilike ${needle}
      or exists(select 1 from bank_transactions bt2 where bt2.tenant_id=b.tenant_id and bt2.booking_id=b.id
        and (bt2.counterparty_name ilike ${needle} or bt2.purpose ilike ${needle} or bt2.bank_reference ilike ${needle}))
      or exists(select 1 from booking_documents bd join documents d on d.tenant_id=bd.tenant_id and d.id=bd.document_id
        where bd.tenant_id=b.tenant_id and bd.booking_id=b.id and (d.number ilike ${needle} or d.filename ilike ${needle})))`);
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
  const result = await tx.execute(sql`${rowProjection()} where ${where}
    order by ${sort} ${direction},b.id ${direction} limit ${q.limit} offset ${(q.page - 1) * q.limit}`);
  return {
    items: (result.rows as RawRow[]).map(mapRow),
    total,
    page: q.page,
    page_size: q.limit,
  };
}

interface RawEntryRow {
  [key: string]: unknown;
  id: string;
  status: string | null;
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
  bankCoaId: string | null,
): Promise<BankTransactionEntry[]> {
  const result = await tx.execute(sql`select e.*,
    case when a.id is null then null else jsonb_build_object('id',a.id,'number',a.number,'name',a.name) end as debit_account,
    case when k.id is null then null else jsonb_build_object('id',k.id,'number',k.number,'name',k.name) end as credit_account,
    coalesce((select jsonb_agg(bd.document_id) from booking_documents bd where bd.tenant_id=e.tenant_id and bd.booking_id=e.id),'[]'::jsonb) as document_ids,
    booking_bank_lifecycle(e) as child_lifecycle
    from bookings e
    left join chart_of_accounts a on a.tenant_id=e.tenant_id and a.id=e.coa_id
    left join chart_of_accounts k on k.tenant_id=e.tenant_id and k.id=e.counter_coa_id
    where e.tenant_id=${tenant} and e.parent_booking_id=${bankId}::uuid and e.type='entry'
    order by e.created_at,e.id`);
  return (result.rows as RawEntryRow[]).map((row) => {
    const amount = minor(row.amount);
    const taxAmount = minor(row.tax_amount);
    const coaId = row.coa_id === null ? null : String(row.coa_id);
    const counterCoaId =
      row.counter_coa_id === null ? null : String(row.counter_coa_id);
    const effect =
      bankCoaId === null
        ? 0
        : coaId === bankCoaId
          ? Math.abs(amount)
          : counterCoaId === bankCoaId
            ? -Math.abs(amount)
            : 0;
    return {
      ...readTaxFields(row),
      id: String(row.id),
      parent_booking_id:
        row.parent_booking_id === null ? null : String(row.parent_booking_id),
      lifecycle: row.status ?? 'draft',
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
    sql`${rowProjection()} where b.tenant_id=${tenant} and b.type='bank' and b.id=${id}::uuid`,
  );
  const row = (result.rows as RawRow[])[0];
  if (!row) throw new NotFoundException({ error: 'not_found' });
  const mapped = mapRow(row);
  const entries = await entryRows(tx, tenant, id, mapped.bank_coa_id);
  return { ...mapped, entries };
}

/** Effektive Bankseite eines Bankkopfs — dieselbe Auflösung wie im Lesemodell. */
export async function bankSourceCoaId(
  tx: DbExecutor,
  tenant: string,
  bookingId: string,
): Promise<string | null> {
  const result =
    await tx.execute(sql`select bank_coa.coa_id as coa_id from bookings b
    ${BANK_COA_LATERAL}
    where b.tenant_id=${tenant} and b.type='bank' and b.id=${bookingId}::uuid`);
  const row = result.rows[0] as { coa_id: string | null } | undefined;
  return row?.coa_id ?? null;
}
