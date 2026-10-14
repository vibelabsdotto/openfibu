"use client"

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react"
import { RefreshCwIcon } from "lucide-react"
import { BookkeepingDrawer } from "@/components/bookkeeping/bookkeeping-shared"
import { SourceLinks } from "@/components/bookkeeping/bookkeeping-sources"
import { useBookkeepingResource } from "@/components/bookkeeping/use-bookkeeping-resource"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from "@/components/ui/combobox"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Skeleton } from "@/components/ui/skeleton"
import { toast } from "@/components/ui/toast"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { validBankDetail, type BankTransactionDetail } from "@/lib/bank-transactions"
import {
  BookkeepingApiError, BookkeepingUiError, bookkeepingError, bookkeepingId,
  bookkeepingRequest, currentBookkeepingOwner, ownerKey, readJournal, sameIds, protectedJournalDraft, validJournalGeneration,
  type BookkeepingOwner, type JournalGeneration,
} from "@/lib/bookkeeping-api"
import { formatDate, formatMoney, isIsoDate, parseMinor, type Invoice } from "@/lib/invoices"
import { sameTaxFields, taxRecord } from "@/lib/tax-model"

// InvoicesService.get includes payments; the shared editor Invoice type omits them.
type InvoicePayment = { id: string; booking_id: string | null; amount: number; amount_eur: string; paid_at: string }
type PaymentInvoice = Invoice & { payments: InvoicePayment[]; xml_sha256?: string | null }
type InvoiceSnapshot = Pick<PaymentInvoice,
  "id" | "document_type" | "number" | "monthly_service" | "contact_id" | "issue_date" |
  "net_total" | "tax_total" | "gross_total" | "paid_sum" | "remaining" | "payments" |
  "pdf_sha256" | "xml_sha256" | "items" | "buyer_snapshot" | "seller_snapshot" |
  "document_settings" | "notes"
>
type PaymentPayload = Readonly<{ booking_id: string; amount_eur: string; paid_at: string; idempotency_key: string }>
type PendingAssignment = Readonly<{
  version: 1
  owner: BookkeepingOwner
  bank: BankTransactionDetail
  invoice: InvoiceSnapshot
  payload: PaymentPayload
}>
// InvoicesService.paymentStatus returns this flat object or JSON null.
type PaymentStatus = {
  invoice_id: string; payment_id: string; amount: number; amount_eur: string;
  paid_at: string; booking_id: string | null; journal_ids: string[]; booked: boolean; replayed: boolean;
  posted?: boolean; journal_status?: "draft" | "posted" | "partial" | "unposted" | "invalid";
  journal?: Array<JournalGeneration & { id: string; status: string; invoice_id?: string | null; invoice_payment_id?: string | null }>;
}
type InvoiceAssignProps = {
  owner: BookkeepingOwner
  row: BankTransactionDetail
  opener: HTMLElement
  onSaved: () => void
  onClosed: () => void
}

const payableStatuses = ["final", "sent", "partial", "overdue", "paid"]
const storageProblem = "Der offene Zahlungsauftrag lässt sich nicht sicher lesen oder speichern. Sende keine neue Zahlung, sondern kläre ihn in der ursprünglichen Sitzung."
const unconfirmed = "Der Zahlungsauftrag ist noch nicht bestätigt und kann schon gespeichert sein. Prüfe den gespeicherten Stand oder setze denselben Auftrag unverändert fort."
const mismatch = "Zahlungsauftrag, Rechnung, Kontobewegung und Journal passen nicht zusammen. Sende keine neue Zahlung und kläre den ursprünglichen Auftrag fachlich."
const storageKey = (owner: BookkeepingOwner, bankId: string) => `va:bookkeeping:invoice-assignment:${ownerKey(owner)}:${bankId}`
const integer = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value)

