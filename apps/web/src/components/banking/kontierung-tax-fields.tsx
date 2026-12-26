"use client"

import { useId, type ReactNode } from "react"
import { BookkeepingSelect } from "@/components/bookkeeping/bookkeeping-shared"
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { isIsoDate } from "@/lib/invoices"
import { inputTaxDeductionLabels, taxRecord, type InputTaxDeduction, type TaxCase, type TaxCaseCatalog, type TaxFields, type TaxRateStatus } from "@/lib/tax-model"

/** Typed replacement for the former free JSON field. The server catalogue decides
 * which facts a case needs; this module only renders and validates their shape. */
export type TaxInput = {
  taxCategory: string; taxSubcase: string; rateChoice: string; taxRate: string; taxDate: string
  deduction: InputTaxDeduction | ""; deductionPercent: string; deductionBasis: string; deductionReason: string
  context: Record<string, string>; extraContext: Record<string, unknown>
}
export const emptyTaxInput: TaxInput = {
  taxCategory: "", taxSubcase: "", rateChoice: "", taxRate: "", taxDate: "",
  deduction: "", deductionPercent: "", deductionBasis: "", deductionReason: "", context: {}, extraContext: {},
}
export type TaxPayloadFields = Pick<TaxFields, "tax_category" | "tax_subcase" | "tax_rate_status" | "input_tax_deduction" | "input_tax_deduction_percent" | "input_tax_deduction_basis" | "input_tax_deduction_reason" | "tax_context"> & { tax_rate: number | null }

