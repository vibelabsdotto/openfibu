import { TaxesPage, type ReportTab } from "@/components/taxes/taxes-page"

const reportTabs: readonly ReportTab[] = ["ustva", "balance", "euer", "z3"]

/** Letztes abgeschlossenes Quartal 2026, das ist der Zeitraum, der als Nächstes zu melden ist. */
function defaultPeriod(today: string) {
  if (today < "2026-04-01") return "2026-Q1"
  if (today >= "2027-01-01") return "2026-Q4"
  return `2026-Q${Math.ceil(Number(today.slice(5, 7)) / 3) - 1}`
}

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
  const period = /^20\d{2}-(0[1-9]|1[0-2]|Q[1-4])$/.test(periodParam) ? periodParam : defaultPeriod(today)
  return (
    <TaxesPage
      userId={session.user.id}
      initialYear={Number(today.slice(0, 4))}
      initialTab={tab}
      initialPeriod={period}
    />
  )
}
