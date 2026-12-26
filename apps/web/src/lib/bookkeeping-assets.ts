import {
  BookkeepingApiError, bookkeepingError, bookkeepingRequest,
  type BookkeepingAccount, type BookkeepingDocumentRef, type BookkeepingOwner,
  type BookkeepingSource, type JournalGeneration, protectedJournalDraft, validJournalGeneration,
} from "@/lib/bookkeeping-api"

export type AssetMethod = "linear" | "declining" | "gwg"
export const assetMethodLabels: Record<AssetMethod, string> = {
  linear: "Linear", declining: "Degressiv", gwg: "GWG-Sofortabschreibung",
}
export const assetStatusLabels = { active: "Aktiv", depreciated: "Vollständig abgeschrieben", disposed: "Abgegangen" }
export type AssetCategory = { id: string; code: string; name: string; useful_life_years: number | null; depreciation_method: string; notes: string }
export type Asset = {
  archived?: boolean; archived_at?: string | null; can_delete?: boolean; delete_block_reason?: string | null;
  id: string; inventory_number: string; name: string; category_id: string | null;
  acquired_at: string; cost: number; cost_eur: string; method: AssetMethod;
  useful_life_years: number | null; parent_id: string | null; booking_id: string | null;
  /** Further bookings of the same purchase, e.g. shipping. */
  extra_booking_ids?: string[];
  notes: string; fixed_asset_coa_id: string | null; depreciation_coa_id: string | null;
  declining_rate_pct: number | null; plan_version: number; schedule_status: "frozen" | "review_required";
}
export type AssetScheduleRow = JournalGeneration & {
  year: number; amount: number; amount_eur: string; book_value_start: number;
  book_value_start_eur: string; book_value_end: number; book_value_end_eur: string;
  posted?: boolean; pending?: boolean; booking_id?: string | null;
}
export type AssetDisposal = JournalGeneration & {
  posted?: boolean; pending?: boolean; planned_book_value_after?: number;
  id: string; asset_id: string; disposed_at: string; kind: "scrapping" | "invoiced-sale";
  reason: string; document_id: string; residual_coa_id: string; sale_invoice_id: string | null;
  sale_revenue_booking_id: string | null; depreciation_amount: number; residual_book_value: number;
  book_value_after: number | null; depreciation_booking_id: string | null; residual_booking_id: string | null;
}
export type AssetDetail = Asset & {
  schedule: AssetScheduleRow[]; children: { id: string; inventory_number: string; name: string }[];
  disposal: AssetDisposal | null; documents: BookkeepingDocumentRef[];
  fixed_asset_account: BookkeepingAccount | null; depreciation_account: BookkeepingAccount | null;
}
export type AssetRegisterRow = Asset & {
  acquisition_pending?: boolean; disposal_pending?: boolean; pending_journal_depreciation_years?: number[];
  category_name: string | null; asset_status: keyof typeof assetStatusLabels;
  planned_depreciation: number | null; posted_depreciation: number;
  book_value: number | null; book_value_start: number | null;
  reconciliation_status: "reconciled" | "review_required"; pending_depreciation_years: number[];
  disposed_at: string | null; documents: BookkeepingDocumentRef[];
  fixed_asset_account: BookkeepingAccount | null; depreciation_account: BookkeepingAccount | null;
}
export type AssetRegister = {
  items: AssetRegisterRow[]; total: number; page: number; page_size: number;
  year: number; years: number[]; issues: { code: string; message: string }[];
}
export type AssetAcquisition = JournalGeneration & {
  pending?: boolean;
  id: string; booking_date: string; amount: number; amount_eur: string; currency: string;
  document_number: string; notes: string; fixed_asset_account: BookkeepingAccount;
  depreciation_account: BookkeepingAccount; allowed_methods: AssetMethod[]; documents: BookkeepingDocumentRef[];
}
export type AssetAcquisitions = { items: AssetAcquisition[]; total: number; page: number; page_size: number }
export type AssetCreateInput = {
  name: string; category_id?: string; acquired_at: string; cost_eur: string;
  method: AssetMethod; useful_life_years?: string; declining_rate_pct?: string;
  booking_id: string; fixed_asset_coa_id: string; depreciation_coa_id: string;
  movable_asset: boolean; independently_usable: boolean; notes: string;
  /** Further bookings of the same purchase, e.g. shipping. */
  extra_booking_ids?: string[];
}
export type AssetPreview = { fingerprint: string; schedule: AssetScheduleRow[] }
export type PendingAssetWrite =
  | { kind: "create"; request: AssetCreateInput & { expected_fingerprint: string }; cost: number; schedule: AssetScheduleRow[]; assetId?: string }
  | { kind: "metadata"; assetId: string; name: string; notes: string }
  | { kind: "depreciation"; assetId: string; row: AssetScheduleRow; fixedId: string; expenseId: string; bookingId?: string; journalGroupId?: string; journalDraftVersion?: string | null }

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export function assetPath(id: string) {
  if (!uuid.test(id)) throw new AssetUiError("Ungültige Anlagenreferenz.")
  return `/v1/assets/${encodeURIComponent(id)}`
}
export function accountLabel(account: BookkeepingAccount | null) {
  return account ? `${account.number} ${account.name}` : "Konto nicht bestätigt"
}
export function assetOwnerKey(owner: BookkeepingOwner) {
  return JSON.stringify([owner.userId, owner.tenantId, owner.sessionId])
}
// The API names the entry and both amounts, which no fixed text can.
const explained = new Set(["asset_acquisition_mismatch", "asset_gwg_limit"])
// This class contains only locally authored messages, never server text.
export class AssetUiError extends Error {}
const assetErrors: Record<string, string> = {
  asset_preview_changed: "Die Anschaffung oder Prüfgrundlage hat sich geändert. Anschaffung neu auswählen und Vorschau erneut prüfen.",
  asset_acquisition_already_linked: "Diese Anschaffung ist bereits einer Anlage zugeordnet. Den bestehenden Datensatz im Anlagenverzeichnis prüfen.",
  asset_acquisition_required: "Eine passende bestätigte Anschaffungsbuchung oder ein geschützter Anschaffungsentwurf ist erforderlich.",
  asset_acquisition_evidence_required: "Zur Anschaffung fehlt ein bestätigtes Original. Bitte den Beleg und seine Herkunft prüfen.",
  asset_acquisition_mismatch: "Die Anschaffung passt nicht mehr zu Datum, Wert oder Anlagenkonto. Bitte neu auswählen.",
  asset_gwg_limit: "Mehr als 800 € netto sind kein geringwertiges Wirtschaftsgut (§ 6 Abs. 2 EStG). Buche den Kauf auf 500 und schreibe ihn über die Nutzungsdauer ab.",
  asset_accounts_invalid: "Die Konten passen nicht zur gewählten Abschreibungsmethode.",
  asset_category_invalid: "Diese Kategorie ist nicht mehr verfügbar. Bitte neu auswählen.",
  asset_eligibility_required: "Bitte die bewegliche Anlage und bei GWG die selbstständige Nutzbarkeit ausdrücklich bestätigen.",
  asset_depreciation_unsupported: "Methode, Datum, Nutzungsdauer oder degressiver Satz sind in dieser Kombination nicht unterstützt.",
  asset_plan_review_required: "Für diese Anlage fehlt ein gesicherter Abschreibungsplan. Vor weiteren Buchungen ist eine fachliche Prüfung nötig.",
  asset_journal_reconciliation_required: "Anlagenplan und Journal stimmen nicht überein. Die Differenz muss vor einer weiteren AfA geklärt werden.",
  asset_prior_depreciation_missing: "Zuerst die noch fehlende AfA der Vorjahre buchen.",
  asset_already_disposed: "Die Anlage ist bereits abgegangen. Weitere Jahres-AfA ist gesperrt.",
  asset_financial_history_immutable: "Anschaffung und Abschreibungsverlauf sind unveränderbar. Bearbeitbar sind nur Name und Notiz.",
  asset_history_retained: "Anlagenhistorie bleibt erhalten. Löschen ist nicht möglich.",
  period_locked: "Die Buchungsperiode ist gesperrt. Es wurde keine neue Buchung bestätigt.",
}
export function assetError(error: unknown) {
  if (error instanceof AssetUiError) return error.message
  if (error instanceof BookkeepingApiError && error.detail && explained.has(error.code)) return error.detail
  return error instanceof BookkeepingApiError ? assetErrors[error.code] ?? bookkeepingError(error) : bookkeepingError(error)
}
export function assetIssue(code: string) {
  const registerIssues: Record<string, string> = {
    asset_review_required: "Kauf oder Abschreibungen einer Anlage passen noch nicht zu ihrem Plan. Öffne die Anlage und buche fehlende Abschreibungen.",
    asset_negative_book_value: "Ein negativer Buchwert erfordert eine fachliche Korrektur der Anlagenwerte und Ursprungsbuchungen.",
    asset_disposal_review_required: "Belegten Abgang und Restbuchwertausbuchung anhand der Originale abstimmen.",
    asset_gl_difference: "Auf den Anlagekonten steht ein anderer Betrag als im Anlagenverzeichnis. Lege fehlende Anlagen an. Ist etwas falsch gebucht, storniere die Buchung und buche sie richtig.",
  }
  return assetErrors[code] ?? registerIssues[code] ?? "Der Server meldet eine ungeklärte Anlagenabstimmung. Bitte Bestand und zugehörige Journalbuchungen prüfen."
}
// Only documented, definitive write rejections release a pending intent.
// A 5xx, auth/session error, arbitrary 409 or a failed readback never does.
export function assetWriteRejected(error: unknown) {
  return error instanceof BookkeepingApiError && [400, 403, 404, 409, 422].includes(error.status) &&
    (Object.hasOwn(assetErrors, error.code) || ["bad_request", "forbidden", "not_found", "unprocessable"].includes(error.code))
}
export function validAssetPreview(value: AssetPreview | null): value is AssetPreview {
  return !!value && /^[a-f0-9]{64}$/i.test(value.fingerprint) && validSchedule(value.schedule) && value.schedule.length > 0
}
function validSchedule(rows: AssetScheduleRow[]) {
  return Array.isArray(rows) && rows.every((row) => row &&
    Number.isInteger(row.year) && Number.isSafeInteger(row.amount) && row.amount >= 0 &&
    Number.isSafeInteger(row.book_value_start) && row.book_value_start >= 0 &&
    Number.isSafeInteger(row.book_value_end) && row.book_value_end >= 0) &&
    new Set(rows.map((row) => row.year)).size === rows.length
}
function sameSchedule(expected: AssetScheduleRow[], actual: AssetScheduleRow[]) {
  return validSchedule(expected) && validSchedule(actual) && expected.length === actual.length && expected.every((row) => {
    const found = actual.find((item) => item.year === row.year)
    return found?.amount === row.amount && found.book_value_start === row.book_value_start && found.book_value_end === row.book_value_end
  })
}
export async function readAsset(owner: BookkeepingOwner, id: string, signal: AbortSignal) {
  const data = await bookkeepingRequest<AssetDetail>(owner, assetPath(id), signal)
  if (data?.id !== id || !validSchedule(data.schedule) || !Array.isArray(data.documents))
    throw new AssetUiError("Die Anlage konnte nicht eindeutig zurückgelesen werden.")
  return data
}
export async function verifyAssetCreate(owner: BookkeepingOwner, intent: Extract<PendingAssetWrite, { kind: "create" }>, signal: AbortSignal) {
  let id = intent.assetId
  if (!id) {
    // The compatible assets endpoint is an unpaginated {assets: AssetDto[]}.
    // Eligible acquisitions no longer contain successfully linked bookings.
    const list = await bookkeepingRequest<{ assets: Asset[] }>(owner, "/v1/assets", signal)
    if (!Array.isArray(list.assets)) throw new AssetUiError("Das Anlagenverzeichnis konnte nicht geprüft werden.")
    const matches = list.assets.filter((asset) => asset.booking_id === intent.request.booking_id)
    if (matches.length !== 1) throw new AssetUiError("Noch keine eindeutig passende Anlage bestätigt. Der erste Auftrag kann noch laufen. Nur erneut prüfen, nicht erneut anlegen.")
    id = matches[0].id
  }
  if (!id) throw new AssetUiError("Die Anlage konnte nicht eindeutig zugeordnet werden.")
  const asset = await readAsset(owner, id, signal)
  const request = intent.request
  if (asset.booking_id !== request.booking_id || JSON.stringify([...(asset.extra_booking_ids ?? [])].sort()) !== JSON.stringify([...(request.extra_booking_ids ?? [])].sort()) || asset.name !== request.name.trim() || asset.notes !== request.notes ||
      asset.category_id !== (request.category_id ?? null) || asset.acquired_at !== request.acquired_at || asset.cost !== intent.cost ||
      asset.method !== request.method || asset.useful_life_years !== (request.useful_life_years === undefined ? null : Number(request.useful_life_years)) ||
      asset.fixed_asset_coa_id !== request.fixed_asset_coa_id || asset.depreciation_coa_id !== request.depreciation_coa_id ||
      (request.method === "declining" && asset.declining_rate_pct !== Number(request.declining_rate_pct)) ||
      asset.schedule_status !== "frozen" || !asset.inventory_number || !sameSchedule(intent.schedule, asset.schedule))
    throw new AssetUiError("Die zurückgelesene Anlage stimmt nicht vollständig mit dem Auftrag und der Vorschau überein. Nicht erneut anlegen; den bestehenden Datensatz prüfen.")
  return asset
}
export async function verifyAssetMetadata(owner: BookkeepingOwner, intent: Extract<PendingAssetWrite, { kind: "metadata" }>, signal: AbortSignal) {
  const asset = await readAsset(owner, intent.assetId, signal)
  // The service trims names, but preserves notes byte-for-byte.
  if (asset.name !== intent.name.trim() || asset.notes !== intent.notes)
    throw new AssetUiError("Name und Notiz sind noch nicht wie beauftragt bestätigt. Nur erneut prüfen; ein früherer Auftrag kann noch laufen.")
  return asset
}
export async function verifyAssetDepreciation(owner: BookkeepingOwner, intent: Extract<PendingAssetWrite, { kind: "depreciation" }>, signal: AbortSignal) {
  const asset = await readAsset(owner, intent.assetId, signal)
  const row = asset.schedule.find((item) => item.year === intent.row.year)
  const pending = row?.pending === true && row.posted === false && row.journal_draft_version === "period-lock-v1" &&
    typeof row.journal_group_id === "string" && uuid.test(row.journal_group_id)
  if (!row || !validJournalGeneration(row) || (!pending && row.posted !== true) || (row.posted && row.pending) || !row.booking_id || !uuid.test(row.booking_id) ||
      (intent.bookingId && row.booking_id !== intent.bookingId) ||
      (intent.journalGroupId !== undefined && row.journal_group_id !== intent.journalGroupId) ||
      (intent.journalDraftVersion !== undefined && row.journal_draft_version !== intent.journalDraftVersion) || !sameSchedule([intent.row], [row]) ||
      asset.fixed_asset_coa_id !== intent.fixedId || asset.depreciation_coa_id !== intent.expenseId)
    throw new AssetUiError("Die AfA für dieses Jahr ist noch nicht eindeutig bestätigt. Nur den Stand erneut prüfen, nicht erneut buchen.")
  const journal = await bookkeepingRequest<JournalGeneration & {
    id: string; booking_date: string; tax_date: string; amount: number; currency: string; tax_amount: number;
    lifecycle: string; posted_at: string | null; posting_kind: string; debit_account: BookkeepingAccount | null;
    credit_account: BookkeepingAccount | null; sources: BookkeepingSource[]; reversed_by: string | null;
  }>(owner, `/v1/bookings/journal/${encodeURIComponent(row.booking_id)}`, signal)
  if (journal.id !== row.booking_id || journal.booking_date !== `${row.year}-12-31` || journal.tax_date !== `${row.year}-12-31` ||
      journal.amount !== row.amount || journal.currency !== "EUR" || journal.tax_amount !== 0 || !validJournalGeneration(journal) ||
      (pending ? !protectedJournalDraft(journal) : journal.lifecycle !== "posted" || (journal.journal_draft_version != null && !journal.posted_at)) ||
      (row.journal_draft_version ?? null) !== (journal.journal_draft_version ?? null) ||
      (row.journal_group_id ?? null) !== (journal.journal_group_id ?? null) ||
      journal.posting_kind !== "asset-depreciation" || journal.reversed_by || journal.debit_account?.id !== intent.expenseId ||
      journal.credit_account?.id !== intent.fixedId || !Array.isArray(journal.sources) || !journal.sources.some((source) => source.kind === "asset" && source.id === asset.id))
    throw new AssetUiError("Die konkrete Journalzeile bestätigt die AfA nicht vollständig. Die Anlagenabstimmung bleibt offen.")
  return asset
}

