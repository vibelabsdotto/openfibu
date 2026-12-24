import { BootstrapForm } from "@/components/bootstrap-form";
import { LegalLinks } from "@/components/legal-links";
import { OpenFibuLogo } from "@/components/openfibu-logo";

import { registrationStatus } from "@/lib/session"
import { createFileRoute } from "@tanstack/react-router"
export const Route = createFileRoute("/bootstrap")({
  head: () => ({ meta: [{title:"Ersten Benutzer erstellen | OpenFibu"}] }),
  loader: () => registrationStatus(),
  component: Page,
})

function Page() {
  const status = Route.useLoaderData();
  return (
    <main className="flex min-h-svh w-full items-center justify-center p-6 md:p-10">
      <div className="flex w-full max-w-sm flex-col gap-6">
        <div className="flex items-center justify-center gap-2 text-lg font-semibold">
          <OpenFibuLogo className="size-9" />
          OpenFibu
        </div>
        <BootstrapForm alreadySetUp={status?.firstUserAvailable === false} />
        <LegalLinks />
      </div>
    </main>
  );
}

