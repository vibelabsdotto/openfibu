import { ConfirmEmailForm } from "@/components/confirm-email-form"
import { LegalLinks } from "@/components/legal-links"
import { OpenFibuLogo } from "@/components/openfibu-logo"

import { createFileRoute } from "@tanstack/react-router"
export const Route = createFileRoute("/confirm-email")({
  head: () => ({ meta: [{ title: "E-Mail bestätigen | OpenFibu" }] }),
  component: Page,
})

function Page() {
  const search = Route.useSearch() as Record<string, unknown>
  const token = typeof search.token === "string" ? search.token : ""
  return (
    <main className="flex min-h-svh w-full items-center justify-center p-6 md:p-10">
      <div className="flex w-full max-w-sm flex-col gap-6">
        <div className="flex items-center justify-center gap-2 text-lg font-semibold">
          <OpenFibuLogo className="size-9" />
          OpenFibu
        </div>
        <ConfirmEmailForm token={token} />
        <LegalLinks />
      </div>
    </main>
  )
}
