import { useCompanyProfile, useLegalForms } from "./company-setup"
import type { CompanyProfile, CompanyProfileState, LegalForm } from "./legal-forms"
import { separateSpheres, SPHERES, type SphereOption } from "./nonprofit"

export type ActiveForm = {
  state: CompanyProfileState
  profile: CompanyProfile
  form: LegalForm
  charitable: boolean
  /** Areas a booking can belong to; null: this company has none. */
  spheres: readonly SphereOption[] | null
  /** Donation receipts without the rest of the rules for charitable bodies. */
  donations: boolean
  memberRole: LegalForm["partner_roles"][number] | null
  publicBody: boolean
  /** No VAT and no taxes on profit: only deadlines and the export are left. */
  taxFree: boolean
}

/** Own company profile with its catalogue entry, read once for every page.
 * `null`: no profile, so everything looks like before; `undefined`: not known. */
export function useCompanyForm(userId: string): ActiveForm | null | undefined {
  const { data: state } = useCompanyProfile(userId)
  const { data: catalogue } = useLegalForms()
  if (!state) return undefined
  const profile = state.current
  if (!profile) return null
  if (!catalogue) return undefined
  const entry = catalogue.forms.find((item) => item.key === profile.legal_form)
  if (!entry) return undefined
  const form = entry.vat_option && profile.vat_status === "regular" ? { ...entry, vat: true } : entry
  return {
    state,
    profile,
    form,
    charitable: profile.charitable,
    spheres: profile.charitable ? SPHERES
      : form.separate_income && profile.profit_method !== "balance" ? separateSpheres(form.separate_income.members) : null,
    donations: !profile.charitable && !!form.donation_issuer && !["body", "foundation"].includes(form.donation_issuer),
    memberRole: form.partner_roles.find((role) => role.role === "member" || role.role === "unit_owner") ?? null,
    publicBody: form.capital === "public",
    taxFree: !form.vat && form.income_tax === "none",
  }
}

/** Which balance sheet applies, in the words of the company's own form. */
export function profitMethodText({ profile, form }: ActiveForm): string {
  if (profile.profit_method === "balance") return `${form.label}: Der Gewinn wird mit Bilanz und GuV ermittelt.`
  return profile.profit_method === "euer"
    ? `${form.label}: Der Gewinn wird mit der EÜR ermittelt. Eine Bilanz ist nicht nötig.`
    : `${form.label}: Es genügen Aufzeichnungen über Einnahmen und Ausgaben.`
}

const partnerCapital = ["partners", "limited_partners"]

/** Reports of the company. An earlier state keeps its view readable; without a
 * profile the general reports stay as they were. */
export function reportsOf(company: ActiveForm | null) {
  if (!company) return { vat: true, balance: true, euer: true, capital: false, appropriation: false, forecast: false, deadlines: false }
  const { form, state } = company
  // VAT alone brings neither a profit report nor its distribution.
  const taxFree = company.taxFree || (!!form.vat_option && form.income_tax === "none")
  const balance = state.profiles.some((item) => item.profit_method === "balance")
  // Partners share the result under both methods; everyone else needs a balance sheet for it.
  const usesResult = balance || partnerCapital.includes(form.capital)
  return {
    vat: form.vat,
    balance,
    euer: !taxFree && state.profiles.some((item) => item.profit_method !== "balance"),
    capital: usesResult && [...partnerCapital, "owner", "share_capital_with_partners"].includes(form.capital),
    appropriation: usesResult && !taxFree,
    forecast: !taxFree,
    deadlines: true,
  }
}
