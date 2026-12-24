import { formatMinor } from "@/lib/format"
import { parseMinor, type ArchiveMetadata } from "@/lib/invoices"

export type ContactType = "customer" | "supplier" | "own" | "insurance" | "other"
export type ContactAddress = {
  id: string
  kind: "billing" | "shipping" | "other"
  street: string
  zip: string
  city: string
  country: string
}
export type CompanyDetails = {
  contact_id?: string
  tenant_id?: string
  legal_name?: string | null
  tax_id?: string | null
  tax_number?: string | null
  commercial_register?: string | null
  managing_director?: string | null
  registered_office?: string | null
  iban?: string | null
  bic?: string | null
  logo_path?: string | null
}
export type PersonDetails = {
  contact_id?: string
  tenant_id?: string
  first_name?: string | null
  last_name?: string | null
  birth_date?: string | null
  position?: string | null
}
export type Contact = ArchiveMetadata & {
  id: string
  entity_type: "company" | "person"
  display_name: string
  abbreviation: string
  email: string
  phone: string
  website: string
  notes: string
  created_at: string
  updated_at: string
  addresses: ContactAddress[]
  company_details: CompanyDetails | null
  person_details: PersonDetails | null
  types: ContactType[]
  roles: string[]
}
export type Product = ArchiveMetadata & {
  id: string
  name: string
  description: string
  unit: string
  /** Exact SCALE=4 minor units. net_price_eur is a rounded display value only. */
  net_price: number
  net_price_eur: string
  tax_rate: number
  active: boolean
  /** Opaque version for the update check (articles have no updated_at). */
  version: string
}
export const contactTypeLabels: Record<ContactType, string> = {
  customer: "Kunde", supplier: "Lieferant", own: "Firmenprofil",
  insurance: "Versicherung", other: "Sonstiges",
}
/** Kontaktarten, die das UI anbietet. Versicherung und Sonstiges haben keinen
 * Leser; gespeicherte Werte bleiben im Payload erhalten. */
export const editableContactTypes = ["customer", "supplier"] as const satisfies readonly ContactType[]
export const addressKindLabels = { billing: "Rechnungsadresse", shipping: "Lieferadresse", other: "Weitere Adresse" }
export const companyDetailLabels = {
  legal_name: "Firmierung auf Rechnungen", managing_director: "Geschäftsführung",
  registered_office: "Sitz der Gesellschaft", commercial_register: "Handelsregister",
  tax_id: "USt-IdNr.", tax_number: "Steuernummer", iban: "IBAN", bic: "BIC",
} as const
export type CompanyDetailField = keyof typeof companyDetailLabels
export type ContactForm = {
  entity_type: Contact["entity_type"]
  display_name: string
  abbreviation: string
  email: string
  phone: string
  website: string
  notes: string
  addresses: ContactAddress[]
  types: ContactType[]
  roles: string[]
  company_details: Record<CompanyDetailField, string>
  person_details: { first_name: string; last_name: string; birth_date: string; position: string }
}
export type ContactPayload = Omit<ContactForm, "company_details" | "person_details"> & {
  company_details?: Record<CompanyDetailField, string>
  person_details?: { first_name: string; last_name: string; birth_date: string | null; position: string }
}
export type ProductForm = { name: string; description: string; unit: string; price: string; tax_rate: string; active: boolean }
export type ProductPayload = Pick<Product, "name" | "description" | "unit" | "net_price" | "tax_rate" | "active">
export type EditorIssues = Record<string, string>
export type CompanyDataKind = "contacts" | "articles"
export type CompanyDataRecord = Contact | Product
export type CompanyDataPayload = ContactPayload | ProductPayload

