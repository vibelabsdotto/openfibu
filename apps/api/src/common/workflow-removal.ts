import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import type { DbExecutor } from './audit';
import { textArray } from './sql-arrays';
import { workflowDeleteReasonsSql } from './workflow-delete-reasons';
import {
  isMasterDataKind,
  masterDataDeleteReasons,
} from './master-data-delete-reasons';
import { tenantId } from './tenant';

export type WorkflowEntityKind =
  | 'document'
  | 'booking'
  | 'invoice'
  | 'contact'
  | 'category'
  | 'skr'
  | 'bank_account'
  | 'article'
  | 'number_range'
  | 'invoice_template'
  | 'reminder'
  | 'closing'
  | 'filing'
  | 'asset';

export interface WorkflowRemoval {
  archived: boolean;
  archived_at: string | null;

  can_delete: boolean;
  delete_block_reason: string | null;
}

/** A retained identity is never deleted or reused. Restore is bank-only. */
export function workflowRecordFilter(
  kind: WorkflowEntityKind,
  id: SQLWrapper,
  archived = false,
): SQL {
  const removed = sql`exists(select 1 from workflow_removals wr where wr.tenant_id=${tenantId()}::uuid and wr.entity_kind=${kind} and wr.entity_id=${id} and wr.restored_at is null)`;
  return archived ? removed : sql`not (${removed})`;
}

function assertId(id: string): void {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
  )
    throw new BadRequestException({ error: 'bad_request' });
}

/**
 * Same result as `va_workflow_removal_state`, without its two avoidable
 * evaluations: that function derives `exists` from the expensive
 * archive/protection reason and calls the delete reason twice. Here the
 * delete reason (the exact check DELETE uses) runs once per record; it
 * reports `not_found` exactly when the record row is missing, so `exists`
 * keeps its meaning. One statement serves any number of records; documents,
 * invoices and bookings use the set-based form (one pass for all rows).
 */
export async function readWorkflowRemovals(
  tx: DbExecutor,
  kind: WorkflowEntityKind,
  ids: readonly string[],
): Promise<Map<string, WorkflowRemoval>> {
  const unique = [...new Set(ids)];
  unique.forEach(assertId);
  const states = new Map<string, WorkflowRemoval>();
  if (unique.length === 0) return states;
  const tenant = tenantId();
  // Master data: the function's foreign-key walk, evaluated level-wise.
  const master = isMasterDataKind(kind)
    ? await masterDataDeleteReasons(tx, kind, tenant, unique)
    : null;
  const result = await tx.execute(sql`select x.id::text as id,
      jsonb_build_object(
        'exists', (wr.entity_id is not null and wr.restored_at is null)
          or d.reason is distinct from 'not_found',
        'archived', wr.entity_id is not null and wr.restored_at is null,
        'archived_at', case when wr.restored_at is null then wr.archived_at end,
        'can_delete', d.reason is null,
        'delete_block_reason', d.reason) as state
    from unnest(${textArray(unique)}::uuid[]) as x(id)
    left join workflow_removals wr on wr.tenant_id=${tenant}::uuid
      and wr.entity_kind=${kind} and wr.entity_id=x.id
    ${
      master
        ? sql`left join unnest(${textArray(unique)}::uuid[], ARRAY[${sql.join(
            unique.map((id) => sql`${master.get(id.toLowerCase()) ?? null}`),
            sql`, `,
          )}]::text[]) d(id, reason) on d.id=x.id`
        : kind === 'document' || kind === 'invoice' || kind === 'booking'
          ? sql`left join (${workflowDeleteReasonsSql(kind, tenant, sql`select unnest(${textArray(unique)}::uuid[])`)}) d on d.id=x.id`
          : sql`cross join lateral (
      select va_workflow_delete_reason(${tenant}::uuid,${kind},x.id) as reason
      offset 0
    ) d`
    }`);
  for (const row of result.rows as Array<{
    id: string;
    state: WorkflowRemoval & { exists?: boolean };
  }>) {
    const state = row.state;
    if (!state || state.exists === false) continue;
    states.set(row.id, {
      archived: state.archived,
      archived_at: state.archived_at,

      can_delete: state.can_delete,
      delete_block_reason: state.delete_block_reason,
    });
  }
  return states;
}

/** Throws 404 for a record that neither exists nor is retained as removed. */
export function workflowRemovalOf(
  states: Map<string, WorkflowRemoval>,
  id: string,
): WorkflowRemoval {
  const state = states.get(id.toLowerCase()) ?? states.get(id);
  if (!state) throw new NotFoundException({ error: 'not_found' });
  return state;
}

export async function readWorkflowRemoval(
  tx: DbExecutor,
  kind: WorkflowEntityKind,
  id: string,
): Promise<WorkflowRemoval> {
  return workflowRemovalOf(await readWorkflowRemovals(tx, kind, [id]), id);
}

/** Pure assertion also usable in read-only snapshots. Writers acquire the
 * tenant journal lock first; database guards recheck under that same lock. */
