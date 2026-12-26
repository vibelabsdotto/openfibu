import { apiFetch } from "@/lib/changes"
import { taxModelIssueLabels, validTaxFields, type TaxFields } from "@/lib/tax-model"

// Read-only UStVA contract: server-calculated amounts and exact source metadata.
// Every amount is an integer in SCALE=4 minor units, including tax bases.
export const ustvaMoneyFields = [
  "kz81_basis_19", "kz81_tax_19", "kz86_basis_7", "kz86_tax_7",
  "kz35_basis_other", "kz36_tax_other", "kz87_basis_zero", "kz41_eu_supply", "kz43_export",
  "kz89_acquisition_basis", "kz93_acquisition_basis_7", "kz90_acquisition_basis_zero",
  "kz95_acquisition_basis_other", "kz98_acquisition_tax_other", "acquisition_tax_19", "acquisition_tax_7",
  "kz46_eu_service_basis", "kz47_eu_service_tax", "kz84_rc_basis", "kz85_rc_tax",
  "kz21_eu_b2b_service_basis",
  "kz66_input_tax", "kz61_input_eu_acquisition", "kz62_input_eu_import", "kz67_input_rc",
  "exempt_review_sum", "kz83_balance",
] as const
export type UstvaMoneyField = typeof ustvaMoneyFields[number]
/** Nur da, wo es steuerfreie Umsätze ohne Vorsteuerabzug gibt. */
type UstvaExempt = { kz48_exempt_basis?: number }
export type UstvaMoneyTotals = Record<UstvaMoneyField, number> & UstvaExempt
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
/** Abgeleitete amtliche Formularsicht USt 1 A des Meldejahres (API `official_form`). */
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
  form: `USt 1 A ${string}`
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
export type UstvaReport = Record<UstvaMoneyField, number> & UstvaExempt & {
  /** Formularjahr, gleich dem Jahr des Zeitraums (eines aus `supported_years`). */
  schema: string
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
  /** Anzeigeangaben je Quellbuchung (Belegnummer, Text, Konten), nicht Teil des Fingerprints. */
  source_labels?: Record<string, UstvaSourceLabel>
  monthly_services?: {
    kz81_basis_19: number
    kz81_tax_19: number
    sources: { invoice: { id: string; number: string } }[]
  }
}
export type UstvaSourceLabel = { document_number: string | null; notes: string | null; account: string | null; counter_account: string | null }
export type TaxLine = {
  label: string
  basis?: UstvaMoneyField | keyof UstvaExempt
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
    id: "exempt", label: "Steuerfreie Umsätze ohne Vorsteuerabzug",
    lines: [
      { label: "Zinsen und Vermietung ohne Umsatzsteuer (§ 4 Nr. 8 und 12 UStG)", basis: "kz48_exempt_basis", basisCode: "48" },
    ],
    unsupported: "Andere steuerfreie Umsätze, etwa Heilbehandlungen oder Unterricht, werden noch nicht unterstützt.",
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
    id: "additional", label: "Ergänzende Angaben zu Umsätzen",
    lines: [
      { label: "Nicht steuerbare sonstige Leistungen an Unternehmer im übrigen Gemeinschaftsgebiet (§ 18b Satz 1 Nr. 2 UStG)", basis: "kz21_eu_b2b_service_basis", basisCode: "21" },
    ],
    unsupported: "Dreiecksgeschäfte (Kz 42), Umsätze nach § 13b Abs. 5 an inländische Leistungsempfänger (Kz 60) und übrige nicht steuerbare Umsätze (Kz 45) werden noch nicht unterstützt.",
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
  return fields.length ? fields.reduce((sum, field) => sum + BigInt(report[field] ?? 0), BigInt(0)) : null
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
function validMoneyTotals(value: unknown): value is UstvaMoneyTotals {
  return record(value) && ustvaMoneyFields.every((field) => Number.isSafeInteger(value[field]))
}

/**
 * Prüft die Vorschau. Das Formularjahr steht nicht fest im Code: Es muss das
 * Jahr des Zeitraums sein und, wenn bekannt, in `supportedYears` stehen
 * (`supported_years` der API, dort `USTVA_FORM_YEARS`).
 */
export function parseUstvaReport(value: unknown, period: string, method: TaxMethod, supportedYears?: readonly string[]): UstvaReport {
  const invalid = () => new Error("Die Umsatzsteuerberechnung enthält unvollständige oder widersprüchliche Daten. Bitte neu laden.")
  const year = /^(\d{4})-(0[1-9]|1[0-2]|Q[1-4])$/.exec(period)?.[1]
  if (!record(value) || !year || (supportedYears && !supportedYears.includes(year))
    || value.schema !== year || value.status !== "preview" || value.submission_ready !== false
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
  invalid_shareholder_clearing: "Die Angaben zur Gesellschafter-Verrechnung sind widersprüchlich.",
  invalid_other_non_exchange: "Die Angaben zum sonstigen nicht steuerbaren Vorgang sind widersprüchlich.",
  other_non_exchange_reason_too_short: "Beim sonstigen nicht steuerbaren Vorgang fehlt eine ausreichende Begründung.",
  invalid_payroll_accrual: "Die Angaben zum Lohn- und Gehaltsaufwand sind widersprüchlich.",
  invalid_eu_purchase_margin_scheme: "Die Angaben zur EU-Eingangsrechnung mit Differenzbesteuerung sind widersprüchlich.",
  eu_purchase_margin_scheme_supplier_country_invalid: "Der Lieferer der EU-Eingangsrechnung mit Differenzbesteuerung ist nicht in einem anderen EU-Land ansässig.",
  invalid_eu_b2b_service: "Die Angaben zur EU-B2B-Dienstleistung (Kz 21) sind widersprüchlich.",
  zm_ustva_kz21_mismatch: "Zusammenfassende Meldung und Kz 21 weichen voneinander ab.",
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
  tax_component_provenance_invalid: "Die gespeicherten Steuerzeilen einer Buchung passen nicht zu ihrem Steuerfall. Prüfe die Buchung in der Buchhaltung und kontiere sie bei Bedarf neu.",
}
export function taxIssueLabel(reason: string): string {
  return issueLabels[reason] ?? (reason.includes(" ") ? reason : "Dieser Vorgang muss vor einer steuerlichen Verwendung geprüft werden.")
}

/** Kz 83 so, wie sie im Formular steht, und der ungerundete Journalwert daneben. */
export function kz83(report: UstvaReport): { value: number; journal: number; rounded: boolean } {
  const field = report.official_form?.fields.find((item) => item.kz === "83")
  if (!field || !Number.isSafeInteger(field.minor)) return { value: report.kz83_balance, journal: report.kz83_balance, rounded: false }
  return { value: field.minor, journal: report.kz83_balance, rounded: field.minor !== report.kz83_balance }
}

// Serverhinweise, die die Seite schon selbst sagt (Vorschau, Entwürfe, Rundung), fallen weg.
// Die nicht berechneten Kennzahlen bekommen einen Satz ohne Fachcode.
const REDUNDANT_NOTE = [/^Nur (Rechen)?[Vv]orschau/, /^Die (Vorschau|Berechnung) enthält Entwürfe/, /^Bemessungsgrundlagen in vollen Euro/, /^Die Steuer zu Kz 81/]
export function ustvaNotes(report: UstvaReport): string[] {
  const notes = [...(report.official_form?.notes ?? []), ...report.warn.filter((warning) => !report.blocking_issues.some((issue) => issue.reason === warning))]
  return [...new Set(notes.flatMap((note) => {
    if (REDUNDANT_NOTE.some((pattern) => pattern.test(note))) return []
    if (note.includes("not_modelled")) return [`Nicht berechnet: Sondervorauszahlung (Kz 39)${report.kz48_exempt_basis === undefined ? "," : " und"} ${report.official_form?.not_modelled.includes("21") ? "nicht steuerbare Umsätze (Kz 21, 45)" : "übrige nicht steuerbare Umsätze (Kz 45)"}${report.kz48_exempt_basis === undefined ? " und steuerfreie Umsätze ohne Vorsteuerabzug (Kz 48)" : ""}. Trag sie bei Bedarf selbst in ELSTER ein.`]
    return [note.replace(/Perioden-Lock/g, "Monatssperre").replace(/Meldeakte/g, "Abgabeakte")]
  }))]
}

/** Monate eines Meldezeitraums: `2026-Q3` → 2026-07, 2026-08, 2026-09. */
export function periodMonths(period: string): string[] {
  const quarter = /^(\d{4})-Q([1-4])$/.exec(period)
  if (!quarter) return /^\d{4}-\d{2}$/.test(period) ? [period] : []
  const first = (Number(quarter[2]) - 1) * 3 + 1
  return [0, 1, 2].map((offset) => `${quarter[1]}-${String(first + offset).padStart(2, "0")}`)
}

// Abgabeakte (apps/api/src/filings/contract.md). Nur die Felder, die das Web liest.
export type FilingEvent = { id: string; type: "submitted" | "accepted" | "rejected"; document_id: string; reference: string; note: string; created_by: string; created_at: string }
export type Filing = {
  id: string
  kind: "ustva"
  period: string
  method: TaxMethod
  version: number
  replaces_id: string | null
  reason: string
  created_by: string
  created_at: string
  snapshot_hash: string
  status: "prepared" | "submitted" | "accepted" | "rejected"
  events: FilingEvent[]
  snapshot: { kz83_balance?: number; draft_booking_count?: number }
  official_form?: { fields?: UstvaOfficialFormField[] } | null
}
const filingStatuses = new Set(["prepared", "submitted", "accepted", "rejected"])
export function parseFiling(value: unknown): Filing {
  const invalid = () => new Error("Die Abgabeakte konnte nicht gelesen werden. Bitte neu laden.")
  if (!record(value) || typeof value.id !== "string" || value.kind !== "ustva" || typeof value.period !== "string"
    || (value.method !== "soll" && value.method !== "ist") || !Number.isSafeInteger(value.version)
    || typeof value.snapshot_hash !== "string" || typeof value.created_at !== "string"
    || typeof value.status !== "string" || !filingStatuses.has(value.status) || !Array.isArray(value.events)
    || value.events.some((event) => !record(event) || typeof event.type !== "string" || typeof event.created_at !== "string")) throw invalid()
  return value as Filing
}
export function filingSubmittedAt(filing: Filing | null | undefined): string | null {
  return filing?.events.find((event) => event.type === "submitted")?.created_at ?? null
}
/** Neueste Version je Zeitraum (eine Meldekette pro Zeitraum, Methode steht auf jeder Version). */
export function latestFilings(filings: Filing[]): Map<string, Filing> {
  const latest = new Map<string, Filing>()
  for (const filing of filings) {
    const current = latest.get(filing.period)
    if (!current || filing.version > current.version) latest.set(filing.period, filing)
  }
  return latest
}
/** Letzte Version mit Übermittlung: Sie bestimmt „Gemeldet am“, auch wenn danach ein Entwurf angelegt wurde. */
export function lastSubmitted(filings: Filing[], period: string): Filing | null {
  return filings.filter((filing) => filing.period === period && filingSubmittedAt(filing))
    .sort((a, b) => b.version - a.version)[0] ?? null
}

const filingErrors: Record<string, string> = {
  filing_stale: "Seit der Berechnung hat sich der Datenstand geändert. Bitte neu berechnen und die Zahlen erneut prüfen.",
  filing_blocked: "Offene Prüfhinweise blockieren die Erfassung. Kläre sie zuerst.",
  filing_version_conflict: "Für diesen Zeitraum gibt es inzwischen eine neuere Abgabeakte. Bitte neu laden.",
  filing_event_conflict: "Diese Abgabe ist bereits als übermittelt erfasst.",
  filing_evidence_invalid: "Der Nachweis ist nicht lesbar. Bitte die Datei erneut hochladen.",
  payload_too_large: "Der Nachweis ist größer als 25 MB.",
  not_found: "Der Nachweis oder die Abgabeakte wurde nicht gefunden.",
  bad_period: "Für diesen Zeitraum kann OpenFibu keine Abgabeakte anlegen.",
  forbidden: "Nur der Inhaber kann eine Abgabe erfassen.",
}
export function filingError(code: string, status?: number): string {
  if (status === 403) return filingErrors.forbidden
  return filingErrors[code] ?? "Die Abgabe konnte nicht erfasst werden. Bitte erneut versuchen."
}

const exportErrors: Record<string, string> = {
  contains_drafts: "Der Zeitraum enthält Entwürfe. Bestätige den Export mit Entwürfen ausdrücklich.",
  ustva_blocked: "Offene Prüfhinweise blockieren den Export. Kläre sie zuerst.",
  official_form_unavailable: "Für diesen Zeitraum gibt es keine Formularwerte.",
  own_company_missing: "Im Firmenprofil fehlt dein Unternehmen. Leg es unter Einstellungen > Unternehmen an.",
  own_company_ambiguous: "Es gibt mehr als ein Firmenprofil. Wähle das Unternehmen für die Meldung.",
  tax_state_unsupported: "ELSTER-XML gibt es derzeit nur für Unternehmen mit sächsischer Steuernummer.",
  tax_number_format_unsupported: "Die Steuernummer im Firmenprofil hat kein bekanntes Format (z. B. 201/123/45678).",
}
export class ElsterExportFailure extends Error {
  constructor(public code: string, public candidates: { id: string; name: string }[] = [], message?: string) { super(message ?? exportErrors[code] ?? "Das ELSTER-XML konnte nicht erstellt werden. Bitte erneut versuchen.") }
}

/** Text der API, wenn für das Jahr kein amtliches Formular freigegeben ist (409 `official_form_unavailable`). */
export function ustvaUnavailableMessage(body: unknown): string | null {
  if (!record(body) || body.error !== "official_form_unavailable") return null
  return typeof body.message === "string" && body.message.trim() ? body.message : exportErrors.official_form_unavailable
}

/** Jahre mit amtlichem Formular laut API (`GET /v1/ustva/cases`, Feld `supported_years`). */
export async function fetchUstvaYears(signal: AbortSignal): Promise<string[]> {
  const response = await apiFetch("/v1/ustva/cases", { method: "GET", credentials: "same-origin", mode: "same-origin", cache: "no-store", redirect: "error", signal })
  if (!response.ok) throw new Error("ustva_cases_unavailable")
  const data = await response.json() as { supported_years?: unknown }
  return Array.isArray(data.supported_years) ? data.supported_years.filter((year): year is string => typeof year === "string" && /^\d{4}$/.test(year)) : []
}

export async function downloadElsterXml(params: { period: string; method: TaxMethod; allowDrafts: boolean; corrected: boolean; companyId?: string }, signal: AbortSignal) {
  // Das Bundesland leitet die API aus Steuernummer und Postleitzahl im Firmenprofil ab.
  const query = new URLSearchParams({ month: params.period, method: params.method })
  if (params.allowDrafts) query.set("allow_drafts", "true")
  if (params.corrected) query.set("corrected", "true")
  if (params.companyId) query.set("company_id", params.companyId)
  const response = await apiFetch(`/v1/ustva/export?${query}`, { method: "GET", credentials: "same-origin", mode: "same-origin", redirect: "error", cache: "no-store", signal })
  if (!response.ok) {
    const data = await response.json().catch(() => null) as { error?: unknown; candidates?: unknown } | null
    const candidates = Array.isArray(data?.candidates) ? data.candidates.filter((item): item is { id: string; name: string } => record(item) && typeof item.id === "string" && typeof item.name === "string") : []
    throw new ElsterExportFailure(response.status === 401 ? "unauthorized" : typeof data?.error === "string" ? data.error : "request_failed", candidates, ustvaUnavailableMessage(data) ?? undefined)
  }
  const disposition = response.headers.get("Content-Disposition") ?? ""
  const filename = /filename="([^"]+)"/.exec(disposition)?.[1] ?? `ustva-${params.period}-elster.xml`
  return { blob: await response.blob(), filename }
}

