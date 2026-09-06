import { Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { count } from 'drizzle-orm';
import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import { existsSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Pool } from 'pg';
import { currentTenant } from '../common/tenant';
import {
  assertOperatorRole,
  assertRuntimeRole,
} from '../../scripts/db-privileges';
import {
  assetCategories,
  bankAccounts,
  chartOfAccounts,
  databaseSchema,
  taxKeys,
} from './schema';

/**
 * Postgres via `pg` Pool + drizzle (CONTRACT §2).
 *
 * NOTE (nestjs-api-conventions pitfall 2): intentionally NOT @Injectable —
 * the constructor has a default param, which Nest cannot inject. The
 * DatabaseModule registers this class via factory provider
 * (`useFactory: () => new DatabaseService()`); lifecycle hooks still fire.
 *
 * `DATABASE_URL` belongs only to the HTTP runtime.
 * Production startup reads the role/catalog/migration state and fails closed.
 * It never migrates or seeds. Standalone operator scripts initialize the DB,
 * then grant the separate runtime role its reviewed business permissions.
 * Local NODE_ENV=development/test retains legacy automatic setup on loopback.
 */
export class DatabaseService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DatabaseService.name);
  readonly pool: Pool;
  readonly db: NodePgDatabase<typeof databaseSchema>;
  isReady = false;

  constructor(readonly databaseUrl = process.env.DATABASE_URL ?? '') {
    if (!databaseUrl) {
      throw new Error(
        'DATABASE_URL must be set (e.g. postgres://postgres:***@localhost:5433/vibeaccounting) — see apps/api/.env.example',
      );
    }
    this.pool = new Pool({ connectionString: databaseUrl });
    this.pool.on('error', (error) => {
      this.logger.error(`pg pool error: ${stringifyError(error)}`);
    });
    this.db = drizzle(this.pool, { schema: databaseSchema });
  }

  async onModuleInit(): Promise<void> {
    this.isReady = false;
    // Compatibility is confined to explicitly labelled local dev/test DBs.
    // Missing/unknown NODE_ENV takes the production path. No production escape.
    if (this.localDevelopmentDatabase()) {
      await this.runMigrations();
      await this.seedIfEmpty();
    } else {
      const client = await this.pool.connect();
      try {
        await assertRuntimeRole(client);
        const schemas = (
          await client.query<{ names: string[] }>(
            'SELECT current_schemas(false)::text[] AS names',
          )
        ).rows[0].names;
        if (
          schemas.some(
            (name) => !['public', 'pg_catalog', 'pg_temp'].includes(name),
          )
        )
          throw new Error('unsafe_runtime_database_role: search_path');
        const files = (await readdir(this.resolveMigrationDirectory()))
          .filter((file) => /^\d+.*\.sql$/.test(file))
          .sort();
        const applied = (
          await client.query<{ name: string }>(
            'SELECT name FROM public.__vibeaccounting_migrations ORDER BY name',
          )
        ).rows.map((row) => row.name);
        if (JSON.stringify(files) !== JSON.stringify(applied))
          throw new Error(
            'database_migrations_required: run standalone db:migrate and db:grant-runtime',
          );
        const initialized = (
          await client.query<{ ready: boolean }>(`SELECT
          EXISTS(SELECT 1 FROM public.tenants) AND
          EXISTS(SELECT 1 FROM public.chart_of_accounts) AND
          EXISTS(SELECT 1 FROM public.bank_accounts WHERE is_cash) AND
          EXISTS(SELECT 1 FROM public.asset_categories) AND
          EXISTS(SELECT 1 FROM public.tax_keys) AS ready`)
        ).rows[0].ready;
        if (!initialized)
          throw new Error(
            'database_initialization_required: run standalone db:migrate',
          );
      } finally {
        client.release();
      }
    }
    this.isReady = true;
  }

  private localDevelopmentDatabase(): boolean {
    if (!['development', 'test'].includes(process.env.NODE_ENV ?? ''))
      return false;
    const url = new URL(this.databaseUrl);
    return ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  }

  /** Standalone operator entry only. Never called by Nest lifecycle hooks. */
  async initializeForOperator(): Promise<void> {
    const client = await this.pool.connect();
    try {
      await assertOperatorRole(client);
      await client.query(
        "SELECT pg_advisory_lock(hashtextextended('vibeaccounting:operator-init',0))",
      );
      await this.runMigrations();
      await this.seedIfEmpty();
    } finally {
      await client
        .query(
          "SELECT pg_advisory_unlock(hashtextextended('vibeaccounting:operator-init',0))",
        )
        .catch(() => undefined);
      client.release();
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end().catch(() => undefined);
  }

  /** Liveness probe for `GET /health` — throws when the DB is unreachable. */
  async check(): Promise<boolean> {
    await this.db.execute(sql`select 1`);
    return true;
  }

  /**
   * Default-Mandant (Migration 0003; defensiv angelegt, falls leer).
   * Genutzt für Seeds und Identitäten ohne eigene Zeile.
   */
  private cachedTenantId: string | null = null;

  async defaultTenantId(): Promise<string> {
    if (this.cachedTenantId) return this.cachedTenantId;
    const { tenants } = databaseSchema;
    const rows = await this.db
      .select({ id: tenants.id })
      .from(tenants)
      .orderBy(tenants.createdAt)
      .limit(1);
    if (rows[0]) {
      this.cachedTenantId = rows[0].id;
      return rows[0].id;
    }
    const id = randomUUID();
    await this.db.insert(tenants).values({ id, name: 'VibeLabs' });
    this.cachedTenantId = id;
    return id;
  }

  /**
   * Echte Transaktion auf EINER ausgecheckten Connection (P1-01).
   * Alle Statements in `fn` teilen sich einen Client: BEGIN … COMMIT,
   * bei Fehlern ROLLBACK. `tx` hat dieselbe `{ execute }`-Form wie `db`,
   * damit Services denselben Code fahren können.
   */
  async transaction<T>(
    fn: (tx: {
      execute(query: unknown): Promise<{ rows: unknown[] }>;
    }) => Promise<T>,
    audit?: { actor?: string; reason?: string },
  ): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      let actor = audit?.actor;
      if (!actor) {
        try {
          actor = currentTenant().email;
        } catch {
          /* direct database task */
        }
      }
      // SET, not SELECT set_config: export callers must still be able to set
      // REPEATABLE READ before their first snapshot-taking statement.
      if (actor)
        await client.query(
          `SET LOCAL vibe.actor = ${client.escapeLiteral(actor)}`,
        );
      if (audit?.reason)
        await client.query(
          `SET LOCAL vibe.reason = ${client.escapeLiteral(audit.reason)}`,
        );
      const txDb = drizzle(client, { schema: databaseSchema });
      const out = await fn(txDb);
      await client.query('COMMIT');
      return out;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  // -- migrations ---------------------------------------------------------

  /** Resolves `apps/api/drizzle/` across tsx/jest/dist/docker layouts. */
  resolveMigrationDirectory(): string {
    const candidates = [
      join(__dirname, '..', '..', 'drizzle'), // tsx: src/database → apps/api/drizzle
      join(__dirname, '..', '..', '..', 'drizzle'), // dist: dist/src/database → apps/api/drizzle
      join(process.cwd(), 'drizzle'), // cwd = apps/api (jest/tsx/node dist)
      join(process.cwd(), 'apps/api/drizzle'), // cwd = repo root (docker WORKDIR /app)
    ];
    const found = candidates.find((dir) => existsSync(dir));
    if (!found) {
      throw new Error(
        `drizzle migration directory not found (tried: ${candidates.join(', ')})`,
      );
    }
    return found;
  }

  private async runMigrations(): Promise<void> {
    const dir = this.resolveMigrationDirectory();
    const entries = await readdir(dir);
    const files = entries.filter((f) => /^\d+.*\.sql$/.test(f)).sort();
    const client = await this.pool.connect();
    try {
      await client.query(`
        CREATE TABLE IF NOT EXISTS __vibeaccounting_migrations (
          name TEXT PRIMARY KEY,
          applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `);
      for (const file of files) {
        const applied = await client.query(
          'select 1 from __vibeaccounting_migrations where name = $1',
          [file],
        );
        if (applied.rowCount !== 0) continue;
        await client.query('BEGIN');
        try {
          await client.query(readFileSync(join(dir, file), 'utf8'));
          await client.query(
            'insert into __vibeaccounting_migrations (name) values ($1)',
            [file],
          );
          await client.query('COMMIT');
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        }
        this.logger.log(`applied migration ${file}`);
      }
    } finally {
      client.release();
    }
  }

  // -- seeds ---------------------------------------------------------------

  /** Resolves `apps/api/src/seed/` (or `dist/seed/` via nest assets). */
  private resolveSeedDirectory(): string {
    const candidates = [
      join(__dirname, '..', 'seed'), // tsx: src/database → src/seed
      join(__dirname, '..', '..', 'seed'), // dist: dist/src/database → dist/seed
      join(process.cwd(), 'src/seed'), // cwd = apps/api
      join(process.cwd(), 'apps/api/src/seed'), // cwd = repo root
    ];
    const found = candidates.find((dir) => existsSync(dir));
    if (!found) {
      throw new Error(
        `seed directory not found (tried: ${candidates.join(', ')})`,
      );
    }
    return found;
  }

  private async tableIsEmpty(
    table:
      | typeof chartOfAccounts
      | typeof bankAccounts
      | typeof assetCategories
      | typeof taxKeys,
  ): Promise<boolean> {
    const rows = await this.db.select({ n: count() }).from(table);
    return Number(rows[0]?.n ?? 0) === 0;
  }

  private async seedIfEmpty(): Promise<void> {
    const seedDir = this.resolveSeedDirectory();
    const readSeed = <T>(file: string): T =>
      JSON.parse(readFileSync(join(seedDir, file), 'utf8')) as T;

    // Standard-SKR04 (CONTRACT §2 chart_of_accounts).
    if (await this.tableIsEmpty(chartOfAccounts)) {
      const tenantId = await this.defaultTenantId();
      const seed = readSeed<{
        framework: number | string;
        accounts: Array<{
          account_number: number | string;
          name: string;
          is_standard?: boolean;
        }>;
      }>('chart_of_accounts_skr04.json');
      const framework = String(seed.framework).padStart(2, '0');
      const now = new Date();
      await this.db.insert(chartOfAccounts).values(
        seed.accounts.map((a) => ({
          id: randomUUID(),
          tenantId,
          framework,
          number: String(a.account_number),
          name: a.name,
          isDefault: a.is_standard ?? false,
          showInMenu: true,
          createdAt: now,
          updatedAt: now,
        })),
      );
      this.logger.log(`seeded chart_of_accounts (${seed.accounts.length})`);
    }

    // Kasse cash account (CONTRACT §2 bank_accounts; not deletable → 409 is
    // enforced by the bank-accounts slice, here we only ensure existence).
    if (await this.tableIsEmpty(bankAccounts)) {
      await this.db.insert(bankAccounts).values({
        id: randomUUID(),
        tenantId: await this.defaultTenantId(),
        name: 'Kasse',
        holder: '',
        iban: '',
        bic: '',
        bankName: '',
        skrAccount: '',
        isCash: true,
      });
      this.logger.log('seeded bank_accounts (Kasse)');
    }

    // BMF asset categories (CONTRACT §2 asset_categories; shape follows
    // src/db/assets_time.ts — `coa_id` from the seed JSON has no column
    // in the assets/time slice and is dropped).
    if (await this.tableIsEmpty(assetCategories)) {
      const seed = readSeed<
        Array<{
          name: string;
          useful_life_years: number | null;
          code?: string | null;
          depreciation_method?: string | null;
          notes?: string | null;
        }>
      >('asset_categories.json');
      await this.db.insert(assetCategories).values(
        seed.map((c) => ({
          id: randomUUID(),
          code: c.code ?? '',
          name: c.name,
          usefulLifeYears:
            c.useful_life_years === null || c.useful_life_years === undefined
              ? null
              : String(c.useful_life_years),
          depreciationMethod: c.depreciation_method ?? 'both',
          notes: c.notes ?? '',
        })),
      );
      this.logger.log(`seeded asset_categories (${seed.length})`);
    }

    // WISO BU-Schlüssel (CONTRACT §2 tax_keys).
    if (await this.tableIsEmpty(taxKeys)) {
      const seed = readSeed<
        Array<{
          code: string;
          description: string;
          tax_rate: number | null;
          tax_type?: string | null;
        }>
      >('tax_keys.json');
      await this.db.insert(taxKeys).values(
        seed.map((t) => ({
          key: String(t.code),
          taxRate: t.tax_rate === null ? null : String(t.tax_rate),
          taxType: t.tax_type ?? null,
          description: t.description ?? '',
        })),
      );
      this.logger.log(`seeded tax_keys (${seed.length})`);
    }
    // Backfill für Bestands-DBs (Spalte kam mit 0006).
    await this.backfillTaxKeyTypes(readSeed);
  }

  /** Setzt fehlende tax_keys.tax_type aus dem Seed (idempotent). */
  private async backfillTaxKeyTypes(
    readSeed: <T>(file: string) => T,
  ): Promise<void> {
    const missing = await this.db.execute(
      sql`select key from tax_keys where tax_type is null limit 1`,
    );
    if (missing.rows.length === 0) return;
    const seed =
      readSeed<Array<{ code: string; tax_type?: string | null }>>(
        'tax_keys.json',
      );
    for (const t of seed) {
      if (!t.tax_type) continue;
      await this.db.execute(
        sql`update tax_keys set tax_type = ${t.tax_type} where key = ${String(t.code)} and tax_type is null`,
      );
    }
    this.logger.log('backfilled tax_keys.tax_type');
  }
}

function stringifyError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
