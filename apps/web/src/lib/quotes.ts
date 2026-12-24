import { apiFetch } from "./changes"
import { invoiceError } from "@/lib/invoice-api"
import {
  blankItem,
  changeTaxRegime,
  discountPayload,
  draftForm,
  isIsoDate,
  parseMinor,
  type Discount,
  type DraftForm,
  type FieldIssue,
  type Invoice,
  type InvoiceStatus,
  type ItemForm,
  type PaymentTerms,
} from "@/lib/invoices"
import { removalBlockReason } from "@/lib/removal-api"

export type Quote = Invoice
export type QuoteStatus = Extract<
  InvoiceStatus,
  "draft" | "sent" | "accepted" | "declined" | "expired"
>
export type ConvertedInvoice = Invoice & { source_quote_id?: string | null }

const convertible: QuoteStatus[] = ["draft", "sent", "accepted"]

export function isConvertible(status: QuoteStatus): boolean {
  return convertible.includes(status)
}

export type QuoteItemInput = {
  article_id?: string | null
  name: string
  discount: Discount | null
  description: string
  quantity: string
  unit: string
  net_price_eur: string
  tax_rate: string
  service_period_start?: string | null
  service_period_end?: string | null
}

/** The part of document_settings a quote carries (texts and discount). */
export type QuoteSettings = {
  subject?: string
  header_text?: string
  footer_text?: string
  discount?: Discount
}

export type QuoteInput = {
  contact_id: string | null
  issue_date: string | null
  valid_until: string | null
  delivery_date?: string | null
  notes: string
  payment_terms?: PaymentTerms | null
  document_settings: QuoteSettings | null
  items: QuoteItemInput[]
}

/** Editor state: the shared invoice form model plus the quote-only validity date. */
export type QuoteForm = DraftForm & { valid_until: string }

/**
 * Older quote items have no title: their first non-empty description line
 * served as "Leistung". The editor shows that line as the title again, so the
 * next save stores title and description separately. Blank lines before the
 * title are dropped; the rest of the description stays as written.
 */
function legacyQuoteItem(name: string, description: string): { name: string; description: string } {
  if (name.trim() || !description.trim()) return { name, description }
  const lines = description.split("\n")
  const index = lines.findIndex((line) => line.trim())
  return { name: lines[index].trim(), description: lines.slice(index + 1).join("\n") }
}

/** "1.0000" → "1", "100,0000" → "100,00" (keep = minimum decimals). */
function trimDecimals(value: string, keep: number): string {
  const match = /^(\d+)[.,](\d+)$/.exec(value)
  if (!match) return value
  let fraction = match[2].replace(/0+$/, "")
  if (fraction && fraction.length < keep) fraction = fraction.padEnd(keep, "0")
  if (!fraction && keep > 0) fraction = "".padEnd(keep, "0")
  return fraction ? `${match[1]},${fraction}` : match[1]
}

/** Minor units (SCALE=4) as API euro text, e.g. 199900 → "19.99". */
function euroText(minor: bigint): string {
  const scale = BigInt(10000)
  const fraction = String(minor % scale).padStart(4, "0").replace(/0+$/, "")
  return fraction ? `${minor / scale}.${fraction}` : String(minor / scale)
}

export function quoteForm(quote: Quote | undefined, today: string, smallBusiness = false): QuoteForm {
  if (!quote) {
    // Same visible suggestions as a new invoice: today, 14 days, one item.
    return { ...(smallBusiness ? changeTaxRegime(draftForm(), "small_business") : draftForm()), issue_date: today, valid_until: "" }
  }
  const form = draftForm(quote)
  const items = form.items.map((item) => ({
    ...item,
    ...legacyQuoteItem(item.name ?? "", item.description),
    quantity: trimDecimals(item.quantity, 0),
    price: trimDecimals(item.price, 2),
  }))
  return {
    ...form,
    valid_until: quote.valid_until ?? "",
    items: items.length ? items : [blankItem()],
  }
}

