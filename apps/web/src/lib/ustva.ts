import { taxModelIssueLabels, validTaxFields, type TaxFields } from "@/lib/tax-model"

// Read-only UStVA contract: server-calculated amounts and exact source metadata.
// Every amount is an integer in SCALE=4 minor units, including tax bases.
export const ustvaMoneyFields = [
  "kz81_basis_19", "kz81_tax_19", "kz86_basis_7", "kz86_tax_7",
  "kz35_basis_other", "kz36_tax_other", "kz87_basis_zero", "kz41_eu_supply", "kz43_export",
  "kz89_acquisition_basis", "kz93_acquisition_basis_7", "kz90_acquisition_basis_zero",
  "kz95_acquisition_basis_other", "kz98_acquisition_tax_other", "acquisition_tax_19", "acquisition_tax_7",
  "kz46_eu_service_basis", "kz47_eu_service_tax", "kz84_rc_basis", "kz85_rc_tax",
  "kz66_input_tax", "kz61_input_eu_acquisition", "kz62_input_eu_import", "kz67_input_rc",
  "exempt_review_sum", "kz83_balance",
] as const
export type UstvaMoneyField = typeof ustvaMoneyFields[number]
export type UstvaMoneyTotals = Record<UstvaMoneyField, number>
export type TaxMethod = "soll" | "ist"
export type UstvaSource = TaxFields & {
  id: string
  booking_date?: string
  tax_date?: string | null
  amount: number
  tax_amount: number
  currency?: string
  /** Journalstatus der Quelle: `draft` ist Entwurf, sonst festgeschrieben. */
  status?: string
  capital_classification?: {
    valid: boolean
    decision: {
      id: string
      booking_id: string
      previous_category: "exempt-review"
      effective_category: "non-taxable-capital"
      reason: string
      created_at: string
    }
  }
}
/** Abgeleitete amtliche Formularsicht USt 1 A 2026 (API `official_form`). */
export type UstvaOfficialFormField = {
  line: number
  kz: string | null
  label: string
  kind: "basis" | "tax" | "computed-tax" | "total"
  value: string
  minor: number
  journal_minor: number | null
  rule: string
}
export type UstvaOfficialForm = {
  form: "USt 1 A 2026"
  version: string
  source: string
  status: "preview"
  submission_ready: false
  contains_drafts: boolean
  blocked: boolean
  blocking_reasons: string[]
  fields: UstvaOfficialFormField[]
  computed: UstvaOfficialFormField[]
  journal_kz83_balance: { minor: number; value: string }
  kz83_difference_to_journal: { minor: number; value: string }
  not_modelled: string[]
  notes: string[]
}
export type UstvaReport = Record<UstvaMoneyField, number> & {
  schema: "2026"
  status: "preview"
  submission_ready: false
  period: string
  method: TaxMethod
  mapping_version: string
  snapshot_hash: string
  booking_count: number
  skipped_foreign: number
  /** Festgeschriebene Buchungen (`posted`/`reversed`) im Prüfumfang. */
  locked_booking_count: number
  /** Entwürfe (`draft`) im Prüfumfang. */
  draft_booking_count: number
  /** IDs der gezählten Entwürfe, Teilmenge der Quellen. */
  draft_ids: string[]
  /** Kennziffern aus festgeschriebenen Buchungen (plus Monatsleistungen). */
  locked_totals: UstvaMoneyTotals
  /** Kennziffern aus Entwürfen. */
  draft_totals: UstvaMoneyTotals
  source_rows: UstvaSource[]
  blocking_issues: { id: string; reason: string; invoice_id?: string; item_id?: string }[]
  warn: string[]
  /** Nur in der Vorschau-Antwort, nicht Teil des Fingerprints. */
  official_form?: UstvaOfficialForm | null
  monthly_services?: {
    kz81_basis_19: number
    kz81_tax_19: number
    sources: { invoice: { id: string; number: string } }[]
  }
}
export type TaxLine = {
  label: string
  basis?: UstvaMoneyField
  basisCode?: string
  tax?: UstvaMoneyField
  taxCode?: string
}
export type TaxGroup = {
  id: string
  label: string
  lines: TaxLine[]
  unsupported?: string
}
export const taxGroups: TaxGroup[] = [
  {
    id: "taxable", label: "Steuerpflichtige Umsätze",
    lines: [
      { label: "Umsätze zum Steuersatz von 19 %", basis: "kz81_basis_19", basisCode: "81", tax: "kz81_tax_19" },
      { label: "Umsätze zum Steuersatz von 7 %", basis: "kz86_basis_7", basisCode: "86", tax: "kz86_tax_7" },
      { label: "Umsätze zu anderen Steuersätzen", basis: "kz35_basis_other", basisCode: "35", tax: "kz36_tax_other", taxCode: "36" },
      { label: "Umsätze zum Steuersatz von 0 %", basis: "kz87_basis_zero", basisCode: "87" },
    ],
    unsupported: "Land- und forstwirtschaftliche Sonderfälle nach § 24 UStG werden noch nicht berechnet.",
  },
  {
    id: "exempt-input", label: "Steuerfreie Umsätze mit Vorsteuerabzug",
    lines: [
      { label: "Innergemeinschaftliche Lieferungen an Abnehmer mit USt-IdNr.", basis: "kz41_eu_supply", basisCode: "41" },
      { label: "Weitere steuerfreie Umsätze mit Vorsteuerabzug, z. B. Ausfuhrlieferungen", basis: "kz43_export", basisCode: "43" },
    ],
    unsupported: "Sonderfälle für die Lieferung neuer Fahrzeuge werden noch nicht berechnet.",
  },
  {
    id: "exempt", label: "Steuerfreie Umsätze ohne Vorsteuerabzug", lines: [],
    unsupported: "Kennziffer 48 wird noch nicht unterstützt. Ungeklärte Steuerkategorien werden nicht automatisch als steuerfreie Umsätze eingeordnet.",
  },
  {
    id: "acquisition", label: "Innergemeinschaftliche Erwerbe",
    lines: [
      { label: "Erwerbe zum Steuersatz von 19 %", basis: "kz89_acquisition_basis", basisCode: "89", tax: "acquisition_tax_19" },
      { label: "Erwerbe zum Steuersatz von 7 %", basis: "kz93_acquisition_basis_7", basisCode: "93", tax: "acquisition_tax_7" },
      { label: "Erwerbe zum Steuersatz von 0 %", basis: "kz90_acquisition_basis_zero", basisCode: "90" },
      { label: "Erwerbe zu anderen Steuersätzen", basis: "kz95_acquisition_basis_other", basisCode: "95", tax: "kz98_acquisition_tax_other", taxCode: "98" },
    ],
    unsupported: "Steuerfreie Erwerbe und Sonderfälle neuer Fahrzeuge werden noch nicht berechnet.",
  },
  {
    id: "reverse-charge", label: "Leistungsempfänger als Steuerschuldner (§ 13b UStG)",
    lines: [
      { label: "Sonstige Leistungen eines im übrigen Gemeinschaftsgebiet ansässigen Unternehmens", basis: "kz46_eu_service_basis", basisCode: "46", tax: "kz47_eu_service_tax", taxCode: "47" },
      { label: "Leistungen ausländischer Unternehmer nach § 13b Abs. 2 Nr. 1", basis: "kz84_rc_basis", basisCode: "84", tax: "kz85_rc_tax", taxCode: "85" },
    ],
    unsupported: "Der konkrete §-13b-Tatbestand und die Vorsteuerbehandlung bleiben getrennt. Unterstützung, bestätigte Teilabzüge und fehlende Voraussetzungen ergeben sich aus Serverkatalog und Buchungsprüfung.",
  },
  {
    id: "additional", label: "Ergänzende Angaben zu Umsätzen", lines: [],
    unsupported: "Dreiecksgeschäfte, ausgehende Reverse-Charge-Leistungen und nicht im Inland steuerbare Leistungen werden noch nicht unterstützt.",
  },
  {
    id: "input", label: "Abziehbare Vorsteuerbeträge",
    lines: [
      { label: "Vorsteuerbeträge aus Rechnungen anderer Unternehmen", tax: "kz66_input_tax", taxCode: "66" },
      { label: "Vorsteuer aus innergemeinschaftlichen Erwerben", tax: "kz61_input_eu_acquisition", taxCode: "61" },
      { label: "Entstandene Einfuhrumsatzsteuer", tax: "kz62_input_eu_import", taxCode: "62" },
      { label: "Vorsteuer aus Leistungen nach § 13b UStG", tax: "kz67_input_rc", taxCode: "67" },
    ],
    unsupported: "Durchschnittssätze, besondere Fahrzeuglieferungen und Berichtigungen nach § 15a UStG werden noch nicht berechnet.",
  },
  {
    id: "other", label: "Andere Steuerbeträge", lines: [],
    unsupported: "Nachsteuer, Steuerbeträge nach § 14c UStG und der Abzug einer Sondervorauszahlung werden noch nicht unterstützt.",
  },
]

