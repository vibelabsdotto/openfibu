import ErrorPage from "@/components/error-page"
import { ConnectForm } from "@/components/connect-form"
import { LegalLinks } from "@/components/legal-links"
import { OpenFibuLogo } from "@/components/openfibu-logo"
import { connectRequest } from "@/lib/connect-request"
import { sessionCheck } from "@/lib/session"
import { createFileRoute, redirect } from "@tanstack/react-router"

/** An app wants access to the books. Only this page can grant it. */
export const Route = createFileRoute("/connect")({
  head: () => ({ meta: [{ title: "App verbinden | OpenFibu" }] }),
  beforeLoad: async ({ location }) => {
    const request = connectRequest(location.searchStr)
    if (!request) throw redirect({ to: "/" })
    const result = await sessionCheck()
    if (result.unavailable) throw new Error("Anmeldung konnte nicht geprüft werden.")
    if (!result.session) throw redirect({ href: `/sign-in?${request}` })
    return { request, user: result.session.user }
  },
  errorComponent: ErrorPage,
  component: Page,
})

function Page() {
  const { request, user } = Route.useRouteContext()
  return (
    <main className="flex min-h-svh w-full items-center justify-center p-6 md:p-10">
      <div className="flex w-full max-w-md flex-col gap-6">
        <div className="flex items-center justify-center gap-2 text-lg font-semibold">
          <OpenFibuLogo className="size-9" />
          OpenFibu
        </div>
        <ConnectForm request={request} email={user.email} owner={user.role === "owner"} />
        <LegalLinks />
      </div>
    </main>
  )
}
