import { isIsoDate, minorInput, parseMinor, type ArchiveMetadata } from "@/lib/invoices"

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
}
export const contactTypeLabels: Record<ContactType, string> = {
  customer: "Kunde", supplier: "Lieferant", own: "Eigenes Unternehmen",
  insurance: "Versicherung", other: "Sonstiges",
}
export const addressKindLabels = { billing: "Rechnungsadresse", shipping: "Lieferadresse", other: "Weitere Adresse" }
export const companyDetailLabels = {
  legal_name: "Vollständiger Firmenname", managing_director: "Geschäftsführung",
  registered_office: "Satzungssitz", commercial_register: "Handelsregister",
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
      first_name: contact?.person_details?.first_name ?? "", last_name: contact?.person_details?.last_name ?? "",
      birth_date: contact?.person_details?.birth_date ?? "", position: contact?.person_details?.position ?? "",
    },
  }
}
export function contactPayload(form: ContactForm, own = false, initial?: Contact): ContactPayload {
  const { company_details, person_details, ...common } = structuredClone(form)
  return {
    ...common,
    types: [...new Set([...common.types, ...((own || initial?.types.includes("own")) ? ["own" as const] : [])])],
    ...(form.entity_type === "company"
      ? { company_details }
      : { person_details: { ...person_details, birth_date: person_details.birth_date || null } }),
  }
}
export function contactIssues(form: ContactForm): EditorIssues {
  const issues: EditorIssues = {}
  if (!form.display_name.trim()) issues.display_name = "Bitte einen Namen angeben."
  if (form.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email)) issues.email = "Bitte eine gültige E-Mail-Adresse angeben."
  if (form.entity_type === "person" && form.person_details.birth_date && !isIsoDate(form.person_details.birth_date)) issues.birth_date = "Bitte ein gültiges Geburtsdatum angeben."
  form.addresses.forEach((address, index) => {
    if (!address.country.trim()) issues[`address.${index}.country`] = "Bitte das Land angeben."
  })
  return issues
}
export function productForm(product?: Product): ProductForm {
  return {
    name: product?.name ?? "", description: product?.description ?? "", unit: product?.unit ?? "Stk",
    price: product ? (product.net_price < 0 ? `-${minorInput(-product.net_price)}` : minorInput(product.net_price)) : "0,0000",
    tax_rate: String(product?.tax_rate ?? 19).replace(".", ","), active: product?.active ?? true,
  }
}
function productMinor(value: string) {
  const text = value.trim()
  return Number(text.startsWith("-") ? -parseMinor(text.slice(1)) : parseMinor(text))
}
export function productIssues(form: ProductForm): EditorIssues {
  const issues: EditorIssues = {}
  if (!form.name.trim()) issues.name = "Bitte einen Produktnamen angeben."
  if (!form.unit.trim()) issues.unit = "Bitte eine Einheit angeben."
  try { productMinor(form.price) } catch (error) { issues.price = error instanceof Error ? error.message : "Bitte den Nettopreis prüfen." }
  const rate = form.tax_rate.trim().replace(",", ".")
  if (!/^\d+(?:\.\d{1,2})?$/.test(rate) || Number(rate) > 100) issues.tax_rate = "Steuersatz zwischen 0 und 100 mit höchstens zwei Nachkommastellen angeben."
  return issues
}
export function productPayload(form: ProductForm): ProductPayload {
  return {
    name: form.name, description: form.description, unit: form.unit,
    net_price: productMinor(form.price), tax_rate: Number(form.tax_rate.trim().replace(",", ".")), active: form.active,
  }
}
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]))
  return value
}
export function sameCompanyData(a: unknown, b: unknown) { return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b)) }
function normalizedContact(payload: ContactPayload) {
  return {
    ...payload,
    addresses: [...payload.addresses].sort((a, b) => a.id.localeCompare(b.id)),
    types: [...new Set(payload.types)].sort(), roles: [...new Set(payload.roles)].sort(),
  }
}
export function matchesContact(saved: Contact, payload: ContactPayload): boolean {
  return sameCompanyData(normalizedContact(contactPayload(contactForm(saved))), normalizedContact(payload))
}
export function matchesProduct(saved: Product, payload: ProductPayload): boolean {
  const { name, description, unit, net_price, tax_rate, active } = saved
  return sameCompanyData({ name, description, unit, net_price, tax_rate, active }, payload)
}
/** Ignore DB array ordering, but keep all values and the protected logo reference. */
export function companyDataSnapshot(record: CompanyDataRecord): unknown {
  if (!("entity_type" in record)) return record
  return {
    ...normalizedContact(contactPayload(contactForm(record))),
    id: record.id, updated_at: record.updated_at,
    logo_path: record.company_details?.logo_path ?? "",
  }
}
export function validateCompanyData(kind: "contacts", value: unknown, id?: string): Contact
export function validateCompanyData(kind: "articles", value: unknown, id?: string): Product
export function validateCompanyData(kind: CompanyDataKind, value: unknown, id?: string): CompanyDataRecord
export function validateCompanyData(kind: CompanyDataKind, value: unknown, id?: string): CompanyDataRecord {
  const row = value as CompanyDataRecord | null
  const fail = () => { throw new Error("Die gespeicherten Unternehmensdaten konnten nicht bestätigt werden.") }
  if (!row || !isCompanyDataId(row.id) || (id !== undefined && row.id !== id)) return fail()
  if (kind === "articles") {
    const product = row as Product
    if (![product.name, product.description, product.unit, product.net_price_eur].every((item) => typeof item === "string") ||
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
