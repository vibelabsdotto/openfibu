import { InvitationForm } from "@/components/invitation-form";
import { LegalLinks } from "@/components/legal-links";
import { OpenFibuLogo } from "@/components/openfibu-logo";

import { createFileRoute } from "@tanstack/react-router"
export const Route = createFileRoute("/accept-invitation")({
  head: () => ({ meta: [{title:"Einladung annehmen | OpenFibu"}] }),
  component: Page,
})

function Page() {
  const { code } = Route.useSearch() as Record<string,unknown>;
  return (
    <main className="flex min-h-svh w-full items-center justify-center p-6 md:p-10">
      <div className="flex w-full max-w-sm flex-col gap-6">
        <div className="flex items-center justify-center gap-2 text-lg font-semibold">
          <OpenFibuLogo className="size-9" />
          OpenFibu
        </div>
        <InvitationForm code={typeof code === "string" ? code : undefined} />
        <LegalLinks />
      </div>
    </main>
  );
}