export function isCompanyDataId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
}
export function contactForm(contact?: Contact, own = false): ContactForm {
  return {
    entity_type: contact?.entity_type ?? "company", display_name: contact?.display_name ?? "",
    abbreviation: contact?.abbreviation ?? "", email: contact?.email ?? "", phone: contact?.phone ?? "",
    website: contact?.website ?? "", notes: contact?.notes ?? "",
    addresses: structuredClone(contact?.addresses ?? []),
    types: [...new Set([...(contact?.types ?? []), ...(own ? ["own" as const] : [])])],
    roles: [...(contact?.roles ?? [])],
    company_details: Object.fromEntries(Object.keys(companyDetailLabels).map((key) => [key, contact?.company_details?.[key as CompanyDetailField] ?? ""])) as Record<CompanyDetailField, string>,
    person_details: {
      ...personName(contact),
      birth_date: contact?.person_details?.birth_date ?? "", position: contact?.person_details?.position ?? "",
    },
  }
}
/** Persons are named by first and last name only. Older entries with just a
 * display name get it split on the last space, so nothing is lost on save. */
function personName(contact?: Contact) {
  const first = contact?.person_details?.first_name ?? "", last = contact?.person_details?.last_name ?? ""
  if (first || last || contact?.entity_type !== "person") return { first_name: first, last_name: last }
  const name = contact.display_name.trim(), split = name.lastIndexOf(" ")
  return split < 0 ? { first_name: "", last_name: name } : { first_name: name.slice(0, split), last_name: name.slice(split + 1) }
}
export function personDisplayName(form: ContactForm) {
  return `${form.person_details.first_name.trim()} ${form.person_details.last_name.trim()}`.trim()
}
export function contactPayload(form: ContactForm, own = false, initial?: Contact): ContactPayload {
  const { company_details, person_details, ...common } = structuredClone(form)
  return {
    ...common,
    ...(form.entity_type === "person" ? { display_name: personDisplayName(form) } : {}),
    types: [...new Set([...common.types, ...((own || initial?.types.includes("own")) ? ["own" as const] : [])])],
    ...(form.entity_type === "company"
      ? { company_details }
      : { person_details: { ...person_details, birth_date: person_details.birth_date || null } }),
  }
}
export function contactIssues(form: ContactForm): EditorIssues {
  const issues: EditorIssues = {}
  if (form.entity_type === "person" ? !personDisplayName(form) : !form.display_name.trim())
    issues[form.entity_type === "person" ? "last_name" : "display_name"] = "Bitte einen Namen angeben."
  if (form.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email)) issues.email = "Bitte eine gültige E-Mail-Adresse angeben."
  form.addresses.forEach((address, index) => {
    if (!address.country.trim()) issues[`address.${index}.country`] = "Bitte das Land auswählen."
  })
  return issues
}
/** Unit price for lists: cents as usual, up to four decimals when the stored
 * price has them (0,0125 € stays 0,0125 €, not 0,01 €). */
