import {apiFetch} from "./changes"
import { readAuthSession } from "@/lib/auth-session"
import { confirmedRead } from "@/lib/session-check"
import { sameTaxFields, taxModelIssueLabels, validTaxFields, type TaxFields } from "@/lib/tax-model"

export type JournalGeneration = { journal_draft_version?: string | null; journal_group_id?: string | null }
export function validJournalGeneration(row: JournalGeneration) {
  return row.journal_draft_version == null && row.journal_group_id == null ||
    row.journal_draft_version === "period-lock-v1" && bookkeepingId(row.journal_group_id)
}
export function protectedJournalDraft(row: JournalGeneration & { lifecycle: string; posted_at: string | null }) {
  return row.lifecycle === "draft" && row.posted_at === null &&
    row.journal_draft_version === "period-lock-v1" && bookkeepingId(row.journal_group_id)
}
export type BookkeepingOwner = { userId: string; tenantId: string; sessionId: string }
export type BookkeepingAccount = { id: string; number: string; name: string }
export type BookkeepingDocumentRef = { id: string; number: string | null; filename: string | null; date: string | null }
export type BookkeepingSource = { kind: "invoice" | "booking" | "bank" | "asset" | "document" | "import"; id: string; label: string }
export const bookkeepingId = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
/** German sentence the API sends with its own error codes; framework texts are not shown. */
const errorDetail = (data: { error?: unknown; message?: unknown } | null) =>
  typeof data?.error === "string" && /^[a-z0-9_]+$/.test(data.error) && typeof data.message === "string" ? data.message : null
