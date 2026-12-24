import type { CompanyProfileState } from "@/lib/legal-forms"

// Wire types of GET /v1/reports/statements, /v1/reports/capital-accounts and
// /v1/appropriations. Amounts are minor units; requests carry EUR.
export type FiscalYear = { year: number; from: string; to: string; short: boolean }
export type Finding = { code: string; message: string }
export type AccountShare = { number: string; name: string; amount: number }
export type StatementLine = { key: string; number: string; label: string; depth: 1 | 2 | 3; amount: number; accounts: AccountShare[]; memos: { label: string; amount: number }[] }
export type IncomeLine = { key: string; number: string; label: string; heading?: string; sign: 1 | -1; amount: number; accounts: AccountShare[] }
export type SizeClass = "micro" | "small" | "medium" | "large"
export type Statements = {
  fiscal_year: FiscalYear
  legal_form_label: string
  profit_method: "euer" | "balance" | "records"
  size_class: { applied: SizeClass | null; source: "none" | "profile" | "computed" }
  assets: StatementLine[]
  liabilities: StatementLine[]
  income: IncomeLine[]
  result_use: { key: string; label: string; amount: number }[]
  totals: { assets: number; liabilities: number }
  figures: { result: number }
  issues: { code: string; message: string; accounts: AccountShare[] }[]
  draft_issues: number
  skipped_foreign: number
}

export type CapitalColumns = { opening: number; contributions: number; withdrawals: number; remuneration: number; result: number; closing: number }
export type CapitalAccounts = {
  supported: boolean
  fiscal_year: FiscalYear
  legal_form_label: string
  partners: { partner_id: string | null; name: string; role: string; accounts: string[]; capital: CapitalColumns; current: (CapitalColumns & { accounts: string[] }) | null; result_share: number; hints: Finding[] }[]
  total: CapitalColumns
  undistributed: number
  warnings: Finding[]
}

export type ReserveLine = { key: string; label: string; account: string; balance: number; add: number; release: number; required: number; basis: string | null; can_add: boolean; can_release: boolean }
export type PartnerLine = { partner_id: string | null; name: string; role: string; weight: number; advance: number; rounding: number; share: number; total: number; bookings: { account: string; amount: number }[] }
export type RecipientLine = { partner_id: string | null; name: string; gross: number; capital_gains_tax: number; solidarity: number; church_tax: number; church_rate: ChurchRate; church_community: string; net: number }
export type ChurchRate = 0 | 8 | 9
export type PlannedBooking = { date: string; debit: string; credit: string; amount: number; text: string }
export type Proposal = {
  supported: boolean
  mode: "owner" | "partners" | "corporation" | "reserves" | "none"
  kind: "annual" | "distribution"
  can_book: boolean
  fingerprint: string
  fiscal_year: FiscalYear
  assembly: string | null
  figures: { result: number; carry: number; booked: number; used_after_year_end: number; available: number; max_distribution: number; carry_after: number }
  reserves: ReserveLine[]
  share_basis: "agreed" | "contributions" | "heads" | "manual" | null
  partners: PartnerLine[]
  general_partners_share_possible: boolean
  distribution: { possible: boolean; credit_to_shares_possible: boolean; amount: number; capital_gains_tax: number; solidarity: number; church_tax: number; church_owners: { partner_id: string; name: string }[]; net: number; recipients: RecipientLine[]; remittance: { amount: number; due_on: string } | null }
  bookings: PlannedBooking[]
  blockers: Finding[]
  warnings: Finding[]
}
export type AppropriationRecord = {
  id: string; fiscal_year: number; kind: string; status: "draft" | "posted" | "reversed"
  journal_status: "pending" | "posted"; evidence_missing: boolean; stale?: boolean
  result_amount: number; resolved_on: string | null; payout_on: string | null; note: string
  reversal_reason: string; created_at: string; reversed_at: string | null
  bookings: (PlannedBooking & { id: string; status: string; reversal: boolean })[]
}
export type AppropriationList = { fiscal_year: FiscalYear; data: AppropriationRecord[]; total: number; proposal: Proposal }
export type AppropriationInput = {
  year: number
  reserves?: { key: string; add?: number; release?: number }[]
  advances?: { partner_id: string; amount: number }[]
  shares?: { partner_id: string; amount: number }[]
  general_partners_share?: number
  distribution?: number
  credit_to_shares?: boolean
  resolved_on?: string | null
  payout_on?: string | null
  church_tax?: { partner_id: string; rate: ChurchRate; community?: string }[]
}

export const reportPath = (path: string, year: number, params: Record<string, string> = {}) =>
  `${path}?${new URLSearchParams({ year: String(year), ...params })}`

/** Closed years come first: the year before the running one, if the company
 * already had it. */
export const lastClosedYear = (state: CompanyProfileState, fallback: number) => {
  const running = state.fiscal_year?.year ?? fallback
  const first = Math.min(...state.profiles.map((profile) => Number(profile.valid_from.slice(0, 4))))
  return running - 1 >= first ? running - 1 : running
}
