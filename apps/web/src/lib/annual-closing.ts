import { apiFetch } from "./changes"

/** GET /v1/closings/years/:year. Amounts are minor units, answers are euros.
 * The API decides everything: open points, proposals, taxes and packages. */
export type ItemStatus = "open" | "done" | "not_applicable"
export type AnnualItem = {
  key: string
  group: string
  title: string
  check: "books" | "person"
  before_taxes: boolean
  status: ItemStatus
  missing: string[]
  reason: string
  confirmed: boolean
  changed: boolean
  figures: { label: string; amount?: number; text?: string }[]
  fingerprint: string
  link: string
}
export type AnswerValue = string | number | boolean
export type AnnualQuestion = {
  key: string
  group: string
  type: "yes_no" | "amount" | "text" | "date" | "number" | "choice"
  label: string
  hint?: string
  detail?: string
  options?: { value: string; label: string }[]
  optional?: true
  answered: boolean
}
export type AnnualProposal = {
  key: string
  item: string
  title: string
  reason: string
  date: string
  debit: string
  credit: string
  amount: number
  status: "open" | "waiting" | "draft"
  note?: string
  /** The draft has another amount and must go first. */
  differs?: boolean
  /** Only the lock of this month holds it up. */
  locked_period?: string
  /** Posted entry that "Alles buchen" reverses in the same step. */
  replaces?: string
  booking_id?: string
}
export type AnnualFile = { name: string; label: string }
export type AnnualPackage = {
  key: string
  order: number
  title: string
  recipient: string
  needed: boolean
  reason: string
  can_skip: boolean
  ready: boolean
  missing: string[]
  due_on: string | null
  due_basis: string
  place: string
  url: string | null
  access: string
  cost: string
  steps: string[]
  files: AnnualFile[]
}
export type AnnualSubmission = {
  id: string
  closing_id: string
  version: number
  kind: string
  recipient: string
  submitted_on: string
  document_id: string
  reference: string
  note: string
  replaced: boolean
  files: { name: string }[]
}
export type Deferral = { label: string; side: "prepaid" | "income"; account: string; amount: number }
/** `amount` changes the result of the year, `earlier` the one of the years before. */
export type Adjustment = { label: string; amount: number; position?: string; earlier?: number }
export type Resolution = { prepared_on: string | null; adopted_on: string | null; place: string; other_reserves: number; distribution: number }
export type AnnualFrozen = {
  id: string
  version: number
  status: "prepared" | "approved_preparation" | "rejected"
  archived: boolean
  created_at: string
  current: boolean
  packages: AnnualPackage[]
  documents: AnnualFile[]
}
export type AssetGroupAccount = { account: string; name: string }
export type EntryRule = { key: string; group: string; label: string; hint?: string; signed?: true }
export type PartnerAmount = { partner_id: string; prior: number; special: number; share: number | null }
/** What the form for signature and resolution asks for this legal form. */
type ResolutionFields = { prepared_hint: string | null; adopted: string | null; adopted_hint: string; distribution: boolean; other_reserves: boolean; legal_reserve: boolean }
type AnnualCommon = {
  year: number
  /** Last days to choose from, where several fiscal years end in the year. */
  choices?: string[]
  supported: true
  over: boolean
  labels: { item_groups: Record<string, string>; question_groups: Record<string, string> }
  period: { from: string; to: string; short: boolean }
  company: { name: string }
  questions: AnnualQuestion[]
  answers: Record<string, AnswerValue>
  suggestions: Record<string, string | number>
  items: AnnualItem[]
  packages: AnnualPackage[]
  accounts_ready: boolean
  submission_ready: boolean
  documents: AnnualFile[]
  /** What has to be signed before handing in; null: nothing. */
  signature: { label: string; title: string; text: string; document: string } | null
  closing: AnnualFrozen | null
  submissions: AnnualSubmission[]
  /** The E-Bilanz can be sent from here. */
  ebilanz_sending?: boolean
  next: { title: string; text: string; link: string } | null
}
export type BalanceYear = AnnualCommon & {
  kind?: undefined
  labels: { resolution: ResolutionFields }
  resolution: Resolution | null
  adjustments: Adjustment[] | null
  account_positions: Record<string, string>
  /** suggestions are the few that probably fit, options the whole list. */
  position_options: { number: string; name: string; suggestions: { position: string; label: string }[]; options: { position: string; label: string }[] }[]
  deferrals: Deferral[] | null
  proposals: AnnualProposal[]
}
/** A company without a balance sheet. */
export type CashYear = AnnualCommon & {
  kind: "cash"
  /** Tax the bank kept back from interest and nobody booked. */
  proposals?: AnnualProposal[]
  entries: { key: string; amount: number }[] | null
  entry_rules: EntryRule[]
  partners: { partner_id: string; name: string }[]
  partner_amounts: PartnerAmount[] | null
  register: { open: AssetGroupAccount[] }
  asset_schedule: { rows: AssetGroupAccount[] }
  asset_groups: Record<string, string>
  asset_group_options: Record<string, string>
}
export type AnnualYear = BalanceYear | CashYear
export type AnnualUnsupported = { year: number; choices?: undefined; supported: false; code: string; message: string; link?: string }
export type InputKind = "answers" | "adjustments" | "deferrals" | "account_positions" | "resolution" | "euer_lines" | "partner_amounts"

