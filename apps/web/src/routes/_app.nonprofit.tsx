import { createFileRoute } from "@tanstack/react-router"
import { NonprofitPage } from "@/components/nonprofit/nonprofit-page"

export const Route = createFileRoute("/_app/nonprofit")({
  head: () => ({ meta: [{ title: "Gemeinnützigkeit | OpenFibu" }] }),
  component: Page,
})

function Page() {
  const { session, today } = Route.useRouteContext()
  const params = Route.useSearch() as Record<string, unknown>
  const year = /^20\d{2}$/.test(String(params.year)) ? Number(params.year) : Number(today.slice(0, 4))
  return <NonprofitPage owner={session.owner} canWrite={session.user.role === "owner"} initialTab={typeof params.tab === "string" ? params.tab : undefined} initialYear={year} />
}
