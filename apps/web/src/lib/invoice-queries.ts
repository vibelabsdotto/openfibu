import { currentInvoiceOwner, invoiceRequest, type InvoiceOwner } from "@/lib/invoice-api"
import { fetchTemplates, type InvoiceTemplate } from "@/lib/invoice-templates"
import { assertDuePreview, assertReminderList, reminderRequest, type DuePreviewItem, type Reminder } from "@/lib/reminders"
import type { ResourceQuery } from "@/lib/resources"
import { confirmedRead } from "@/lib/session-check"

/** What the tabs and drawers of the invoices read besides the invoices themselves. */

export type Article = {
  id: string
  name: string
  description: string
  unit: string
  net_price: number
  tax_rate: string | number
  active: boolean
}
const isArticle = (article: Article) =>
  !!article && typeof article.id === "string" && typeof article.name === "string" && typeof article.description === "string" &&
  typeof article.unit === "string" && Number.isSafeInteger(article.net_price) && article.net_price >= 0 && [0, 7, 19].includes(Number(article.tax_rate))
/** Products that can be put on an invoice. */
export const articlesQuery = (owner: InvoiceOwner): ResourceQuery<Article[]> => ({
  queryKey: ["invoices", owner, "/v1/articles?active=true"],
  load: async (signal) => {
    const rows = await confirmedRead(invoiceRequest<Article[]>("/v1/articles?active=true", { signal }), currentInvoiceOwner(owner.userId, owner))
    if (!Array.isArray(rows) || !rows.every(isArticle)) throw new Error("Die Produktliste konnte nicht bestätigt werden.")
    return rows.filter((article) => article.active)
  },
})
export const templatesQuery = (owner: InvoiceOwner): ResourceQuery<InvoiceTemplate[]> => ({
  queryKey: ["invoices", owner, "/v1/invoice-templates"],
  load: (signal) => confirmedRead(fetchTemplates(signal), currentInvoiceOwner(owner.userId, owner)),
})
/** Reminders that were written, of all invoices or of one. */
export const remindersQuery = (owner: InvoiceOwner, invoiceId?: string): ResourceQuery<Reminder[]> => {
  const path = invoiceId ? `/v1/reminders?invoice_id=${encodeURIComponent(invoiceId)}` : "/v1/reminders"
  return { queryKey: ["invoices", owner, path], load: async (signal) => assertReminderList(await reminderRequest<unknown>(path, { signal })) }
}
export const dueRemindersQuery = (owner: InvoiceOwner): ResourceQuery<DuePreviewItem[]> => ({
  queryKey: ["invoices", owner, "/v1/reminders?due_within_days=0"],
  load: async (signal) => assertDuePreview(await reminderRequest<unknown>("/v1/reminders?due_within_days=0", { signal })),
})
