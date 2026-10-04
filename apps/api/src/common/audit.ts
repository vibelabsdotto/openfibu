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
