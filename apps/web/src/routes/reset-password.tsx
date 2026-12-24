import { LegalLinks } from "@/components/legal-links"
import { OpenFibuLogo } from "@/components/openfibu-logo"
import { InvalidResetLink, RequestResetForm, ResetUnavailable, SetPasswordForm } from "@/components/reset-password-form"

import { registrationStatus } from "@/lib/session"
import { createFileRoute } from "@tanstack/react-router"
export const Route = createFileRoute("/reset-password")({
  head: () => ({ meta: [{ title: "Passwort zurücksetzen | OpenFibu" }, { name: "robots", content: "noindex" }] }),
  loader: () => registrationStatus(),
  component: Page,
})

function Page() {
  const { token, error } = Route.useSearch() as Record<string, unknown>
  const linkToken = typeof token === "string" && /^[A-Za-z0-9_-]{8,128}$/.test(token) ? token : null
  // A link that carries a token (or Better Auth's INVALID_TOKEN redirect) but
  // no usable one is a broken link, not a request for a new one.
  const brokenLink = !linkToken && (token !== undefined || error !== undefined)
  const status = Route.useLoaderData()
  return (
    <main className="flex min-h-svh w-full items-center justify-center p-6 md:p-10">
      <div className="flex w-full max-w-sm flex-col gap-6">
        <div className="flex items-center justify-center gap-2 text-lg font-semibold">
          <OpenFibuLogo className="size-9" />
          OpenFibu
        </div>
        {linkToken ? (
          <SetPasswordForm token={linkToken} />
        ) : brokenLink ? (
          <InvalidResetLink />
        ) : status?.passwordReset ? (
          <RequestResetForm />
        ) : (
          <ResetUnavailable />
        )}
        <LegalLinks />
      </div>
    </main>
  )
}
