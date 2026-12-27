import type { RelatedIssue } from "@/lib/bookkeeping-api"
import type { TaxFields } from "@/lib/tax-model"

// Building a format costs more than using it, and a list formats every cell.
const dateFormat = new Intl.DateTimeFormat("de-DE", { timeZone: "UTC" })
const moneyFormats = new Map<string, Intl.NumberFormat>()
function moneyFormat(currency: string, language: "de" | "en") {
  const key = language + currency
  const known = moneyFormats.get(key)
  if (known) return known
  const format = new Intl.NumberFormat(language === "en" ? "en-US" : "de-DE", { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2 })
  moneyFormats.set(key, format)
  return format
}

export type InvoiceStatus =
  "draft" | "final" | "sent" | "paid" | "partial" | "overdue" | "cancelled" | "accepted" | "declined" | "expired"
export type InvoiceFormat = "pdf" | "xrechnung" | "zugferd"
export type PaymentTerms =
  | { kind: "relative"; anchor: "issue_date"; days: number; text?: string }
  | { kind: "fixed"; due_date: string; text?: string }
  | { kind: "custom"; text: string; due_date?: string }
export type FieldIssue = { path: string; message: string; code?: string; requirement?: string }
export type DraftPaymentTerms = {
  kind?: PaymentTerms["kind"]
  anchor?: "issue_date"
  days?: number | null
  due_date?: string | null
  text?: string | null
}
export type Discount = { kind: "percent" | "amount"; value: string }
export type InvoiceRecipient = {
  name: string
  street: string
  zip: string
  city: string
  country: string
  address_extra?: string | null
}
export type ServiceTiming = { mode: "date" | "range" | "month" | "issue_date"; month?: string | null }
export type DocumentSettings = {
  service_timing?: ServiceTiming | null
  subject?: string | null
  header_text?: string | null
  footer_text?: string | null
  currency?: string
  language?: "de" | "en"
  payment_method?: "bank_transfer" | "cash" | "direct_debit" | "paypal" | "credit_card" | "netting" | "cheque"
  contact_person?: string | null
  cost_center?: string | null
  cash_discount?: { days: number; percent: string } | null
  discount?: Discount | null
  tax_regime?: "domestic" | "domestic_exempt" | "reverse_charge" | "intra_community" | "export" | "small_business" | "reverse_charge_eu" | "non_taxable_abroad" | "oss"
  /** Stated by the issuer: the supply is made in Germany. */
  place_of_supply?: "domestic"
  tax_exemption_reason?: string | null
}
export function defaultDocumentSettings(): DocumentSettings {
  return {
    service_timing: null,
    subject: "",
    header_text: "",
    footer_text: "",
    currency: "EUR",
    language: "de",
    payment_method: "bank_transfer",
    contact_person: "",
    cost_center: "",
    cash_discount: null,
    discount: null,
    tax_regime: "domestic",
    tax_exemption_reason: "",
  }
}
/** Keep saved values, including unrecognized values that need explicit repair. */
export function documentSettingsForm(settings?: DocumentSettings | null): DocumentSettings {
  const form = structuredClone({ ...defaultDocumentSettings(), ...settings })
  for (const key of ["subject", "header_text", "footer_text", "contact_person", "cost_center", "tax_exemption_reason"] as const)
    if (form[key] === null) form[key] = ""
  return form
}
// Invoice editor inputs retain their document conventions. Tax-model metadata,
// if supplied by the server, is read-only and never copied into draft writes.
export type InvoiceItem = Partial<TaxFields> & {
  id: string
  article_id: string | null
  name?: string | null
  discount?: Discount | null
  description: string
  quantity: string | number | null
  unit: string
  net_price: number | null
  tax_rate: string | number | null
  service_period_start?: string | null
  service_period_end?: string | null
  tax_exemption_reason?: string | null
  /** Server-calculated line amounts in minor units; absent for incomplete drafts. */
  base_net?: number | null
  discount_amount?: number | null
  document_discount_amount?: number | null
  line_net?: number | null
}
export type InvoiceAttachmentSnapshot = {
  document_id: string
  position: number
  filename: string
  bytes: number
  content_sha256: string
  media_type: string
  integrity: "verified" | "missing" | "corrupt"
  download_url: string
}
export type ArchiveMetadata = {
  archived?: boolean
  archived_at?: string | null
  can_delete?: boolean
  delete_block_reason?: string | null
}
export type Invoice = ArchiveMetadata & {
  id: string
  document_type: "invoice" | "quote"
  number: string | null
  created_at?: string
  status: InvoiceStatus
  contact_id: string | null
  seller_contact_id?: string | null
  buyer_name?: string
  buyer_snapshot: Record<string, unknown>
  seller_snapshot: Record<string, unknown>
  issue_date: string | null
  due_date: string | null
  delivery_date?: string | null
  service_period_start?: string | null
  service_period_end?: string | null
  payment_terms?: DraftPaymentTerms | null
  document_settings?: DocumentSettings | null
  recipient?: Partial<Record<keyof InvoiceRecipient, string | null>> | null
  document_ids?: string[]
  attachments?: InvoiceAttachmentSnapshot[]
  draft_version?: number
  idempotency_key?: string | null
  notes: string
  net_total: number | null
  tax_total: number | null
  gross_total: number | null
  remaining: number | null
  totals_complete?: boolean
  paid_sum: number
  monthly_service?: boolean
  payment_request_remaining?: number
  recognized_receivable_remaining?: number
  invoice_format?: InvoiceFormat
  pdf_business_case?: "domestic-standard" | "eu-reverse-charge" | null
  pdf_recipient_consent?: boolean
  /** Drafts only: details letters of this legal form need (GmbHG, HGB, AktG). */
  letterhead_missing?: { field: string; message: string }[]
  /** Drafts only: this revenue may already be booked. */
  warning_issues?: RelatedIssue[]
  pending_tax?: {
    mode?: "owner_force"
    override_reason_code?: "missing_seller_tax_id"
    accepted_at: string
    accepted_by: string
    completion_due_date: string
  } | null
  tax_completion_status?: "not_required" | "needs_supplement" | "needs_transmission" | "transmission_unknown" | "provider_accepted"
  delivery_status?: "not_sent" | "sending" | "unknown" | "failed" | "provider_accepted"
  delivery_attempt?: {
    idempotency_key: string
    to: string
    cc: string[]
    bcc: string[]
    status: "sending" | "unknown" | "failed" | "provider_accepted"
  } | null
  send_attempts?: Array<{
    idempotency_key: string | null
    to: string
    cc: string[]
    bcc: string[]
    status: "sending" | "unknown" | "failed" | "provider_accepted"
  }>
  pdf_sha256?: string | null
  xml_sha256?: string | null
  valid_until?: string | null
  source_template_id?: string | null
  items: InvoiceItem[]
  required_field_issues?: FieldIssue[]
}
export type InvoiceContact = {
  id: string
  display_name: string
  entity_type: string
  types: string[]
  email?: string
  phone?: string
  addresses?: Array<{
    id?: string
    kind?: string
    street: string
    zip: string
    city: string
    country: string
    address_extra?: string
  }>
  company_details?: {
    legal_name?: string
    [key: string]: unknown
  } | null
}
/**
 * What the company profile lacks for an e-invoice, the default format. Same
 * list as the API checks on issuing (apps/api/src/invoices/zugferd-format.ts).
 */
