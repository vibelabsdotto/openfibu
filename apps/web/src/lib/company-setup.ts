import { useQuery } from "@tanstack/react-query"
import { apiFetch } from "./changes"
import type { Contact } from "./company-data"
import {
  readCompanyPartners, readCompanyProfile, readLegalForms, type Activity, type CompanyPartner, type CompanyProfile, type CompanyProfileState, type LegalForm,
  type LegalFormCatalogue,
  type PartnerRole, type ProfitMethod, type TaxProperties,
} from "./legal-forms"
import { berlinToday } from "./periods"
import { queryOptions, type ResourceQuery } from "./resources"

/**
 * Form state of the company profile, shared by the first setup and by
 * Einstellungen > Unternehmen. An undefined choice means "the recommendation":
 * the API fills it in, so every default has one source.
 */
export type ProfileForm = {
  legal_form: string
  valid_from?: string
  activity?: Activity
  profit_method?: ProfitMethod
  founded_on: string
  fiscal_year_start_month?: number
  vat_status?: CompanyProfile["vat_status"]
  vat_method?: CompanyProfile["vat_method"]
  vat_period?: CompanyProfile["vat_period"]
  vat_extension?: boolean
  trade_tax_rate: string
  municipality: string
  federal_state: string
  tax_office: string
  tax_advisor?: boolean
  charitable?: boolean
  corporate_tax_option?: boolean
  in_formation?: boolean
  in_liquidation?: boolean
  extras?: Record<string, unknown>
  register_court: string
  register_number: string
  registered_office: string
  management: { name: string; role: string; chair: boolean }[]
  supervisory_board_chair: string
  share_capital: string
  reserve_rate: string
  reserve_minimum: string
  reserve_cap_rate: string
}
export type PartnerForm = {
  key: string
  role: PartnerRole
  name: string
  /** Address for the tax return; drafts saved earlier do not have it. */
  contact_id?: string | null
  natural_person: boolean
  managing: boolean
  contribution: string
  liability_amount: string
  share_parts: string
  share_count: string
  unit_label: string
  joined_on: string
  left_on: string
}
export type CompanyForm = {
  name: string; street: string; zip: string; city: string; country: string; tax_number: string; vat_id: string
}
export type ProfilePreview = {
  dry_run: true
  profile: Omit<CompanyProfile, "id" | "created_at" | "updated_at">
  properties: TaxProperties | null
  changes: { field: string; before: unknown; after: unknown }[]
  accounts_created: { number: string; name: string }[]
  warnings: { code: string; message: string }[]
}
export type ProfileDefaults = ProfilePreview["profile"]

export const TAX_NUMBER = /^(?:\d{2,3}[/ ]\d{3,4}[/ ]\d{4,5}|\d{5}[/ ]\d{5}|\d{13})$/
export const VAT_ID = /^DE\d{9}$/

export const emptyProfile: ProfileForm = {
  legal_form: "", founded_on: "", trade_tax_rate: "", municipality: "", federal_state: "", tax_office: "",
  register_court: "", register_number: "", registered_office: "", management: [], supervisory_board_chair: "",
  share_capital: "", reserve_rate: "", reserve_minimum: "", reserve_cap_rate: "",
}
export const emptyCompany: CompanyForm = { name: "", street: "", zip: "", city: "", country: "DE", tax_number: "", vat_id: "" }

/** "25.000,50" and "25000.5" both work; null for anything else. */
export function parseNumber(value: string): number | null {
  let text = value.replace(/[\s€%]/g, "")
  if (text.includes(",") || /^\d{1,3}(\.\d{3})+$/.test(text)) text = text.replace(/\./g, "").replace(",", ".")
  return /^\d+(\.\d+)?$/.test(text) ? Number(text) : null
}
const numberText = (value: number | null) =>
  value === null ? "" : value.toLocaleString("de-DE", { maximumFractionDigits: 4 })
const numberOrNull = (value: string) => (value.trim() ? parseNumber(value) : null)

