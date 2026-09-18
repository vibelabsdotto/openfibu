import type { TaxFields } from "@/lib/tax-model"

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
}

export function documentDeletionReason(reason: string): string {
  switch (reason) {
    case "issued_invoice": return "Eine bereits ausgestellte Rechnung benötigt diesen Nachweis. Die aktive Entfernung ist gesperrt."
    case "final_use": return "Eine endgültige Verwendung, etwa eine Zahlung oder Abschreibung, schützt diesen Nachweis."
    case "retained_snapshot": return "Eine archivierte Abschluss- oder Abgabeakte benötigt diesen Originalnachweis weiterhin."
    case "unverifiable_reference":
    case "foreign_tenant_reference": return "Eine abhängige Verwendung kann nicht sicher geprüft werden. Die Entfernung bleibt gesperrt."
    case "bank_source":
    case "document_bank_source":
      return "Bankimport-Nachweise bleiben als Originalnachweis erhalten und können hier nicht gelöscht werden."
    case "booking_posted":
    case "posted_booking":
    case "booking_linked":
      return "Eine geschützte Buchung oder Bankverwendung benötigt diesen Beleg weiterhin. Die aktive Entfernung ist gesperrt."
    case "invoice_linked":
    case "invoice_attachment":
      return "Dieser Nachweis wird für eine Rechnung verwendet und kann nicht gelöscht werden."
    case "document_in_use":
      return "Dieser Beleg wird bereits von einer Buchung, Banktransaktion oder Rechnung verwendet und kann nicht gelöscht werden."
    case "protected_reference":
    case "retained_evidence":
      return "Dieser Beleg ist als verwendeter oder archivierter Nachweis geschützt und kann nicht gelöscht werden."
    case "document_protected":
    case "document_referenced":
      return "Dieser Beleg ist durch eine weitere Verwendung geschützt und kann nicht gelöscht werden."
    default:
      return "Die Löschfreigabe konnte nicht bestätigt werden. Bitte den Beleg neu öffnen."
  }
}
export function documentDeleteBlockReason(doc: DocumentRecord): string | null {
  if (doc.archived) return "Archiviert. Original und Historie bleiben schreibgeschützt zugänglich."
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
  return isDocumentDate(value) ? new Intl.DateTimeFormat("de-DE", { timeZone: "UTC", day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(value)) : "Ohne Datum"
}
export function documentSize(bytes: number): string {
  return new Intl.NumberFormat("de-DE", { maximumFractionDigits: 1 }).format(bytes / (bytes >= 1024 * 1024 ? 1024 * 1024 : 1024)) + (bytes >= 1024 * 1024 ? " MB" : " KB")
}
export function hasDocumentOriginal(doc: DocumentRecord): boolean {
  return !!doc.filename && doc.bytes > 0 && !!doc.content_sha256
}
export function documentFileIssue(file: File): string | null {
  if (!file.size || file.size > MAX_DOCUMENT_UPLOAD_BYTES) return "Bitte eine nicht leere Datei mit höchstens 10 MB auswählen."
  if (!/\.(pdf|png|jpe?g|xml|txt|zip)$/i.test(file.name)) return "Unterstützt werden PDF, PNG, JPEG, XML, Text und ZIP."
  if (file.name.length > 255 || /[\x00-\x1f\x7f/\\]/.test(file.name)) return "Bitte einen Dateinamen ohne Steuerzeichen oder Schrägstriche verwenden."
  return null
}
export function bookingLabel(booking: DocumentBooking): string {
  return booking.notes || booking.document_number || (booking.type === "bank" ? "Kontobewegung" : "Buchung")
}
export function bookingAmount(booking: DocumentBooking): string {
  const value = Number(booking.amount_eur)
  return Number.isFinite(value) && /^[A-Z]{3}$/.test(booking.currency)
    ? new Intl.NumberFormat("de-DE", { style: "currency", currency: booking.currency }).format(value)
    : `${booking.amount_eur} ${booking.currency}`
}
