import { bookkeepingId, bookkeepingRequest, BookkeepingUiError, currentBookkeepingOwner, ownerKey, sameIds, validJournal, type BookkeepingOwner, type JournalRow, type RelatedIssue } from "./bookkeeping-api"
import { parsePeriod, PERIOD_RE, type Period } from "./periods"

export type LockIssue = RelatedIssue & { id: string }
export type LockPreview = { version: "period-lock-v1"; period: string; period_state: Period; fingerprint: string; ids: string[]; can_lock: boolean; items: JournalRow[]; blocking_issues: LockIssue[]; warning_issues: LockIssue[]; unlock_mode: "additions_only" }
export type LockIntent = { owner: BookkeepingOwner; period: string; payload: { version: "period-lock-v1"; expected_fingerprint: string; idempotency_key: string; note: string }; ids: string[]; items: JournalRow[] }
export type LockResult = { version: "period-lock-v1"; period: string; ids: string[]; committed: true; replayed: boolean; locked: boolean; period_state: Period; unlock_mode: "additions_only" }
const invalid = () => new BookkeepingUiError("Die Monatssperre konnte nicht vollständig bestätigt werden. Nicht mit einem neuen Schlüssel wiederholen.")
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
/** The server locks and posts in one transaction and reports the result; the bookings are not read one by one. */
async function settled(owner: BookkeepingOwner, intent: LockIntent, answer: LockResult | null, signal: AbortSignal) {
  const result = validateResult(answer, intent)
  await currentBookkeepingOwner(owner.userId, owner, signal)
  clearLock(owner, intent)
  return result
}
/** Looks up the command by its key, for example after a lost answer. */
export async function confirmLock(owner: BookkeepingOwner, intent: LockIntent, signal: AbortSignal) {
  const path = `/v1/periods/${encodeURIComponent(intent.period)}/lock-commands/${encodeURIComponent(intent.payload.idempotency_key)}`
  return settled(owner, intent, await bookkeepingRequest<LockResult | null>(owner, path, signal), signal)
}
export async function commitLock(owner: BookkeepingOwner, intent: LockIntent, signal: AbortSignal) {
  await currentBookkeepingOwner(owner.userId, owner, signal)
  persistLock(owner, intent)
  return settled(owner, intent, await bookkeepingRequest<LockResult>(owner, `/v1/periods/${encodeURIComponent(intent.period)}/lock-commit`, signal, "POST", intent.payload), signal)
}
