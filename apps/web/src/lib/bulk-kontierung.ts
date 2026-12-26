import type { TaxInput, TaxPayloadFields } from "@/components/banking/kontierung-tax-fields"
import type { BankTransactionRow } from "@/lib/bank-transactions"
import type { RelatedIssue } from "@/lib/bookkeeping-api"
import type { Sphere } from "@/lib/nonprofit"

/** The API takes up to 100 transactions at once. */
export const BULK_MAX = 100
export type BulkForm = TaxInput & { accountId: string; documentId: string; notes: string; rationale: string; sphere: Sphere | ""; taxDay: "booking_date" | "same" }
type BulkIssue = RelatedIssue & { bank_ids: string[] }
/** Answer of `POST /v1/bookings/kontierung/bulk-preview`, amounts in minor units. `total` is signed like the bank. */
export type BulkPreview = {
  fingerprint: string; can_save: boolean; count: number; currency: string; total: number; net: number; tax: number
  items: { bank_id: string; booking_date: string; counterparty: string; notes: string; bank_amount: number; gross: number; currency: string; can_save: boolean }[]
  blocking_issues: BulkIssue[]; warning_issues: BulkIssue[]
}

/** Only an open amount in euros can still be booked. */
export const bulkSelectable = (row: Pick<BankTransactionRow, "archived" | "currency" | "remainder" | "allocation_status">) =>
  !row.archived && row.currency === "EUR" && row.remainder !== 0 && row.allocation_status !== "complete"

export function bulkPayload(bankIds: string[], form: BulkForm, tax: TaxPayloadFields, postingKind: "manual" | "payment") {
  return {
    bank_ids: bankIds, account_id: form.accountId, posting_kind: postingKind, ...tax,
    tax_date: postingKind === "payment" ? null : form.taxDay === "booking_date" ? "booking_date" : form.taxDate,
    document_id: form.documentId || null, notes: form.notes,
  }
}
