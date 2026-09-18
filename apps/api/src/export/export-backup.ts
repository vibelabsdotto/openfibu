/**
 * P0-09: Restore-fähiger Backup-Export.
 *
 * Der frühere `/v1/export/db`-Dump war nur eine alphabetische Liste von
 * INSERTs — nicht restorebar (FK-Fehler, exit 3) und er legte Auth-Daten
 * offen. Der Ersatz (`GET /v1/export/backup`) baut:
 *   1. schema.sql   — alle Drizzle-Migrationen in Reihenfolge (aus
 *                     apps/api/drizzle/, inkl. Migration-Tracker-Tabelle),
 *   2. data.sql     — INSERTs in FK-topologischer Reihenfolge
 *                     (Topo-Sort über information_schema.referential_constraints),
 *   3. documents/   — Originalbelege aus dem Upload-Storage (base64),
 *   4. manifest.json — Migration-Stand, Zeitstempel, sha256 + Zeilenzahl
 *                      je Teil.
 * Auth-Tabellen (user, session, account, verification, api_tokens) und die
 * Migration-Tracker werden strikt ausgeschlossen; /v1/export/db bleibt 410.
 */
import { createHash } from 'node:crypto';
import { assertTaxModelRows } from './tax-model-export';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { readDocumentOriginal } from '../documents/document-storage';
import { join } from 'node:path';

/** Auth-/Infra-Tabellen: nie in Backup oder Z3 (P0-02/P0-09). */
export const EXCLUDED_TABLES: ReadonlySet<string> = new Set([
  'user',
  'session',
  'account',
  'verification',
  'api_tokens',
  // Registration admission is auth policy, not financial backup data. Restore
  // leaves registration closed until the owner deliberately configures it.
  'tenant_settings',
  '__vibeaccounting_migrations',
  '__drizzle_migrations',
]);

/** These two reference catalogs are global by schema, never by row fallback. */
export const GLOBAL_CATALOG_TABLES: ReadonlySet<string> = new Set([
  'asset_categories',
  'tax_keys',
]);

/**
 * Feste FK-Abhängigkeiten (Kind → Eltern) für den Fall, dass der
 * information_schema-Graph Lücken hat (FKs ohne Constraint-Namen aus
 * Migrations-DO-Blöcken). Reihenfolge = Restore-Reihenfolge-Grundgerüst.
 */
export const BACKUP_TABLE_ORDER: readonly string[] = [
  'tenants',
  'chart_of_accounts',
  'categories',
  'bank_accounts',
  'articles',
  'asset_categories',
  'tax_keys',
  'number_ranges',
  'documents',
  'bank_connections',
  'bank_account_links',
  'bank_sync_runs',
  'bank_sources',
  'contacts',
  'contact_addresses',
  'company_details',
  'person_details',
  'contact_type_links',
  'person_roles',
  'bookings',
  'bank_transactions',
  'booking_documents',
  'booking_evidence',
  'booking_capture_policies',
  'booking_capital_classifications',
  'accounting_periods',
  'audit_events',
  'assets',
  'asset_depreciations',
  'asset_disposals',
  'work_times',
  'trips',
  'invoice_templates',
  'invoices',
  'invoice_items',
  'invoice_attachments',
  'invoice_payments',
  'invoice_corrections',
  'invoice_refunds',
  'invoice_tax_supplements',
  'invoice_tax_supplement_attempts',
  'invoice_tax_supplement_outcomes',
  'invoice_pending_tax_attempts',
  'invoice_pending_tax_outcomes',
  'invoice_service_contracts',
  'invoice_service_events',
  'invoice_required_field_requests',
  'closing_records',
  'closing_sources',
  'closing_documents',
  'closing_events',
  'filing_records',
  'filing_sources',
  'filing_events',
  'reminders',
  'workflow_removals',
];

/**
 * FK-topologische Sortierung (Kahn). Inter-table cycles fail closed;
 * self-FKs are handled by one multi-row INSERT per table.
 */
