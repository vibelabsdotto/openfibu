import type { InvoiceSummary } from "@/components/dashboard/invoice-summary"
import type { Invoice } from "@/lib/invoices"

type InvoiceResponse = Omit<
  InvoiceSummary,
  | "monthly_service"
  | "payment_request_remaining"
  | "recognized_receivable_remaining"
> & {
  monthly_service?: boolean
  payment_request_remaining?: number
  recognized_receivable_remaining?: number
}

/** What the overview needs from the invoice list. */
export function dashboardInvoices(invoices: Invoice[]): InvoiceSummary[] {
  return (invoices as unknown as InvoiceResponse[]).map((invoice): InvoiceSummary => ({
    id: invoice.id,
    number: invoice.number,
    status: invoice.status,
    contact_id: invoice.contact_id,
    buyer_name: invoice.buyer_name,
    issue_date: invoice.issue_date,
    due_date: invoice.due_date,
    net_total: invoice.net_total,
    remaining: invoice.remaining,
    paid_sum: invoice.paid_sum,
    monthly_service: invoice.monthly_service === true,
    payment_request_remaining: invoice.payment_request_remaining ?? 0,
    recognized_receivable_remaining:
      invoice.recognized_receivable_remaining ?? invoice.remaining,
    items: invoice.items.map((item) => ({
      article_id: item.article_id,
      description: item.description,
      line_net: item.line_net,
    })),
  }))
}