export function profileForm(profile: CompanyProfile): ProfileForm {
  return {
    ...profile,
    founded_on: profile.founded_on ?? "",
    federal_state: profile.federal_state ?? "",
    trade_tax_rate: numberText(profile.trade_tax_rate),
    share_capital: numberText(profile.share_capital),
    reserve_rate: numberText(profile.reserve_rate),
    reserve_minimum: numberText(profile.reserve_minimum),
    reserve_cap_rate: numberText(profile.reserve_cap_rate),
  }
}
/** Another legal form starts again with its own recommendations. */
export function changeLegalForm(form: ProfileForm, legalForm: string): ProfileForm {
  if (form.legal_form === legalForm) return form
  return {
    ...form, legal_form: legalForm, activity: undefined, profit_method: undefined, fiscal_year_start_month: undefined,
    vat_status: undefined, vat_method: undefined, vat_period: undefined, vat_extension: undefined,
    charitable: undefined, corporate_tax_option: undefined, in_formation: undefined, in_liquidation: undefined, extras: undefined,
    register_number: "", share_capital: "", reserve_rate: "", reserve_minimum: "", reserve_cap_rate: "",
  }
}
/** Body of PUT /v1/company-profile; undefined fields are left out by JSON. */
export function profilePayload(form: ProfileForm, validFrom: string) {
  // Small businesses and exempt companies send no advance returns.
  const returns = (form.vat_status ?? "regular") === "regular"
  return {
    valid_from: validFrom,
    legal_form: form.legal_form,
    activity: form.activity,
    profit_method: form.profit_method,
    founded_on: form.founded_on || null,
    fiscal_year_start_month: form.fiscal_year_start_month,
    vat_status: form.vat_status,
    vat_method: form.vat_method,
    vat_period: form.vat_period,
    vat_extension: returns && form.vat_period !== "yearly" ? form.vat_extension : false,
    trade_tax_rate: numberOrNull(form.trade_tax_rate),
    municipality: form.municipality,
    federal_state: form.federal_state || null,
    tax_office: form.tax_office,
    tax_advisor: form.tax_advisor,
    charitable: form.charitable,
    corporate_tax_option: form.corporate_tax_option,
    in_formation: form.in_formation,
    in_liquidation: form.in_liquidation,
    // Both entries belong to a winding up only.
    extras: form.extras && (form.in_liquidation ? form.extras : { ...form.extras, liquidation_ended_on: undefined, liquidation_keeps_fiscal_year: undefined }),
    register_court: form.register_court,
    register_number: form.register_number,
    registered_office: form.registered_office,
    management: form.management.filter((manager) => manager.name.trim()),
    supervisory_board_chair: form.supervisory_board_chair,
    share_capital: numberOrNull(form.share_capital),
    reserve_rate: numberOrNull(form.reserve_rate),
    reserve_minimum: numberOrNull(form.reserve_minimum),
    reserve_cap_rate: numberOrNull(form.reserve_cap_rate),
  }
}

