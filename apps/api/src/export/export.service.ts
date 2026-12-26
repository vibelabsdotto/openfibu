import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tenantId } from '../common/tenant';
import { TAX_MODEL_VERSION, taxRuleVersionForRows } from '../common/tax-cases';
import {
  assertTaxModelColumns,
  assertTaxModelRows,
  Z3_SCHEMA,
} from './tax-model-export';
import {
  validateBankSourceContent,
  type BankSourceFormat,
} from '../documents/bank-source';
import {
  BANK_EXPORT_COLUMNS,
  BANK_RESTORE_DEPENDENCIES,
  isExportColumn,
  projectBankAudit,
} from './banking-export';
import { DatabaseService } from '../database/database.service';
import {
  BACKUP_TABLE_ORDER,
  EXCLUDED_TABLES,
  FIELD_MEANINGS,
  GLOBAL_CATALOG_TABLES,
  missingIssuedFiles,
  type BackupFilePart,
  type BackupStoredFile,
  readMigrationFiles,
  readStoredFile,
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

/** Eight files at a time instead of one after the other. */
async function readAll(paths: readonly unknown[]) {
  const files: Awaited<ReturnType<typeof readStoredFile>>[] = [];
  for (let i = 0; i < paths.length; i += 8)
    files.push(
      ...(await Promise.all(
        paths
          .slice(i, i + 8)
          .map((path) => readStoredFile(typeof path === 'string' ? path : '')),
      )),
    );
  return files;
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
    const stored = rows.filter((row) => row.path !== '');
    const files = await readAll(stored.map((row) => row.path));
    for (const [index, row] of stored.entries()) {
      const file = files[index];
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
          row.original_format as BankSourceFormat,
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

  /** Issued files by hash; a missing or changed file stops the export. */
  private async issuedFiles(
    rows: Record<string, unknown>[],
  ): Promise<BackupStoredFile[]> {
    const files = await readAll(rows.map((row) => row.path));
    return rows.map((row, index) => {
      const file = files[index];
      const sha256 = String(row.sha256);
      if (!file)
        throw new ConflictException(`Ausgestellte Datei fehlt: ${sha256}`);
      if (file.sha256 !== sha256 || String(row.bytes) !== String(file.bytes))
        throw new ConflictException(`Datei-Hash stimmt nicht: ${sha256}`);
      return {
        sha256,
        backup_path: `files/${sha256}`,
        media_type: String(row.media_type),
        bytes: file.bytes,
        base64: file.base64,
      };
    });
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
    const applied = await this.db.execute(
      sql`select hash, created_at from public.__drizzle_migrations order by id`,
    );
    let migrations: ReturnType<typeof readMigrationFiles>;
    try {
      migrations = readMigrationFiles(
        this.database.resolveMigrationDirectory?.() ??
          join(process.cwd(), 'drizzle'),
        applied.rows.map((row) => ({
          hash: row.hash,
          created_at: row.created_at,
        })),
      );
    } catch {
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
        bedeutung: `${String(c.data_type)}${String(c.is_nullable) === 'YES' ? ', optional' : ', Pflichtfeld'}${FIELD_MEANINGS[`${String(c.table_name)}.${String(c.column_name)}`] ? `. ${FIELD_MEANINGS[`${String(c.table_name)}.${String(c.column_name)}`]}` : ''}`,
      }));

    const belege = await this.originalDocuments(daten.documents ?? []);
    const missing = missingIssuedFiles(daten);
    if (missing.length)
      throw new ConflictException(
        `Ausgestellte Datei fehlt: ${missing.join(', ')}`,
      );
    const dateien = await this.issuedFiles(daten.stored_files ?? []);

    const journal = daten['bookings'] ?? [];
    const stammdatenTabellen = tables.filter(
      (t) => t !== 'bookings' && t !== 'audit_events' && (counts[t] ?? 0) > 0,
    );
    const bundle = {
      format: Z3_SCHEMA,
      tax_model_version: TAX_MODEL_VERSION,
      tax_rule_version: taxRuleVersionForRows(journal),
      erzeugt_am: new Date().toISOString(),
      tenant_id: tid,
      datenbeschreibung: {
        zeichensatz: 'UTF-8',
        dateiformat:
          'JSON; BIGINT/NUMERIC und JSON/JSONB bleiben verlustfreie PostgreSQL-Textwerte, SQL NULL bleibt null.',
        beschreibung:
          'Vollständiger Datenzugriff je GoBD-Z3: alle Fachdaten des Mandanten inkl. Feldbeschreibung, Historie, Originalbelegen und ausgestellten Dateien.',
        tabellen: tables,
        felder: feldbeschreibung,
      },
      daten: daten,
      stammdaten: stammdatenTabellen,
      journal: {
        beschreibung:
          'Buchungssätze: coa_id = Sollkonto, counter_coa_id = Habenkonto. amount hat Maßstab 10000 je EUR. Für posting_kind=import wird der Betrag mit dem Vorzeichen der ursprünglichen Importbuchung multipliziert; reversal_of bis zur Wurzel verfolgen. Andere Buchungen verwenden amount direkt. Storno ist über reversal_of/reversed_by verknüpft. rationale ist die Herleitung, nicht Teil des Buchungstexts notes. Die Auswertung berücksichtigt posted und reversed; draft und Bankbewegungen werden separat aufbewahrt. Währungen getrennt auswerten, keine impliziten Steuerbuchungen aus tax_amount erzeugen. audit_events enthält die verfügbare Historie.',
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
          'Historische Ereignisse behalten IDs und Snapshots; Dateien stehen darin mit ihrem SHA-256. Gelöschte Entitäten bleiben in der Historie; entity_id ist kein garantierter Live-Fremdschlüssel. restore.* sind getrennte Wiederherstellungsbeobachtungen, keine ursprünglichen Geschäftsereignisse.',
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
            'invoice_tax_supplement_draft',
            {
              table: 'invoice_tax_supplement_drafts',
              key: 'id',
              snapshot_key: 'id',
            },
          ],
          [
            'invoice_tax_supplement_draft_command',
            {
              table: 'invoice_tax_supplement_draft_commands',
              key: 'id',
              snapshot_key: 'id',
            },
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
      ausgestellte_dateien: dateien,
      manifest: {},
    };
    const manifest = {
      migrations_version: migrations.map((migration) => migration.name),
      migration_lineage:
        migrations[0].name === '0000_fresh.sql' ? 'fresh' : 'historical',
      migration_journal: migrations.map(({ name, sha256, when }) => ({
        name,
        sha256,
        when,
      })),
      erzeugt_am: bundle.erzeugt_am,
      source_provenance: bundle.audit.source_provenance,
      zeilenzahl_je_tabelle: counts,
      beleg_anzahl: belege.length,
      datei_anzahl: dateien.length,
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
