import { validBankDetail, validBankList, type BankAccountOption, type BankSuggestion, type BankTransactionDetail, type BankTransactionList } from "@/lib/bank-transactions"
import { bankingRequest, currentBankingOwner, loadBankConnections, type BankConnection, type BankingOwner, type BankingStatus, type BankSync } from "@/lib/banking-api"
import { BookkeepingUiError, bookkeepingRequest, type BookkeepingOwner } from "@/lib/bookkeeping-api"
import { apiFetch, bankSyncPath } from "@/lib/changes"
import { listDocumentBookings, listDocuments, readDocument, type DocumentOwner } from "@/lib/document-api"
import type { DocumentBooking, DocumentRecord } from "@/lib/documents"
import { currentInvoiceOwner, invoiceRequest, loadContacts, type InvoiceOwner } from "@/lib/invoice-api"
import type { Invoice, InvoiceContact } from "@/lib/invoices"
import { rarelyChanged, type ResourceQuery } from "@/lib/resources"
import type { CheckedSession } from "@/lib/server-auth"
import { confirmedRead } from "@/lib/session-check"

/**
 * The reads of the main pages. Views, route loaders and row previews use the
 * same key for the same address, so an answer read ahead is the one the page
 * shows. Every key names its address: `affects` in `changes.ts` relies on it.
 */

export function bookkeepingQuery<T>(owner: BookkeepingOwner, path: string): ResourceQuery<T> {
  return {
    queryKey: ["bookkeeping", owner, path],
    load: (signal) => bookkeepingRequest<T>(owner, path, signal),
    ...(/^\/v1\/(skr|asset-categories)\b/.test(path) ? { staleTime: rarelyChanged } : {}),
  }
}

export function dashboardQuery<T>(session: CheckedSession, path: string): ResourceQuery<T> {
  return {
    queryKey: ["dashboard", session.scope, path],
    load: async (signal) => {
      const pending = apiFetch(path, { credentials: "same-origin", cache: "no-store", redirect: "error", signal })
      const response = path.startsWith("/v1/bank")
        ? await confirmedRead(pending, currentBankingOwner(session.user.id, session.owner, signal))
        : await pending
      if (response.status === 401) throw new Error("Deine Sitzung ist abgelaufen. Bitte melde dich erneut an.")
      if (response.status === 403) throw new Error("Dir fehlt die Berechtigung für diese Daten.")
      if (!response.ok) throw new Error("Die Daten konnten nicht geladen werden. Bitte versuche es erneut.")
      return (await response.json()) as T
    },
  }
}
export const worklistPath = "/v1/dashboard/worklist"
export const financialPath = (year: string) => `/v1/dashboard?year=${year}&basis=journal&include_drafts=true`
export const balancesPath = (today: string) => `/v1/reports/trial-balance?as-of=${today}&include_drafts=true`
export const dashboardPaths = (today: string) => [
  worklistPath, "/v1/bank-accounts", "/v1/banking/connections", balancesPath(today), financialPath(today.slice(0, 4)),
  "/v1/company-tax/limits", "/v1/company-tax/vat", "/v1/deadlines",
]

export function invoiceList(path: string, owner: InvoiceOwner): ResourceQuery<Invoice[]> {
  return {
    queryKey: ["invoices", owner, path],
    load: async (signal) => {
      const data = await confirmedRead(
        invoiceRequest<Invoice[]>(path, { signal }),
        currentInvoiceOwner(owner.userId, owner),
      )
      if (
        !Array.isArray(data) ||
        data.some((row) => !row || typeof row.id !== "string") ||
        new Set(data.map((row) => row.id)).size !== data.length
      )
        throw new Error("Die Dokumentliste konnte nicht vollständig bestätigt werden.")
      const query = new URL(path, window.location.origin).searchParams
      const archived = query.get("archived") === "true"
      if (data.some((row) => (row.archived === true) !== archived || row.document_type !== query.get("type")))
        throw new Error("Die Antwort bestätigt die gewählte aktive Liste oder das Archiv nicht. Bitte aktualisieren.")
      return data
    },
  }
}
export const invoicesPath = (type: "invoice" | "quote") => `/v1/invoices?type=${type}`

