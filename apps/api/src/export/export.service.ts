import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { tenantId } from '../common/tenant';
import {
  datevTaxMapping,
  taxCaseIssues,
  TAX_MODEL_VERSION,
  TAX_RULE_VERSION,
} from '../common/tax-cases';
import {
  assetSourceColumns,
  readTaxSource,
  taxSourceColumns,
} from '../ustva/tax-source';
import {
  assertTaxModelColumns,
  assertTaxModelRows,
  BACKUP_SCHEMA,
  Z3_SCHEMA,
  TAX_RESTORE_PREFLIGHT,
} from './tax-model-export';
import { validateBankSourceContent } from '../documents/bank-source';
import {
  BANK_EXPORT_COLUMNS,
  BANK_RESTORE_DEPENDENCIES,
  bankRestoreRow,
  isExportColumn,
  projectBankAudit,
} from './banking-export';
import { DatabaseService } from '../database/database.service';
import {
  BACKUP_TABLE_ORDER,
  EXCLUDED_TABLES,
  GLOBAL_CATALOG_TABLES,
  type BackupFilePart,
  buildInsertStatement,
  readMigrationFiles,
  readStoredFile,
  topoSortTables,
} from './export-backup';

/** Minimal structural view on DatabaseService.db (raw SQL via drizzle `sql`). */
interface ExportRelation {
  constraint: string;
  position: number;
  tabelle: string;
  feld: string;
  referenziert_tabelle: string;
  referenziert_feld: string;
  deferred?: boolean;
}

interface ExecResult {
  rows: Record<string, unknown>[];
}
interface RawDb {
  execute(query: unknown): Promise<ExecResult>;
  resolveMigrationDirectory?(): string;
}

@Injectable()
export class ExportService {
  constructor(
    @Inject(DatabaseService)
    private readonly database: DatabaseService | RawDb,
  ) {}

  private get db(): RawDb {
    return 'db' in this.database ? this.database.db : this.database;
  }

