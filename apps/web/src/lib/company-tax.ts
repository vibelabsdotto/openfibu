import { apiFetch } from "./changes"
import { formatMonth } from "./format"
import type { CompanyProfile } from "./legal-forms"
import type { TaxFields } from "./tax-model"
import type { TaxMethod } from "./ustva"

/** Types of GET /v1/deadlines and /v1/company-tax/*. Amounts there are EUR. */
export type Deadline = {
  key: string; period: string; category: string; title: string; period_label: string
  statutory_date: string | null; due_date: string | null; shifted_because: string | null
  basis: string; condition: string | null; note: string | null
  done: { at: string; by: string; note: string; source: "manual" | "filing" } | null
  overdue: boolean
}
export type DeadlineList = {
  from: string; to: string; today: string; profile: boolean
  federal_state: string | null; federal_state_missing: boolean
  categories: { key: string; label: string }[]
  deadlines: Deadline[]
}
export type LimitLevel = "ok" | "near" | "over"
export type LimitItem = {
  key: string; title: string; level: LimitLevel
  measures: { label: string; current: number | null; limit: number; unit: "EUR" | "people" }[]
  message: string; basis: string
}
export type CompanyLimits = { date: string; profile: boolean; limits?: LimitItem[] }
export type SmallBusinessState = {
  year: number; founding_year: boolean; turnover: number; previous_turnover: number | null
  current_limit: number; next_year_limit: number; level: LimitLevel
  applies: boolean; applies_next_year: boolean; message: string; basis: string
}
export type CompanyVat = {
  date: string; profile: boolean
  status?: CompanyProfile["vat_status"]; method?: TaxMethod; period?: CompanyProfile["vat_period"]
  small_business?: SmallBusinessState | null
  defaults?: { sale: Partial<TaxFields> | null }
  period_checks?: { year: number; stored: string; required: string | null; hint: string | null; basis: string }[]
}
export type TaxForecast = {
  year: number; profile: boolean; from?: string; to?: string
  income_tax?: "owner" | "partners" | "corporate" | "none"
  /** Worked out by kind of income: an association or foundation with sorted bookings. */
  by_income?: true
  trade_tax_applies?: boolean; trade_tax_rate?: number | null; municipality?: string
  forecast: {
    profit: number; corporate_tax: number | null; solidarity: number | null; trade_tax: number | null
    total: number | null; booked: number; set_aside: number | null; reason: string | null
    assumptions: string[]; missing: { code: string; message: string; amount?: number }[]
    partners: { id: string; name: string; amount: number }[]
    steps: {
      bridge: { key: string; label: string; amount: number; basis: string }[]
      corporate: { taxable_income: number; allowance: number; loss_used: number; rate: number } | null
      trade: { add_back: number; loss_used: number; allowance: number; taxable_income: number; base_amount: number; rate: number | null }
    } | null
  } | null
}

/** Profile in force on a date, as in the API. */
export function profileAt(profiles: readonly CompanyProfile[], date: string): CompanyProfile | null {
  let found: CompanyProfile | null = null
  for (const profile of profiles)
    if (profile.valid_from <= date && (!found || profile.valid_from > found.valid_from)) found = profile
  return found
}

/** Last day of 2026-Q4 or 2026-11. */
export function periodEnd(period: string): string {
  const year = Number(period.slice(0, 4))
  const month = period.includes("Q") ? Number(period.slice(6)) * 3 : Number(period.slice(5, 7))
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10)
}

/** "2026-Q3" → "3. Quartal 2026", "2026-09" → "September 2026", "2026" → "2026". */
export function vatPeriodLabel(period: string): string {
  const quarter = /^(\d{4})-Q([1-4])$/.exec(period)
  if (quarter) return `${quarter[2]}. Quartal ${quarter[1]}`
  return /^\d{4}-\d{2}$/.test(period) ? formatMonth(period) : period
}

export const vatPeriodLabels = { monthly: "monatlich", quarterly: "vierteljährlich", yearly: "einmal im Jahr" } as const
export const vatMethodLabels = { soll: "Sollversteuerung", ist: "Istversteuerung" } as const

export async function setDeadlineDone(deadline: Pick<Deadline, "key" | "period">, done: boolean): Promise<void> {
  const response = await apiFetch("/v1/deadlines/done", {
    method: "PUT", credentials: "same-origin", mode: "same-origin", redirect: "error", cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key: deadline.key, period: deadline.period, done }),
  })
  if (response.status === 403) throw new Error("Abhaken darf nur, wer das Unternehmen verwaltet.")
  if (!response.ok) throw new Error("Der Termin konnte nicht gespeichert werden. Bitte versuche es erneut.")
}
