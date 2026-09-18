import { invoiceError } from "@/lib/invoice-api"
import type { Invoice, InvoiceStatus } from "@/lib/invoices"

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
  description: string
  quantity: string
  unit: string
  net_price_eur: string
  tax_rate: string
}

export type QuoteInput = {
  contact_id: string | null
  issue_date: string | null
  valid_until: string | null
  notes: string
  items: QuoteItemInput[]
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
      return "Dieses Angebot kann nicht mehr umgewandelt werden. Umwandelbar sind Entwürfe sowie versandte und angenommene Angebote."
    case "invalid_status_transition":
      return "Dieser Statuswechsel ist für Angebote nicht zulässig."
    case "use_invoice_action":
      return "Dieser Vorgang steht für Angebote nicht zur Verfügung."
    case "invoice_locked":
      return "Nur Angebotsentwürfe können bearbeitet werden."
    case "status_update_must_be_separate":
      return "Statuswechsel werden einzeln gespeichert. Bitte zuerst die Inhalte sichern."
    case "missing_seller":
      return "Keine eigene Firma gefunden. Bitte lege zuerst unter Unternehmensdaten eine eigene Firma an."
    case "missing_snapshot":
      return "Kunden- oder Firmendaten fehlen. Bitte wähle einen Kunden aus."
    case "invalid_item_description":
      return "Jede Position braucht eine Beschreibung."
    case "invalid_quantity":
      return "Bitte die Mengen prüfen: positive Zahlen mit höchstens vier Nachkommastellen."
    case "invalid_invoice_item":
      return "Eine Position ist ungültig. Prüfe Menge, Nettopreis und Steuersatz (zulässig: 0 %, 7 %, 19 %)."
    case "too_many_invoice_items":
      return "Ein Angebot kann höchstens 200 Positionen enthalten."
    case "workflow_delete_blocked":
      return reason
        ? `Das Angebot kann nicht gelöscht werden (Grund: ${reason}). Nur Entwürfe, die nie versandt wurden, lassen sich löschen.`
        : "Das Angebot kann nicht gelöscht werden. Nur Entwürfe, die nie versandt wurden, lassen sich löschen."
    case "command_result_deleted":
      return "Die zugehörige Rechnung wurde bereits entfernt. Das Angebot bleibt lesbar."
    case "idempotency_conflict":
      return "Dieser Auftrag wurde bereits mit anderem Inhalt gespeichert. Bitte den aktuellen Stand prüfen."
    default:
      return status === 409
        ? "Der Stand hat sich geändert. Bitte die aktuelle Version laden, statt alte Angaben zu überschreiben."
        : status === 422
          ? "Bitte prüfe die markierten Pflichtangaben."
          : `Die Anfrage wurde abgelehnt (${status}, ${code}).`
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
  const response = await fetch(path, {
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

function quotePayload(input: QuoteInput) {
  return {
    contact_id: input.contact_id,
    issue_date: input.issue_date,
    valid_until: input.valid_until,
    notes: input.notes,
    items: input.items.map((item) => ({
      description: item.description,
      quantity: item.quantity,
      unit: item.unit,
      net_price_eur: item.net_price_eur,
      tax_rate: item.tax_rate,
    })),
  }
}

export async function createQuote(input: QuoteInput): Promise<Quote> {
  const quote = await quoteFetch<unknown>("/v1/quotes", {
    method: "POST",
    body: quotePayload(input),
  })
  assertQuote(quote)
  return quote
}

export async function updateQuote(
  id: string,
  input: QuoteInput,
): Promise<Quote> {
  const quote = await quoteFetch<unknown>(
    `/v1/quotes/${encodeURIComponent(id)}`,
    { method: "PUT", body: quotePayload(input) },
  )
  assertQuote(quote)
  return quote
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
