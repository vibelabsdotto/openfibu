import { InvoicesPage } from "@/components/invoices/invoices-page"

import { createFileRoute } from "@tanstack/react-router"
export const Route = createFileRoute("/_app/invoices")({
  head: () => ({ meta: [{title:"Rechnungen | OpenFibu"}] }),
  component: Page,
})

function Page() {
  const {session, today} = Route.useRouteContext()
  return <InvoicesPage userId={session.user.id} today={today} />
}

