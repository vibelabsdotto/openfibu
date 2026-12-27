import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { PoolClient } from 'pg';

export interface MigrationFile {
  name: string;
  sql: string;
  bytes: number;
  sha256: string;
  when: number;
}
export interface MigrationLedgerRow {
  hash: unknown;
  created_at: unknown;
}
export interface MigrationLineage {
  name: 'historical' | 'fresh';
  files: MigrationFile[];
}
const cutoffTag = '0064_dumb_db_drop_guards';
const cutoffTimestamp = 60;

function readJournal(directory: string): MigrationFile[] {
  const journal = JSON.parse(
    readFileSync(join(directory, 'meta', '_journal.json'), 'utf8'),
  ) as { entries: Array<{ idx: number; tag: string; when: number }> };
  let previous = -1;
  const names = new Set<string>();
  return journal.entries.map((entry, index) => {
    if (
      entry.idx !== index ||
      !Number.isSafeInteger(entry.when) ||
      entry.when <= previous ||
      !/^\d+_[a-zA-Z0-9_-]+$/.test(entry.tag) ||
      names.has(entry.tag)
    )
      throw new Error('invalid_migration_journal');
    previous = entry.when;
    names.add(entry.tag);
    const bytes = readFileSync(join(directory, `${entry.tag}.sql`));
    return {
      name: `${entry.tag}.sql`,
      sql: bytes.toString('utf8'),
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      when: entry.when,
    };
  });
}

/** One shared append-only suffix. Never duplicate future SQL in the baseline. */
export function loadMigrationLineages(directory: string): MigrationLineage[] {
  const historical = readJournal(directory);
  const cutoff = historical.findIndex(
    (file) => file.name === `${cutoffTag}.sql`,
  );
  const fresh = readJournal(join(directory, '..', 'drizzle-fresh'));
  if (
    cutoff < 0 ||
    historical[cutoff].when !== cutoffTimestamp ||
    fresh.length !== 1 ||
    fresh[0].when !== cutoffTimestamp
  )
    throw new Error('invalid_fresh_migration_cutoff');
  return [
    { name: 'historical', files: historical },
    { name: 'fresh', files: [...fresh, ...historical.slice(cutoff + 1)] },
  ];
}

/** Reject missing, duplicate, reordered, edited, future and mixed ledgers. */
export function recognizeMigrationLineage(
  directory: string,
  applied: readonly MigrationLedgerRow[],
  requireCurrent = true,
): MigrationLineage {
  const lineage = loadMigrationLineages(directory).find(
    ({ files }) =>
      applied.length > 0 &&
      applied.length <= files.length &&
      (!requireCurrent || applied.length === files.length) &&
      applied.every(
        (row, index) =>
          row.hash === files[index].sha256 &&
          String(row.created_at) === String(files[index].when),
      ),
  );
  if (!lineage) throw new Error('database_migration_lineage_unrecognized');
  return lineage;
}

export async function readMigrationLedger(
  client: PoolClient,
): Promise<MigrationLedgerRow[] | null> {
  const exists = (
    await client.query<{ present: boolean }>(
      "SELECT to_regclass('public.__drizzle_migrations') IS NOT NULL AS present",
    )
  ).rows[0].present;
  if (!exists) return null;
  return (
    await client.query<MigrationLedgerRow>(
      'SELECT hash, created_at FROM public.__drizzle_migrations ORDER BY id',
    )
  ).rows;
}

/** Namespace dependencies cover tables, types, routines and other schema DDL.
 * Extension-owned objects are infrastructure, not existing application state.
 */
async function assertEmptyApplicationSchema(client: PoolClient): Promise<void> {
  const objects = await client.query(`SELECT 1 FROM pg_depend d
    WHERE d.refclassid = 'pg_namespace'::regclass
      AND d.refobjid = 'public'::regnamespace
      AND NOT EXISTS (SELECT 1 FROM pg_depend e
        WHERE e.classid=d.classid AND e.objid=d.objid AND e.deptype='e')
    LIMIT 1`);
  if (objects.rowCount) throw new Error('database_fresh_requires_empty_schema');
}

/** Names the file. The cause is a driver error and may carry rows. */
export class MigrationFailed extends Error {
  constructor(
    readonly migration: string,
    cause: unknown,
  ) {
    super('database_migration_failed', { cause });
  }
}

async function applyMigrations(
  client: PoolClient,
  migrationsFolder: string,
  pending: MigrationFile[],
): Promise<void> {
  try {
    await migrate(drizzle(client), {
      migrationsFolder,
      migrationsTable: '__drizzle_migrations',
      migrationsSchema: 'public',
    });
  } catch (error) {
    // Drizzle does not say which file it was in, only which statement failed.
    const { query } = error as { query?: unknown };
    const file =
      typeof query === 'string' &&
      pending.find(({ sql }) => sql.includes(query));
    throw file ? new MigrationFailed(file.name, error) : error;
  }
}

/** Caller holds the operator advisory lock. Only Drizzle writes its ledger. */
export async function migrateDatabase(
  client: PoolClient,
  directory: string,
): Promise<void> {
  // Validate all deployed assets before any DDL, including the fresh cutoff.
  const [, fresh] = loadMigrationLineages(directory);
  const applied = await readMigrationLedger(client);
  let pending: MigrationFile[];
  if (applied === null) {
    await assertEmptyApplicationSchema(client);
    pending = fresh.files;
    await applyMigrations(
      client,
      join(directory, '..', 'drizzle-fresh'),
      pending,
    );
  } else {
    pending = recognizeMigrationLineage(directory, applied, false).files.slice(
      applied.length,
    );
  }
  // Drizzle skips historical timestamps at/below the baseline cutoff. Both
  // lineages therefore apply the identical future journal suffix officially.
  await applyMigrations(client, directory, pending);
  recognizeMigrationLineage(
    directory,
    (await readMigrationLedger(client)) ?? [],
  );
}
