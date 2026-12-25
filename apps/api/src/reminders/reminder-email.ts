import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import type { DbExecutor } from '../common/audit';
import { currentTenant, tenantId } from '../common/tenant';
import { assertWorkflowRecordActive } from '../common/workflow-removal';
import { type EmailMessage } from '../emails/audited-email';
import {
  allowFreeRecipientsFromEnv,
  INVOICE_COPY_LIMIT,
  resolveCopies,
  resolveRecipient,
} from '../emails/email-policy';
import { invoiceSentStatus } from '../invoices/invoice-send-state';
import { berlinDate } from '../invoices/pdf-invoice-policy';
import {
  isMonthlyInvoice,
  monthlyBalances,
  monthlyBoundary,
} from '../invoices/monthly-lifecycle';
import { readMonthlyLedger } from '../invoices/monthly-services/persistence';
import { supplementAccepted } from '../invoices/tax-completion-query';
import { letterDetails } from '../legal-forms/legal-forms.service';
import { toEur } from '../money';
import type { SendReminderDto } from './dto';

const labels = {
  1: 'Zahlungserinnerung',
  2: 'Mahnung',
  3: 'Letzte Mahnung',
} as const;
const texts = {
  1: 'Für die folgende Rechnung ist noch ein Betrag offen. Bitte prüfen Sie den Zahlungsstand und begleichen Sie den offenen Betrag.',
  2: 'Trotz Fälligkeit ist die folgende Rechnung noch nicht vollständig ausgeglichen. Wir bitten Sie, den offenen Betrag zu begleichen.',
  3: 'Wir erinnern Sie letztmalig an den noch offenen Betrag der folgenden Rechnung. Bitte begleichen Sie diesen und melden Sie sich bei Rückfragen zum Zahlungsstand.',
} as const;
const snap = (value: unknown, key: string): string => {
  const entry =
    value && typeof value === 'object'
      ? (value as Record<string, unknown>)[key]
      : undefined;
  return typeof entry === 'string' ? entry : '';
};

export async function reminderInvoice(tx: DbExecutor, id: string) {
  const found =
    await tx.execute(sql`select r.id,r.invoice_id,r.level,i.number,i.due_date,
    i.buyer_snapshot,i.seller_snapshot,i.payment_terms,i.gross_total,
    ${invoiceSentStatus('i')} as status, i.document_type,
    i.pending_tax is not null as pending_tax, ${supplementAccepted} as supplement_accepted,
    coalesce((select sum(p.amount) from invoice_payments p where p.tenant_id=i.tenant_id and p.invoice_id=i.id),0) as paid_sum
    from reminders r join invoices i on i.tenant_id=r.tenant_id and i.id=r.invoice_id
    where r.tenant_id=${tenantId()} and r.id=${id}::uuid for update of r,i`);
  const row = found.rows[0] as
    | {
        id: string;
        invoice_id: string;
        level: 1 | 2 | 3;
        number: string;
        due_date: string | null;

        status: string;
        document_type: string;
        buyer_snapshot: Record<string, unknown>;
        seller_snapshot: Record<string, unknown>;
        payment_terms: unknown;
        gross_total: string | null;
        paid_sum: string;
        pending_tax: boolean;
        supplement_accepted: boolean;
      }
    | undefined;
  if (!row) throw new NotFoundException({ error: 'not_found' });
  return row;
}

export type ReminderInvoiceRow = Awaited<ReturnType<typeof reminderInvoice>>;

