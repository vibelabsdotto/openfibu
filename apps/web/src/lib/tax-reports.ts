import { BookkeepingApiError, BookkeepingUiError, bookkeepingRequest, type BookkeepingOwner } from "@/lib/bookkeeping-api"

export type EuerLine = { account: string; name: string; amount: number; amount_eur: string }
export type EuerFormLine = {
  line: number; code: string; title: string; section: "income" | "expense"
  amount: number; not_deductible: number; accounts: string[]
}
/** Lines of the official form; only with a profile and a checked form year. */
export type EuerForm = {
  year: number; source: { title: string; url: string }
  lines: EuerFormLine[]; open: EuerLine[]
  income: number; expenses: number; result: number; notes: string[]
}
export type EuerReport = {
  year: number
  annual_accounts: false
  report_scope: "cash-with-evidenced-disposal-deductions"
  status: "preview"
  calculator_version: string
  skipped_foreign: number
  blocking_issues: { id: string; reason: string }[]
  einnahmen: EuerLine[]
  ausgaben: EuerLine[]
  sonstige: EuerLine[]
  totals: { einnahmen: number; ausgaben: number; ergebnis: number }
  form?: EuerForm | null
  partners?: { id: string; name: string; amount: number }[]
  ten_day_rule?: { booking_id: string; date: string; amount: number; belongs_to: number; message: string }[]
}

export function taxReportError(error: unknown): string {
  if (error instanceof BookkeepingUiError) return error.message
  if (error instanceof BookkeepingApiError) {
    if (error.status === 401) return "Deine Sitzung ist abgelaufen. Bitte erneut anmelden."
    if (error.status === 403) return "Dir fehlt die Berechtigung für diesen Bericht oder Export."
    if (error.status === 409) return "Der Server konnte den Bericht oder Export nicht vollständig erstellen. Bitte Datenstand und Originalnachweise prüfen lassen."
    return "Der Bericht oder Export konnte nicht geladen werden. Bitte erneut versuchen."
  }
  return "Die Verbindung oder Antwort konnte nicht bestätigt werden. Bitte erneut versuchen."
}

export function parseEuerReport(value: unknown, year: number): EuerReport {
  const report = value as EuerReport | null
  const lineValid = (line: EuerLine) => line && typeof line.account === "string" && typeof line.name === "string" && Number.isSafeInteger(line.amount)
  if (!report || report.year !== year || report.annual_accounts !== false || report.status !== "preview"
    || report.report_scope !== "cash-with-evidenced-disposal-deductions" || typeof report.calculator_version !== "string"
    || !Number.isSafeInteger(report.skipped_foreign) || report.skipped_foreign < 0
    || !Array.isArray(report.blocking_issues) || report.blocking_issues.some((issue) => !issue || typeof issue.id !== "string" || typeof issue.reason !== "string")
    || ![report.einnahmen, report.ausgaben, report.sonstige].every((lines) => Array.isArray(lines) && lines.every(lineValid) && new Set(lines.map((line) => line.account)).size === lines.length)
    || !report.totals || ![report.totals.einnahmen, report.totals.ausgaben, report.totals.ergebnis].every(Number.isSafeInteger))
    throw new BookkeepingUiError("Die EÜR-Antwort passt nicht zum gewählten Jahr oder zum unterstützten Berichtsformat.")
  // Verify the server's sums without inventing a second cash/tax calculation.
  const sum = (lines: EuerLine[]) => lines.reduce((total, line) => total + BigInt(line.amount), BigInt(0))
  if (sum(report.einnahmen) !== BigInt(report.totals.einnahmen) || sum(report.ausgaben) !== BigInt(report.totals.ausgaben)
    || sum([...report.einnahmen, ...report.ausgaben, ...report.sonstige]) !== BigInt(report.totals.ergebnis))
    throw new BookkeepingUiError("Positionen und Summen der EÜR stimmen nicht überein. Bitte den Bericht erneut laden.")
  return report
}

export async function readEuer(owner: BookkeepingOwner, year: number, signal: AbortSignal) {
  return parseEuerReport(await bookkeepingRequest<unknown>(owner, `/v1/euer?${new URLSearchParams({ year: String(year).padStart(4, "0") })}`, signal), year)
}

type Z3Response = {
  filename: string
  counts: Record<string, number>
  bundle: Record<string, unknown> & {
    format: string
    tenant_id: string
    erzeugt_am: string
    datenbeschreibung: { tabellen: string[]; felder: unknown[] }
    daten: Record<string, unknown[]>
    journal: { zeilen: number }
    audit_events: unknown[]
    originalbelege: unknown[]
    beziehungen: unknown[]
    manifest: {
      teile: Record<string, { bytes: number; sha256: string }>
      zeilenzahl_je_tabelle: Record<string, number>
      beleg_anzahl: number
    }
  }
}
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value)

