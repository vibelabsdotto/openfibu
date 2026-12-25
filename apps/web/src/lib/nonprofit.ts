import type { DonationIssuer } from "./legal-forms"

/** Answers of the endpoints for charitable bodies, members and communities.
 * Money in EUR, dates as YYYY-MM-DD. All rules live in the API. */
export const SPHERES = [
  { value: "ideal", label: "Ideeller Bereich" },
  { value: "assets", label: "Vermögensverwaltung" },
  { value: "purpose", label: "Zweckbetrieb" },
  { value: "business", label: "Wirtschaftlicher Geschäftsbetrieb" },
] as const
export type Sphere = (typeof SPHERES)[number]["value"]
export type SphereOption = { value: Sphere; label: string }
/** Associations and foundations that are not charitable; the same three keys as in the API. */
export const separateSpheres = (members: boolean): readonly SphereOption[] => [
  { value: "ideal", label: members ? "Mitglieder und Satzung" : "Stiftungszweck" },
  { value: "assets", label: "Vermögensverwaltung" },
  { value: "business", label: "Wirtschaftlicher Betrieb" },
]

export type SphereBookings = {
  year: number; from: string; to: string
  counts: Record<Sphere | "all" | "unassigned", number>
  total: number; page: number; page_size: number
  data: {
    id: string; date: string; direction: "income" | "expense" | "investment"; amount: number
    account: string; account_name: string; contact: string | null; text: string; document_number: string
    draft: boolean; sphere: Sphere | null; suggestion: { sphere: Sphere; reason: string } | null
  }[]
}

type Totals = { income: number; expense: number; investment: number; surplus: number }
type Line = { account: string; name: string; amount: number; previous: number }
export type SphereBlock = Totals & { previous: Totals; lines: Record<"income" | "expense" | "investment", Line[]> }
export type Limit = { basis: string; amount: number; limit: number; remaining: number; exceeded: boolean }
export type SphereReport = {
  year: number; from: string; to: string; method: "cash" | "accrual"
  draft_count: number; unsupported_count: number
  spheres: (SphereBlock & { key: Sphere; label: string })[]
  unassigned: SphereBlock & { count: number }
  total: Totals & { previous: Totals }
  other_flows: number
  /** null: not charitable, no limits apply. */
  limits: { business_income: Limit; total_income: Limit } | null
  members?: boolean
  assets: {
    as_of: string; net: number; reserves: number; missing_count: number
    groups: { key: string; label: string; total: number; rows: { account: string; name: string; amount: number }[] }[]
  }
}

export type ReserveKind = "project" | "replacement" | "free" | "shareholding" | "assets" | "foundation"
export type Reserves = {
  year: number; from: string; to: string; total: number; unassigned_count: number; unassigned_year: number | null; calculated_from: number
  kinds: { key: ReserveKind; label: string; basis: string; hint: string }[]
  reserves: {
    id: string; year: number; kind: ReserveKind; purpose: string; amount: number; left: number
    planned_until: number | null; due: boolean; opening: boolean; note: string
    releases: { id: string; year: number; amount: number; note: string }[]
  }[]
  free_reserve: {
    asset_surplus: number; other_funds: number; own: number; overhang_before: number
    carried: { year: number; amount: number }[]; maximum: number; used: number; available: number; exceeded: number
  }
  use_of_funds: {
    year: number; inflow: number; released: number; reserved: number; spent: number; advance: number
    exempt: boolean; open_total: number; open: { year: number; amount: number; use_by: number; overdue: boolean }[]
  }[]
}

export type ReceiptKind = "money" | "goods" | "waiver"
export type Receipt = {
  id: string; number: string | null; kind: ReceiptKind; collective: boolean; status: "draft" | "issued" | "void"
  contact_id: string | null; donor_name: string; donor_address: string; amount: number
  donated_on: string | null; period_from: string | null; period_to: string | null
  issued_on: string | null; void_reason: string; booking_ids: string[]
  content: {
    items: { date: string; amount: number; fee: boolean; waiver: boolean; endowment: boolean; booking_id?: string }[]
    purpose: string; notice: { assessment_period: string } | null
    no_excluded_fee: boolean; not_consumable: boolean
    goods: { description: string; origin: "business" | "private" | "unknown"; documents: boolean } | null
    records: { value_basis: string; waiver_basis: string }
  }
}
export type ReceiptOptions = {
  issuer_type: DonationIssuer | null; allowed: boolean; valid_until: string | null
  message?: string; notice: { kind: "exemption" | "determination"; date: string } | null
  kinds: { key: ReceiptKind; label: string; collective: boolean }[]
  defaults: { purpose: string; assessment_period: string; place: string }
}
export type DonationCandidate = {
  id: string; date: string; amount: number; text: string; contact_id: string; contact: string; fee: boolean; endowment: boolean
}