/** Same row shape for an invoice before a reminder exists (preview, one-step send). */
export async function reminderInvoiceForInvoice(
  tx: DbExecutor,
  invoiceId: string,
  level: 1 | 2 | 3,
): Promise<ReminderInvoiceRow> {
  const found =
    await tx.execute(sql`select null::uuid as id, i.id as invoice_id, ${level}::int as level, i.number, i.due_date,
    i.buyer_snapshot,i.seller_snapshot,i.payment_terms,i.gross_total,
    ${invoiceSentStatus('i')} as status, i.document_type,
    i.pending_tax is not null as pending_tax, ${supplementAccepted} as supplement_accepted,
    coalesce((select sum(p.amount) from invoice_payments p where p.tenant_id=i.tenant_id and p.invoice_id=i.id),0) as paid_sum
    from invoices i where i.tenant_id=${tenantId()} and i.id=${invoiceId}::uuid`);
  const row = found.rows[0] as ReminderInvoiceRow | undefined;
  if (!row) throw new NotFoundException({ error: 'invoice_not_found' });
  return row;
}

export const reminderLabel = (level: 1 | 2 | 3): string => labels[level];

export function reminderRecipients(
  dto: SendReminderDto,
  buyerEmail: unknown,
  replay = false,
) {
  const allowFree =
    replay ||
    (currentTenant().role === 'owner' &&
      allowFreeRecipientsFromEnv(process.env));
  if (dto.to !== undefined && typeof dto.to !== 'string')
    throw new BadRequestException({ error: 'invalid_recipient' });
  const to = resolveRecipient({ requestedTo: dto.to, buyerEmail, allowFree });
  return {
    to,
    ...resolveCopies({
      ...dto,
      buyerEmail,
      to,
      allowFree,
      limit: INVOICE_COPY_LIMIT,
    }),
  };
}

/** Same checks and content both when reserving and immediately before IO. */
export async function prepareReminderEmail(
  tx: DbExecutor,
  id: string,
  dto: SendReminderDto,
) {
  await assertWorkflowRecordActive(tx, 'reminder', id);
  return composeReminderEmail(tx, await reminderInvoice(tx, id), dto);
}

/** Calendar day in Berlin; due dates and marked reminder dates are Berlin days. */
export function berlinToday(): string {
  return berlinDate();
}

/**
 * Delivered invoices may be reminded: sent (accepted send audit), partial,
 * overdue, or final with an accepted tax supplement. An issued invoice that
 * never went out is "not sent"; the overdue list offers sending it instead.
 */
export function reminderDelivered(invoice: {
  status: string;
  pending_tax?: boolean | null;
  supplement_accepted?: boolean | null;
}): boolean {
  return (
    ['sent', 'partial', 'overdue'].includes(invoice.status) ||
    (invoice.status === 'final' &&
      invoice.pending_tax === true &&
      invoice.supplement_accepted === true)
  );
}

export type ReminderBlockedReason =
  'pending_tax_completion_required' | 'invoice_not_sent' | null;

/**
 * Why an open invoice cannot be reminded, shared by the overdue list and
 * GET /v1/open-items: never sent first (offer "send invoice"), then an open
 * tax supplement.
 */
export function reminderBlockedReason(invoice: {
  status: string;
  pending_tax?: boolean | null;
  supplement_accepted?: boolean | null;
}): ReminderBlockedReason {
  if (!reminderDelivered(invoice)) return 'invoice_not_sent';
  if (invoice.pending_tax === true && invoice.supplement_accepted !== true)
    return 'pending_tax_completion_required';
  return null;
}

/**
 * One sendability rule for preview, send and "mark as reminded": active,
 * delivered, overdue (due date before today in Berlin), balance open.
 */