export function formatUnitPrice(minor: number): string {
  if (!Number.isSafeInteger(minor) || minor % 100 === 0) return formatMinor(minor)
  const value = BigInt(Math.abs(minor))
  const decimals = String(value % BigInt(10000)).padStart(4, "0").replace(/0$/, "")
  // formatMinor supplies grouping, currency sign and minus; only the decimals differ.
  return formatMinor(Number((minor < 0 ? -value : value) / BigInt(100) * BigInt(100))).replace(/,\d{2}(?=\D*$)/, `,${decimals}`)
}
export const productTaxRates = [19, 7, 0] as const
/** Price input: two decimals, more only when the stored price has them. */
function priceInput(minor: number) {
  const value = BigInt(Math.abs(minor))
  const fraction = String(value % BigInt(10000)).padStart(4, "0").replace(/0{1,2}$/, "")
  const whole = (value / BigInt(10000)).toLocaleString("de-DE")
  return `${minor < 0 ? "-" : ""}${whole},${fraction.padEnd(2, "0")}`
}
export function productForm(product?: Product, smallBusiness = false): ProductForm {
  return {
    name: product?.name ?? "", description: product?.description ?? "", unit: product?.unit ?? "Stk",
    price: product ? priceInput(product.net_price) : "",
    tax_rate: String(product?.tax_rate ?? (smallBusiness ? 0 : 19)), active: product?.active ?? true,
  }
}
function productMinor(value: string) {
  let text = value.trim().replace(/\s|€/g, "")
  const negative = text.startsWith("-")
  if (negative) text = text.slice(1)
  // Accept German thousands separators ("1.200,00"); the decimal comma stays.
  if (/^\d{1,3}(?:\.\d{3})+(?:,\d*)?$/.test(text)) text = text.replace(/\./g, "")
  if (!text) throw new Error("Bitte einen Nettopreis angeben.")
  let minor: bigint
  try { minor = parseMinor(text) } catch { throw new Error("Bitte einen Preis wie 1.200,00 angeben.") }
  return Number(negative ? -minor : minor)
}
export function productIssues(form: ProductForm): EditorIssues {
  const issues: EditorIssues = {}
  if (!form.name.trim()) issues.name = "Bitte einen Produktnamen angeben."
  if (!form.unit.trim()) issues.unit = "Bitte eine Einheit angeben."
  try { productMinor(form.price) } catch (error) { issues.price = error instanceof Error ? error.message : "Bitte den Nettopreis prüfen." }
  if (!Number.isFinite(Number(form.tax_rate))) issues.tax_rate = "Bitte einen Steuersatz auswählen."
  return issues
}
export function productPayload(form: ProductForm): ProductPayload {
  return {
    name: form.name, description: form.description, unit: form.unit,
    net_price: productMinor(form.price), tax_rate: Number(form.tax_rate), active: form.active,
  }
}
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]))
  return value
}
export function sameCompanyData(a: unknown, b: unknown) { return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b)) }
export function validateCompanyData(kind: "contacts", value: unknown, id?: string): Contact
export function validateCompanyData(kind: "articles", value: unknown, id?: string): Product
export function validateCompanyData(kind: CompanyDataKind, value: unknown, id?: string): CompanyDataRecord
export function validateCompanyData(kind: CompanyDataKind, value: unknown, id?: string): CompanyDataRecord {
  const row = value as CompanyDataRecord | null
  const fail = () => { throw new Error("Die gespeicherten Angaben konnten nicht bestätigt werden.") }
  if (!row || !isCompanyDataId(row.id) || (id !== undefined && row.id !== id)) return fail()
  if (kind === "articles") {
    const product = row as Product
    if (![product.name, product.description, product.unit, product.net_price_eur, product.version].every((item) => typeof item === "string") ||
      !Number.isSafeInteger(product.net_price) || !Number.isFinite(product.tax_rate) || typeof product.active !== "boolean") return fail()
    return product
  }
  const contact = row as Contact
  if (!["company", "person"].includes(contact.entity_type) ||
    ![contact.display_name, contact.abbreviation, contact.email, contact.phone, contact.website, contact.notes, contact.created_at, contact.updated_at].every((item) => typeof item === "string") ||
    !Array.isArray(contact.types) || contact.types.some((type) => !Object.hasOwn(contactTypeLabels, type)) ||
    !Array.isArray(contact.roles) || contact.roles.some((role) => typeof role !== "string") ||
    !Array.isArray(contact.addresses) || contact.addresses.some((address) => !address || !isCompanyDataId(address.id) || !Object.hasOwn(addressKindLabels, address.kind) || ![address.street, address.zip, address.city, address.country].every((item) => typeof item === "string")) ||
    new Set(contact.addresses.map((address) => address.id)).size !== contact.addresses.length) return fail()
  for (const details of [contact.company_details, contact.person_details]) {
    if (details !== null && (!details || typeof details !== "object" || Array.isArray(details) || Object.values(details).some((item) => item !== null && typeof item !== "string"))) return fail()
  }
  return contact
}
