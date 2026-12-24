import { apiFetch } from "./changes"

/** GET /v1/closings/years/:year. Amounts are minor units, answers are euros.
 * The API decides everything: open points, proposals, taxes and packages. */
export type ItemStatus = "open" | "done" | "not_applicable"
export type AnnualItem = {
  key: string
  group: string
  title: string
  check: "books" | "person"
  status: ItemStatus
  missing: string[]
  reason: string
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
type AnnualCommon = {
  year: number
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
  next: { title: string; text: string; link: string } | null
}
export type BalanceYear = AnnualCommon & {
  kind?: undefined
  resolution: Resolution | null
  adjustments: { label: string; amount: number }[] | null
  account_positions: Record<string, string>
  position_options: { number: string; name: string; options: { position: string; label: string }[] }[]
  deferrals: Deferral[] | null
  proposals: AnnualProposal[]
}
/** A company without a balance sheet. */
export type CashYear = AnnualCommon & {
  kind: "cash"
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
export type AnnualUnsupported = { year: number; supported: false; code: string; message: string }
export type InputKind = "answers" | "adjustments" | "deferrals" | "account_positions" | "resolution" | "euer_lines" | "partner_amounts"

export class AnnualClosingError extends Error {}

const base = "/v1/closings"

async function request<T>(path: string, method = "GET", body?: object): Promise<T> {
  let response: Response
  try {
    response = await apiFetch(path, {
      method,
      credentials: "same-origin",
      mode: "same-origin",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(60_000),
      ...(body ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } } : {}),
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

const yearPath = (year: number) => `${base}/years/${year}`
export const readAnnualYear = (year: number | null) =>
  request<AnnualYear | AnnualUnsupported>(year === null ? `${base}/years` : yearPath(year))
export const saveAnnualInput = (year: number, kind: InputKind, data: object) =>
  request<AnnualYear>(`${yearPath(year)}/inputs`, "PUT", { kind, data })
export const saveAnnualItem = (year: number, item: { key: string; status: ItemStatus; reason?: string; fingerprint?: string }) =>
  request<AnnualYear>(`${yearPath(year)}/items`, "PUT", item)
export const bookProposal = (year: number, key: string) =>
  request<AnnualYear>(`${yearPath(year)}/proposals/${encodeURIComponent(key)}`, "POST")
export const freezeAnnual = (year: number, reason: string, replaces?: string) =>
  request<{ id: string }>(base, "POST", { year, reason, ...(replaces ? { replaces_id: replaces } : {}) })
export const signAnnual = (id: string, documentId: string, reference: string, label: string) =>
  request<{ id: string }>(`${base}/${id}/events`, "POST", {
    type: "approved_preparation", document_id: documentId, reference, note: `${label}, unterschrieben`,
  })
export const submitAnnual = (id: string, input: { package: string; submitted_on: string; document_id: string; reference?: string }) =>
  request<AnnualYear>(`${base}/${id}/submissions`, "POST", input)

export const draftFileUrl = (year: number, name: string) => `${yearPath(year)}/files/${encodeURIComponent(name)}`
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