export function sellerProfileGaps(
  seller: InvoiceContact | undefined,
  count: number,
  payment: DocumentSettings["payment_method"] = "bank_transfer",
): string[] {
  if (!count) return ["Firmenprofil mit Name, Anschrift und Steuernummer"]
  if (!seller) return []
  const details = seller.company_details ?? {}
  const address = seller.addresses?.find((entry) => entry.kind === "billing") ?? seller.addresses?.[0]
  return sellerDataGaps({ ...address, ...details, name: details.legal_name || seller.display_name, email: seller.email, phone: seller.phone }, payment)
}
/** The same for the seller data a draft has taken over from the profile. */
export function sellerDataGaps(
  seller: Record<string, unknown>,
  payment: DocumentSettings["payment_method"] = "bank_transfer",
): string[] {
  const missing = (key: string) => typeof seller[key] !== "string" || !seller[key].trim()
  return [
    missing("name") ? "Name" : null,
    missing("street") ? "Straße" : null,
    missing("zip") ? "PLZ" : null,
    missing("city") ? "Ort" : null,
    missing("country") ? "Land" : null,
    missing("tax_number") && missing("tax_id") ? "Steuernummer oder USt-IdNr." : null,
    missing("email") ? "E-Mail-Adresse" : null,
    missing("phone") ? "Telefon" : null,
    payment === "bank_transfer" && missing("iban") ? "IBAN für Überweisungen" : null,
  ].filter((gap): gap is string => !!gap)
}
export const statusLabels: Record<InvoiceStatus, string> = {
  draft: "Entwurf",
  final: "Ausgestellt",
  sent: "Versendet",
  paid: "Bezahlt",
  partial: "Teilbezahlt",
  overdue: "Überfällig",
  cancelled: "Storniert",
  accepted: "Angenommen",
  declined: "Abgelehnt",
  expired: "Abgelaufen",
}
export const openStatuses: InvoiceStatus[] = [
  "final",
  "sent",
  "partial",
  "overdue",
]
export function buyerName(invoice: Invoice) {
  return (
    invoice.recipient?.name ||
    invoice.buyer_name ||
    String(
      invoice.buyer_snapshot?.display_name ||
        invoice.buyer_snapshot?.legal_name || invoice.buyer_snapshot?.name || invoice.buyer_snapshot?.company ||
        "Kunde nicht angegeben",
    )
  )
}
export function openAmount(invoice: Invoice) {
  return invoice.monthly_service
    ? (invoice.payment_request_remaining ?? invoice.remaining)
    : invoice.remaining
}
export function isOverdue(invoice: Invoice, today: string) {
  return (
    invoice.document_type === "invoice" && !invoice.archived &&
    openStatuses.includes(invoice.status) &&
    (openAmount(invoice) ?? 0) > 0 &&
    !!invoice.due_date &&
    invoice.due_date < today
  )
}
export function formatMoney(
  minor: number | bigint | null | undefined,
  currency = "EUR",
  language: "de" | "en" = "de",
) {
  if (minor == null) return "Noch unvollständig"
  if (typeof minor === "number" && !Number.isSafeInteger(minor))
    return "Nicht verfügbar"
  const value = BigInt(minor)
  const cents = (abs(value) + BigInt(50)) / BigInt(100)
  try {
    const parts = moneyFormat(currency, language).formatToParts(cents / BigInt(100))
    const formatted = parts.map((part) => part.type === "fraction"
      ? String(cents % BigInt(100)).padStart(2, "0")
      : part.value).join("")
    return `${value < BigInt(0) ? "−" : ""}${formatted}`
  } catch {
    return "Nicht verfügbar"
  }
}
export function formatDate(date: string | null | undefined) {
  return date && isIsoDate(date)
    ? dateFormat.format(
        new Date(`${date}T00:00:00Z`),
      )
    : "Nicht festgelegt"
}
export function isIsoDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  return (
    Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === value &&
    value >= "0001-01-01" &&
    value <= "9999-12-31"
  )
}
const abs = (value: bigint) => (value < BigInt(0) ? -value : value)
export function minorInput(value: number | null | undefined) {
  if (value == null || !Number.isSafeInteger(value) || value < 0) return ""
  const minor = BigInt(value)
  return `${minor / BigInt(10000)},${String(minor % BigInt(10000)).padStart(4, "0")}`
}
export function parseMinor(value: string) {
  const normalized = value.trim().replace(",", ".")
  if (!/^\d+(?:\.\d{1,4})?$/.test(normalized))
    throw new Error(
      "Zahl mit höchstens vier Nachkommastellen, ohne Tausendertrennzeichen angeben.",
    )
  const [whole, fraction = ""] = normalized.split(".")
  const minor = BigInt(whole) * BigInt(10000) + BigInt(fraction.padEnd(4, "0"))
  if (minor > BigInt(Number.MAX_SAFE_INTEGER))
    throw new Error("Der Betrag ist zu groß.")
  return minor
}
export type ItemForm = {
  key: string
  article_id?: string | null
  name?: string
  discount?: Discount | null
  description: string
  quantity: string
  unit: string
  price: string
  tax_rate: string
  non_exempt_tax_rate?: string
  price_error?: string
  service_period_start: string
  service_period_end: string
  tax_exemption_reason: string
}
export type DraftForm = {
  contact_id: string
  seller_contact_id: string
  document_settings: DocumentSettings
  recipient: InvoiceRecipient | null
  document_ids?: string[]
  issue_date: string
  terms_kind: "" | PaymentTerms["kind"]
  terms_days: string
  terms_due: string
  terms_text: string
  items: ItemForm[]
  buyer_reference: string
  delivery_date: string
  service_period_start: string
  service_period_end: string
  notes: string
}
/** Legacy absence stays absent until the user explicitly changes the mode. */
export function serviceTimingMode(form: Pick<DraftForm, "document_settings" | "service_period_start" | "service_period_end">): ServiceTiming["mode"] {
  return form.document_settings.service_timing?.mode ?? (form.service_period_start || form.service_period_end ? "range" : "date")
}
export function changeServiceTiming(form: DraftForm, mode: ServiceTiming["mode"]): DraftForm {
  return {
    ...form,
    document_settings: { ...form.document_settings, service_timing: mode === "month"
      ? { mode, month: form.document_settings.service_timing?.mode === "month" ? form.document_settings.service_timing.month ?? null : null }
      : { mode } },
    delivery_date: mode === "date" ? form.delivery_date : "",
    service_period_start: mode === "range" ? form.service_period_start : "",
    service_period_end: mode === "range" ? form.service_period_end : "",
  }
}
export function blankItem(): ItemForm {
  return {
    key: crypto.randomUUID(),
    name: "",
    discount: null,
    description: "",
    // Visible suggestions only; the user sees and may change them before saving.
    quantity: "1",
    unit: "",
    price: "",
    tax_rate: "19",
    service_period_start: "",
    service_period_end: "",
    tax_exemption_reason: "",
  }
}
/** Today's calendar date in Germany, as YYYY-MM-DD. */
export function todayIso() {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date())
}
/** Default payment term shown for a new invoice. */
export const DEFAULT_TERM_DAYS = "14"
/**
 * A new invoice starts with visible suggestions (today, service on the invoice
 * date, 14 days, one item with quantity 1 and 19 %). The server still stores
 * only what the user saves; existing drafts are read back unchanged.
 */
