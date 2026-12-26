"use client"

import { useLayoutEffect, useRef, useState } from "react"
import { useAhead, type Ahead } from "@/lib/ahead"
import { validBankDetail, type BankTransactionDetail, type BankTransactionEntry, type KontierungDraft } from "@/lib/bank-transactions"
import { BookkeepingUiError, bookkeepingError, bookkeepingRequest, currentBookkeepingOwner, ownerKey, readJournal, sameIds, type BookkeepingOwner, type JournalRow } from "@/lib/bookkeeping-api"
import { sameTaxFields } from "@/lib/tax-model"

export type BankCommandKind = "kontierung" | "entry-assignment" | "settlement"
export const commandStorageKey = (kind: BankCommandKind, owner: BookkeepingOwner, bankId: string) => `va:bookkeeping:${kind}:${ownerKey(owner)}:${bankId}`
const storageError = () => new BookkeepingUiError("Der offene Auftrag ist nicht sicher lesbar oder speicherbar. Keinen neuen Schreibauftrag senden; den ursprünglichen Auftrag in dieser Sitzung klären.")
export function hasPendingBankCommand(kind: BankCommandKind, owner: BookkeepingOwner, bankId: string) {
  try { return sessionStorage.getItem(commandStorageKey(kind, owner, bankId)) !== null } catch { return true }
}
export function readCommand<T>(key: string, valid: (value: unknown) => value is T): T | null {
  try {
    const raw = sessionStorage.getItem(key)
    if (raw === null) return null
    const value: unknown = JSON.parse(raw)
    if (!valid(value)) throw storageError()
    return freeze(value)
  } catch { throw storageError() }
}
export function assertCommand(key: string, intent: unknown) {
  try { if (sessionStorage.getItem(key) !== JSON.stringify(intent)) throw storageError() } catch { throw storageError() }
}
export function storeCommand(key: string, intent: unknown) {
  try {
    if (sessionStorage.getItem(key) !== null) throw storageError()
    sessionStorage.setItem(key, JSON.stringify(intent))
    assertCommand(key, intent)
  } catch { throw storageError() }
}
export function clearCommand(key: string, intent: unknown) {
  assertCommand(key, intent)
  try {
    sessionStorage.removeItem(key)
    if (sessionStorage.getItem(key) !== null) throw storageError()
  } catch { throw storageError() }
}
export function freeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child)
    Object.freeze(value)
  }
  return value
}
export function requestSignal(signal: AbortSignal, timeout = 30000) {
  signal.throwIfAborted()
  return AbortSignal.any([signal, AbortSignal.timeout(timeout)])
}

/** One mounted owner/source owns every request and callback. With `changes` the result shows at once and the form
 * steps aside; that write then also finishes when the view below is closed. */
