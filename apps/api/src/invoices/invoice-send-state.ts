import { ConflictException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { DbExecutor } from '../common/audit';
import { textArray } from '../common/sql-arrays';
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
export type InvoiceDeliveryStatus = 'not_sent' | InvoiceSendAttempt['status'];

/** SQL list consumers use the same current and retained delivery evidence. */
export function invoiceSentStatus(alias: string) {
  const status = sql`${sql.identifier(alias)}.status`;
  const tenant = sql`${sql.identifier(alias)}.tenant_id`;
  const id = sql`${sql.identifier(alias)}.id`;
  return sql`case when ${status}='final' and (
    exists (select 1 from audit_events a
      where a.tenant_id=${tenant} and a.entity='invoice' and a.entity_id=${id}
        and a.action='invoice.send' and a.after->>'attempt' is not null)
    or exists (select 1 from invoice_pending_tax_attempts a
      join invoice_pending_tax_outcomes o
        on o.tenant_id=a.tenant_id and o.invoice_id=a.invoice_id and o.attempt_id=a.id
      where a.tenant_id=${tenant} and a.invoice_id=${id} and o.status='provider_accepted')
  ) then 'sent' else ${status} end`;
}

/** One read model for current send audits and retained pending-tax history. */
export async function invoiceSendAttempts(
  tx: DbExecutor,
  id: string,
): Promise<InvoiceSendAttempt[]> {
  return (await invoiceSendAttemptsFor(tx, [id])).get(id.toLowerCase()) ?? [];
}

/** `invoiceSendAttempts` for several invoices in one query, keyed by invoice id. */
export async function invoiceSendAttemptsFor(
  tx: DbExecutor,
  ids: readonly string[],
): Promise<Map<string, InvoiceSendAttempt[]>> {
  const byInvoice = new Map<string, InvoiceSendAttempt[]>(
    ids.map((id) => [id.toLowerCase(), []]),
  );
  if (ids.length === 0) return byInvoice;
  const invoiceIds = sql`${textArray(ids)}::uuid[]`;
  const result = await tx.execute(sql`
    select * from (
      select a.entity_id::text as invoice_id, a.after->>'attempt' as attempt,
        a.after->>'idempotency_key' as idempotency_key,
        a.after->>'to' as "to",
        coalesce(a.after->'cc','[]'::jsonb) as cc,
        coalesce(a.after->'bcc','[]'::jsonb) as bcc,
        a.occurred_at as started_at,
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
      where a.tenant_id=${tenantId()} and a.entity='invoice' and a.entity_id = any(${invoiceIds})
        and a.action='invoice.send_attempt' and a.after->>'attempt' is not null
        and not exists (
          select 1 from invoice_pending_tax_attempts p
          where p.tenant_id=a.tenant_id and p.invoice_id=a.entity_id
            and p.id::text=a.after->>'attempt'
        )
      union all
      select a.invoice_id::text as invoice_id, a.id::text as attempt, a.idempotency_key::text,
        a.recipient as "to", to_jsonb(coalesce(a.cc,'{}'::text[])),
        to_jsonb(coalesce(a.bcc,'{}'::text[])), a.started_at,
        coalesce(o.status,case when a.started_at < clock_timestamp()-interval '60 seconds'
          then 'unknown' else 'sending' end) as status
      from invoice_pending_tax_attempts a
      left join invoice_pending_tax_outcomes o
        on o.tenant_id=a.tenant_id and o.invoice_id=a.invoice_id and o.attempt_id=a.id
      where a.tenant_id=${tenantId()} and a.invoice_id = any(${invoiceIds})
    ) attempts order by started_at,attempt
  `);
  for (const { invoice_id, ...attempt } of result.rows as Array<
    Omit<InvoiceSendAttempt, 'started_at'> & {
      invoice_id: string;
      started_at: Date | string;
    }
  >)
    byInvoice.get(invoice_id)?.push({
      ...attempt,
      started_at:
        attempt.started_at instanceof Date
          ? attempt.started_at.toISOString()
          : attempt.started_at,
    });
  return byInvoice;
}

/** Historical accepted originals read as sent without rewriting stored originals. */
export function invoiceDeliveryState(
  status: string,
  attempts: InvoiceSendAttempt[],
) {
  const latest = attempts.at(-1) ?? null;
  return {
    status:
      status === 'final' &&
      attempts.some((a) => a.status === 'provider_accepted')
        ? 'sent'
        : status,
    send_attempts: attempts,
    delivery_status: latest?.status ?? ('not_sent' as InvoiceDeliveryStatus),
    delivery_attempt: latest,
  };
}

/** Called under the tenant email lock, before quota reservation or provider IO. */
export async function invoiceSendReplay(
  tx: DbExecutor,
  id: string,
  dto: SendInvoiceDto,
  buyerEmail: unknown,
  allowAcceptedResend = true,
): Promise<InvoiceSendAttempt | null> {
  const key = dto.idempotency_key?.toLowerCase();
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
  // The old writers had separate keyspaces. A retained exact replay wins;
  // enforce the unified namespace only when admitting a new reservation.
  if (key) {
    const used = await tx.execute(sql`
      select 1 from audit_events where tenant_id=${tenantId()}
        and entity='invoice' and action='invoice.send_attempt'
        and entity_id<>${id}::uuid and lower(after->>'idempotency_key')=${key}
      union all
      select 1 from invoice_pending_tax_attempts
        where tenant_id=${tenantId()} and invoice_id<>${id}::uuid
          and idempotency_key=${key}::uuid
      limit 1
    `);
    if (used.rows.length)
      throw new ConflictException({ error: 'idempotency_conflict' });
  }
  if (attempts.some((a) => a.status === 'sending' || a.status === 'unknown'))
    throw new ConflictException({ error: 'invoice_send_blocked' });
  if (
    !allowAcceptedResend &&
    attempts.some((a) => a.status === 'provider_accepted')
  )
    throw new ConflictException({ error: 'pending_tax_send_blocked' });
  return null;
}