export function draftForm(invoice?: Invoice): DraftForm {
  if (!invoice) {
    const form = loadedDraftForm()
    return {
      ...form,
      issue_date: todayIso(),
      terms_kind: "relative",
      terms_days: DEFAULT_TERM_DAYS,
      document_settings: { ...form.document_settings, service_timing: { mode: "issue_date" } },
    }
  }
  return loadedDraftForm(invoice)
}
function loadedDraftForm(invoice?: Invoice): DraftForm {
  const terms = invoice?.payment_terms
  return {
    contact_id: invoice?.contact_id ?? "",
    seller_contact_id: invoice?.seller_contact_id ?? "",
    document_settings: documentSettingsForm(invoice?.document_settings),
    recipient: invoice?.recipient == null ? null : structuredClone({
      ...invoice.recipient,
      name: invoice.recipient.name ?? "", street: invoice.recipient.street ?? "",
      zip: invoice.recipient.zip ?? "", city: invoice.recipient.city ?? "",
      country: invoice.recipient.country ?? "", address_extra: invoice.recipient.address_extra ?? "",
    }),
    document_ids: invoice?.document_ids === undefined ? [] : structuredClone(invoice.document_ids),
    issue_date: invoice?.issue_date ?? "",
    terms_kind: terms?.kind ?? "",
    terms_days: terms?.kind === "relative" && terms.days != null ? String(terms.days) : "",
    terms_due: terms && terms.kind !== "relative" ? (terms.due_date ?? "") : "",
    terms_text: terms?.text ?? "",
    items: invoice
      ? invoice.items.map((item) => ({
          key: item.id,
          article_id: item.article_id,
          name: item.name ?? "",
          discount: item.discount == null ? null : structuredClone(item.discount),
          description: item.description ?? "",
          quantity: item.quantity == null ? "" : String(item.quantity),
          unit: item.unit ?? "",
          price: minorInput(item.net_price),
          tax_rate: item.tax_rate == null ? "" : String(Number(item.tax_rate)),
          service_period_start: item.service_period_start ?? "",
          service_period_end: item.service_period_end ?? "",
          tax_exemption_reason: item.tax_exemption_reason ?? "",
        }))
      : [blankItem()],
    buyer_reference: String(invoice?.buyer_snapshot.buyer_reference ?? ""),
    delivery_date: invoice?.delivery_date ?? "",
    service_period_start: invoice?.service_period_start ?? "",
    service_period_end: invoice?.service_period_end ?? "",
    notes: invoice?.notes ?? "",
  }
}
export class InvoiceFieldError extends Error {
  constructor(public fields: FieldIssue[]) {
    super("Bitte prüfe die markierten Angaben.")
  }
}
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value)