export function useBankCommand(owner: BookkeepingOwner) {
  const lifetime = useRef<AbortController | null>(null)
  const action = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ahead = useAhead()
  const { active, start, done, failed } = ahead
  useLayoutEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    return () => {
      if (active()) return
      controller.abort(); action.current?.abort()
    }
  }, [owner, active])
  function run(work: (signal: AbortSignal) => Promise<void>, changes?: Ahead[]) {
    const mount = lifetime.current
    if (!mount || mount.signal.aborted || action.current) return
    const controller = new AbortController()
    action.current = controller
    const signal = AbortSignal.any([mount.signal, controller.signal])
    setBusy(true); setError(null)
    if (changes) start(controller, changes)
    void work(signal).then(done, (cause) => {
      const message = bookkeepingError(cause)
      failed(message)
      if (!signal.aborted) setError(message)
    }).finally(() => {
      if (action.current === controller) action.current = null
      if (!signal.aborted) setBusy(false)
    })
  }
  return { busy, error, setError, run, aside: ahead.aside }
}
export function allocationAvailable(bank: BankTransactionDetail) {
  return !bank.archived && Number.isSafeInteger(bank.remainder) && bank.amount !== 0 && bank.remainder !== 0 &&
    Math.sign(bank.remainder) === Math.sign(bank.amount) && bank.allocation_status !== "complete" && bank.allocation_valid !== false && bank.currency === "EUR"
}
export function sameBankSource(a: BankTransactionDetail, b: BankTransactionDetail) {
  return (["id", "amount", "currency", "booking_date", "bank_coa_id", "notes", "document_number", "counterparty_name", "counterparty_iban", "purpose", "bank_reference"] as const).every((key) => a[key] === b[key]) &&
    (a.bank_account?.id ?? null) === (b.bank_account?.id ?? null) && sameIds(a.documents.map((doc) => doc.id), b.documents.map((doc) => doc.id))
}
export async function readBank(owner: BookkeepingOwner, id: string, signal: AbortSignal) {
  const bank = await bookkeepingRequest<unknown>(owner, `/v1/bookings/bank-transactions/${encodeURIComponent(id)}`, requestSignal(signal))
  if (!validBankDetail(bank, id)) throw new BookkeepingUiError("Der Umsatz konnte nicht bestätigt werden.")
  return bank
}
export function sameJournalFinancial(a: JournalRow, b: JournalRow) {
  return a.id === b.id && a.lifecycle === b.lifecycle && a.amount === b.amount && a.tax_amount === b.tax_amount &&
    a.currency === b.currency && a.booking_date === b.booking_date && a.tax_date === b.tax_date && a.notes === b.notes &&
    a.document_number === b.document_number && (a.debit_account?.id ?? null) === (b.debit_account?.id ?? null) &&
    (a.credit_account?.id ?? null) === (b.credit_account?.id ?? null) && (a.contact?.id ?? null) === (b.contact?.id ?? null) &&
    a.reversal_of === b.reversal_of && a.reversed_by === b.reversed_by && sameTaxFields(a, b)
}
export function entryMatchesJournal(entry: BankTransactionEntry, journal: JournalRow) {
  return entry.id === journal.id && entry.lifecycle === journal.lifecycle && entry.amount === journal.amount && entry.tax_amount === journal.tax_amount &&
    entry.currency === journal.currency && entry.booking_date === journal.booking_date && entry.notes === journal.notes &&
    entry.document_number === journal.document_number && entry.coa_id === (journal.debit_account?.id ?? null) &&
    entry.counter_coa_id === (journal.credit_account?.id ?? null) && sameTaxFields(entry, journal)
}
/** Prüft den gespeicherten Entwurf gegen den Auftrag. `rationale` ist die gesendete Herleitung ("" ohne Feld) und muss in Umsatz- und Journal-Rücklesung exakt so stehen. */
export async function confirmKontierung(owner: BookkeepingOwner, bankId: string, id: string, draft: KontierungDraft, source: BankTransactionDetail, bankEffect: number, rationale: string, signal: AbortSignal) {
  const [journal, bank] = await Promise.all([readJournal(owner, id, requestSignal(signal)), readBank(owner, bankId, signal)])
  const entry = bank.entries.find((item) => item.id === id)
  const documents = draft.document_id === null ? [] : [draft.document_id]
  const inheritedDocuments = [...new Set([...documents, ...source.documents.map((doc) => doc.id)])]
  if (!sameBankSource(bank, source) || !entry || entry.parent_booking_id !== bankId || journal.lifecycle !== "draft" ||
    journal.posted_at !== null || journal.reversal_of !== null || journal.reversed_by !== null ||
    journal.amount !== draft.amount || journal.tax_amount !== draft.tax_amount || journal.currency !== draft.currency ||
    journal.booking_date !== draft.booking_date || journal.tax_date !== draft.tax_date || journal.notes !== draft.notes ||
    journal.rationale !== rationale || entry.rationale !== rationale ||
    (journal.debit_account?.id ?? null) !== draft.coa_id || (journal.credit_account?.id ?? null) !== draft.counter_coa_id ||
    !sameTaxFields(journal, draft) || !entryMatchesJournal(entry, journal) || !sameIds(entry.document_ids, documents) ||
    !sameIds(journal.sources.filter((ref) => ref.kind === "bank").map((ref) => ref.id), [bankId]) ||
    !sameIds(journal.documents.map((doc) => doc.id), inheritedDocuments) ||
    entry.allocation_effect !== bankEffect || BigInt(bank.remainder) !== BigInt(source.remainder) - BigInt(bankEffect) ||
    BigInt(bank.allocated) !== BigInt(source.allocated) + BigInt(bankEffect) ||
    !sameIds(bank.entries.map((item) => item.id), [...source.entries.map((item) => item.id), id]))
    throw new BookkeepingUiError("Der Entwurf stimmt nicht vollständig mit dem geprüften Auftrag überein. Keinen neuen Entwurf senden; den ursprünglichen Auftrag fachlich klären.")
  await currentBookkeepingOwner(owner.userId, owner, requestSignal(signal))
  signal.throwIfAborted()
}