function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, index) => sameJson(value, b[index]))
  if (!taxRecord(a) || !taxRecord(b)) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && sameJson(a[key], b[key]))
}
function freeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child)
    Object.freeze(value)
  }
  return value
}
function matchesEuro(value: unknown, minor: number) {
  try { return typeof value === "string" && parseMinor(value) === BigInt(minor) } catch { return false }
}
function validPayment(value: unknown): value is InvoicePayment {
  return taxRecord(value) && bookkeepingId(value.id) && (value.booking_id === null || bookkeepingId(value.booking_id)) &&
    integer(value.amount) && value.amount > 0 && matchesEuro(value.amount_eur, value.amount) && typeof value.paid_at === "string" && isIsoDate(value.paid_at)
}
function validInvoice(value: unknown): value is PaymentInvoice {
  if (!taxRecord(value) || !bookkeepingId(value.id) || value.document_type !== "invoice" ||
    typeof value.status !== "string" || !payableStatuses.includes(value.status) || typeof value.monthly_service !== "boolean" ||
    typeof value.number !== "string" || !value.number || !integer(value.gross_total) || !integer(value.net_total) || !integer(value.tax_total) ||
    !integer(value.paid_sum) || !integer(value.remaining) || !Array.isArray(value.items) || !value.items.length ||
    !value.items.every((item) => taxRecord(item) && bookkeepingId(item.id)) ||
    !taxRecord(value.buyer_snapshot) || !taxRecord(value.seller_snapshot) || typeof value.notes !== "string" ||
    !(value.contact_id === null || bookkeepingId(value.contact_id)) || typeof value.issue_date !== "string" || !isIsoDate(value.issue_date) ||
    !Array.isArray(value.payments) || !value.payments.every(validPayment) ||
    new Set(value.payments.map((payment) => payment.id)).size !== value.payments.length) return false
  return value.monthly_service || (
    BigInt(value.net_total) + BigInt(value.tax_total) === BigInt(value.gross_total) &&
    value.payments.reduce((sum, payment) => sum + BigInt(payment.amount), BigInt(0)) === BigInt(value.paid_sum) &&
    BigInt(value.gross_total) - BigInt(value.paid_sum) === BigInt(value.remaining)
  )
}
function invoiceSnapshot(invoice: PaymentInvoice): InvoiceSnapshot {
  return {
    id: invoice.id, document_type: invoice.document_type, number: invoice.number, monthly_service: invoice.monthly_service,
    contact_id: invoice.contact_id, issue_date: invoice.issue_date, net_total: invoice.net_total, tax_total: invoice.tax_total,
    gross_total: invoice.gross_total, paid_sum: invoice.paid_sum, remaining: invoice.remaining, payments: invoice.payments,
    pdf_sha256: invoice.pdf_sha256 ?? null, xml_sha256: invoice.xml_sha256 ?? null, items: invoice.items,
    buyer_snapshot: invoice.buyer_snapshot, seller_snapshot: invoice.seller_snapshot,
    document_settings: invoice.document_settings ?? null, notes: invoice.notes,
  }
}
function sourceAvailable(bank: BankTransactionDetail): boolean {
  return validBankDetail(bank, bank.id) && bank.amount > 0 && bank.currency === "EUR" && isIsoDate(bank.booking_date) &&
    matchesEuro(bank.amount_eur, bank.amount) && bookkeepingId(bank.bank_coa_id) && bank.remainder === bank.amount &&
    bank.allocated === 0 && bank.allocation_status === "unassigned" && bank.journal_status === "unposted" && bank.entries.length === 0
}
function sameBankSource(a: BankTransactionDetail, b: BankTransactionDetail): boolean {
  return (["id", "booking_date", "amount", "amount_eur", "currency", "bank_coa_id", "counterparty_name", "counterparty_iban", "purpose", "notes", "document_number", "bank_reference"] as const)
    .every((key) => a[key] === b[key]) && a.bank_account?.id === b.bank_account?.id
}
function readPending(owner: BookkeepingOwner, bankId: string): PendingAssignment | null {
  try {
    const raw = sessionStorage.getItem(storageKey(owner, bankId))
    if (raw === null) return null
    const value: unknown = JSON.parse(raw)
    if (!taxRecord(value) || value.version !== 1 || !taxRecord(value.owner) || !sameJson(value.owner, owner) ||
      !taxRecord(value.payload) || !sameIds(Object.keys(value.payload), ["booking_id", "amount_eur", "paid_at", "idempotency_key"]) ||
      !bookkeepingId(value.payload.idempotency_key) || value.payload.booking_id !== bankId ||
      !validBankDetail(value.bank, bankId) || !sourceAvailable(value.bank) ||
      value.payload.amount_eur !== value.bank.amount_eur || value.payload.paid_at !== value.bank.booking_date ||
      !taxRecord(value.invoice) || value.invoice.monthly_service !== false ||
      !validInvoice({ ...value.invoice, status: "final" })) throw new Error()
    return freeze(value as unknown as PendingAssignment)
  } catch { throw new BookkeepingUiError(storageProblem) }
}
/** Keep the outer recovery opener available even if the source is exhausted. */
export function hasPendingInvoiceAssignment(owner: BookkeepingOwner, bankId: string): boolean {
  try { return readPending(owner, bankId) !== null } catch { return true }
}
function assertStored(intent: PendingAssignment) {
  try {
    if (sessionStorage.getItem(storageKey(intent.owner, intent.bank.id)) !== JSON.stringify(intent)) throw new Error()
  } catch { throw new BookkeepingUiError(storageProblem) }
}
function storeNew(intent: PendingAssignment) {
  try {
    const key = storageKey(intent.owner, intent.bank.id)
    if (sessionStorage.getItem(key) !== null) throw new Error()
    sessionStorage.setItem(key, JSON.stringify(intent))
    assertStored(intent)
  } catch { throw new BookkeepingUiError(storageProblem) }
}
function clearConfirmed(intent: PendingAssignment) {
  assertStored(intent)
  try {
    const key = storageKey(intent.owner, intent.bank.id)
    sessionStorage.removeItem(key)
    if (sessionStorage.getItem(key) !== null) throw new Error()
  } catch { throw new BookkeepingUiError(storageProblem) }
}
function phaseSignal(signal: AbortSignal, timeout = 30000) {
  signal.throwIfAborted()
  return AbortSignal.any([signal, AbortSignal.timeout(timeout)])
}
function paymentMatches(payment: InvoicePayment, intent: PendingAssignment): boolean {
  return payment.booking_id === intent.payload.booking_id && payment.amount === intent.bank.amount &&
    matchesEuro(payment.amount_eur, intent.bank.amount) && payment.paid_at === intent.payload.paid_at
}