function unknownFields(value: Record<string, unknown>, allowed: string[], path: string, fields: FieldIssue[]) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) fields.push({ path: `${path}.${key}`, message: "Diese Angabe wird nicht unterstützt." })
  }
}

export function discountPayload(value: unknown, path: string, fields: FieldIssue[]): Discount | null {
  if (value == null) return null
  if (!isRecord(value)) {
    fields.push({ path, message: "Bitte einen gültigen Rabatt angeben." })
    return null
  }
  unknownFields(value, ["kind", "value"], path, fields)
  if (value.kind !== "percent" && value.kind !== "amount") {
    fields.push({ path: `${path}.kind`, message: "Bitte Prozent oder Betrag wählen." })
    return null
  }
  try {
    if (typeof value.value !== "string") throw new Error("Bitte einen Rabatt als Dezimalzahl angeben.")
    const minor = parseMinor(value.value)
    if (value.kind === "percent" && minor > BigInt(1000000))
      throw new Error("Ein Rabatt muss zwischen 0 und 100 Prozent liegen.")
    return { kind: value.kind, value: value.value.trim().replace(",", ".") }
  } catch (error) {
    fields.push({ path: `${path}.value`, message: (error as Error).message })
    return null
  }
}

function documentSettingsPayload(value: unknown, fields: FieldIssue[]): DocumentSettings {
  const defaults = defaultDocumentSettings()
  if (value == null) return defaults
  if (!isRecord(value)) {
    fields.push({ path: "document_settings", message: "Bitte gültige Dokumenteinstellungen angeben." })
    return defaults
  }
  unknownFields(value, [...Object.keys(defaults), "place_of_supply"], "document_settings", fields)
  const settings = { ...defaults }
  for (const key of ["subject", "header_text", "footer_text", "contact_person", "cost_center", "tax_exemption_reason"] as const) {
    if (value[key] === undefined) continue
    if (value[key] === null) settings[key] = ""
    else if (typeof value[key] !== "string")
      fields.push({ path: `document_settings.${key}`, message: "Bitte einen Text angeben." })
    else settings[key] = value[key]
  }
  if (value.currency !== undefined) {
    if (typeof value.currency !== "string" || !["EUR", "USD", "GBP", "CHF"].includes(value.currency))
      fields.push({ path: "document_settings.currency", message: "Bitte EUR, USD, GBP oder CHF wählen." })
    else settings.currency = value.currency
  }
  const options = {
    language: ["de", "en"],
    payment_method: ["bank_transfer", "cash", "direct_debit", "paypal", "credit_card", "netting", "cheque"],
    tax_regime: ["domestic", "domestic_exempt", "reverse_charge", "intra_community", "export", "small_business", "reverse_charge_eu", "non_taxable_abroad", "oss"],
    place_of_supply: ["domestic"],
  } as const
  for (const key of Object.keys(options) as Array<keyof typeof options>) {
    if (value[key] === undefined) continue
    if (typeof value[key] !== "string" || !(options[key] as readonly string[]).includes(value[key]))
      fields.push({ path: `document_settings.${key}`, message: "Bitte eine gültige Option wählen." })
    else Object.assign(settings, { [key]: value[key] })
  }
  if (value.service_timing != null) {
    const timing = value.service_timing
    const path = "document_settings.service_timing"
    if (!isRecord(timing)) fields.push({ path, message: "Bitte eine gültige Leistungsangabe wählen." })
    else {
      unknownFields(timing, ["mode", "month"], path, fields)
      if (!["date", "range", "month", "issue_date"].includes(String(timing.mode)))
        fields.push({ path: `${path}.mode`, message: "Bitte Datum, Zeitraum, Monat oder Rechnungsdatum wählen." })
      if (timing.month != null && (typeof timing.month !== "string" || !/^\d{4}-\d{2}$/.test(timing.month) || !isIsoDate(`${timing.month}-01`)))
        fields.push({ path: `${path}.month`, message: "Bitte einen gültigen Leistungsmonat angeben." })
      if (timing.mode !== "month" && timing.month != null)
        fields.push({ path: `${path}.month`, message: "Der Leistungsmonat gehört nur zur Auswahl Monat." })
      settings.service_timing = { mode: timing.mode as ServiceTiming["mode"], ...(timing.month !== undefined ? { month: timing.month as string | null } : {}) }
    }
  }
  settings.discount = discountPayload(value.discount, "document_settings.discount", fields)
  if (value.cash_discount != null) {
    const cash = value.cash_discount
    if (!isRecord(cash)) {
      fields.push({ path: "document_settings.cash_discount", message: "Bitte gültige Skontoangaben angeben." })
    } else {
      unknownFields(cash, ["days", "percent"], "document_settings.cash_discount", fields)
      if (typeof cash.days !== "number" || !Number.isInteger(cash.days) || cash.days < 0 || cash.days > 3650)
        fields.push({ path: "document_settings.cash_discount.days", message: "Bitte 0 bis 3650 ganze Kalendertage angeben." })
      try {
        if (typeof cash.percent !== "string") throw new Error("Bitte einen Skontosatz als Dezimalzahl angeben.")
        const percent = parseMinor(cash.percent)
        if (percent < BigInt(0) || percent > BigInt(1000000))
          throw new Error("Skonto muss zwischen 0 und 100 Prozent liegen.")
        if (typeof cash.days === "number") settings.cash_discount = { days: cash.days, percent: cash.percent.trim().replace(",", ".") }
      } catch (error) {
        fields.push({ path: "document_settings.cash_discount.percent", message: (error as Error).message })
      }
    }
  }
  if (settings.tax_regime === "oss")
    fields.push({ path: "document_settings.tax_regime", message: "OSS wird ohne Steuerland und dessen Steuersatz noch nicht unterstützt." })

  return settings
}

