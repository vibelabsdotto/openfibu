import type { RelatedIssue } from "@/lib/bookkeeping-api"
import type { TaxFields } from "@/lib/tax-model"
import { bookingText } from "@/lib/booking-labels"
import { EMPTY, formatAmount, formatDate, formatMinor } from "@/lib/format"

export type DocumentView = "data" | "preview" | "link"
export type DocumentLink = {
  type: "booking" | "invoice"
  id: string
  number: string
  date: string
  label: string
  booking_type?: string
}
export type DocumentRecord = {
  id: string
  kind: "document" | "bank_source"
  number: string
  date: string
  filename: string
  info: string
  bytes: number
  original_format: string | null
  content_sha256: string | null
  created_at: string
  updated_at: string
  links: DocumentLink[]
  archived?: boolean
  archived_at?: string | null
  can_delete: boolean
  delete_block_reason: string | null
  /** Gegenpartei laut Beleg (Lieferant oder Kunde), "" wenn nicht gesetzt. */
  counterparty: string
  /** Bruttobetrag laut Beleg in Minor-Units (SCALE=4), in `currency`. */
  total_amount: number | null
  /** Derselbe Betrag als Dezimalstring ("21.42"), ebenfalls in `currency`. */
  total_amount_eur: string | null
  /** ISO-4217, z. B. "EUR". */
  currency: string | null
  /** Other receipts that look like the same one. Only from single reads and writes. */
  duplicates?: RelatedIssue[]
}

/** Strukturierte Angaben, die beim Hochladen und im Drawer optional gesetzt werden. */
export type DocumentFields = {
  counterparty: string
  /** Normalisierter Dezimalstring mit zwei Nachkommastellen ("1234.56") oder null zum Leeren. */
  total_amount_eur: string | null
  currency: string | null
}
export const DOCUMENT_CURRENCIES = ["EUR", "USD", "GBP", "CHF"] as const
export const MAX_COUNTERPARTY_LENGTH = 200
export function isDocumentCurrency(value: unknown): value is string {
  return typeof value === "string" && /^[A-Z]{3}$/.test(value)
}

/**
 * Liest einen Betrag wie "1.234,56", "1234,5", "21.42" oder "21" in Cent.
 * "" ergibt null, Ungültiges undefined. Höchstens zwei Nachkommastellen.
 */