export async function assertWorkflowRecordActive(
  tx: DbExecutor,
  kind: WorkflowEntityKind,
  id: string,
): Promise<void> {
  assertId(id);
  const result = await tx.execute(
    sql`select va_workflow_is_removed(${tenantId()}::uuid,${kind},${id}::uuid) as archived`,
  );
  if ((result.rows[0] as { archived: boolean } | undefined)?.archived)
    throw new ConflictException({
      error: 'workflow_record_archived',
      delete_block_reason: 'archived',
      id,
    });
}

export interface WorkflowDeleteState {
  exists: boolean;
  can_delete: boolean;
  delete_block_reason: string | null;
}

/** Read-only delete admission; the DELETE rechecks atomically under the lock. */
export async function readWorkflowDeleteState(
  tx: DbExecutor,
  kind: WorkflowEntityKind,
  id: string,
): Promise<WorkflowDeleteState> {
  assertId(id);
  const result = await tx.execute(
    sql`select va_workflow_delete_state(${tenantId()}::uuid,${kind},${id}::uuid) as state`,
  );
  const state = (
    result.rows[0] as
      { state: WorkflowDeleteState & { exists?: boolean } } | undefined
  )?.state;
  if (!state || state.exists === false)
    throw new NotFoundException({ error: 'not_found' });
  return {
    exists: state.exists === true,
    can_delete: state.can_delete === true,
    delete_block_reason: state.delete_block_reason ?? null,
  };
}

export type WorkflowDeleteResult = {
  ok: true;
  id: string;
  deleted: true;

  /** Storage path of the deleted document original, if any. */
  path?: string;
};

/** Physical DELETE of a never-posted draft. Blocking reasons surface as 409. */
export async function deleteWorkflowRecord(
  tx: DbExecutor,
  kind: WorkflowEntityKind,
  id: string,
  actor: string,
): Promise<WorkflowDeleteResult> {
  assertId(id);
  try {
    const result = await tx.execute(
      sql`select va_delete_workflow_record(${tenantId()}::uuid,${kind},${id}::uuid,${actor}) as deletion`,
    );
    const deletion = (
      result.rows[0] as
        { deletion?: { deleted?: boolean; path?: string } } | undefined
    )?.deletion;
    if (!deletion || deletion.deleted !== true)
      throw new ConflictException({ error: 'workflow_delete_not_applied' });
    return { ok: true, id, deleted: true, path: deletion.path };
  } catch (error) {
    let cause: unknown = error;
    const seen = new Set<unknown>();
    while (cause && typeof cause === 'object' && !seen.has(cause)) {
      seen.add(cause);
      const value = cause as {
        code?: string;
        message?: string;
        detail?: string;
        cause?: unknown;
      };
      if (value.code === 'P0002')
        throw new NotFoundException({ error: 'not_found' });
      if (
        value.code &&
        ['23514', '23503', '40001', '40P01', '55P03'].includes(value.code)
      )
        throw new ConflictException({
          error: 'workflow_delete_blocked',
          delete_block_reason:
            value.detail && /^[a-z_]+$/.test(value.detail)
              ? value.detail
              : 'protected_reference',
        });
      cause = value.cause;
    }
    throw error;
  }
}

export const removeWorkflowRecord = deleteWorkflowRecord;

/** Withdrawal preserves an imported bank identity; it is not a DELETE. */
export async function readImportedBookingWithdrawal(
  tx: DbExecutor,
  id: string,
) {
  const state = await readWorkflowRemoval(tx, 'booking', id);
  const result = await tx.execute(
    sql`select va_workflow_archive_reason(${tenantId()}::uuid,'booking',${id}::uuid) as reason`,
  );
  const reason = (result.rows[0] as { reason: string | null }).reason;
  return {
    ...state,
    can_delete: !state.archived && reason === null,
    delete_block_reason: reason,
  };
}

/** Import withdrawal preserves source identities; not a general archive API. */
export async function withdrawImportedBooking(
  tx: DbExecutor,
  id: string,
  actor: string,
): Promise<{ ok: true; id: string; archived: true }> {
  const kind: WorkflowEntityKind = 'booking';
  assertId(id);
  try {
    await tx.execute(
      sql`select va_withdraw_imported_booking(${tenantId()}::uuid,${kind},${id}::uuid,${actor})`,
    );
    const state = await readWorkflowRemoval(tx, kind, id);
    if (!state.archived)
      throw new ConflictException({ error: 'workflow_removal_not_applied' });
    return { ok: true, id, archived: true };
  } catch (error) {
    let cause: unknown = error;
    const seen = new Set<unknown>();
    while (cause && typeof cause === 'object' && !seen.has(cause)) {
      seen.add(cause);
      const value = cause as {
        code?: string;
        message?: string;
        detail?: string;
        cause?: unknown;
      };
      if (value.code === 'P0002')
        throw new NotFoundException({ error: 'not_found' });
      if (
        value.code &&
        ['23514', '23503', '40001', '40P01', '55P03'].includes(value.code)
      )
        throw new ConflictException({
          error: 'workflow_removal_blocked',
          delete_block_reason:
            value.detail && /^[a-z_]+$/.test(value.detail)
              ? value.detail
              : 'protected_reference',
        });
      cause = value.cause;
    }
    throw error;
  }
}