type Option = { value: string; label: string }
type ContextKind = { type: "text" | "long" | "country" | "vat" | "date" | "period"; label: string; placeholder?: string } | { type: "enum"; label: string; options: Option[] }
const enumOptions = (entries: Record<string, string>): Option[] => Object.entries(entries).map(([value, label]) => ({ value, label }))
const CONTEXT: Record<string, ContextKind> = {
  legal_basis: { type: "text", label: "Rechtsgrundlage", placeholder: "z. B. § 13b Abs. 1 UStG" },
  supplier_country: { type: "country", label: "Land des Lieferanten" },
  customer_country: { type: "country", label: "Land des Kunden" },
  origin_country: { type: "country", label: "Ursprungsland" },
  destination_country: { type: "country", label: "Bestimmungsland" },
  tax_country: { type: "country", label: "Land der Besteuerung" },
  vat_id: { type: "vat", label: "USt-IdNr. des Geschäftspartners", placeholder: "z. B. IE6388047V" },
  reporting_scheme: { type: "enum", label: "Meldeweg", options: enumOptions({ ustva: "UStVA", zm: "Zusammenfassende Meldung", "ustva-zm": "UStVA und Zusammenfassende Meldung", oss: "OSS", ioss: "IOSS", "foreign-return": "Ausländische Steuererklärung", "foreign-refund": "Vorsteuervergütungsverfahren", none: "Keine Meldung" }) },
  customer_type: { type: "enum", label: "Kundenart", options: enumOptions({ business: "Unternehmen", consumer: "Privatperson", "public-body": "Öffentliche Einrichtung" }) },
  recipient_type: { type: "enum", label: "Empfänger", options: enumOptions({ staff: "Personal", business: "Geschäftspartner", other: "Andere" }) },
  service_type: { type: "enum", label: "Leistungsart", options: enumOptions({ service: "Sonstige Leistung", "electronic-service": "Elektronische Dienstleistung", telecommunications: "Telekommunikation", "work-supply": "Werklieferung", goods: "Warenlieferung" }) },
  correction_direction: { type: "enum", label: "Richtung der Korrektur", options: enumOptions({ increase: "Erhöhung", decrease: "Minderung" }) },
  asset_type: { type: "enum", label: "Art des Wirtschaftsguts", options: enumOptions({ movable: "Bewegliches Wirtschaftsgut", immovable: "Grundstück oder Gebäude", "other-service": "Sonstige Leistung", other: "Anderes" }) },
  total_turnover_treatment: { type: "enum", label: "Gesamtumsatz", options: enumOptions({ included: "Im Gesamtumsatz enthalten", excluded: "Nicht im Gesamtumsatz enthalten" }) },
  valuation_basis: { type: "long", label: "Bemessungsgrundlage" },
  calculation_basis: { type: "long", label: "Berechnungsgrundlage" },
  adjustment_reason: { type: "long", label: "Grund der Berichtigung" },
  reason: { type: "long", label: "Begründung: warum kein Leistungsaustausch" },
  reference_object_id: { type: "text", label: "Bezug (Gegenstand, Vorgang oder Nummer)" },
  customs_document_id: { type: "text", label: "Nummer des Zollbelegs" },
  vehicle_id: { type: "text", label: "Fahrzeug-Identifizierungsnummer" },
  tax_profile_id: { type: "text", label: "Steuerprofil" },
  tax_profile_valid_from: { type: "date", label: "Steuerprofil gültig ab" },
  tax_profile_valid_to: { type: "date", label: "Steuerprofil gültig bis" },
  original_tax_period: { type: "period", label: "Ursprünglicher Zeitraum", placeholder: "z. B. 2026-09 oder 2026-Q3" },
}
const FIELD_LABELS: Record<string, string> = { tax_subcase: "Unterfall", tax_date: "Steuerdatum", tax_components: "Steuerkomponenten" }
const DEDUCTIONS = Object.keys(inputTaxDeductionLabels) as InputTaxDeduction[]
const regionNames = (() => { try { return new Intl.DisplayNames(["de"], { type: "region" }) } catch { return null } })()
function countryName(code: string): string | null {
  if (!/^[A-Z]{2}$/.test(code)) return null
  try { const name = regionNames?.of(code); return name && name !== code ? name : null } catch { return null }
}
/** Only what fits the legal form, and whatever is already chosen. */
const offered = (item: { id: string; offered?: boolean }, current: string) => item.offered !== false || item.id === current
const rateLabel = (rate: number) => `${String(rate).replace(".", ",")} %`
function contextValue(key: string, raw: string): { value?: string; problem?: string } {
  const kind = CONTEXT[key]
  if (!kind) return {}
  if (kind.type === "country") { const value = raw.trim().toUpperCase(); return /^[A-Z]{2}$/.test(value) ? { value } : { problem: `${kind.label} als Ländercode mit zwei Buchstaben, z. B. IE` } }
  if (kind.type === "vat") { const value = raw.replace(/\s/g, "").toUpperCase(); return /^[A-Z]{2}[A-Z0-9]{2,12}$/.test(value) ? { value } : { problem: `${kind.label} mit Länderkennung, z. B. IE6388047V` } }
  if (kind.type === "period") { const value = raw.trim().toUpperCase(); return /^\d{4}-(?:0[1-9]|1[0-2]|Q[1-4])$/.test(value) ? { value } : { problem: `${kind.label} als Monat oder Quartal, z. B. 2026-Q3` } }
  if (kind.type === "date") return isIsoDate(raw) ? { value: raw } : { problem: `${kind.label} als vollständiges Datum` }
  if (kind.type === "enum") return kind.options.some((option) => option.value === raw) ? { value: raw } : {}
  const value = raw.trim()
  return value.length > 4000 ? { problem: `${kind.label} mit höchstens 4000 Zeichen` } : { value }
}
/** Pending and unchanged form fields stay strings; only the payload gets typed values. */
function decimal(value: string, label: string, max?: number): { value?: number; problem?: string } {
  const text = value.trim()
  if (!/^\d+(?:[.,]\d{1,4})?$/.test(text)) return { problem: `${label} als Zahl mit höchstens vier Nachkommastellen` }
  const result = Number(text.replace(",", "."))
  if (!Number.isFinite(result) || (max !== undefined && result > max)) return { problem: `${label} zwischen 0 und ${max ?? ""}` }
  return { value: result }
}

