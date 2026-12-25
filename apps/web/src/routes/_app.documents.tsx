import { DocumentsPage } from "@/components/documents/documents-page"

import { documentsQuery } from "@/lib/queries"
import { preload } from "@/lib/resources"
import { createFileRoute } from "@tanstack/react-router"
export const Route = createFileRoute("/_app/documents")({
  head: () => ({ meta: [{ title: "Belege | OpenFibu" }] }),
  loader: ({ context }) => preload(context.queryClient, documentsQuery(context.session.owner)),
  component: Page,
})

function Page() {
  const { session } = Route.useRouteContext()
  return <DocumentsPage owner={session.owner} />
}