export const ownerKey = (owner: BookkeepingOwner) => JSON.stringify([owner.userId, owner.tenantId, owner.sessionId])
export class BookkeepingUiError extends Error {}
export class BookkeepingApiError extends Error {
  constructor(public status: number, public code: string, public detail: string | null = null) { super(code) }
}
const messages: Record<string, string> = {
  ...taxModelIssueLabels,
  kontierung_changed: "Der geprüfte Kontierungsstand hat sich geändert. Den gespeicherten Auftrag zuerst prüfen.",
  kontierung_blocked: "Die Kontierung ist fachlich gesperrt. Den ursprünglichen Auftrag und seine Prüfhinweise klären.",
  bank_allocation_blocked: "Die Bankquelle hat keinen passenden verfügbaren Rest. Den Zuordnungsstand prüfen.",
  bank_source_already_used: "Die Bankquelle ist bereits verwendet. Den bestehenden Auftrag prüfen.",
  entry_not_eligible: "Der Entwurf passt nicht mehr vollständig zur Bankquelle. Auswahl und Zuordnungsstand prüfen.",
  entry_already_assigned: "Die Buchung ist bereits einer anderen Quelle zugeordnet.",
  posting_changed: "Der geprüfte Buchungsstand hat sich geändert. Auswahl erneut prüfen und bestätigen.",
  posting_blocked: "Die Auswahl enthält gesperrte Buchungen. Es wird keine Teilmenge festgeschrieben. Bitte die Prüfhinweise beachten.",
  idempotency_conflict: "Dieser Auftragsschlüssel gehört zu einem anderen Inhalt. Gespeicherten Auftrag prüfen; keinen neuen Auftrag senden.",
  entry_required: "Nur tatsächliche Journalbuchungen dürfen festgeschrieben werden, keine Bankquellen.",
  use_period_lock: "Buchungen werden festgeschrieben, wenn du ihren Monat sperrst.",
  not_posted: "Nur festgeschriebene Buchungen lassen sich stornieren. Einen Entwurf kannst du löschen oder im Ursprung ändern.",
  use_appropriation_reversal: "Diese Buchung gehört zur Ergebnisverwendung. Storniere sie unter Steuern, Ergebnis verwenden.",
  profile_required: "Lege zuerst unter Einstellungen, Unternehmen die Unternehmensform fest.",
  profile_missing_for_year: "Für dieses Jahr ist noch keine Unternehmensform festgelegt.",
  fiscal_year_unknown: "In diesem Jahr endet kein Geschäftsjahr deines Unternehmens.",
  appropriation_changed: "Die Zahlen haben sich seit der Prüfung geändert. Bitte neu prüfen.",
  appropriation_blocked: "So lässt sich das Ergebnis nicht buchen. Bitte neu prüfen.",
  already_reversed: "Diese Ergebnisverwendung ist schon storniert.",
  later_appropriation: "Storniere zuerst die spätere Ausschüttung dieses Geschäftsjahres.",
  use_entry_reversal: "Diese Buchung lässt sich hier nicht stornieren. Korrigiere sie im zugehörigen Umsatz.",
  use_tax_source_reversal: "Das ist eine Steuerzeile. Storniere die zugehörige Hauptbuchung, die Steuerzeile wird mitstorniert.",
  reversal_exists: "Zu dieser Buchung gibt es schon einen Storno.",
  liability_settled: "Diese Verbindlichkeit ist mit einer Zahlung ausgeglichen. Lösche zuerst die Ausgleichsbuchung im Umsatz oder storniere die Buchung.",
  tax_component_reversal_source_invalid: "Eine Steuerzeile dieser Buchung ist nicht festgeschrieben oder schon storniert. Prüfe die Steuerzeilen im Journal, bevor du die Hauptbuchung stornierst.",
  tax_components_incomplete: "Die Steuerzeilen dieser Buchung sind unvollständig oder passen nicht zum Betrag. Prüfe sie im Journal und im Ursprung der Buchung.",
  capital_classification_reverse_unsupported: "Buchungen mit gesonderter Kapital-Klassifikation lassen sich hier nicht stornieren.",
  use_invoice_correction: "Diese Buchung gehört zu einer Rechnung. Storniere die Rechnung im Rechnungs-Drawer.",
  child_not_posted: "Eine zugehörige Teilbuchung ist noch nicht festgeschrieben. Sperre zuerst ihren Monat.",
  reversal_reason_required: "Die Begründung braucht mindestens 10 Zeichen.",
  generated_draft_immutable: "Dieser erzeugte Journalentwurf ist geschützt. Korrekturen erfolgen im Ursprungsablauf.",
  period_locked: "Die Buchungsperiode ist gesperrt.",
  tax_period_locked: "Die Steuerperiode ist gesperrt.",
  booking_period_locked: "Die Buchungsperiode ist gesperrt.",
  booking_already_posted: "Die Buchung ist bereits festgeschrieben. Den aktuellen Stand prüfen.",
  booking_evidence_required: "Ein prüfbarer Originalnachweis fehlt. Den Beleg im Ursprungsablauf ergänzen.",
  document_original_missing: "Der Originalnachweis ist nicht verfügbar.",
  document_integrity_failed: "Die Originaldatei stimmt nicht mit der gespeicherten Prüfsumme überein.",
  tax_review_required: "Die steuerliche Behandlung benötigt eine fachliche Prüfung.",
  booking_evidence_review_required: "Originalbelege sind verknüpft. Ihre Verwendbarkeit ist noch nicht bestätigt; die schreibfreie Festschreibungsvorschau prüft die aktuellen Originale.",
  booking_accounts_required: "Für diese Buchung fehlen Soll- oder Habenkonten. Im Ursprungsablauf vervollständigen.",
  booking_accounts_distinct: "Soll- und Habenkonto müssen verschieden sein. Den Buchungsursprung prüfen.",
  booking_amount_required: "Der Buchungsbetrag ist null. Den Ursprung fachlich prüfen.",
  capital_classification_evidence_invalid: "Der Nachweis der Kapital-Klassifikation ist ungültig. Entscheidung und Originalbeleg prüfen.",
  foreign_currency_not_converted: "Für diese Währung erfolgt keine automatische EUR-Umrechnung.",
  not_draft: "Nur ein Entwurf darf festgeschrieben werden. Den aktuellen Buchungsstand prüfen.",
  same_account: "Soll- und Habenkonto müssen verschieden sein. Den Buchungsursprung korrigieren.",
  invalid_amount: "Der gespeicherte Betrag ist nicht sicher verarbeitbar. Den Buchungsursprung fachlich prüfen.",
  zero_amount: "Der Buchungsbetrag darf nicht null sein.",
  accounts_required: "Soll- und Habenkonto müssen vollständig angegeben sein.",
  bad_tax_category: "Die Steuerkategorie ist ungültig. Im Ursprungsablauf prüfen.",
  invalid_tax_amount: "Steuerbetrag oder Steuersatz ist ungültig.",
  invalid_non_taxable_capital: "Kapitalentstehung und Einzahlung benötigen den bestätigten Unterfall, nicht anwendbaren Steuersatz und Vorsteuerabzug sowie das passende SKR04-Kontenpaar.",
  invalid_exchange_difference: "Eine realisierte Kursdifferenz braucht eine manuelle EUR-Buchung im SKR04: Verlust Soll 6880 oder Gewinn Haben 4840 gegen Bank, Geldtransit, Verrechnung, Personenkonto oder 3300, ohne Umsatzsteuer.",
  exchange_difference_reversal_reference_required: "Eine negative Kursdifferenz braucht den belegten Stornobezug. Ein Nullbetrag ist keine Kursdifferenz.",
  invalid_shareholder_clearing: "Die Gesellschafter-Verrechnung braucht eine manuelle EUR-Buchung im SKR04 zwischen 3510 und 1307, ohne Umsatzsteuer. Bankzahlungen an oder vom Gesellschafter sind reine Zahlungen.",
  shareholder_clearing_reversal_reference_required: "Eine negative Gesellschafter-Verrechnung braucht den belegten Stornobezug. Ein Nullbetrag ist keine Verrechnung.",
  invalid_other_non_exchange: "Ein sonstiger nicht steuerbarer Vorgang braucht eine manuelle EUR-Buchung im SKR04: Bank, Geldtransit, Verrechnung oder Personenkonto an 4830, 4835, 4837, 4839 oder 4970, beziehungsweise 6300 an eines dieser Konten, ohne Umsatzsteuer. Umsatzerlöskonten sind ausgeschlossen.",
  other_non_exchange_reason_required: "Bitte begründen, warum kein Leistungsaustausch vorliegt (mindestens 10 Zeichen), etwa Testüberweisung zur Kontoprüfung.",
  other_non_exchange_reason_too_short: "Die Begründung ist zu kurz. Bitte erklären, warum kein Leistungsaustausch vorliegt (mindestens 10 Zeichen).",
  other_non_exchange_reversal_reference_required: "Ein negativer Betrag braucht den belegten Stornobezug. Ein Nullbetrag ist kein Vorgang.",
  invalid_payroll_accrual: "Lohnaufwand braucht eine manuelle EUR-Buchung im SKR04: Soll 6020, 6024 oder 6027 an Haben 3720, 3730 oder 3740, beziehungsweise Soll 6110 an Haben 3740, ohne Umsatzsteuer. Auszahlung und Abführung sind reine Zahlungen.",
  invalid_eu_b2b_service: "Die EU-B2B-Dienstleistung braucht eine manuelle EUR-Buchung ohne deutsche Umsatzsteuer: Soll Bank oder Forderung an Haben 4336 (SKR03 8336), Steuersatz und Vorsteuerabzug nicht anwendbar.",
  eu_b2b_service_customer_country_invalid: "Der Leistungsempfänger der EU-B2B-Dienstleistung muss in einem anderen EU-Mitgliedstaat ansässig sein.",
  eu_b2b_service_tax_country_mismatch: "Steuerland der EU-B2B-Dienstleistung ist das Land des Leistungsempfängers.",
  eu_b2b_service_vat_id_country_mismatch: "Die USt-IdNr. des Leistungsempfängers muss mit dem Länderkennzeichen seines Landes beginnen (Griechenland EL).",
  eu_b2b_service_reporting_scheme_mismatch: "Die EU-B2B-Dienstleistung gehört in UStVA Kz 21 und die Zusammenfassende Meldung (Meldeweg ustva-zm).",
  eu_b2b_service_legal_basis_mismatch: "Die Rechtsgrundlage der EU-B2B-Dienstleistung muss § 3a Abs. 2 UStG nennen.",
  eu_b2b_service_reversal_reference_required: "Ein negativer Erlös aus einer EU-B2B-Dienstleistung braucht den belegten Stornobezug. Ein Nullbetrag ist keine Leistung.",
  payroll_reversal_reference_required: "Ein negativer Lohnaufwand braucht den belegten Stornobezug. Ein Nullbetrag ist keine Lohnbuchung.",
  invalid_exempt_income: "Zinsen oder Miete ohne Umsatzsteuer: Geldkonto an 7100 bis 7139 (Zinsen) oder 4860 bis 4869 (Miete). Einbehaltene Steuer: 7630 oder 7633 an 7100.",
  exempt_income_legal_basis_mismatch: "Die Rechtsgrundlage passt nicht: Zinsen § 4 Nr. 8 UStG, Miete § 4 Nr. 12 UStG.",
  exempt_income_reversal_reference_required: "Ein negativer Betrag braucht den belegten Stornobezug.",
  invalid_eu_purchase_margin_scheme: "Eine EU-Eingangsrechnung mit Differenzbesteuerung braucht eine manuelle EUR-Buchung im SKR04: Soll Aufwands-, Anlage- oder Warenkonto an Haben Bank, Verbindlichkeit oder Personenkonto, ohne Umsatzsteuer und ohne Vorsteuerabzug.",
  eu_purchase_margin_scheme_supplier_country_invalid: "Der Lieferer muss in einem anderen EU-Mitgliedstaat ansässig sein.",
  eu_purchase_margin_scheme_legal_basis_mismatch: "Als Rechtsgrundlage § 25a Abs. 7 Nr. 2 UStG angeben.",
  eu_purchase_margin_scheme_reversal_reference_required: "Ein negativer Einkauf braucht den belegten Stornobezug. Ein Nullbetrag ist kein Einkauf.",
  exchange_difference_account_reserved: "4840 und 6880 sind realisierten Kursdifferenzen vorbehalten. Steuerfall nicht umsatzsteuerbar mit Unterfall realisierte Kursdifferenz wählen.",
  unexpected_tax_on_payment: "Eine reine Zahlung darf keine Steuer enthalten.",
  tax_category_rate_mismatch: "Steuerkategorie und Steuersatz widersprechen sich.",
  tax_amount_inconsistent: "Steuerbetrag, Betrag oder Buchungsrichtung widersprechen sich. Im Ursprungsablauf prüfen.",
  unexpected_tax_on_exempt_supply: "Diese Steuerkategorie erlaubt keinen Steuerbetrag.",
}
export function bookkeepingIssue(code: string) { return messages[code] ?? "Dieser Vorgang benötigt eine fachliche Prüfung anhand der Buchung und ihrer Originalnachweise." }
export function bookkeepingError(error: unknown) {
  if (error instanceof BookkeepingUiError) return error.message
  if (error instanceof BookkeepingApiError) return messages[error.code] ?? error.detail ?? (error.status === 401 ? "Die Sitzung ist abgelaufen. Bitte erneut anmelden."
    : error.status === 403 ? "Dir fehlt die Berechtigung für diesen Vorgang."
    : error.status === 404 ? "Der Vorgang ist in diesem Unternehmen nicht verfügbar."
    : [400, 422].includes(error.status) ? "Die Angaben wurden abgelehnt. Bitte Auswahl, Datum und Voraussetzungen prüfen."
    : "Die Anfrage konnte nicht bestätigt werden. Den aktuellen Stand prüfen.")
  return "Die Verbindung oder Antwort konnte nicht bestätigt werden. Bei einem Schreibauftrag zuerst den gespeicherten Stand prüfen."
}
export async function currentBookkeepingOwner(userId: string, expected?: BookkeepingOwner, signal?: AbortSignal): Promise<BookkeepingOwner> {
  signal?.throwIfAborted()
  const { data, error } = await readAuthSession(signal)
  signal?.throwIfAborted()
  const user = data?.user as { id?: string; tenantId?: string; disabled?: boolean } | undefined
  const sessionId = data?.session?.id
  if (error || !user?.id || !user.tenantId || !sessionId || user.disabled || user.id !== userId)
    throw new BookkeepingUiError("Die Anmeldung hat sich geändert oder konnte nicht geprüft werden. Bitte die Seite neu öffnen.")
  const owner = { userId: user.id, tenantId: user.tenantId, sessionId }
  if (expected && ownerKey(expected) !== ownerKey(owner)) throw new BookkeepingUiError("Konto, Unternehmen oder Sitzung gewechselt. Auswahl und Prüfbestätigung wurden verworfen.")
  return owner
}
export async function bookkeepingRequest<T>(owner: BookkeepingOwner, path: string, signal: AbortSignal, method = "GET", body?: object): Promise<T> {
  if (!path.startsWith("/v1/")) throw new BookkeepingUiError("Ungültiger Anfragepfad.")
  if (method === "GET") {
    // Read: dispatch first, confirm the owner right after it in parallel. The
    // check is never older than the read; a changed owner still rejects it.
    const read = fetch(path, { method, signal, credentials: "same-origin", mode: "same-origin", redirect: "error", cache: "no-store" }).then(async (response) => {
      if (!response.ok) {
        const data = await response.json().catch(() => null)
        throw new BookkeepingApiError(response.status, typeof data?.error === "string" ? data.error : "request_failed", errorDetail(data))
      }
      return await response.json() as T
    })
    const result = await confirmedRead(read, currentBookkeepingOwner(owner.userId, owner, signal))
    signal.throwIfAborted()
    return result
  }
  await currentBookkeepingOwner(owner.userId, owner, signal)
  const response = await apiFetch(path, { method, signal, credentials: "same-origin", mode: "same-origin", redirect: "error", cache: "no-store", ...(body ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } } : {}) })
  if (!response.ok) {
    const data = await response.json().catch(() => null)
    await currentBookkeepingOwner(owner.userId, owner, signal)
    signal.throwIfAborted()
    throw new BookkeepingApiError(response.status, typeof data?.error === "string" ? data.error : "request_failed", errorDetail(data))
  }
  const result = await response.json() as T
  await currentBookkeepingOwner(owner.userId, owner, signal)
  signal.throwIfAborted()
  return result
}

