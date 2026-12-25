import type { BookkeepingOwner } from "@/lib/bookkeeping-api"
import type { ResourceQuery } from "@/lib/resources"
import { apiFetch } from "@/lib/changes"
import { periodEnd, profileAt } from "@/lib/company-tax"
import { currentDocumentOwner } from "@/lib/document-api"
import type { CompanyProfile } from "@/lib/legal-forms"
import { confirmedRead } from "@/lib/session-check"
import { readBalanceReports, readEuer, type EuerReport } from "@/lib/tax-reports"
import { parseUstvaReport, ustvaUnavailableMessage, type TaxMethod, type UstvaReport } from "@/lib/ustva"

/** Preview of one advance return, the same answer for the overview and the tax page. */
export function ustvaReportQuery(owner: BookkeepingOwner, period: string, method: TaxMethod): ResourceQuery<UstvaReport> {
  const path = `/v1/ustva/preview?${new URLSearchParams({ month: period, method })}`
  return {
    queryKey: ["tax", owner, path],
    load: async (signal) => {
      const response = await confirmedRead(
        apiFetch(path, { method: "GET", credentials: "same-origin", mode: "same-origin", cache: "no-store", redirect: "error", signal }),
        currentDocumentOwner(owner.userId, owner, signal),
      )
      if (response.status === 401) throw new Error("Deine Sitzung ist abgelaufen. Bitte erneut anmelden.")
      if (response.status === 403) throw new Error("Dir fehlt die Berechtigung für die Steuerberechnung.")
      if (!response.ok) {
        // Gesperrte Formularjahre (z. B. 2027 ohne amtliches Muster) nennen ihren Grund selbst.
        const unavailable = ustvaUnavailableMessage(await response.json().catch(() => null))
        throw new Error(unavailable ?? "Die Umsatzsteuerberechnung konnte nicht geladen werden. Bitte erneut versuchen.")
      }
      return parseUstvaReport(await response.json(), period, method)
    },
  }
}
export const ustvaReadError = (error: unknown) =>
  error instanceof Error && error.name === "Error" ? error.message : "Die Verbindung wurde unterbrochen. Versuche es erneut."

/** Ended period that has to be reported next. Only 2026 has a checked form. */
function lastEndedPeriod(today: string, monthly: boolean) {
  const month = today < "2026-02-01" ? 1 : today >= "2027-01-01" ? 13 : Number(today.slice(5, 7))
  return monthly
    ? `2026-${String(Math.max(1, month - 1)).padStart(2, "0")}`
    : `2026-Q${Math.max(1, Math.ceil(month / 3) - 1)}`
}
/** What the advance return opens with. Without a profile: accrual basis and
 * quarters, as an assumption. A period before the first state uses that state,
 * the page says from when it applies. */
export function returnStart(profiles: CompanyProfile[], today: string, chosenPeriod: string | null) {
  const date = periodEnd(chosenPeriod ?? lastEndedPeriod(today, false))
  const profile = profileAt(profiles, date) ?? profiles.reduce<CompanyProfile | null>((first, item) => !first || item.valid_from < first.valid_from ? item : first, null)
  const base = { method: profile?.vat_method ?? "soll", frequency: profile?.vat_period === "monthly" ? "month" : "quarter" } as const
  return { profile, base, period: chosenPeriod ?? lastEndedPeriod(today, base.frequency === "month") }
}

export const euerQuery = (owner: BookkeepingOwner, year: number): ResourceQuery<EuerReport> => ({
  queryKey: ["tax", owner, `/v1/euer?year=${year}`],
  load: (signal) => readEuer(owner, year, signal),
})
/** Balance sheet and income statement of one day, as one consistent answer. */
export const balanceReportsQuery = (owner: BookkeepingOwner, year: number, asOf: string): ResourceQuery<Awaited<ReturnType<typeof readBalanceReports>>> => ({
  queryKey: ["tax", owner, year, `/v1/reports/balance-sheet?as-of=${asOf}`],
  load: (signal) => readBalanceReports(owner, year, asOf, signal),
})
