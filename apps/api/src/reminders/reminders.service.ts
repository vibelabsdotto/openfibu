import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database/database.service';
import { currentTenant, tenantId } from '../common/tenant';
import {
  assertWorkflowRecordActive,
  readWorkflowRemoval,
  removeWorkflowRecord,
  workflowRecordFilter,
} from '../common/workflow-removal';
import { toEur } from '../money';
import type {
  CreateReminderDto,
  UpdateReminderDto,
  SendReminderDto,
  RemindInvoiceDto,
  PreviewReminderDto,
} from './dto';
import { isUUID } from 'class-validator';
import { isDeepStrictEqual } from 'node:util';
import { emailConfig } from '../common/unosend';
import {
  auditedEmailAttempts,
  deliverAuditedEmail,
  lockEmailQuota,
  reserveEmailAttempt,
} from '../emails/audited-email';
import {
  assertReminderKeyUnused,
  assertReminderSendable,
  berlinToday,
  composeReminderEmail,
  prepareReminderEmail,
  reminderBlockedReason,
  reminderDelivered,
  type ReminderBlockedReason,
  reminderInvoice,
  reminderInvoiceForInvoice,
  reminderLabel,
  reminderRecipients,
} from './reminder-email';
import { writeAudit } from '../common/audit';
import { supplementAccepted } from '../invoices/tax-completion-query';
import { invoiceSentStatus } from '../invoices/invoice-send-state';
import {
  isMonthlyInvoice,
  monthlyBalances,
  monthlyBoundary,
} from '../invoices/monthly-lifecycle';
import { readMonthlyLedger } from '../invoices/monthly-services/persistence';

interface ExecResult {
  rows: unknown[];
}
interface SalesDb {
  execute(query: unknown): Promise<ExecResult>;
}

interface ReminderRow {
  id: string;
  invoice_id: string;
  invoice_number: string | null;
  level: number;
  sent_at: Date | string | null;
  notes: string | null;
}

const num = (v: unknown): number => Number(v ?? 0);

export interface ReminderShape {
  id: string;
  invoice_id: string;
  invoice_number: string | null;
  level: number;
  /** Null until the e-mail was accepted; marked reminders carry their own date. */
  sent_at: string | null;
  notes: string;
}

export interface DuePreviewItem {
  invoice_id: string;
  number: string;
  due_date: string | null;
  status: string;
  /** False: issued but never sent. Offer "send invoice", not a reminder. */
  sent: boolean;
  remaining: number;
  remaining_eur: string;
  overdue: boolean;
  reminders_sent: number;
  last_reminder_at: string | null;
  buyer_name: string | null;
  buyer_email: string | null;
  suggested_level: number | null;
  reminder_blocked_reason: ReminderBlockedReason;
  delivery_notice: string | null;
}

/** Mahnwesen über src/db/sales.ts `reminders` + Fälligkeitsvorschau. */
@Injectable()
export class RemindersService {
  constructor(private readonly databaseService: DatabaseService) {}

  private get db(): SalesDb {
    return this.databaseService.db;
  }

  async list(archived = false, invoiceId?: string) {
    if (invoiceId !== undefined && !isUUID(invoiceId))
      throw new BadRequestException({ error: 'bad_request' });
    const res = await this.db.execute(
      sql`select r.*, i.number as invoice_number from reminders r
        left join invoices i on i.id = r.invoice_id and i.tenant_id = ${tenantId()}
        where r.tenant_id = ${tenantId()} and ${workflowRecordFilter('reminder', sql`r.id`, archived)}
        ${invoiceId ? sql`and r.invoice_id = ${invoiceId}` : sql``}
        order by r.sent_at desc nulls first`,
    );
    return Promise.all(
      (res.rows as ReminderRow[]).map((row) => this.get(row.id)),
    );
  }

