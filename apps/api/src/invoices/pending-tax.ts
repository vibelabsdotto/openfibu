import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
} from '@nestjs/common';
import { isUUID } from 'class-validator';
import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { DatabaseService } from '../database/database.service';
import { writeAudit, type DbExecutor } from '../common/audit';
import { currentTenant, tenantId } from '../common/tenant';
import { assertWorkflowRecordActive } from '../common/workflow-removal';
import { emailConfig, sendEmail } from '../common/unosend';
import { textArray } from '../common/sql-arrays';
import { verifiedInvoiceAttachments } from './invoice-attachments';
import {
  resolveRecipient,
  resolveCopies,
  allowFreeRecipientsFromEnv,
  emailDailyLimitFromEnv,
  INVOICE_COPY_LIMIT,
} from '../emails/email-policy';
import {
  assertInvoiceOriginal,
  assertPdfScope,
  berlinDate,
  sellerNumbers,
  SMALL_INVOICE_GROSS,
  verifiedInvoicePdf,
  type PdfInvoiceSource,
} from './pdf-invoice-policy';
import type { FinalizeInvoiceDto, PendingTaxDto, SendInvoiceDto } from './dto';
import { recheckInvoice } from './required-fields/validation';
import {
  assertCompletedOriginal,
  assertCompletedPdfScope,
  storedMinor,
  type ConcretePeriod,
} from './invoice-lifecycle-policy';
import { effectivePeriod } from './service-period';
import {
  assertMonthlyPdfScope,
  assertRegisteredMonthlyOriginal,
} from './monthly-lifecycle';
import type { readMonthlyLedger } from './monthly-services/persistence';
import type { ServiceItemInput } from './monthly-services/domain';
import type { MonthlyServicesDto } from './dto';

/** Legacy application assertions are retained verbatim; forced rows omit them. */
export interface PendingTax extends Partial<PendingTaxDto> {
  mode?: 'owner_force';
  override_reason_code?: 'missing_seller_tax_id';
  accepted_at: string;
  accepted_by: string;
  completion_due_date: string;
}
export type PendingDeliveryStatus =
  'not_sent' | 'sending' | 'provider_accepted' | 'failed' | 'unknown';
export type TaxCompletionStatus =
  | 'not_required'
  | 'needs_supplement'
  | 'needs_transmission'
  | 'transmission_unknown'
  | 'provider_accepted';