function quoteItem(item: ItemForm, path: string, issues: FieldIssue[]): QuoteItemInput | null {
  const before = issues.length
  const name = (item.name ?? "").trim()
  // Keep blank lines inside the description; only a blank-only text is empty.
  const description = item.description.trim() ? item.description : ""
  if (!name) issues.push({ path: `${path}.name`, message: "Leistung angeben." })
  else if (name.length > 300)
    issues.push({ path: `${path}.name`, message: "Leistung mit höchstens 300 Zeichen angeben." })
  if (description.length > 2000)
    issues.push({ path: `${path}.description`, message: "Beschreibung mit höchstens 2.000 Zeichen angeben." })
  const quantity = item.quantity.trim()
  const amount = Number(quantity.replace(",", "."))
  if (!/^\+?(\d+([.,]\d{1,4})?|[.,]\d{1,4})$/.test(quantity) || amount <= 0 || amount > 99999999)
    issues.push({ path: `${path}.quantity`, message: "Menge als positive Zahl mit höchstens vier Nachkommastellen angeben." })
  const unit = item.unit.trim()
  if (unit.length > 32) issues.push({ path: `${path}.unit`, message: "Einheit mit höchstens 32 Zeichen angeben." })
  let price = ""
  if (item.price_error) issues.push({ path: `${path}.net_price`, message: item.price_error })
  else {
    try {
      price = euroText(parseMinor(item.price))
    } catch {
      issues.push({ path: `${path}.net_price`, message: "Preis netto als Eurobetrag angeben, z. B. 19,99." })
    }
  }
  if (!["19", "7", "0"].includes(item.tax_rate))
    issues.push({ path: `${path}.tax_rate`, message: "Steuersatz wählen." })
  const discount = item.discount ? discountPayload(item.discount, `${path}.discount`, issues) : null
  const start = item.service_period_start
  const end = item.service_period_end
  if ((start || end) && (!isIsoDate(start) || !isIsoDate(end) || start > end))
    issues.push({ path: `${path}.service_period_start`, message: "Leistung von und bis als gültigen Zeitraum angeben." })
  if (issues.length > before) return null
  return {
    ...(item.article_id ? { article_id: item.article_id } : {}),
    name,
    discount,
    description,
    quantity,
    unit: unit || "Stk",
    net_price_eur: price,
    tax_rate: item.tax_rate,
    ...(start ? { service_period_start: start, service_period_end: end } : {}),
  }
}

function quoteTerms(form: QuoteForm, issues: FieldIssue[]): PaymentTerms | null {
  const text = form.terms_text.trim()
  if (form.terms_kind === "relative") {
    const days = form.terms_days.trim()
    if (!/^\d+$/.test(days) || Number(days) > 3650) {
      issues.push({ path: "payment_terms.days", message: "Ganze Tage zwischen 0 und 3650 angeben." })
      return null
    }
    return { kind: "relative", anchor: "issue_date", days: Number(days), ...(text ? { text } : {}) }
  }
  if (form.terms_kind === "fixed") {
    if (!isIsoDate(form.terms_due)) {
      issues.push({ path: "payment_terms.due_date", message: "Fälligkeitsdatum angeben." })
      return null
    }
    return { kind: "fixed", due_date: form.terms_due, ...(text ? { text } : {}) }
  }
  if (form.terms_kind === "custom") {
    if (!text) issues.push({ path: "payment_terms.text", message: "Beschreibe die Vereinbarung." })
    if (form.terms_due && !isIsoDate(form.terms_due))
      issues.push({ path: "payment_terms.due_date", message: "Fälligkeitsdatum als gültiges Datum angeben." })
    if (!text || (form.terms_due && !isIsoDate(form.terms_due))) return null
    return { kind: "custom", text, ...(form.terms_due ? { due_date: form.terms_due } : {}) }
  }
  return null
}

const quoteDates = [
  ["issue_date", "Angebotsdatum"],
  ["valid_until", "Gültig bis"],
  ["delivery_date", "Leistungsdatum"],
] as const

const quoteTexts = [
  ["subject", 300, "Betreff"],
  ["header_text", 10000, "Einleitung"],
  ["footer_text", 10000, "Schlusstext"],
] as const