/** Only an SKR04 bank account against bank, transit, capital, payables, a
 * five-digit personal account or a settlement account (shareholder 1307 to
 * 1309 and 3510 to 3518, other debts 3500/3700, provisions 3070 to 3099,
 * loans, dividends and settlements with owners 2020–2029, 2070–2079, 3519,
 * 3635, 3645, 3650, 3760, payroll 3720/3730/3740, VAT prepayment 3820, income
 * taxes 1435/1450/3035/3040) is a pure payment (server rule
 * paymentPair). */
export function isPaymentPair(debit: string, credit: string): boolean {
  const bank = (number: string) => /^18\d{2}$/.test(number)
  const counterpart = (number: string) => /^[1-9]\d{4}$/.test(number) || bank(number) || ["1298", "1360", "1460", "3300", "3500", "3700", "3720", "3730", "3740", "3820", "1435", "1450", "3035", "3040", "3519", "3635", "3645", "3650", "3760"].includes(number) || /^(?:20[27]\d|130[789]|351[0-8]|30[7-9]\d)$/.test(number)
  return debit !== credit && ((bank(debit) && counterpart(credit)) || (bank(credit) && counterpart(debit)))
}

export type DerivedTax = {
  fields: TaxPayloadFields; taxDate: string | null; missing: string[]
  selected: TaxCase | undefined; subcaseOptions: Option[]; rateOptions: Option[]; rateChoice: string; deductionOptions: Option[]; deductionChoice: InputTaxDeduction | ""
  showApportion: boolean; purchaseWithoutVat: boolean; taxDateRequired: boolean; contextKeys: string[]; unsupportedKeys: string[]
}
const noTax: TaxPayloadFields = { tax_category: null, tax_subcase: null, tax_rate_status: "not-applicable", tax_rate: null, input_tax_deduction: "not-applicable", input_tax_deduction_percent: null, input_tax_deduction_basis: null, input_tax_deduction_reason: null, tax_context: {} }
const emptyDerived = { selected: undefined, subcaseOptions: [], rateOptions: [], rateChoice: "", deductionOptions: [], deductionChoice: "" as const, showApportion: false, purchaseWithoutVat: false, taxDateRequired: false, contextKeys: [], unsupportedKeys: [] }

/** Rate status and deduction follow from the case; the form asks only where the
 * catalogue allows several values. Never derived from accounts or a zero amount. */
