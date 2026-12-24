import { createFileRoute } from "@tanstack/react-router"
import { createServerFn } from "@tanstack/react-start"
import { getDashboardInvoices } from "@/lib/dashboard-invoices"
import { Dashboard } from "@/components/dashboard/dashboard"
import { useQuery } from "@tanstack/react-query"

const summaries = createServerFn({ method: "GET" }).handler(async () => getDashboardInvoices())
function invoices(scope: string) {
  return { queryKey: ["dashboard", scope, "invoices"], queryFn: () => summaries() }
}
export const Route = createFileRoute("/_app/")({
  loader: ({ context }) => {
    if (!import.meta.env.SSR) void context.queryClient.prefetchQuery(invoices(context.session.scope))
  },
  component: Overview,
})
function Overview() {
  const { session, today } = Route.useRouteContext()
  const query = useQuery({ ...invoices(session.scope), enabled: !import.meta.env.SSR })
  return (
    <Dashboard
      userId={session.user.id}
      today={today}
      invoices={
        query.data ?? {
          loading: query.isPending,
          data: null,
          error: query.isError ? "Rechnungen konnten nicht geladen werden." : null,
        }
      }
    />
  )
}
