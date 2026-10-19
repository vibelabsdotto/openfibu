import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { toEur } from '../money';
import { tenantId } from '../common/tenant';
import { OPEN_ITEM_STATUSES } from '../invoices/invoice-math';
import { supplementAccepted } from '../invoices/tax-completion-query';
import { invoiceSentStatus } from '../invoices/invoice-send-state';
import {
  berlinToday,
  reminderBlockedReason,
  reminderDelivered,
  type ReminderBlockedReason,
} from '../reminders/reminder-email';

interface ExecResult {
  rows: unknown[];
}
interface SalesDb {
  execute(query: unknown): Promise<ExecResult>;
}

interface OpenItemRow {
  id: string;
  number: string;
  status: string;
  issue_date: Date | string | null;
  due_date: Date | string | null;
  buyer_name: string | null;
  gross_total: number | string;
  paid_sum: number | string;
  pending_tax: boolean;
  supplement_accepted: boolean;
}

const num = (v: unknown): number => Number(v ?? 0);

export interface OpenItem {
  invoice_id: string;
  number: string;
  status: string;
  issue_date: string | null;
  due_date: string | null;
  buyer_name: string | null;
  gross_total: number;
  gross_total_eur: string;
  paid_sum: number;
  paid_sum_eur: string;
  remaining: number;
  remaining_eur: string;
  /** False: issued but never sent. Offer "send invoice", not a reminder. */
  sent: boolean;
  /** Due date before today in Berlin. */
  overdue: boolean;
  /** Same rule as GET /v1/reminders/due: never sent first, then tax supplement. */
  reminder_blocked_reason: ReminderBlockedReason;
  /**
   * Next step for an overdue item: `send_invoice` when it was issued but never
   * sent (reason `invoice_not_sent`), `remind` when a reminder is possible,
   * otherwise null (not overdue yet, or blocked by an open tax supplement).
   */
  next_action: 'send_invoice' | 'remind' | null;
}

/** Offene Posten: sent|partial|overdue-Rechnungen mit Restbetrag (CONTRACT §4/§8). */
@Injectable()
export class OpenItemsService {
  constructor(private readonly databaseService: DatabaseService) {}

  async list(): Promise<OpenItem[]> {
    const db = this.databaseService.db as unknown as SalesDb;
    const result = await db.execute(
      sql`select i.id, i.number, ${invoiceSentStatus('i')} as status, i.issue_date, i.due_date, i.gross_total,
        i.pending_tax is not null as pending_tax, ${supplementAccepted} as supplement_accepted,
        c.display_name as buyer_name,
        coalesce((select sum(p.amount) from invoice_payments p where p.invoice_id = i.id and p.tenant_id = ${tenantId()}), 0) as paid_sum
        from invoices i left join contacts c on c.id = i.contact_id and c.tenant_id = ${tenantId()}
        where i.tenant_id = ${tenantId()} and (i.document_type = 'invoice' or i.document_type is null)
        and i.status in (${sql.join(
          OPEN_ITEM_STATUSES.map((s) => sql`${s}`),
          sql`, `,
        )})
        order by i.due_date asc nulls last`,
    );
    const today = berlinToday();
    return (result.rows as OpenItemRow[])
      .map((r) => {
        const gross = num(r['gross_total']);
        const paid = num(r['paid_sum']);
        const state = {
          status: String(r['status']),
          pending_tax: r.pending_tax === true,
          supplement_accepted: r.supplement_accepted === true,
        };
        const due =
          r['due_date'] === null || r['due_date'] === undefined
            ? null
            : String(r['due_date']);
        return {
          invoice_id: String(r['id']),
          number: String(r['number']),
          status: String(r['status']),
          issue_date:
            r['issue_date'] === null || r['issue_date'] === undefined
              ? null
              : String(r['issue_date']),
          due_date: due,
          buyer_name:
            r['buyer_name'] === null || r['buyer_name'] === undefined
              ? null
              : String(r['buyer_name']),
          gross_total: gross,
          gross_total_eur: toEur(gross),
          paid_sum: paid,
          paid_sum_eur: toEur(paid),
          remaining: gross - paid,
          remaining_eur: toEur(gross - paid),
          sent: reminderDelivered(state),
          overdue: due !== null && due < today,
          reminder_blocked_reason: reminderBlockedReason(state),
        };
      })
      .map((item) => {
        const action: OpenItem['next_action'] = !item.overdue
          ? null
          : item.reminder_blocked_reason === 'invoice_not_sent'
            ? 'send_invoice'
            : item.reminder_blocked_reason === null
              ? 'remind'
              : null;
        return { ...item, next_action: action };
      })
      .filter((item) => item.remaining > 0);
  }
}
