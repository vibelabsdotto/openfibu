import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { writeAudit, type DbExecutor } from './audit';
import { textArray } from './sql-arrays';
import {
  liabilityBalances,
  liabilitySettled,
} from '../bookings/kontierung-preview';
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

/**
 * Where a `generated_draft` block comes from, so clients can link to the
 * place where the correction happens. Additive and read-only; null for
 * every other reason and when no source is recorded.
 */
export type DeleteBlockSource =
  | {
      type: 'invoice';
      id: string;
      number: string | null;
      document_type: string;
    }
  | { type: 'asset'; id: string; name: string }
  | { type: 'booking'; id: string; number: string | null }
  /** `bank_import`: the import run to withdraw (set by the bank read). */
  | { type: 'bank_import'; id: string };

export interface WorkflowRemoval {
  archived: boolean;
  archived_at: string | null;

  can_delete: boolean;
  delete_block_reason: string | null;
  /** Optional so hand-built removal shapes stay valid. */
  delete_block_source?: DeleteBlockSource | null;
}

/** Source of an app-generated draft: invoice, asset or reversed booking. */
async function generatedDraftSources(
  tx: DbExecutor,
  tenant: string,
  ids: readonly string[],
): Promise<Map<string, DeleteBlockSource>> {
  const sources = new Map<string, DeleteBlockSource>();
  if (!ids.length) return sources;
  const result = await tx.execute(sql`select x.id::text as id,
      i.id::text as invoice_id, i.number as invoice_number, i.document_type,
      a.id::text as asset_id, a.name as asset_name,
      r.id::text as booking_id, r.document_number as booking_number
    from unnest(${textArray(ids)}::uuid[]) as x(id)
    cross join lateral (
      select g.id, g.invoice_id, g.reversal_of from bookings g
      where g.tenant_id=${tenant}::uuid and g.journal_draft_version is not null
        and (g.id=x.id or (g.journal_draft_version='period-lock-v1'
          and (g.tax_source_booking_id=x.id or g.parent_booking_id=x.id)))
      order by g.invoice_id is null, g.id limit 1
    ) g
    left join invoices i on i.tenant_id=${tenant}::uuid and i.id=g.invoice_id
    left join lateral (
      select s.id, s.name from assets s where s.tenant_id=${tenant}::uuid
        and (s.booking_id=g.id or exists(select 1 from asset_depreciations d
          where d.tenant_id=s.tenant_id and d.asset_id=s.id and d.booking_id=g.id))
      order by s.id limit 1
    ) a on g.invoice_id is null
    left join bookings r on r.tenant_id=${tenant}::uuid and r.id=g.reversal_of
      and g.invoice_id is null and a.id is null`);
  for (const row of result.rows as Array<Record<string, string | null>>) {
    const id = String(row.id);
    if (row.invoice_id)
      sources.set(id, {
        type: 'invoice',
        id: row.invoice_id,
        number: row.invoice_number,
        document_type: row.document_type ?? 'invoice',
      });
    else if (row.asset_id)
      sources.set(id, {
        type: 'asset',
        id: row.asset_id,
        name: row.asset_name ?? '',
      });
    else if (row.booking_id)
      sources.set(id, {
        type: 'booking',
        id: row.booking_id,
        number: row.booking_number,
      });
  }
  return sources;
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

/** The bookings among `ids` that were taken out of active work. */
export async function removedBookings(
  tx: DbExecutor,
  tenant: string,
  ids: readonly string[],
): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const result =
    await tx.execute(sql`select wr.entity_id from workflow_removals wr where wr.tenant_id=${tenant}
    and wr.entity_kind='booking' and wr.restored_at is null and wr.entity_id=any(${textArray(ids)}::uuid[])`);
  return new Set(
    (result.rows as Array<{ entity_id: string }>).map((row) => row.entity_id),
  );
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
          : kind === 'invoice_template'
            ? sql`cross join lateral (${templateDeleteReasonSql(tenant, sql`x.id`, sql`wr`)}) d`
            : sql`cross join lateral (
      select va_workflow_delete_reason(${tenant}::uuid,${kind},x.id) as reason
      offset 0
    ) d`
    }`);
  const rows = result.rows as Array<{
    id: string;
    state: WorkflowRemoval & { exists?: boolean };
  }>;
  const generated =
    kind === 'booking'
      ? await generatedDraftSources(
          tx,
          tenant,
          rows
            .filter(
              (row) => row.state?.delete_block_reason === 'generated_draft',
            )
            .map((row) => row.id),
        )
      : new Map<string, DeleteBlockSource>();
  // A settled liability must not be offered as deletable; the writer would
  // reject it with 409 liability_settled (same balance helper as the writer).
  const settledLiabilities = new Set<string>();
  const deletableBookings =
    kind === 'booking'
      ? rows.filter((row) => row.state?.can_delete).map((row) => row.id)
      : [];
  if (deletableBookings.length) {
    for (const balance of await liabilityBalances(tx, tenant, {
      bookingIds: deletableBookings,
    }))
      if (liabilitySettled(balance))
        for (const id of balance.credit_ids)
          settledLiabilities.add(id.toLowerCase());
  }
  for (const row of rows) {
    const state = row.state;
    if (!state || state.exists === false) continue;
    const settled = settledLiabilities.has(row.id.toLowerCase());
    states.set(row.id, {
      archived: state.archived,
      archived_at: state.archived_at,

      can_delete: settled ? false : state.can_delete,
      delete_block_reason: settled
        ? 'liability_settled'
        : state.delete_block_reason,
      delete_block_source: generated.get(row.id) ?? null,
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

/**
 * Delete reason of an invoice template, decided here (the database function
 * still answers `retained_identity` for every template). A template from
 * which an invoice or monthly copy exists (live or archived; the FK keeps
 * those rows) stays: `template_in_use`. Deleted drafts no longer count.
 */
function templateDeleteReasonSql(tenant: string, id: SQL, removal: SQL): SQL {
  return sql`select case
      when not exists(select 1 from invoice_templates t
        where t.tenant_id=${tenant}::uuid and t.id=${id}) then 'not_found'
      when ${removal}.entity_id is not null and ${removal}.restored_at is null then 'archived'
      when exists(select 1 from invoices i
        where i.tenant_id=${tenant}::uuid and i.source_template_id=${id}) then 'template_in_use'
    end as reason`;
}

/** Physical DELETE of an unused invoice template, with its audit before-image. */
async function deleteInvoiceTemplate(
  tx: DbExecutor,
  id: string,
  actor: string,
): Promise<WorkflowDeleteResult> {
  const tenant = tenantId();
  // Same lock as every template copy: no invoice can appear in between.
  await tx.execute(sql`select journal_lock_tenant(${tenant}::uuid)`);
  const found = await tx.execute(
    sql`select to_jsonb(t) as row from invoice_templates t where t.tenant_id=${tenant}::uuid and t.id=${id}::uuid for update`,
  );
  const before = (found.rows[0] as { row?: unknown } | undefined)?.row;
  if (!before) throw new NotFoundException({ error: 'not_found' });
  const { delete_block_reason } = await readWorkflowRemoval(
    tx,
    'invoice_template',
    id,
  );
  if (delete_block_reason)
    throw new ConflictException({
      error: 'workflow_delete_blocked',
      delete_block_reason,
    });
  await tx.execute(
    sql`delete from invoice_templates where tenant_id=${tenant}::uuid and id=${id}::uuid`,
  );
  await writeAudit(tx, {
    actor: actor.trim() || 'unknown',
    action: 'invoice_template.delete',
    entity: 'invoice_template',
    entityId: id,
    reason: 'Endgültige Löschung einer unbenutzten Vorlage',
    before,
    after: { id, deleted: true },
  });
  return { ok: true, id, deleted: true };
}

/**
 * Request rows of invoice/quote drafts keep their key after the draft is
 * gone: the row is marked deleted (deleted_invoice_id), so a retry answers
 * 409 command_result_deleted instead of creating a second draft. Marked only
 * when the delete is admissible; a blocked delete rolls back regardless.
 */
async function markDraftRequestsDeleted(tx: DbExecutor, id: string) {
  const tenant = tenantId();
  await tx.execute(sql`select journal_lock_tenant(${tenant}::uuid)`);
  const admission = await tx.execute(
    sql`select va_workflow_delete_reason(${tenant}::uuid,'invoice',${id}::uuid) as reason`,
  );
  if ((admission.rows[0] as { reason: string | null } | undefined)?.reason)
    return;
  await tx.execute(
    sql`update invoice_required_field_requests set deleted_invoice_id=invoice_id, invoice_id=null, deleted_at=clock_timestamp()
      where tenant_id=${tenant}::uuid and invoice_id=${id}::uuid`,
  );
}

/** Physical DELETE of a never-posted draft. Blocking reasons surface as 409. */
export async function deleteWorkflowRecord(
  tx: DbExecutor,
  kind: WorkflowEntityKind,
  id: string,
  actor: string,
): Promise<WorkflowDeleteResult> {
  assertId(id);
  try {
    if (kind === 'invoice_template')
      return await deleteInvoiceTemplate(tx, id.toLowerCase(), actor);
    if (kind === 'invoice') await markDraftRequestsDeleted(tx, id);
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