export type FeeInterval = "monthly" | "quarterly" | "half_yearly" | "yearly"
export const feeIntervals: { value: FeeInterval; label: string }[] = [
  { value: "yearly", label: "im Jahr" }, { value: "half_yearly", label: "im Halbjahr" },
  { value: "quarterly", label: "im Quartal" }, { value: "monthly", label: "im Monat" },
]
export type Member = {
  id: string; role: "member" | "unit_owner"; name: string; contact_id: string | null; member_number: string
  contribution: number; contribution_paid: number | null; share_parts: number | null; share_count: number | null
  unit_label: string; unit_count: number | null; fee_amount: number | null; fee_interval: FeeInterval | null
  joined_on: string | null; left_on: string | null; active: boolean; open: number
  payout: { amount: number; due_by: string } | null; extras: Record<string, unknown>
}
export type Members = {
  role: { role: Member["role"]; label: string; label_plural: string }
  kind: "membership" | "housing"; capital: string; vat_option: boolean; data: Member[]
  totals: { active: number; open: number; share_parts: number; shares: number | null; contribution: number | null; contribution_paid: number | null }
}
export type FeeRun = {
  id: string; number: string; label: string; period_from: string; period_to: string; due_on: string
  status: "draft" | "posted" | "reversed"; count: number; total: number; paid_total: number; open_total: number
}
export type FeeRuns = { kind: Members["kind"]; data: FeeRun[]; money_accounts: { id: string; number: string; name: string }[] }
export type FeeRunDetail = FeeRun & {
  items: {
    id: string; name: string; member_number: string; unit_label: string; amount: number; note: string
    paid: boolean; paid_on: string | null; payment_booking_id: string | null; payment_status: string | null; vat: boolean
  }[]
}
export type FeePreview = {
  items: { partner_id: string; name: string; member_number: string; unit_label: string; amount: number }[]
  total: number; warnings: string[]
}

export type PlanKind = "budget" | "statement"
export type DistributionKey = "shares" | "units" | "usage"
export type PlanUnit = { key: string; name: string; unit_label: string; shares: number; units: number; vat_option?: boolean }
export type PlanPosition = {
  cost_type: string; amount: number; distribution_key: DistributionKey; values?: Record<string, number>; from_reserve?: boolean
  input_tax?: number; tax_rate?: 7 | 19
}
export type VatShare = { rate: number; net: number; tax: number }
export type PlanSummary = {
  id: string; year: number; kind: PlanKind; version: number; status: "draft" | "resolved" | "void"
  resolved_on: string | null; reserve_amount: number; cost_total: number
}
export type OtherAsset = { label: string; amount: number | null }
type AssetLine = { label: string; amount: number }
export type Plan = PlanSummary & {
  positions: PlanPosition[]; units: PlanUnit[] | null; note: string; reserve_opening: number; other_assets: OtherAsset[]
  issues: { code: string; message: string }[]
  allocations: {
    key: string; name: string; unit_label: string; costs: AssetLine[]; cost_total: number; reserve: number; total: number
    advance_due: number | null; adjustment: number | null; paid: number | null; arrears: number | null
    vat: VatShare[] | null; adjustment_vat: VatShare[] | null
  }[]
  vat: {
    owners: number; tax: number; input_tax: number; deductible: number
    positions: { cost_type: string; input_tax: number; deductible: number; deductible_percent: number | null }[]
  } | null
  assets: {
    as_of: string; reserve_opening: number; reserve_added: number; reserve_used: number; reserve_closing: number
    money: AssetLine[]; receivables: AssetLine[]; liabilities: AssetLine[]
  } | null
}
export type PlanProposal = {
  kind: PlanKind; year: number; source: "books" | "budget" | "statement" | "previous_books"
  units: PlanUnit[]; positions: PlanPosition[]; reserve_amount: number; reserve_opening: number
  other_assets: OtherAsset[]; budget_resolved: boolean
}
export type PublicBusiness = {
  year: number; from: string; to: string; profit_method: "euer" | "balance" | "records"
  income: number; expenses: number; result: number; allowance: number; allowance_used: number; remaining: number; vat_note: string
}

/** "1.234,56" or "1234.56" → 1234.56; null when it is not an amount. */
export function parseEuro(text: string): number | null {
  const value = text.trim().replace(/\s|€/g, "")
  if (!value) return null
  const plain = value.includes(",") ? value.replaceAll(".", "").replace(",", ".") : /^-?\d{1,3}(\.\d{3})+$/.test(value) ? value.replaceAll(".", "") : value
  return /^-?\d+(\.\d{1,2})?$/.test(plain) ? Number(plain) : null
}
/** Amount for an input field: 1234.5 → "1234,50". */
export const euroInput = (value: number | null | undefined) => value == null ? "" : value.toFixed(2).replace(".", ",")