  assertRange(from: string, to: string): void {
    const ok = (s: string): boolean => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
      const date = new Date(`${s}T00:00:00Z`);
      return (
        Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === s
      );
    };
    if (!ok(from) || !ok(to) || from > to) {
      throw new BadRequestException('from/to als YYYY-MM-DD erforderlich');
    }
  }

  exportDatev(
    from: string,
    to: string,
    opts: { beraterNr?: string; mandantenNr?: string } = {},
  ): Promise<{ filename: string; bytes: Buffer; exported: number }> {
    return this.withExportSnapshot(async (service) => {
      this.assertRange(from, to);
      const tid = tenantId();
      void opts;
      // All journal candidates are inspected before any role/status exclusion.
      // A component or unknown imported case must never disappear from refusal.
      const result = await service.db
        .execute(sql`select b.*, ${taxSourceColumns}, ${assetSourceColumns},
        debit.number as coa_number, debit.framework as coa_framework,
        credit.number as counter_coa_number, credit.framework as counter_coa_framework
        from bookings b
        left join chart_of_accounts debit on debit.tenant_id=b.tenant_id and debit.id=b.coa_id
        left join chart_of_accounts credit on credit.tenant_id=b.tenant_id and credit.id=b.counter_coa_id
        where b.tenant_id=${tid} and b.type='entry' and b.booking_date>=${from}::date and b.booking_date<=${to}::date
        order by b.booking_date,b.id`);
      const blockers = result.rows.flatMap((raw) => {
        const row = readTaxSource(raw);
        const mapping = datevTaxMapping({
          ...row,
          booking_date: row.booking_date!,
        });
        const issues = taxCaseIssues(row, 'datev');
        if (row.status === 'draft')
          issues.push({
            code: 'datev_unposted_source',
            message: 'Entwurf vor Export prüfen und festschreiben.',
          });
        if (row.tax_components_valid === false)
          issues.push({
            code: 'tax_component_provenance_invalid',
            message:
              'Steuerkomponenten und Ursprungsbuchung stimmen nicht überein.',
          });
        if (row.posting_kind === 'manual' && row.tax_amount !== 0)
          issues.push({
            code: 'datev_source_component_adapter_unsupported',
            message:
              'Quelle mit expliziten Steuerkomponenten benötigt einen geprüften DATEV-Kontenadapter ohne zweite Steuerautomatik.',
          });
        if (
          mapping.blocking_reason &&
          !issues.some((issue) => issue.code === mapping.blocking_reason)
        )
          issues.push({
            code: mapping.blocking_reason,
            message:
              'Für diese Fall-/Satz-/Abzugskombination ist kein DATEV-Export freigegeben.',
          });
        return issues.map((issue) => ({
          id: row.id,
          reason: issue.code,
          message: issue.message,
          mapping,
        }));
      });
      if (blockers.length)
        throw new ConflictException({
          error: 'datev_export_blocked',
          blocking_issues: blockers,
          message:
            'DATEV-Export gesperrt. Die genannten Quellfälle oder Komponenten sind nicht exportierbar. Z3 erhält die Originaldaten vollständig.',
        });
      // The prior writer put tax basis/amount in EXTF fields "Forderungsart"
      // and "Veranlagungsjahr", mixed sign conventions and could duplicate
      // explicit VAT journal lines through DATEV automatic accounts. Do not
      // release an accounting import file until the mapping and a real DATEV
      // test import are reviewed. Z3 retains the underlying rows losslessly.
      throw new ConflictException({
        error: 'datev_mapping_not_verified',
        message:
          'DATEV-Export gesperrt: EXTF-Feldmapping, Soll/Haben, Steuerautomatik und Generalumkehr benötigen fachliche Freigabe und einen echten DATEV-Testimport. Für Rohdaten den Z3-Export verwenden.',
      });
    });
  }

  // -------------------------------------------------------------------------
  // P0-09: Restore-fähiger Backup-Export (GET /v1/export/backup)
  // -------------------------------------------------------------------------

  /**
   * Fach-Tabellen aus der DB (information_schema), gefiltert auf
   * `public`, ohne Auth-/Infra-Tabellen und ohne internes Rauschen.
   */
  private async exportRows(
    table: string,
    tid: string,
    sqlTextValues = false,
  ): Promise<Record<string, unknown>[]> {
    const columns = await this.db.execute(sql`
      select column_name, data_type from information_schema.columns
      where table_schema = current_schema() and table_name = ${table}
      order by ordinal_position`);
    if (table === 'bookings')
      assertTaxModelColumns(
        columns.rows.map((column) => String(column.column_name)),
      );
    const hasTenant = columns.rows.some(
      (column) => column.column_name === 'tenant_id',
    );
    let filter;
    if (table === 'tenants') filter = sql`id = ${tid}`;
    else if (hasTenant) filter = sql`tenant_id = ${tid}`;
    else if (GLOBAL_CATALOG_TABLES.has(table)) filter = sql`true`;
    else
      throw new BadRequestException(
        `Export ohne Mandantenzuordnung nicht erlaubt: ${table}`,
      );
    const safeColumns = columns.rows.filter((column) =>
      isExportColumn(table, String(column.column_name)),
    );
    if (
      BANK_EXPORT_COLUMNS[table]?.some(
        (name) => !safeColumns.some((column) => column.column_name === name),
      )
    )
      throw new ConflictException({ error: 'bank_export_schema_incomplete' });
    // PostgreSQL's textual values preserve JSON null vs SQL NULL, scalar JSON,
    // numeric precision, bytea and timestamp microseconds during SQL replay.
    const fields = sql.join(
      safeColumns.map((column) => {
        const name = sql.identifier(String(column.column_name));
        const jsonType =
          column.data_type === 'json' || column.data_type === 'jsonb';
        return sqlTextValues || jsonType ? sql`${name}::text as ${name}` : name;
      }),
      sql`, `,
    );
    const result = await this.db.execute(
      sql`select ${fields} from ${sql.identifier(table)} where ${filter}`,
    );
    if (table === 'bookings') assertTaxModelRows(result.rows);
    return table === 'audit_events'
      ? result.rows.map(projectBankAudit)
      : result.rows;
  }

  async listBackupTables(): Promise<string[]> {
    const res = await this.db.execute(sql`
      select table_name from information_schema.tables
      where table_schema = current_schema() and table_type = 'BASE TABLE'
      order by table_name`);
    const rows = res.rows as Array<{
      table_name: string;
    }>;
    const tables = rows
      .map((r) => String(r.table_name))
      .filter((t) => !EXCLUDED_TABLES.has(t));
    for (const table of tables) {
      if (!BACKUP_TABLE_ORDER.includes(table)) {
        throw new BadRequestException(
          `Export-Scope nicht freigegeben (Allowlist): ${table}`,
        );
      }
    }
    const missing = BACKUP_TABLE_ORDER.filter(
      (table) => !tables.includes(table),
    );
    if (missing.length)
      throw new ConflictException(
        `Export-Schema unvollständig, fehlende Tabellen: ${missing.join(', ')}`,
      );
    return tables;
  }

  /** Match composite columns by attnum ordinality, never by a cross join. */
  private async foreignKeyLinks(): Promise<ExportRelation[]> {
    const result = await this.db.execute(sql`
      select fk.conname as constraint, key.ordinality::integer as position,
             child.relname as tabelle, ca.attname as feld,
             parent.relname as referenziert_tabelle, pa.attname as referenziert_feld,
             pn.nspname = current_schema() as same_schema, fk.condeferrable as deferred
      from pg_constraint fk
      join pg_class child on child.oid = fk.conrelid
      join pg_namespace cn on cn.oid = child.relnamespace
      join pg_class parent on parent.oid = fk.confrelid
      join pg_namespace pn on pn.oid = parent.relnamespace
      cross join lateral unnest(fk.conkey, fk.confkey) with ordinality as key(child_col, parent_col, ordinality)
      join pg_attribute ca on ca.attrelid = child.oid and ca.attnum = key.child_col
      join pg_attribute pa on pa.attrelid = parent.oid and pa.attnum = key.parent_col
      where fk.contype = 'f' and cn.nspname = current_schema()
      order by child.relname, fk.conname, key.ordinality`);
    return result.rows
      .filter((row) => !EXCLUDED_TABLES.has(String(row.tabelle)))
      .map((row) => {
        if (!row.same_schema)
          throw new ConflictException(
            'Schemaübergreifender Fremdschlüssel im Export nicht unterstützt.',
          );
        return {
          constraint: String(row.constraint),
          position: Number(row.position),
          tabelle: String(row.tabelle),
          feld: String(row.feld),
          referenziert_tabelle: String(row.referenziert_tabelle),
          referenziert_feld: String(row.referenziert_feld),
          ...(row.deferred ? { deferred: true } : {}),
        };
      });
  }

  async foreignKeyGraph(
    links?: ExportRelation[],
  ): Promise<Map<string, string[]>> {
    const deps = new Map<string, string[]>(
      Object.entries(BANK_RESTORE_DEPENDENCIES).map(([table, parents]) => [
        table,
        [...parents],
      ]),
    );
    for (const link of links ?? (await this.foreignKeyLinks())) {
      if (link.deferred || link.tabelle === link.referenziert_tabelle) continue;
      const parents = deps.get(link.tabelle) ?? [];
      if (!parents.includes(link.referenziert_tabelle))
        parents.push(link.referenziert_tabelle);
      deps.set(link.tabelle, parents);
    }
    return deps;
  }

  private async collectExportData(sqlTextValues = false) {
    const tables = await this.listBackupTables();
    const daten: Record<string, Record<string, unknown>[]> = {};
    const counts: Record<string, number> = {};
    for (const table of tables) {
      daten[table] = await this.exportRows(table, tenantId(), sqlTextValues);
      counts[table] = daten[table].length;
    }
    const links = await this.foreignKeyLinks();
    const grouped = new Map<string, ExportRelation[]>();
    for (const link of links) {
      const key = JSON.stringify([link.tabelle, link.constraint]);
      grouped.set(key, [...(grouped.get(key) ?? []), link]);
    }
    for (const group of grouped.values()) {
      const first = group[0];
      const parentKeys = new Set(
        (daten[first.referenziert_tabelle] ?? []).map((row) =>
          JSON.stringify(group.map((link) => row[link.referenziert_feld])),
        ),
      );
      for (const row of daten[first.tabelle] ?? []) {
        const values = group.map((link) => row[link.feld]);
        if (values.some((value) => value === null)) continue;
        if (!parentKeys.has(JSON.stringify(values))) {
          // Do not fetch missing parents unscoped: that would leak another tenant.
          throw new ConflictException(
            `Fremdschlüssel außerhalb des Mandantenexports: ${first.tabelle}.${first.constraint}`,
          );
        }
      }
    }
    const beziehungen = links.filter((link) =>
      tables.includes(link.referenziert_tabelle),
    );
    for (const source of daten.bank_sources ?? []) {
      const document = (daten.documents ?? []).find(
        (row) => row.id === source.document_id,
      );
      if (
        !document ||
        document.kind !== 'bank_source' ||
        !document.path ||
        document.content_sha256 !== source.sha256 ||
        document.original_format !== source.format ||
        Number(document.bytes) < 1
      )
        throw new ConflictException({
          error: 'bank_source_export_integrity_failed',
        });
    }
    return { tables, daten, counts, beziehungen };
  }

  /** Classify retained audit IDs, never manufacture missing capture history. */
  private sourceProvenance(events: Record<string, unknown>[]) {
    const ids = (matches: (action: string) => boolean) =>
      events
        .filter((row) => matches(String(row.action)))
        .map((row) => String(row.id))
        .sort();
    return {
      booking_baseline_ids: ids((action) => action === 'booking.db.baseline'),
      booking_capture_event_ids: ids(
        (action) => action === 'booking.db.insert',
      ),
      prior_restore_event_ids: ids((action) => action.startsWith('restore.')),
      description:
        'Baseline-Ereignisse belegen nur den Migrationsstand, nicht die ursprüngliche Erfassung. restore.* sind Wiederherstellungsbeobachtungen. Datiert ergänzte Belegprüfungen schließen keine frühere Historienlücke.',
    };
  }

  /** Read originals once; missing or changed bytes must not produce a successful backup. */
  private async originalDocuments(
    rows: Record<string, unknown>[],
  ): Promise<BackupFilePart[]> {
    const originals: BackupFilePart[] = [];
    if (
      rows.some(
        (row) =>
          row.kind === 'bank_source' && (!row.path || !row.content_sha256),
      )
    )
      throw new ConflictException({
        error: 'bank_source_export_integrity_failed',
      });
    for (const row of rows.filter((row) => row.path !== '')) {
      const file = await readStoredFile(
        typeof row.path === 'string' ? row.path : '',
      );
      if (!file)
        throw new ConflictException(`Originalbeleg fehlt: ${String(row.id)}`);
      if (row.content_sha256 && row.content_sha256 !== file.sha256) {
        throw new ConflictException(
          `Beleg-Hash stimmt nicht: ${String(row.id)}`,
        );
      }
      if (row.kind === 'bank_source') {
        const mediaType = await validateBankSourceContent(
          Buffer.from(file.base64, 'base64'),
          row.original_format as 'camt' | 'mt940',
        );
        const metadata =
          typeof row.extracted_json === 'string'
            ? (JSON.parse(row.extracted_json) as { media_type?: string })
            : (row.extracted_json as { media_type?: string } | null);
        if (metadata?.media_type !== mediaType)
          throw new ConflictException({
            error: 'bank_source_export_integrity_failed',
          });
      }
      // Legacy rows predate byte metadata. A stored hash means size is authoritative too.
      if (
        (row.content_sha256 || Number(row.bytes) > 0) &&
        String(row.bytes) !== String(file.bytes)
      ) {
        throw new ConflictException(
          `Beleg-Dateigröße stimmt nicht: ${String(row.id)}`,
        );
      }
      originals.push({
        document_id: String(row.id),
        backup_path: `documents/${String(row.id)}`,
        number: typeof row.number === 'string' ? row.number : '',
        filename: typeof row.filename === 'string' ? row.filename : '',
        ...file,
      });
    }
    return originals;
  }

  /** Production exports share one MVCC snapshot across rows, metadata and counts. */
  private async withExportSnapshot<T>(
    fn: (service: ExportService) => Promise<T>,
  ): Promise<T> {
    tenantId();
    if (!('transaction' in this.database)) return fn(this);
    return this.database.transaction(async (tx) => {
      await tx.execute(
        sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`,
      );
      const service = new ExportService({
        execute: async (query) => {
          const result = await tx.execute(query);
          return { rows: result.rows as Record<string, unknown>[] };
        },
        resolveMigrationDirectory: () =>
          this.database.resolveMigrationDirectory
            ? this.database.resolveMigrationDirectory()
            : join(process.cwd(), 'drizzle'),
      });
      return fn(service);
    });
  }

  exportBackup() {
    return this.withExportSnapshot((service) => service.buildBackup());
  }

  /** SQL is fresh-database-only; auth structures are empty, credentials are never copied. */
  private async buildBackup() {
    const tid = tenantId();
    const migDir = this.database.resolveMigrationDirectory
      ? this.database.resolveMigrationDirectory()
      : join(process.cwd(), 'drizzle');
    const migrations = readMigrationFiles(migDir);
    const applied = await this.db.execute(
      sql`select name from __vibeaccounting_migrations order by name`,
    );
    if (
      !migrations.length ||
      JSON.stringify(applied.rows.map((row) => row.name)) !==
        JSON.stringify(migrations.map((migration) => migration.name))
    ) {
      throw new ConflictException(
        'Migrationsstand und Schema-Dateien stimmen nicht überein.',
      );
    }
    const {
      tables,
      daten,
      counts: rowCounts,
      beziehungen,
    } = await this.collectExportData(true);
    const dependencies = await this.foreignKeyGraph(beziehungen);
    // Source audit IDs must exist before ANY business insertion, including
    // deterministic non-core writers. The owner-only helper labels new events.
    for (const table of tables.filter(
      (name) => !['tenants', 'audit_events'].includes(name),
    )) {
      dependencies.set(table, [
        ...(dependencies.get(table) ?? []),
        'audit_events',
      ]);
    }
    // Evidence guards require the retained same-tenant link; policy account
    // arrays are guarded references, not catalog-visible foreign keys.
    dependencies.set('booking_evidence', [
      ...(dependencies.get('booking_evidence') ?? []),
      'booking_documents',
    ]);
    dependencies.set('booking_capture_policies', [
      ...(dependencies.get('booking_capture_policies') ?? []),
      'chart_of_accounts',
    ]);
    // Refund INSERT guards inspect the original cancelled invoice state.
    // Restore that state immediately after its guarded item insertion.
    dependencies.set('invoice_tax_supplements', [
      ...(dependencies.get('invoice_tax_supplements') ?? []),
      'invoice_items',
    ]);
    dependencies.set('invoice_refunds', [
      ...(dependencies.get('invoice_refunds') ?? []),
      'invoice_items',
    ]);
    // Contract validation needs frozen items and role accounts before any
    // generated invoice bookings. Event FK on bookings is explicitly deferred.
    dependencies.set('invoice_service_contracts', [
      ...(dependencies.get('invoice_service_contracts') ?? []),
      'invoice_items',
      'chart_of_accounts',
    ]);
    dependencies.set('bookings', [
      ...(dependencies.get('bookings') ?? []),
      'invoice_service_contracts',
    ]);
    dependencies.set(
      'accounting_periods',
      tables.filter((table) => table !== 'accounting_periods'),
    );
    const ordered = topoSortTables(tables, dependencies);
    // The item guard requires a draft parent at INSERT time. Recreate that
    // legitimate transition inside this transaction, then restore exact status.
    // All constraints and immutable-original checks remain enabled.
    const filingTables = new Set([
      'filing_records',
      'filing_sources',
      'filing_events',
    ]);
    const closingTables = new Set([
      'closing_records',
      'closing_sources',
      'closing_documents',
      'closing_events',
    ]);
    const backupId = randomUUID();
    const restoreReason = `restore:${backupId}; Fresh tenant backup replay with preserved source history`;
    const literal = (value: unknown) =>
      `'${String(value).replace(/'/g, "''")}'`;
    const dataChunks: string[] = [TAX_RESTORE_PREFLIGHT];
    for (const table of ordered) {
      if (
        filingTables.has(table) ||
        closingTables.has(table) ||
        table === 'accounting_periods' ||
        table === 'workflow_removals' ||
        table === 'invoice_tax_supplement_attempts' ||
        table === 'invoice_tax_supplement_outcomes' ||
        table === 'invoice_pending_tax_attempts' ||
        table === 'invoice_pending_tax_outcomes'
      )
        continue;
      const rows: Array<Record<string, unknown>> =
        table === 'invoices'
          ? daten[table].map((row) => ({ ...row, status: 'draft' }))
          : daten[table].map((row) => bankRestoreRow(table, row));
      if (table === 'invoice_service_events') {
        // A predecessor must already be visible to SQL transition reconstruction.
        for (const event of [...rows].sort(
          (a, b) =>
            String(a.invoice_id).localeCompare(String(b.invoice_id)) ||
            Number(a.version) - Number(b.version),
        ))
          dataChunks.push(buildInsertStatement(table, [event]));
      } else {
        const statement = buildInsertStatement(table, rows);
        if (statement) dataChunks.push(statement);
      }
      if (table === 'invoice_items') {
        for (const invoice of daten.invoices ?? []) {
          if (invoice.status !== 'draft')
            dataChunks.push(
              `UPDATE "invoices" SET "status" = ${literal(invoice.status)} WHERE "id" = ${literal(invoice.id)};`,
            );
        }
      }
      if (table === 'audit_events') {
        dataChunks.push(
          "SELECT set_config('vibe.actor', current_user, true);",
          `SELECT journal_begin_restore(${literal(restoreReason)});`,
        );
      }
    }
    // Failed attempt/outcome must be visible before the next attempt. Do not
    // disable the delivery guards during restricted backup replay.
    for (const [attemptTable, outcomeTable] of [
      ['invoice_tax_supplement_attempts', 'invoice_tax_supplement_outcomes'],
      ['invoice_pending_tax_attempts', 'invoice_pending_tax_outcomes'],
    ]) {
      for (const attempt of [...(daten[attemptTable] ?? [])].sort(
        (a, b) =>
          String(a.started_at).localeCompare(String(b.started_at)) ||
          String(a.id).localeCompare(String(b.id)),
      )) {
        dataChunks.push(buildInsertStatement(attemptTable, [attempt]));
        const outcomes = (daten[outcomeTable] ?? []).filter(
          (outcome) => outcome.attempt_id === attempt.id,
        );
        for (const outcome of outcomes)
          dataChunks.push(buildInsertStatement(outcomeTable, [outcome]));
      }
    }
    // State guards need each predecessor and submission visible before a
    // successor. One INSERT per version/event preserves the original chain;
    // batching all records first would make historical submissions invalid.
    const filings = [...(daten.filing_records ?? [])].sort(
      (a, b) => Number(a.version) - Number(b.version),
    );
    for (const filing of filings) {
      dataChunks.push(buildInsertStatement('filing_records', [filing]));
      const sources = (daten.filing_sources ?? []).filter(
        (row) => row.filing_id === filing.id,
      );
      if (sources.length)
        dataChunks.push(buildInsertStatement('filing_sources', sources));
      const events = (daten.filing_events ?? [])
        .filter((row) => row.filing_id === filing.id)
        .sort(
          (a, b) =>
            Number(b.type === 'submitted') - Number(a.type === 'submitted'),
        );
      for (const event of events)
        dataChunks.push(buildInsertStatement('filing_events', [event]));
    }
    for (const closing of [...(daten.closing_records ?? [])].sort(
      (a, b) => Number(a.version) - Number(b.version),
    )) {
      dataChunks.push(buildInsertStatement('closing_records', [closing]));
      for (const table of [
        'closing_sources',
        'closing_documents',
        'closing_events',
      ]) {
        const rows = (daten[table] ?? []).filter(
          (row) => row.closing_id === closing.id,
        );
        if (rows.length) dataChunks.push(buildInsertStatement(table, rows));
      }
    }
    // Removal guards inspect complete retained records and their source/event
    // chains. Do not freeze a restored invoice before its items and final state
    // have been reconstructed. Keep every ordinary database guard enabled.
    const removals = buildInsertStatement(
      'workflow_removals',
      daten.workflow_removals ?? [],
    );
    if (removals) dataChunks.push(removals);
    const periods = buildInsertStatement(
      'accounting_periods',
      daten.accounting_periods ?? [],
    );
    if (periods) dataChunks.push(periods);
    const observationTables: Record<string, string> = {
      chart_of_accounts: 'chart_of_accounts',
      categories: 'categories',
      bank_accounts: 'bank_accounts',
      bank_account_links: 'bank_account_links',
      bank_sync_runs: 'bank_sync_runs',
      bank_sources: 'bank_sources',
      bank_transactions: 'bank_transactions',
      contacts: 'contacts',
      contact_addresses: 'contact_addresses',
      company_details: 'company_details',
      person_details: 'person_details',
      contact_type_links: 'contact_type_links',
      person_roles: 'person_roles',
      bookings: 'booking',
      number_ranges: 'number_range',
      accounting_periods: 'period',
      booking_documents: 'booking_document',
      booking_evidence: 'booking_evidence',
      booking_capture_policies: 'booking_capture_policy',
      booking_capital_classifications: 'capital_classification',
      invoice_corrections: 'invoice_correction',
      invoice_refunds: 'invoice_refund',
      invoice_tax_supplements: 'invoice_tax_supplement',
      invoice_tax_supplement_attempts: 'invoice_tax_supplement_attempt',
      invoice_tax_supplement_outcomes: 'invoice_tax_supplement_outcome',
      invoice_pending_tax_attempts: 'invoice_pending_tax_attempt',
      invoice_pending_tax_outcomes: 'invoice_pending_tax_outcome',
      invoice_service_contracts: 'monthly_service_contract',
      invoice_service_events: 'monthly_service_event',
      assets: 'asset',
      asset_depreciations: 'asset_depreciation',
      asset_disposals: 'asset_disposal',
      filing_records: 'filing',
      filing_sources: 'filing_source',
      filing_events: 'filing_event',
      closing_records: 'closing',
      closing_sources: 'closing_source',
      closing_documents: 'closing_document',
      closing_events: 'closing_event',
    };
    const observationCounts = Object.fromEntries(
      Object.entries(observationTables).map(([table, entity]) => [
        `restore.${entity}.db.insert`,
        rowCounts[table] ?? 0,
      ]),
    );
    // The central restore audit trigger prefixes the original marker event.
    // Both active and already-restored markers produce one observation each.
    observationCounts['restore.workflow.archive'] = (
      daten.workflow_removals ?? []
    ).filter((row) => row.restored_at === null).length;
    observationCounts['restore.workflow.restore'] = (
      daten.workflow_removals ?? []
    ).filter((row) => row.restored_at !== null).length;
    // A legacy high-water mark without an imported ordinary reservation
    // causes the guarded writer to add one separately labelled observation.
    const allocations = await this.db.execute(sql`
      SELECT count(*)::integer AS count FROM number_ranges r
      CROSS JOIN LATERAL (SELECT lpad((COALESCE(r.year,extract(year from current_date)::integer)%100)::text,2,'0')
        || COALESCE(r.letter,'') || COALESCE(r.prefix,'') || lpad(r.current::text,greatest(3,length(r.current::text)),'0') AS emitted) n
      WHERE r.tenant_id=${tid} AND r.current>0 AND NOT EXISTS(
        SELECT 1 FROM audit_events a WHERE a.tenant_id=r.tenant_id AND a.action='number_range.allocate'
        AND a.entity_id=r.id AND a.after->>'kind'=r.kind AND a.after->>'number'=emitted
        AND (a.after->>'sequence')::integer=r.current)
    `);
    observationCounts['restore.number_range.allocate'] = Number(
      allocations.rows[0].count,
    );
    const documents = await this.originalDocuments(daten.documents ?? []);
    const schemaSql = [
      ...migrations.map((migration) => migration.sql),
      `CREATE TABLE __vibeaccounting_migrations (
        name TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );`,
      buildInsertStatement(
        '__vibeaccounting_migrations',
        migrations.map((migration) => ({ name: migration.name })),
      ),
      // 0003 creates a random bootstrap tenant. On this fresh schema it has no
      // dependants; remove that seed before restoring the authenticated tenant.
      'DELETE FROM tenants;',
    ].join('\n');
    const files: Record<string, string> = {
      'schema.sql': schemaSql,
      'data.sql': dataChunks.join('\n\n'),
    };
    for (const migration of migrations)
      files[`schema/${migration.name}`] = migration.sql;
    const parts: Record<string, { sha256: string; bytes: number }> = {};
    for (const [name, text] of Object.entries(files)) {
      parts[name] = {
        sha256: createHash('sha256').update(text).digest('hex'),
        bytes: Buffer.byteLength(text),
      };
    }
    for (const document of documents) {
      parts[document.backup_path] = {
        sha256: document.sha256,
        bytes: document.bytes,
      };
    }
    const manifest = {
      schema: BACKUP_SCHEMA,
      tax_model_version: TAX_MODEL_VERSION,
      tax_rule_version: TAX_RULE_VERSION,
      backup_id: backupId,
      source_provenance: this.sourceProvenance(daten.audit_events ?? []),
      restore_audit: {
        actor: 'current_user',
        reason: restoreReason,
        source_events: rowCounts.audit_events ?? 0,
        observation_counts: observationCounts,
      },
      relationships: beziehungen,
      banking_restore: {
        connection_status: 'disconnected',
        account_links_active: false,
        access_data: 'omitted; reauthentication required',
        financial_history: 'preserved',
      },
      migrations_version: migrations.map((migration) => migration.name),
      erzeugt_am: new Date().toISOString(),
      tenant_id: tid,
      row_counts: rowCounts,
      documents: documents.length,
      parts,
      restore:
        'Nur in eine leere PostgreSQL-Datenbank: body ausführen. documents[].base64 dekodieren und SHA-256 prüfen. Lokale Originale am documents.path ablegen; r2://bucket/tenant-id/object-id in denselben Bucket unter tenant-id/object-id hochladen. Bucketname, Tenant-UUID und Objektschlüssel unverändert erhalten; andere Bucketnamen oder Tenants werden nicht unterstützt. Auth-Zugänge separat neu einrichten.',
    };
    const body = [
      '-- VibeAccounting Fach-Backup. Nur für eine leere Datenbank.',
      'BEGIN;',
      'SET TRANSACTION ISOLATION LEVEL READ COMMITTED;',
      'SET LOCAL standard_conforming_strings = on;',
      'SET CONSTRAINTS ALL DEFERRED;',
      '-- ===== schema.sql =====',
      files['schema.sql'],
      '-- ===== data.sql =====',
      files['data.sql'],
      'COMMIT;',
    ].join('\n');
    return {
      filename: `vibeaccounting_backup_${manifest.erzeugt_am.replace(/[-:TZ.]/g, '')}.sql`,
      body,
      files,
      documents,
      manifest,
      parts,
      rowCounts,
      documentCount: documents.length,
    };
  }

  // -------------------------------------------------------------------------
  // P1-06: GoBD-Z3-Datenexport (GET /v1/export/z3)
  // -------------------------------------------------------------------------

  /**
   * Vollständiger Datenzugriff nach GoBD-Z3-Grundätzen: Daten-/Feld-
   * beschreibung, Stammdaten inkl. Historie (audit_events), Journal
   * (bookings = Buchungssätze), Beziehungen (FK-Liste) und Original-
   * belege (base64) — plus Manifest mit sha256. Pragmatisch klein.
   */
  exportZ3() {
    return this.withExportSnapshot((service) => service.buildZ3());
  }

  private async buildZ3(): Promise<{
    filename: string;
    bundle: Record<string, unknown>;
    counts: Record<string, number>;
  }> {
    const tid = tenantId();
    const migrations = readMigrationFiles(
      this.database.resolveMigrationDirectory?.() ??
        join(process.cwd(), 'drizzle'),
    );
    const applied = await this.db.execute(
      sql`select name from __vibeaccounting_migrations order by name`,
    );
    if (
      !migrations.length ||
      JSON.stringify(applied.rows.map((row) => row.name)) !==
        JSON.stringify(migrations.map((migration) => migration.name))
    ) {
      throw new ConflictException(
        'Migrationsstand und Schema-Dateien stimmen nicht überein.',
      );
    }
    const { tables, daten, counts, beziehungen } =
      await this.collectExportData();

    // Feldbeschreibung aus information_schema (Tabelle, Feld, Typ,
    // Nullable, Bedeutung = Kommentar oder Typbeschreibung).
    const colRes = await this.db.execute(sql`
      select table_name, column_name, data_type, is_nullable
      from information_schema.columns
      where table_schema = current_schema()
      order by table_name, ordinal_position`);
    const colRows = (
      Array.isArray(colRes) ? colRes : (colRes?.rows ?? [])
    ) as Array<{
      table_name: string;
      column_name: string;
      data_type: string;
      is_nullable: string;
    }>;
    const feldbeschreibung = colRows
      .filter(
        (c) =>
          tables.includes(String(c.table_name)) &&
          isExportColumn(String(c.table_name), String(c.column_name)),
      )
      .map((c) => ({
        tabelle: String(c.table_name),
        feld: String(c.column_name),
        datentyp: String(c.data_type),
        ...(c.data_type === 'json' || c.data_type === 'jsonb'
          ? {
              kodierung:
                'PostgreSQL JSON-Text, verlustfrei; SQL NULL bleibt null',
            }
          : {}),
        nullable: String(c.is_nullable) === 'YES',
        bedeutung: `${String(c.data_type)}${String(c.is_nullable) === 'YES' ? ', optional' : ', Pflichtfeld'}`,
      }));

    const belege = await this.originalDocuments(daten.documents ?? []);

    const journal = daten['bookings'] ?? [];
    const stammdatenTabellen = tables.filter(
      (t) => t !== 'bookings' && t !== 'audit_events' && (counts[t] ?? 0) > 0,
    );
    const bundle = {
      format: Z3_SCHEMA,
      tax_model_version: TAX_MODEL_VERSION,
      tax_rule_version: TAX_RULE_VERSION,
      erzeugt_am: new Date().toISOString(),
      tenant_id: tid,
      datenbeschreibung: {
        zeichensatz: 'UTF-8',
        dateiformat:
          'JSON; BIGINT/NUMERIC und JSON/JSONB bleiben verlustfreie PostgreSQL-Textwerte, SQL NULL bleibt null.',
        beschreibung:
          'Vollständiger Datenzugriff je GoBD-Z3: alle Fachdaten des Mandanten inkl. Feldbeschreibung, Historie und Originalbelegen.',
        tabellen: tables,
        felder: feldbeschreibung,
      },
      daten: daten,
      stammdaten: stammdatenTabellen,
      journal: {
        beschreibung:
          'Buchungssätze: coa_id = Sollkonto, counter_coa_id = Habenkonto. amount hat Maßstab 10000 je EUR. Für posting_kind=import wird der Betrag mit dem Vorzeichen der ursprünglichen Importbuchung multipliziert; reversal_of bis zur Wurzel verfolgen. Andere Buchungen verwenden amount direkt. Storno ist über reversal_of/reversed_by verknüpft. Die Auswertung berücksichtigt posted und reversed; draft und Bankbewegungen werden separat aufbewahrt. Währungen getrennt auswerten, keine impliziten Steuerbuchungen aus tax_amount erzeugen. audit_events enthält die verfügbare Historie.',
        included_statuses: ['posted', 'reversed'],
        tax_components:
          'manual: amount ist Netto, tax_amount ist die Gesamtsteuer des Quellfalls. manual-tax: echtes Kontenpaar mit tax_source_booking_id, ohne eigene Steuerberechnung. RC-Steuerschuld und abziehbare Vorsteuer werden aus derselben Quelle ermittelt; keine synthetischen Journalzeilen.',
        amount_scale: 10000,
        tabellen: ['bookings', 'audit_events'],
        zeilen: journal.length,
      },
      audit_events: daten['audit_events'] ?? [],
      audit: {
        beschreibung:
          'Historische Ereignisse behalten IDs und volle Snapshots. Gelöschte Entitäten bleiben in der Historie; entity_id ist kein garantierter Live-Fremdschlüssel. restore.* sind getrennte Wiederherstellungsbeobachtungen, keine ursprünglichen Geschäftsereignisse.',
        source_provenance: this.sourceProvenance(daten.audit_events ?? []),
        entity_links: Object.fromEntries<{
          table: string;
          key: string;
          snapshot_key: string;
        }>([
          [
            'invoice_tax_supplement',
            { table: 'invoice_tax_supplements', key: 'id', snapshot_key: 'id' },
          ],
          [
            'invoice_tax_supplement_attempt',
            {
              table: 'invoice_tax_supplement_attempts',
              key: 'id',
              snapshot_key: 'id',
            },
          ],
          [
            'invoice_tax_supplement_outcome',
            {
              table: 'invoice_tax_supplement_outcomes',
              key: 'id',
              snapshot_key: 'id',
            },
          ],
          [
            'booking_evidence',
            { table: 'booking_evidence', key: 'id', snapshot_key: 'id' },
          ],
          [
            'capital_classification',
            {
              table: 'booking_capital_classifications',
              key: 'id',
              snapshot_key: 'id',
            },
          ],
          [
            'booking_capture_policy',
            {
              table: 'booking_capture_policies',
              key: 'id',
              snapshot_key: 'id',
            },
          ],
          ...[
            'chart_of_accounts',
            'categories',
            'bank_accounts',
            'contacts',
          ].map(
            (table) =>
              [table, { table, key: 'id', snapshot_key: 'id' }] as const,
          ),
          ...[
            'contact_addresses',
            'company_details',
            'person_details',
            'contact_type_links',
            'person_roles',
          ].map(
            (entity) =>
              [
                entity,
                { table: 'contacts', key: 'id', snapshot_key: 'contact_id' },
              ] as const,
          ),
        ]),
      },
      beziehungen,
      originalbelege: belege,
      manifest: {},
    };
    const manifest = {
      migrations_version: (
        await this.db.execute(
          sql`select name from __vibeaccounting_migrations order by name`,
        )
      ).rows.map((r: Record<string, unknown>) => String(r.name)),
      erzeugt_am: bundle.erzeugt_am,
      source_provenance: bundle.audit.source_provenance,
      zeilenzahl_je_tabelle: counts,
      beleg_anzahl: belege.length,
      teile: Object.fromEntries(
        Object.entries(bundle)
          .filter(([name]) => name !== 'manifest')
          .map(([name, value]) => {
            const bytes = Buffer.from(JSON.stringify(value));
            return [
              name,
              {
                bytes: bytes.length,
                sha256: createHash('sha256').update(bytes).digest('hex'),
              },
            ];
          }),
      ),
    };
    bundle.manifest = manifest;

    const filename = `gobd_z3_datenexport_${bundle.erzeugt_am.replace(/[-:TZ.]/g, '')}.json`;
    return { filename, bundle, counts };
  }
}
