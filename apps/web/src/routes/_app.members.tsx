import { createFileRoute } from "@tanstack/react-router"
import { bookkeepingQuery } from "@/lib/queries"
import { preload } from "@/lib/resources"
import { MembersPage } from "@/components/members/members-page"

export const Route = createFileRoute("/_app/members")({
  head: () => ({ meta: [{ title: "Mitglieder | OpenFibu" }] }),
  loader: ({ context: { queryClient, session } }) =>
    preload(queryClient, bookkeepingQuery(session.owner, "/v1/members"), bookkeepingQuery(session.owner, "/v1/fee-runs")),
  component: Page,
})

function Page() {
  const { session, today } = Route.useRouteContext()
  const params = Route.useSearch() as Record<string, unknown>
  return <MembersPage owner={session.owner} canWrite={session.user.role === "owner"} today={today} initialTab={typeof params.tab === "string" ? params.tab : undefined} />
}