export function assertPendingOwner(): void {
  if (currentTenant().role !== 'owner')
    throw new ForbiddenException({ error: 'owner_only' });
}
function validDate(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    value >= '0001-01-01' &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}
export function completionDueDate(end: string): string {
  const date = new Date(end + 'T12:00:00Z');
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + 6);
  const last = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0),
  ).getUTCDate();
  date.setUTCDate(Math.min(day, last));
  return date.toISOString().slice(0, 10);
}
const fields = [
  'application_date',
  'tax_office',
  'application_reference',
  'application_confirmed',
  'incomplete_invoice_confirmed',
  'service_period_start',
  'service_period_end',
  'completed_single_period_confirmed',
  'idempotency_key',
];
export function pendingTaxFingerprint(dto: FinalizeInvoiceDto): string {
  const canonical = {
    ...(dto.force === true ? { force: true } : {}),
    format: dto.format,
    business_case: dto.business_case,
    recipient_consent: dto.recipient_consent,
    pending_tax: Object.fromEntries(
      Object.entries(dto.pending_tax ?? {}).sort(([a], [b]) =>
        a.localeCompare(b),
      ),
    ),
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}
export function acceptPendingTax(
  source: PdfInvoiceSource & { id?: string },
  dto: PendingTaxDto,
  monthly?: { items: ServiceItemInput[]; request: MonthlyServicesDto },
): PendingTax {
  assertPendingOwner();
  const combined = dto?.service_scope === 'monthly_services';
  if (combined !== Boolean(monthly))
    throw new BadRequestException({
      error: 'pending_tax_service_scope_mismatch',
    });
  const allowed = combined
    ? fields
        .filter(
          (k) =>
            ![
              'service_period_start',
              'service_period_end',
              'completed_single_period_confirmed',
            ].includes(k),
        )
        .concat('service_scope')
    : fields;
  // class-transformer may emit declared but absent undefined fields. They are not JSON input.
  const supplied = Object.keys(dto ?? {}).filter(
    (key) => dto[key as keyof PendingTaxDto] !== undefined,
  );
  if (
    !dto ||
    typeof dto !== 'object' ||
    Array.isArray(dto) ||
    supplied.length !== allowed.length ||
    supplied.some((k) => !allowed.includes(k)) ||
    dto.application_confirmed !== true ||
    dto.incomplete_invoice_confirmed !== true ||
    (!combined && dto.completed_single_period_confirmed !== true) ||
    typeof dto.tax_office !== 'string' ||
    dto.tax_office.trim().length < 3 ||
    dto.tax_office.length > 200 ||
    typeof dto.application_reference !== 'string' ||
    dto.application_reference.trim().length < 3 ||
    dto.application_reference.length > 500 ||
    !isUUID(dto.idempotency_key) ||
    !validDate(dto.application_date) ||
    (!combined &&
      (!validDate(dto.service_period_start) ||
        !validDate(dto.service_period_end)))
  ) {
    throw new BadRequestException({ error: 'invalid_pending_tax' });
  }
  const today = berlinDate();
  if (
    source.issue_date !== today ||
    today < '2026-01-01' ||
    today > '2026-12-31'
  )
    throw new BadRequestException({
      error: 'pending_tax_actual_issue_date_required',
    });
  const start = dto.service_period_start!,
    end = dto.service_period_end!;
  if (
    dto.application_date > today ||
    (!combined &&
      (start < '2025-01-01' ||
        start > end ||
        end > today ||
        start.slice(0, 7) !== end.slice(0, 7) ||
        source.delivery_date !== end))
  )
    throw new BadRequestException({
      error: 'pending_tax_completed_single_period_required',
    });
  if (monthly) {
    assertMonthlyPdfScope(
      { ...source, id: source.id!, pending_tax: dto },
      monthly.items,
      monthly.request,
      true,
      true,
    );
  }
  const due = monthly
    ? monthly.items
        .map((item) => completionDueDate(item.service_period_end))
        .sort()[0]
    : completionDueDate(end);
  if (today > due)
    throw new BadRequestException({
      error: 'pending_tax_completion_deadline_expired',
    });
  const numbers = sellerNumbers(source.seller_snapshot);
  if (
    Object.keys(source.seller_snapshot).some(
      (key) =>
        !['tax_number', 'tax_id'].includes(key) &&
        [
          'taxnumber',
          'taxid',
          'vatid',
          'vatnumber',
          'ustid',
          'ustidnr',
          'umsatzsteuerid',
          'steuernummer',
        ].includes(key.replace(/[^a-z0-9]/gi, '').toLowerCase()),
    )
  )
    throw new BadRequestException({ error: 'unsupported_seller_tax_id_alias' });
  if (numbers.tax_number || numbers.vat_id)
    throw new BadRequestException({ error: 'pending_tax_not_required' });
  if (Number(source.gross_total) <= SMALL_INVOICE_GROSS)
    throw new BadRequestException({ error: 'pending_tax_not_required' });
  if (!monthly) assertPdfScope(source);
  return {
    ...dto,
    accepted_at: new Date().toISOString(),
    accepted_by: currentTenant().email,
    completion_due_date: due,
  };
}
/** No application, consent or completed-service assertion is inferred here. */
export function needsSellerTaxOverride(source: PdfInvoiceSource): boolean {
  const numbers = sellerNumbers(source.seller_snapshot);
  return (
    !numbers.tax_number &&
    !numbers.vat_id &&
    !(
      source.invoice_format === 'pdf' &&
      Number(source.gross_total) <= SMALL_INVOICE_GROSS
    )
  );
}
export function acceptOwnerTaxOverride(
  source: PdfInvoiceSource,
  items: ConcretePeriod[],
): PendingTax | null {
  assertPendingOwner();
  if (!needsSellerTaxOverride(source)) return null;
  if (source.invoice_format !== 'pdf')
    throw new BadRequestException({ error: 'force_requires_pdf' });
  assertCompletedPdfScope(source, items);
  const due = items
    .map((item) =>
      completionDueDate(effectivePeriod(source, item).service_period_end!),
    )
    .sort()[0];
  return {
    mode: 'owner_force',
    override_reason_code: 'missing_seller_tax_id',
    accepted_at: new Date().toISOString(),
    accepted_by: currentTenant().email,
    completion_due_date: due,
  };
}
export interface TaxCompletionDeadline {
  item_id: string;
  kind: 'service' | 'advance';
  basis_date: string;
  control_date: string;
  confirmed: boolean;
}
export function monthlyTaxDeadlines(
  ledger: Awaited<ReturnType<typeof readMonthlyLedger>>,
) {
  const deadlines: TaxCompletionDeadline[] =
    ledger.contract.initial_state.source.items.map((item) => ({
      item_id: item.id,
      kind: 'service',
      basis_date: item.service_period_end,
      control_date: completionDueDate(item.service_period_end),
      confirmed: ledger.events.some(
        (event) =>
          event.command.type === 'complete' &&
          event.command.item_id === item.id,
      ),
    }));
  for (const event of ledger.events) {
    for (const fact of event.tax_facts) {
      if (
        fact.reason === 'advance' &&
        fact.basis > 0 &&
        !deadlines.some(
          (d) =>
            d.kind === 'advance' &&
            d.item_id === fact.item_id &&
            d.basis_date === fact.date,
        )
      )
        deadlines.push({
          item_id: fact.item_id,
          kind: 'advance',
          basis_date: fact.date,
          control_date: completionDueDate(fact.date),
          confirmed: true,
        });
    }
  }
  deadlines.sort(
    (a, b) =>
      a.control_date.localeCompare(b.control_date) ||
      a.item_id.localeCompare(b.item_id) ||
      a.kind.localeCompare(b.kind),
  );
  return {
    tax_completion_deadlines: deadlines,
    tax_completion_due_date: deadlines[0].control_date,
  };
}
interface PendingOriginal extends PdfInvoiceSource {
  id: string;
  number: string;
  status: string;
  pending_tax?: PendingTax | null;
}
interface Attempt {
  id: string;
  invoice_id: string;
  recipient: string;
  cc: string[] | null;
  bcc: string[] | null;
  idempotency_key: string;
  status: PendingDeliveryStatus;
}
interface DeliveryAttempt {
  idempotency_key: string;
  to: string;
  cc: string[];
  bcc: string[];
  status: PendingDeliveryStatus;
}
function deliveryAttempt(attempt: Attempt): DeliveryAttempt {
  return {
    idempotency_key: attempt.idempotency_key,
    to: attempt.recipient,
    cc: attempt.cc ?? [],
    bcc: attempt.bcc ?? [],
    status: attempt.status,
  };
}
async function attempts(tx: DbExecutor, id: string): Promise<Attempt[]> {
  const result =
    await tx.execute(sql`select a.id,a.invoice_id,a.recipient,a.cc,a.bcc,a.idempotency_key,
    coalesce(o.status,case when a.started_at < clock_timestamp()-interval '60 seconds' then 'unknown' else 'sending' end) status
    from invoice_pending_tax_attempts a left join invoice_pending_tax_outcomes o on o.tenant_id=a.tenant_id and o.attempt_id=a.id
    where a.tenant_id=${tenantId()} and a.invoice_id=${id} order by a.started_at,a.id`);
  return result.rows as Attempt[];
}
export async function pendingTaxRead(
  tx: DbExecutor,
  id: string,
): Promise<{
  delivery_status: PendingDeliveryStatus;
  delivery_attempt: DeliveryAttempt | null;
  tax_completion_status: TaxCompletionStatus;
}> {
  const deliveries = await attempts(tx, id);
  const supplements = await tx.execute(sql`select s.id,
    (select coalesce(o.status,case when a.started_at < clock_timestamp()-interval '60 seconds' then 'unknown' else 'sending' end)
      from invoice_tax_supplement_attempts a left join invoice_tax_supplement_outcomes o on o.tenant_id=a.tenant_id and o.attempt_id=a.id
      where a.tenant_id=s.tenant_id and a.supplement_id=s.id order by a.started_at desc,a.id desc limit 1) status
    from invoice_tax_supplements s where s.tenant_id=${tenantId()} and s.invoice_id=${id}`);
  const supplement = supplements.rows[0] as
    { id: string; status: string | null } | undefined;
  return {
    delivery_status: deliveries.at(-1)?.status ?? 'not_sent',
    delivery_attempt: deliveries.length
      ? deliveryAttempt(deliveries.at(-1)!)
      : null,
    tax_completion_status: !supplement
      ? 'needs_supplement'
      : supplement.status === 'smtp_accepted'
        ? 'provider_accepted'
        : ['unknown', 'sending'].includes(supplement.status ?? '')
          ? 'transmission_unknown'
          : 'needs_transmission',
  };
}
export async function sendPendingTax(
  database: DatabaseService,
  invoiceId: string,
  dto: SendInvoiceDto,
  prepareDraft?: (tx: DbExecutor) => Promise<void>,
): Promise<{
  ok: true;
  delivery_status: PendingDeliveryStatus;
  delivery_attempt: DeliveryAttempt;
}> {
  assertPendingOwner();
  if (!isUUID(dto.idempotency_key))
    throw new BadRequestException({ error: 'invalid_idempotency_key' });
  const actor = currentTenant().email;
  const reservation = await database.transaction(async (tx) => {
    await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
    await assertWorkflowRecordActive(tx, 'invoice', invoiceId);
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`invoice-email:${tenantId()}`},0))`,
    );
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`pending-tax-send:${tenantId()}:${invoiceId}`},0))`,
    );
    await prepareDraft?.(tx);
    const rows = await tx.execute(
      sql`select * from invoices where tenant_id=${tenantId()} and id=${invoiceId} for update`,
    );
    const original = rows.rows[0] as PendingOriginal;
    if (original?.pending_tax?.service_scope === 'monthly_services')
      await assertRegisteredMonthlyOriginal(tx, original);
    const prior = await attempts(tx, invoiceId);
    const known = await tx.execute(
      sql`select invoice_id = ${invoiceId}::uuid as same_invoice from invoice_pending_tax_attempts where tenant_id=${tenantId()} and idempotency_key=${dto.idempotency_key}`,
    );
    if (known.rows.length) {
      if (!(known.rows[0] as { same_invoice: boolean }).same_invoice)
        throw new ConflictException({ error: 'idempotency_conflict' });
      const attempt = prior.find(
        (a) =>
          a.idempotency_key.toLowerCase() ===
          dto.idempotency_key!.toLowerCase(),
      )!;
      // The archived buyer snapshot fixes the default recipient. Replays only
      // compare the effective payload; they never need current provider config
      // or permission to start a new delivery to the already reserved address.
      const requestedTo =
        dto.to?.trim() ||
        (typeof original.buyer_snapshot.email === 'string'
          ? original.buyer_snapshot.email.trim()
          : '');
      if (requestedTo !== attempt.recipient)
        throw new ConflictException({ error: 'idempotency_conflict' });
      // Replays compare the full effective copy payload, never just `to`.
      const replay = resolveCopies({
        cc: dto.cc,
        bcc: dto.bcc,
        buyerEmail: original.buyer_snapshot.email,
        to: attempt.recipient,
        allowFree: true,
        limit: INVOICE_COPY_LIMIT,
      });
      if (
        JSON.stringify(replay.cc) !== JSON.stringify(attempt.cc ?? []) ||
        JSON.stringify(replay.bcc) !== JSON.stringify(attempt.bcc ?? [])
      )
        throw new ConflictException({ error: 'idempotency_conflict' });
      return { known: deliveryAttempt(attempt) };
    }
    if (prior.some((a) => a.status !== 'failed'))
      throw new ConflictException({ error: 'pending_tax_send_blocked' });
    if (
      !original?.pending_tax ||
      !['final', 'sent', 'partial', 'paid', 'overdue'].includes(original.status)
    )
      throw new BadRequestException({ error: 'invoice_not_sendable' });
    const to = resolveRecipient({
      requestedTo: dto.to,
      buyerEmail: original.buyer_snapshot.email,
      allowFree: allowFreeRecipientsFromEnv(process.env),
    });
    const copies = resolveCopies({
      cc: dto.cc,
      bcc: dto.bcc,
      buyerEmail: original.buyer_snapshot.email,
      to,
      allowFree: allowFreeRecipientsFromEnv(process.env),
      limit: INVOICE_COPY_LIMIT,
    });
    const items = await tx.execute(
      sql`select * from invoice_items where tenant_id=${tenantId()} and invoice_id=${invoiceId} order by position,id`,
    );
    const combined = original.pending_tax.service_scope === 'monthly_services';
    if (combined)
      await assertRegisteredMonthlyOriginal(tx, original, undefined, true);
    recheckInvoice(
      {
        ...original,
        items: (items.rows as Record<string, unknown>[]).map((item) => ({
          ...item,
          net_price: storedMinor(item.net_price),
        })),
      },
      'send',
      {
        channel: 'email',
        to,
        authoritative: () => {
          if (!combined) {
            if (original.pending_tax?.mode === 'owner_force') {
              assertCompletedOriginal(original, items.rows as ConcretePeriod[]);
              assertCompletedPdfScope(original, items.rows as ConcretePeriod[]);
            } else {
              assertInvoiceOriginal(original);
              assertPdfScope(original);
            }
          }
        },
      },
    );
    const attachments = await verifiedInvoiceAttachments(tx, invoiceId);
    const config = emailConfig();
    const used = await tx.execute(
      sql`select count(*) count from audit_events where tenant_id=${tenantId()} and action='invoice.send_attempt' and occurred_at >= (date_trunc('day',now() at time zone 'UTC') at time zone 'UTC')`,
    );
    if (
      Number((used.rows[0] as { count: string }).count) >=
      emailDailyLimitFromEnv(process.env)
    )
      throw new HttpException({ error: 'email_daily_limit' }, 429);
    const attempt = randomUUID();
    await tx.execute(
      sql`insert into invoice_pending_tax_attempts(id,tenant_id,invoice_id,idempotency_key,recipient,cc,bcc,created_by) values(${attempt},${tenantId()},${invoiceId},${dto.idempotency_key},${to},${textArray(copies.cc)},${textArray(copies.bcc)},${actor})`,
    );
    await writeAudit(tx, {
      actor,
      action: 'invoice.send_attempt',
      entity: 'invoice',
      entityId: invoiceId,
      after: {
        attempt,
        to,
        ...(copies.cc.length ? { cc: copies.cc } : {}),
        ...(copies.bcc.length ? { bcc: copies.bcc } : {}),
        provider: 'unosend',
        pdf_sha256: original.pdf_sha256,
        attachments: attachments.map((attachment) => attachment.metadata),
      },
    });
    return {
      config,
      to,
      copies,
      original,
      bytes: verifiedInvoicePdf(original),
      attachments,
      attempt,
    };
  });
  if ('known' in reservation)
    return {
      ok: true,
      delivery_status: reservation.known!.status,
      delivery_attempt: reservation.known!,
    };
  // Only committed reservations reach the provider. An unresolved attempt blocks
  // fresh keys, even if the process dies after provider acceptance.
  const result = await sendEmail(reservation.config, {
    to: reservation.to,
    cc: reservation.copies.cc,
    bcc: reservation.copies.bcc,
    subject: `Rechnung ${reservation.original.number}`,
    text: 'Anbei die formal unvollständige Rechnung. Die fehlende Steuernummer oder USt-IdNr. ist separat zu ergänzen. § 31 Absatz 5 UStDV ermöglicht die Berichtigung, befreit aber nicht von der Pflichtangabe. Keine Zusage zum Vorsteuerabzug.',
    attachments: [
      {
        filename: `Rechnung-${invoiceId}.pdf`,
        content: reservation.bytes,
        contentType: 'application/pdf',
      },
      ...reservation.attachments,
    ],
  });
  const status =
    result.status === 'accepted'
      ? 'provider_accepted'
      : result.status === 'rejected'
        ? 'failed'
        : 'unknown';
  try {
    await database.transaction(async (tx) => {
      await tx.execute(
        sql`insert into invoice_pending_tax_outcomes(id,tenant_id,invoice_id,attempt_id,status,created_by) values(${randomUUID()},${tenantId()},${invoiceId},${reservation.attempt},${status},${actor})`,
      );
      await writeAudit(tx, {
        actor,
        action: 'invoice.pending_tax.send_result',
        entity: 'invoice',
        entityId: invoiceId,
        after: {
          attempt: reservation.attempt,
          status,
          provider: 'unosend',
          provider_message_id:
            result.status === 'accepted' ? result.messageId : null,
        },
      });
    });
  } catch {
    throw new HttpException({ error: 'email_delivery_state_unknown' }, 503);
  }
  return {
    ok: true,
    delivery_status: status,
    delivery_attempt: {
      idempotency_key: dto.idempotency_key!,
      to: reservation.to,
      cc: reservation.copies.cc,
      bcc: reservation.copies.bcc,
      status,
    },
  };
}
