import { ConflictException, HttpException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { writeAudit, type DbExecutor } from '../common/audit';
import { currentTenant, tenantId } from '../common/tenant';
import { emailConfig, sendEmail, type EmailResult } from '../common/ses';
import { hostedSignUpEnabled } from '../users/hosted-sign-up';
import { emailDailyLimitFromEnv } from './email-policy';

type EmailTarget = {
  entity: 'invoice' | 'reminder' | 'invoice_correction';
  id: string;
  actor: string;
};
export type EmailMessage = Parameters<typeof sendEmail>[1];
export interface AuditedEmailAttempt {
  attempt: string;
  idempotency_key: string | null;
  to: string;
  cc: string[];
  bcc: string[];
  started_at: string;
  status: 'sending' | 'unknown' | 'failed' | 'provider_accepted';
  provider_message_id: string | null;
  evidence: Record<string, unknown>;
}

/** Retain the existing key: invoice and tax-supplement writers share this lock. */
export async function lockEmailQuota(tx: DbExecutor): Promise<void> {
  await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`invoice-email:${tenantId()}`},0))`,
  );
}

/** Companies on a hosted server share one sender address. Answers must reach
 * the company that wrote, never the operator or another company. */
export async function replyToAddress(
  exec: DbExecutor,
): Promise<string | undefined> {
  if (!hostedSignUpEnabled()) return undefined;
  const own = await exec.execute(sql`select c.email from contacts c
    join contact_type_links l on l.contact_id = c.id and l.type = 'own' and l.tenant_id = c.tenant_id
    where c.tenant_id = ${tenantId()} order by c.created_at, c.id limit 1`);
  const email = (own.rows[0] as { email: string | null } | undefined)?.email;
  return email?.trim() || currentTenant().email;
}

/** Call under lockEmailQuota, in the same transaction as the reservation. */
export async function assertEmailQuota(tx: DbExecutor): Promise<void> {
  const used = await tx.execute(sql`select count(*) as count from audit_events
    where tenant_id=${tenantId()} and action='invoice.send_attempt'
      and occurred_at >= (date_trunc('day',statement_timestamp() at time zone 'UTC') at time zone 'UTC')`);
  if (
    Number((used.rows[0] as { count: unknown }).count) >=
    emailDailyLimitFromEnv(process.env)
  )
    throw new HttpException({ error: 'email_daily_limit' }, 429);
}

/** Existing append-only audit is the reservation, not another delivery table. */
export async function reserveEmailAttempt(
  tx: DbExecutor,
  target: EmailTarget,
  input: {
    to: string;
    cc: string[];
    bcc: string[];
    idempotencyKey?: string;
    evidence?: Record<string, unknown>;
  },
): Promise<string> {
  await assertEmailQuota(tx);
  const attempt = randomUUID();
  await writeAudit(tx, {
    actor: target.actor,
    // Historical shared quota action, also used by tax-supplement sends.
    // The entity identifies the reminder; invoice readers filter entity=invoice.
    action: 'invoice.send_attempt',
    entity: target.entity,
    entityId: target.id,
    after: {
      ...input.evidence,
      provider: 'ses',
      attempt,
      ...(input.idempotencyKey
        ? { idempotency_key: input.idempotencyKey.toLowerCase() }
        : {}),
      to: input.to,
      ...(input.cc.length ? { cc: input.cc } : {}),
      ...(input.bcc.length ? { bcc: input.bcc } : {}),
    },
  });
  return attempt;
}

/** Audit-only reader; historical invoice tables remain in invoice-send-state. */
export async function auditedEmailAttempts(
  tx: DbExecutor,
  entity: EmailTarget['entity'],
  id: string,
): Promise<AuditedEmailAttempt[]> {
  const result = await tx.execute(sql`select a.after->>'attempt' as attempt,
    a.after->>'idempotency_key' as idempotency_key, a.after->>'to' as "to",
    coalesce(a.after->'cc','[]'::jsonb) as cc, coalesce(a.after->'bcc','[]'::jsonb) as bcc,
    a.occurred_at as started_at, a.after as evidence,
    o.after->>'provider_message_id' as provider_message_id,
    case when o.action=${`${entity}.send`} then 'provider_accepted'
      when o.after->>'outcome' in ('rejected','not_submitted')
        and coalesce((o.after->>'possibly_delivered')::boolean,false)=false then 'failed'
      when o.id is not null or a.occurred_at < clock_timestamp()-interval '60 seconds' then 'unknown'
      else 'sending' end as status
    from audit_events a left join lateral (
      select r.id,r.action,r.after from audit_events r
      where r.tenant_id=a.tenant_id and r.entity=a.entity and r.entity_id=a.entity_id
        and r.action in (${`${entity}.send`},${`${entity}.send_failed`})
        and r.after->>'attempt'=a.after->>'attempt'
      order by r.occurred_at desc,r.id desc limit 1
    ) o on true where a.tenant_id=${tenantId()} and a.entity=${entity} and a.entity_id=${id}::uuid
      and a.action='invoice.send_attempt' and a.after->>'attempt' is not null
    order by a.occurred_at,a.id`);
  return (
    result.rows as Array<
      Omit<AuditedEmailAttempt, 'started_at'> & { started_at: Date | string }
    >
  ).map((row) => ({
    ...row,
    started_at:
      row.started_at instanceof Date
        ? row.started_at.toISOString()
        : row.started_at,
  }));
}

/** Shared invoice/reminder transport and outcome handling. Never retries IO. */
export async function deliverAuditedEmail(
  database: {
    db: DbExecutor;
    transaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T>;
  },
  target: EmailTarget,
  attempt: string,
  config: ReturnType<typeof emailConfig>,
  prepare: (tx: DbExecutor) => Promise<{
    message: EmailMessage;
    evidence?: Record<string, unknown>;
    from?: string;
    onAccepted?: () => Promise<void>;
  }>,
): Promise<void> {
  let result: EmailResult | undefined;
  let submitted = false;
  let admitted = false;
  try {
    await database.transaction(async (tx) => {
      await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
      // A stale reserved process may not submit after its read model became unknown.
      const live = await tx.execute(sql`select 1 from audit_events a
        where a.tenant_id=${tenantId()} and a.entity=${target.entity} and a.entity_id=${target.id}::uuid
          and a.action='invoice.send_attempt' and a.after->>'attempt'=${attempt}
          and a.occurred_at >= clock_timestamp()-interval '60 seconds'
          and not exists (select 1 from audit_events o where o.tenant_id=a.tenant_id and o.entity=a.entity
            and o.entity_id=a.entity_id and o.after->>'attempt'=${attempt}
            and o.action in (${`${target.entity}.send`},${`${target.entity}.send_failed`}))`);
      if (!live.rows.length)
        throw new ConflictException({ error: 'email_attempt_expired' });
      admitted = true;
      const prepared = await prepare(tx);
      const replyTo = await replyToAddress(tx);
      submitted = true;
      result = await sendEmail(
        { ...config, from: prepared.from ?? config.from },
        { ...prepared.message, replyTo },
      );
      if (result.status !== 'accepted')
        throw new HttpException(
          {
            error:
              result.status === 'unknown'
                ? 'email_delivery_state_unknown'
                : 'email_send_failed',
          },
          result.status === 'unknown' ? 503 : 500,
        );
      await prepared.onAccepted?.();
      await writeAudit(tx, {
        actor: target.actor,
        action: `${target.entity}.send`,
        entity: target.entity,
        entityId: target.id,
        after: {
          ...prepared.evidence,
          attempt,
          provider: 'ses',
          provider_message_id: result.messageId,
          provider_status: 'queued',
          to: prepared.message.to,
          ...(prepared.message.cc?.length ? { cc: prepared.message.cc } : {}),
          ...(prepared.message.bcc?.length
            ? { bcc: prepared.message.bcc }
            : {}),
        },
      });
    });
  } catch (error) {
    // An expired reservation with no outcome may have been submitted by a
    // crashed caller. This call's submitted=false cannot prove otherwise;
    // leave it unknown rather than enabling duplicate IO via not_submitted.
    // A second caller also cannot overwrite a previously committed outcome.
    if (!admitted) throw error;
    try {
      await writeAudit(database.db, {
        actor: target.actor,
        action: `${target.entity}.send_failed`,
        entity: target.entity,
        entityId: target.id,
        after: {
          attempt,
          provider: 'ses',
          provider_message_id:
            result?.status === 'accepted' ? result.messageId : null,
          outcome: result?.status ?? (submitted ? 'unknown' : 'not_submitted'),
          possibly_delivered: submitted && result?.status !== 'rejected',
        },
      });
    } catch {
      throw new HttpException({ error: 'email_delivery_state_unknown' }, 503);
    }
    if (submitted && result?.status !== 'rejected')
      throw new HttpException({ error: 'email_delivery_state_unknown' }, 503);
    throw error;
  }
}
