import { TaxesPage, type ReportTab } from "@/components/taxes/taxes-page"

const reportTabs: readonly ReportTab[] = ["ustva", "balance", "euer", "z3", "deadlines", "forecast"]

import { createFileRoute, redirect } from "@tanstack/react-router"
export const Route = createFileRoute("/_app/reports")({
  head: () => ({ meta: [{ title: "Steuern | OpenFibu" }] }),
  beforeLoad: ({ location }) => {
    if (
      new URLSearchParams(location.searchStr).get("tab") === "closings" ||
      new URLSearchParams(location.searchStr).get("tab") === "closing"
    )
      throw redirect({ href: "/bookkeeping?tab=closing" })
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
  const period = /^20\d{2}-(0[1-9]|1[0-2]|Q[1-4])$/.test(periodParam) ? periodParam : null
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
