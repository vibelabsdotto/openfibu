import type { JournalRow } from "@/lib/bookkeeping-api"

type RoleFields = Pick<JournalRow, "notes" | "document_number"> & { posting_kind?: string | null }

/** Invoice number from a system text like "invoice-vat 26R002", else the document number. */
function reference(row: RoleFields) {
  const match = /^[a-z]+(?:-[a-z]+)+\s+(.+)$/.exec(row.notes?.trim() ?? "")
  return match?.[1] ?? row.document_number ?? ""
}

/**
 * Rows that are not a tax case of their own show their role instead of a tax
 * case (posting-contract: invoice-vat, manual-tax and invoice-payment need none).
 */
export function bookingRole(row: RoleFields): string | null {
  const ref = reference(row)
  if (row.posting_kind === "invoice-vat") return ref ? `Umsatzsteuerzeile zu ${ref}` : "Umsatzsteuerzeile"
  if (row.posting_kind === "manual-tax") return "Steuerzeile"
  if (row.posting_kind === "invoice-payment") return "Zahlung, Steuer laut Rechnung"
  return null
}

/** Revenue and payment rows carry the invoice tax as information, not as an extra amount. */
export const taxFromInvoice = (kind: string | null | undefined) => kind === "invoice-revenue" || kind === "invoice-payment"

export const invoiceLinked = (row: Pick<JournalRow, "origin" | "sources"> & { posting_kind?: string | null }) =>
  row.origin === "invoice" || !!row.posting_kind?.startsWith("invoice-") || row.sources.some((source) => source.kind === "invoice")
