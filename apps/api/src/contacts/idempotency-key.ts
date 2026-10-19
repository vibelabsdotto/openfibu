import { ConflictException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { DbExecutor } from '../common/audit';
import { tenantId } from '../common/tenant';

type Kind = 'contact' | 'article';
const subject: Record<Kind, string> = {
  contact: 'Der Kontakt',
  article: 'Das Produkt',
};

/** 409 for a retry whose record was removed since. The retry must not get
 * the removed record back as created, and must not create a second one. */
export function idempotencyKeyUsed(kind: Kind, id: string) {
  return new ConflictException({
    error: 'idempotency_key_used',
    id,
    message: `${subject[kind]} zu diesem Schlüssel wurde inzwischen entfernt. Für eine neue Anlage einen neuen Schlüssel verwenden.`,
  });
}

/** A permanently deleted record leaves its row, and so its key, only in the
 * before-image of the `<kind>.delete` audit event (va_delete_workflow_record).
 * Call under the tenant lock, after the live lookup found nothing. */
export async function assertKeyNotDeleted(
  exec: DbExecutor,
  kind: Kind,
  key: string,
): Promise<void> {
  const deleted = await exec.execute(
    sql`select entity_id::text as id from audit_events
      where tenant_id = ${tenantId()} and action = ${`${kind}.delete`}
        and before->>'idempotency_key' = ${key}
      limit 1`,
  );
  const id = (deleted.rows as { id: string }[])[0]?.id;
  if (id) throw idempotencyKeyUsed(kind, id);
}
