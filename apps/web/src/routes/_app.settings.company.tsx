import { LegalFormSettings } from "@/components/company-data/legal-form-settings"
import { CompanyProfileSettings } from "@/components/company-data/company-profile-settings"

import { createFileRoute } from "@tanstack/react-router"
export const Route = createFileRoute("/_app/settings/company")({
  head: () => ({ meta: [{ title: "Unternehmen | OpenFibu" }] }),
  component: Page,
})

function Page() {
  return <div className="flex min-w-0 flex-col gap-6"><LegalFormSettings /><CompanyProfileSettings /></div>
}
