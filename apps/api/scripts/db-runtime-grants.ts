import { Pool } from 'pg';
import { grantRuntimeRole } from './db-privileges';

async function main(): Promise<void> {
  let pool: Pool | undefined;
  try {
    const url = process.env.MIGRATION_DATABASE_URL;
    const role = process.env.DB_RUNTIME_ROLE;
    if (process.argv.length !== 2 || !url || !role)
      throw new Error(
        'migration_database_url_and_existing_runtime_role_required',
      );
    pool = new Pool({ connectionString: url });
    const client = await pool.connect();
    try {
      await grantRuntimeRole(client, role);
    } finally {
      client.release();
    }
    process.stdout.write('database_runtime_grants_verified\n');
  } catch {
    process.stderr.write('database_runtime_grants_failed\n');
    process.exitCode = 1;
  } finally {
    await pool?.end();
  }
}
if (require.main === module) void main();
