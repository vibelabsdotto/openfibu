import type { SQL } from 'drizzle-orm';
import { workflowDeleteReasonsSql } from '../common/workflow-delete-reasons';

/** Shared database policy also rechecks immediately before retaining a record. */
export type DocumentDeleteBlockReason = string;

/**
 * Advisory delete reasons for a set of documents (`ids` yields one uuid
 * column), evaluated in one statement. DELETE repeats
 * `va_workflow_delete_reason` under its write locks.
 */
export function documentDeleteReasonsSql(tenant: string, ids: SQL): SQL {
  return workflowDeleteReasonsSql('document', tenant, ids);
}
