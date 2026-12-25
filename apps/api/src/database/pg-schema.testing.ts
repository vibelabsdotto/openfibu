import { randomUUID } from 'node:crypto';
import { DatabaseService } from './database.service';
import { loadMigrationLineages } from './migration-lineage';
import { devTestDatabaseUrl } from './testing/dev-database';

/** Migrated, test-owned schema inside the local development database. */
export async function openTestSchema(prefix: string) {
  const target = devTestDatabaseUrl();
  const schema = `${prefix}_${randomUUID().replaceAll('-', '')}`;
  const admin = new DatabaseService(target);
  await admin.check();
  await admin.pool.query(`CREATE SCHEMA "${schema}"`);
  const url = new URL(target);
  url.searchParams.set('options', `-c search_path=${schema}`);
  const db = new DatabaseService(url.toString());
  const close = async () => {
    await db.onModuleDestroy();
    await admin.pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.onModuleDestroy();
  };
  try {
    const fresh = loadMigrationLineages(db.resolveMigrationDirectory()).find(
      (lineage) => lineage.name === 'fresh',
    );
    for (const file of fresh!.files)
      await db.pool.query(
        file.sql
          .replaceAll('"public".', `"${schema}".`)
          .replace(/(?<![\w"])public\./g, `"${schema}".`)
          .replaceAll("search_path TO 'public'", `search_path TO '${schema}'`),
      );
  } catch (error) {
    await close();
    throw error;
  }
  return { db, close };
}