  /** Due dates remain visible independently of the pending invoice's payment status. */
  async duePreview(dueWithinDays: number): Promise<DuePreviewItem[]> {
    const days = Number.isFinite(dueWithinDays)
      ? Math.max(0, Math.trunc(dueWithinDays))
      : 7;
    const today = berlinToday();
    const horizon = addDays(today, days);
    const res = await this.db.execute(
      sql`select i.id, i.number, i.due_date, ${invoiceSentStatus('i')} as status, i.gross_total,
        i.pending_tax is not null as pending_tax, ${supplementAccepted} as supplement_accepted,
        coalesce((select sum(p.amount) from invoice_payments p where p.invoice_id = i.id and p.tenant_id = ${tenantId()}), 0) as paid_sum,
        (select count(*) from reminders r where r.invoice_id = i.id and r.tenant_id = ${tenantId()} and r.sent_at is not null and ${workflowRecordFilter('reminder', sql`r.id`)}) as reminders_sent,
        (select max(r.sent_at) from reminders r where r.invoice_id = i.id and r.tenant_id = ${tenantId()} and r.sent_at is not null and ${workflowRecordFilter('reminder', sql`r.id`)}) as last_reminder_at,
        i.buyer_snapshot->>'name' as buyer_name, i.buyer_snapshot->>'email' as buyer_email
        from invoices i
        where (i.document_type = 'invoice' or i.document_type is null) and i.tenant_id = ${tenantId()}
        and ${workflowRecordFilter('invoice', sql`i.id`)}
        and (${invoiceSentStatus('i')} in ('sent', 'partial', 'overdue') or
          (i.status='final' and i.pending_tax is not null and ${supplementAccepted}) or
          (i.status='final' and i.due_date < ${today}))
        and i.due_date is not null and i.due_date <= ${horizon}
        order by i.due_date asc`,
    );
    const items = await Promise.all(
      (res.rows as Record<string, unknown>[]).map(async (r) => {
        const gross = num(r['gross_total']);
        const paid = num(r['paid_sum']);
        const monthly = (await isMonthlyInvoice(this.db, String(r['id'])))
          ? await monthlyBoundary(() =>
              readMonthlyLedger(
                this.db,
                { tenant_id: tenantId(), actor: currentTenant().email },
                String(r['id']),
              ),
            )
          : null;
        const remaining = monthly
          ? monthlyBalances(monthly.state).remaining
          : gross - paid;
        const sent = num(r['reminders_sent']);
        const due = typeof r['due_date'] === 'string' ? r['due_date'] : null;
        // Same rule as preview/send/mark: never-sent invoices are offered for sending.
        const delivered = reminderDelivered({
          status: String(r['status']),
          pending_tax: r['pending_tax'] === true,
          supplement_accepted: r['supplement_accepted'] === true,
        });
        const blocked =
          r['pending_tax'] === true && r['supplement_accepted'] !== true;
        return {
          invoice_id: String(r['id']),
          number: String(r['number']),
          due_date: due,
          status: String(r['status']),
          sent: delivered,
          remaining,
          remaining_eur: toEur(remaining),
          overdue: due !== null && due < today,
          reminders_sent: sent,
          last_reminder_at:
            r['last_reminder_at'] instanceof Date
              ? r['last_reminder_at'].toISOString()
              : typeof r['last_reminder_at'] === 'string'
                ? r['last_reminder_at']
                : null,
          buyer_name:
            typeof r['buyer_name'] === 'string' ? r['buyer_name'] : null,
          buyer_email:
            typeof r['buyer_email'] === 'string' ? r['buyer_email'] : null,
          suggested_level: blocked || !delivered ? null : Math.min(3, sent + 1),
          reminder_blocked_reason: reminderBlockedReason({
            status: String(r['status']),
            pending_tax: r['pending_tax'] === true,
            supplement_accepted: r['supplement_accepted'] === true,
          }),
          delivery_notice:
            r['pending_tax'] === true
              ? blocked
                ? 'Erst die Steuerergänzung ausstellen und senden, dann mahnen.'
                : 'Die Steuerergänzung ist versendet. Prüfe vor der Mahnung, ob sie angekommen ist.'
              : null,
        };
      }),
    );
    return items.filter((item) => item.remaining > 0);
  }

