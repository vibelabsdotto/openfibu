import { DatabaseService } from '../src/database/database.service';

async function main(): Promise<void> {
  let database: DatabaseService | undefined;
  try {
    const url = process.env.MIGRATION_DATABASE_URL;
    const role = process.env.DB_RUNTIME_ROLE;
    if (process.argv.length !== 2 || !url || !role)
      throw new Error(
        'migration_database_url_and_existing_runtime_role_required',
      );
    database = new DatabaseService(url);
    await database.grantRuntimeForOperator(role);
    process.stdout.write('database_runtime_grants_verified\n');
  } catch {
    process.stderr.write('database_runtime_grants_failed\n');
    process.exitCode = 1;
  } finally {
    await database?.onModuleDestroy();
  }
}
if (require.main === module) void main();
