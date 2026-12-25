import { createFileRoute } from "@tanstack/react-router"
import { useMemo } from "react"
import { Dashboard } from "@/components/dashboard/dashboard"
import { useInvoiceList } from "@/components/invoices/use-invoice-list"
import { dashboardInvoices } from "@/lib/dashboard-invoices"
import { dashboardPaths, dashboardQuery, invoiceList, invoicesPath } from "@/lib/queries"
import { preload } from "@/lib/resources"

export const Route = createFileRoute("/_app/")({
  loader: ({ context: { queryClient, session, today } }) =>
    preload(
      queryClient,
      invoiceList(invoicesPath("invoice"), session.owner),
      ...dashboardPaths(today).map((path) => dashboardQuery(session, path)),
    ),
  component: Overview,
})
function Overview() {
  const { session, today } = Route.useRouteContext()
  const list = useInvoiceList(invoicesPath("invoice"), 0, session.owner)
  const invoices = useMemo(() => list.data && dashboardInvoices(list.data), [list.data])
  return <Dashboard userId={session.user.id} today={today} invoices={{ data: invoices, error: list.error, loading: list.loading }} />
}
