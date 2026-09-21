import { type JournalGeneration } from "@/lib/bookkeeping-api"
import { sameTaxFields, validTaxFields, type TaxFields } from "@/lib/tax-model"

/**
 * Lesemodell für erfasste Kontobewegungen (`/v1/bookings/bank-transactions`).
 *
 * Der Server liefert die fachlichen Statuswerte; der Browser leitet keine
 * zweite Kontierungs- oder Steuerlogik daraus ab. Alles hier ist Anzeige.
 */

export type AllocationStatus = "unassigned" | "partial" | "complete"
export type JournalStatus = "unposted" | "partial" | "posted"

export type BankAccountRef = {
  id: string
  name: string
  skr_account: string
  coa_id: string | null
}

export type BankDocumentRef = {
  id: string
  kind?: "document" | "bank_source" | "invoice_attachment"
  number: string
  date: string
  filename: string
  info: string
}

export type BankAccountOption = {
  id: string
  name: string
  holder: string
  iban: string
  bic: string
  bank_name: string
  skr_account: string
  is_cash: boolean
}

export type BankTransactionRow = {
  id: string
  archived?: boolean
  archived_at?: string | null
  can_delete?: boolean
  delete_block_reason?: string | null
  booking_date: string
  amount: number
  amount_eur: string
  currency: string
  notes: string
  document_number: string
  counterparty_name: string
  counterparty_iban: string
  purpose: string
  bank_reference: string | null
  bank_account: BankAccountRef | null
  bank_coa_id: string | null
  documents: BankDocumentRef[]
  allocation_status: AllocationStatus
  allocation_valid?: boolean
  journal_status: JournalStatus
  allocated: number
  remainder: number
  remainder_eur: string
  created_at: string
  updated_at: string
}

export type BankAccountDisplay = { id: string; number: string; name: string }

export type BankTransactionEntry = TaxFields & JournalGeneration & {
  id: string
  archived?: boolean
  parent_booking_id: string | null
  lifecycle: "draft" | "posted" | "reversed"
  posting_kind: string
  booking_date: string
  amount: number
  amount_eur: string
  tax_amount: number
  tax_amount_eur: string
  currency: string
  document_number: string
  notes: string
  coa_id: string | null
  counter_coa_id: string | null
  debit_account: BankAccountDisplay | null
  credit_account: BankAccountDisplay | null
  posted_at: string | null
  document_ids: string[]
  allocation_effect: number
}

export type BankTransactionDetail = BankTransactionRow & {
  entries: BankTransactionEntry[]
  import_source?: { run_id: string; transaction_id: string; document_id: string } | null
}

export type BankTransactionList = {
  items: BankTransactionRow[]
  total: number
  page: number
  page_size: number
}

export type EntryCandidate = {
  id: string
  booking_date: string
  amount: number
  amount_eur: string
  currency: string
  document_number: string
  notes: string
  lifecycle: string
  posting_kind: string
  coa_id: string | null
  counter_coa_id: string | null
  debit_account: BankAccountDisplay | null
  credit_account: BankAccountDisplay | null
  document_count: number
}

export type KontierungDraft = TaxFields & {
  amount: number
  tax_amount: number
  currency: string
  booking_date: string
  tax_date: string | null
  coa_id: string | null
  counter_coa_id: string | null
  notes: string
  document_id: string | null
}
export type KontierungPayload = {
  bank_id: string
  amount_eur: string
  coa_id: string | null
  counter_coa_id: string | null
  notes: string
  booking_date: string
  tax_date: string | null
  document_id: string | null
} & Omit<TaxFields, "tax_model_version" | "tax_rule_version">

export type KontierungPreview = {
  bank_id: string
  fingerprint: string
  draft: KontierungDraft | null
  effect: {
    amount: number
    amount_eur: string
    tax_amount: number
    tax_amount_eur: string
    currency: string
    bank_effect: number
    tax_components_expected: boolean
  }
  accounts: {
    debit: BankAccountDisplay | null
    credit: BankAccountDisplay | null
    bank: BankAccountDisplay | null
  }
  positions: { coa_id: string; counter_coa_id: string; amount: number; amount_eur: string }[]
  can_save: boolean
  blocking_issues: { code: string; message: string }[]
  warning_issues: { code: string; message: string }[]
  tax: Omit<TaxFields, "posting_kind">
}

export type BankSuggestion = {
  bank_id: string
  coa_id: string | null
  tax_rate: number | null
  document_number: string
  amount: number
  amount_eur: string
  source: { kind: "iban" | "contact"; id: string; label: string } | null
  missing: string | null
} & Partial<TaxFields> & {
    entries: Array<{
      coa_id: string | null
      tax_rate: number | null
      amount: number
      amount_eur: string
      document_number: string
    }>
  }

export const allocationLabels: Record<AllocationStatus, string> = {
  unassigned: "Nicht zugeordnet",
  partial: "Teilweise zugeordnet",
  complete: "Vollständig zugeordnet",
}

