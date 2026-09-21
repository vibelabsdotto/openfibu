import { DatabaseService } from '../src/database/database.service';

/** Complete deployment job. No .env loading or HTTP DATABASE_URL fallback. */
export async function runDatabaseUpgrade(): Promise<void> {
  let database: DatabaseService | undefined;
  try {
    const url = process.env.MIGRATION_DATABASE_URL;
    const role = process.env.DB_RUNTIME_ROLE;
    if (process.argv.length !== 2 || !url || !role)
      throw new Error(
        'migration_database_url_and_existing_runtime_role_required',
      );
    database = new DatabaseService(url);
    await database.initializeForOperator(role);
    process.stdout.write('database_upgrade_verified\n');
  } catch (error) {
    // TEMP-DIAGNOSE (wird nach dem Cutover wieder entfernt): nur die erste
    // Zeile der Fehlermeldung, kein Stack, keine Query, keine Secrets.
    const message = String(
      (error as { message?: unknown } | null)?.message ?? error,
    )
      .split('\n')[0]
      .slice(0, 300);
    process.stderr.write(`database_upgrade_failed:${message}\n`);
    process.exitCode = 1;
  } finally {
    await database?.onModuleDestroy();
  }
}
if (require.main === module) void runDatabaseUpgrade();