/** Status existence alone is insufficient: read the exact payment and its effects. */
async function confirmAssignment(intent: PendingAssignment, signal: AbortSignal): Promise<boolean> {
  const { owner, invoice: before, bank: source, payload } = intent
  const status = await bookkeepingRequest<PaymentStatus | null>(owner, `/v1/invoices/payment-commands/${encodeURIComponent(payload.idempotency_key)}`, phaseSignal(signal))
  signal.throwIfAborted()
  if (status === null) return false
  if (!status || status.replayed !== true || status.invoice_id !== before.id ||
    status.booking_id !== payload.booking_id || status.amount !== source.amount || !matchesEuro(status.amount_eur, source.amount) ||
    status.paid_at !== payload.paid_at || !bookkeepingId(status.payment_id) ||
    !Array.isArray(status.journal_ids) || !status.journal_ids.length || !status.journal_ids.every(bookkeepingId) ||
    new Set(status.journal_ids).size !== status.journal_ids.length) throw new BookkeepingUiError(mismatch)
  // Old commands retain their strict posted-only recovery. Draft acceptance requires
  // the complete new wire contract and payment-specific protected group.
  const generated = status.journal_status !== undefined || status.posted !== undefined || status.journal !== undefined
  const draft = status.journal_status === "draft"
  if (generated) {
    if (!["draft", "posted"].includes(status.journal_status ?? "") || status.posted !== !draft || status.booked !== !draft ||
      !Array.isArray(status.journal) || !sameIds(status.journal_ids, status.journal.map((item) => item.id)) ||
      !status.journal.every((item) => validJournalGeneration(item) && item.status === (draft ? "draft" : "posted") &&
        item.invoice_id === before.id && item.invoice_payment_id === status.payment_id &&
        (item.journal_draft_version == null ? !draft : item.journal_group_id === status.payment_id))) throw new BookkeepingUiError(mismatch)
  } else if (status.booked !== true) throw new BookkeepingUiError(mismatch)
  function expectedLifecycle(item: JournalGeneration & { lifecycle: string; posted_at: string | null }) {
    return validJournalGeneration(item) &&
      (item.journal_draft_version == null ? !draft : item.journal_group_id === status!.payment_id) &&
      (draft ? protectedJournalDraft(item) : item.lifecycle === "posted" && !!item.posted_at)
  }
  const [invoice, bank] = await Promise.all([
    bookkeepingRequest<unknown>(owner, `/v1/invoices/${encodeURIComponent(before.id)}`, phaseSignal(signal)),
    bookkeepingRequest<unknown>(owner, `/v1/bookings/bank-transactions/${encodeURIComponent(payload.booking_id)}`, phaseSignal(signal)),
  ])
  signal.throwIfAborted()
  if (!validInvoice(invoice) || invoice.monthly_service !== false || !validBankDetail(bank, source.id) || !sameBankSource(bank, source)) throw new BookkeepingUiError(mismatch)
  const matches = invoice.payments.filter((payment) => paymentMatches(payment, intent))
  const payment = matches[0]
  if (matches.length !== 1 || !payment || payment.id !== status.payment_id ||
    before.payments.some((previous) => previous.id === payment.id) ||
    !sameIds(invoice.payments.map((item) => item.id), [...before.payments.map((item) => item.id), payment.id]) ||
    !before.payments.every((previous) => sameJson(previous, invoice.payments.find((item) => item.id === previous.id)))) throw new BookkeepingUiError(mismatch)
  const after = invoiceSnapshot(invoice)
  const { payments: _oldPayments, paid_sum: _oldPaid, remaining: _oldRemaining, ...original } = before
  const { payments: _newPayments, paid_sum: _newPaid, remaining: _newRemaining, ...saved } = after
  void _oldPayments; void _oldPaid; void _oldRemaining; void _newPayments; void _newPaid; void _newRemaining
  const paid = BigInt(before.paid_sum) + BigInt(source.amount)
  const remaining = BigInt(before.remaining!) > BigInt(0) ? BigInt(before.remaining!) : BigInt(0)
  const excess = BigInt(source.amount) > remaining ? BigInt(source.amount) - remaining : BigInt(0)
  // The bank's aggregate journal status also depends on its own original evidence.
  // Confirm this payment from its exact journal rows below, not that status.
  if (!sameJson(original, saved) || BigInt(invoice.paid_sum) !== paid ||
    BigInt(invoice.remaining!) !== BigInt(before.gross_total!) - paid || invoice.status !== (paid >= BigInt(before.gross_total!) ? "paid" : "partial") ||
    bank.allocated !== source.amount || bank.remainder !== 0 || bank.allocation_status !== "complete" ||
    bank.entries.length === 0 || bank.entries.reduce((sum, entry) => sum + BigInt(entry.amount), BigInt(0)) !== BigInt(source.amount) ||
    bank.entries.filter((entry) => entry.posting_kind === "invoice-overpayment").reduce((sum, entry) => sum + BigInt(entry.amount), BigInt(0)) !== excess) throw new BookkeepingUiError(mismatch)
  // The command's journal IDs include VAT transfers without a bank parent.
  // Read every returned ID, not only the bank-effective children.
  const journals = []
  for (const journalId of status.journal_ids) {
    const journal = await readJournal(owner, journalId, phaseSignal(signal))
    signal.throwIfAborted()
    const commandRow = status.journal?.find((item) => item.id === journal.id)
    if ((generated && (!commandRow || (commandRow.journal_draft_version ?? null) !== (journal.journal_draft_version ?? null) ||
      (commandRow.journal_group_id ?? null) !== (journal.journal_group_id ?? null))) ||
      !expectedLifecycle(journal) || journal.reversal_of !== null || journal.reversed_by !== null ||
      journal.origin !== "payment" || journal.amount <= 0 || !matchesEuro(journal.amount_eur, journal.amount) ||
      journal.currency !== source.currency || journal.booking_date !== payload.paid_at || journal.tax_date !== payload.paid_at ||
      journal.document_number !== before.number || (journal.contact?.id ?? null) !== before.contact_id ||
      !sameIds(journal.sources.filter((ref) => ref.kind === "bank").map((ref) => ref.id), [source.id]) ||
      !sameIds(journal.sources.filter((ref) => ref.kind === "invoice").map((ref) => ref.id), [before.id])) throw new BookkeepingUiError(mismatch)
    if (!bank.entries.some((entry) => entry.id === journal.id) &&
      (journal.posting_kind !== "invoice-vat-transfer" || journal.tax_amount !== 0 ||
        !journal.debit_account || !journal.credit_account || journal.debit_account.id === journal.credit_account.id ||
        journal.debit_account.id === source.bank_coa_id || journal.credit_account.id === source.bank_coa_id)) throw new BookkeepingUiError(mismatch)
    journals.push(journal)
  }
  if (!sameIds(journals.filter((journal) => journal.posting_kind !== "invoice-vat-transfer").map((journal) => journal.id), bank.entries.map((entry) => entry.id))) throw new BookkeepingUiError(mismatch)
  for (const entry of bank.entries) {
    if (!["invoice-payment", "invoice-overpayment"].includes(entry.posting_kind) || entry.parent_booking_id !== source.id ||
      !expectedLifecycle(entry) || entry.currency !== source.currency || entry.booking_date !== payload.paid_at ||
      entry.document_number !== before.number || entry.amount <= 0 || !matchesEuro(entry.amount_eur, entry.amount) ||
      entry.allocation_effect !== entry.amount || entry.coa_id !== source.bank_coa_id || entry.debit_account?.id !== source.bank_coa_id ||
      !entry.credit_account || entry.credit_account.id !== entry.counter_coa_id || entry.credit_account.id === source.bank_coa_id) throw new BookkeepingUiError(mismatch)
    const journal = journals.find((item) => item.id === entry.id)
    if (!journal || !expectedLifecycle(journal) || journal.lifecycle !== entry.lifecycle ||
      (journal.journal_draft_version ?? null) !== (entry.journal_draft_version ?? null) ||
      (journal.journal_group_id ?? null) !== (entry.journal_group_id ?? null) || journal.posted_at !== entry.posted_at || journal.reversal_of !== null || journal.reversed_by !== null ||
      journal.origin !== "payment" || journal.amount !== entry.amount || journal.amount_eur !== entry.amount_eur || journal.currency !== entry.currency ||
      journal.tax_amount !== entry.tax_amount || journal.tax_amount_eur !== entry.tax_amount_eur || !sameTaxFields(journal, entry) ||
      journal.booking_date !== payload.paid_at || journal.tax_date !== payload.paid_at || journal.document_number !== before.number || journal.notes !== entry.notes ||
      journal.debit_account?.id !== entry.coa_id || journal.credit_account?.id !== entry.counter_coa_id ||
      (journal.contact?.id ?? null) !== before.contact_id ||
      !sameIds(journal.sources.filter((ref) => ref.kind === "bank").map((ref) => ref.id), [source.id]) ||
      !sameIds(journal.sources.filter((ref) => ref.kind === "invoice").map((ref) => ref.id), [before.id]) ||
      !entry.document_ids.every((id) => journal.documents.some((doc) => doc.id === id))) throw new BookkeepingUiError(mismatch)
  }
  await currentBookkeepingOwner(owner.userId, owner, phaseSignal(signal))
  signal.throwIfAborted()
  return true
}

