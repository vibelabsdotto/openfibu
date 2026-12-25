/** Response of GET /v1/dashboard/worklist. */
export type DashboardWorklist = {
  today: string
  bank_transactions: { total: number; unassigned: number; partial: number }
  draft_months: { period: string; drafts: number; locked: boolean }[]
  draft_count: number
  ustva: {
    /** False: small business, exempt or a yearly return only. */
    required: boolean
    interval: "monthly" | "quarterly" | "yearly"
    method: "soll" | "ist"
    profile: boolean
    period: string
    due_date: string
    supported: boolean
    /** Jahre mit geprüftem amtlichem Formular (API `USTVA_FORM_YEARS`). */
    supported_years?: string[]
    filed: boolean
    has_activity: boolean
  }
  cash_register: boolean
  setup: {
    company_profile: boolean
    bank_connection: boolean
    bank_transactions: boolean
    api_token: boolean
    invoice: boolean
  }
}

/** The return the overview talks about: an unfiled ended one, else the running one. */
export function relevantPeriod(worklist: DashboardWorklist | null, today: string) {
  const ustva = worklist?.ustva
  if (ustva?.required && ustva.supported && !ustva.filed && ustva.has_activity) return ustva.period
  return ustva?.interval === "monthly"
    ? today.slice(0, 7)
    : `${today.slice(0, 4)}-Q${Math.ceil(Number(today.slice(5, 7)) / 3)}`
}
