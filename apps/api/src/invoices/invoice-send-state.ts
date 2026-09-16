import { ConflictException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { DbExecutor } from '../common/audit';
import { tenantId } from '../common/tenant';
import {
  INVOICE_COPY_LIMIT,
  resolveCopies,
  resolveRecipient,
} from '../emails/email-policy';
import type { SendInvoiceDto } from './dto';

export interface InvoiceSendAttempt {
  attempt: string;
  idempotency_key: string | null;
  to: string;
  cc: string[];
  bcc: string[];
  started_at: string;
  status: 'sending' | 'unknown' | 'failed' | 'provider_accepted';
}

/** Read the existing append-only send audit, without changing invoice originals. */
export async function invoiceSendAttempts(
  tx: DbExecutor,
  id: string,
): Promise<InvoiceSendAttempt[]> {
  const result = await tx.execute(sql`
    select a.after->>'attempt' as attempt,
      a.after->>'idempotency_key' as idempotency_key,
      a.after->>'to' as "to",
      coalesce(a.after->'cc','[]'::jsonb) as cc,
      coalesce(a.after->'bcc','[]'::jsonb) as bcc,
      a.occurred_at::text as started_at,
      case when o.action='invoice.send' then 'provider_accepted'
        when o.after->>'outcome' in ('rejected','not_submitted')
          and coalesce((o.after->>'possibly_delivered')::boolean,false)=false then 'failed'
        when o.id is not null or a.occurred_at < clock_timestamp()-interval '60 seconds' then 'unknown'
        else 'sending' end as status
    from audit_events a
    left join lateral (
      select r.id,r.action,r.after from audit_events r
      where r.tenant_id=a.tenant_id and r.entity=a.entity and r.entity_id=a.entity_id
        and r.action in ('invoice.send','invoice.send_failed')
        and r.after->>'attempt'=a.after->>'attempt'
      order by r.occurred_at desc,r.id desc limit 1
    ) o on true
    where a.tenant_id=${tenantId()} and a.entity='invoice' and a.entity_id=${id}::uuid
      and a.action='invoice.send_attempt' and a.after->>'attempt' is not null
    order by a.occurred_at,a.id
  `);
  return result.rows as InvoiceSendAttempt[];
}

/** Called under the tenant email lock, before quota reservation or provider IO. */
export async function invoiceSendReplay(
  tx: DbExecutor,
  id: string,
  dto: SendInvoiceDto,
  buyerEmail: unknown,
): Promise<InvoiceSendAttempt | null> {
  const key = dto.idempotency_key?.toLowerCase();
  if (key) {
    const used = await tx.execute(sql`
      select entity_id from audit_events where tenant_id=${tenantId()}
        and entity='invoice' and action='invoice.send_attempt'
        and lower(after->>'idempotency_key')=${key}
      order by occurred_at,id limit 1
    `);
    if (
      used.rows.length &&
      (used.rows[0] as { entity_id: string }).entity_id !== id
    )
      throw new ConflictException({ error: 'idempotency_conflict' });
  }
  const attempts = await invoiceSendAttempts(tx, id);
  const known = key
    ? attempts.find((a) => a.idempotency_key?.toLowerCase() === key)
    : undefined;
  if (known) {
    // Reading a past outcome does not grant permission for another submission.
    const to = resolveRecipient({
      requestedTo: dto.to,
      buyerEmail,
      allowFree: true,
    });
    const copies = resolveCopies({
      ...dto,
      to,
      buyerEmail,
      allowFree: true,
      limit: INVOICE_COPY_LIMIT,
    });
    if (
      to !== known.to ||
      JSON.stringify(copies.cc) !== JSON.stringify(known.cc) ||
      JSON.stringify(copies.bcc) !== JSON.stringify(known.bcc)
    )
      throw new ConflictException({ error: 'idempotency_conflict' });
    return known;
  }
  if (attempts.some((a) => a.status === 'sending' || a.status === 'unknown'))
    throw new ConflictException({ error: 'invoice_send_blocked' });
  return null;
}
