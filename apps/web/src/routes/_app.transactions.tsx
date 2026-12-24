import { TransactionsPage } from "@/components/banking/transactions-page"

import { createFileRoute } from "@tanstack/react-router"
export const Route = createFileRoute("/_app/transactions")({
  head: () => ({ meta: [{ title: "Umsätze | OpenFibu" }] }),
  component: Page,
})

function Page() {
  const { session, today } = Route.useRouteContext()
  return <TransactionsPage userId={session.user.id} today={today} />
}