export function InvoiceAssignForm(props: InvoiceAssignProps) {
  const { userId, tenantId, sessionId } = props.owner
  const owner = useMemo(() => ({ userId, tenantId, sessionId }), [userId, tenantId, sessionId])
  // A real identity/source transition unmounts all selections and in-flight work.
  return <InvoiceAssignSession key={storageKey(owner, props.row.id)} {...props} owner={owner} />
}

function InvoiceAssignSession({ owner, row, opener, onSaved, onClosed }: InvoiceAssignProps) {
  const id = useId()
  const [selected, setSelected] = useState<PaymentInvoice | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [pending, setPending] = useState<PendingAssignment | null>(null)
  const [storageReady, setStorageReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const [replayAllowed, setReplayAllowed] = useState(false)
  const [completed, setCompleted] = useState(false)
  const lifetime = useRef<AbortController | null>(null)
  const action = useRef<AbortController | null>(null)
  useLayoutEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    return () => { controller.abort(); action.current?.abort() }
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, lifetime.current!.signal, AbortSignal.timeout(30000)])
    void currentBookkeepingOwner(owner.userId, owner, signal).then(() => {
      signal.throwIfAborted()
      const existing = readPending(owner, row.id)
      setPending(existing); setStorageReady(true)
    }).catch((cause) => { if (!controller.signal.aborted && !lifetime.current?.signal.aborted) setError(bookkeepingError(cause)) })
    return () => controller.abort()
  }, [owner, row.id])
  const invoices = useBookkeepingResource<unknown>(owner, storageReady && !pending && !completed ? "/v1/invoices?type=invoice" : null, revision)
  const listValid = invoices.data === null || (Array.isArray(invoices.data) && invoices.data.every((item) => taxRecord(item) && bookkeepingId(item.id) && typeof item.status === "string" && typeof item.document_type === "string"))
  const candidates = Array.isArray(invoices.data) ? invoices.data.filter((item) => item.document_type === "invoice" && payableStatuses.includes(item.status)) : []
  const listError = invoices.error ?? (!listValid || !candidates.every(validInvoice) ? "Die Rechnungsdaten sind unvollständig. Lade die Rechnungen neu." : null)
  const payable = listError ? [] : candidates as PaymentInvoice[]
  const available = sourceAvailable(row)
  const canPay = storageReady && available && !pending && !busy && !completed && !!selected && selected.monthly_service === false && confirmed && !listError && !invoices.loading

  function run(work: (signal: AbortSignal) => Promise<PendingAssignment | null>) {
    const mount = lifetime.current
    if (!mount || mount.signal.aborted || action.current || completed) return
    const controller = new AbortController()
    const signal = AbortSignal.any([mount.signal, controller.signal])
    action.current = controller
    setBusy(true); setError(null); setReplayAllowed(false)
    void work(signal).then(async (success) => {
      signal.throwIfAborted()
      if (!success) { setReplayAllowed(true); setError(unconfirmed); return }
      // Recheck identity after all readbacks, before clearing storage or callbacks.
      await currentBookkeepingOwner(owner.userId, owner, phaseSignal(signal))
      signal.throwIfAborted()
      // Clear only the exact intent whose readbacks just succeeded.
      clearConfirmed(success)
      setCompleted(true); setPending(null); setConfirmed(false)
      toast.add({ title: "Zahlung erfasst", description: "Rechnungsstand und Journalentwürfe sind bestätigt. Festgeschrieben wird mit der Periodensperre.", type: "success", timeout: 6000 })
      onSaved()
    }).catch((cause) => {
      if (!signal.aborted) setError(bookkeepingError(cause))
    }).finally(() => {
      if (action.current === controller) action.current = null
      if (!signal.aborted) setBusy(false)
    })
  }
  async function send(intent: PendingAssignment, signal: AbortSignal) {
    signal.throwIfAborted()
    assertStored(intent)
    let failure: unknown = null
    try {
      // The persisted payload is the only POST source, including every replay.
      await bookkeepingRequest<unknown>(owner, `/v1/invoices/${encodeURIComponent(intent.invoice.id)}/payments`, phaseSignal(signal, 60000), "POST", intent.payload)
    } catch (cause) {
      signal.throwIfAborted()
      // This error from bookkeepingRequest is an owner/session failure, not HTTP.
      // Do not follow a changed identity with another request.
      if (cause instanceof BookkeepingUiError) throw cause
      failure = cause
    }
    // Use a fresh bounded read signal: a timed-out POST signal cannot recover.
    const success = await confirmAssignment(intent, signal)
    if (!success && failure instanceof BookkeepingApiError) {
      signal.throwIfAborted()
      setReplayAllowed(true)
      throw new BookkeepingUiError(`${bookkeepingError(failure)} ${unconfirmed}`)
    }
    return success
  }
  function assign() {
    if (!canPay || !selected) return
    const chosen = freeze(structuredClone(invoiceSnapshot(selected)))
    run(async (signal) => {
      await currentBookkeepingOwner(owner.userId, owner, phaseSignal(signal))
      signal.throwIfAborted()
      const existing = readPending(owner, row.id)
      if (existing) { setPending(existing); return await confirmAssignment(existing, signal) ? existing : null }
      const [invoice, bank] = await Promise.all([
        bookkeepingRequest<unknown>(owner, `/v1/invoices/${encodeURIComponent(chosen.id)}`, phaseSignal(signal)),
        bookkeepingRequest<unknown>(owner, `/v1/bookings/bank-transactions/${encodeURIComponent(row.id)}`, phaseSignal(signal)),
      ])
      signal.throwIfAborted()
      if (!validInvoice(invoice) || invoice.monthly_service !== false || !sameJson(invoiceSnapshot(invoice), chosen) ||
        !validBankDetail(bank, row.id) || !sourceAvailable(bank) || !sameBankSource(bank, row)) {
        setConfirmed(false)
        throw new BookkeepingUiError("Rechnung oder Kontobewegung haben sich geändert, es wurde keine Zahlung gesendet. Lade die Rechnungen neu, wähle die Rechnung erneut und bestätige.")
      }
      const intent: PendingAssignment = freeze(structuredClone({
        version: 1 as const, owner, bank, invoice: chosen,
        payload: { booking_id: bank.id, amount_eur: bank.amount_eur, paid_at: bank.booking_date, idempotency_key: crypto.randomUUID() },
      }))
      // Keep the in-memory intent even if persistence fails. Never mint a retry.
      setPending(intent); setConfirmed(false)
      storeNew(intent)
      signal.throwIfAborted()
      return await send(intent, signal) ? intent : null
    })
  }
  function recover(replay: boolean) {
    if (!pending || busy) return
    const intent = pending
    run(async (signal) => {
      assertStored(intent)
      const success = await confirmAssignment(intent, signal)
      if (success || !replay) return success ? intent : null
      // JSON null is not a failure proof; only an exact idempotent replay is safe.
      return await send(intent, signal) ? intent : null
    })
  }
  function reloadInvoices() {
    if (busy || pending) return
    setSelected(null); setConfirmed(false); setError(null); setRevision((value) => value + 1)
  }
  const selectionDisabled = busy || !storageReady || !!pending || completed
  // Display only: mirrors the overpayment split checked in confirmAssignment.
  const remainingAfter = selected && !selected.monthly_service ? Math.max(selected.remaining ?? 0, 0) - row.amount : 0
  const reloadButton = storageReady && <Tooltip>
    <TooltipTrigger render={<Button variant="ghost" size="icon" aria-label="Rechnungen neu laden und Auswahl zurücksetzen" disabled={selectionDisabled || invoices.loading} onClick={reloadInvoices} />}>
      <RefreshCwIcon />
    </TooltipTrigger>
    <TooltipContent>Neu laden und Auswahl zurücksetzen</TooltipContent>
  </Tooltip>
  return <BookkeepingDrawer title={pending ? "Zahlungsauftrag prüfen" : "Rechnung zuordnen"}
    description="Erfasst die Zahlung zur Rechnung. Ihre Journalentwürfe werden erst mit der Periodensperre festgeschrieben."
    opener={opener} onClosed={onClosed} busy={busy} dirty={!!pending || confirmed}
    footer={pending ? <>
      <Button variant="outline" className="h-auto min-h-8 whitespace-normal" disabled={busy || completed} onClick={() => recover(false)}>Gespeicherten Stand prüfen</Button>
      <Button className="h-auto min-h-8 whitespace-normal" disabled={busy || !replayAllowed || completed} onClick={() => recover(true)}>Denselben Auftrag fortsetzen</Button>
    </> : <Button className="h-auto min-h-8 whitespace-normal" disabled={!canPay} onClick={assign}>{busy ? "Prüft und erfasst …" : "Zahlung erfassen"}</Button>}>
    {error && <Alert variant="destructive"><AlertTitle>{pending ? "Zahlungsauftrag noch ungeklärt" : "Zuordnung nicht bestätigt"}</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
    {pending ? <>
      <Alert role="status"><AlertTitle>Offener Zahlungsauftrag aus dieser Sitzung</AlertTitle><AlertDescription>
        <p>Prüfe zuerst den gespeicherten Stand. Fortsetzen sendet denselben Auftrag unverändert, Schließen verwirft ihn nicht.</p>
        <p className="break-all text-xs">Auftrag: {pending.payload.idempotency_key}</p>
      </AlertDescription></Alert>
      <dl className="grid min-w-0 grid-cols-2 gap-3 text-sm sm:grid-cols-3">
        <div className="min-w-0"><dt className="text-muted-foreground">Rechnung</dt><dd className="break-words">{pending.invoice.number}</dd></div>
        <div><dt className="text-muted-foreground">Zahlung</dt><dd className="tabular-nums">{formatMoney(pending.bank.amount, pending.bank.currency)}</dd></div>
        <div><dt className="text-muted-foreground">Zahlungsdatum</dt><dd>{formatDate(pending.payload.paid_at)}</dd></div>
      </dl>
      <SourceLinks owner={owner} sources={[{ kind: "invoice", id: pending.invoice.id, label: pending.invoice.number ?? "Rechnungsdetails" }]} documents={[]} />
    </> : <>
      <Alert role="status"><AlertTitle>Erzeugt geschützte Journalentwürfe</AlertTitle><AlertDescription>Festgeschrieben werden sie erst mit der Periodensperre. Korrekturen laufen über die Rechnung, eine zweite Erlösbuchung entsteht nicht.</AlertDescription></Alert>
      {!available && <Alert role="status"><AlertTitle>Keine neue Zahlung aus dieser Kontobewegung</AlertTitle><AlertDescription>Das geht nur bei einem unbenutzten EUR-Zahlungseingang ohne Buchungen. Offene Aufträge kannst du weiter prüfen.</AlertDescription></Alert>}
      <FieldGroup>
        <Field data-disabled={selectionDisabled}>
          <FieldLabel htmlFor={`${id}-invoice`}>Finalisierte Rechnung</FieldLabel>
          <FieldDescription>Nach Nummer oder Kunde suchen.</FieldDescription>
          {!storageReady && !error ? <Skeleton className="h-10 w-full" /> : !invoices.loading && listError ?
            <Alert variant="destructive"><AlertTitle>Rechnungen nicht geladen</AlertTitle><AlertDescription>{listError}<Button variant="outline" className="w-fit" disabled={selectionDisabled} onClick={reloadInvoices}>Erneut laden</Button></AlertDescription></Alert> :
            <div className="flex min-w-0 items-center gap-2">
              {invoices.loading ? <Skeleton className="h-8 min-w-0 flex-1" /> :
                !payable.length ? <p className="min-w-0 flex-1 text-sm text-muted-foreground">Keine passende ausgestellte Rechnung vorhanden.</p> :
                  <Combobox items={payable} value={selected} disabled={selectionDisabled} onValueChange={(invoice) => { setSelected(invoice); setConfirmed(false); setError(null) }}
                    itemToStringLabel={(invoice) => [invoice.number ?? "Ohne Nummer", invoice.buyer_name].filter(Boolean).join(", ")}
                    isItemEqualToValue={(a, b) => a.id === b.id}
                    filter={(invoice, query) => `${invoice.number ?? ""} ${invoice.buyer_name ?? ""}`.toLocaleLowerCase("de-DE").includes(query.toLocaleLowerCase("de-DE"))}>
                    <ComboboxInput id={`${id}-invoice`} className="min-w-0 flex-1" disabled={selectionDisabled} placeholder="Rechnung suchen …" showClear />
                    <ComboboxContent><ComboboxEmpty>Keine passende Rechnung gefunden.</ComboboxEmpty><ComboboxList>{(invoice: PaymentInvoice) => <ComboboxItem key={invoice.id} value={invoice}>
                      <div className="flex min-w-0 flex-1 items-start justify-between gap-3 py-1">
                        <div className="flex min-w-0 flex-col gap-0.5">
                          <span className="flex flex-wrap items-center gap-2 break-words font-medium">{invoice.buyer_name || "Ohne Kunde"}{invoice.monthly_service && <Badge variant="outline">Monatsleistung</Badge>}</span>
                          <span className="break-words text-xs text-muted-foreground">{invoice.number} vom {formatDate(invoice.issue_date)}</span>
                        </div>
                        <div className="flex shrink-0 flex-col items-end gap-0.5 text-right">
                          <span className="tabular-nums">{formatMoney(invoice.gross_total)}</span>
                          <span className="text-xs text-muted-foreground tabular-nums">offen {formatMoney(invoice.remaining)}</span>
                        </div>
                      </div>
                    </ComboboxItem>}</ComboboxList></ComboboxContent>
                  </Combobox>}
              {reloadButton}
            </div>}
        </Field>
        {selected?.monthly_service ? <Alert role="status"><AlertTitle>Monatsleistung: eigener Zahlungsablauf</AlertTitle><AlertDescription>
          <p>Diese Rechnung braucht Positionsallokationen und Nachweise, deshalb wird hier keine Zahlung erfasst.</p>
          <SourceLinks owner={owner} sources={[{ kind: "invoice", id: selected.id, label: selected.number ?? "Rechnungsdetails" }]} documents={[]} />
        </AlertDescription></Alert> : selected && <>
          <Card size="sm" className="shrink-0">
            <CardHeader><CardTitle>Wirkung</CardTitle><CardDescription>Der gesamte Bankbetrag wird dieser Rechnung zugeordnet.</CardDescription></CardHeader>
            <CardContent>
              <dl className="grid min-w-0 grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="min-w-0"><dt className="text-muted-foreground">Rechnung</dt><dd className="break-words">{selected.number}</dd></div>
                <div><dt className="text-muted-foreground">Zahlung</dt><dd className="tabular-nums">{formatMoney(row.amount, row.currency)}</dd></div>
                <div><dt className="text-muted-foreground">Zahlungsdatum</dt><dd>{formatDate(row.booking_date)}</dd></div>
                {remainingAfter < 0
                  ? <div><dt className="text-muted-foreground">Überzahlung</dt><dd className="tabular-nums">{formatMoney(-remainingAfter, row.currency)}</dd></div>
                  : <div><dt className="text-muted-foreground">Danach offen</dt><dd className="tabular-nums">{formatMoney(remainingAfter, row.currency)}</dd></div>}
              </dl>
            </CardContent>
          </Card>
          <Field orientation="horizontal" data-disabled={selectionDisabled || !available}>
            <Checkbox id={`${id}-confirm`} checked={confirmed} disabled={selectionDisabled || !available} onCheckedChange={setConfirmed} />
            <FieldLabel htmlFor={`${id}-confirm`}>Ich habe Rechnung, Betrag und Datum geprüft und erfasse die Zahlung.</FieldLabel>
          </Field>
        </>}
      </FieldGroup>
    </>}
  </BookkeepingDrawer>
}
