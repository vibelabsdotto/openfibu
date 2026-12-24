import { BankingSettings } from "@/components/banking/banking-settings"

import { createFileRoute } from "@tanstack/react-router"
export const Route = createFileRoute("/_app/settings/banking")({
  head: () => ({ meta: [{ title: "Bankzugänge | OpenFibu" }] }),
  component: Page,
})

function Page() {
  return <BankingSettings userId={Route.useRouteContext().session.user.id} />
}
