import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { tenantId } from './tenant';

/** Minimal structural view: `DatabaseService.db` und Transaktions-Handles. */
export interface DbExecutor {
  execute(query: unknown): Promise<{ rows: unknown[] }>;
}

export interface AuditInput {
  actor: string;
  action: string;
  entity: string;
  entityId?: string | null;
  reason?: string;
  before?: unknown;
  after?: unknown;
}

/**
 * Append-only Audit-Ereignis (Phase 1a, P0-04). Es gibt bewusst keinen
 * Update-/Delete-Pfad für `audit_events` — Korrekturen sind neue Ereignisse.
 * Mandant aus dem Request-Kontext (P0-01).
 */
export async function writeAudit(
  exec: DbExecutor,
  input: AuditInput,
): Promise<void> {
  const {
    actor,
    action,
    entity,
    entityId = null,
    reason = '',
    before = null,
    after = null,
  } = input;
  await exec.execute(
    sql`insert into audit_events (id, tenant_id, actor, action, entity, entity_id, reason, before, after, occurred_at)
      values (${randomUUID()}, ${tenantId()}, ${actor}, ${action}, ${entity}, ${entityId},
        ${reason}, ${before === null ? null : JSON.stringify(before)}::jsonb,
        ${after === null ? null : JSON.stringify(after)}::jsonb, clock_timestamp())`,
  );
}

/** Many events in one statement, in the given order. */
export async function writeAudits(
  exec: DbExecutor,
  inputs: readonly AuditInput[],
): Promise<void> {
  if (!inputs.length) return;
  const rows = inputs.map((input) => ({
    id: randomUUID(),
    actor: input.actor,
    action: input.action,
    entity: input.entity,
    entity_id: input.entityId ?? null,
    reason: input.reason ?? '',
    before: input.before ?? null,
    after: input.after ?? null,
  }));
  await exec.execute(
    sql`insert into audit_events (id, tenant_id, actor, action, entity, entity_id, reason, before, after, occurred_at)
      select r.id, ${tenantId()}, r.actor, r.action, r.entity, r.entity_id, r.reason, r.before, r.after, clock_timestamp()
      from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
        as r(id uuid, actor text, action text, entity text, entity_id uuid, reason text, before jsonb, after jsonb)`,
  );
}
