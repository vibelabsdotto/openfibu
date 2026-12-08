// Follow-up actions on an existing invoice: copy it into a new draft
// (Duplizieren, Nächste Rechnung), save it as a template, cancel or correct it.
// Every write goes through the existing endpoints; nothing here changes rules.
import { clearlyRejected, currentInvoiceOwner, invoiceError, InvoiceApiError, invoiceRequest, type InvoiceOwner } from "@/lib/invoice-api"
import { createTemplate, templateError, type InvoiceTemplate, type TemplateItemPayload, type TemplatePaymentPayload } from "@/lib/invoice-templates"
import { buyerName, draftForm, draftPayload, type DraftForm, type Invoice } from "@/lib/invoices"

export type CopyMode = "duplicate" | "next"

const ISO = /^\d{4}-\d{2}-\d{2}$/

function lastDay(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}
function iso(year: number, month: number, day: number) {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`
}
function parts(value: string) {
  const [year, month, day] = value.split("-").map(Number)
  return { year, month, day }
}
/** Whole calendar month from the 1st to the last day. */
export function isFullMonth(start?: string | null, end?: string | null) {
  if (!start || !end || !ISO.test(start) || !ISO.test(end)) return false
  const a = parts(start), b = parts(end)
  return a.day === 1 && a.year === b.year && a.month === b.month && b.day === lastDay(b.year, b.month)
}
function nextMonth(value: string) {
  const { year, month } = parts(value.length === 7 ? `${value}-01` : value)
  return month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 }
}
function shiftPeriod(start: string, end: string) {
  if (!isFullMonth(start, end)) return { start, end }
  const { year, month } = nextMonth(start)
  return { start: iso(year, month, 1), end: iso(year, month, lastDay(year, month)) }
}
function addDays(value: string, days: number) {
  const date = new Date(`${value}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}
function dayDiff(from: string, to: string) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000)
}

/** Does this invoice carry a monthly service period that "Nächste Rechnung" can move on? */
export function hasMonthlyPeriod(invoice: Invoice) {
  const timing = invoice.document_settings?.service_timing
  return timing?.mode === "month" && !!timing.month ||
    isFullMonth(invoice.service_period_start, invoice.service_period_end) ||
    invoice.items.some((item) => isFullMonth(item.service_period_start, item.service_period_end))
}

/**
 * Draft form for a copy: same customer, items, texts and settings. Invoice date
 * is today, attachments stay with the original. "next" moves whole-month
 * service periods on by one month; other periods stay as they were.
 */
export function copyForm(invoice: Invoice, today: string, mode: CopyMode): DraftForm {
  const form = draftForm(invoice)
  const oldIssue = invoice.issue_date
  form.issue_date = today
  form.document_ids = []
  if (form.terms_kind === "fixed" && form.terms_due && oldIssue && ISO.test(oldIssue)) {
    // Keep the same payment period length instead of an outdated fixed date.
    form.terms_due = addDays(today, Math.max(0, dayDiff(oldIssue, form.terms_due)))
  } else if (form.terms_kind === "fixed") form.terms_due = ""
  if (mode === "next") {
    const timing = form.document_settings.service_timing
    if (timing?.mode === "month" && timing.month && /^\d{4}-\d{2}$/.test(timing.month)) {
      const { year, month } = nextMonth(timing.month)
      form.document_settings = { ...form.document_settings, service_timing: { ...timing, month: `${year}-${String(month).padStart(2, "0")}` } }
    }
    if (form.service_period_start && form.service_period_end) {
      const shifted = shiftPeriod(form.service_period_start, form.service_period_end)
      form.service_period_start = shifted.start
      form.service_period_end = shifted.end
    }
    form.items = form.items.map((item) => {
      if (!item.service_period_start || !item.service_period_end) return item
      const shifted = shiftPeriod(item.service_period_start, item.service_period_end)
      return { ...item, service_period_start: shifted.start, service_period_end: shifted.end }
    })
  }
  form.items = form.items.map((item) => ({ ...item, key: crypto.randomUUID() }))
  return form
}