export function deriveTax(input: TaxInput, catalog: TaxCaseCatalog | null, postingKind: "manual" | "payment"): DerivedTax {
  // A pure payment has no tax facts; hidden inputs from an earlier case are not sent.
  if (postingKind === "payment") return { ...emptyDerived, fields: noTax, taxDate: null, missing: [] }
  const taxDate = input.taxDate || null
  const selected = catalog?.cases.find((item) => item.id === input.taxCategory)
  if (!selected) return { ...emptyDerived, fields: { ...noTax, tax_rate_status: "unknown", input_tax_deduction: "unknown" }, taxDate, missing: [catalog ? "Steuerfall" : "Steuerfallkatalog"] }
  const missing: string[] = []
  const subcaseOptions = selected.subcases.filter((item) => offered(item, input.taxSubcase)).map((item) => ({ value: item.id, label: item.support?.posting === false ? `${item.label} (noch nicht buchbar)` : item.label }))
  const subcase = subcaseOptions.length === 1 ? subcaseOptions[0].value : selected.subcases.some((item) => item.id === input.taxSubcase) ? input.taxSubcase : ""
  const required = [...new Set([...selected.required_fields, ...(selected.subcases.find((item) => item.id === subcase)?.required_fields ?? [])])]
  if (!subcase && required.includes("tax_subcase")) missing.push("Unterfall")

  const statuses: TaxRateStatus[] = selected.rate_statuses ?? (selected.allowed_rates.length ? ["known"] : ["not-applicable"])
  const purchase = selected.id === "domestic-purchase"
  const rateOptions: Option[] = [
    ...(statuses.includes("known") ? selected.allowed_rates.length ? selected.allowed_rates.map((rate) => ({ value: String(rate), label: rateLabel(rate) })) : [{ value: "custom", label: "Steuersatz eingeben" }] : []),
    ...(statuses.includes("not-applicable") ? [{ value: "na", label: purchase ? "Beleg ohne Umsatzsteuer" : "Kein Steuersatz" }] : []),
  ]
  const rateChoice = rateOptions.length === 1 ? rateOptions[0].value : rateOptions.some((option) => option.value === input.rateChoice) ? input.rateChoice : ""
  let rateStatus: TaxRateStatus = "unknown"
  let rate: number | null = null
  if (rateChoice === "na") rateStatus = "not-applicable"
  else if (rateChoice === "custom") {
    const parsed = decimal(input.taxRate, "Steuersatz", 100)
    if (parsed.value !== undefined) { rateStatus = "known"; rate = parsed.value } else missing.push(input.taxRate.trim() ? parsed.problem! : "Steuersatz")
  } else if (rateChoice) { rateStatus = "known"; rate = Number(rateChoice) } else missing.push("Steuersatz")
  const purchaseWithoutVat = purchase && rateChoice === "na" && (!subcase || subcase === "ordinary")

  const deductionOptions = selected.input_tax_deductions.filter((value): value is InputTaxDeduction => DEDUCTIONS.includes(value as InputTaxDeduction))
    .filter((value) => !purchaseWithoutVat || value === "not-deductible").map((value) => ({ value, label: inputTaxDeductionLabels[value] }))
  const deductionChoice = (deductionOptions.length === 1 ? deductionOptions[0].value : deductionOptions.some((option) => option.value === input.deduction) ? input.deduction : "") as InputTaxDeduction | ""
  if (!deductionChoice) missing.push("Vorsteuerabzug")
  const showApportion = deductionChoice === "to-apportion"
  let percent: number | null = null
  if (showApportion) {
    const parsed = decimal(input.deductionPercent, "Abziehbarer Anteil", 100)
    if (parsed.value !== undefined) percent = parsed.value; else missing.push(input.deductionPercent.trim() ? parsed.problem! : "Abziehbarer Anteil")
    if (!input.deductionBasis.trim()) missing.push("Grundlage der Aufteilung")
    if (!input.deductionReason.trim()) missing.push("Begründung der Aufteilung")
  }

  const taxDateRequired = required.includes("tax_date")
  if (taxDate && !isIsoDate(taxDate)) missing.push("Steuerdatum als vollständiges Datum")
  else if (!taxDate && taxDateRequired) missing.push("Steuerdatum")
  const contextKeys: string[] = []
  const unsupportedKeys: string[] = []
  const context: Record<string, unknown> = {}
  for (const name of required) {
    if (!name.startsWith("tax_context.")) continue
    const key = name.slice("tax_context.".length)
    if (!CONTEXT[key]) {
      // Structured facts such as tax components have no form field; keep a supplied value unchanged.
      if (Object.hasOwn(input.extraContext, key)) context[key] = structuredClone(input.extraContext[key])
      else unsupportedKeys.push(key)
      continue
    }
    contextKeys.push(key)
    const raw = input.context[key] ?? ""
    if (!raw.trim()) { missing.push(CONTEXT[key].label); continue }
    const parsed = contextValue(key, raw)
    if (parsed.value) context[key] = parsed.value; else missing.push(parsed.problem ?? CONTEXT[key].label)
  }
  return {
    fields: {
      tax_category: selected.id, tax_subcase: subcase || null, tax_rate_status: rateStatus, tax_rate: rate,
      input_tax_deduction: deductionChoice || "unknown", input_tax_deduction_percent: percent,
      input_tax_deduction_basis: showApportion && input.deductionBasis.trim() ? input.deductionBasis.trim() : null,
      input_tax_deduction_reason: showApportion && input.deductionReason.trim() ? input.deductionReason.trim() : null,
      tax_context: context,
    },
    taxDate, missing, selected, subcaseOptions, rateOptions, rateChoice, deductionOptions, deductionChoice, showApportion, purchaseWithoutVat, taxDateRequired, contextKeys, unsupportedKeys,
  }
}