function quoteSettings(form: QuoteForm, issues: FieldIssue[]): QuoteSettings | null {
  const source = form.document_settings ?? {}
  const settings: QuoteSettings = {}
  for (const [key, max, label] of quoteTexts) {
    const text = (source[key] ?? "").trim()
    if (text.length > max)
      issues.push({ path: `document_settings.${key}`, message: `${label} mit höchstens ${max.toLocaleString("de-DE")} Zeichen angeben.` })
    else if (text) settings[key] = text
  }
  const discount = source.discount
    ? discountPayload(source.discount, "document_settings.discount", issues)
    : null
  if (discount) settings.discount = discount
  return Object.keys(settings).length ? settings : null
}

/** Validates the shared form and maps it onto the quote API. */
export function quoteInputFromForm(
  form: QuoteForm,
): { input: QuoteInput | null; issues: FieldIssue[] } {
  const issues: FieldIssue[] = []
  for (const [key, label] of quoteDates) {
    const value = form[key]
    if (value && !isIsoDate(value))
      issues.push({ path: key, message: `${label} als gültiges Datum angeben.` })
  }
  if (form.items.length === 0)
    issues.push({ path: "items", message: "Erfasse mindestens eine Position." })
  const items = form.items.map((item, index) => quoteItem(item, `items.${index}`, issues))
  const payment_terms = quoteTerms(form, issues)
  const document_settings = quoteSettings(form, issues)
  if (issues.length) return { input: null, issues }
  return {
    input: {
      contact_id: form.contact_id || null,
      issue_date: form.issue_date || null,
      valid_until: form.valid_until || null,
      delivery_date: form.delivery_date || null,
      notes: form.notes,
      payment_terms,
      document_settings,
      items: items.filter((item): item is QuoteItemInput => item !== null),
    },
    issues,
  }
}

/** Names of the fields whose saved value differs from what was sent. */
export function quoteReadbackIssues(saved: Quote, input: QuoteInput): string[] {
  const differs: string[] = []
  if ((saved.contact_id ?? null) !== input.contact_id) differs.push("Kunde")
  if ((saved.issue_date ?? null) !== input.issue_date) differs.push("Angebotsdatum")
  if ((saved.valid_until ?? null) !== input.valid_until) differs.push("Gültig bis")
  if ((saved.delivery_date ?? null) !== (input.delivery_date ?? null)) differs.push("Leistungsdatum")
  if ((saved.notes ?? "") !== input.notes) differs.push("Zusatztext")
  const settings = saved.document_settings ?? {}
  const sent = input.document_settings ?? {}
  for (const [key, , label] of quoteTexts)
    if ((settings[key] ?? "") !== (sent[key] ?? "")) differs.push(label)
  if (!sameDiscount(settings.discount, sent.discount)) differs.push("Gesamtrabatt")
  const items =
    saved.items.length !== input.items.length ||
    saved.items.some((item, index) => {
      const sent = input.items[index]
      return (
        (item.name ?? "") !== sent.name ||
        item.description !== sent.description ||
        !sameDiscount(item.discount, sent.discount) ||
        String(item.net_price) !== String(parseMinor(sent.net_price_eur)) ||
        Number(item.quantity) !== Number(sent.quantity.replace(",", ".")) ||
        Number(item.tax_rate) !== Number(sent.tax_rate) ||
        (item.service_period_start ?? "") !== (sent.service_period_start ?? "") ||
        (item.service_period_end ?? "") !== (sent.service_period_end ?? "")
      )
    })
  if (items) differs.push("Positionen")
  return differs
}

function sameDiscount(left?: Discount | null, right?: Discount | null): boolean {
  if (!left || !right) return !left && !right
  return left.kind === right.kind && Number(left.value) === Number(right.value)
}

export class QuoteApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    public reason: string | null,
  ) {
    super(messageForQuoteError(status, code, reason))
    this.name = "QuoteApiError"
  }
}

