import { DatabaseService } from '../src/database/database.service';
import {
  DocumentStorageError,
  validateDocumentStorageConfig,
} from '../src/documents/document-storage';
import { moveFiles } from '../src/documents/files-move';

/** Brings every file from the database and from a former folder or bucket to
 * where DOCUMENT_STORAGE points; `--dry-run` only shows what would happen. Run
 * it after `db-upgrade` and the new API. */
export async function runFilesMove(): Promise<void> {
  let database: DatabaseService | undefined;
  try {
    const url = process.env.MIGRATION_DATABASE_URL;
    const [option, ...rest] = process.argv.slice(2);
    if (!url) throw new Error('migration_database_url_required');
    if (rest.length || (option !== undefined && option !== '--dry-run'))
      throw new Error('files_move_option_unknown');
    validateDocumentStorageConfig();
    database = new DatabaseService(url);
    const { db, pool } = database;
    const lock = await pool.connect();
    try {
      const taken = await lock.query<{ ok: boolean }>(
        "select pg_try_advisory_lock(hashtext('files-move')) as ok",
      );
      if (!taken.rows[0].ok) throw new Error('files_move_already_running');
      const report = await moveFiles(db, { dryRun: option === '--dry-run' });
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      if (report.problems.length) process.exitCode = 2;
    } finally {
      // Ends the session and with it the lock.
      lock.release(true);
    }
  } catch (error) {
    // Own codes only: driver errors may carry credentials or rows.
    const { message } = error as Error;
    process.stderr.write(
      `${error instanceof DocumentStorageError || /^[a-z_]+$/.test(message) ? message : 'files_move_failed'}\n`,
    );
    process.exitCode = 1;
  } finally {
    await database?.onModuleDestroy();
  }
}
if (require.main === module) void runFilesMove();
