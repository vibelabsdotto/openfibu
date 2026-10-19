import { sql, type SQL } from 'drizzle-orm';
import type { DbExecutor } from './audit';
import { textArray } from './sql-arrays';

/**
 * Read-side form of `va_workflow_delete_reason` for master data
 * (contacts, bank accounts, accounts, articles, number ranges).
 *
 * The database function walks every foreign key recursively and, for each
 * visited row, scans all issued invoices (`to_jsonb` including archived PDF
 * originals) and all snapshots; per list row. This evaluator follows the same
 * walk in the same order, but fetches each level for all rows in one query
 * and answers the containment checks from one pass over issued invoices,
 * their items and the snapshots per request. Archived PDF/XML originals are
 * never loaded. Walked rows carry only the columns the walk reads (primary
 * key, foreign-key columns and the checked status fields); a table without a
 * primary key keeps its full row, so the walk's row identity is unchanged.
 * The catalog is read once per process and table: it changes only with a
 * deployment (migrations run before the API starts). Results the walk
 * cannot decide exactly fall back to the
 * function for that row: a different row order of one foreign key could
 * change the reason, an unsupported node type, or the size limits.
 * DELETE itself still decides with the function under its write locks.
 */
export type MasterDataKind =
  'contact' | 'bank_account' | 'skr' | 'article' | 'number_range';

const TABLE: Record<MasterDataKind, string> = {
  contact: 'contacts',
  bank_account: 'bank_accounts',
  skr: 'chart_of_accounts',
  article: 'articles',
  number_range: 'number_ranges',
};

export function isMasterDataKind(kind: string): kind is MasterDataKind {
  return Object.hasOwn(TABLE, kind);
}

