import { allocationLabels, type BankTransactionRow } from "@/lib/bank-transactions"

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
    return "Vollständig gebunden, inkl. Steuerreservierung"
  }
  return allocationLabels[row.allocation_status]
}

/** Der Gesamtstatus umfasst auch den Originalnachweis am Bankkopf. */
export const bankingJournalLabels = {
  unposted: "Noch nicht im Journal abgeschlossen",
  partial: "Journal / Nachweise unvollständig",
  posted: "Journal und Nachweise vollständig",
} satisfies Record<BankTransactionRow["journal_status"], string>