export const isGermany = (country: unknown) =>
  typeof country === "string" && ["de", "deutschland", "germany"].includes(country.trim().toLowerCase())

export function isZeroTaxRegime(settings?: DocumentSettings | null) {
  return !!settings?.tax_regime && settings.tax_regime !== "domestic" && settings.tax_regime !== "oss"
}

/** § 34a UStDV; same sentence as in the API. */
export const SMALL_BUSINESS_REASON = "Steuerfrei nach § 19 UStG (Kleinunternehmer)."

const regimeReasons: Partial<Record<NonNullable<DocumentSettings["tax_regime"]>, string>> = {
  small_business: SMALL_BUSINESS_REASON,
  reverse_charge: "Steuerschuldnerschaft des Leistungsempfängers.",
  reverse_charge_eu: "Steuerschuldnerschaft des Leistungsempfängers.",
  intra_community: "Steuerfreie innergemeinschaftliche Lieferung.",
  export: "Steuerfreie Ausfuhrlieferung.",
  non_taxable_abroad: "Nicht im Inland steuerbare Leistung.",
}

/** An explicit rule selection updates rates once, not during save/readback. */
export function changeTaxRegime(form: DraftForm, tax_regime: NonNullable<DocumentSettings["tax_regime"]>): DraftForm {
  if (tax_regime === "oss" || tax_regime === form.document_settings.tax_regime) return form
  const zero = isZeroTaxRegime({ tax_regime })
  // Item text is always an explicit override, even when it equals the header.
  const inheritedReason = (item: ItemForm) => !item.tax_exemption_reason
  return {
    ...form,
    document_settings: {
      ...form.document_settings,
      tax_regime,
      tax_exemption_reason: regimeReasons[tax_regime] ?? "",
    },
    items: form.items.map((item) => ({
      ...item,
      non_exempt_tax_rate: zero && item.tax_rate !== "0"
        ? item.tax_rate : item.non_exempt_tax_rate,
      tax_rate: zero ? "0" : item.tax_rate === "0" && inheritedReason(item)
        ? item.non_exempt_tax_rate || "19" : item.tax_rate,
      tax_exemption_reason: inheritedReason(item) ? "" : item.tax_exemption_reason,
    })),
  }
}

function recipientPayload(value: unknown, fields: FieldIssue[]): InvoiceRecipient | null {
  if (value == null) return null
  if (!isRecord(value)) {
    fields.push({ path: "recipient", message: "Bitte eine vollständige Rechnungsanschrift angeben." })
    return null
  }
  const keys = ["name", "street", "zip", "city", "country", "address_extra"] as const
  unknownFields(value, [...keys], "recipient", fields)
  const recipient: InvoiceRecipient = { name: "", street: "", zip: "", city: "", country: "" }
  for (const key of keys) {
    if (value[key] == null) {
      recipient[key] = ""
      continue
    }
    if (typeof value[key] !== "string")
      fields.push({ path: `recipient.${key}`, message: "Bitte als Text angeben." })
    else recipient[key] = value[key]
  }
  if (recipient.country && !/^[A-Z]{2}$/.test(recipient.country))
    fields.push({ path: "recipient.country", message: "Bitte ein Land auswählen." })
  return recipient
}

export const isInvoiceDocumentId = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
export const MAX_INVOICE_ATTACHMENTS = 20