/** Which partner fields matter follows from the role and the kind of capital. */
export type PartnerField = "contribution" | "liability_amount" | "share_parts" | "share_count" | "unit_label" | "managing"
export function partnerFields(form: LegalForm, role: PartnerRole): { field: PartnerField; label: string; addon?: string; description?: string }[] {
  const parts = { field: "share_parts" as const, label: "Anteil am Gewinn", description: "Als Verhältnis, zum Beispiel 1 zu 1 oder 2 zu 1." }
  const managing = form.organs.management ? [{ field: "managing" as const, label: "Führt die Geschäfte" }] : []
  switch (role) {
    case "general_partner":
      return [{ field: "contribution", label: "Einlage", addon: "€", description: "Was die Person eingebracht hat." }, parts, ...managing]
    case "limited_partner":
      return [
        { field: "contribution", label: "Vereinbarte Einlage", addon: "€" },
        { field: "liability_amount", label: "Haftsumme im Register", addon: "€", description: "Bis zu diesem Betrag haftet die Person." },
        parts,
      ]
    case "shareholder":
      return [{ field: "contribution", label: form.minimum_capital !== null ? "Anteil am Kapital" : "Einlage", addon: "€" }]
    case "member":
      return form.capital === "cooperative"
        ? [{ field: "share_count", label: "Geschäftsanteile", description: "Anzahl der Anteile." }, { field: "contribution", label: "Geschäftsguthaben", addon: "€", description: "Eingezahlter Betrag." }]
        : []
    case "unit_owner":
      return [
        { field: "unit_label", label: "Wohnung", description: "Zum Beispiel Wohnung 3, 2. OG." },
        { field: "share_parts", label: "Miteigentumsanteil", description: "Zum Beispiel 125 von 1.000. Trage 125 ein." },
      ]
    case "silent":
      return [{ field: "contribution", label: "Einlage", addon: "€" }]
    default:
      return []
  }
}
export function newPartner(form: LegalForm, role: PartnerRole): PartnerForm {
  const full = role === "general_partner"
  return {
    // Fully liable partners manage the company unless agreed otherwise.
    key: crypto.randomUUID(), role, name: "", natural_person: !(full && form.no_natural_full_partner), managing: full, contribution: "", liability_amount: "",
    share_parts: "", share_count: "", unit_label: "", joined_on: "", left_on: "",
  }
}
export function partnerForm(partner: CompanyPartner): PartnerForm {
  return {
    key: partner.id, role: partner.role, name: partner.name, contact_id: partner.contact_id, natural_person: partner.natural_person, managing: partner.managing,
    contribution: partner.contribution ? numberText(partner.contribution) : "", liability_amount: numberText(partner.liability_amount),
    share_parts: numberText(partner.share_parts), share_count: numberText(partner.share_count), unit_label: partner.unit_label,
    joined_on: partner.joined_on ?? "", left_on: partner.left_on ?? "",
  }
}
export function partnerPayload(partner: PartnerForm) {
  return {
    role: partner.role, name: partner.name.trim(), contact_id: partner.contact_id ?? null, natural_person: partner.natural_person, managing: partner.managing,
    contribution: numberOrNull(partner.contribution) ?? 0, liability_amount: numberOrNull(partner.liability_amount),
    share_parts: numberOrNull(partner.share_parts), share_count: numberOrNull(partner.share_count),
    unit_label: partner.unit_label, joined_on: partner.joined_on || null, left_on: partner.left_on || null,
  }
}
export function partnerIssues(partner: PartnerForm): Partial<Record<keyof PartnerForm, string>> {
  const issues: Partial<Record<keyof PartnerForm, string>> = {}
  if (!partner.name.trim()) issues.name = "Bitte einen Namen angeben."
  for (const field of ["contribution", "liability_amount"] as const)
    if (partner[field].trim() && parseNumber(partner[field]) === null) issues[field] = "Bitte einen Betrag wie 1.000,00 angeben."
  for (const field of ["share_parts", "share_count"] as const) {
    const value = parseNumber(partner[field])
    if (partner[field].trim() && (value === null || !Number.isInteger(value))) issues[field] = "Bitte eine ganze Zahl angeben."
  }
  if (partner.joined_on && partner.left_on && partner.left_on < partner.joined_on) issues.left_on = "Der Austritt liegt vor dem Eintritt."
  return issues
}
/** Roles the setup asks for: statutory minimum, or people behind a capital. */
export function setupRoles(form: LegalForm) {
  if (form.capital === "owner") return []
  return form.partner_roles.filter((role) => role.min > 0)
}

/** In partnerships the partners themselves manage; elsewhere others may. */
export const managedByPartners = (form: LegalForm) =>
  ["partners", "limited_partners", "share_capital_with_partners"].includes(form.capital)

/** Known data of a company that was already in use before it chose a form. */
export function companyFromContact(contact: Contact | undefined): { company: CompanyForm; profile: Partial<ProfileForm> } {
  if (!contact) return { company: emptyCompany, profile: {} }
  const details = contact.company_details
  const address = contact.addresses.find((item) => item.kind === "billing") ?? contact.addresses[0]
  const register = /^(.*?)[\s,]*\b(?:HRA|HRB|GnR|PR|GsR|VR)\s*(.+)$/.exec(details?.commercial_register ?? "")
  return {
    company: {
      name: details?.legal_name || contact.display_name, street: address?.street ?? "", zip: address?.zip ?? "", city: address?.city ?? "",
      country: address?.country || "DE", tax_number: details?.tax_number ?? "", vat_id: details?.tax_id ?? "",
    },
    profile: {
      register_court: register?.[1] ?? "", register_number: register?.[2] ?? "", registered_office: details?.registered_office ?? "",
      management: (details?.managing_director ?? "").split(",").map((name) => name.trim()).filter(Boolean).map((name) => ({ name, role: "", chair: false })),
    },
  }
}

