import { bookkeepingId, bookkeepingRequest, BookkeepingUiError, currentBookkeepingOwner, ownerKey, readJournal, sameIds, validJournal, type BookkeepingOwner, type JournalRow } from "./bookkeeping-api"
import { parsePeriod, PERIOD_RE, type Period } from "./periods"
import { sameTaxFields } from "./tax-model"

export type LockIssue = { id: string; code: string; message: string }
export type LockPreview = { version: "period-lock-v1"; period: string; period_state: Period; fingerprint: string; ids: string[]; can_lock: boolean; items: JournalRow[]; blocking_issues: LockIssue[]; warning_issues: LockIssue[]; unlock_mode: "additions_only" }
export type LockIntent = { owner: BookkeepingOwner; period: string; payload: { version: "period-lock-v1"; expected_fingerprint: string; idempotency_key: string; note: string }; ids: string[]; items: JournalRow[] }
export type LockResult = { version: "period-lock-v1"; period: string; ids: string[]; committed: true; replayed: boolean; locked: boolean; period_state: Period; unlock_mode: "additions_only" }
const invalid = () => new BookkeepingUiError("Der Periodenauftrag konnte nicht vollständig bestätigt werden. Nicht mit einem neuen Schlüssel wiederholen.")
export const lockStorageKey = (owner: BookkeepingOwner) => `va:period-lock:${ownerKey(owner)}`
function validItems(ids: string[], items: JournalRow[]) {
  // The server expands the month to complete economic groups and reversal
  // originals. Those dependencies may have neither date in the target month.
  return Array.isArray(ids) && ids.every(bookkeepingId) && Array.isArray(items) && items.every((item) => validJournal(item) && item.lifecycle === "draft" && /^\d{4}-\d{2}-\d{2}$/.test(item.booking_date) && (item.tax_date === null || /^\d{4}-\d{2}-\d{2}$/.test(item.tax_date))) && sameIds(ids, items.map((item) => item.id))
}
export function pendingLock(owner: BookkeepingOwner): LockIntent | null {
  const raw = sessionStorage.getItem(lockStorageKey(owner))
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as LockIntent
    if (!value || ownerKey(value.owner) !== ownerKey(owner) || !PERIOD_RE.test(value.period) || value.payload?.version !== "period-lock-v1" || !/^[a-f0-9]{64}$/.test(value.payload.expected_fingerprint) || !bookkeepingId(value.payload.idempotency_key) || typeof value.payload.note !== "string" || value.payload.note.length > 500 || !validItems(value.ids, value.items)) throw invalid()
    return value
  } catch { throw invalid() }
}
export function persistLock(owner: BookkeepingOwner, intent: LockIntent) {
  const old = pendingLock(owner)
  if (old && JSON.stringify(old) !== JSON.stringify(intent)) throw invalid()
  const raw = JSON.stringify(intent)
  sessionStorage.setItem(lockStorageKey(owner), raw)
  if (sessionStorage.getItem(lockStorageKey(owner)) !== raw) throw invalid()
}
export function clearLock(owner: BookkeepingOwner, intent: LockIntent) {
  if (sessionStorage.getItem(lockStorageKey(owner)) !== JSON.stringify(intent)) throw invalid()
  sessionStorage.removeItem(lockStorageKey(owner))
}
export async function lockPreview(owner: BookkeepingOwner, period: string, signal: AbortSignal) {
  const data = await bookkeepingRequest<LockPreview>(owner, `/v1/periods/${encodeURIComponent(period)}/lock-preview`, signal)
  if (!data || data.version !== "period-lock-v1" || data.period !== period || data.unlock_mode !== "additions_only" || !/^[a-f0-9]{64}$/.test(data.fingerprint) || typeof data.can_lock !== "boolean" || !validItems(data.ids, data.items) || ![data.blocking_issues, data.warning_issues].every((issues) => Array.isArray(issues) && issues.every((issue) => issue && typeof issue.id === "string" && typeof issue.code === "string"))) throw invalid()
  if (parsePeriod(data.period_state).period !== period) throw invalid()
  return data
}
function validateResult(result: LockResult | null, intent: LockIntent) {
  if (!result || result.version !== intent.payload.version || result.period !== intent.period || result.committed !== true || typeof result.replayed !== "boolean" || typeof result.locked !== "boolean" || result.unlock_mode !== "additions_only" || !sameIds(result.ids, intent.ids) || parsePeriod(result.period_state).period !== intent.period || result.period_state.locked !== result.locked) throw invalid()
  return result
}
export async function confirmLock(owner: BookkeepingOwner, intent: LockIntent, signal: AbortSignal) {
  const path = `/v1/periods/${encodeURIComponent(intent.period)}/lock-commands/${encodeURIComponent(intent.payload.idempotency_key)}`
  validateResult(await bookkeepingRequest<LockResult | null>(owner, path, signal), intent)
  // Bound concurrency, not the selection size: every ID is read, including selections over 100.
  for (let offset = 0; offset < intent.items.length; offset += 10) {
    await Promise.all(intent.items.slice(offset, offset + 10).map(async (before) => {
      const row = await readJournal(owner, before.id, signal)
      if ((row.journal_draft_version ?? null) !== (before.journal_draft_version ?? null) || (row.journal_group_id ?? null) !== (before.journal_group_id ?? null)) throw invalid()
      if (!["posted", "reversed"].includes(row.lifecycle) || !row.posted_at || row.amount !== before.amount || row.tax_amount !== before.tax_amount || row.amount_eur !== before.amount_eur || row.tax_amount_eur !== before.tax_amount_eur || row.currency !== before.currency || row.booking_date !== before.booking_date || row.tax_date !== before.tax_date || row.document_number !== before.document_number || row.notes !== before.notes || row.debit_account?.id !== before.debit_account?.id || row.credit_account?.id !== before.credit_account?.id || row.contact?.id !== before.contact?.id || !sameTaxFields(row, before) || row.effective_tax_category !== before.effective_tax_category || row.capital_classification_id !== before.capital_classification_id || row.reversal_of !== before.reversal_of || !sameIds(row.sources.map((item) => `${item.kind}:${item.id}`), before.sources.map((item) => `${item.kind}:${item.id}`)) || !sameIds(row.documents.map((item) => item.id), before.documents.map((item) => item.id))) throw invalid()
    }))
  }
  // Read CURRENT lock state again, not the historical commit's claim.
  const result = validateResult(await bookkeepingRequest<LockResult | null>(owner, path, signal), intent)
  await currentBookkeepingOwner(owner.userId, owner, signal)
  clearLock(owner, intent)
  return result
}
export async function commitLock(owner: BookkeepingOwner, intent: LockIntent, signal: AbortSignal) {
  await currentBookkeepingOwner(owner.userId, owner, signal)
  persistLock(owner, intent)
  return bookkeepingRequest<LockResult>(owner, `/v1/periods/${encodeURIComponent(intent.period)}/lock-commit`, signal, "POST", intent.payload)
}
