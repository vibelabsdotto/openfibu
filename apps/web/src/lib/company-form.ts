import { useQuery } from "@tanstack/react-query"
import { readCompanyProfile, readLegalForms } from "./legal-forms"

/** Own company profile with its catalogue entry. null: none chosen or not
 * loaded yet; then every view stays as it is without a legal form. */
export function useCompanyForm(userId: string) {
  // "bookkeeping" is refreshed after every write, so a changed profile applies at once.
  const profile = useQuery({
    queryKey: ["bookkeeping", "company-profile", userId],
    enabled: !import.meta.env.SSR,
    queryFn: ({ signal }) => readCompanyProfile(signal),
  })
  const current = profile.data?.current ?? null
  const forms = useQuery({
    queryKey: ["legal-forms"],
    enabled: !!current && !import.meta.env.SSR,
    staleTime: Infinity,
    queryFn: ({ signal }) => readLegalForms(signal),
  })
  const form = forms.data?.forms.find((item) => item.key === current?.legal_form)
  if (!current || !form) return null
  return {
    profile: current,
    form,
    charitable: current.charitable,
    memberRole: form.partner_roles.find((role) => role.role === "member" || role.role === "unit_owner") ?? null,
    publicBody: form.capital === "public",
    /** No VAT and no taxes on profit: only the export for the tax audit is left. */
    taxFree: !form.vat && form.income_tax === "none",
  }
}
