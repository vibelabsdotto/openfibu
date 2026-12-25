import { useQueryClient, type QueryClient } from "@tanstack/react-query"
import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import { toast } from "@/components/ui/toast"
import type { Invoice } from "@/lib/invoices"
import { invoicesPath, transactionPath } from "@/lib/queries"
import { readPath } from "@/lib/changes"
import type { BankDocumentRef, BankTransactionDetail, BankTransactionEntry, BankTransactionList, BankTransactionRow, KontierungPreview } from "@/lib/bank-transactions"
import type { BookkeepingOwner, JournalList, JournalRow } from "@/lib/bookkeeping-api"
import type { DocumentLink, DocumentRecord } from "@/lib/documents"

/**
 * Shows what a write leads to while it is still running. Only drafts,
 * assignments and links: whatever is posted, locked, booked or sent waits for
 * the confirmed answer. The write itself, its checks and its readback stay as
 * they are; once it is through, every view reads again.
 */

/** Changes stored answers whose key starts with `key`. Returning the same value leaves an answer alone. */
export type Ahead = { key: readonly unknown[]; change: (data: unknown, path: string) => unknown }

const shown = new WeakSet<object>()
const watching = new Set<() => void>()
function mark(data: object, waits: boolean) {
  if (waits) shown.add(data)
  else shown.delete(data)
  watching.forEach((tell) => tell())
}
const watch = (tell: () => void) => {
  watching.add(tell)
  return () => { watching.delete(tell) }
}
/** Whether a stored answer still waits for its write to be confirmed. */
export const useSettling = (data: object | null | undefined) =>
  useSyncExternalStore(watch, () => !!data && shown.has(data), () => false)

const provisional = new Set<string>()
export const isAheadId = (id: string) => provisional.has(id)
/** An id for a row the server has not named yet. Nothing may be read or written with it. */
export function aheadId() {
  const id = crypto.randomUUID()
  provisional.add(id)
  return id
}

/** Returns how to take everything back, except for what the server has answered since. */
export function showAhead(client: QueryClient, changes: Ahead[]) {
  const undo: { settle: () => void; takeBack: () => void }[] = []
  for (const { key, change } of changes)
    for (const [queryKey, before] of client.getQueriesData({ queryKey: key })) {
      const next = before == null ? before : change(before, readPath(queryKey) ?? "")
      if (next === before) continue
      // An answer that is still on its way was read before the write.
      void client.cancelQueries({ queryKey, exact: true })
      const updatedAt = client.getQueryState(queryKey)?.dataUpdatedAt
      const after = client.setQueryData(queryKey, next, { updatedAt }) as object
      mark(after, true)
      undo.push({
        settle: () => mark(after, false),
        takeBack: () => {
          mark(after, false)
          if (client.getQueryData(queryKey) !== after) return
          client.setQueryData(queryKey, before, { updatedAt })
          void client.invalidateQueries({ queryKey, exact: true })
        },
      })
    }
  return { settle: () => undo.forEach((step) => step.settle()), takeBack: () => undo.toReversed().forEach((step) => step.takeBack()) }
}

const running = new Set<AbortController>()
/** Another sign-in starts: nothing of the earlier one goes on in the background. */
export function stopAhead() {
  for (const controller of running) controller.abort()
  running.clear()
}

/**
 * A form that steps aside as soon as its write starts. It comes back with its
 * input and the reason if nothing was saved. Closing the view below does not
 * stop the write; a failure is then reported as a message.
 */
export function useAhead() {
  const client = useQueryClient()
  const [aside, setAside] = useState(false)
  const current = useRef<ReturnType<typeof showAhead> & { controller: AbortController } | null>(null)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const [actions] = useState(() => ({
    start(controller: AbortController, changes: Ahead[]) {
      current.current = { ...showAhead(client, changes), controller }
      running.add(controller)
      setAside(true)
    },
    done() {
      const write = current.current
      if (!write) return
      current.current = null
      running.delete(write.controller)
      write.settle()
    },
    failed(message: string) {
      const write = current.current
      if (!write) return
      current.current = null
      running.delete(write.controller)
      write.takeBack()
      setAside(false)
      if (!mounted.current && !write.controller.signal.aborted)
        toast.add({ title: "Nicht gespeichert", description: message, type: "error", timeout: 10000 })
    },
    /** The write goes on although nobody waits for it in the form. */
    active: () => current.current !== null,
    /** The form itself is gone; its callbacks must not close what was opened since. */
    gone: () => !mounted.current,
  }))
  return { aside, ...actions }
}

type Tenant = { userId: string; tenantId: string }
/** One bank row, in every list and as the open record. */
export function bankRowAhead({ userId, tenantId }: Tenant, id: string, change: <T extends BankTransactionRow>(row: T) => T): Ahead {
  return {
    key: ["bank", { userId, tenantId }],
    change: (data, path) => {
      if (path === transactionPath(id)) return change(data as BankTransactionDetail)
      if (!path.startsWith("/v1/bookings/bank-transactions?")) return data
      const list = data as BankTransactionList
      return list.items.some((row) => row.id === id)
        ? { ...list, items: list.items.map((row) => row.id === id ? change(row) : row) } : data
    },
  }
}

