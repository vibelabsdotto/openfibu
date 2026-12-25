// The server owns case IDs, rules and support. These are wire types and readers,
// not a second case catalogue or a client-side tax calculator.
export type TaxRateStatus = "known" | "not-applicable" | "unknown"
export type InputTaxDeduction = "deductible" | "not-deductible" | "to-apportion" | "not-applicable" | "unknown"
export type TaxFields = {
  tax_category: string | null
  tax_subcase: string | null
  tax_rate_status: TaxRateStatus
  tax_rate: number | string | null
  input_tax_deduction: InputTaxDeduction
  input_tax_deduction_percent: number | null
  input_tax_deduction_basis: string | null
  input_tax_deduction_reason: string | null
  tax_context: Record<string, unknown>
  tax_model_version: "datev-v1"
  tax_rule_version: string
  posting_kind: string
}
export type TaxCaseSupport = { capture: boolean; posting: boolean; correction: boolean; ustva: boolean; datev: boolean }
export type TaxSubcase = { id: string; label: string; required_fields?: string[]; support?: TaxCaseSupport; blocking_reason?: string | null; context_defaults?: Record<string, string>; offered?: boolean }
export type TaxCase = {
  id: string
  label: string
  kind: "transaction" | "correction"
  subcases: TaxSubcase[]
  allowed_rates: number[]
  rate_statuses?: TaxRateStatus[]
  input_tax_deductions: string[]
  required_fields: string[]
  support: TaxCaseSupport
  blocking_reason: string | null
  /** Suggested values for required context fields; never sent unless chosen. */
  context_defaults?: Record<string, string>
  /** false: does not fit the legal form; only shown where already stored. */
  offered?: boolean
}
export type TaxCaseCatalog = { model_version: "datev-v1"; cases: TaxCase[] }
export const taxSupportLabels: Record<keyof TaxCaseSupport, string> = {
  capture: "Erfassung", posting: "Festschreibung", correction: "Korrektur", ustva: "UStVA", datev: "DATEV",
}
export const taxRateStatusLabels: Record<TaxRateStatus, string> = { known: "Bekannt", "not-applicable": "Nicht anwendbar", unknown: "Ungeklärt" }
export const inputTaxDeductionLabels: Record<InputTaxDeduction, string> = {
  deductible: "Abziehbar", "not-deductible": "Nicht abziehbar", "to-apportion": "Aufzuteilen", "not-applicable": "Nicht anwendbar", unknown: "Ungeklärt",
}
export const purchaseWithoutVatLabel = "Ohne Umsatzsteuer / Vorsteuerabzug (DATEV 490)"
/** A shortcut for an existing server-supported combination, not a new case. */
export function supportsPurchaseWithoutVat(item: TaxCase | undefined): boolean {
  return item?.id === "domestic-purchase" && item.support.capture
    && item.rate_statuses?.includes("not-applicable") === true
    && item.input_tax_deductions.includes("not-deductible")
}
/** Never infer this from an account, supplier, zero amount or deduction alone. */
export function isPurchaseWithoutVat(value: Partial<TaxFields> & { tax_amount?: number }): boolean {
  return value.tax_category === "domestic-purchase"
    && (value.tax_subcase === null || value.tax_subcase === "ordinary")
    && value.tax_rate_status === "not-applicable" && value.tax_rate === null
    && value.input_tax_deduction === "not-deductible" && value.posting_kind === "manual"
    && value.tax_amount === 0
}
export function taxRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}
const nullableText = (value: unknown) => value === null || typeof value === "string"
// Decimal identity without floating-point arithmetic; null is never numeric zero.
function decimal(value: unknown): string | null {
  if (typeof value !== "number" && typeof value !== "string") return null
  const match = /^(\d+)(?:\.(\d+))?$/.exec(String(value))
  if (!match) return null
  const whole = match[1].replace(/^0+(?=\d)/, "")
  const fraction = (match[2] ?? "").replace(/0+$/, "")
  return `${whole}${fraction ? `.${fraction}` : ""}`
}
export function validTaxFields(value: unknown): value is TaxFields & Record<string, unknown> {
  if (!taxRecord(value)) return false
  return nullableText(value.tax_category) && nullableText(value.tax_subcase)
    && typeof value.tax_rate_status === "string" && Object.hasOwn(taxRateStatusLabels, value.tax_rate_status)
    && (value.tax_rate_status === "known" ? decimal(value.tax_rate) !== null : value.tax_rate === null)
    && typeof value.input_tax_deduction === "string" && Object.hasOwn(inputTaxDeductionLabels, value.input_tax_deduction)
    && (value.input_tax_deduction_percent === null || (typeof value.input_tax_deduction_percent === "number" && Number.isFinite(value.input_tax_deduction_percent) && value.input_tax_deduction_percent >= 0 && value.input_tax_deduction_percent <= 100))
    && nullableText(value.input_tax_deduction_basis) && nullableText(value.input_tax_deduction_reason)
    && taxRecord(value.tax_context) && value.tax_model_version === "datev-v1"
    && typeof value.tax_rule_version === "string" && !!value.tax_rule_version
    && typeof value.posting_kind === "string" && !!value.posting_kind
}
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, index) => sameJson(value, b[index]))
  if (!taxRecord(a) || !taxRecord(b)) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && sameJson(a[key], b[key]))
}
export function sameTaxFields(a: TaxFields, b: TaxFields): boolean {
  if (!validTaxFields(a) || !validTaxFields(b)) return false
  const fields = ["tax_category", "tax_subcase", "tax_rate_status", "input_tax_deduction", "input_tax_deduction_percent", "input_tax_deduction_basis", "input_tax_deduction_reason", "tax_model_version", "tax_rule_version", "posting_kind"] as const
  return fields.every((field) => a[field] === b[field])
    && (a.tax_rate === null || b.tax_rate === null ? a.tax_rate === b.tax_rate : decimal(a.tax_rate) === decimal(b.tax_rate))
    && sameJson(a.tax_context, b.tax_context)
}
export function taxRateText(rate: number | string | null | undefined, status?: TaxRateStatus): string {
  if (status === "not-applicable") return "Nicht anwendbar"
  if (status === "unknown") return "Ungeklärt"
  if (rate == null || rate === "") return "Nicht angegeben"
  return decimal(rate) === null ? "Nicht bestätigt" : `${String(rate).replace(".", ",")} %`
}
function validSupport(value: unknown): value is TaxCaseSupport {
  return taxRecord(value) && Object.keys(taxSupportLabels).every((key) => typeof value[key] === "boolean")
}
export function parseTaxCaseCatalog(value: unknown): TaxCaseCatalog | null {
  const defaults = (v: unknown) => v === undefined || (taxRecord(v) && Object.values(v).every((text) => typeof text === "string"))
  const textArray = (v: unknown) => Array.isArray(v) && v.every((item) => typeof item === "string")
  if (!taxRecord(value) || value.model_version !== "datev-v1" || !Array.isArray(value.cases) || !value.cases.length) return null
  for (const item of value.cases) {
    if (!taxRecord(item) || typeof item.id !== "string" || !item.id || typeof item.label !== "string" || !item.label
      || !["transaction", "correction"].includes(String(item.kind)) || !Array.isArray(item.subcases)
      || item.subcases.some((subcase) => !taxRecord(subcase) || typeof subcase.id !== "string" || !subcase.id || typeof subcase.label !== "string"
        || (subcase.required_fields !== undefined && !textArray(subcase.required_fields)) || (subcase.support !== undefined && !validSupport(subcase.support)) || (subcase.blocking_reason !== undefined && !nullableText(subcase.blocking_reason)) || !defaults(subcase.context_defaults))
      || new Set(item.subcases.map((subcase) => subcase.id)).size !== item.subcases.length
      || !Array.isArray(item.allowed_rates) || item.allowed_rates.some((rate) => typeof rate !== "number" || !Number.isFinite(rate))
      || (item.rate_statuses !== undefined && (!Array.isArray(item.rate_statuses) || item.rate_statuses.some((status) => typeof status !== "string" || !Object.hasOwn(taxRateStatusLabels, status))))
      || !textArray(item.input_tax_deductions) || !textArray(item.required_fields) || !validSupport(item.support) || !nullableText(item.blocking_reason)
      || !defaults(item.context_defaults)) return null
  }
  if (new Set(value.cases.map((item) => item.id)).size !== value.cases.length) return null
  return value as TaxCaseCatalog
}
export function taxCategoryText(category: string | null | undefined, catalog: TaxCaseCatalog | null): string {
  if (category === null) return "Ungeklärt"
  if (category === undefined) return "Nicht übermittelt"
  return catalog?.cases.find((item) => item.id === category)?.label ?? category
}
export const taxModelIssueLabels: Record<string, string> = {
  tax_case_unknown: "Der Steuerfall ist noch ungeklärt. Im Ursprungsablauf ausdrücklich zuordnen.",
  tax_rate_unknown: "Der Steuersatz ist noch ungeklärt. Nicht als Nullsteuersatz verwenden.",
  euer_payable_payment: "Die Zahlung steht auf einem Konto für Forderungen oder Verbindlichkeiten. Die Einnahme oder Ausgabe dazu fehlt in der EÜR. Storniere beide Buchungen und buche die Zahlung direkt auf das Konto der Einnahme oder Ausgabe.",
  input_tax_deduction_unknown: "Die Vorsteuerbehandlung ist noch ungeklärt.",
  input_tax_apportionment_evidence_required: "Für die Aufteilung fehlen bestätigter Anteil, Berechnungsgrundlage oder Begründung.",
  input_tax_deduction_percent_mismatch: "Der bestätigte Vorsteueranteil passt nicht zur gewählten Abzugsbehandlung.",
  tax_case_capture_only: "Dieser Steuerfall kann nur als Entwurf erfasst werden. Festschreibung und steuerliche Verwendung sind nicht freigegeben.",
  tax_subcase_capture_only: "Dieser Unterfall ist nur zur Entwurfserfassung freigegeben.",
  tax_context_required: "Für den konkreten Fall fehlen bestätigte Kontextangaben. Pflichtfelder und Unterfall im Serverkatalog prüfen.",
  invalid_tax_context_field: "Ein Kontextfeld ist unbekannt oder ungültig. Keine freien Flags oder Kontometadaten verwenden.",
  invalid_tax_category: "Die Fall-ID ist ungültig. Den aktuellen Serverkatalog verwenden.",
  invalid_tax_subcase: "Der Unterfall gehört nicht zum gewählten Steuerfall.",
  tax_rate_status_mismatch: "Satzstatus und Wert widersprechen sich. Nicht anwendbar und ungeklärt benötigen null, keinen Nullsteuersatz.",
  tax_category_rate_status_mismatch: "Dieser Satzstatus ist für den Steuerfall nicht zulässig.",
  tax_category_deduction_mismatch: "Die Vorsteuerbehandlung ist für den Steuerfall nicht zulässig.",
  tax_rate_combination_unsupported: "Die konkrete Kombination aus Fall und Steuersatz wird noch nicht unterstützt.",
  special_tax_calculation_unsupported: "Die erforderliche Sonderberechnung ist nicht implementiert. Nicht mit einer gewöhnlichen Steuerberechnung ersetzen.",
  tax_rule_version_unsupported: "Die gespeicherte Regelversion wird für diesen Schritt nicht unterstützt.",
  tax_rule_period_unsupported: "Der Zeitraum wird von dieser Steuerregel nicht unterstützt.",
  tax_date_required: "Das maßgebliche Steuerdatum muss bestätigt werden.",
  tax_role_provenance_required: "Diese technische Buchungsrolle benötigt einen bestätigten Ursprungsbezug.",
  payment_tax_case_mismatch: "Steuerfall und reine Zahlungsrolle passen nicht zusammen.",
  payment_balance_pair_required: "Für die reine Zahlung fehlt das passende Bestandskontenpaar.",
  invalid_exchange_difference: "Die realisierte Kursdifferenz braucht eine manuelle EUR-Buchung im SKR04: Verlust 6880 oder Gewinn 4840 gegen Bank, Geldtransit, Verrechnung, Personenkonto oder 3300, ohne Umsatzsteuer.",
  exchange_difference_reversal_reference_required: "Eine negative Kursdifferenz braucht den belegten Stornobezug.",
  invalid_exempt_income: "Zinsen oder Miete ohne Umsatzsteuer: Geldkonto an 7100 bis 7139 (Zinsen) oder 4860 bis 4869 (Miete). Einbehaltene Steuer: 7630 oder 7633 an 7100.",
  exempt_income_legal_basis_mismatch: "Die Rechtsgrundlage passt nicht: Zinsen § 4 Nr. 8 UStG, Miete § 4 Nr. 12 UStG.",
  exempt_income_reversal_reference_required: "Ein negativer Betrag braucht den belegten Stornobezug.",
  invalid_shareholder_clearing: "Die Gesellschafter-Verrechnung braucht eine manuelle EUR-Buchung im SKR04 zwischen 3510 und 1307, ohne Umsatzsteuer. Bankzahlungen sind reine Zahlungen.",
  shareholder_clearing_reversal_reference_required: "Eine negative Gesellschafter-Verrechnung braucht den belegten Stornobezug.",
  invalid_capital_booking: "Die Konten passen nicht zur Einlage, Entnahme oder Ergebnisverwendung. Kapitalkonto und Geldkonto prüfen, ohne Umsatzsteuer.",
  capital_reversal_reference_required: "Ein negativer Betrag braucht den belegten Stornobezug. Ein Nullbetrag ist kein Vorgang.",
  invalid_closing_entry: "Die Konten passen nicht zu einer Abschlussbuchung. Rückstellung, Abgrenzung oder Rücklage prüfen, ohne Bank- und Personenkonten.",
  closing_entry_reversal_reference_required: "Ein negativer Betrag braucht den belegten Stornobezug. Ein Nullbetrag ist keine Abschlussbuchung.",
  invalid_other_non_exchange: "Der sonstige nicht steuerbare Vorgang braucht eine manuelle EUR-Buchung im SKR04: Bank, Geldtransit, Verrechnung oder Personenkonto an 4830, 4835, 4837, 4839 oder 4970, beziehungsweise 6300 an eines dieser Konten, ohne Umsatzsteuer.",
  other_non_exchange_reason_required: "Die Begründung, warum kein Leistungsaustausch vorliegt, fehlt.",
  other_non_exchange_reason_too_short: "Die Begründung ist zu kurz (mindestens 10 Zeichen).",
  other_non_exchange_reversal_reference_required: "Ein negativer Betrag braucht den belegten Stornobezug.",
  invalid_payroll_accrual: "Lohnaufwand braucht eine manuelle EUR-Buchung im SKR04: 6020, 6024 oder 6027 an 3720, 3730 oder 3740, beziehungsweise 6110 an 3740, ohne Umsatzsteuer.",
  invalid_eu_b2b_service: "Die EU-B2B-Dienstleistung braucht eine manuelle EUR-Buchung ohne deutsche Umsatzsteuer: Soll Bank oder Forderung an Haben 4336 (SKR03 8336), Steuersatz und Vorsteuerabzug nicht anwendbar.",
  eu_b2b_service_customer_country_invalid: "Der Leistungsempfänger der EU-B2B-Dienstleistung muss in einem anderen EU-Mitgliedstaat ansässig sein.",
  eu_b2b_service_tax_country_mismatch: "Steuerland der EU-B2B-Dienstleistung ist das Land des Leistungsempfängers.",
  eu_b2b_service_vat_id_country_mismatch: "Die USt-IdNr. des Leistungsempfängers muss mit dem Länderkennzeichen seines Landes beginnen (Griechenland EL).",
  eu_b2b_service_reporting_scheme_mismatch: "Die EU-B2B-Dienstleistung gehört in UStVA Kz 21 und die Zusammenfassende Meldung (Meldeweg ustva-zm).",
  eu_b2b_service_legal_basis_mismatch: "Die Rechtsgrundlage der EU-B2B-Dienstleistung muss § 3a Abs. 2 UStG nennen.",
  eu_b2b_service_reversal_reference_required: "Ein negativer Erlös aus einer EU-B2B-Dienstleistung braucht den belegten Stornobezug. Ein Nullbetrag ist keine Leistung.",
  payroll_reversal_reference_required: "Ein negativer Lohnaufwand braucht den belegten Stornobezug.",
  invalid_eu_purchase_margin_scheme: "Die EU-Eingangsrechnung mit Differenzbesteuerung braucht eine manuelle EUR-Buchung im SKR04: Aufwands-, Anlage- oder Warenkonto an Bank, Verbindlichkeit oder Personenkonto, ohne Umsatzsteuer.",
  eu_purchase_margin_scheme_supplier_country_invalid: "Der Lieferer muss in einem anderen EU-Mitgliedstaat ansässig sein.",
  eu_purchase_margin_scheme_legal_basis_mismatch: "Als Rechtsgrundlage § 25a Abs. 7 Nr. 2 UStG angeben.",
  eu_purchase_margin_scheme_reversal_reference_required: "Ein negativer Einkauf braucht den belegten Stornobezug.",
  exchange_difference_account_reserved: "4840 und 6880 sind realisierten Kursdifferenzen vorbehalten.",
  tax_case_posting_role_mismatch: "Der Steuerfall passt nicht zur technischen Buchungsrolle.",
  tax_case_account_effect_mismatch: "Die Kontenwirkung passt nicht zum Steuerfall.",
  reverse_charge_legal_basis_mismatch: "Die Rechtsgrundlage passt nicht zum konkreten Reverse-Charge-Tatbestand.",
  reverse_charge_supplier_country_invalid: "Das Lieferantenland ist für diesen Reverse-Charge-Tatbestand ungültig.",
  reverse_charge_eu_supplier_required: "Für diesen Fall muss der EU-Leistende bestätigt sein.",
  reverse_charge_reporting_context_invalid: "Steuerland oder Meldeverfahren passen nicht zum Reverse-Charge-Fall.",
  reverse_charge_combination_unsupported: "Diese Reverse-Charge-Kombination wird nicht unterstützt.",
  distance_sale_reporting_scheme_mismatch: "Die Länderrollen und das Meldeverfahren des Fernverkaufs widersprechen sich.",
  tax_profile_period_mismatch: "Das bestätigte Steuerprofil gilt nicht für den maßgeblichen Zeitraum.",
  datev_component_export_unsupported: "Der notwendige DATEV-Konten- oder Komponentenexport ist nicht implementiert.",
  datev_apportionment_export_unsupported: "Diese Vorsteueraufteilung wird im DATEV-Export noch nicht unterstützt.",
  datev_partial_deduction_export_unsupported: "Dieser Teilabzug wird im DATEV-Export noch nicht unterstützt.",
  datev_period_unsupported: "Für diesen Zeitraum ist kein DATEV-Adapter freigegeben.",
}

export function hasTaxMetadata(value: Partial<TaxFields>): boolean {
  return ["tax_category", "tax_subcase", "tax_rate_status", "input_tax_deduction", "tax_context", "tax_model_version"].some((field) => Object.hasOwn(value, field))
}
