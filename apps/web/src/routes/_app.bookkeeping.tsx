import { BookkeepingPage } from "@/components/bookkeeping/bookkeeping-page"

import { createFileRoute } from "@tanstack/react-router"
export const Route = createFileRoute("/_app/bookkeeping")({
  head: () => ({ meta: [{ title: "Buchhaltung | OpenFibu" }] }),
  component: Page,
})

function Page() {
  const { session, today } = Route.useRouteContext()
  const year = Number(today.slice(0, 4))
  return <BookkeepingPage userId={session.user.id} year={year} />
}