export class AnnualClosingError extends Error {}

const base = "/v1/closings"

export async function closingRequest<T>(path: string, method = "GET", body?: object, timeout = 60_000): Promise<T> {
  let response: Response
  try {
    response = await apiFetch(path, {
      method,
      credentials: "same-origin",
      mode: "same-origin",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(timeout),
      ...(body instanceof FormData ? { body } : body ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } } : {}),
    })
  } catch {
    throw new AnnualClosingError("Die Verbindung wurde unterbrochen. Lade neu und prüfe den Stand.")
  }
  const data = (await response.json().catch(() => null)) as Record<string, unknown> | null
  if (response.ok && data) return data as T
  if (typeof data?.message === "string") throw new AnnualClosingError(data.message)
  throw new AnnualClosingError(
    data?.error === "owner_only" ? "Nur der Inhaber kann den Abschluss bearbeiten."
      : data?.error === "closing_stale" || data?.error === "closing_version_conflict" ? "Der Stand hat sich geändert. Lade neu und halte ihn noch einmal fest."
        : data?.error === "period_locked" ? "Der Monat ist gesperrt. Öffne ihn unter Monate."
          : response.status === 401 ? "Deine Sitzung ist abgelaufen. Bitte erneut anmelden."
            : `Das hat nicht geklappt (${typeof data?.error === "string" ? data.error : response.status}).`,
  )
}

/** `ends_on` names one of several fiscal years that end in the same year. */
export type YearKey = { year: number; ends_on?: string }
export const keyOf = (data: AnnualYear): YearKey => ({ year: data.year, ...(data.choices?.length ? { ends_on: data.period.to } : {}) })
export const yearPath = (key: YearKey, path = "") => `${base}/years/${key.year}${path}${key.ends_on ? `?ends_on=${key.ends_on}` : ""}`
export const readAnnualYear = (key: YearKey | null) =>
  closingRequest<AnnualYear | AnnualUnsupported>(key === null ? `${base}/years` : yearPath(key))
export const saveAnnualInput = (year: YearKey, kind: InputKind, data: object) =>
  closingRequest<AnnualYear>(yearPath(year, "/inputs"), "PUT", { kind, data })
export const saveAnnualItem = (year: YearKey, item: { key: string; status: ItemStatus; reason?: string; fingerprint?: string }) =>
  closingRequest<AnnualYear>(yearPath(year, "/items"), "PUT", item)
export const bookProposal = (year: YearKey, key: string) =>
  closingRequest<AnnualYear>(yearPath(year, `/proposals/${encodeURIComponent(key)}`), "POST")
/** Vouchers, entries and the lock of their months in one step. */
export const bookAllProposals = (year: YearKey, shown: readonly AnnualProposal[], reason?: string) =>
  closingRequest<AnnualYear>(yearPath(year, "/proposals"), "POST", { expected: shown.map((proposal) => `${proposal.key}:${proposal.amount}`), ...(reason ? { reason } : {}) }, 120_000)
/** What the one step books now; the rest follows from it or waits. */
export const bookable = (proposal: AnnualProposal) =>
  proposal.status === "open" || (proposal.status === "waiting" && !!proposal.locked_period) || (proposal.status === "draft" && !proposal.differs)
export const freezeAnnual = (year: YearKey, reason: string, replaces?: string) =>
  closingRequest<{ id: string }>(base, "POST", { ...year, reason, ...(replaces ? { replaces_id: replaces } : {}) })
export const signAnnual = (id: string, documentId: string, reference: string, label: string) =>
  closingRequest<{ id: string }>(`${base}/${id}/events`, "POST", {
    type: "approved_preparation", document_id: documentId, reference, note: `${label}, unterschrieben`,
  })
export const submitAnnual = (id: string, input: { package: string; submitted_on: string; document_id: string; reference?: string }) =>
  closingRequest<AnnualYear>(`${base}/${id}/submissions`, "POST", input)

export const draftFileUrl = (year: YearKey, name: string) => yearPath(year, `/files/${encodeURIComponent(name)}`)
export const closingFileUrl = (id: string, name: string) => `${base}/${id}/files/${encodeURIComponent(name)}`
export const submissionFileUrl = (id: string, name: string) => `${base}/submissions/${id}/files/${encodeURIComponent(name)}`

/** "1.234,50" and "1234.5" are the same amount, null is not an amount. */
export function parseEuro(value: string): number | null {
  const text = value.trim().replace(/\s|€/g, "")
  if (!/^-?\d{1,3}(\.\d{3})*(,\d{1,2})?$|^-?\d+([.,]\d{1,2})?$/.test(text)) return null
  const plain = text.includes(",") || /^-?\d{1,3}(\.\d{3})+$/.test(text) ? text.replaceAll(".", "").replace(",", ".") : text
  return Number(plain)
}
export const euroText = (value: number) =>
  value.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false })

/** The submission that counts for a package: the newest that nothing replaced. */
export const submissionOf = (year: AnnualYear, key: string) =>
  year.submissions.findLast((s) => s.kind === key && !s.replaced) ?? null