/** A draft takes `effect` of the bank amount. */
export function assignedAhead(owner: BookkeepingOwner, bank: BankTransactionDetail, entry: BankTransactionEntry, effect: number): Ahead {
  return bankRowAhead(owner, bank.id, (row) => {
    const allocated = bank.allocated + effect, remainder = bank.remainder - effect
    return {
      ...row, allocated, remainder, allocation_status: remainder === 0 ? "complete" as const : "partial" as const,
      ...(entry.document_ids.length ? { has_documents: true } : {}),
      ...("entries" in row ? { entries: [...bank.entries, entry] } : {}),
    }
  })
}

/** The draft a checked preview describes, assigned to its bank row. */
export function draftAhead(owner: BookkeepingOwner, bank: BankTransactionDetail, { draft, effect, accounts }: KontierungPreview): Ahead[] {
  if (!draft) return []
  return [assignedAhead(owner, bank, {
    ...draft, id: aheadId(), parent_booking_id: bank.id, lifecycle: "draft", posted_at: null, document_number: "",
    amount_eur: effect.amount_eur, tax_amount_eur: effect.tax_amount_eur, debit_account: accounts.debit, credit_account: accounts.credit,
    document_ids: draft.document_id ? [draft.document_id] : [], allocation_effect: effect.bank_effect,
  }, effect.bank_effect)]
}

const reference = (doc: DocumentRecord): BankDocumentRef => ({ id: doc.id, kind: "document", number: doc.number, date: doc.date, filename: doc.filename, info: doc.info })

/** A document belongs to a bank row, or to one of its payments. */
export function bankDocumentAhead(owner: Tenant, bankId: string, doc: DocumentRecord, entryId?: string): Ahead {
  return bankRowAhead(owner, bankId, (row) => entryId === undefined
    ? { ...row, has_documents: true, documents: [...row.documents, reference(doc)] }
    : {
      ...row, has_documents: true, entry_documents: [...row.entry_documents ?? [], { ...reference(doc), booking_id: entryId }],
      ...("entries" in row ? { entries: (row as unknown as BankTransactionDetail).entries.map((entry) => entry.id === entryId ? { ...entry, document_ids: [...entry.document_ids, doc.id] } : entry) } : {}),
    })
}

/** One document, in the list and as the open record. */
export function documentAhead({ userId, tenantId }: Tenant, id: string, change: (doc: DocumentRecord) => DocumentRecord): Ahead {
  return {
    key: ["documents", { userId, tenantId }],
    change: (data, path) => {
      if (path === `/v1/documents/${id}`) return change(data as DocumentRecord)
      if (path !== "/v1/documents") return data
      const list = data as { documents: DocumentRecord[] }
      return { ...list, documents: list.documents.map((doc) => doc.id === id ? change(doc) : doc) }
    },
  }
}
export const linkAhead = (owner: Tenant, id: string, link: DocumentLink) =>
  documentAhead(owner, id, (doc) => ({ ...doc, links: [...doc.links, link] }))

/** A new draft in the journal, on the first page of the unfiltered list where it belongs by date. */
export function journalDraftAhead(owner: BookkeepingOwner, row: JournalRow): Ahead {
  return {
    key: ["bookkeeping", owner],
    change: (data, path) => {
      const query = new URLSearchParams(path.split("?")[1])
      if (!path.startsWith("/v1/bookings/journal?") || query.get("page") !== "1" || query.get("sort") !== "booking_date" || query.get("direction") !== "desc" ||
        ["search", "lifecycle", "origin", "coa"].some((field) => query.has(field)) ||
        (query.get("from") ?? "") > row.booking_date || (query.get("to") ?? "9999") < row.booking_date) return data
      const list = data as JournalList
      const at = list.items.findIndex((item) => item.booking_date <= row.booking_date)
      const items = at < 0 ? [...list.items, row] : [...list.items.slice(0, at), row, ...list.items.slice(at)]
      return { ...list, total: list.total + 1, items: items.slice(0, list.page_size) }
    },
  }
}

/** A saved invoice draft in the list of invoices; `row` is new, or the saved one with what was typed. */
export function invoiceDraftAhead({ userId, tenantId }: Tenant, row: Partial<Invoice>, id?: string): Ahead {
  return {
    key: ["invoices", { userId, tenantId }, invoicesPath("invoice")],
    change: (data) => {
      const list = data as Invoice[]
      if (id) return list.map((item) => item.id === id ? { ...item, ...row } : item)
      return [{
        id: aheadId(), document_type: "invoice", number: null, status: "draft", contact_id: null, buyer_snapshot: {}, seller_snapshot: {},
        issue_date: null, due_date: null, notes: "", net_total: null, tax_total: null, gross_total: null, remaining: null, paid_sum: 0, items: [], can_delete: false, created_at: new Date().toISOString(), ...row,
      } satisfies Invoice, ...list]
    },
  }
}
