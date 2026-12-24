
import { getRequestHeader } from "@tanstack/react-start/server"
import type { InvoiceSummary } from "@/components/dashboard/invoice-summary"
import type { DashboardResource } from "@/components/dashboard/use-dashboard-resource"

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

/** The invoice API includes original PDFs/XML. Never serialize those into the dashboard. */
export async function getDashboardInvoices(): Promise<
  DashboardResource<InvoiceSummary[]>
> {
  try {
    const origin = new URL(process.env.API_URL || "http://localhost:3120")
      .origin
    const response = await fetch(`${origin}/v1/invoices?type=invoice`, {
      headers: { cookie: getRequestHeader("cookie") ?? "" },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    })
    if (!response.ok)
      return {
        data: null,
        loading: false,
        error:
          response.status === 401
            ? "Deine Sitzung ist abgelaufen. Bitte melde dich erneut an."
            : response.status === 403
              ? "Dir fehlt die Berechtigung für Rechnungen."
              : "Rechnungen konnten nicht geladen werden.",
      }
    const invoices: InvoiceResponse[] = await response.json()
    const data = invoices.map((invoice): InvoiceSummary => ({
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
    return { data, error: null, loading: false }
  } catch {
    return {
      data: null,
      error:
        "Rechnungen konnten nicht geladen werden. Bitte versuche es erneut.",
      loading: false,
    }
  }
}
