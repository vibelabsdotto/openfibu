import { sql, type SQL } from 'drizzle-orm';
import type { DbExecutor } from '../common/audit';
import { textArray } from '../common/sql-arrays';

export interface InvoiceJournalRow {
  id: string;
  status: string;
  journal_draft_version: string | null;
  journal_group_id: string | null;
  invoice_id?: string | null;
  invoice_payment_id?: string | null;
  invoice_refund_id?: string | null;
  invoice_correction_id?: string | null;
  posting_kind?: string;
  tax_context?: {
    invoice_service?: {
      item_id: string;
      service_date: string;
      version: string;
    };
  };
  monthly_service_event_id?: string | null;
}

/** Only explicitly versioned generated drafts are economic source rows. */
export function invoiceJournalState(rows: InvoiceJournalRow[]) {
  const valid = rows.filter((r) => {
    if (
      r.journal_draft_version === 'period-lock-v1' &&
      r.journal_group_id !==
        (([
          'invoice-revenue',
          'invoice-vat',
          'invoice-advance-settlement',
        ].includes(r.posting_kind ?? '') &&
        r.journal_group_id === r.tax_context?.invoice_service?.item_id
          ? r.tax_context.invoice_service.item_id
          : undefined) ??
          r.monthly_service_event_id ??
          r.invoice_refund_id ??
          r.invoice_correction_id ??
          (r.posting_kind === 'invoice-advance-settlement'
            ? r.tax_context?.invoice_service?.item_id
            : r.invoice_payment_id) ??
          r.tax_context?.invoice_service?.item_id ??
          r.invoice_id)
    )
      return false;
    return (
      ['posted', 'reversed'].includes(r.status) ||
      (r.status === 'draft' &&
        r.journal_draft_version === 'period-lock-v1' &&
        !!r.journal_group_id)
    );
  });
  const posted =
    valid.length > 0 &&
    valid.length === rows.length &&
    valid.every((r) => r.status === 'posted' || r.status === 'reversed');
  const journal_status =
    rows.length === 0
      ? 'unposted'
      : valid.length !== rows.length
        ? 'invalid'
        : posted
          ? 'posted'
          : valid.every((r) => r.status === 'draft')
            ? 'draft'
            : 'partial';
  return {
    journal_ids: valid.map((r) => r.id),
    journal_status,
    posted,
    journal: rows,
  };
}

const INVOICE_JOURNAL_COLUMNS = sql`id,status,journal_draft_version,journal_group_id,
    invoice_id,invoice_payment_id,invoice_refund_id,invoice_correction_id,monthly_service_event_id,posting_kind,tax_context`;

export async function readInvoiceJournal(
  exec: DbExecutor,
  tenant: string,
  where: SQL,
) {
  const result =
    await exec.execute(sql`select ${INVOICE_JOURNAL_COLUMNS} from bookings
    where tenant_id=${tenant} and type='entry' and ${where} order by id`);
  return invoiceJournalState(result.rows as unknown as InvoiceJournalRow[]);
}

/** `readInvoiceJournal` for several invoices in one query, keyed by invoice id. */
export async function readInvoiceJournals(
  exec: DbExecutor,
  tenant: string,
  invoiceIds: readonly string[],
) {
  const groups = new Map<string, InvoiceJournalRow[]>(
    invoiceIds.map((id) => [id.toLowerCase(), []]),
  );
  if (invoiceIds.length > 0) {
    const result =
      await exec.execute(sql`select ${INVOICE_JOURNAL_COLUMNS} from bookings
    where tenant_id=${tenant} and type='entry' and invoice_id = any(${textArray(invoiceIds)}::uuid[]) order by id`);
    for (const row of result.rows as unknown as InvoiceJournalRow[])
      groups.get(String(row.invoice_id).toLowerCase())?.push(row);
  }
  return new Map(
    [...groups].map(([id, rows]) => [id, invoiceJournalState(rows)]),
  );
}