  async create(dto: CreateReminderDto): Promise<ReminderShape> {
    const { invoiceId, level } = parseReminderTarget(dto);
    const sentAt = parseSentAt(dto.sent_at);
    const notes = dto.notes ?? '';
    const key = parseOptionalKey(dto.idempotency_key);
    const request = { invoice_id: invoiceId, level, sent_at: sentAt, notes };
    return this.databaseService.transaction(async (tx) => {
      // Lookup, comparison and insert under the same tenant lock as before.
      await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
      if (key) {
        const prior = await tx.execute(
          sql`select a.entity_id::text as id, a.after from audit_events a
            where a.tenant_id = ${tenantId()} and a.entity = 'reminder'
              and a.action = 'reminder.mark'
              and lower(a.after->>'idempotency_key') = ${key}
            order by a.occurred_at limit 1`,
        );
        const known = prior.rows[0] as
          { id: string; after: Record<string, unknown> | null } | undefined;
        if (known) {
          const after = known.after ?? {};
          if (
            after['invoice_id'] !== request.invoice_id ||
            Number(after['level']) !== request.level ||
            (after['sent_at'] ?? null) !== request.sent_at ||
            (after['notes'] ?? '') !== request.notes
          )
            throw new ConflictException({ error: 'idempotency_conflict' });
          return this.get(known.id, tx);
        }
      }
      // Same rule as the e-mail: delivered, overdue, balance open.
      await assertReminderSendable(
        tx,
        await reminderInvoiceForInvoice(tx, invoiceId, level),
      );
      const id = randomUUID();
      await tx.execute(
        sql`insert into reminders (id, tenant_id, invoice_id, level, sent_at, notes)
        values (${id}, ${tenantId()}, ${invoiceId}, ${level},
          ${sentAt ?? new Date().toISOString()}, ${notes})`,
      );
      await writeAudit(tx, {
        actor: currentTenant().email,
        action: 'reminder.mark',
        entity: 'reminder',
        entityId: id,
        after: { ...request, ...(key ? { idempotency_key: key } : {}) },
      });
      return this.get(id, tx);
    });
  }

  async get(id: string, tx: SalesDb = this.db) {
    const res = await tx.execute(
      sql`select r.*, i.number as invoice_number from reminders r
        left join invoices i on i.id = r.invoice_id and i.tenant_id = ${tenantId()} where r.id = ${id} and r.tenant_id = ${tenantId()}`,
    );
    const row = res.rows[0] as ReminderRow | undefined;
    if (!row) throw new NotFoundException({ error: 'not_found' });
    const attempts = await auditedEmailAttempts(tx, 'reminder', id);
    return {
      ...mapReminder(row),
      ...(await readWorkflowRemoval(tx, 'reminder', id)),
      send_attempts: attempts,
      delivery_status: attempts.at(-1)?.status ?? 'not_sent',
      delivery_attempt: attempts.at(-1) ?? null,
      ...(attempts.length
        ? { can_delete: false, delete_block_reason: 'reminder_send_history' }
        : {}),
    };
  }

  async send(id: string, dto: SendReminderDto) {
    if (!isUUID(id)) throw new BadRequestException({ error: 'bad_request' });
    assertIdempotencyKey(dto);
    const reservation = await this.databaseService.transaction(async (tx) => {
      await lockEmailQuota(tx);
      return this.reserve(tx, id, dto);
    });
    return this.deliver(id, dto, reservation);
  }

  /**
   * Read-only: the e-mail exactly as POST /send would build it today
   * (same sendability checks, recipients and text). Writes nothing.
   */
  async preview(dto: PreviewReminderDto) {
    const { invoiceId, level } = parseReminderTarget(dto);
    return this.databaseService.transaction(async (tx) => {
      const invoice = await reminderInvoiceForInvoice(tx, invoiceId, level);
      const { message, evidence } = await composeReminderEmail(tx, invoice, {
        ...dto,
        idempotency_key: '',
      });
      return {
        invoice_id: invoiceId,
        invoice_number: invoice.number,
        level,
        label: reminderLabel(level),
        to: message.to,
        cc: message.cc ?? [],
        bcc: message.bcc ?? [],
        subject: message.subject,
        text: message.text,
        due_date: invoice.due_date,
        remaining: evidence.remaining,
        remaining_eur: evidence.remaining_eur,
      };
    });
  }

