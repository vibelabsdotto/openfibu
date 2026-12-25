import { apiFetch } from "./changes"

/** Types of GET /v1/legal-forms, /v1/company-profile and /v1/company-partners.
 * The API catalogue is the only source; ask for properties, never for a form. */
export type Activity = "commercial" | "freelance" | "agriculture" | "asset_management" | "nonprofit" | "public" | "community"
export type ProfitMethod = "euer" | "balance" | "records"
export type RegisterType = "HRA" | "HRB" | "GnR" | "PR" | "GsR" | "VR" | "StiftR"
export type PartnerRole = "owner" | "general_partner" | "limited_partner" | "shareholder" | "member" | "unit_owner" | "silent"
export type CapitalKind = "owner" | "partners" | "limited_partners" | "share_capital" | "share_capital_with_partners"
  | "cooperative" | "association" | "foundation" | "mutual" | "community" | "public"

export type LegalForm = {
  key: string; group: string; label: string; suffix: string | null; official_keys: string[]
  explanation: string; search: string[]
  register: RegisterType | null; register_required: boolean
  capital: CapitalKind; reserve: "ug" | "aktg" | "statute" | "none"
  income_tax: "owner" | "partners" | "corporate" | "none"; corporate_tax_allowance: number
  trade_tax: "always" | "if_commercial" | "economic_only" | "none"; trade_tax_allowance: number
  activities: Activity[]
  profit_methods: { activity: Activity; allowed: ProfitMethod[]; default: ProfitMethod; reason: string; basis: string }[]
  closing: {
    preparation_months: number | null; preparation_months_small: number | null
    adoption_months: number | null; adoption_months_small: number | null
    publication_months: number | null; size_classes: boolean; basis: string
  }
  no_natural_full_partner: boolean
  organs: {
    management: string | null; management_plural: string | null; partners: string | null
    supervisory_board: "required" | "possible" | "none"; assembly: string | null
  }
  liquidation: { addition: string; organ: string; organ_plural: string } | null
  letterhead: { fields: string[]; basis: string }
  minimum_capital: number | null; capital_below: number | null; minimum_capital_basis: string | null
  /** Without being charitable each kind of income is taxed on its own; null: not. */
  separate_income: { members: boolean; economic_purpose: boolean } | null
  charitable_possible: boolean; donation_issuer: DonationIssuer | null; corporate_tax_option_possible: boolean; in_formation_possible: boolean
  liquidation_possible: boolean; silent_partners_possible: boolean
  partner_roles: { role: PartnerRole; label: string; label_plural: string; min: number; max: number | null }[]
  fiscal_year: "registered" | "agriculture" | "calendar"; fiscal_year_basis: string
  /** Basis of a waiver of the VAT exemption for single owners; null: none. */
  vat_option: string | null
  vat: boolean; vat_default: "regular" | "exempt" | null; foreign: false | "eu" | "non_eu"
  /** Tax properties per possible activity. */
  tax: Partial<Record<Activity, TaxProperties>>
}
export type DonationIssuer = "body" | "foundation" | "public" | "public_foundation" | "party"
export type TaxProperties = {
  income_tax: LegalForm["income_tax"]; trade_tax: "yes" | "economic_only" | "no"
  trade_tax_allowance: number; corporate_tax_allowance: number
  cash_vat: "unlimited" | "turnover" | "none"; private_accounts: boolean
}
export type LegalFormCatalogue = {
  groups: { key: string; label: string }[]
  activities: { key: Activity; label: string }[]
  federal_states: { key: string; label: string }[]
  forms: LegalForm[]
}

/** Money in EUR, rates in percent, dates as YYYY-MM-DD. */
export type CompanyProfile = {
  id: string; valid_from: string; legal_form: string; activity: Activity; profit_method: ProfitMethod
  founded_on: string | null; fiscal_year_start_month: number
  vat_status: "regular" | "small_business" | "exempt"; vat_method: "soll" | "ist"
  vat_period: "monthly" | "quarterly" | "yearly"; vat_extension: boolean
  trade_tax_rate: number | null; municipality: string; federal_state: string | null
  tax_office: string; tax_advisor: boolean
  charitable: boolean; charitable_notice_kind: "exemption" | "determination" | null
  charitable_notice_date: string | null; charitable_purposes: string
  corporate_tax_option: boolean; in_formation: boolean; in_liquidation: boolean
  register_type: RegisterType | null; register_court: string; register_number: string; registered_office: string
  management: { name: string; role: string; chair: boolean }[]; supervisory_board_chair: string
  share_capital: number | null; reserve_rate: number | null; reserve_minimum: number | null; reserve_cap_rate: number | null
  size_class: "micro" | "small" | "medium" | "large" | null; extras: Record<string, unknown>
  created_at: string; updated_at: string
}
export type CompanyProfileState = {
  date: string
  /** null: no legal form chosen; everything behaves as without a profile. */
  current: CompanyProfile | null
  profiles: CompanyProfile[]
  properties: TaxProperties | null
  fiscal_year: { year: number; from: string; to: string; short: boolean } | null
  suggestion: { legal_form: string; label: string; charitable: boolean; in_formation: boolean; in_liquidation: boolean } | null
  onboarding_completed_at: string | null
  /** Nothing entered yet and never asked before. */
  onboarding_due: boolean
}
export type CompanyPartner = {
  id: string; role: PartnerRole; name: string; contact_id: string | null
  natural_person: boolean; managing: boolean; member_number: string
  account_digit: number | null; accounts: Record<string, string>; account_numbers: Record<string, string>
  contribution: number; contribution_paid: number | null; liability_amount: number | null
  share_parts: number | null; share_count: number | null; loss_participation: boolean
  unit_label: string; unit_count: number | null
  fee_amount: number | null; fee_interval: "monthly" | "quarterly" | "half_yearly" | "yearly" | null
  joined_on: string | null; left_on: string | null; extras: Record<string, unknown>
  created_at: string; updated_at: string
}

async function read<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await apiFetch(path, { credentials: "same-origin", mode: "same-origin", cache: "no-store", redirect: "error", signal })
  if (!response.ok) throw new Error("Das Firmenprofil ist gerade nicht erreichbar. Bitte neu laden.")
  return response.json() as Promise<T>
}
export const readLegalForms = (signal: AbortSignal) => read<LegalFormCatalogue>("/v1/legal-forms", signal)
export const readCompanyProfile = (signal: AbortSignal) => read<CompanyProfileState>("/v1/company-profile", signal)
export const readCompanyPartners = (signal: AbortSignal) => read<{ data: CompanyPartner[]; total: number }>("/v1/company-partners", signal)
