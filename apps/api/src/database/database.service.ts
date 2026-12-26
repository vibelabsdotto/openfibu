import { Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { count, eq } from 'drizzle-orm';
import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
import {
  migrateDatabase,
  readMigrationLedger,
  recognizeMigrationLineage,
} from './migration-lineage';
import { sql } from 'drizzle-orm';
import { existsSync, readFileSync } from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { Pool, PoolClient } from 'pg';
import type { DbExecutor } from '../common/audit';
import { currentTenant } from '../common/tenant';
import {
  assertOperatorRole,
  assertRuntimeRole,
  grantRuntimeRole,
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
  private readonly outer = new AsyncLocalStorage<DbExecutor>();

  constructor(readonly databaseUrl = process.env.DATABASE_URL ?? '') {
    if (!databaseUrl) {
      throw new Error(
        'DATABASE_URL must be set (e.g. postgres://postgres@localhost:55436/vibeaccounting_dev) — see apps/api/.env.example',
      );
    }
    this.pool = new Pool({
      // `options` in the URL replaces the one below: join them there. The
      // operator's own setting comes last and wins.
      connectionString: databaseUrl.replace(
        /([?&]options=)/,
        '$1-c%20jit%3Doff%20',
      ),
      // A page loads about ten views at once and each asks several questions.
      max: 20,
      // Opening a connection costs more than most queries.
      idleTimeoutMillis: 300_000,
      keepAlive: true,
      // Compiling a long query takes 500 ms, running it 50 ms. The server
      // decides by a cost estimate that shifts with the table statistics.
      options: '-c jit=off',
    });
    this.pool.on('error', () => {
      // Driver errors may contain credentials or application rows.
      this.logger.error('database_pool_error');
    });
    this.db = drizzle(this.pool, { schema: databaseSchema });
  }

  async onModuleInit(): Promise<void> {
    this.isReady = false;
    // Compatibility is confined to explicitly labelled local dev/test DBs.
    // Missing/unknown NODE_ENV takes the production path. No production escape.
    if (this.localDevelopmentDatabase()) {
      try {
        await this.withSetupLock((client) => this.migrateAndSeed(client));
      } catch (error) {
        // Name the cause without driver text (may carry rows/credentials):
        // own snake_case codes (e.g. database_migration_lineage_unrecognized)
        // and the SQLSTATE only.
        const { message, code } = (error ?? {}) as {
          message?: unknown;
          code?: unknown;
        };
        this.logger.error(
          `database_local_initialization_failed cause=${
            typeof message === 'string' && /^[a-z_]+$/.test(message)
              ? message
              : 'unlabelled'
          } sqlstate=${typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : '-'}`,
        );
        throw new Error('database_local_initialization_failed');
      }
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
        await this.assertMigrationsCurrent(client);
        await this.assertInitialized(client);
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
  async initializeForOperator(runtimeRole?: string): Promise<void> {
    await this.withSetupLock(async (client) => {
      this.logger.log('operator_phase:role');
      await assertOperatorRole(client);
      await this.migrateAndSeed(client);
      if (runtimeRole !== undefined) {
        this.logger.log('operator_phase:grant');
        await grantRuntimeRole(client, runtimeRole);
        // grantRuntimeRole verifies inside its transaction; read committed ACLs
        // back as well, before releasing the lock or reporting job success.
        await assertRuntimeRole(client, runtimeRole);
      }
      this.logger.log('operator_phase:verify');
    });
  }

  /** Compatibility grant command; serialize with upgrades and local setup. */
  async grantRuntimeForOperator(runtimeRole: string): Promise<void> {
    await this.withSetupLock(async (client) => {
      await assertOperatorRole(client);
      // An older artifact must not install its obsolete ACL list.
      await this.assertMigrationsCurrent(client);
      await this.assertInitialized(client);
      await grantRuntimeRole(client, runtimeRole);
      await assertRuntimeRole(client, runtimeRole);
    });
  }

  /** One session owns the global lock AND all setup work. No pool side work. */
  private async withSetupLock(
    action: (client: PoolClient) => Promise<void>,
  ): Promise<void> {
    const client = await this.pool.connect();
    client.on('error', () =>
      this.logger.error('database_setup_connection_error'),
    );
    try {
      await client.query(
        "SELECT pg_advisory_lock(hashtextextended('vibeaccounting:operator-init',0))",
      );
      const schema = await client.query<{ name: string }>(
        'SELECT current_schema() AS name',
      );
      // Do not silently redirect a connection configured for another schema.
      if (schema.rows[0]?.name !== 'public')
        throw new Error('database_setup_public_schema_required');
      await client.query('SET search_path TO public, pg_catalog, pg_temp');
      await action(client);
      const unlocked = await client.query<{ unlocked: boolean }>(
        "SELECT pg_advisory_unlock(hashtextextended('vibeaccounting:operator-init',0)) AS unlocked",
      );
      if (unlocked.rows[0]?.unlocked !== true)
        throw new Error('database_setup_lock_lost');
    } finally {
      // Destroy even on failure: no pooled session can retain this lock,
      // a failed transaction or the setup-specific search_path.
      client.release(true);
    }
  }

  private async migrateAndSeed(client: PoolClient): Promise<void> {
    this.logger.log('operator_phase:migrate');
    await this.runMigrations(client);
    this.logger.log('operator_phase:seed');
    await client.query('BEGIN');
    try {
      await this.seedIfEmpty(drizzle(client, { schema: databaseSchema }));
      await this.assertInitialized(client);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
    await this.assertMigrationsCurrent(client);
    await this.assertInitialized(client);
  }

  private async assertInitialized(client: PoolClient): Promise<void> {
    const initialized = (
      await client.query<{ ready: boolean }>(`SELECT
        EXISTS(SELECT 1 FROM public.tenants) AND
        EXISTS(SELECT 1 FROM public.chart_of_accounts) AND
        EXISTS(SELECT 1 FROM public.bank_accounts WHERE is_cash) AND
        EXISTS(SELECT 1 FROM public.asset_categories) AND
        EXISTS(SELECT 1 FROM public.tax_keys) AS ready`)
    ).rows[0]?.ready;
    if (!initialized)
      throw new Error(
        'database_initialization_required: run standalone db:upgrade',
      );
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
    this.cachedTenantId = await this.resolveDefaultTenantId(this.db);
    return this.cachedTenantId;
  }

  private async resolveDefaultTenantId(
    db: NodePgDatabase<typeof databaseSchema>,
  ): Promise<string> {
    const { tenants } = databaseSchema;
    const rows = await db
      .select({ id: tenants.id })
      .from(tenants)
      .orderBy(tenants.createdAt)
      .limit(1);
    if (rows[0]) return rows[0].id;
    const id = randomUUID();
    await db.insert(tenants).values({ id, name: 'OpenFibu' });
    return id;
  }

  /** Runs two reads of one read-only repeatable-read transaction at the same
   * time: the second gets its own connection on the same snapshot. If none is
   * free they run one after the other, because a request that holds one
   * connection must not wait for another. */
  async readTogether<A, B>(
    tx: DbExecutor,
    first: (db: DbExecutor) => Promise<A>,
    second: (db: DbExecutor) => Promise<B>,
  ): Promise<[A, B]> {
    const { pool } = this;
    const free =
      !pool.waitingCount &&
      (pool.idleCount > 0 || pool.totalCount < pool.options.max);
    const client = free ? await pool.connect().catch(() => null) : null;
    if (!client) return [await first(tx), await second(tx)];
    let clean = false;
    try {
      const { rows } = await tx.execute(
        sql`select pg_export_snapshot() as snapshot`,
      );
      const { snapshot } = rows[0] as { snapshot: string };
      await client.query(
        `begin isolation level repeatable read read only; set transaction snapshot ${client.escapeLiteral(snapshot)}`,
      );
      const [a, b] = await Promise.allSettled([
        first(tx),
        second(drizzle(client, { schema: databaseSchema })),
      ]);
      await client.query('commit');
      clean = true;
      if (a.status === 'rejected') throw a.reason;
      if (b.status === 'rejected') throw b.reason;
      return [a.value, b.value];
    } finally {
      client.release(!clean);
    }
  }

  /** Every `transaction` opened inside `fn` joins `tx`: several services, one
   * commit. An error must leave `fn`, or half of the work would stay. */
  joining<T>(tx: DbExecutor, fn: () => Promise<T>): Promise<T> {
    return this.outer.run(tx, fn);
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
    const outer = this.outer.getStore();
    if (outer) return fn(outer);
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
  // DDL application and history tracking are owned by Drizzle's migrator.
  // History source is drizzle/meta/_journal.json; the ledger table is
  // public.__drizzle_migrations. Nothing here tracks, orders, or applies
  // migration files by hand.

  /**
   * Resolves the source folder `apps/api/drizzle/` across tsx/jest/dist/docker
   * layouts. Never a copy under `dist/`: `nest --watch` copies assets only for
   * files that existed at its start, so a dist copy misses new migrations.
   * The package root is the nearest ancestor with `package.json` and a
   * journal (`dist/` has no `package.json`); the image ships the folder.
   */
  resolveMigrationDirectory(): string {
    const journal = (dir: string) =>
      existsSync(join(dir, 'meta', '_journal.json'));
    let root: string | undefined;
    for (let dir = __dirname; !root; dir = dirname(dir)) {
      if (
        existsSync(join(dir, 'package.json')) &&
        journal(join(dir, 'drizzle'))
      )
        root = dir;
      else if (dirname(dir) === dir) break;
    }
    const candidates = [
      ...(root ? [join(root, 'drizzle')] : []), // src/ or dist/src/database → apps/api/drizzle
      join(process.cwd(), 'drizzle'), // cwd = apps/api (jest/tsx/node dist)
      join(process.cwd(), 'apps/api/drizzle'), // cwd = repo root (docker WORKDIR /app)
    ];
    const found = candidates.find(journal);
    if (!found) {
      throw new Error(
        `drizzle migration directory not found (tried: ${candidates.join(', ')})`,
      );
    }
    return found;
  }

  private async assertMigrationsCurrent(client: PoolClient): Promise<void> {
    recognizeMigrationLineage(
      this.resolveMigrationDirectory(),
      (await readMigrationLedger(client)) ?? [],
    );
  }

  private async runMigrations(client: PoolClient): Promise<void> {
    await migrateDatabase(client, this.resolveMigrationDirectory());
    this.logger.log('applied pending migrations via drizzle migrator');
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
    db: NodePgDatabase<typeof databaseSchema>,
    table: typeof chartOfAccounts | typeof assetCategories | typeof taxKeys,
  ): Promise<boolean> {
    const rows = await db.select({ n: count() }).from(table);
    return Number(rows[0]?.n ?? 0) === 0;
  }

  private readSeed<T>(file: string): T {
    return JSON.parse(
      readFileSync(join(this.resolveSeedDirectory(), file), 'utf8'),
    ) as T;
  }

  /** What every new company starts with: standard accounts and the cash
   * account. Asset categories and tax keys are shared catalogues. The caller
   * passes its transaction (DatabaseService.transaction). */
  async seedTenant(tx: DbExecutor, tenantId: string): Promise<void> {
    const db = tx as NodePgDatabase<typeof databaseSchema>;
    await this.seedAccounts(db, tenantId);
    await this.seedCashAccount(db, tenantId);
  }

  private async seedAccounts(
    db: NodePgDatabase<typeof databaseSchema>,
    tenantId: string,
  ): Promise<void> {
    const seed = this.readSeed<{
      framework: number | string;
      accounts: Array<{
        account_number: number | string;
        name: string;
        is_standard?: boolean;
      }>;
    }>('chart_of_accounts_skr04.json');
    const framework = String(seed.framework).padStart(2, '0');
    const now = new Date();
    await db.insert(chartOfAccounts).values(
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

  private async seedCashAccount(
    db: NodePgDatabase<typeof databaseSchema>,
    tenantId: string,
  ): Promise<void> {
    await db.insert(bankAccounts).values({
      id: randomUUID(),
      tenantId,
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

  private async seedIfEmpty(
    db: NodePgDatabase<typeof databaseSchema>,
  ): Promise<void> {
    const readSeed = <T>(file: string): T => this.readSeed<T>(file);
    const tenantId = await this.resolveDefaultTenantId(db);

    // Standard-SKR04 (CONTRACT §2 chart_of_accounts).
    if (await this.tableIsEmpty(db, chartOfAccounts))
      await this.seedAccounts(db, tenantId);

    // Kasse cash account (CONTRACT §2 bank_accounts; not deletable → 409 is
    // enforced by the bank-accounts slice, here we only ensure existence).
    const cashAccounts = await db
      .select({ id: bankAccounts.id })
      .from(bankAccounts)
      .where(eq(bankAccounts.isCash, true))
      .limit(1);
    if (cashAccounts.length === 0) await this.seedCashAccount(db, tenantId);

    // BMF asset categories (CONTRACT §2 asset_categories; shape follows
    // src/db/assets_time.ts — `coa_id` from the seed JSON has no column
    // in the assets/time slice and is dropped).
    if (await this.tableIsEmpty(db, assetCategories)) {
      const seed = readSeed<
        Array<{
          name: string;
          useful_life_years: number | null;
          code?: string | null;
          depreciation_method?: string | null;
          notes?: string | null;
        }>
      >('asset_categories.json');
      await db.insert(assetCategories).values(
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
    if (await this.tableIsEmpty(db, taxKeys)) {
      const seed = readSeed<
        Array<{
          code: string;
          description: string;
          tax_rate: number | null;
          tax_type?: string | null;
        }>
      >('tax_keys.json');
      await db.insert(taxKeys).values(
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
    await this.backfillTaxKeyTypes(db, readSeed);
  }

  /** Setzt fehlende tax_keys.tax_type aus dem Seed (idempotent). */
  private async backfillTaxKeyTypes(
    db: NodePgDatabase<typeof databaseSchema>,
    readSeed: <T>(file: string) => T,
  ): Promise<void> {
    const missing = await db.execute(
      sql`select key from tax_keys where tax_type is null limit 1`,
    );
    if (missing.rows.length === 0) return;
    const seed =
      readSeed<Array<{ code: string; tax_type?: string | null }>>(
        'tax_keys.json',
      );
    for (const t of seed) {
      if (!t.tax_type) continue;
      await db.execute(
        sql`update tax_keys set tax_type = ${t.tax_type} where key = ${String(t.code)} and tax_type is null`,
      );
    }
    this.logger.log('backfilled tax_keys.tax_type');
  }
}
