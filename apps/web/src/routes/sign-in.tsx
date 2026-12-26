import ErrorPage from "@/components/error-page"
import Link from "@/lib/navigation"
import { cn } from "cn"
import { LegalLinks } from "@/components/legal-links"
import { LoginForm } from "@/components/login-form"
import { DevLogin } from "@/components/dev-login"
import { OpenFibuLogo } from "@/components/openfibu-logo"
import { buttonVariants } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"

import { connectRequest, resumeConnect } from "@/lib/connect-request"
import { registrationStatus, sessionCheck } from "@/lib/session"
import { createFileRoute, redirect } from "@tanstack/react-router"
export const Route = createFileRoute("/sign-in")({
  head: () => ({ meta: [{ title: "Anmelden | OpenFibu" }] }),
  loader: () => registrationStatus(),
  beforeLoad: async ({ location }) => {
    const result = await sessionCheck()
    if (result.unavailable) throw new Error("Anmeldung konnte nicht geprüft werden.")
    const request = connectRequest(location.searchStr)
    if (result.session && !request) throw redirect({ to: "/" })
    const resume = result.session && request && resumeConnect(request)
    if (resume) throw redirect({ href: resume, reloadDocument: true })
    return { connecting: request !== null }
  },
  errorComponent: ErrorPage,
  component: Page,
})

function Page() {
  const status = Route.useLoaderData()
  const { connecting } = Route.useRouteContext()
  return (
    <main className="flex min-h-svh w-full items-center justify-center p-6 md:p-10">
      <div className="flex w-full max-w-sm flex-col gap-6">
        <div className="flex items-center justify-center gap-2 text-lg font-semibold">
          <OpenFibuLogo className="size-9" />
          OpenFibu
        </div>
        <LoginForm passwordReset={status?.passwordReset === true} connecting={connecting} />
        {status?.firstUserAvailable && (
          <Card size="sm">
            <CardHeader>
              <CardTitle>Noch kein Benutzer vorhanden</CardTitle>
              <CardDescription>Lege das erste Konto an. Es wird Inhaber.</CardDescription>
            </CardHeader>
            <CardContent>
              <Link href="/bootstrap" className={cn(buttonVariants(), "w-full")}>
                Ersten Benutzer erstellen
              </Link>
            </CardContent>
          </Card>
        )}
        {(status?.registrationOpen || status?.companySignUp) && (
          <Link href="/sign-up" className={cn(buttonVariants({ variant: "outline" }), "w-full")}>
            Registrieren
          </Link>
        )}
        {import.meta.env.DEV && <DevLogin />}
        <LegalLinks />
      </div>
    </main>
  )
}