export type FilingState =
  | { kind: "none" }
  | { kind: "submitted"; at: string; filing: Filing; correction: boolean }

const formValues = (fields: UstvaOfficialFormField[] | undefined) =>
  new Map((fields ?? []).filter((field) => field.kz).map((field) => [field.kz as string, field.minor]))

/**
 * „Gemeldet am“ aus dem Ereignis `submitted` der letzten übermittelten Version.
 * „Berichtigung nötig“ nur, wenn sich die Formularwerte seitdem geändert haben.
 * Ein reiner Statuswechsel (Entwurf → festgeschrieben beim Sperren) ändert den
 * Fingerabdruck, aber keine gemeldete Zahl, und braucht keine Berichtigung.
 */
export function filingState(filings: Filing[] | null, report: UstvaReport): FilingState {
  const filing = filings ? lastSubmitted(filings, report.period) : null
  const at = filingSubmittedAt(filing)
  if (!filing || !at) return { kind: "none" }
  // Eine Vergleichsrechnung mit anderer Besteuerungsart ist kein Berichtigungsgrund.
  if (filing.snapshot_hash === report.snapshot_hash || filing.method !== report.method) return { kind: "submitted", at, filing, correction: false }
  const before = formValues(filing.official_form?.fields)
  const now = formValues(report.official_form?.fields)
  const correction = before.size && now.size
    ? [...new Set([...before.keys(), ...now.keys()])].some((kz) => (before.get(kz) ?? 0) !== (now.get(kz) ?? 0))
    : filing.snapshot.kz83_balance !== report.kz83_balance
  return { kind: "submitted", at, filing, correction }
}
