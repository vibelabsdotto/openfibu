import { TransactionsPage } from "@/components/banking/transactions-page"

import { bankAccountsQuery, bankingStatusQuery, transactionsPath, transactionsQuery } from "@/lib/queries"
import { preload } from "@/lib/resources"
import { createFileRoute } from "@tanstack/react-router"
export const Route = createFileRoute("/_app/transactions")({
  head: () => ({ meta: [{ title: "Umsätze | OpenFibu" }] }),
  loader: ({ context: { queryClient, session } }) =>
    preload(queryClient, transactionsQuery(session.owner, transactionsPath()), bankAccountsQuery(session.owner), bankingStatusQuery(session.owner)),
  component: Page,
})

function Page() {
  const { session, today } = Route.useRouteContext()
  return <TransactionsPage userId={session.user.id} today={today} />
}