export const ASSET_STORAGE_EVENT = "bookkeeping-asset-write"
export function assetStorageKey(owner: BookkeepingOwner, scope: string) {
  return `vibeaccounting:asset-write:v1:${assetOwnerKey(owner)}:${scope}`
}
export function assetStorageSnapshot(key: string) {
  try { return sessionStorage.getItem(key) } catch { return "unavailable" }
}
export function parseAssetIntent(raw: string | null): PendingAssetWrite | null {
  if (raw === null) return null
  const value = JSON.parse(raw) as PendingAssetWrite
  if (!value || !["create", "metadata", "depreciation"].includes(value.kind)) throw new AssetUiError("invalid")
  if (value.kind === "create") {
    if (!value.request || !uuid.test(value.request.booking_id) || !validAssetPreview({ fingerprint: value.request.expected_fingerprint, schedule: value.schedule }) || !Number.isSafeInteger(value.cost)) throw new AssetUiError("invalid")
  } else if (!uuid.test(value.assetId)) throw new AssetUiError("invalid")
  else if (value.kind === "metadata" && (typeof value.name !== "string" || typeof value.notes !== "string")) throw new AssetUiError("invalid")
  else if (value.kind === "depreciation" && (!validSchedule([value.row]) || !uuid.test(value.fixedId) || !uuid.test(value.expenseId) ||
    (value.bookingId !== undefined && !uuid.test(value.bookingId)) ||
    (value.journalGroupId !== undefined && !uuid.test(value.journalGroupId)) ||
    (value.journalDraftVersion !== undefined && value.journalDraftVersion !== null && value.journalDraftVersion !== "period-lock-v1"))) throw new AssetUiError("invalid")
  return value
}
export function storeAssetIntent(key: string, intent: PendingAssetWrite | null) {
  try {
    if (intent) sessionStorage.setItem(key, JSON.stringify(intent))
    else sessionStorage.removeItem(key)
    if (sessionStorage.getItem(key) !== (intent ? JSON.stringify(intent) : null)) throw new AssetUiError("storage")
    window.dispatchEvent(new Event(ASSET_STORAGE_EVENT))
  } catch { throw new AssetUiError("Der ungeklärte Auftrag kann nicht sicher in dieser Sitzung gespeichert werden. Es wird kein weiterer Schreibauftrag gesendet.") }
}