export type JournalRow = TaxFields & JournalGeneration & {
  archived?: boolean; archived_at?: string | null; can_delete?: boolean; delete_block_reason?: string | null;
  id: string; booking_date: string; tax_date: string | null; document_number: string; notes: string; rationale?: string; currency: string;
  amount: number; amount_eur: string; tax_amount: number; tax_amount_eur: string;
  lifecycle: "draft" | "posted" | "reversed"; origin: string;
  created_at: string; updated_at: string; posted_at: string | null; reversal_of: string | null; reversed_by: string | null;
  effective_tax_category?: string | null; capital_classification_id?: string | null;
  debit_account: BookkeepingAccount | null; credit_account: BookkeepingAccount | null; contact: { id: string; name: string } | null;
  sources: BookkeepingSource[]; documents: BookkeepingDocumentRef[];
}
export type JournalDetail = JournalRow & { history: { id: string; action: string; actor: string; created_at: string; reason: string }[]; issues: { code: string; message: string }[]; reversal_draft_id?: string | null }
export type JournalList = { items: JournalRow[]; total: number; page: number; page_size: number; years: number[] }
export type PostingPreview = { ids: string[]; fingerprint: string; can_post: boolean; items: JournalRow[]; blocking_issues: { id: string; code: string; message: string }[]; warning_issues: { id: string; code: string; message: string }[] }
export type PostingIntent = { ids: string[]; expected_fingerprint: string; idempotency_key: string; items: JournalRow[] }
export type PostingResult = { ids: string[]; posted: true; replayed: boolean }
export const lifecycleLabels = { draft: "Entwurf", posted: "Festgeschrieben", reversed: "Storniert" }
export const originLabels: Record<string, string> = { manual: "Manuell", invoice: "Rechnung", payment: "Zahlung", asset: "Anlage", import: "Import", correction: "Korrektur", other: "Sonstige" }
export const accountText = (account: BookkeepingAccount | null) => account ? `${account.number} ${account.name}` : "Nicht angegeben"
export const sameIds = (a: string[], b: string[]) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && new Set(a).size === a.length && [...a].sort().every((id, index) => id === [...b].sort()[index])
export function validJournal(row: JournalRow | null): row is JournalRow {
  return !!row && validJournalGeneration(row) && validTaxFields(row) && bookkeepingId(row.id) && Number.isSafeInteger(row.amount) && Number.isSafeInteger(row.tax_amount) && Object.hasOwn(lifecycleLabels, row.lifecycle) && Array.isArray(row.sources) && Array.isArray(row.documents)
}
export async function readJournal(owner: BookkeepingOwner, id: string, signal: AbortSignal) {
  if (!bookkeepingId(id)) throw new BookkeepingUiError("Ungültige Buchungsreferenz.")
  const result = await bookkeepingRequest<JournalDetail>(owner, `/v1/bookings/journal/${encodeURIComponent(id)}`, signal)
  if (!validJournal(result) || result.id !== id || !Array.isArray(result.history) || !Array.isArray(result.issues)) throw new BookkeepingUiError("Die konkrete Journalbuchung konnte nicht bestätigt werden.")
  return result
}
export const postingStorageKey = (owner: BookkeepingOwner) => `va:bookkeeping:posting:${ownerKey(owner)}`
export function pendingPosting(owner: BookkeepingOwner): PostingIntent | null {
  const raw = sessionStorage.getItem(postingStorageKey(owner))
  if (!raw) return null
  const result = JSON.parse(raw) as PostingIntent
  if (!Array.isArray(result.ids) || result.ids.length < 1 || result.ids.length > 100 || !result.ids.every(bookkeepingId) || !bookkeepingId(result.idempotency_key) || !/^[a-f0-9]{64}$/i.test(result.expected_fingerprint) || !Array.isArray(result.items) || !result.items.every(validJournal) || !sameIds(result.ids, result.items.map((item) => item.id))) throw new BookkeepingUiError("Der offene Festschreibungsauftrag ist nicht lesbar. Nicht erneut schreiben; den Auftrag fachlich klären.")
  return result
}
export function storePosting(owner: BookkeepingOwner, intent: PostingIntent | null) {
  const key = postingStorageKey(owner)
  if (intent) sessionStorage.setItem(key, JSON.stringify(intent)); else sessionStorage.removeItem(key)
}
export async function confirmPosting(owner: BookkeepingOwner, intent: PostingIntent, signal: AbortSignal) {
  const result = await bookkeepingRequest<PostingResult | null>(owner, `/v1/bookings/posting/${encodeURIComponent(intent.idempotency_key)}`, signal)
  if (result?.posted !== true || !sameIds(result.ids, intent.ids)) throw new BookkeepingUiError("Noch kein bestätigter Abschluss. Der ursprüngliche Auftrag kann noch laufen. Erneut prüfen oder ausschließlich denselben idempotenten Auftrag fortsetzen.")
  const rows = await Promise.all(intent.ids.map((id) => readJournal(owner, id, signal)))
  for (const row of rows) {
    const before = intent.items.find((item) => item.id === row.id)
    if (!before || row.lifecycle !== "posted" || !row.posted_at || row.amount !== before.amount || row.tax_amount !== before.tax_amount || row.currency !== before.currency || row.booking_date !== before.booking_date || row.tax_date !== before.tax_date || row.document_number !== before.document_number || row.notes !== before.notes || row.debit_account?.id !== before.debit_account?.id || row.credit_account?.id !== before.credit_account?.id || !sameTaxFields(row, before) || row.effective_tax_category !== before.effective_tax_category || row.capital_classification_id !== before.capital_classification_id || row.contact?.id !== before.contact?.id || !sameIds(row.sources.map((item) => `${item.kind}:${item.id}`), before.sources.map((item) => `${item.kind}:${item.id}`)) || row.reversal_of !== before.reversal_of || !sameIds(row.documents.map((item) => item.id), before.documents.map((item) => item.id)))
      throw new BookkeepingUiError("Das Journal bestätigt den Auftrag nicht vollständig. Nicht erneut festschreiben; die konkreten Buchungen prüfen.")
  }
  await currentBookkeepingOwner(owner.userId, owner, signal)
  storePosting(owner, null)
  return rows
}
