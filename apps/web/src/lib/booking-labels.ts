// Human-readable labels for system bookings. Older system writers stored the
// posting kind plus a number as booking text ("invoice-payment 26R003"). The
// stored text stays unchanged (history); only the display is translated.

const SYSTEM_TEXT: Record<string, string> = {
  "invoice-revenue": "Erlös Rechnung",
  "invoice-vat": "Umsatzsteuer Rechnung",
  "invoice-payment": "Zahlungseingang Rechnung",
  "invoice-overpayment": "Überzahlung Rechnung",
  "invoice-refund": "Erstattung Rechnung",
  "invoice-refund-vat": "Umsatzsteuer Erstattung Rechnung",
  "invoice-vat-transfer": "Umsatzsteuer-Umbuchung Rechnung",
  "invoice-advance": "Anzahlung Rechnung",
  "invoice-advance-vat": "Umsatzsteuer Anzahlung Rechnung",
  "invoice-advance-settlement": "Anzahlungsverrechnung Rechnung",
  "manual-tax": "Steuerzeile",
}

const SYSTEM_PATTERN = /^([a-z]+(?:-[a-z]+)+)(?:\s+(.+))?$/

/** "invoice-payment 26R003" → "Zahlungseingang Rechnung 26R003"; other text unchanged. */
export function bookingText(notes: string | null | undefined): string {
  const text = notes?.trim() ?? ""
  const match = SYSTEM_PATTERN.exec(text)
  if (!match) return text
  const label = SYSTEM_TEXT[match[1]]
  if (!label) return text
  return match[2] ? `${label} ${match[2]}` : label
}

/** A generated receipt number ends in the full document id. Its first block is enough to tell receipts apart on screen. */
export function shortReceiptNumber(text: string): string {
  return text.replace(/(BELEG-\d{4}-\d{2}-\d{2}-[0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "$1")
}

/** Label for a posting kind (role) shown instead of a raw enum. */
export function postingKindLabel(kind: string | null | undefined): string {
  if (!kind) return ""
  if (kind === "manual") return "Manuelle Buchung"
  if (kind === "payment") return "Zahlung"
  if (kind === "bank") return "Umsatz"
  return SYSTEM_TEXT[kind] ?? kind
}
