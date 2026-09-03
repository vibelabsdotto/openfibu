import { DatabaseService } from '../src/database/database.service';

async function main(): Promise<void> {
  const db = new DatabaseService();
  await db.onModuleInit();
  await db.onModuleDestroy();
  console.log('database_migrated');
}

void main();