function documentIdsPayload(value: unknown, fields: FieldIssue[]): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > MAX_INVOICE_ATTACHMENTS || !value.every(isInvoiceDocumentId) || new Set(value.map((id) => id.toLowerCase())).size !== value.length) {
    fields.push({ path: "document_ids", message: "Bitte höchstens 20 Anhänge jeweils einmal mit einer gültigen Dokument-ID auswählen." })
    return []
  }
  // Never trim, rewrite, sort or mutate an ID in the original write payload.
  return [...value]
}

export function draftPayload(form: DraftForm) {
  const fields: FieldIssue[] = []
  const document_settings = documentSettingsPayload(form.document_settings, fields)
  const recipient = recipientPayload(form.recipient, fields)
  const document_ids = documentIdsPayload(form.document_ids, fields)
  const check = (condition: boolean, path: string, message: string) => {
    if (!condition) fields.push({ path, message })
  }
  const timing = document_settings.service_timing
  if (timing) {
    check(timing.mode === "date" || !form.delivery_date, "delivery_date", "Das einzelne Leistungsdatum gehört nur zur Auswahl Datum.")
    for (const key of ["service_period_start", "service_period_end"] as const)
      check(timing.mode === "range" || !form[key], key, "Der Leistungszeitraum gehört nur zur Auswahl Zeitraum.")
  }
  check(
    !form.issue_date || isIsoDate(form.issue_date),
    "issue_date",
    "Bitte ein gültiges Rechnungsdatum angeben.",
  )
  check(
    !form.delivery_date || isIsoDate(form.delivery_date),
    "delivery_date",
    "Bitte ein gültiges Datum angeben.",
  )
  check(
    form.items.length <= 200,
    "items",
    "Bitte höchstens 200 Positionen angeben.",
  )
  for (const key of ["service_period_start", "service_period_end"] as const)
    check(!form[key] || isIsoDate(form[key]), key, "Bitte ein gültiges Datum angeben.")
  check(!form.service_period_start || !form.service_period_end || form.service_period_end >= form.service_period_start,
    "service_period_end", "Das Ende darf nicht vor dem Beginn liegen.")
  let payment_terms: DraftPaymentTerms | null = null
  const text = form.terms_text
  if (form.terms_kind === "relative") {
    check(
      !form.terms_days || (/^\d+$/.test(form.terms_days) && Number(form.terms_days) <= 3650),
      "payment_terms.days",
      "Bitte 0 bis 3650 Kalendertage angeben.",
    )
    payment_terms = {
      kind: "relative",
      anchor: "issue_date",
      ...(form.terms_days ? { days: Number(form.terms_days) } : {}),
      ...(text ? { text } : {}),
    }
  } else if (form.terms_kind === "fixed" || form.terms_kind === "custom") {
    check(
      !form.terms_due ||
        isIsoDate(form.terms_due),
      "payment_terms.due_date",
      "Bitte ein gültiges Fälligkeitsdatum angeben.",
    )
    payment_terms =
      form.terms_kind === "fixed"
        ? { kind: "fixed", ...(form.terms_due ? { due_date: form.terms_due } : {}), ...(text ? { text } : {}) }
        : {
            kind: "custom",
            text,
            ...(form.terms_due ? { due_date: form.terms_due } : {}),
          }
  } else if (text) payment_terms = { text }
  const items = form.items.map((item, index) => {
    const path = `items.${index}`
    check(item.name === undefined || typeof item.name === "string", `${path}.name`, "Bitte einen Positionstitel als Text angeben.")
    const discount = discountPayload(item.discount, `${path}.discount`, fields)
    if (item.price_error) fields.push({ path: `${path}.net_price`, message: item.price_error })
    let net_price: number | null = null
    try {
      if (item.price.trim()) net_price = Number(parseMinor(item.price))
    } catch (e) {
      check(false, `${path}.net_price`, (e as Error).message)
    }
    try {
      check(
        !item.quantity.trim() || (parseMinor(item.quantity) > BigInt(0) &&
          parseMinor(item.quantity) <= BigInt("999999990000")),
        `${path}.quantity`,
        "Bitte eine positive Menge bis einschließlich 99.999.999 angeben.",
      )
    } catch {
      check(
        false,
        `${path}.quantity`,
        "Bitte eine positive Menge mit höchstens vier Nachkommastellen angeben.",
      )
    }
    check(
      !item.tax_rate || ["0", "7", "19"].includes(item.tax_rate),
      `${path}.tax_rate`,
      "Bitte einen Steuersatz wählen.",
    )
    check(
      !item.service_period_start || isIsoDate(item.service_period_start),
      `${path}.service_period_start`,
      "Bitte den tatsächlichen Leistungsbeginn angeben.",
    )
    check(
      !item.service_period_end || (isIsoDate(item.service_period_end) &&
        (!item.service_period_start || item.service_period_end >= item.service_period_start)),
      `${path}.service_period_end`,
      "Bitte ein Leistungsende ab dem Leistungsbeginn angeben.",
    )
    return {
      ...(item.article_id ? { article_id: item.article_id } : {}),
      ...(item.name !== undefined ? { name: typeof item.name === "string" ? item.name : "" } : {}),
      ...(item.discount !== undefined ? { discount } : {}),
      description: item.description,
      quantity: item.quantity.trim().replace(",", ".") || null,
      unit: item.unit,
      net_price,
      tax_rate: item.tax_rate || null,
      tax_exemption_reason: item.tax_exemption_reason,
      service_period_start: item.service_period_start || null,
      service_period_end: item.service_period_end || null,
    }
  })
  if (fields.length) throw new InvoiceFieldError(fields)
  if (items.length && items.every((item) => item.quantity !== null && item.net_price !== null && item.tax_rate !== null))
    calculatePreviewTotals(form.items, { ...document_settings, tax_regime: "domestic" })
  return {
    contact_id: form.contact_id || null,
    seller_contact_id: form.seller_contact_id || null,
    issue_date: form.issue_date || null,
    payment_terms,
    document_settings,
    recipient,
    document_ids,
    items,
    buyer_reference: form.buyer_reference,
    delivery_date: form.delivery_date || null,
    service_period_start: form.service_period_start || null,
    service_period_end: form.service_period_end || null,
    notes: form.notes,
  }
}
export type DraftPayload = Omit<ReturnType<typeof draftPayload>, "document_ids"> & { document_ids?: string[] }
const halfUp = (numerator: bigint, denominator: bigint) =>
  (numerator + denominator / BigInt(2)) / denominator
