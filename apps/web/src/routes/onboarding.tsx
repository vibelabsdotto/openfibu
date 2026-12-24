import { createFileRoute, redirect } from "@tanstack/react-router"
import ErrorPage from "@/components/error-page"
import { Onboarding } from "@/components/onboarding/onboarding"
import { berlinToday, onboardingState, sessionCheck } from "@/lib/session"

export const Route = createFileRoute("/onboarding")({
  head: () => ({ meta: [{ title: "Einrichtung | OpenFibu" }] }),
  beforeLoad: async () => {
    const { session, unavailable } = await sessionCheck()
    if (unavailable) throw new Error("Anmeldung konnte nicht geprüft werden.")
    if (!session) throw redirect({ to: "/sign-in" })
    if (session.user.role !== "owner") throw redirect({ to: "/" })
    if ((await onboardingState()).configured) throw redirect({ to: "/settings/company" })
    return { session, today: berlinToday() }
  },
  errorComponent: ErrorPage,
  component: Page,
})

function Page() {
  const { session, today } = Route.useRouteContext()
  return <Onboarding userId={session.user.id} tenantId={session.owner.tenantId} today={today} />
}
