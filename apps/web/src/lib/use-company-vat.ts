import { useDashboardResource } from "@/components/dashboard/use-dashboard-resource"
import type { CompanyVat } from "./company-tax"

/** VAT rule from the company profile, for defaults of new records only.
 * Unknown or failed reads mean no default, never another tax treatment. */
export function useCompanyVat() {
  const resource = useDashboardResource<CompanyVat>("/v1/company-tax/vat", 0)
  return { loading: resource.loading, smallBusiness: resource.data?.status === "small_business", vat: resource.data }
}