export async function readZ3Export(owner: BookkeepingOwner, signal: AbortSignal) {
  const response = await bookkeepingRequest<Z3Response>(owner, "/v1/export/z3", signal)
  const bundle = response?.bundle
  const invalid = () => new BookkeepingUiError("Das Z3-Bundle ist unvollständig oder seine Prüfsummen stimmen nicht. Es wurde keine Datei heruntergeladen.")
  if (!bundle || typeof response.filename !== "string" || !/^gobd_z3_datenexport_\d+\.json$/.test(response.filename)
    || bundle.format !== "vibeaccounting-gobd-z3/2" || bundle.tenant_id !== owner.tenantId
    || typeof bundle.erzeugt_am !== "string" || !Number.isFinite(Date.parse(bundle.erzeugt_am))
    || !object(bundle.daten) || !Array.isArray(bundle.datenbeschreibung?.tabellen) || !Array.isArray(bundle.datenbeschreibung?.felder)
    || !Array.isArray(bundle.audit_events) || !Array.isArray(bundle.originalbelege) || !Array.isArray(bundle.beziehungen)
    || !object(response.counts) || !object(bundle.manifest?.teile) || !object(bundle.manifest.zeilenzahl_je_tabelle)
    || !Array.isArray(bundle.daten.bookings) || bundle.journal?.zeilen !== bundle.daten.bookings.length
    || bundle.manifest.beleg_anzahl !== bundle.originalbelege.length) throw invalid()
  const tables = bundle.datenbeschreibung.tabellen
  if (new Set(tables).size !== tables.length || Object.keys(bundle.daten).length !== tables.length
    || Object.keys(response.counts).length !== tables.length || Object.keys(bundle.manifest.zeilenzahl_je_tabelle).length !== tables.length
    || tables.some((table) => typeof table !== "string" || !Array.isArray(bundle.daten[table])
      || response.counts[table] !== bundle.daten[table].length || bundle.manifest.zeilenzahl_je_tabelle[table] !== bundle.daten[table].length)) throw invalid()
  const parts = Object.entries(bundle).filter(([name]) => name !== "manifest")
  if (Object.keys(bundle.manifest.teile).length !== parts.length) throw invalid()
  for (const [name, value] of parts) {
    signal.throwIfAborted()
    const bytes = new TextEncoder().encode(JSON.stringify(value))
    const expected = bundle.manifest.teile[name]
    if (!expected || expected.bytes !== bytes.length || !/^[a-f0-9]{64}$/.test(expected.sha256)) throw invalid()
    const digest = await crypto.subtle.digest("SHA-256", bytes)
    const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")
    if (hash !== expected.sha256) throw invalid()
  }
  signal.throwIfAborted()
  // Download only the API bundle. Never append auth/session or client metadata.
  return { filename: response.filename, blob: new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json;charset=utf-8" }) }
}

// Bilanz und GuV (apps/api/src/bilanz). Beide rechnen nur mit festgeschriebenen Buchungen.
export type BalanceGroup = { key: string; label: string; accounts: { number: string; amount: number }[]; total: number }
export type BalanceSheet = { as_of: string; aktiva: { groups: BalanceGroup[]; total: number }; passiva: { groups: BalanceGroup[]; total: number }; skipped_foreign: number }
export type IncomeLine = { account: string; name: string; amount: number }
export type IncomeStatement = { from: string; to: string; erloese: { lines: IncomeLine[]; total: number }; aufwendungen: { lines: IncomeLine[]; total: number }; ergebnis: number; skipped_foreign: number }

const safe = (value: unknown) => Number.isSafeInteger(value)
function validSide(side: unknown): side is { groups: BalanceGroup[]; total: number } {
  const value = side as { groups?: unknown; total?: unknown } | null
  return !!value && safe(value.total) && Array.isArray(value.groups) && value.groups.every((group: BalanceGroup) =>
    group && typeof group.key === "string" && typeof group.label === "string" && safe(group.total) && Array.isArray(group.accounts))
}
function validLines(part: unknown): part is { lines: IncomeLine[]; total: number } {
  const value = part as { lines?: unknown; total?: unknown } | null
  return !!value && safe(value.total) && Array.isArray(value.lines) && value.lines.every((line: IncomeLine) =>
    line && typeof line.account === "string" && typeof line.name === "string" && safe(line.amount))
}

export async function readBalanceReports(owner: BookkeepingOwner, year: number, asOf: string, signal: AbortSignal) {
  const from = `${year}-01-01`
  const [sheet, income, drafts] = await Promise.all([
    bookkeepingRequest<BalanceSheet>(owner, `/v1/reports/balance-sheet?${new URLSearchParams({ "as-of": asOf })}`, signal),
    bookkeepingRequest<IncomeStatement>(owner, `/v1/reports/income-statement?${new URLSearchParams({ from, to: asOf })}`, signal),
    bookkeepingRequest<{ total?: unknown }>(owner, `/v1/bookings/journal?${new URLSearchParams({ page: "1", limit: "1", lifecycle: "draft", archived: "false", from, to: asOf })}`, signal),
  ])
  if (!sheet || sheet.as_of !== asOf || !validSide(sheet.aktiva) || !validSide(sheet.passiva) || !safe(sheet.skipped_foreign)
    || !income || income.from !== from || income.to !== asOf || !validLines(income.erloese) || !validLines(income.aufwendungen) || !safe(income.ergebnis))
    throw new BookkeepingUiError("Bilanz oder GuV passen nicht zum gewählten Stichtag. Bitte neu laden.")
  return { sheet, income, drafts: safe(drafts?.total) ? Number(drafts.total) : null }
}
