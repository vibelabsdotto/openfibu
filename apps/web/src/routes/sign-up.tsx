import { SignUpForm } from "@/components/sign-up-form";
import { LegalLinks } from "@/components/legal-links";
import { OpenFibuLogo } from "@/components/openfibu-logo";

import { createFileRoute } from "@tanstack/react-router"
export const Route = createFileRoute("/sign-up")({
  head: () => ({ meta: [{title:"Registrieren | OpenFibu"}] }),
  component: Page,
})

function Page() {
  return (
    <main className="flex min-h-svh w-full items-center justify-center p-6 md:p-10">
      <div className="flex w-full max-w-sm flex-col gap-6">
        <div className="flex items-center justify-center gap-2 text-lg font-semibold">
          <OpenFibuLogo className="size-9" />
          OpenFibu
        </div>
        <SignUpForm />
        <LegalLinks />
      </div>
    </main>
  );
}