export const invoiceQuery = (owner: InvoiceOwner, id: string): ResourceQuery<Invoice> => {
  const path = `/v1/invoices/${encodeURIComponent(id)}`
  return {
    queryKey: ["invoices", owner, path],
    load: async (signal) => {
      const invoice = await confirmedRead(invoiceRequest<Invoice>(path, { signal }), currentInvoiceOwner(owner.userId, owner))
      if (invoice?.id !== id || !["invoice", "quote"].includes(invoice.document_type) || !Array.isArray(invoice.items))
        throw new Error("Die Rechnungsdaten konnten nicht bestätigt werden.")
      return invoice
    },
  }
}
/** Every contact, for choices in forms. */
export const contactsQuery = (owner: InvoiceOwner): ResourceQuery<InvoiceContact[]> => ({
  queryKey: ["invoices", owner, "all", "/v1/contacts"],
  load: loadContacts,
})
export const accountsPath = "/v1/skr?framework=04"

export const documentsQuery = (owner: DocumentOwner): ResourceQuery<{ owner: DocumentOwner; documents: DocumentRecord[] }> => ({
  queryKey: ["documents", owner, "/v1/documents"],
  load: (signal) => listDocuments(owner.userId, signal),
})
export const documentQuery = (owner: DocumentOwner, id: string): ResourceQuery<DocumentRecord> => ({
  queryKey: ["documents", owner, `/v1/documents/${id}`],
  load: (signal) => readDocument(id, owner, signal),
})

/** Every booking and bank row a document can belong to. */
export const documentBookingsQuery = (owner: DocumentOwner): ResourceQuery<DocumentBooking[]> => ({
  queryKey: ["documents", owner, "/v1/bookings?include_counter=true"],
  load: (signal) => listDocumentBookings(owner, signal),
})

export type TransactionFilters = Record<"search" | "bankAccount" | "from" | "to" | "allocation" | "journal" | "documents" | "archive", string>
export const allTransactions: TransactionFilters = {
  search: "", bankAccount: "all", from: "", to: "",
  allocation: "all", journal: "all", documents: "all", archive: "active",
}
export type TransactionSort = { column: "booking_date" | "amount"; direction: "asc" | "desc" }
export function transactionsPath(filters: TransactionFilters = allTransactions, page = 1, sorting: TransactionSort = { column: "booking_date", direction: "desc" }) {
  const params = new URLSearchParams({ page: String(page), limit: "25" })
  params.set("sort", sorting.column)
  params.set("direction", sorting.direction)
  params.set("archived", String(filters.archive === "archived"))
  if (filters.search) params.set("search", filters.search)
  if (filters.bankAccount !== "all") params.set("bank_account", filters.bankAccount)
  if (filters.from) params.set("from", filters.from)
  if (filters.to) params.set("to", filters.to)
  if (filters.allocation !== "all") params.set("allocation", filters.allocation)
  if (filters.journal !== "all") params.set("journal", filters.journal)
  if (filters.documents !== "all") params.set("documents", filters.documents)
  return `/v1/bookings/bank-transactions?${params}`
}
export const transactionsQuery = (owner: BookkeepingOwner, path: string): ResourceQuery<BankTransactionList> => ({
  queryKey: ["bank", owner, path],
  load: async (signal) => {
    const value = await bookkeepingRequest<unknown>(owner, path, signal)
    const archived = new URL(path, window.location.origin).searchParams.get("archived") === "true"
    if (!validBankList(value) || value.items.some((row) => !!row.archived !== archived)) throw new Error("Die Umsatzliste konnte nicht bestätigt werden.")
    return value
  },
})
export const transactionPath = (id: string) => `/v1/bookings/bank-transactions/${encodeURIComponent(id)}`
export const transactionQuery = (owner: BookkeepingOwner, id: string): ResourceQuery<BankTransactionDetail> => ({
  queryKey: ["bank", owner, transactionPath(id)],
  load: async (signal) => {
    const value = await bookkeepingRequest<unknown>(owner, transactionPath(id), signal)
    if (!validBankDetail(value, id)) throw new BookkeepingUiError("Der Umsatz konnte nicht bestätigt werden.")
    return value
  },
})
export const suggestionQuery = (owner: BookkeepingOwner, id: string): ResourceQuery<BankSuggestion> => ({
  queryKey: ["bank", owner, `/v1/bookings/suggest?bank_id=${encodeURIComponent(id)}`],
  load: (signal) => bookkeepingRequest<BankSuggestion>(owner, `/v1/bookings/suggest?bank_id=${encodeURIComponent(id)}`, signal),
})
export const candidatesPath = (id: string) => `${transactionPath(id)}/candidates`
export const bankAccountsQuery = (owner: BookkeepingOwner): ResourceQuery<BankAccountOption[] | null> => ({
  queryKey: ["bank", owner, "/v1/bank-accounts"],
  load: async (signal) => {
    const result = await bookkeepingRequest<unknown>(owner, "/v1/bank-accounts", signal)
    return Array.isArray(result) ? (result as BankAccountOption[]) : null
  },
})
export const bankingStatusQuery = (owner: BankingOwner): ResourceQuery<BankingStatus> => ({
  queryKey: ["bank", owner, "/v1/banking/status"],
  load: async (signal) => {
    // Read only: dispatch the status first and confirm the owner right after it.
    const read = bankingRequest<BankingStatus>("/v1/banking/status", { signal })
    const status = await confirmedRead(read, currentBankingOwner(owner.userId, owner, signal))
    if (typeof status.configured !== "boolean" || typeof status.can_manage !== "boolean") throw new Error("Die Bankberechtigung konnte nicht bestätigt werden.")
    return status
  },
})