/** First day of the running fiscal year, never before the founding. A company
 * founded in the year before starts with its founding: that year still needs its closing. */
export function defaultValidFrom(today: string, startMonth: number, foundedOn: string) {
  const month = String(startMonth).padStart(2, "0")
  const year = Number(today.slice(0, 4)) - (today.slice(5, 7) < month ? 1 : 0)
  const start = `${year}-${month}-01`
  return foundedOn >= `${year - 1}-${month}-01` ? foundedOn : start
}

// -- requests -------------------------------------------------------------

export type ProfileIssue = { field: string; code: string; message: string }
export class CompanySetupError extends Error {
  constructor(message: string, public status: number, public code: string, public fields: ProfileIssue[]) { super(message) }
}
export async function companyRequest<T>(path: string, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" = "GET", body?: unknown, signal?: AbortSignal): Promise<T> {
  let response: Response
  try {
    response = await apiFetch(path, {
      method, credentials: "same-origin", mode: "same-origin", cache: "no-store", redirect: "error",
      signal: signal ?? AbortSignal.timeout(20000),
      ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new CompanySetupError("Keine Verbindung. Deine Eingaben sind noch da, versuche es gleich noch einmal.", 0, "network", [])
  }
  const data: unknown = await response.json().catch(() => null)
  if (response.ok) return data as T
  const error = (data ?? {}) as { error?: unknown; message?: unknown; fields?: unknown }
  const fields = Array.isArray(error.fields) ? error.fields.filter((item): item is ProfileIssue => typeof item?.message === "string" && typeof item?.field === "string") : []
  throw new CompanySetupError(
    typeof error.message === "string" && response.status < 500 && response.status !== 401 ? error.message
      : response.status === 401 ? "Deine Sitzung ist abgelaufen. Bitte melde dich erneut an."
      : response.status === 403 ? "Nur der Inhaber kann das ändern."
      : response.status === 400 ? "Bitte prüfe deine Angaben."
      : "Das hat nicht geklappt. Bitte versuche es gleich noch einmal.",
    response.status, typeof error.error === "string" ? error.error : "request_failed", fields,
  )
}

export const legalFormsQuery: ResourceQuery<LegalFormCatalogue> = { queryKey: ["legal-forms", "/v1/legal-forms"], load: readLegalForms, staleTime: Infinity }
export const companyProfileQuery = (userId: string): ResourceQuery<CompanyProfileState> => ({ queryKey: ["company", "profile", userId, "/v1/company-profile"], load: readCompanyProfile })
export const companyPartnersQuery = (userId: string) => ({ queryKey: ["company", "partners", userId, "/v1/company-partners"], load: readCompanyPartners })

export const useLegalForms = () => useQuery({ ...queryOptions(legalFormsQuery), enabled: !import.meta.env.SSR })

/** A date field reports every key press, so a year starts as 0002. */
export const completeDate = (value: string) => /^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)

/** Recommendations for a legal form, computed by the API without writing. */
export function useProfileDefaults(form: ProfileForm, day: string) {
  const { legal_form, activity, profit_method, vat_status } = form
  const founded_on = completeDate(form.founded_on) ? form.founded_on : ""
  const start = completeDate(day) ? day : berlinToday()
  const valid_from = founded_on > start ? founded_on : start
  return useQuery({
    queryKey: ["company", "profile-defaults", "/v1/company-profile", legal_form, activity, profit_method, founded_on, vat_status, valid_from],
    queryFn: ({ signal }) => previewProfile({ valid_from, legal_form, activity, profit_method, founded_on: founded_on || null, vat_status }, signal),
    enabled: !import.meta.env.SSR && !!legal_form,
    placeholderData: (previous) => (previous?.profile.legal_form === legal_form ? previous : undefined),
  })
}
export const previewProfile = (body: object, signal?: AbortSignal) =>
  companyRequest<ProfilePreview>("/v1/company-profile", "PUT", { ...body, dry_run: true }, signal)

/** Company profile of the signed-in tenant; the cache is cleared on sign-out. */
export const useCompanyProfile = (userId: string) =>
  useQuery({ ...queryOptions(companyProfileQuery(userId)), enabled: !import.meta.env.SSR })
export const useCompanyPartners = (userId: string) =>
  useQuery({ ...queryOptions(companyPartnersQuery(userId)), enabled: !import.meta.env.SSR })