/** Maps stored or suggested tax fields back onto the typed inputs. */
export function taxInputFromFields(value: Partial<TaxFields>, catalog: TaxCaseCatalog | null): TaxInput {
  const selected = catalog?.cases.find((item) => item.id === value.tax_category)
  const rate = value.tax_rate == null ? null : Number(value.tax_rate)
  const rateChoice = value.tax_rate_status === "not-applicable" ? "na" : value.tax_rate_status === "known" && rate !== null && Number.isFinite(rate)
    ? selected?.allowed_rates.includes(rate) ? String(rate) : "custom" : ""
  const context: Record<string, string> = {}
  const extraContext: Record<string, unknown> = {}
  for (const [key, field] of Object.entries(taxRecord(value.tax_context) ? value.tax_context : {})) {
    if (CONTEXT[key] && typeof field === "string") context[key] = field
    else if (!CONTEXT[key]) extraContext[key] = field
  }
  return {
    taxCategory: value.tax_category ?? "", taxSubcase: value.tax_subcase ?? "", rateChoice, taxRate: rateChoice === "custom" ? String(rate).replace(".", ",") : "", taxDate: "",
    deduction: value.input_tax_deduction && value.input_tax_deduction !== "unknown" ? value.input_tax_deduction : "",
    deductionPercent: value.input_tax_deduction_percent == null ? "" : String(value.input_tax_deduction_percent).replace(".", ","),
    deductionBasis: value.input_tax_deduction_basis ?? "", deductionReason: value.input_tax_deduction_reason ?? "", context, extraContext,
  }
}

/** Server issue texts name wire fields such as tax_context.legal_basis; show the form label instead. */
export function issueText(message: string): string {
  return message.replace(/\btax_context\.([a-z_]+)\b|\b(tax_subcase|tax_date)\b/g, (match, key: string | undefined, field: string | undefined) =>
    (key ? CONTEXT[key]?.label ?? FIELD_LABELS[key] : FIELD_LABELS[field ?? ""]) ?? match)
}

function Choice({ label, options, value, disabled, onChange, description }: { label: string; options: Option[]; value: string; disabled: boolean; onChange: (value: string) => void; description?: string }) {
  const id = useId()
  return <Field className="@md/field-group:col-span-2">
    <FieldLabel id={id}>{label}</FieldLabel>
    <ToggleGroup aria-labelledby={id} variant="outline" className="flex-wrap" disabled={disabled} value={value ? [value] : []} onValueChange={(next) => { if (next[0]) onChange(next[0]) }}>
      {options.map((option) => <ToggleGroupItem key={option.value} value={option.value} className="h-auto min-h-8 whitespace-normal px-3 text-muted-foreground aria-pressed:text-foreground">{option.label}</ToggleGroupItem>)}
    </ToggleGroup>
    {description && <FieldDescription>{description}</FieldDescription>}
  </Field>
}