export const journalStatusLabels: Record<JournalStatus, string> = {
  unposted: "Ungebucht",
  partial: "Teilweise gebucht",
  posted: "Gebucht",
}

export const suggestionMissingLabels: Record<string, string> = {
  keine_belastbare_grundlage:
    "Keine passende festgeschriebene Buchung desselben Empfängers gefunden. Die Kontierung muss manuell erfolgen.",
  historische_quelle_ohne_steuerfall:
    "Die gefundene Historie hat keinen bestätigten Steuerfall und ist deshalb keine Vorlage.",
  keine_passende_rechnung: "Keine passende offene Rechnung gefunden.",
}

const uuid = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)

function integer(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value)
}

function validRow(value: unknown): value is BankTransactionRow {
  const row = value as BankTransactionRow
  return (
    !!row &&
    uuid(row.id) &&
    typeof row.booking_date === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(row.booking_date) &&
    integer(row.amount) &&
    typeof row.amount_eur === "string" &&
    typeof row.currency === "string" &&
    typeof row.notes === "string" &&
    Array.isArray(row.documents) &&
    ["unassigned", "partial", "complete"].includes(row.allocation_status) &&
    ["unposted", "partial", "posted"].includes(row.journal_status) &&
    integer(row.allocated) &&
    integer(row.remainder)
  )
}

function validEntry(value: unknown): value is BankTransactionEntry {
  const entry = value as BankTransactionEntry
  return (
    !!entry &&
    uuid(entry.id) &&
    ["draft", "posted", "reversed"].includes(entry.lifecycle) &&
    typeof entry.posting_kind === "string" &&
    typeof entry.booking_date === "string" &&
    integer(entry.amount) &&
    integer(entry.tax_amount) &&
    typeof entry.amount_eur === "string" &&
    Array.isArray(entry.document_ids) &&
    validTaxFields(entry)
  )
}

export function validBankList(value: unknown): value is BankTransactionList {
  const list = value as BankTransactionList
  return (
    !!list &&
    Array.isArray(list.items) &&
    list.items.every(validRow) &&
    integer(list.total) &&
    list.total >= list.items.length &&
    integer(list.page) &&
    integer(list.page_size) &&
    new Set(list.items.map((row) => row.id)).size === list.items.length
  )
}

export function validBankDetail(value: unknown, id: string): value is BankTransactionDetail {
  const detail = value as BankTransactionDetail
  return (
    validRow(detail) &&
    detail.id === id &&
    (detail.import_source == null || (uuid(detail.import_source.run_id) && uuid(detail.import_source.transaction_id) && uuid(detail.import_source.document_id))) &&
    Array.isArray(detail.entries) &&
    detail.entries.every(validEntry) &&
    new Set(detail.entries.map((entry) => entry.id)).size === detail.entries.length &&
    (detail.bank_coa_id === null || uuid(detail.bank_coa_id))
  )
}

export function validKontierungDraft(value: unknown): value is KontierungDraft {
  const draft = value as KontierungDraft
  return !!draft && validTaxFields(draft) && integer(draft.amount) && integer(draft.tax_amount) &&
    typeof draft.currency === "string" && typeof draft.booking_date === "string" &&
    (draft.tax_date === null || typeof draft.tax_date === "string") &&
    (draft.coa_id === null || uuid(draft.coa_id)) && (draft.counter_coa_id === null || uuid(draft.counter_coa_id)) &&
    typeof draft.notes === "string" && (draft.document_id === null || uuid(draft.document_id))
}

export function validKontierungPreview(value: unknown, bankId: string): value is KontierungPreview {
  const preview = value as KontierungPreview
  return (
    !!preview &&
    preview.bank_id === bankId &&
    typeof preview.fingerprint === "string" && /^[a-f0-9]{64}$/i.test(preview.fingerprint) &&
    (preview.draft === null ? preview.can_save === false : validKontierungDraft(preview.draft)) &&
    !!preview.effect &&
    integer(preview.effect.amount) &&
    integer(preview.effect.tax_amount) &&
    typeof preview.effect.tax_components_expected === "boolean" &&
    typeof preview.can_save === "boolean" &&
    Array.isArray(preview.blocking_issues) &&
    Array.isArray(preview.warning_issues) &&
    Array.isArray(preview.positions) &&
    !!preview.draft && validTaxFields({ ...preview.tax, posting_kind: preview.draft.posting_kind }) &&
    sameTaxFields({ ...preview.tax, posting_kind: preview.draft.posting_kind }, preview.draft) &&
    !!preview.accounts && integer(preview.effect.bank_effect) && typeof preview.effect.currency === "string" &&
    preview.draft.amount === preview.effect.amount && preview.draft.tax_amount === preview.effect.tax_amount &&
    preview.draft.currency === preview.effect.currency && (!preview.can_save || preview.blocking_issues.length === 0)
  )
}