const roundCents = (minor: bigint) => halfUp(minor, BigInt(100)) * BigInt(100)

function discountAmount(value: Discount | null | undefined, base: bigint, path: string) {
  const fields: FieldIssue[] = []
  const discount = discountPayload(value, path, fields)
  if (fields.length) throw new InvoiceFieldError(fields)
  if (!discount) return BigInt(0)
  const amount = parseMinor(discount.value)
  if (discount.kind === "amount" && amount > base)
    throw new InvoiceFieldError([{ path: `${path}.value`, message: "Der Rabatt darf den Nettobetrag nicht übersteigen." }])
  return discount.kind === "percent"
    ? halfUp((base / BigInt(100)) * amount, BigInt(1000000)) * BigInt(100)
    : roundCents(amount)
}

/** Allocate whole cents proportionally; largest remainders win, ties follow item order. */
function allocateDiscount(amount: bigint, bases: bigint[]) {
  const total = bases.reduce((sum, base) => sum + base, BigInt(0))
  if (total === BigInt(0)) return bases.map(() => BigInt(0))
  const cents = amount / BigInt(100)
  const shares = bases.map((base, index) => ({
    index,
    cents: cents * base / total,
    remainder: cents * base % total,
  }))
  let remaining = cents - shares.reduce((sum, share) => sum + share.cents, BigInt(0))
  const ordered = [...shares].sort((a, b) => a.remainder === b.remainder
    ? a.index - b.index
    : a.remainder > b.remainder ? -1 : 1)
  for (const share of ordered) {
    if (!remaining) break
    share.cents += BigInt(1)
    remaining -= BigInt(1)
  }
  return shares.map((share) => share.cents * BigInt(100))
}

function calculatePreviewTotals(items: ItemForm[], settings?: DocumentSettings | null) {
  if (!items.length || items.length > 200) throw new Error("Bitte 1 bis 200 Positionen angeben.")
  const bases = items.map((item) => {
    if (!["0", "7", "19"].includes(item.tax_rate) || (isZeroTaxRegime(settings) && item.tax_rate !== "0"))
      throw new Error("Bitte einen passenden Steuersatz wählen.")
    const quantity = parseMinor(item.quantity)
    if (quantity <= BigInt(0) || quantity > BigInt("999999990000"))
      throw new Error("Bitte eine gültige positive Menge angeben.")
    const minor = halfUp(parseMinor(item.price) * quantity, BigInt(10000))
    if (minor > BigInt(Number.MAX_SAFE_INTEGER))
      throw new InvoiceFieldError([{ path: "items", message: "Der Positionsbetrag ist zu groß." }])
    return roundCents(minor)
  })
  const discounts = items.map((item, index) => discountAmount(item.discount, bases[index], `items.${index}.discount`))
  const afterItems = bases.map((base, index) => base - discounts[index])
  const subtotal = afterItems.reduce((sum, value) => sum + value, BigInt(0))
  const discount = discountAmount(settings?.discount, subtotal, "document_settings.discount")
  const allocated = allocateDiscount(discount, afterItems)
  const groups = new Map<bigint, bigint>()
  for (const [index, item] of items.entries()) {
    const rate = BigInt(item.tax_rate)
    groups.set(rate, (groups.get(rate) ?? BigInt(0)) + afterItems[index] - allocated[index])
  }
  let net = BigInt(0), tax = BigInt(0)
  for (const [rate, value] of groups) {
    net += value
    tax += roundCents(halfUp(value * rate, BigInt(100)))
  }
  if (bases.some((base) => base > BigInt(Number.MAX_SAFE_INTEGER)) || net + tax > BigInt(Number.MAX_SAFE_INTEGER))
    throw new InvoiceFieldError([{ path: "items", message: "Die Rechnungssumme ist zu groß." }])
  return { net, tax, gross: net + tax, subtotal, discount, itemDiscount: discounts.reduce((sum, value) => sum + value, BigInt(0)) }
}

