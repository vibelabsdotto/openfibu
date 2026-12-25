import { BookkeepingPage } from "@/components/bookkeeping/bookkeeping-page"

import { bookkeepingQuery, journalPath, periodOverviewPath } from "@/lib/queries"
import { preload } from "@/lib/resources"
import { createFileRoute } from "@tanstack/react-router"
export const Route = createFileRoute("/_app/bookkeeping")({
  head: () => ({ meta: [{ title: "Buchhaltung | OpenFibu" }] }),
  loader: ({ context: { queryClient, session } }) =>
    preload(queryClient, ...[journalPath(), periodOverviewPath, "/v1/bookings/tax-cases"].map((path) => bookkeepingQuery(session.owner, path))),
  component: Page,
})

function Page() {
  const { session, today } = Route.useRouteContext()
  const year = Number(today.slice(0, 4))
  return <BookkeepingPage owner={session.owner} year={year} />
}
