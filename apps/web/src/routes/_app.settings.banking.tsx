import { BankingSettings } from "@/components/banking/banking-settings"

import { bankConnectionsQuery, bankingStatusQuery } from "@/lib/queries"
import { preloadThen } from "@/lib/resources"
import { createFileRoute } from "@tanstack/react-router"
export const Route = createFileRoute("/_app/settings/banking")({
  head: () => ({ meta: [{ title: "Bankzugänge | OpenFibu" }] }),
  loader: ({ context: { queryClient, session } }) =>
    preloadThen(queryClient, bankingStatusQuery(session.owner), (status) => (status.can_manage ? [bankConnectionsQuery(session.owner)] : [])),
  component: Page,
})

function Page() {
  return <BankingSettings userId={Route.useRouteContext().session.user.id} />
}
