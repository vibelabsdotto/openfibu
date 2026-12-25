import { type JournalGeneration } from "@/lib/bookkeeping-api"
import { documentAmountMinor } from "@/lib/documents"
import { sameTaxFields, validTaxFields, type TaxFields } from "@/lib/tax-model"
import { type Sphere } from "@/lib/nonprofit"
import { type RemovalBlockSource } from "@/lib/removal-api"

/**
 * Lesemodell für erfasste Umsätze (`/v1/bookings/bank-transactions`).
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
  /** Server: bei `bank_import` der Importlauf, den man zurücknehmen kann. */
  delete_block_source?: RemovalBlockSource | null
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
  /** Importlauf, aus dem der Umsatz stammt; null ohne Bankabruf. */
  import_run_id?: string | null
  bank_account: BankAccountRef | null
  bank_coa_id: string | null
  documents: BankDocumentRef[]
  /** Belege an zugeordneten Buchungen (Herkunft „über Buchung“), ohne Bankimport-Nachweis. */
  entry_documents?: Array<BankDocumentRef & { booking_id: string }>
  /** Server: direkter Beleg oder Beleg an einer zugeordneten Buchung. Gleicher Ausdruck wie der Filter. */
  has_documents?: boolean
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
  /** Herleitung, getrennt vom Buchungstext. Leer ohne Herleitung. */
  rationale?: string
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
  /** Bankbetrag; der Server teilt ihn in Netto und Steuer auf. */
  gross_amount_eur?: string
  /** Nettobetrag, nur in Aufträgen, die vor dem Bankbetrag begonnen wurden. */
  amount_eur?: string
  coa_id: string | null
  counter_coa_id: string | null
  notes: string
  booking_date: string
  tax_date: string | null
  document_id: string | null
  /** Herleitung (Begründung, Kursrechnung). Nur beim Speichern gesendet; zählt zur Wiederholung, nicht zum Fingerprint. */
  rationale?: string
  /** Bereich bei gemeinnützigen Körperschaften. Nur beim Speichern gesendet, wie die Herleitung. */
  sphere?: Sphere
} & Omit<TaxFields, "tax_model_version" | "tax_rule_version">

/** Höchstlänge der Herleitung laut API (`bookings.rationale`). */
export const RATIONALE_MAX = 4000
/** Herleitung für den Speicher-Payload: getrimmt, leer entfällt (gleicher Digest wie ohne Feld). */
export function rationalePayload(value: string): { rationale?: string } {
  const text = value.trim()
  return text ? { rationale: text } : {}
}
export function validRationale(value: unknown) {
  return value === undefined || (typeof value === "string" && value.length <= RATIONALE_MAX)
}

/** Bestätigungstext: Einzeln löschbar sind nur Umsätze ohne Import und ohne Buchungen daran (DELETE, kein Archiv). */
export const bankRemovalDescription = "Der Umsatz wird gelöscht. Er stammt nicht aus einem Bankabruf und hat keine Buchungen. Der tatsächliche Geldfluss bleibt unverändert, Belege und Historie bleiben erhalten."

/** Offene Verbindlichkeit aus einem Beleg (`liabilities` der Kandidatenliste). */
export type LiabilitySettlement = {
  document_id: string
  document_number: string
  document_date: string
  document_info: string
  account: BankAccountDisplay & { framework: string }
  currency: string
  open_amount: number
  open_amount_eur: string
  matches_remainder: boolean
  entries: Array<{
    id: string
    booking_date: string
    lifecycle: string
    posting_kind: string
    amount: number
    amount_eur: string
    notes: string
    debit_account_number: string | null
    credit_account_number: string | null
  }>
}

export type BankCandidates = {
  bank_id: string
  items: EntryCandidate[]
  liabilities?: LiabilitySettlement[]
}