export function parseDocumentAmount(input: string): number | null | undefined {
  const value = input.trim().replace(/\s/g, "")
  if (!value) return null
  const negative = value.startsWith("-") || value.startsWith("−")
  const body = negative ? value.slice(1) : value
  let whole: string
  let fraction = ""
  if (body.includes(",")) {
    // Deutsches Format: Komma trennt die Nachkommastellen, Punkte gruppieren Tausender.
    const match = /^(\d{1,3}(?:\.\d{3})+|\d+),(\d{1,2})$/.exec(body)
    if (!match) return undefined
    whole = match[1].replace(/\./g, "")
    fraction = match[2]
  } else if (/^\d{1,3}(?:\.\d{3})+$/.test(body)) {
    whole = body.replace(/\./g, "")
  } else {
    const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(body)
    if (!match) return undefined
    whole = match[1]
    fraction = match[2] ?? ""
  }
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0") || "0")
  if (!Number.isSafeInteger(cents) || cents * 100 > Number.MAX_SAFE_INTEGER) return undefined
  return negative ? -cents : cents
}
/** Cent → "1234.56" für die API. */
export function documentAmountWire(cents: number | null): string | null {
  if (cents === null) return null
  const abs = Math.abs(cents)
  return `${cents < 0 ? "-" : ""}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`
}
/** Gespeicherter Betrag in Cent, aus total_amount oder total_amount_eur. Null ohne Betrag. */
export function documentAmountCents(doc: Pick<DocumentRecord, "total_amount" | "total_amount_eur">): number | null {
  if (typeof doc.total_amount === "number") return Math.round(doc.total_amount / 100)
  return doc.total_amount_eur ? parseDocumentAmount(doc.total_amount_eur) ?? null : null
}
/** Bruttobetrag in Minor-Units (SCALE=4) für Vergleiche, etwa die Betragsnähe in der Belegauswahl. */
export function documentAmountMinor(doc: Pick<DocumentRecord, "total_amount" | "total_amount_eur">): number | null {
  if (typeof doc.total_amount === "number") return doc.total_amount
  const cents = documentAmountCents(doc)
  return cents === null ? null : cents * 100
}
/** "21,42 €", "12,00 $" oder "–", wenn kein Betrag gesetzt ist. */
export function documentAmountLabel(doc: Pick<DocumentRecord, "total_amount" | "total_amount_eur" | "currency">): string {
  const currency = doc.currency ?? "EUR"
  if (typeof doc.total_amount === "number") return formatMinor(doc.total_amount, currency)
  return doc.total_amount_eur ? formatAmount(doc.total_amount_eur, currency) : EMPTY
}
/** Betrag für ein Eingabefeld: "1234,56" oder "". */
export function documentAmountInput(doc: Pick<DocumentRecord, "total_amount" | "total_amount_eur"> | undefined): string {
  const cents = doc ? documentAmountCents(doc) : null
  return cents === null ? "" : documentAmountWire(cents)!.replace(".", ",")
}
/** Titel für Listen und Auswahlen: Gegenpartei, sonst erste Zeile der Beschreibung, sonst Belegnummer. */
export function documentTitle(doc: Pick<DocumentRecord, "counterparty" | "info" | "number">): string {
  return doc.counterparty.trim() || firstLine(doc.info) || doc.number || "Beleg ohne Nummer"
}