export function KontierungTaxFields({ value, derived, catalog, postingKind, disabled, onChange, taxDateField }: {
  value: TaxInput; derived: DerivedTax; catalog: TaxCaseCatalog | null; postingKind: "manual" | "payment"; disabled: boolean; onChange: (patch: Partial<TaxInput>) => void
  /** Replaces the date input where one form covers several days. */ taxDateField?: ReactNode
}) {
  const id = useId()
  if (postingKind === "payment") return <FieldSet className="min-w-0">
    <FieldLegend>Steuer</FieldLegend>
    <FieldDescription>Reine Zahlung zwischen Bank und Bestandskonto. Dafür fällt keine Steuer an.</FieldDescription>
  </FieldSet>
  const { selected } = derived
  const caseOptions = [{ value: "", label: catalog ? "Steuerfall wählen" : "Steuerfälle werden geladen" }, ...(catalog?.cases ?? []).filter((item) => offered(item, value.taxCategory)).map((item) => ({ value: item.id, label: item.support.posting ? item.label : `${item.label} (noch nicht buchbar)` }))]
  const singleRate = derived.rateOptions.length === 1 && derived.rateChoice !== "custom" ? derived.rateOptions[0] : null
  const singleDeduction = derived.deductionOptions.length === 1 ? derived.deductionOptions[0] : null
  const setContext = (key: string, next: string) => onChange({ context: { ...value.context, [key]: next } })
  return <FieldSet className="min-w-0">
    <FieldLegend>Steuer</FieldLegend>
    <FieldGroup className="grid grid-cols-1 gap-4 @md/field-group:grid-cols-2">
      <Field className="@md/field-group:col-span-2"><FieldLabel>Steuerfall</FieldLabel>
        <BookkeepingSelect label="Steuerfall" disabled={disabled || !catalog} value={value.taxCategory} options={caseOptions} onChange={(taxCategory) => onChange({ taxCategory, taxSubcase: "" })} />
        {selected && !selected.support.posting && <FieldDescription>Diesen Steuerfall kann OpenFibu erfassen, aber noch nicht buchen. Speichern bleibt gesperrt.</FieldDescription>}
      </Field>
      {derived.subcaseOptions.length > 1 && <Field className="@md/field-group:col-span-2"><FieldLabel>Unterfall</FieldLabel>
        <BookkeepingSelect label="Unterfall" disabled={disabled} value={value.taxSubcase} options={[{ value: "", label: selected?.required_fields.includes("tax_subcase") ? "Unterfall wählen" : "Kein Unterfall" }, ...derived.subcaseOptions]} onChange={(taxSubcase) => onChange({ taxSubcase })} />
      </Field>}
      {selected && (singleRate
        ? <Field><FieldLabel>Steuersatz</FieldLabel><p className="text-sm">{singleRate.label}</p><FieldDescription>Ergibt sich aus dem Steuerfall.</FieldDescription></Field>
        : derived.rateOptions.length > 1 && <Choice label="Steuersatz" options={derived.rateOptions} value={derived.rateChoice} disabled={disabled} onChange={(rateChoice) => onChange({ rateChoice })}
          description={derived.purchaseWithoutVat ? "Steuer 0, kein Vorsteuerabzug. Gib den vollen Betrag als Buchungsbetrag ein. DATEV-Export ist dafür nicht unterstützt." : undefined} />)}
      {selected && derived.rateChoice === "custom" && <Field><FieldLabel htmlFor={`${id}-rate`}>Steuersatz (%)</FieldLabel><Input id={`${id}-rate`} inputMode="decimal" disabled={disabled} value={value.taxRate} onChange={(event) => onChange({ taxRate: event.target.value })} /><FieldDescription>Satz laut Beleg.</FieldDescription></Field>}
      {selected && (singleDeduction
        ? singleDeduction.value !== "not-applicable" && <Field><FieldLabel>Vorsteuerabzug</FieldLabel><p className="text-sm">{singleDeduction.label}</p></Field>
        : derived.deductionOptions.length > 1 && <Choice label="Vorsteuerabzug" options={derived.deductionOptions} value={derived.deductionChoice} disabled={disabled} onChange={(deduction) => onChange({ deduction: deduction as InputTaxDeduction })} />)}
      {derived.showApportion && <>
        <Field><FieldLabel htmlFor={`${id}-percent`}>Abziehbarer Anteil (%)</FieldLabel><Input id={`${id}-percent`} inputMode="decimal" disabled={disabled} value={value.deductionPercent} onChange={(event) => onChange({ deductionPercent: event.target.value })} /></Field>
        <Field className="@md/field-group:col-span-2"><FieldLabel htmlFor={`${id}-basis`}>Grundlage der Aufteilung</FieldLabel><Input id={`${id}-basis`} disabled={disabled} placeholder="z. B. Flächenschlüssel laut Mietvertrag" value={value.deductionBasis} onChange={(event) => onChange({ deductionBasis: event.target.value })} /></Field>
        <Field className="@md/field-group:col-span-2"><FieldLabel htmlFor={`${id}-reason`}>Begründung der Aufteilung</FieldLabel><Input id={`${id}-reason`} disabled={disabled} value={value.deductionReason} onChange={(event) => onChange({ deductionReason: event.target.value })} /></Field>
      </>}
      {selected && (taxDateField ?? <Field><FieldLabel htmlFor={`${id}-tax-date`}>Steuerdatum</FieldLabel><Input id={`${id}-tax-date`} type="date" disabled={disabled} value={value.taxDate} onChange={(event) => onChange({ taxDate: event.target.value })} />
        <FieldDescription>{derived.taxDateRequired ? "Für diesen Steuerfall erforderlich, meist das Leistungsdatum." : "Leer heißt: wie Buchungsdatum."}</FieldDescription></Field>)}
      {derived.contextKeys.map((key) => {
        const kind = CONTEXT[key]
        const raw = value.context[key] ?? ""
        const fieldId = `${id}-${key}`
        if (kind.type === "enum") return <Field key={key}><FieldLabel>{kind.label}</FieldLabel><BookkeepingSelect label={kind.label} disabled={disabled} value={raw} options={[{ value: "", label: "Bitte wählen" }, ...kind.options]} onChange={(next) => setContext(key, next)} /></Field>
        if (kind.type === "long") return <Field key={key} className="@md/field-group:col-span-2"><FieldLabel htmlFor={fieldId}>{kind.label}</FieldLabel><Textarea id={fieldId} disabled={disabled} value={raw} onChange={(event) => setContext(key, event.target.value)} /></Field>
        const country = kind.type === "country" ? countryName(raw.trim().toUpperCase()) : null
        const suggestion = (selected?.subcases.find((item) => item.id === derived.fields.tax_subcase)?.context_defaults ?? selected?.context_defaults)?.[key]
        return <Field key={key} className={kind.type === "text" ? "@md/field-group:col-span-2" : undefined}><FieldLabel htmlFor={fieldId}>{kind.label}</FieldLabel>
          <Input id={fieldId} disabled={disabled} type={kind.type === "date" ? "date" : "text"} maxLength={kind.type === "country" ? 2 : undefined} autoCapitalize={["country", "vat", "period"].includes(kind.type) ? "characters" : undefined}
            placeholder={kind.type === "country" ? "z. B. IE" : suggestion ?? kind.placeholder} value={raw} onChange={(event) => setContext(key, ["country", "vat", "period"].includes(kind.type) ? event.target.value.toUpperCase() : event.target.value)} />
          {kind.type === "country" && <FieldDescription>{country ?? "Ländercode mit zwei Buchstaben."}</FieldDescription>}
          {suggestion && !raw.trim() && <FieldDescription><button type="button" disabled={disabled} className="underline underline-offset-2" onClick={() => setContext(key, suggestion)}>{suggestion} übernehmen</button></FieldDescription>}
        </Field>
      })}
      {derived.unsupportedKeys.length > 0 && <FieldDescription className="@md/field-group:col-span-2">Dieser Steuerfall braucht {derived.unsupportedKeys.map((key) => FIELD_LABELS[key] ?? "weitere Angaben").join(" und ")}. Das lässt sich hier nicht erfassen, nur über die Kommandozeile.</FieldDescription>}
    </FieldGroup>
  </FieldSet>
}