export function validLiability(value: unknown): value is LiabilitySettlement {
  const item = value as LiabilitySettlement
  return !!item && uuid(item.document_id) && typeof item.document_number === "string" &&
    !!item.account && uuid(item.account.id) && typeof item.account.number === "string" &&
    integer(item.open_amount) && item.open_amount > 0 && typeof item.matches_remainder === "boolean" &&
    typeof item.currency === "string" && Array.isArray(item.entries)
}

/** Belege eines Umsatzes: direkt am Umsatz und über zugeordnete Buchungen, ohne Doppelte. */
export function transactionReceipts(row: BankTransactionRow, exclude: string[] = []) {
  const seen = new Set(exclude)
  const result: Array<BankDocumentRef & { via_booking_id: string | null }> = []
  for (const doc of row.documents) {
    if (doc.kind === "bank_source" || seen.has(doc.id)) continue
    seen.add(doc.id); result.push({ ...doc, via_booking_id: null })
  }
  for (const doc of row.entry_documents ?? []) {
    if (doc.kind === "bank_source" || seen.has(doc.id)) continue
    seen.add(doc.id); result.push({ ...doc, via_booking_id: doc.booking_id })
  }
  return result
}

export type KontierungPreview = {
  bank_id: string
  settlement?: LiabilitySettlement | null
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
  unposted: "Entwurf",
  partial: "Teilweise festgeschrieben",
  posted: "Festgeschrieben",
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
    (row.import_run_id == null || uuid(row.import_run_id)) &&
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
    (entry.rationale === undefined || typeof entry.rationale === "string") &&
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

/**
 * Exakter Betrag als Text (21,42 / 1.500,00 / 1500.00) für Belege ohne eigenen
 * Betrag. `minor` in Minor-Units (SCALE=4); es wird nichts geparst oder geraten.
 */
export function amountPattern(minor: number): RegExp | null {
  if (!Number.isSafeInteger(minor) || minor === 0) return null
  const cents = Math.floor((Math.abs(minor) + 50) / 100)
  const whole = String(Math.floor(cents / 100))
  const fraction = String(cents % 100).padStart(2, "0")
  const group = (separator: string) => whole.replace(/\B(?=(\d{3})+(?!\d))/g, separator)
  const variants = new Set([`${whole},${fraction}`, `${group(".")},${fraction}`, `${whole}.${fraction}`, `${group(",")}.${fraction}`])
  const escaped = [...variants].map((value) => value.replace(/\./g, "\\."))
  return new RegExp(`(?<![\\d.,])(?:${escaped.join("|")})(?![.,]?\\d)`)
}

/**
 * Betrag, Währung und Gegenpartei eines Belegs, falls der Server sie liefert.
 * Betrag über `documentAmountMinor` (Minor-Units SCALE=4, brutto, in `currency`).
 */
export function receiptFacts(doc: object): { amount: number | null; currency: string | null; counterparty: string | null } {
  const value = doc as Record<string, unknown>
  const text = (field: unknown) => typeof field === "string" && field.trim() ? field.trim() : null
  const amount = documentAmountMinor({
    total_amount: typeof value.total_amount === "number" && Number.isSafeInteger(value.total_amount) ? value.total_amount : null,
    total_amount_eur: typeof value.total_amount_eur === "string" ? value.total_amount_eur : null,
  })
  return { amount: amount !== null && Number.isSafeInteger(amount) ? amount : null, currency: text(value.currency)?.toUpperCase() ?? null, counterparty: text(value.counterparty) }
}

const receiptDayMs = 86_400_000
/** Bis zu dieser Abweichung (Anteil am Umsatz) gilt ein Belegbetrag als nah. */
const nearShare = 0.1

function receiptDayDistance(a: string, b: string) {
  const x = Date.parse(`${a.slice(0, 10)}T00:00:00Z`)
  const y = Date.parse(`${b.slice(0, 10)}T00:00:00Z`)
  return Number.isFinite(x) && Number.isFinite(y) ? Math.round(Math.abs(x - y) / receiptDayMs) : Infinity
}

function ascending(a: number, b: number) {
  return a === b ? 0 : a < b ? -1 : 1
}

export type ReceiptFit<T> = {
  doc: T
  /** |Belegbetrag − Umsatz| in Minor-Units; null ohne Betrag oder bei anderer Währung. */
  amountDiff: number | null
  /** Betrag gleich (gleiche Währung) oder exakter Betragstext in Beschreibung/Dateiname. */
  amountMatch: boolean
  /** Gleiche Währung, Abweichung höchstens 10 % des Umsatzes. */
  amountNear: boolean
  /** Beleg hat einen Betrag in anderer Währung; dann zählt nur das Datum. */
  foreign: boolean
  days: number
  counterpartyMatch: boolean
}

/**
 * Belege für eine Zahlung ordnen, passende zuerst. `target.amount` ist der
 * Umsatzbetrag in Minor-Units (SCALE=4, Vorzeichen egal), `target.currency`
 * seine Währung (Standard EUR).
 *
 * Reihenfolge: (1) Betrag passt genau, (2) Betrag nah, aufsteigend nach
 * |Betrag − Umsatz|, (3) alle übrigen: andere Währung, ohne Betrag oder weit
 * weg. Innerhalb jeder Stufe: Gegenpartei passt, Datumsnähe, unverknüpft vor
 * verknüpft, neueres Datum. Beträge werden nur bei gleicher Währung
 * verglichen, nie umgerechnet. Die Eingabe bleibt unverändert.
 */
export function rankReceiptCandidates<T extends { id: string; date: string; links: { type: string; id: string }[]; info?: string; filename?: string; number?: string }>(
  docs: T[],
  target: { amount: number; date: string; counterparty?: string; currency?: string },
): ReceiptFit<T>[] {
  const pattern = amountPattern(target.amount)
  const wanted = target.counterparty?.trim().toLocaleLowerCase("de-DE") ?? ""
  const currency = (target.currency || "EUR").toUpperCase()
  const base = Math.abs(target.amount)
  const ranked = docs.map((doc) => {
    const facts = receiptFacts(doc)
    const foreign = facts.amount !== null && (facts.currency ?? "EUR") !== currency
    const amountDiff = facts.amount !== null && !foreign && Number.isSafeInteger(target.amount) ? Math.abs(Math.abs(facts.amount) - base) : null
    // Betragstext nur, wenn der Beleg keinen eigenen Betrag hat.
    const textMatch = facts.amount === null && !!pattern && pattern.test(`${doc.info ?? ""} ${doc.filename ?? ""}`)
    const amountMatch = amountDiff === 0 || textMatch
    const amountNear = amountDiff !== null && !amountMatch && amountDiff <= base * nearShare
    const party = facts.counterparty?.toLocaleLowerCase("de-DE") ?? ""
    const counterpartyMatch = wanted.length >= 3 && ((!!party && (party.includes(wanted) || (party.length >= 3 && wanted.includes(party))))
      || (doc.info ?? "").toLocaleLowerCase("de-DE").includes(wanted))
    return {
      doc, amountDiff, amountMatch, amountNear, foreign, days: receiptDayDistance(doc.date, target.date), counterpartyMatch,
      tier: amountMatch ? 0 : amountNear ? 1 : 2, linked: doc.links.length > 0,
    }
  })
  ranked.sort((a, b) => a.tier - b.tier
    || (a.tier === 1 ? ascending(a.amountDiff!, b.amountDiff!) : 0)
    || Number(b.counterpartyMatch) - Number(a.counterpartyMatch)
    || ascending(a.days, b.days)
    || Number(a.linked) - Number(b.linked)
    || b.doc.date.localeCompare(a.doc.date))
  return ranked.map(({ doc, amountDiff, amountMatch, amountNear, foreign, days, counterpartyMatch }) => ({ doc, amountDiff, amountMatch, amountNear, foreign, days, counterpartyMatch }))
}
