import { allocationLabels, transactionReceipts, type BankTransactionRow } from "@/lib/bank-transactions"

/** Anzeige des Server-Lesemodells. Keine eigene Betrags-/Steuerberechnung. */
export function bankingAllocationDetails(value: unknown): { ledger: number; reservedTax: number; evidence: string | null } | null {
  if (!value || typeof value !== "object") return null
  const row = value as Record<string, unknown>
  if (typeof row.ledger_allocated !== "number" || !Number.isSafeInteger(row.ledger_allocated) ||
    typeof row.reserved_tax !== "number" || !Number.isSafeInteger(row.reserved_tax)) return null
  return {
    ledger: row.ledger_allocated,
    reservedTax: row.reserved_tax,
    evidence: typeof row.source_evidence_status === "string" ? row.source_evidence_status : null,
  }
}

export function bankingAllocationLabel(row: BankTransactionRow): string {
  const detail = bankingAllocationDetails(row)
  if (row.allocation_valid === true && row.remainder === 0 && detail?.reservedTax && row.allocation_status !== "complete") {
    return "Vollständig zugeordnet"
  }
  return allocationLabels[row.allocation_status]
}

/** Server-Belegstatus; ältere Antworten ohne `has_documents` fallen auf die gelieferten Listen zurück. */
export function bankingHasDocuments(row: BankTransactionRow): boolean {
  return typeof row.has_documents === "boolean" ? row.has_documents : transactionReceipts(row).length > 0
}

export type BankingStatusKind = "open" | "missing_document" | "until_close" | "posted"

/**
 * Ein Status je Umsatz, abgeleitet aus Zuordnung, Belegstatus und Journalstand
 * des Servers. Festgeschrieben wird nur über den Monatsabschluss.
 */
export function bankingStatus(row: BankTransactionRow): { kind: BankingStatusKind; label: string; done: boolean } {
  if (row.journal_status === "posted") return { kind: "posted", label: "Festgeschrieben", done: true }
  if (row.allocation_status !== "complete") return { kind: "open", label: "Offen", done: false }
  if (!bankingHasDocuments(row)) return { kind: "missing_document", label: "Zugeordnet, Beleg fehlt", done: false }
  return { kind: "until_close", label: "Erledigt bis Monatsabschluss", done: true }
}

export const bankingStatusFilterLabels: Record<BankingStatusKind, string> = {
  open: "Offen",
  missing_document: "Zugeordnet, Beleg fehlt",
  until_close: "Erledigt bis Monatsabschluss",
  posted: "Festgeschrieben",
}

/** Monatsübersicht der Buchhaltung (Routenvertrag D1). */
export function monthCloseHref(bookingDate: string) {
  return `/bookkeeping?tab=months&month=${bookingDate.slice(0, 7)}`
}

/** Journalstand für Filter; der Gesamtstatus umfasst auch den Originalnachweis am Bankkopf. */
export const bankingJournalLabels = {
  unposted: "Noch nicht festgeschrieben",
  partial: "Teilweise festgeschrieben",
  posted: "Festgeschrieben",
} satisfies Record<BankTransactionRow["journal_status"], string>

/** Kartenumsätze: Händler steht im Zweck vor „//“, die Gegenpartei heißt nur „ABRECHNUNG KARTE“. */
export function counterpartyLabel(row: Pick<BankTransactionRow, "counterparty_name" | "purpose" | "notes">): string {
  const name = row.counterparty_name.trim()
  if (/^abrechnung karte$/i.test(name)) {
    const merchant = maskCardNumbers((row.purpose || row.notes).split("//")[0] ?? "").replace(/^ABRECHNUNG KARTE\s*·?\s*/i, "").trim()
    if (merchant) return merchant
  }
  return maskCardNumbers(name)
}

// „Kartennr.“, „Kartennr“, „Karten-Nr.“ oder „Kartennummer“, danach 12–19 Ziffern
// am Stück oder in Vierergruppen mit Leerzeichen/Bindestrich. Bereits mit
// Sternen maskierte Nummern passen nicht, weil Ziffern oder Sterne angrenzen.
const cardNumber = /\bKarten(?:[- ]?nr\.?|nummer)[ \t]*:?[ \t]*(\d{12,19}|\d{4}(?:[ -]\d{4}){2,3}(?:[ -]\d{3})?)(?![\d*]|[.,]\d)/gi

/**
 * Volle Kartennummern im Verwendungszweck auf die letzten vier Ziffern kürzen:
 * „Karte •1328“ (geschütztes Leerzeichen, bricht nicht um). Nur für die Anzeige.
 */
export function maskCardNumbers(text: string): string {
  return text.replace(cardNumber, (match: string, number: string) => {
    const digits = number.replace(/\D/g, "")
    return digits.length >= 12 && digits.length <= 19 ? `Karte\u00a0•${digits.slice(-4)}` : match
  })
}
