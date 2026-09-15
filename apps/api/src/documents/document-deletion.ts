import { sql, type SQL } from 'drizzle-orm';
import type { DbExecutor } from '../common/audit';

/** Stable, deliberately compact API reasons. No storage object is erased. */
export type DocumentDeleteBlockReason =
  | 'bank_source'
  | 'invoice_attachment'
  | 'booking_linked'
  | 'invoice_linked'
  | 'retained_evidence'
  | 'document_referenced';

interface DocumentForeignKey {
  schema_name: string;
  table_name: string;
  inspectable: boolean;
  columns: Array<{ source: string; target: string }>;
}

/**
 * Inspect every installed FK, including cross-schema/unknown CASCADE and SET
 * NULL references. Checking only known restrictive FKs would silently unlink
 * rows when DELETE runs. Identifiers come from the catalog and stay quoted.
 * The caller's document alias is d, with all document columns available.
 */
export async function documentDeleteBlockSql(exec: DbExecutor): Promise<SQL> {
  const result = await exec.execute(sql`
    select n.nspname as schema_name, r.relname as table_name,
      (not r.relrowsecurity and not r.relforcerowsecurity
        and has_schema_privilege(n.oid,'USAGE') and has_table_privilege(r.oid,'SELECT')) as inspectable,
      jsonb_agg(jsonb_build_object('source', a.attname, 'target', b.attname)
        order by k.position) as columns
    from pg_constraint c
    join pg_class r on r.oid=c.conrelid
    join pg_namespace n on n.oid=r.relnamespace
    cross join lateral unnest(c.conkey,c.confkey) with ordinality as k(source,target,position)
    join pg_attribute a on a.attrelid=c.conrelid and a.attnum=k.source
    join pg_attribute b on b.attrelid=c.confrelid and b.attnum=k.target
    where c.contype='f' and c.confrelid='documents'::regclass
    group by c.oid,n.nspname,n.oid,r.oid,r.relname,r.relrowsecurity,r.relforcerowsecurity order by c.oid`);
  const references = (result.rows as DocumentForeignKey[]).map((fk) =>
    // Hidden or unreadable reference rows must never permit a cascade.
    fk.inspectable !== true
      ? sql`true`
      : sql`exists(select 1 from ${sql.identifier(fk.schema_name)}.${sql.identifier(fk.table_name)} r
      where ${sql.join(
        fk.columns.map(
          (column) =>
            sql`r.${sql.identifier(column.source)}=d.${sql.identifier(column.target)}`,
        ),
        sql` and `,
      )})`,
  );
  return sql`case
    when d.kind='bank_source' or exists(select 1 from bank_sources r where r.tenant_id=d.tenant_id and r.document_id=d.id)
      then 'bank_source'
    when d.kind='invoice_attachment' then 'invoice_attachment'
    when d.kind is distinct from 'document' then 'document_referenced'
    when exists(select 1 from booking_documents r where r.document_id=d.id)
      then 'booking_linked'
    when exists(select 1 from invoice_attachments r where r.tenant_id=d.tenant_id and r.document_id=d.id)
      or exists(select 1 from invoice_corrections r where r.tenant_id=d.tenant_id and r.document_id=d.id)
      or exists(select 1 from invoice_refunds r where r.tenant_id=d.tenant_id and r.document_id=d.id)
      then 'invoice_linked'
    when exists(select 1 from booking_evidence r where r.tenant_id=d.tenant_id and r.document_id=d.id)
      or exists(select 1 from booking_capital_classifications r where r.tenant_id=d.tenant_id and r.document_id=d.id)
      or exists(select 1 from closing_documents r where r.tenant_id=d.tenant_id and r.document_id=d.id)
      or exists(select 1 from closing_events r where r.tenant_id=d.tenant_id and r.document_id=d.id)
      or exists(select 1 from filing_events r where r.tenant_id=d.tenant_id and r.document_id=d.id)
      or exists(select 1 from asset_disposals r where r.tenant_id=d.tenant_id and r.document_id=d.id)
      or exists(select 1 from invoice_service_contracts r where r.tenant_id=d.tenant_id and r.document_id=d.id)
      or exists(select 1 from invoice_service_events r where r.tenant_id=d.tenant_id and r.document_id=d.id)
      or exists(select 1 from audit_events r where r.tenant_id=d.tenant_id
        and (r.entity='document' and r.entity_id=d.id and r.action in ('create','update')) is not true
        and (r.entity_id=d.id or ${jsonReferences(sql`r.before`)} or ${jsonReferences(sql`r.after`)}))
      or exists(select 1 from closing_records r where r.tenant_id=d.tenant_id and ${jsonReferences(sql`r.snapshot`)})
      or exists(select 1 from filing_records r where r.tenant_id=d.tenant_id and ${jsonReferences(sql`r.snapshot`)})
      or exists(select 1 from assets r where r.tenant_id=d.tenant_id and ${jsonReferences(sql`r.plan_snapshot`)})
      then 'retained_evidence'
    when exists(select 1 from trips r where r.document_id=d.id)
      or ${references.length ? sql.join(references, sql` or `) : sql`false`}
      then 'document_referenced'
    else null end`;
}

/** Exact JSON scalar identity, not substring/number/hash inference. */
function jsonReferences(value: SQL): SQL {
  return sql`jsonb_path_exists(${value}, '$.** ? (@ == $id || ($path != null && @ == $path))',
    jsonb_build_object('id',d.id::text,'path',nullif(d.path,'')))`;
}

/** Drizzle wraps driver errors. Never expose raw SQL, parameters or messages. */
export function documentDeleteDatabaseBlock(
  error: unknown,
): DocumentDeleteBlockReason | null {
  const seen = new Set<unknown>();
  let current = error;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    const cause = current as {
      code?: unknown;
      message?: unknown;
      cause?: unknown;
    };
    if (cause.code === '23503') return 'document_referenced';
    if (cause.code === '23514') {
      switch (cause.message) {
        case 'bank_source_document_immutable':
          return 'bank_source';
        case 'invoice_attachment_original_locked':
        case 'invoice_evidence_immutable':
          return 'invoice_linked';
        case 'booking_document_immutable':
          return 'booking_linked';
        case 'booking_evidence_document_immutable':
        case 'booking_evidence_link_immutable':
        case 'asset_disposal_evidence_immutable':
        case 'monthly_evidence_immutable':
          return 'retained_evidence';
      }
    }
    current = cause.cause;
  }
  return null;
}