export function topoSortTables(
  tables: readonly string[],
  deps: ReadonlyMap<string, readonly string[]>,
): string[] {
  const wanted = new Set(tables);
  const indeg = new Map<string, number>();
  const children = new Map<string, string[]>();
  for (const t of tables) {
    indeg.set(t, 0);
    children.set(t, []);
  }
  for (const [child, parents] of deps) {
    if (!indeg.has(child)) continue;
    for (const p of parents) {
      if (!wanted.has(p)) continue;
      indeg.set(child, (indeg.get(child) ?? 0) + 1);
      children.get(p)?.push(child);
    }
  }
  const ready = tables
    .filter((t) => (indeg.get(t) ?? 0) === 0)
    .sort((a, b) => (a < b ? -1 : 1));
  const out: string[] = [];
  while (ready.length > 0) {
    const t = ready.shift() as string;
    out.push(t);
    for (const c of (children.get(t) ?? []).sort()) {
      const d = (indeg.get(c) ?? 1) - 1;
      indeg.set(c, d);
      if (d === 0) {
        const at = ready.findIndex((x) => x > c);
        if (at === -1) ready.push(c);
        else ready.splice(at, 0, c);
      }
    }
  }
  const rest = tables.filter((t) => !out.includes(t)).sort();
  if (rest.length)
    throw new Error(`Unsupported inter-table FK cycle: ${rest.join(', ')}`);
  return out;
}

/** SQL-Literal aus JS-Wert (P0-09): NULL / Zahl / gequoteter Text. */
function sqlLiteral(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number' || typeof v === 'bigint') return String(v);
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (v instanceof Date) return `'${v.toISOString()}'`;
  if (Buffer.isBuffer(v)) return `decode('${v.toString('hex')}', 'hex')`;
  if (typeof v === 'object') return quoteSqlText(JSON.stringify(v));
  return quoteSqlText(v);
}

/** Preserve JS string coercion before escaping SQL text literals. */
function quoteSqlText(value: unknown): string {
  return `'${String(value).replace(/'/g, "''")}'`;
}

/**
 * One statement per table makes immediate PostgreSQL self-FKs work even
 * for mutually-referencing rows. Identifiers and JSON are escaped separately.
 */
export function buildInsertStatement(
  table: string,
  rows: Array<Record<string, unknown>>,
): string {
  if (rows.length === 0) return '';
  if (table === 'bookings') assertTaxModelRows(rows);
  const cols = Object.keys(rows[0]);
  const expected = JSON.stringify([...cols].sort());
  if (rows.some((row) => JSON.stringify(Object.keys(row).sort()) !== expected))
    throw new Error(`incomplete_restore_row_columns:${table}`);
  const identifier = (name: string) => `"${name.replace(/"/g, '""')}"`;
  const colList = cols.map(identifier).join(', ');
  const values = rows.map(
    (row) => `(${cols.map((column) => sqlLiteral(row[column])).join(', ')})`,
  );
  return `INSERT INTO ${identifier(table)} (${colList}) VALUES ${values.join(',\n')};`;
}

export interface BackupFilePart {
  document_id: string;
  backup_path: string;
  number: string;
  filename: string;
  bytes: number;
  base64: string;
  sha256: string;
}

/** Migration-Dateien in Reihenfolge lesen (P0-09: Schema-Teil). */
export function readMigrationFiles(dir: string): Array<{
  name: string;
  sql: string;
  bytes: number;
  sha256: string;
}> {
  if (!existsSync(dir)) return [];
  const files = readdirSync(dir)
    .filter((f) => /^\d+.*\.sql$/.test(f))
    .sort();
  return files.map((name) => {
    const buf = readFileSync(join(dir, name));
    return {
      name,
      sql: buf.toString('utf8'),
      bytes: buf.length,
      sha256: createHash('sha256').update(buf).digest('hex'),
    };
  });
}

/** Datei-Bytes aus dem Upload-Storage (base64 + sha256) — best effort. */
export async function readStoredFile(
  path: string,
): Promise<{ bytes: number; base64: string; sha256: string } | null> {
  if (!path) return null;
  const buf = await readDocumentOriginal(path).catch(() => null);
  if (!buf) return null;
  return {
    bytes: buf.length,
    base64: buf.toString('base64'),
    sha256: createHash('sha256').update(buf).digest('hex'),
  };
}
