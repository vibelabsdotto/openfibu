import { reportTabs, TaxesPage, type ReportTab } from "@/components/taxes/taxes-page"

import { filingsQuery } from "@/components/taxes/use-filings"
import { ustvaYears } from "@/components/taxes/use-ustva"
import { companyProfileQuery, legalFormsQuery } from "@/lib/company-setup"
import { periodEnd } from "@/lib/company-tax"
import { dashboardQuery } from "@/lib/queries"
import { preload, preloadThen } from "@/lib/resources"
import { returnStart, ustvaReportQuery } from "@/lib/tax-queries"
import { createFileRoute, redirect } from "@tanstack/react-router"
const PERIOD = /^20\d{2}-(0[1-9]|1[0-2]|Q[1-4])$/
export const Route = createFileRoute("/_app/reports")({
  head: () => ({ meta: [{ title: "Steuern | OpenFibu" }] }),
  beforeLoad: ({ location }) => {
    if (
      new URLSearchParams(location.searchStr).get("tab") === "closings" ||
      new URLSearchParams(location.searchStr).get("tab") === "closing"
    )
      throw redirect({ href: "/bookkeeping?tab=closing" })
  },
  loader: ({ context: { queryClient, session, today }, location }) => {
    const chosen = new URLSearchParams(location.searchStr).get("period")
    preload(queryClient, legalFormsQuery, filingsQuery(session.owner), ustvaYears, dashboardQuery(session, "/v1/company-tax/vat"))
    preloadThen(queryClient, companyProfileQuery(session.user.id), ({ profiles }) => {
      const { profile, base, period } = returnStart(profiles, today, PERIOD.test(chosen ?? "") ? chosen : null)
      return profile && (profile.vat_status !== "regular" || profile.vat_period === "yearly")
        ? [dashboardQuery(session, `/v1/company-tax/vat?date=${periodEnd(period)}`)]
        : [ustvaReportQuery(session.owner, period, base.method)]
    })
  },
  component: Page,
})

function Page() {
  const { session, today } = Route.useRouteContext()
  const params = Route.useSearch() as Record<string, unknown>
  const tabParam = typeof params.tab === "string" ? params.tab : undefined
  const tab: ReportTab = reportTabs.includes(tabParam as ReportTab) ? (tabParam as ReportTab) : "ustva"
  const periodParam = typeof params.period === "string" ? params.period : ""
  // Jedes Jahr ist wählbar; gesperrte Formularjahre zeigen den Grund der API.
  const period = PERIOD.test(periodParam) ? periodParam : null
  return (
    <TaxesPage
      userId={session.user.id}
      initialYear={Number(today.slice(0, 4))}
      initialTab={tab}
      initialPeriod={period}
      today={today}
    />
  )
}
