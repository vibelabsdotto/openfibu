import { invoiceList, invoicesPath } from "@/lib/queries"
import { preload } from "@/lib/resources"
import { InvoicesPage } from "@/components/invoices/invoices-page"

import { createFileRoute } from "@tanstack/react-router"
export const Route = createFileRoute("/_app/invoices")({
  head: () => ({ meta: [{ title: "Rechnungen | OpenFibu" }] }),
  loader: ({ context, location }) => {
    const type = new URLSearchParams(location.searchStr).get("tab") === "quotes" ? "quote" : "invoice"
    preload(context.queryClient, invoiceList(invoicesPath(type), context.session.owner))
  },
  component: Page,
})

function Page() {
  const { session, today } = Route.useRouteContext()
  return <InvoicesPage userId={session.user.id} owner={session.owner} today={today} />
}