  /**
   * One step "Erinnern/Mahnen": creates the reminder and reserves the e-mail
   * in one transaction, then sends over the existing audited path.
   * sent_at stays null until the provider accepted the e-mail. A replay with
   * the same idempotency_key returns the same reminder and attempt. An unsent
   * reminder of the same invoice and level (only failed attempts) is reused.
   */
  async remind(dto: RemindInvoiceDto) {
    assertIdempotencyKey(dto);
    const { invoiceId, level } = parseReminderTarget(dto);
    if (dto.resend !== undefined && typeof dto.resend !== 'boolean')
      throw new BadRequestException({ error: 'bad_request' });
    const key = dto.idempotency_key.toLowerCase();
    const reservation = await this.databaseService.transaction(async (tx) => {
      await lockEmailQuota(tx);
      const prior = await tx.execute(
        sql`select r.id, r.invoice_id, r.level from audit_events a
          join reminders r on r.tenant_id = a.tenant_id and r.id = a.entity_id
          where a.tenant_id = ${tenantId()} and a.entity = 'reminder'
            and a.action = 'invoice.send_attempt'
            and lower(a.after->>'idempotency_key') = ${key} limit 1`,
      );
      const known = prior.rows[0] as
        { id: string; invoice_id: string; level: number } | undefined;
      if (known) {
        if (known.invoice_id !== invoiceId || Number(known.level) !== level)
          throw new ConflictException({ error: 'idempotency_conflict' });
        return {
          id: String(known.id),
          ...(await this.reserve(tx, String(known.id), dto)),
        };
      }
      await assertWorkflowRecordActive(tx, 'invoice', invoiceId);
      // A level that already went out (sent or marked) needs an explicit resend.
      if (dto.resend !== true) {
        const done = await tx.execute(
          sql`select 1 from reminders r
            where r.tenant_id = ${tenantId()} and r.invoice_id = ${invoiceId}
              and r.level = ${level} and r.sent_at is not null
              and ${workflowRecordFilter('reminder', sql`r.id`)}
            limit 1`,
        );
        if (done.rows.length)
          throw new ConflictException({ error: 'reminder_level_already_sent' });
      }
      const open = await tx.execute(
        sql`select r.id from reminders r
          where r.tenant_id = ${tenantId()} and r.invoice_id = ${invoiceId}
            and r.level = ${level} and r.sent_at is null
            and ${workflowRecordFilter('reminder', sql`r.id`)}
          order by r.id limit 1`,
      );
      let id = (open.rows[0] as { id?: string } | undefined)?.id;
      if (!id) {
        id = randomUUID();
        await tx.execute(
          sql`insert into reminders (id, tenant_id, invoice_id, level, sent_at, notes)
          values (${id}, ${tenantId()}, ${invoiceId}, ${level}, null, '')`,
        );
      }
      return { id, ...(await this.reserve(tx, id, dto)) };
    });
    const delivery = await this.deliver(reservation.id, dto, reservation);
    return { ...delivery, reminder: await this.get(reservation.id) };
  }

  /** Under lockEmailQuota: replay a known attempt or reserve a new one. */
  private async reserve(tx: SalesDb, id: string, dto: SendReminderDto) {
    const invoice = await reminderInvoice(tx, id);
    const attempts = await auditedEmailAttempts(tx, 'reminder', id);
    const known = attempts.find(
      (a) => a.idempotency_key === dto.idempotency_key.toLowerCase(),
    );
    if (known) {
      const recipients = reminderRecipients(
        dto,
        invoice.buyer_snapshot?.email,
        true,
      );
      if (
        !isDeepStrictEqual(recipients, {
          to: known.to,
          cc: known.cc,
          bcc: known.bcc,
        })
      )
        throw new ConflictException({ error: 'idempotency_conflict' });
      return { kind: 'known' as const, attempt: known };
    }
    await assertReminderKeyUnused(tx, id, dto.idempotency_key);
    if (attempts.some((a) => a.status !== 'failed'))
      throw new ConflictException({ error: 'reminder_send_blocked' });
    const prepared = await prepareReminderEmail(tx, id, dto);
    const config = emailConfig();
    const attempt = await reserveEmailAttempt(
      tx,
      { entity: 'reminder', id, actor: currentTenant().email },
      {
        to: prepared.message.to,
        cc: prepared.message.cc ?? [],
        bcc: prepared.message.bcc ?? [],
        idempotencyKey: dto.idempotency_key,
        evidence: prepared.evidence,
      },
    );
    return { kind: 'reserved' as const, prepared, config, attempt };
  }

