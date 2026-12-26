import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseService } from './database.service';
import { loadMigrationLineages } from './migration-lineage';
import { devTestDatabaseUrl } from './testing/dev-database';

/** Migrated, test-owned schema inside the local development database, and an
 * own directory as document storage. */
export async function openTestSchema(prefix: string) {
  const target = devTestDatabaseUrl();
  const schema = `${prefix}_${randomUUID().replaceAll('-', '')}`;
  const admin = new DatabaseService(target);
  await admin.check();
  await admin.pool.query(`CREATE SCHEMA "${schema}"`);
  const url = new URL(target);
  url.searchParams.set('options', `-c search_path=${schema}`);
  const db = new DatabaseService(url.toString());
  const files = await mkdtemp(join(tmpdir(), 'openfibu-test-'));
  const { DOCUMENT_STORAGE, UPLOAD_DIR } = process.env;
  Object.assign(process.env, { DOCUMENT_STORAGE: 'local', UPLOAD_DIR: files });
  const close = async () => {
    for (const [key, value] of Object.entries({ DOCUMENT_STORAGE, UPLOAD_DIR }))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    await rm(files, { recursive: true, force: true });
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
  return { db, files, close };
}
