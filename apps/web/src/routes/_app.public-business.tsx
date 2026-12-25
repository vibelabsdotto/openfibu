import { createFileRoute } from "@tanstack/react-router"
import { bookkeepingQuery } from "@/lib/queries"
import { preload } from "@/lib/resources"
import { PublicBusinessPage } from "@/components/members/public-business-page"

export const Route = createFileRoute("/_app/public-business")({
  head: () => ({ meta: [{ title: "Betrieb | OpenFibu" }] }),
  loader: ({ context: { queryClient, session, today } }) =>
    preload(queryClient, bookkeepingQuery(session.owner, `/v1/public-business?year=${today.slice(0, 4)}`)),
  component: Page,
})

function Page() {
  const { session, today } = Route.useRouteContext()
  const params = Route.useSearch() as Record<string, unknown>
  const year = /^20\d{2}$/.test(String(params.year)) ? Number(params.year) : Number(today.slice(0, 4))
  return <PublicBusinessPage owner={session.owner} initialYear={year} />
}