/** Name, bank and accounts of each access. Access data is never part of it. */
export const bankConnectionsQuery = (owner: BankingOwner): ResourceQuery<BankConnection[]> => ({
  queryKey: ["bank", owner, "/v1/banking/connections"],
  load: (signal) => loadBankConnections(signal, () => currentBankingOwner(owner.userId, owner, signal)),
})

/** Every bank account with the state of the latest fetch. */
export const bankSyncQuery = (owner: BankingOwner): ResourceQuery<BankSync> => ({
  queryKey: ["bank", owner, bankSyncPath],
  load: async (signal) => {
    const view = await confirmedRead(bankingRequest<BankSync>(bankSyncPath, { signal }), currentBankingOwner(owner.userId, owner, signal))
    if (!Array.isArray(view.accounts)) throw new Error("Die Konten konnten nicht vollständig gelesen werden.")
    return view
  },
})

export type JournalQuery = { page?: number; limit?: number; sort?: string; direction?: string; filters?: Record<string, string> }
export function journalPath({ page = 1, limit = 25, sort = "booking_date", direction = "desc", filters = {} }: JournalQuery = {}) {
  const query = new URLSearchParams({ page: String(page), limit: String(limit), sort, direction })
  query.set("archived", "false")
  for (const field of ["search", "lifecycle", "origin", "coa"]) if (filters[field] && filters[field] !== "all") query.set(field, filters[field])
  if (filters.year && filters.year !== "all") { query.set("from", `${filters.year}-01-01`); query.set("to", `${filters.year}-12-31`) }
  if (filters.from) query.set("from", filters.from)
  if (filters.to) query.set("to", filters.to)
  return `/v1/bookings/journal?${query}`
}
export const journalEntryPath = (id: string) => `/v1/bookings/journal/${encodeURIComponent(id)}`
export const periodOverviewPath = "/v1/periods/overview"
export const monthTaxPath = (period: string) => `/v1/ustva/preview?month=${encodeURIComponent(period)}`
export const lockPreviewPath = (period: string) => `/v1/periods/${encodeURIComponent(period)}/lock-preview`
export function assetsPath({ year, search = "", page = 1, limit = 25, status = "all" }: { year: number; search?: string; page?: number; limit?: number; status?: string }) {
  const params = new URLSearchParams({ year: String(year), search, page: String(page), limit: String(limit) })
  params.set("archived", "false")
  if (status !== "all") params.set("status", status)
  return `/v1/assets/register?${params}`
}
export const assetPath = (id: string) => `/v1/assets/${encodeURIComponent(id)}`
