import { createFileRoute } from "@tanstack/react-router"
import { MembersPage } from "@/components/members/members-page"

export const Route = createFileRoute("/_app/members")({
  head: () => ({ meta: [{ title: "Mitglieder | OpenFibu" }] }),
  component: Page,
})

function Page() {
  const { session, today } = Route.useRouteContext()
  const params = Route.useSearch() as Record<string, unknown>
  return <MembersPage owner={session.owner} canWrite={session.user.role === "owner"} today={today} initialTab={typeof params.tab === "string" ? params.tab : undefined} />
}