export function groupAmount(report: UstvaReport, group: TaxGroup, column: "basis" | "tax"): bigint | null {
  const fields = group.lines.flatMap((line) => line[column] ? [line[column]!] : [])
  return fields.length ? fields.reduce((sum, field) => sum + BigInt(report[field]), BigInt(0)) : null
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
function validMoneyTotals(value: unknown): value is UstvaMoneyTotals {
  return record(value) && ustvaMoneyFields.every((field) => Number.isSafeInteger(value[field]))
}

export function parseUstvaReport(value: unknown, period: string, method: TaxMethod): UstvaReport {
  const invalid = () => new Error("Die Umsatzsteuerberechnung enthält unvollständige oder widersprüchliche Daten. Bitte neu laden.")
  if (!record(value) || !/^2026-(0[1-9]|1[0-2]|Q[1-4])$/.test(period)
    || value.schema !== "2026" || value.status !== "preview" || value.submission_ready !== false
    || value.period !== period || value.method !== method
    || typeof value.mapping_version !== "string" || !value.mapping_version
    || typeof value.snapshot_hash !== "string" || !/^[a-f0-9]{64}$/.test(value.snapshot_hash)
    || ustvaMoneyFields.some((field) => !Number.isSafeInteger(value[field]))
    || !Number.isSafeInteger(value.booking_count) || Number(value.booking_count) < 0
    || !Number.isSafeInteger(value.locked_booking_count) || Number(value.locked_booking_count) < 0
    || !Number.isSafeInteger(value.draft_booking_count) || Number(value.draft_booking_count) < 0
    || Number(value.booking_count) !== Number(value.locked_booking_count) + Number(value.draft_booking_count)
    || !Array.isArray(value.draft_ids) || value.draft_ids.some((id) => typeof id !== "string" || !id)
    || !Number.isSafeInteger(value.skipped_foreign) || Number(value.skipped_foreign) < 0
    || !Array.isArray(value.warn) || value.warn.some((warning) => typeof warning !== "string")
    || !Array.isArray(value.blocking_issues) || value.blocking_issues.some((issue) => !record(issue) || typeof issue.id !== "string" || typeof issue.reason !== "string")
    || !Array.isArray(value.source_rows) || value.source_rows.some((row) => !record(row)
      || typeof row.id !== "string" || !row.id || !validTaxFields(row)
      || !Number.isSafeInteger(row.amount) || !Number.isSafeInteger(row.tax_amount)
      || (row.currency !== undefined && (typeof row.currency !== "string" || !/^[A-Z]{3}$/.test(row.currency)))
      || (row.status !== undefined && typeof row.status !== "string")
      || (row.booking_date !== undefined && typeof row.booking_date !== "string")
      || (row.tax_date != null && typeof row.tax_date !== "string"))) throw invalid()
  if (new Set(value.source_rows.map((row) => row.id)).size !== value.source_rows.length) throw invalid()
  const sourceIds = new Set(value.source_rows.map((row) => row.id))
  if (value.draft_ids.some((id) => !sourceIds.has(id))) throw invalid()
  if (value.draft_ids.length !== value.draft_booking_count) throw invalid()
  // Festgeschrieben plus Entwurf muss exakt die Gesamtwerte ergeben.
  const lockedTotals: unknown = value.locked_totals
  const draftTotals: unknown = value.draft_totals
  if (!validMoneyTotals(lockedTotals) || !validMoneyTotals(draftTotals)) throw invalid()
  if (ustvaMoneyFields.some((field) => lockedTotals[field] + draftTotals[field] !== value[field])) throw invalid()
  for (const row of value.source_rows) {
    const classification = row.capital_classification
    if (classification === undefined) continue
    if (!record(classification) || typeof classification.valid !== "boolean" || !record(classification.decision)) throw invalid()
    const decision = classification.decision
    if (typeof decision.id !== "string" || !decision.id || decision.booking_id !== row.id
      || decision.previous_category !== "exempt-review" || decision.effective_category !== "non-taxable-capital"
      || typeof decision.reason !== "string" || typeof decision.created_at !== "string") throw invalid()
  }
  if (value.monthly_services !== undefined) {
    const monthly = value.monthly_services
    if (!record(monthly) || !Number.isSafeInteger(monthly.kz81_basis_19) || !Number.isSafeInteger(monthly.kz81_tax_19)
      || !Array.isArray(monthly.sources) || monthly.sources.some((source) => !record(source) || !record(source.invoice)
        || typeof source.invoice.id !== "string" || typeof source.invoice.number !== "string")) throw invalid()
  }
  return value as UstvaReport
}

const issueLabels: Record<string, string> = {
  ...taxModelIssueLabels,
  "exempt-review": "Die steuerliche Einordnung ist noch ungeklärt.",
  invalid_capital_classification: "Die Kapital-Klassifikation ist nicht ausreichend belegt.",
  invalid_non_taxable_capital: "Die Angaben zur nicht umsatzsteuerbaren Kapitalentstehung sind widersprüchlich.",
  invalid_exchange_difference: "Die Angaben zur realisierten Kursdifferenz sind widersprüchlich.",
  exchange_difference_account_reserved: "Auf 4840/6880 ist nur die realisierte Kursdifferenz zulässig.",
  foreign_currency_without_eur_basis: "Für die Fremdwährungsbuchung fehlt eine bestätigte EUR-Basis.",
  invoice_tax_method_mismatch: "Die Besteuerungsart der Rechnung passt nicht zur gewählten Berechnung.",
  monthly_tax_method_mismatch: "Monatsleistungen werden derzeit nur mit Sollversteuerung berechnet.",
  monthly_invoice_original_invalid: "Das Rechnungsoriginal einer Monatsleistung ist nicht prüfbar.",
  reverse_charge_direction_required: "Bei Reverse Charge muss die Rolle des Leistungsempfängers geklärt werden.",
  reverse_charge_entitlement_and_case_required: "Reverse-Charge-Fall und Vorsteuerberechtigung müssen getrennt belegt werden.",
  reverse_charge_case_evidence_required: "Für den Reverse-Charge-Fall fehlen ein prüfbarer Nachweis oder das Steuerdatum.",
  reverse_charge_service_rate_unsupported: "Dieser Reverse-Charge-Steuersatz wird nicht unterstützt.",
  tax_category_rate_mismatch: "Steuerkategorie und Steuersatz passen nicht zusammen.",
  unexpected_tax_on_zero_rated_supply: "Für einen Umsatz mit 0 % ist ein Steuerbetrag erfasst.",
  unexpected_tax_on_exempt_supply: "Für einen steuerfreien Umsatz ist ein Steuerbetrag erfasst.",
  invoice_correction_refund_evidence_invalid: "Die Nachweise zur Rechnungskorrektur oder Rückzahlung sind unvollständig.",
  paid_cancellation_requires_refund_evidence: "Das Storno einer bezahlten Rechnung benötigt einen belegten Rückzahlungsvorgang.",
}
export function taxIssueLabel(reason: string): string {
  return issueLabels[reason] ?? (reason.includes(" ") ? reason : "Dieser Vorgang muss vor einer steuerlichen Verwendung geprüft werden.")
}
