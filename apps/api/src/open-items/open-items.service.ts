import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { toEur } from '../money';
import { tenantId } from '../common/tenant';
import { OPEN_ITEM_STATUSES } from '../invoices/invoice-math';
import { supplementAccepted } from '../invoices/tax-completion-query';
import { invoiceSentStatus } from '../invoices/invoice-send-state';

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
  reminder_blocked_reason: 'pending_tax_completion_required' | null;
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
    return (result.rows as OpenItemRow[])
      .map((r) => {
        const gross = num(r['gross_total']);
        const paid = num(r['paid_sum']);
        return {
          invoice_id: String(r['id']),
          number: String(r['number']),
          status: String(r['status']),
          issue_date:
            r['issue_date'] === null || r['issue_date'] === undefined
              ? null
              : String(r['issue_date']),
          due_date:
            r['due_date'] === null || r['due_date'] === undefined
              ? null
              : String(r['due_date']),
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
          reminder_blocked_reason:
            r.pending_tax === true && r.supplement_accepted !== true
              ? ('pending_tax_completion_required' as const)
              : null,
        };
      })
      .filter((item) => item.remaining > 0);
  }
}