/**
 * Request body for one copy. The caller keeps it with its key until the draft
 * is confirmed or clearly rejected, so a retry after an unclear outcome sends
 * the same key and body and the API returns the same draft.
 */
export function copyRequest(invoice: Invoice, today: string, mode: CopyMode, idempotencyKey: string) {
  if (invoice.document_type !== "invoice") throw new Error("Nur Rechnungen lassen sich so kopieren.")
  return { ...draftPayload(copyForm(invoice, today, mode)), document_type: "invoice" as const, idempotency_key: idempotencyKey }
}
export type CopyRequest = ReturnType<typeof copyRequest>

/** Creates the copy as a new draft via POST /v1/invoices and returns the confirmed draft. */
export async function createInvoiceCopy(body: CopyRequest, owner: InvoiceOwner): Promise<Invoice> {
  await currentInvoiceOwner(owner.userId, owner)
  const saved = await invoiceRequest<Invoice>("/v1/invoices", { method: "POST", body })
  await currentInvoiceOwner(owner.userId, owner)
  if (typeof saved?.id !== "string" || !saved.id || saved.status !== "draft")
    throw new Error("Der neue Entwurf konnte nicht bestätigt werden. Prüfe die Liste, bevor du es erneut versuchst.")
  return saved
}

function minorToDecimal(value: number) {
  const negative = value < 0
  const abs = BigInt(Math.abs(value))
  const whole = abs / BigInt(10000)
  const fraction = String(abs % BigInt(10000)).padStart(4, "0").replace(/0+$/, "")
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`
}

export class TemplateFromInvoiceError extends Error {}

/** Template payload from an invoice. Throws when the template model cannot hold the invoice. */
export function templateFromInvoice(invoice: Invoice) {
  if (!invoice.contact_id) throw new TemplateFromInvoiceError("Vorlagen brauchen einen gespeicherten Kontakt. Diese Rechnung hat keinen.")
  if (invoice.items.some((item) => item.discount)) throw new TemplateFromInvoiceError("Positionsrabatte kann eine Vorlage nicht übernehmen.")
  const monthly = hasMonthlyPeriod(invoice)
  const items: TemplateItemPayload[] = invoice.items.map((item) => {
    if (item.net_price == null || item.quantity == null || item.tax_rate == null)
      throw new TemplateFromInvoiceError("Jede Position braucht Menge, Preis und Steuersatz.")
    return {
      ...(item.name ? { name: item.name } : {}),
      description: item.description ?? "",
      quantity: String(Number(item.quantity)),
      unit: item.unit ?? "",
      net_price_eur: minorToDecimal(item.net_price),
      tax_rate: String(Number(item.tax_rate)),
      ...(item.tax_exemption_reason ? { tax_exemption_reason: item.tax_exemption_reason } : {}),
      service_period: monthly ? { kind: "month", offset: 0 } : { kind: "explicit" },
    }
  })
  const terms = invoice.payment_terms
  let payment_terms: TemplatePaymentPayload
  if (terms?.kind === "relative" && terms.days != null) payment_terms = { kind: "relative", anchor: "issue_date", days: terms.days }
  else if (terms?.kind === "fixed" && terms.due_date && invoice.issue_date)
    payment_terms = { kind: "relative", anchor: "issue_date", days: Math.max(0, dayDiff(invoice.issue_date, terms.due_date)) }
  else if (terms?.text?.trim()) payment_terms = { kind: "custom", text: terms.text.trim() }
  else throw new TemplateFromInvoiceError("Ohne Zahlungsziel lässt sich keine Vorlage speichern.")
  const first = invoice.items[0]
  const name = [buyerName(invoice), first?.name || first?.description].filter(Boolean).join(", ").slice(0, 120)
  return { name: name || `Vorlage aus ${invoice.number ?? "Rechnung"}`, contact_id: invoice.contact_id, notes: invoice.notes ?? "", items, payment_terms }
}

/** Same rule as copyRequest: keep key and body together until the outcome is clear. */
export function templateRequest(invoice: Invoice, idempotencyKey: string) {
  return { ...templateFromInvoice(invoice), idempotency_key: idempotencyKey }
}
export type TemplateRequest = ReturnType<typeof templateRequest>

export async function saveInvoiceAsTemplate(body: TemplateRequest, owner: InvoiceOwner): Promise<InvoiceTemplate> {
  return createTemplate(body, owner)
}

/**
 * Open copy and template actions, one slot per source invoice and action.
 * A slot holds key and body from the first attempt until the result is
 * confirmed or clearly rejected (4xx). After an unclear outcome the next
 * click sends the same key and body, and the API returns the same record.
 */
export type PendingCopies = Map<string, CopyRequest | TemplateRequest>

async function once<T, B extends CopyRequest | TemplateRequest>(pending: PendingCopies, slot: string, build: () => B, send: (body: B) => Promise<T>): Promise<T> {
  const body = (pending.get(slot) as B | undefined) ?? build()
  pending.set(slot, body)
  try {
    const saved = await send(body)
    pending.delete(slot)
    return saved
  } catch (cause) {
    if (clearlyRejected(cause)) pending.delete(slot)
    throw cause
  }
}
export function copyOnce(pending: PendingCopies, invoice: Invoice, today: string, mode: CopyMode, owner: InvoiceOwner) {
  return once(pending, `${invoice.id}:${mode}`, () => copyRequest(invoice, today, mode, crypto.randomUUID()), (body) => createInvoiceCopy(body, owner))
}
export function templateOnce(pending: PendingCopies, invoice: Invoice, owner: InvoiceOwner) {
  return once(pending, `${invoice.id}:template`, () => templateRequest(invoice, crypto.randomUUID()), (body) => saveInvoiceAsTemplate(body, owner))
}

/** Toast text for a failed copy or template action. */
export function copyFailure(cause: unknown, kind: "draft" | "template") {
  if (cause instanceof TemplateFromInvoiceError) return { title: "Keine Vorlage gespeichert", description: cause.message }
  if (!clearlyRejected(cause)) return {
    title: "Ergebnis unklar",
    description: kind === "draft" ? "Erneut versuchen legt keinen zweiten Entwurf an." : "Erneut versuchen legt keine zweite Vorlage an.",
  }
  return kind === "draft"
    ? { title: "Kein Entwurf angelegt", description: invoiceError(cause) }
    : { title: "Keine Vorlage gespeichert", description: templateError(cause) }
}

/** Unpaid issued invoice: PUT status cancelled. The server writes the cancellation invoice. */
export async function cancelInvoice(invoice: Invoice, reason: string, owner: InvoiceOwner): Promise<Invoice> {
  await currentInvoiceOwner(owner.userId, owner)
  const saved = await invoiceRequest<Invoice>(`/v1/invoices/${encodeURIComponent(invoice.id)}`, {
    method: "PUT", body: { status: "cancelled", cancel_reason: reason.trim() },
  })
  await currentInvoiceOwner(owner.userId, owner)
  if (saved?.id !== invoice.id || saved.status !== "cancelled")
    throw new Error("Die Stornierung wurde nicht bestätigt. Lade die Rechnung neu, bevor du es erneut versuchst.")
  return saved
}

export type CorrectionEvidence = { id: string; label: string }

/** Originals that can document the repayment agreement (Belege). */
export async function loadCorrectionEvidence(signal: AbortSignal): Promise<CorrectionEvidence[]> {
  const rows = await invoiceRequest<unknown>("/v1/documents", { signal })
  const list = Array.isArray(rows) ? rows : Array.isArray((rows as { data?: unknown })?.data) ? (rows as { data: unknown[] }).data : []
  return list.flatMap((row) => {
    const doc = row as { id?: unknown; filename?: unknown; original_filename?: unknown; title?: unknown; number?: unknown }
    if (typeof doc.id !== "string") return []
    const label = [doc.number, doc.title, doc.original_filename ?? doc.filename].find((value) => typeof value === "string" && value.trim())
    return [{ id: doc.id, label: String(label ?? "Beleg") }]
  })
}

async function pendingVatAccount(signal: AbortSignal) {
  const rows = await invoiceRequest<unknown>("/v1/skr?framework=04", { signal })
  const list = Array.isArray(rows) ? rows : Array.isArray((rows as { data?: unknown })?.data) ? (rows as { data: unknown[] }).data : []
  const account = list.find((row) => (row as { number?: unknown }).number === "1300") as { id?: string } | undefined
  if (!account?.id) throw new Error("Das Konto 1300 fehlt im Kontenrahmen. Ohne dieses Konto ist keine Stornierung einer bezahlten Rechnung möglich.")
  return account.id
}

/**
 * Paid or partly paid invoice: agreed full cancellation with evidence. No refund is booked here.
 * `idempotencyKey` stays the same for one dialog opening: after a lost answer the
 * same request returns the confirmed correction instead of writing a second one.
 */
export async function correctPaidInvoice(invoice: Invoice, input: { issue_date: string; reason: string; document_id: string }, owner: InvoiceOwner, idempotencyKey: string): Promise<void> {
  const signal = AbortSignal.timeout(20000)
  await currentInvoiceOwner(owner.userId, owner)
  const vat_pending_account_id = await pendingVatAccount(signal)
  await invoiceRequest<unknown>(`/v1/invoices/${encodeURIComponent(invoice.id)}/correction`, {
    method: "POST",
    body: { issue_date: input.issue_date, legal_ground: "agreed_repayment", reason: input.reason.trim(), document_id: input.document_id, vat_pending_account_id, idempotency_key: idempotencyKey },
  })
  const saved = await invoiceRequest<Invoice>(`/v1/invoices/${encodeURIComponent(invoice.id)}`)
  await currentInvoiceOwner(owner.userId, owner)
  if (saved.status !== "cancelled") throw new Error("Die Stornierung wurde nicht bestätigt. Lade die Rechnung neu.")
}

const cancelMessages: Record<string, string> = {
  eu_reverse_charge_correction_unsupported: "Storno und Gutschrift einer EU-Reverse-Charge-Rechnung sind noch nicht freigegeben, weil Kz 21 und ZM dafür eine eigene Korrekturregel brauchen.",
  paid_cancellation_requires_refund: "Zu dieser Rechnung gibt es schon eine Zahlung. Wähle dafür den Vertrag über die Rückzahlung aus.",
  period_locked: "Der heutige Monat ist gesperrt. Storniert wird immer mit dem heutigen Datum.",
  legacy_invoice_requires_review: "Diese ältere Rechnung hat keine passenden Buchungen. Sie lässt sich hier nicht stornieren.",
  invoice_original_missing: "Das Original dieser Rechnung fehlt. Ohne Original entsteht keine Stornorechnung.",
  monthly_service_invoice: "Rechnungen zu Monatsleistungen lassen sich hier nicht stornieren.",
  invoice_not_correctable: "Diese Rechnung lässt sich in ihrem Status nicht stornieren.",
  invalid_correction_date: "Das Datum darf nicht vor der Rechnung, vor einer Zahlung oder nach heute liegen.",
  refund_evidence_not_found: "Der gewählte Beleg wurde nicht gefunden.",
  refund_evidence_required: "Der gewählte Beleg hat keine Originaldatei.",
  invoice_payment_reconciliation_required: "Die Zahlungen passen nicht zu den Rechnungsbeträgen. Prüfe zuerst die Zuordnung in den Umsätzen.",
  cancel_reason_requires_cancel: "Eine Begründung gehört nur zu einer Stornierung.",
  idempotency_conflict: "Diese Stornierung wurde mit anderen Angaben schon gesendet. Lade die Rechnung neu und prüfe ihren Status.",
}
export function cancelError(cause: unknown) {
  if (cause instanceof InvoiceApiError) return cancelMessages[cause.code] ?? (cause.status === 403 ? "Dir fehlt die Berechtigung zum Stornieren." : `Nicht storniert (${cause.status}).`)
  return cause instanceof Error ? cause.message : "Nicht storniert."
}
