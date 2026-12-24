import { invoiceList } from "@/components/invoices/use-invoice-list"
import { InvoicesPage } from "@/components/invoices/invoices-page"

import { createFileRoute } from "@tanstack/react-router"
export const Route = createFileRoute("/_app/invoices")({
  head: () => ({ meta: [{ title: "Rechnungen | OpenFibu" }] }),
  loader: ({ context, location }) => {
    if (import.meta.env.SSR) return
    const type = new URLSearchParams(location.searchStr).get("tab") === "quotes" ? "quote" : "invoice"
    const { queryKey, load } = invoiceList("/v1/invoices?type=" + type, context.session.owner)
    void context.queryClient.prefetchQuery({
      queryKey,
      queryFn: ({ signal }) => load(AbortSignal.any([signal, AbortSignal.timeout(30000)])),
    })
  },
  component: Page,
})

function Page() {
  const { session, today } = Route.useRouteContext()
  return <InvoicesPage userId={session.user.id} owner={session.owner} today={today} />
}