function messageForQuoteError(
  status: number,
  code: string,
  reason: string | null,
): string {
  if (status === 401)
    return "Deine Sitzung ist abgelaufen. Bitte melde dich erneut an."
  if (status === 403) return "Dir fehlt die Berechtigung für diesen Vorgang."
  if (status === 404) return "Dieses Angebot ist nicht mehr verfügbar."
  switch (code) {
    case "not_a_quote":
      return "Dieses Dokument ist kein Angebot und kann nicht in eine Rechnung umgewandelt werden."
    case "quote_not_convertible":
      return "Dieses Angebot kann nicht mehr umgewandelt werden. Umwandelbar sind Entwürfe sowie versendete und angenommene Angebote."
    case "invalid_status_transition":
      return "Dieser Statuswechsel ist für Angebote nicht zulässig."
    case "use_invoice_action":
      return "Dieser Vorgang steht für Angebote nicht zur Verfügung."
    case "invoice_locked":
      return "Nur Angebotsentwürfe können bearbeitet werden."
    case "status_update_must_be_separate":
      return "Statuswechsel werden einzeln gespeichert. Bitte zuerst die Inhalte sichern."
    case "missing_seller":
      return "Kein Firmenprofil gefunden. Lege es zuerst unter Einstellungen > Unternehmen an."
    case "missing_snapshot":
      return "Kunden- oder Firmendaten fehlen. Bitte wähle einen Kunden aus."
    case "invalid_item_description":
      return "Jede Position braucht eine Leistung."
    case "invalid_invoice_math":
      return "Ein Rabatt ist größer als der Betrag, von dem er abgeht. Prüf die Rabatte."
    case "invalid_quantity":
      return "Bitte die Mengen prüfen: positive Zahlen mit höchstens vier Nachkommastellen."
    case "invalid_invoice_item":
      return "Eine Position ist ungültig. Prüfe Menge, Preis netto und Steuersatz (zulässig: 0 %, 7 %, 19 %)."
    case "too_many_invoice_items":
      return "Ein Angebot kann höchstens 200 Positionen enthalten."
    case "workflow_delete_blocked":
      return (
        removalBlockReason({ id: "", delete_block_reason: reason, can_delete: false }) ??
        "Das Angebot kann nicht gelöscht werden. Nur Entwürfe, die nie versendet wurden, lassen sich löschen."
      )
    case "command_result_deleted":
      return "Das bei diesem Speichern angelegte Angebot wurde inzwischen gelöscht. Speichere erneut, um es neu anzulegen."
    case "idempotency_conflict":
      return "Dieser Auftrag wurde bereits mit anderem Inhalt gespeichert. Bitte den aktuellen Stand prüfen."
    case "draft_version_conflict":
      return "Das Angebot wurde inzwischen geändert. Neu laden, um die aktuelle Fassung zu sehen."
    default:
      return status === 409
        ? "Der Stand hat sich geändert. Bitte die aktuelle Version laden, statt alte Angaben zu überschreiben."
        : status === 422
          ? "Bitte prüfe die markierten Pflichtangaben."
          : `Die Anfrage wurde abgelehnt (Fehler ${status}).`
  }
}

export function quoteError(error: unknown): string {
  if (error instanceof QuoteApiError) return error.message
  return invoiceError(error)
}

async function quoteFetch<T>(
  path: string,
  init: {
    method?: "POST" | "PUT" | "DELETE"
    body?: unknown
    signal?: AbortSignal
  } = {},
): Promise<T> {
  const response = await apiFetch(path, {
    method: init.method ?? "GET",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal: init.signal ?? AbortSignal.timeout(15000),
    ...(init.body !== undefined
      ? {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(init.body),
        }
      : {}),
  })
  if (!response.ok) {
    const payload = (await response.json().catch(() => ({}))) as {
      error?: unknown
      delete_block_reason?: unknown
    }
    throw new QuoteApiError(
      response.status,
      typeof payload.error === "string" ? payload.error : "request_failed",
      typeof payload.delete_block_reason === "string"
        ? payload.delete_block_reason
        : null,
    )
  }
  return (await response.json()) as T
}

function assertQuote(value: unknown): asserts value is Quote {
  const quote = value as Quote | null
  if (
    !quote ||
    typeof quote.id !== "string" ||
    quote.document_type !== "quote" ||
    !Array.isArray(quote.items)
  )
    throw new Error("Die Angebotsdaten konnten nicht bestätigt werden.")
}

