// Compatibility entrypoint. Use the same explicit operator credentials.
import { runOperatorMigration } from './db-migrate';

void runOperatorMigration();
