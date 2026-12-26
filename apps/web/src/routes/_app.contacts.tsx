import { CompanyDataPage } from "@/components/company-data/company-data-page"

import { companyList } from "@/components/company-data/use-company-data"
import { preload } from "@/lib/resources"
import { createFileRoute, redirect } from "@tanstack/react-router"
export const Route = createFileRoute("/_app/contacts")({
  head: () => ({ meta: [{ title: "Kontakte | OpenFibu" }] }),
  beforeLoad: ({ location }) => {
    if (new URLSearchParams(location.searchStr).get("tab") === "own") throw redirect({ to: "/settings/company" })
  },
  loader: ({ context: { queryClient, session } }) =>
    preload(queryClient, companyList("contacts", session.owner), companyList("products", session.owner)),
  component: Page,
})

function Page() {
  const { session } = Route.useRouteContext()
  const { tab } = Route.useSearch() as Record<string, unknown>
  return (
    <CompanyDataPage
      key={session.user.id}
      userId={session.user.id}
      owner={session.owner}
      initialTab={tab === "products" ? "products" : "contacts"}
    />
  )
}