/** Display only: SCALE=4 HALF_UP, cent line amounts, proportional discounts, rate-group tax. */
export function previewTotals(items: ItemForm[], documentSettings?: DocumentSettings | null) {
  try {
    if (documentSettings?.tax_regime === "oss") return null
    return calculatePreviewTotals(items, documentSettings)
  } catch {
    return null
  }
}
export function duePreview(
  form: Pick<
    DraftForm,
    "terms_kind" | "terms_days" | "terms_due" | "issue_date"
  >,
) {
  if (form.terms_kind === "fixed" || form.terms_kind === "custom")
    return isIsoDate(form.terms_due) ? form.terms_due : null
  if (
    form.terms_kind !== "relative" ||
    !/^\d+$/.test(form.terms_days) ||
    Number(form.terms_days) > 3650 ||
    !isIsoDate(form.issue_date)
  )
    return null
  const date = new Date(`${form.issue_date}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + Number(form.terms_days))
  const result = date.toISOString().slice(0, 10)
  return isIsoDate(result) ? result : null
}
/** Compare JSON values structurally, never by insertion order. Unknown keys stay significant. */
function sameJson(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (Array.isArray(left) || Array.isArray(right))
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((value, index) => sameJson(value, right[index]))
  if (!isRecord(left) || !isRecord(right)) return false
  const leftKeys = Object.keys(left).filter((key) => left[key] !== undefined).sort()
  const rightKeys = Object.keys(right).filter((key) => right[key] !== undefined).sort()
  return leftKeys.length === rightKeys.length && leftKeys.every((key, index) => key === rightKeys[index] && sameJson(left[key], right[key]))
}

export function matchesDraft(invoice: Invoice, body: DraftPayload) {
  try {
    if (invoice.document_settings != null && !isRecord(invoice.document_settings)) return false
    const normalize = (value: DraftPayload) => {
      const fields: FieldIssue[] = []
      const settings = documentSettingsPayload(value.document_settings, fields)
      const recipient = recipientPayload(value.recipient, fields)
      const discount = (input: unknown, path: string) => {
        const parsed = discountPayload(input, path, fields)
        return parsed ? { kind: parsed.kind, value: String(parseMinor(parsed.value)) } : null
      }
      const normalized = {
        ...value,
        contact_id: value.contact_id || null,
        seller_contact_id: value.seller_contact_id || null,
        issue_date: value.issue_date || null,
        delivery_date: value.delivery_date || null,
        service_period_start: value.service_period_start || null,
        service_period_end: value.service_period_end || null,
        // A relation is unordered. Sort only a fresh comparison copy, never a
        // recorded request: legacy retries must retain their exact identity.
        document_ids: documentIdsPayload(value.document_ids, fields).sort(),
        document_settings: {
          ...settings,
          discount: discount(settings.discount, "document_settings.discount"),
          cash_discount: settings.cash_discount
            ? { days: settings.cash_discount.days, percent: String(parseMinor(settings.cash_discount.percent)) }
            : null,
        },
        recipient: recipient ? { address_extra: "", ...recipient } : null,
        items: value.items.map((item, index) => ({
          ...item,
          article_id: item.article_id || null,
          name: item.name ?? "",
          discount: discount(item.discount, `items.${index}.discount`),
          quantity: item.quantity == null || item.quantity === "" ? null : String(parseMinor(item.quantity)),
          tax_rate: item.tax_rate == null || item.tax_rate === "" ? null : String(Number(item.tax_rate)),
          service_period_start: item.service_period_start || null,
          service_period_end: item.service_period_end || null,
          // The API inherits the header reason only for an empty zero-rate
          // line. Compare that known normalization without rewriting attempts.
          tax_exemption_reason: item.tax_rate != null && Number(item.tax_rate) === 0 && !item.tax_exemption_reason
            ? (settings.tax_exemption_reason ?? "")
            : (item.tax_exemption_reason ?? ""),
        })),
      }
      if (fields.length) throw new InvoiceFieldError(fields)
      return normalized
    }
    const form = draftForm(invoice)
    return invoice.status === "draft" &&
      sameJson(normalize(draftPayload(form)), normalize({
        ...body,
        // Missing seller lets the server resolve its unique own company.
        seller_contact_id: body.seller_contact_id || invoice.seller_contact_id || null,
      })) &&
      invoice.due_date === duePreview(form)
  } catch {
    return false
  }
}

/** Option values the API can actually finalize today (direct_debit only as PDF). Saved other values stay visible. */
export const ISSUABLE_PAYMENT_METHODS = ["bank_transfer", "direct_debit", "cash"] as const

/** Local completeness list for the preview, when the server names no fields. */
export function missingDraftFields(form: DraftForm): FieldIssue[] {
  const missing: FieldIssue[] = []
  const add = (path: string, message: string) => missing.push({ path, message })
  if (!form.contact_id && !form.recipient?.name?.trim()) add("contact_id", "Kunde oder Empfänger")
  if (!form.issue_date) add("issue_date", "Rechnungsdatum")
  const timing = form.document_settings.service_timing
  if (timing?.mode === "month" && !timing.month) add("document_settings.service_timing.month", "Leistungsmonat")
  if (timing?.mode === "date" && !form.delivery_date) add("delivery_date", "Leistungsdatum")
  if (timing?.mode === "range" && (!form.service_period_start || !form.service_period_end))
    add("service_period_start", "Leistungszeitraum")
  if (!form.items.length) add("items", "Mindestens eine Position")
  form.items.forEach((item, index) => {
    const path = `items.${index}`
    if (!item.name?.trim() && !item.description.trim()) add(`${path}.name`, "Leistung")
    if (!item.price.trim()) add(`${path}.net_price`, "Preis netto")
    if (!item.quantity.trim()) add(`${path}.quantity`, "Menge")
    if (!item.tax_rate) add(`${path}.tax_rate`, "Steuersatz")
  })
  return missing
}