// Constants of va_workflow_protected / va_workflow_kind.
const FINAL_USE = new Set([
  'invoice_payments',
  'invoice_refunds',
  'invoice_corrections',
  'invoice_service_contracts',
  'invoice_service_events',
  'invoice_tax_supplements',
  'invoice_tax_supplement_attempts',
  'invoice_tax_supplement_outcomes',
  'invoice_pending_tax_attempts',
  'invoice_pending_tax_outcomes',
  'asset_depreciations',
  'asset_disposals',
  'booking_capital_classifications',
  'filing_events',
  'closing_events',
]);
const KIND_TABLES = new Set([
  'documents',
  'bookings',
  'invoices',
  'contacts',
  'categories',
  'chart_of_accounts',
  'bank_accounts',
  'articles',
  'number_ranges',
  'invoice_templates',
  'trips',
  'work_times',
  'reminders',
  'closing_records',
  'filing_records',
  'assets',
]);
const LINK_TABLES = new Set([
  'booking_documents',
  'booking_evidence',
  'bank_transactions',
  'bank_sources',
  'invoice_attachments',
  'invoice_items',
  'invoice_required_field_requests',
  'contact_addresses',
  'company_details',
  'person_details',
  'contact_type_links',
  'person_roles',
  'bank_account_links',
]);
const BOOKING_OWNED = new Set([
  'booking_documents',
  'booking_evidence',
  'bank_transactions',
  'assets',
]);
const INVOICE_OWNED = new Set([
  'invoice_attachments',
  'invoice_items',
  'reminders',
]);
/** Archived originals: never loaded; no check of the walk reads them. */
const ORIGINAL_COLUMNS = new Set(['finalized_xml', 'finalized_pdf_b64']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UUID_PATH =
  '$.** ? (@ like_regex "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")';
/** Columns `protectedReason` reads besides primary and foreign keys. */
const WALK_COLUMNS = [
  'id',
  'tenant_id',
  'journal_draft_version',
  'status',
  'reversal_of',
  'reversed_by',
  'sent_at',
  'invoice_id',
  'booking_id',
];
const MAX_ROUNDS = 40;
const MAX_VISITS = 200_000;

interface ForeignKey {
  oid: number;
  parent: string;
  child: string;
  child_name: string;
  blocked: boolean;
  foreign_ns: boolean;
  cols: Array<[string, string]>;
}
interface Catalog {
  fks: ForeignKey[];
  columns: Record<string, { name: string; cols: string[]; pk: string[] }>;
  rels: Record<string, string>;
  /** Projected walk columns per relation; absent: full row. */
  walk: Map<string, string[]>;
  fksByParent: Map<string, ForeignKey[]>;
}
interface Node {
  rel: string;
  name: string;
  raw: string;
  v: Record<string, unknown>;
}

const UNKNOWN = Symbol('unknown');
const AMBIGUOUS = Symbol('ambiguous');
class Unsupported extends Error {}
type Verdict = string | null | typeof UNKNOWN | typeof AMBIGUOUS;

const ident = (name: string) => `"${name.replaceAll('"', '""')}"`;
const literal = (text: string) => `'${text.replaceAll("'", "''")}'`;

function rowJson(
  catalog: Catalog,
  rel: string,
  alias: string,
  keepUuidOriginals = false,
): SQL {
  const table = catalog.columns[rel];
  if (!table) return sql.raw(`to_jsonb(${alias})`);
  const cols = table.cols
    .filter(
      (col) =>
        keepUuidOriginals || (catalog.walk.get(rel)?.includes(col) ?? true),
    )
    .map((col) =>
      ORIGINAL_COLUMNS.has(col)
        ? keepUuidOriginals
          ? `case when octet_length(${alias}.${ident(col)})=36 then ${alias}.${ident(col)} end as ${ident(col)}`
          : `null::text as ${ident(col)}`
        : `${alias}.${ident(col)}`,
    )
    .join(',');
  return sql.raw(`(select to_jsonb(z) from (select ${cols}) z)`);
}

const catalogs = new Map<string, Promise<Catalog>>();

/** Foreign keys and column lists, once per process and root table. */
function readCatalog(tx: DbExecutor, table: string): Promise<Catalog> {
  let loading = catalogs.get(table);
  if (!loading) {
    loading = loadCatalog(tx, table);
    catalogs.set(table, loading);
    loading.catch(() => catalogs.delete(table));
  }
  return loading;
}

async function loadCatalog(tx: DbExecutor, table: string): Promise<Catalog> {
  const row = (
    await tx.execute(sql`select
      (select coalesce(jsonb_agg(f order by f.oid), '[]'::jsonb) from (
        select c.oid::bigint as oid, c.confrelid::regclass::text as parent, c.conrelid::regclass::text as child,
          r.relname::text as child_name,
          r.relrowsecurity or r.relforcerowsecurity or not has_schema_privilege(r.relnamespace,'USAGE')
            or not has_table_privilege(r.oid,'SELECT') as blocked,
          r.relnamespace<>p.relnamespace as foreign_ns,
          jsonb_agg(jsonb_build_array(a.attname, b.attname) order by key.position) as cols
        from pg_constraint c join pg_class r on r.oid=c.conrelid join pg_class p on p.oid=c.confrelid
        cross join lateral unnest(c.conkey,c.confkey) with ordinality key(source,target,position)
        join pg_attribute a on a.attrelid=c.conrelid and a.attnum=key.source
        join pg_attribute b on b.attrelid=c.confrelid and b.attnum=key.target
        where c.contype='f' group by c.oid, r.oid, p.relnamespace) f) as fks,
      (select coalesce(jsonb_object_agg(t.rel, jsonb_build_object('name', t.name, 'cols', t.cols, 'pk', t.pk)), '{}'::jsonb) from (
        select c.oid::regclass::text as rel, c.relname::text as name, jsonb_agg(a.attname order by a.attnum) as cols,
          coalesce((select jsonb_agg(k.attname order by k.attnum) from pg_index i
            join pg_attribute k on k.attrelid=i.indrelid and k.attnum=any(i.indkey)
            where i.indrelid=c.oid and i.indisprimary), '[]'::jsonb) as pk
        from pg_class c join pg_attribute a on a.attrelid=c.oid and a.attnum>0 and not a.attisdropped
        where c.relkind in ('r','p') and c.relnamespace not in ('pg_catalog'::regnamespace, 'information_schema'::regnamespace)
        group by c.oid) t) as columns,
      jsonb_build_object('root', ${table}::regclass::text, 'invoices', 'invoices'::regclass::text,
        'bookings', 'bookings'::regclass::text) as rels`)
  ).rows[0] as Omit<Catalog, 'walk' | 'fksByParent'>;
  const fksByParent = new Map<string, ForeignKey[]>();
  const keys = new Map<string, Set<string>>();
  const key = (rel: string, col: string) =>
    keys.set(rel, (keys.get(rel) ?? new Set()).add(col));
  for (const fk of row.fks) {
    fk.oid = Number(fk.oid);
    fksByParent.set(fk.parent, [...(fksByParent.get(fk.parent) ?? []), fk]);
    for (const [col, parentCol] of fk.cols) {
      key(fk.child, col);
      key(fk.parent, parentCol);
    }
  }
  // Tables without a primary key keep their full row (exact row identity).
  const walk = new Map<string, string[]>();
  for (const [rel, t] of Object.entries(row.columns)) {
    if (t.pk.length === 0) continue;
    const wanted = new Set([
      ...t.pk,
      ...WALK_COLUMNS,
      ...(keys.get(rel) ?? []),
    ]);
    walk.set(
      rel,
      t.cols.filter((col) => wanted.has(col)),
    );
  }
  return { ...row, walk, fksByParent };
}

export async function masterDataDeleteReasons(
  tx: DbExecutor,
  kind: MasterDataKind,
  tenantValue: string,
  ids: readonly string[],
): Promise<Map<string, string | null>> {
  const tenant = tenantValue.toLowerCase();
  const reasons = new Map<string, string | null>();
  if (ids.length === 0) return reasons;
  const table = TABLE[kind];

  // Roots (the function's own checks before its foreign-key walk), issued
  // invoices (+ items) and archived snapshots: one statement.
  const catalog = await readCatalog(tx, table);
  const fksByParent = catalog.fksByParent;
  const rootRel = catalog.rels.root;
  const contained = (
    await tx.execute(sql`with issued_audit as materialized (
        select distinct a.entity_id::text as id from audit_events a where a.tenant_id=${tenant}::uuid
          and a.entity in ('invoice','quote') and (
            a.action in ('invoice.finalize','invoice.send','quote.send')
            or a.before->>'status' in ('final','sent','paid','partial','overdue','accepted','declined','expired')
            or a.after->>'status' in ('final','sent','paid','partial','overdue','accepted','declined','expired'))),
      inv as materialized (
        select r.id, (coalesce(r.status::text,'') not in ('draft','cancelled')
          or r.finalized_xml is not null or r.finalized_pdf_b64 is not null
          or r.xml_sha256 is not null or r.pdf_sha256 is not null
          or exists(select 1 from issued_audit a where a.id=r.id::text)) as issued
        from invoices r where r.tenant_id=${tenant}::uuid)
      select 'root' as src, x.id::text as rid, r.raw as str,
        case when r.v is null then 'not_found'
          when exists(select 1 from workflow_removals wr where wr.tenant_id=${tenant}::uuid
            and wr.entity_kind=${kind} and wr.entity_id=x.id and wr.restored_at is null) then 'archived'
          when ${kind}='skr' and r.v->>'is_default'='true' then 'system_record'
          when ${kind}='bank_account' and r.v->>'is_cash'='true' then 'system_record'
          when ${kind}='contact' and exists(select 1 from contact_type_links l where l.tenant_id=${tenant}::uuid
            and l.contact_id=x.id and l.type='own') then 'system_record'
          when ${kind}='number_range' and (r.v->>'current')::bigint>0 then 'issued_number_range'
        end as pre
      from unnest(${textArray(ids)}::uuid[]) x(id)
      left join lateral (select to_jsonb(r) as v, ${rowJson(catalog, rootRel, 'r')}::text as raw
        from ${sql.raw(table)} r where r.tenant_id=${tenant}::uuid and r.id=x.id) r on true
      union all
      select 'issued', inv.id::text, null::text, null::text from inv where inv.issued
      union all
      select 'invoice', r.id::text, s #>> '{}', null::text from invoices r join inv on inv.id=r.id and inv.issued
        cross join lateral jsonb_path_query(${rowJson(catalog, catalog.rels.invoices, 'r', true)}, ${UUID_PATH}) s
        where r.tenant_id=${tenant}::uuid
      union all
      select 'item', it.invoice_id::text, s #>> '{}', null::text from invoice_items it
        join invoices r on r.tenant_id=it.tenant_id and r.id=it.invoice_id
        join inv on inv.id=r.id and inv.issued
        cross join lateral jsonb_path_query(to_jsonb(it), ${UUID_PATH}) s
        where r.tenant_id=${tenant}::uuid
      union all
      select 'closing_records', r.id::text, s #>> '{}', null::text from closing_records r
        cross join lateral jsonb_path_query(r.snapshot, ${UUID_PATH}) s where r.tenant_id=${tenant}::uuid
      union all
      select 'filing_records', r.id::text, s #>> '{}', null::text from filing_records r
        cross join lateral jsonb_path_query(r.snapshot, ${UUID_PATH}) s where r.tenant_id=${tenant}::uuid
      union all
      select 'asset_disposals', r.id::text, s #>> '{}', null::text from asset_disposals r
        cross join lateral jsonb_path_query(r.snapshot, ${UUID_PATH}) s where r.tenant_id=${tenant}::uuid`)
  ).rows as Array<{
    src: string;
    rid: string;
    str: string | null;
    pre?: string | null;
  }>;
  const roots = contained
    .filter((row) => row.src === 'root')
    .map((row) => ({ id: row.rid, raw: row.str, pre: row.pre ?? null }));
  const open = roots.filter((row) => row.pre === null && row.raw !== null);
  for (const row of roots)
    if (row.pre !== null || row.raw === null) reasons.set(row.id, row.pre);
  if (open.length === 0) return reasons;

  const issued = new Set<string>();
  const inIssuedInvoice = new Map<string, Set<string>>();
  const inIssuedItem = new Set<string>();
  const inSnapshot = new Map<string, Array<[string, string]>>();
  for (const { src, rid, str } of contained) {
    if (src === 'root') continue;
    if (src === 'issued') issued.add(rid);
    else if (src === 'invoice')
      inIssuedInvoice.set(
        str!,
        (inIssuedInvoice.get(str!) ?? new Set()).add(rid),
      );
    else if (src === 'item') inIssuedItem.add(str!);
    else inSnapshot.set(str!, [...(inSnapshot.get(str!) ?? []), [src, rid]]);
  }

  const children = new Map<string, Node[]>();
  const links = new Map<string, Node | null>();
  let wantChildren = new Map<string, { fk: ForeignKey; node: Node }>();
  let wantLinks = new Map<string, { rel: string; id: string }>();
  let visits = 0;
  const node = (rel: string, name: string, raw: string): Node => ({
    rel,
    name,
    raw,
    v: JSON.parse(raw) as Record<string, unknown>,
  });
  const text = (value: unknown): string | null => {
    if (value === null || value === undefined) return null;
    if (typeof value !== 'string') throw new Unsupported('non-text key');
    return value;
  };

  function link(rel: string, id: string): Node | null | undefined {
    const key = `${rel}|${id}`;
    if (!links.has(key)) wantLinks.set(key, { rel, id });
    return links.get(key);
  }

  function protectedReason(n: Node, path: string[]): Verdict {
    if (++visits > MAX_VISITS) throw new Unsupported('size');
    const token = `${n.rel}:${n.raw}`;
    if (path.includes(token)) return null;
    if (path.length > 64) return 'unverifiable_reference';
    const seen = [...path, token];
    const v = n.v;
    const name = n.name;
    if (text(v.tenant_id) !== tenant) return 'foreign_tenant_reference';
    if (name === 'bookings' && v.journal_draft_version != null)
      return 'generated_draft';
    if (
      name === 'bookings' &&
      (v.status !== 'draft' || v.reversal_of != null || v.reversed_by != null)
    )
      return 'posted_booking';
    const id = v.id === undefined || v.id === null ? null : text(v.id);
    if (id !== null && !UUID.test(id)) throw new Unsupported('id');
    if (name === 'invoices' && issued.has(id!)) return 'issued_invoice';
    if (FINAL_USE.has(name)) return 'final_use';
    if (name === 'reminders' && v.sent_at != null) return 'sent_record';
    if (id !== null) {
      const snaps = inSnapshot.get(id) ?? [];
      if (
        snaps.some(
          ([src, rid]) =>
            !(src === name && rid === id) || src === 'asset_disposals',
        )
      )
        return 'retained_snapshot';
      const holders = inIssuedInvoice.get(id);
      if (
        (holders &&
          [...holders].some((rid) => !(name === 'invoices' && rid === id))) ||
        inIssuedItem.has(id)
      )
        return 'issued_invoice';
    }
    if (name === 'documents') throw new Unsupported('document path');
    let unknown = false;
    const follow = (rel: string, key: unknown): Verdict | undefined => {
      const target = link(rel, text(key)!);
      if (target === undefined) {
        unknown = true;
        return undefined;
      }
      if (target === null) return unknown ? UNKNOWN : 'unverifiable_reference';
      const why = protectedReason(target, seen);
      if (why === UNKNOWN) {
        unknown = true;
        return undefined;
      }
      if (why !== null) return unknown ? UNKNOWN : why;
      return undefined;
    };
    if (name === 'bookings' && v.invoice_id != null) {
      const why = follow(catalog.rels.invoices, v.invoice_id);
      if (why !== undefined) return why;
    }
    const owner = BOOKING_OWNED.has(name)
      ? catalog.rels.bookings
      : INVOICE_OWNED.has(name)
        ? catalog.rels.invoices
        : null;
    const ownerKey =
      owner === catalog.rels.bookings ? v.booking_id : v.invoice_id;
    if (owner !== null && ownerKey != null) {
      const why = follow(owner, ownerKey);
      if (why !== undefined) return why;
    }
    if (
      ['filing_sources', 'closing_sources', 'closing_documents'].includes(name)
    )
      return unknown ? UNKNOWN : 'retained_snapshot';
    if (!KIND_TABLES.has(name) && !LINK_TABLES.has(name))
      return unknown ? UNKNOWN : 'unverifiable_reference';
    for (const fk of fksByParent.get(n.rel) ?? []) {
      if (
        name === 'closing_records' &&
        ['closing_sources', 'closing_documents'].includes(fk.child_name)
      )
        continue;
      if (name === 'filing_records' && fk.child_name === 'filing_sources')
        continue;
      if (fk.blocked) return unknown ? UNKNOWN : 'unverifiable_reference';
      const key = `${fk.oid}|${n.raw}`;
      const rows = children.get(key);
      if (!rows) {
        wantChildren.set(key, { fk, node: n });
        unknown = true;
        continue;
      }
      if (rows.length && fk.foreign_ns)
        return unknown ? UNKNOWN : 'unverifiable_reference';
      // Row order of one key is not fixed: only an order-free result is exact.
      const found = new Set<string>();
      let open = false;
      for (const child of rows) {
        const why = protectedReason(child, seen);
        if (why === AMBIGUOUS) return AMBIGUOUS;
        if (why === UNKNOWN) open = true;
        else if (why !== null) found.add(why);
      }
      if (found.size > 1) return AMBIGUOUS;
      if (open) {
        unknown = true;
        continue;
      }
      if (found.size === 1) return unknown ? UNKNOWN : [...found][0];
    }
    return unknown ? UNKNOWN : null;
  }

  // Each round fetches every pending foreign-key level and link in one query.
  const rootNodes = new Map(
    open.map((row) => [row.id, node(rootRel, table, row.raw!)]),
  );
  const pending = new Set(rootNodes.keys());
  const fallback: string[] = [];
  const noReference: string[] = [];
  for (let round = 0; pending.size > 0; round++) {
    wantChildren = new Map();
    wantLinks = new Map();
    for (const id of [...pending]) {
      const root = rootNodes.get(id)!;
      let why: Verdict;
      try {
        why = protectedReason(root, []);
      } catch (error) {
        if (!(error instanceof Unsupported)) throw error;
        why = AMBIGUOUS;
      }
      if (why === UNKNOWN) continue;
      pending.delete(id);
      if (why === AMBIGUOUS) fallback.push(id);
      else if (why !== null) reasons.set(id, why);
      else if (
        (fksByParent.get(rootRel) ?? []).some(
          (fk) => (children.get(`${fk.oid}|${root.raw}`) ?? []).length > 0,
        )
      )
        reasons.set(id, 'protected_reference');
      else noReference.push(id);
    }
    if (pending.size === 0) break;
    if (round >= MAX_ROUNDS || visits > MAX_VISITS) {
      fallback.push(...pending);
      break;
    }
    // Parent rows travel as their exact jsonb text, once per relation; each
    // foreign key picks its parents by index. Keys match like the function's.
    const parents = new Map<
      string,
      { cte: string; index: Map<string, number> }
    >();
    const byFk = new Map<ForeignKey, number[]>();
    const childKey = new Map<string, string>();
    for (const [key, { fk, node: parent }] of wantChildren) {
      let set = parents.get(fk.parent);
      if (!set) {
        set = { cte: `p${parents.size}`, index: new Map() };
        parents.set(fk.parent, set);
      }
      let n = set.index.get(parent.raw);
      if (n === undefined) {
        n = set.index.size;
        set.index.set(parent.raw, n);
      }
      byFk.set(fk, [...(byFk.get(fk) ?? []), n]);
      childKey.set(`${fk.oid}|${n}`, key);
      children.set(key, []);
    }
    const ctes = [...parents.values()].map(
      ({ cte, index }) =>
        sql`${sql.raw(cte)} as materialized (select * from jsonb_to_recordset(${`[${[
          ...index,
        ]
          .map(([raw, n]) => `{"n":${n},"v":${raw}}`)
          .join(',')}]`}::jsonb) p(n int, v jsonb))`,
    );
    const parts: SQL[] = [];
    for (const [fk, ns] of byFk) {
      const predicate = fk.cols
        .map(
          ([col, parentCol]) =>
            `r.${ident(col)}::text=(p.v->>${literal(parentCol)})`,
        )
        .join(' and ');
      parts.push(sql`select 'c' as kind, ${`${fk.oid}|`}::text||p.n as key, ${fk.child}::text as rel, ${fk.child_name}::text as name,
        ${rowJson(catalog, fk.child, 'r')}::text as raw
        from ${sql.raw(parents.get(fk.parent)!.cte)} p join ${sql.raw(fk.child)} r on ${sql.raw(predicate)}
        where p.n=any(${sql.raw(`array[${ns.join(',')}]::int[]`)})`);
    }
    const byRel = new Map<string, Array<{ key: string; id: string }>>();
    for (const [key, { rel, id }] of wantLinks)
      byRel.set(rel, [...(byRel.get(rel) ?? []), { key, id }]);
    for (const [rel, wanted] of byRel) {
      parts.push(sql`select 'l' as kind, p.key as key, ${rel}::text as rel, ${rel === catalog.rels.invoices ? 'invoices' : 'bookings'}::text as name,
        ${rowJson(catalog, rel, 'r')}::text as raw
        from jsonb_to_recordset(${JSON.stringify(wanted)}::jsonb) p(key text, id text)
        join ${sql.raw(rel)} r on r.tenant_id=${tenant}::uuid and r.id::text=p.id`);
      for (const { key } of wanted) links.set(key, null);
    }
    if (parts.length === 0) {
      fallback.push(...pending);
      break;
    }
    const query = sql.join(parts, sql` union all `);
    const fetched = (
      await tx.execute(
        ctes.length ? sql`with ${sql.join(ctes, sql`, `)} ${query}` : query,
      )
    ).rows as Array<{
      kind: 'c' | 'l';
      key: string;
      rel: string;
      name: string;
      raw: string;
    }>;
    for (const row of fetched) {
      const child = node(row.rel, row.name, row.raw);
      if (row.kind === 'l') links.set(row.key, child);
      else children.get(childKey.get(row.key)!)!.push(child);
    }
  }

  // Foreign audit rows naming the record: one pass for all remaining ids.
  if (noReference.length) {
    const hits = (
      await tx.execute(sql`with vars as (select jsonb_build_object('ids', to_jsonb(${textArray(noReference)}::text[])) as v),
        found as materialized (
          select r.entity, r.entity_id,
            coalesce(jsonb_path_query_array(r.before, '$.** ? (@ == $ids[*])', (select v from vars)), '[]'::jsonb)
              || coalesce(jsonb_path_query_array(r.after, '$.** ? (@ == $ids[*])', (select v from vars)), '[]'::jsonb) as f
          from audit_events r where r.tenant_id=${tenant}::uuid)
        select x.id::text as id from unnest(${textArray(noReference)}::uuid[]) x(id)
        where exists(select 1 from found r where r.f @> to_jsonb(x.id::text)
          and not (r.entity in (${kind}, ${table}) and r.entity_id=x.id))`)
    ).rows as Array<{ id: string }>;
    const used = new Set(hits.map((row) => row.id));
    for (const id of noReference)
      reasons.set(id, used.has(id) ? 'retained_evidence' : null);
  }

  if (fallback.length) {
    const rows = (
      await tx.execute(sql`select x.id::text as id, va_workflow_delete_reason(${tenant}::uuid, ${kind}, x.id) as reason
        from unnest(${textArray(fallback)}::uuid[]) x(id)`)
    ).rows as Array<{ id: string; reason: string | null }>;
    for (const row of rows) reasons.set(row.id, row.reason);
  }
  return reasons;
}
