import { CompanyDataPage } from "@/components/company-data/company-data-page"

import { createFileRoute, redirect } from "@tanstack/react-router"
export const Route = createFileRoute("/_app/contacts")({
  head: () => ({ meta: [{ title: "Kontakte | OpenFibu" }] }),
  beforeLoad: ({ location }) => {
    if (new URLSearchParams(location.searchStr).get("tab") === "own") throw redirect({ to: "/settings/company" })
  },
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
