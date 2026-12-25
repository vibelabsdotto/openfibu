import { LegalFormSettings } from "@/components/company-data/legal-form-settings"
import { CompanyProfileSettings } from "@/components/company-data/company-profile-settings"

import { companyLogoQuery, companyRecordQuery } from "@/lib/company-data-api"
import { numberRangesQuery, ownCompaniesQuery } from "@/lib/company-queries"
import { companyPartnersQuery, companyProfileQuery, legalFormsQuery } from "@/lib/company-setup"
import { bankAccountsQuery } from "@/lib/queries"
import { preload, preloadThen } from "@/lib/resources"
import { createFileRoute } from "@tanstack/react-router"
export const Route = createFileRoute("/_app/settings/company")({
  head: () => ({ meta: [{ title: "Unternehmen | OpenFibu" }] }),
  loader: ({ context: { queryClient, session: { owner, user } } }) => {
    preload(queryClient, companyProfileQuery(user.id), legalFormsQuery, companyPartnersQuery(user.id), numberRangesQuery(owner), bankAccountsQuery(owner))
    preloadThen(queryClient, ownCompaniesQuery(owner), ([own]) => {
      if (!own) return []
      const logo = own.company_details?.logo_path
      return [companyRecordQuery("contacts", owner, own.id), ...(logo ? [companyLogoQuery(owner, own.id, logo)] : [])]
    })
  },
  component: Page,
})

function Page() {
  return <div className="flex min-w-0 flex-col gap-6"><LegalFormSettings /><CompanyProfileSettings /></div>
}