export async function assertReminderSendable(
  tx: DbExecutor,
  invoice: ReminderInvoiceRow,
) {
  await assertWorkflowRecordActive(tx, 'invoice', invoice.invoice_id);
  if (invoice.pending_tax && !invoice.supplement_accepted)
    throw new BadRequestException({ error: 'pending_tax_completion_required' });
  const monthly = (await isMonthlyInvoice(tx, invoice.invoice_id))
    ? await monthlyBoundary(() =>
        readMonthlyLedger(
          tx,
          { tenant_id: tenantId(), actor: currentTenant().email },
          invoice.invoice_id,
        ),
      )
    : null;
  const remaining = monthly
    ? monthlyBalances(monthly.state).remaining
    : Number(BigInt(invoice.gross_total ?? 0) - BigInt(invoice.paid_sum));
  if (
    invoice.gross_total === null ||
    !Number.isSafeInteger(remaining) ||
    remaining <= 0 ||
    !reminderDelivered(invoice) ||
    (invoice.document_type !== 'invoice' && invoice.document_type !== null) ||
    !invoice.due_date ||
    invoice.due_date >= berlinToday() ||
    ![1, 2, 3].includes(invoice.level)
  )
    throw new BadRequestException({ error: 'reminder_not_sendable' });
  return { monthly, remaining };
}

/** Sendability checks and content; shared by preview, one-step send and resend. */
export async function composeReminderEmail(
  tx: DbExecutor,
  invoice: ReminderInvoiceRow,
  dto: SendReminderDto,
) {
  const { monthly, remaining } = await assertReminderSendable(tx, invoice);
  if (!invoice.due_date)
    throw new BadRequestException({ error: 'reminder_not_sendable' });
  const recipients = reminderRecipients(dto, invoice.buyer_snapshot?.email);
  const seller = snap(invoice.seller_snapshot, 'name');
  const iban = snap(invoice.seller_snapshot, 'iban');
  const bic = snap(invoice.seller_snapshot, 'bic');
  const bank = snap(invoice.seller_snapshot, 'bank_name');
  const terms =
    typeof invoice.payment_terms === 'string'
      ? invoice.payment_terms
      : snap(invoice.payment_terms, 'text');
  const subject = `${labels[invoice.level]} zur Rechnung ${invoice.number}`;
  const text = [
    'Guten Tag,',
    '',
    texts[invoice.level],
    '',
    `Rechnung: ${invoice.number}`,
    `Fällig am: ${invoice.due_date.split('-').reverse().join('.')}`,
    `Offener Betrag: ${toEur(remaining).replace('.', ',')} EUR`,
    '',
    ...(iban
      ? [
          `Zahlungsempfänger: ${seller}`,
          `IBAN: ${iban}`,
          ...(bic ? [`BIC: ${bic}`] : []),
          ...(bank ? [`Bank: ${bank}`] : []),
        ]
      : ['Bitte verwenden Sie die Zahlungsdetails der Rechnung.']),
    `Verwendungszweck: ${invoice.number}`,
    ...(terms ? [`Zahlungsbedingungen: ${terms}`] : []),
    '',
    'Falls Sie inzwischen gezahlt haben oder Einwände bestehen, kontaktieren Sie uns bitte zur Klärung.',
    '',
    seller + (await letterDetails(tx, invoice.seller_snapshot ?? {})),
  ].join('\n');
  const message: EmailMessage = {
    ...recipients,
    subject,
    text,
    attachments: [],
  };
  const evidence = {
    invoice_id: invoice.invoice_id,
    invoice_number: invoice.number,
    // Catch ledger changes even when a cancelled, paid item leaves the balance unchanged.
    ...(monthly
      ? { monthly_service_event_id: monthly.events.at(-1)?.id ?? null }
      : {}),
    level: invoice.level,
    remaining,
    remaining_eur: toEur(remaining),
    due_date: invoice.due_date,
    subject,
    text,
    content_sha256: createHash('sha256')
      .update(JSON.stringify(message))
      .digest('hex'),
  };
  return { message, evidence };
}

export async function assertReminderKeyUnused(
  tx: DbExecutor,
  id: string,
  key: string,
): Promise<void> {
  const used =
    await tx.execute(sql`select 1 from audit_events where tenant_id=${tenantId()}
    and entity='reminder' and action='invoice.send_attempt' and entity_id<>${id}::uuid
    and lower(after->>'idempotency_key')=${key.toLowerCase()} limit 1`);
  if (used.rows.length)
    throw new ConflictException({ error: 'idempotency_conflict' });
}