export function documentDeletionReason(reason: string): string {
  switch (reason) {
    case "issued_invoice": return "Eine ausgestellte Rechnung braucht diesen Beleg. Er bleibt erhalten."
    case "final_use": return "Eine Zahlung, Abschreibung oder ein anderer abgeschlossener Vorgang braucht diesen Beleg. Er bleibt erhalten."
    case "retained_snapshot": return "Ein Abschluss oder eine abgegebene Meldung braucht diesen Beleg. Er bleibt erhalten."
    case "generated_draft": return "Eine Buchung, die die App aus einer Rechnung oder Anlage erzeugt hat, verwendet diesen Beleg. Korrigiere den Vorgang an der Rechnung oder Anlage."
    case "unverifiable_reference":
    case "foreign_tenant_reference": return "Die App kann nicht sicher prüfen, wo der Beleg noch verwendet wird. Löschen bleibt deshalb gesperrt."
    case "bank_source":
    case "document_bank_source":
      return "Das ist der Nachweis eines Bankimports und bleibt erhalten. Nimm bei Bedarf den Import unter Umsätze zurück."
    case "booking_posted":
    case "posted_booking":
      return "Eine festgeschriebene Buchung verwendet diesen Beleg. Er bleibt erhalten."
    case "booking_linked":
    case "document_in_use":
      return "Eine Buchung oder ein Umsatz verwendet diesen Beleg. Lösche zuerst den Buchungsentwurf, dann den Beleg."
    case "invoice_linked":
    case "invoice_attachment":
      return "Dieser Beleg hängt an einer Rechnung. Entferne ihn zuerst dort, solange die Rechnung ein Entwurf ist."
    case "retained_evidence":
      return "Eine Buchung, ein Umsatz oder eine Rechnung verwendet diesen Beleg als Nachweis. Löschen geht erst, wenn nichts mehr daran hängt, etwa nach dem Löschen eines verknüpften Entwurfs."
    case "protected_reference":
    case "document_protected":
    case "document_referenced":
      return "Ein anderer Vorgang verwendet diesen Beleg noch. Er bleibt erhalten."
    default:
      return "Löschen ist gerade nicht möglich. Öffne den Beleg neu und prüfe seine Verknüpfungen."
  }
}
export function documentDeleteBlockReason(doc: DocumentRecord): string | null {
  if (doc.archived) return "Archiviert. Original und Historie bleiben lesbar, ändern lässt sich nichts mehr."
  if (doc.delete_block_reason) return documentDeletionReason(doc.delete_block_reason)
  if (doc.can_delete !== true || doc.delete_block_reason !== null) return documentDeletionReason("unknown")
  return null
}
export type DocumentBooking = TaxFields & {
  id: string
  type: string
  booking_date: string
  document_number: string
  notes: string
  amount_eur: string
  currency: string
  lifecycle: "draft" | "posted" | "reversed"
  documents: { id: string }[]
}
export const DOCUMENT_ACCEPT = ".pdf,.png,.jpg,.jpeg,.xml,.txt,.zip"
export const MAX_DOCUMENT_UPLOAD_BYTES = 10 * 1024 * 1024
export function isDocumentId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
}
export function isDocumentDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value
}
export function documentDate(value: string): string {
  return isDocumentDate(value) ? formatDate(value) : EMPTY
}
/** Erste Zeile einer langen Notiz, für Listen und Auswahlen. Die volle Notiz steht im Drawer. */
export function firstLine(value: string | null | undefined): string {
  return (value ?? "").trim().split(/\r?\n/, 1)[0].trim()
}
export function documentLinkKind(link: DocumentLink): string {
  return link.type === "invoice" ? "Rechnung" : link.booking_type === "bank" ? "Umsatz" : "Buchung"
}
export function documentLinkTitle(link: DocumentLink): string {
  const text = link.type === "booking" ? bookingText(link.label) : link.label
  return (link.type === "booking" && ["Banktransaktion", "Umsatz", "Buchung"].includes(text) ? "" : text) || (link.number ? `${documentLinkKind(link)} ${link.number}` : documentLinkKind(link))
}
export function documentLinkHref(link: DocumentLink): string {
  const id = encodeURIComponent(link.id)
  return link.type === "invoice" ? `/invoices?invoice_id=${id}` : link.booking_type === "bank" ? `/transactions?id=${id}` : `/bookkeeping?booking=${id}`
}
export function documentSize(bytes: number): string {
  return new Intl.NumberFormat("de-DE", { maximumFractionDigits: 1 }).format(bytes / (bytes >= 1024 * 1024 ? 1024 * 1024 : 1024)) + (bytes >= 1024 * 1024 ? " MB" : " KB")
}
export function hasDocumentOriginal(doc: DocumentRecord): boolean {
  return !!doc.filename && doc.bytes > 0 && !!doc.content_sha256
}
/** Only an unlinked receipt with its original: everything else is linked, not booked twice. */
export function documentReadyToBook(doc: DocumentRecord): boolean {
  return !doc.archived && doc.kind === "document" && hasDocumentOriginal(doc) && !doc.links.length
}
export function documentFileIssue(file: File): string | null {
  if (!file.size || file.size > MAX_DOCUMENT_UPLOAD_BYTES) return "Bitte eine nicht leere Datei mit höchstens 10 MB auswählen."
  if (!/\.(pdf|png|jpe?g|xml|txt|zip)$/i.test(file.name)) return "Unterstützt werden PDF, PNG, JPEG, XML, Text und ZIP."
  if (file.name.length > 255 || /[\x00-\x1f\x7f/\\]/.test(file.name)) return "Bitte einen Dateinamen ohne Steuerzeichen oder Schrägstriche verwenden."
  return null
}
export function bookingLabel(booking: DocumentBooking): string {
  return firstLine(bookingText(booking.notes)) || booking.document_number || (booking.type === "bank" ? "Umsatz" : "Buchung")
}
export function bookingAmount(booking: DocumentBooking): string {
  return formatAmount(booking.amount_eur, booking.currency)
}
