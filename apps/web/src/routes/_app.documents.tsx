import { DocumentsPage } from "@/components/documents/documents-page"

import { createFileRoute } from "@tanstack/react-router"
export const Route = createFileRoute("/_app/documents")({
  head: () => ({ meta: [{ title: "Belege | OpenFibu" }] }),
  component: Page,
})

function Page() {
  const { session } = Route.useRouteContext()
  return <DocumentsPage userId={session.user.id} />
}
