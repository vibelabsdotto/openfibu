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
  prepareReminderEmail,
  reminderInvoice,
  reminderRecipients,
} from './reminder-email';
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
  sent_at: Date | string;
  notes: string | null;
}

const num = (v: unknown): number => Number(v ?? 0);
const todayIso = (): string => new Date().toISOString().slice(0, 10);

export interface ReminderShape {
  id: string;
  invoice_id: string;
  invoice_number: string | null;
  level: number;
  sent_at: string;
  notes: string;
}

export interface DuePreviewItem {
  invoice_id: string;
  number: string;
  due_date: string | null;
  status: string;
  remaining: number;
  remaining_eur: string;
  overdue: boolean;
  reminders_sent: number;
  suggested_level: number | null;
  reminder_blocked_reason: 'pending_tax_completion_required' | null;
  delivery_notice: string | null;
}

/** Mahnwesen über src/db/sales.ts `reminders` + Fälligkeitsvorschau. */
@Injectable()
export class RemindersService {
  constructor(private readonly databaseService: DatabaseService) {}

  private get db(): SalesDb {
    return this.databaseService.db;
  }

  async list(archived = false) {
    const res = await this.db.execute(
      sql`select r.*, i.number as invoice_number from reminders r
        left join invoices i on i.id = r.invoice_id and i.tenant_id = ${tenantId()}
        where r.tenant_id = ${tenantId()} and ${workflowRecordFilter('reminder', sql`r.id`, archived)}
        order by r.sent_at desc`,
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
    const today = todayIso();
    const horizon = new Date(Date.now() + days * 86400000)
      .toISOString()
      .slice(0, 10);
    const res = await this.db.execute(
      sql`select i.id, i.number, i.due_date, ${invoiceSentStatus('i')} as status, i.gross_total,
        i.pending_tax is not null as pending_tax, ${supplementAccepted} as supplement_accepted,
        coalesce((select sum(p.amount) from invoice_payments p where p.invoice_id = i.id and p.tenant_id = ${tenantId()}), 0) as paid_sum,
        (select count(*) from reminders r where r.invoice_id = i.id and r.tenant_id = ${tenantId()} and ${workflowRecordFilter('reminder', sql`r.id`)}) as reminders_sent
        from invoices i
        where (i.document_type = 'invoice' or i.document_type is null) and i.tenant_id = ${tenantId()}
        and ${workflowRecordFilter('invoice', sql`i.id`)}
        and (${invoiceSentStatus('i')} in ('sent', 'partial', 'overdue') or
          (i.status='final' and i.pending_tax is not null and ${supplementAccepted}))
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
        const blocked =
          r['pending_tax'] === true && r['supplement_accepted'] !== true;
        return {
          invoice_id: String(r['id']),
          number: String(r['number']),
          due_date: due,
          status: String(r['status']),
          remaining,
          remaining_eur: toEur(remaining),
          overdue: due !== null && due < today,
          reminders_sent: sent,
          suggested_level: blocked ? null : Math.min(3, sent + 1),
          reminder_blocked_reason: blocked
            ? ('pending_tax_completion_required' as const)
            : null,
          delivery_notice:
            r['pending_tax'] === true
              ? blocked
                ? 'Formal unvollständige Rechnung: Ergänzung und Übermittlung vor Nutzung des Mahnworkflows klären. Kundenrechte prüfen; keine Zahlungszusage.'
                : 'Ergänzung vom Versanddienst angenommen, kein Nachweis für den Zugang. Zahlungsanspruch und Kundenrechte vor Mahnung prüfen.'
              : null,
        };
      }),
    );
    return items.filter((item) => item.remaining > 0);
  }

  async create(dto: CreateReminderDto): Promise<ReminderShape> {
    assertLevel(dto.level);
    return this.databaseService.transaction(async (tx) => {
      await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
      await assertWorkflowRecordActive(tx, 'invoice', dto.invoice_id);
      const inv = await tx.execute(
        sql`select i.id, i.number, i.pending_tax is not null as pending_tax,
        ${supplementAccepted} as supplement_accepted
        from invoices i where i.id = ${dto.invoice_id} and i.tenant_id = ${tenantId()}`,
      );
      if (inv.rows.length === 0) {
        throw new NotFoundException({ error: 'invoice_not_found' });
      }
      const invoice = inv.rows[0] as {
        pending_tax?: boolean;
        supplement_accepted?: boolean;
      };
      // Conservative product gate, not a determination of the customer's legal duty to pay.
      if (invoice.pending_tax && !invoice.supplement_accepted)
        throw new BadRequestException({
          error: 'pending_tax_completion_required',
        });
      const id = randomUUID();
      await tx.execute(
        sql`insert into reminders (id, tenant_id, invoice_id, level, sent_at, notes)
        values (${id}, ${tenantId()}, ${dto.invoice_id}, ${dto.level},
          ${dto.sent_at ?? new Date().toISOString()}, ${dto.notes ?? ''})`,
      );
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
    if (
      !dto ||
      typeof dto.idempotency_key !== 'string' ||
      !isUUID(dto.idempotency_key)
    )
      throw new BadRequestException({ error: 'invalid_idempotency_key' });
    const target = {
      entity: 'reminder' as const,
      id,
      actor: currentTenant().email,
    };
    const reservation = await this.databaseService.transaction(async (tx) => {
      await lockEmailQuota(tx);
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
      const attempt = await reserveEmailAttempt(tx, target, {
        to: prepared.message.to,
        cc: prepared.message.cc ?? [],
        bcc: prepared.message.bcc ?? [],
        idempotencyKey: dto.idempotency_key,
        evidence: prepared.evidence,
      });
      return { kind: 'reserved' as const, prepared, config, attempt };
    });
    if (reservation.kind === 'known')
      return {
        ok: true,
        delivery_status: reservation.attempt.status,
        delivery_attempt: reservation.attempt,
      };
    await deliverAuditedEmail(
      this.databaseService,
      target,
      reservation.attempt,
      reservation.config,
      async (tx) => {
        const prepared = await prepareReminderEmail(tx, id, dto);
        if (!isDeepStrictEqual(prepared, reservation.prepared))
          throw new ConflictException({ error: 'reminder_send_changed' });
        return prepared;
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
    return this.databaseService.transaction(async (tx) => {
      await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
      await assertWorkflowRecordActive(tx, 'reminder', id);
      const current = await this.get(id, tx);
      if (current.send_attempts.length)
        throw new ConflictException({ error: 'reminder_send_history' });
      await assertWorkflowRecordActive(tx, 'invoice', current.invoice_id);
      await tx.execute(
        sql`update reminders set level = ${dto.level ?? current.level},
        sent_at = ${dto.sent_at ?? current.sent_at},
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
    sent_at: sent instanceof Date ? sent.toISOString() : String(sent),
    notes:
      r['notes'] === null || r['notes'] === undefined ? '' : String(r['notes']),
  };
}
