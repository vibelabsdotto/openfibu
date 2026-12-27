import { DrizzleQueryError } from 'drizzle-orm';
import type { PoolClient } from 'pg';
import { DatabaseService } from './database.service';
import {
  loadMigrationLineages,
  migrateDatabase,
  MigrationFailed,
} from './migration-lineage';
import { upgradeFailure } from './upgrade-failure';

const secret = 'geheimes-passwort';
const failed = (code: string) =>
  Object.assign(new Error(`password "${secret}" for openfibu_owner`), { code });

describe('reason of a failed database upgrade', () => {
  it.each([
    [failed('28P01'), 'Die Datenbank hat das Passwort abgelehnt (28P01)'],
    [failed('ENOTFOUND'), 'Die Datenbank ist nicht erreichbar (ENOTFOUND)'],
    [failed('XX000'), 'Die Datenbank meldet einen Fehler (XX000)'],
    [
      new DrizzleQueryError(`select '${secret}'`, [secret], failed('42501')),
      'Dem Zugang fehlt ein Recht in der Datenbank (42501)',
    ],
    [
      new MigrationFailed('0099_example.sql', failed('23505')),
      'Die Migration 0099_example.sql ist gescheitert (23505)',
    ],
    [
      new Error('operator_database_owner_required'),
      'operator_database_owner_required',
    ],
    [new Error(`postgres://openfibu_owner:${secret}@db`), 'Unbekannter Fehler'],
    [new Error(`password: ${secret}`), 'Unbekannter Fehler'],
    [failed(secret), 'Unbekannter Fehler'],
    [undefined, 'Unbekannter Fehler'],
  ])('is named without driver text: %#', (error, reason) => {
    expect(upgradeFailure(error)).toBe(reason);
    expect(upgradeFailure(error)).not.toContain(secret);
  });

  it('names a database that does not answer', async () => {
    const database = new DatabaseService(
      `postgres://openfibu_owner:${secret}@127.0.0.1:1/openfibu`,
    );
    const error = await database
      .initializeForOperator('openfibu_runtime')
      .catch((reason: unknown) => reason);
    await database.onModuleDestroy();
    expect(upgradeFailure(error)).toBe(
      'Die Datenbank ist nicht erreichbar (ECONNREFUSED)',
    );
  });

  it('names the migration whose statement failed', async () => {
    const directory = new DatabaseService(
      'postgres://127.0.0.1:1/openfibu',
    ).resolveMigrationDirectory();
    const [{ files }] = loadMigrationLineages(directory);
    const last = files.at(-1)!;
    const ledger = files
      .slice(0, -1)
      .map(({ sha256, when }) => ({ hash: sha256, created_at: String(when) }));
    // Answers like a database one release behind, whose next statement fails.
    const client = {
      query: (query: string | { text: string }) => {
        const text = typeof query === 'string' ? query : query.text;
        if (last.sql.includes(text)) return Promise.reject(failed('23505'));
        if (text.includes('to_regclass'))
          return Promise.resolve({ rows: [{ present: true }] });
        if (text.includes('order by created_at desc'))
          return Promise.resolve({ rows: ledger.slice(-1) });
        return Promise.resolve({ rows: ledger });
      },
    } as unknown as PoolClient;
    const error = await migrateDatabase(client, directory).catch(
      (reason: unknown) => reason,
    );
    expect(upgradeFailure(error)).toBe(
      `Die Migration ${last.name} ist gescheitert (23505)`,
    );
  });
});