  private async deliver(
    id: string,
    dto: SendReminderDto,
    reservation: Awaited<ReturnType<RemindersService['reserve']>>,
  ) {
    if (reservation.kind === 'known')
      return {
        ok: true,
        delivery_status: reservation.attempt.status,
        delivery_attempt: reservation.attempt,
      };
    await deliverAuditedEmail(
      this.databaseService,
      { entity: 'reminder', id, actor: currentTenant().email },
      reservation.attempt,
      reservation.config,
      async (tx) => {
        const prepared = await prepareReminderEmail(tx, id, dto);
        if (!isDeepStrictEqual(prepared, reservation.prepared))
          throw new ConflictException({ error: 'reminder_send_changed' });
        return {
          ...prepared,
          // sent_at is the actual send; marked reminders keep their own date.
          onAccepted: async () => {
            await tx.execute(
              sql`update reminders set sent_at = now()
                where id = ${id} and tenant_id = ${tenantId()} and sent_at is null`,
            );
          },
        };
      },
    );
    const confirmed = (
      await auditedEmailAttempts(this.db, 'reminder', id)
    ).find((a) => a.attempt === reservation.attempt);
    if (!confirmed || confirmed.status !== 'provider_accepted')
      throw new ConflictException({ error: 'email_delivery_state_unknown' });
    return {
      ok: true,
      delivery_status: confirmed.status,
      delivery_attempt: confirmed,
    };
  }

  async update(id: string, dto: UpdateReminderDto): Promise<ReminderShape> {
    if (dto.level !== undefined) assertLevel(dto.level);
    const sentAt = parseSentAt(dto.sent_at);
    return this.databaseService.transaction(async (tx) => {
      await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
      await assertWorkflowRecordActive(tx, 'reminder', id);
      const current = await this.get(id, tx);
      if (current.send_attempts.length)
        throw new ConflictException({ error: 'reminder_send_history' });
      await assertWorkflowRecordActive(tx, 'invoice', current.invoice_id);
      await tx.execute(
        sql`update reminders set level = ${dto.level ?? current.level},
        sent_at = ${sentAt ?? current.sent_at},
        notes = ${dto.notes ?? current.notes} where id = ${id} and tenant_id = ${tenantId()}`,
      );
      return this.get(id, tx);
    });
  }

  async remove(id: string) {
    return this.databaseService.transaction(async (tx) => {
      await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
      if ((await auditedEmailAttempts(tx, 'reminder', id)).length)
        throw new ConflictException({ error: 'reminder_send_history' });
      return removeWorkflowRecord(tx, 'reminder', id, currentTenant().email);
    });
  }
}

function assertIdempotencyKey(dto: { idempotency_key?: unknown } | null) {
  if (
    !dto ||
    typeof dto.idempotency_key !== 'string' ||
    !isUUID(dto.idempotency_key)
  )
    throw new BadRequestException({ error: 'invalid_idempotency_key' });
}

/** Optional key on "mark as reminded": absent → null, otherwise a UUID. */
function parseOptionalKey(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !isUUID(value))
    throw new BadRequestException({ error: 'invalid_idempotency_key' });
  return value.toLowerCase();
}

/** Marked date: YYYY-MM-DD, a real calendar day, not after today in Berlin. */
function parseSentAt(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw new BadRequestException({ error: 'invalid_sent_at' });
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  if (
    date.getUTCFullYear() !== y ||
    date.getUTCMonth() !== m - 1 ||
    date.getUTCDate() !== d
  )
    throw new BadRequestException({ error: 'invalid_sent_at' });
  if (value > berlinToday())
    throw new BadRequestException({ error: 'sent_at_in_future' });
  return value;
}

/** Berlin day plus n days, as YYYY-MM-DD. */
function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86400000)
    .toISOString()
    .slice(0, 10);
}

function parseReminderTarget(dto: { invoice_id?: unknown; level?: unknown }): {
  invoiceId: string;
  level: 1 | 2 | 3;
} {
  if (!dto || typeof dto.invoice_id !== 'string' || !isUUID(dto.invoice_id))
    throw new BadRequestException({ error: 'bad_request' });
  assertLevel(dto.level);
  return {
    invoiceId: dto.invoice_id.toLowerCase(),
    level: dto.level as 1 | 2 | 3,
  };
}

function assertLevel(level: unknown): void {
  if (level !== 1 && level !== 2 && level !== 3) {
    throw new BadRequestException({ error: 'invalid_level' });
  }
}

function mapReminder(r: ReminderRow): ReminderShape {
  const sent = r['sent_at'];
  return {
    id: String(r['id']),
    invoice_id: String(r['invoice_id']),
    invoice_number:
      r['invoice_number'] === null || r['invoice_number'] === undefined
        ? null
        : String(r['invoice_number']),
    level: Number(r['level']),
    sent_at:
      sent === null || sent === undefined
        ? null
        : sent instanceof Date
          ? sent.toISOString()
          : String(sent),
    notes:
      r['notes'] === null || r['notes'] === undefined ? '' : String(r['notes']),
  };
}