/** Request body for POST/PUT /v1/quotes and POST /v1/quotes/preview. */
export function quotePayload(input: QuoteInput) {
  return {
    contact_id: input.contact_id,
    issue_date: input.issue_date,
    valid_until: input.valid_until,
    ...(input.delivery_date !== undefined ? { delivery_date: input.delivery_date } : {}),
    notes: input.notes,
    ...(input.payment_terms !== undefined ? { payment_terms: input.payment_terms } : {}),
    document_settings: input.document_settings,
    items: input.items.map((item) => ({
      ...(item.article_id ? { article_id: item.article_id } : {}),
      name: item.name,
      discount: item.discount,
      description: item.description,
      quantity: item.quantity,
      unit: item.unit,
      net_price_eur: item.net_price_eur,
      tax_rate: item.tax_rate,
      ...(item.service_period_start || item.service_period_end
        ? {
            service_period_start: item.service_period_start ?? null,
            service_period_end: item.service_period_end ?? null,
          }
        : {}),
    })),
  }
}

export async function loadQuote(id: string): Promise<Quote> {
  const quote = await quoteFetch<unknown>(`/v1/quotes/${encodeURIComponent(id)}`)
  assertQuote(quote)
  return quote
}

/**
 * Creates a quote draft. The editor keeps one key per opening: repeating the
 * same body with the same key returns the same draft instead of a second one.
 */
export async function createQuote(input: QuoteInput, idempotencyKey: string): Promise<Quote> {
  const quote = await quoteFetch<unknown>("/v1/quotes", {
    method: "POST",
    body: { ...quotePayload(input), idempotency_key: idempotencyKey },
  })
  assertQuote(quote)
  if (String(quote.idempotency_key ?? "").toLowerCase() !== idempotencyKey.toLowerCase())
    throw new Error("Ob das Angebot angelegt wurde, ist nicht bestätigt.")
  return quote
}

/** Content edit of a quote draft based on the loaded draft_version. */
export async function updateQuote(
  id: string,
  input: QuoteInput,
  expectedVersion: number,
): Promise<Quote> {
  const quote = await quoteFetch<unknown>(
    `/v1/quotes/${encodeURIComponent(id)}`,
    { method: "PUT", body: { ...quotePayload(input), expected_version: expectedVersion } },
  )
  assertQuote(quote)
  if (quote.id !== id || quote.draft_version !== expectedVersion + 1)
    throw new Error("Ob das Angebot gespeichert wurde, ist nicht bestätigt.")
  return quote
}

/**
 * Settles an update whose answer was lost: re-read the quote. One version up
 * with the sent content means it landed; an unchanged version means it did
 * not, so the same update is sent once more. Anything else is a conflict.
 */
export async function confirmQuoteUpdate(
  id: string,
  input: QuoteInput,
  expectedVersion: number,
): Promise<Quote> {
  const current = await loadQuote(id)
  if (current.draft_version === expectedVersion + 1 && quoteReadbackIssues(current, input).length === 0)
    return current
  if (current.draft_version === expectedVersion) return updateQuote(id, input, expectedVersion)
  throw new QuoteApiError(409, "draft_version_conflict", null)
}

export async function setQuoteStatus(
  id: string,
  status: QuoteStatus,
): Promise<Quote> {
  const quote = await quoteFetch<unknown>(
    `/v1/quotes/${encodeURIComponent(id)}`,
    { method: "PUT", body: { status } },
  )
  assertQuote(quote)
  return quote
}

/**
 * Angebot in eine Rechnung überführen (POST /v1/quotes/:id/convert).
 * Idempotent: Ein bereits umgewandeltes Angebot liefert die vorhandene
 * Rechnung erneut zurück, statt einen Fehler zu melden.
 */
export async function convertQuote(id: string): Promise<ConvertedInvoice> {
  const invoice = await quoteFetch<ConvertedInvoice>(
    `/v1/quotes/${encodeURIComponent(id)}/convert`,
    { method: "POST" },
  )
  if (!invoice || typeof invoice.id !== "string")
    throw new Error(
      "Die Umwandlung wurde nicht bestätigt. Bitte den aktuellen Stand prüfen.",
    )
  return invoice
}
