import { sql, type SQL } from 'drizzle-orm';
import type { DbExecutor } from '../common/audit';

/** Shared database policy also rechecks immediately before retaining a record. */
export type DocumentDeleteBlockReason = string;
export function documentDeleteBlockSql(_exec: DbExecutor): Promise<SQL> {
  void _exec;
  return Promise.resolve(
    sql`case when va_workflow_is_removed(d.tenant_id,'document',d.id) then 'archived' else va_workflow_delete_reason(d.tenant_id,'document',d.id) end`,
  );
}
