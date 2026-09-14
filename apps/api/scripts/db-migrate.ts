import { DatabaseService } from '../src/database/database.service';

/** Compatibility migration/seed command; deployments use db-upgrade instead.
 * No .env loading and no fallback to HTTP DATABASE_URL.
 */
export async function runOperatorMigration(): Promise<void> {
  let database: DatabaseService | undefined;
  try {
    const url = process.env.MIGRATION_DATABASE_URL;
    if (process.argv.length !== 2 || !url)
      throw new Error('migration_database_url_required');
    database = new DatabaseService(url);
    await database.initializeForOperator();
    process.stdout.write('database_migrated_and_initialized\n');
  } catch {
    // Driver errors can contain credentials or application rows.
    process.stderr.write('database_operator_migration_failed\n');
    process.exitCode = 1;
  } finally {
    await database?.onModuleDestroy();
  }
}
if (require.main === module) void runOperatorMigration();
