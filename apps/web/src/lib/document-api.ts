import {apiFetch} from "./changes"
import { claim, inOrder, underWay } from "@/lib/in-order"
import { readAuthSession } from "@/lib/sign-in"
import { confirmedRead } from "@/lib/session-check"
import { validTaxFields } from "@/lib/tax-model"
import { documentAmountCents, documentAmountWire, documentDeleteBlockReason, documentDeletionReason, documentFileIssue, isDocumentCurrency, isDocumentDate, isDocumentId, MAX_COUNTERPARTY_LENGTH, parseDocumentAmount, type DocumentBooking, type DocumentFields, type DocumentRecord } from "@/lib/documents"

export type DocumentOwner = { userId: string; tenantId: string; sessionId?: string }
export type DocumentWrite = {
  type: "create" | "update" | "link"
  owner: DocumentOwner
  documentId?: string
  bookingId?: string
  date: string
  info: string
  filename: string
  bytes: number
  hash: string | null
  previousIds: string[]
  /** Gesendete strukturierte Angaben. Nur gesetzte Schlüssel werden bestätigt; Betrag in Cent. */
  fields?: { counterparty?: string; amount_cents?: number | null; currency?: string | null }
}
const MAX_ORIGINAL_BYTES = 25 * 1024 * 1024
class DocumentApiError extends Error {
  constructor(public status: number, public code: string, deletionReason?: string, serverMessage?: string) {
    super(status === 401 ? "Deine Sitzung ist abgelaufen. Bitte erneut anmelden."
      : status === 403 ? "Dir fehlt die Berechtigung für diesen Vorgang."
      : status === 404 ? "Der Beleg oder der gewählte Vorgang ist nicht mehr verfügbar."
      : status === 413 ? "Die Datei oder das Speicherplatz-Kontingent ist zu groß. Bitte die Dateigröße und den verfügbaren Speicher prüfen."
      : code === "document_in_use" ? "Eine Buchung, ein Umsatz oder eine Rechnung verwendet diesen Beleg inzwischen. Er lässt sich nicht löschen."
      : code === "document_bank_source" ? "Das ist der Nachweis eines Bankimports und bleibt erhalten."
      : code === "document_protected" ? "Ein anderer Vorgang verwendet diesen Beleg noch. Er bleibt erhalten."
      : deletionReason ? documentDeletionReason(deletionReason)
      : (code === "ambiguous_number_range" || code === "invalid_number_range") && serverMessage ? serverMessage
      : code === "document_number_conflict" ? "Diese Belegnummer ist schon vergeben. Bitte den Stand neu laden und erneut hochladen."
      : code === "document_locked" ? "Belegnummer, Belegdatum und Originaldatei bleiben nach dem Speichern unverändert."
      : code === "document_amount_invalid" ? "Der Betrag wurde abgelehnt. Bitte so eingeben: 1.234,56."
      : code === "document_currency_invalid" ? "Die Währung wurde abgelehnt. Bitte eine Währung aus der Liste wählen."
      : code === "document_currency_required" ? "Zum Betrag fehlt die Währung."
      : code === "document_counterparty_invalid" ? `Die Gegenpartei darf höchstens ${MAX_COUNTERPARTY_LENGTH} Zeichen lang sein.`
      : code === "document_integrity_failed" || code === "document_original_missing" ? "Die Originaldatei fehlt oder stimmt nicht mit dem gespeicherten Beleg überein."
      : status === 409 ? "Der Vorgang wurde nicht übernommen. Bitte den aktuellen Stand prüfen."
      : status === 400 || status === 422 ? "Die Angaben oder der Dateiinhalt wurden abgelehnt. Bitte Datum und Dateiformat prüfen."
      : "Die Anfrage ist fehlgeschlagen. Bitte erneut versuchen.")
  }
}
/** Feld, das eine abgelehnte Eingabe betrifft, damit der Fehler am Feld stehen kann. */
export function documentErrorField(error: unknown): "counterparty" | "amount" | "currency" | null {
  if (!(error instanceof DocumentApiError)) return null
  return error.code === "document_counterparty_invalid" ? "counterparty"
    : error.code === "document_amount_invalid" ? "amount"
    : error.code === "document_currency_invalid" || error.code === "document_currency_required" ? "currency" : null
}
export function documentError(error: unknown): string {
  return error instanceof Error && error.name === "Error" ? error.message : "Die Verbindung wurde unterbrochen. Bitte den gespeicherten Stand prüfen."
}
async function request<T>(path: string, signal: AbortSignal, method = "GET", body?: FormData | object): Promise<T> {
  const response = await apiFetch(path, {
    method, credentials: "same-origin", mode: "same-origin", redirect: "error", cache: "no-store", signal,
    ...(body instanceof FormData ? { body } : body ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } } : {}),
  })
  if (!response.ok) {
    const details = await response.json().catch(() => ({}))
    throw new DocumentApiError(response.status, typeof details?.error === "string" ? details.error : "request_failed",
      method === "DELETE" ? typeof details?.delete_block_reason === "string" ? details.delete_block_reason : "document_referenced" : undefined,
      typeof details?.message === "string" ? details.message : undefined)
  }
  return response.json() as Promise<T>
}
export async function currentDocumentOwner(userId: string, expected?: DocumentOwner, signal?: AbortSignal): Promise<DocumentOwner> {
  signal?.throwIfAborted()
  const { data, error } = await readAuthSession(signal)
  signal?.throwIfAborted()
  const user = data?.user as { id?: string; tenantId?: string; disabled?: boolean } | undefined
  if (error || !user?.id || !user.tenantId || user.disabled) throw new Error("Die Anmeldung konnte nicht geprüft werden. Bitte erneut anmelden.")
  if (user.id !== userId || (expected && (user.id !== expected.userId || user.tenantId !== expected.tenantId || (expected.sessionId && data?.session.id !== expected.sessionId))))
    throw new Error("Du bist inzwischen mit einem anderen Konto angemeldet. Öffne die Seite im ursprünglichen Konto neu.")
  return { userId: user.id, tenantId: user.tenantId, sessionId: data?.session.id }
}
function record(value: unknown, id?: string): DocumentRecord {
  const raw = value as (Omit<DocumentRecord, "counterparty" | "total_amount" | "total_amount_eur" | "currency"> & Partial<Record<"counterparty" | "total_amount" | "total_amount_eur" | "currency", unknown>>) | null
  // Ältere API-Stände liefern die strukturierten Angaben nicht: fehlend heißt leer, falscher Typ wird abgelehnt.
  if (raw && typeof raw === "object" && ((raw.counterparty !== undefined && typeof raw.counterparty !== "string")
    || (raw.total_amount != null && !Number.isSafeInteger(raw.total_amount))
    || (raw.total_amount_eur != null && (typeof raw.total_amount_eur !== "string" || !/^-?\d+(\.\d{1,4})?$/.test(raw.total_amount_eur)))
    || (raw.currency != null && !isDocumentCurrency(raw.currency))))
    throw new Error("Die Belegangaben zu Gegenpartei, Betrag oder Währung konnten nicht bestätigt werden.")
  const doc = (raw && typeof raw === "object" ? { ...raw, counterparty: raw.counterparty ?? "", total_amount: raw.total_amount ?? null,
    total_amount_eur: raw.total_amount_eur ?? null, currency: raw.currency ?? null } : null) as DocumentRecord | null
  if (!doc || !isDocumentId(doc.id) || (id && doc.id !== id) || !["document", "bank_source"].includes(doc.kind)
    || typeof doc.number !== "string" || typeof doc.date !== "string" || !isDocumentDate(doc.date)
    || typeof doc.info !== "string" || typeof doc.filename !== "string" || !Number.isSafeInteger(doc.bytes) || doc.bytes < 0
    || typeof doc.created_at !== "string" || typeof doc.updated_at !== "string"
    || !(doc.original_format === null || typeof doc.original_format === "string")
    || !(doc.content_sha256 === null || (typeof doc.content_sha256 === "string" && /^[a-f0-9]{64}$/.test(doc.content_sha256)))
    || !Array.isArray(doc.links) || doc.links.some((link) => !link || !["booking", "invoice"].includes(link.type) || !isDocumentId(link.id)
      || typeof link.number !== "string" || typeof link.date !== "string" || typeof link.label !== "string"
      || (link.booking_type !== undefined && typeof link.booking_type !== "string")))
    throw new Error("Die Belegdaten oder ihre Verknüpfungen konnten nicht bestätigt werden.")
  if (new Set(doc.links.map((link) => `${link.type}:${link.id}`)).size !== doc.links.length)
    throw new Error("Die Belegliste enthält widersprüchliche Verknüpfungen.")
  // Incomplete metadata must not unlock deletion or hide stored originals.
  const deletionMetadata = typeof doc.can_delete === "boolean"
    && (doc.delete_block_reason === null || typeof doc.delete_block_reason === "string")
  return { ...doc, can_delete: deletionMetadata && doc.can_delete,
    delete_block_reason: deletionMetadata ? doc.delete_block_reason : "delete_permission_unknown" }
}
// Reads dispatch the request first and confirm the owner right after it, in
// parallel. The check is never older than the read, so a changed account or
// tenant is still detected without a separate session round trip before it.
async function ownedDocuments(userId: string, expected: DocumentOwner | undefined, signal: AbortSignal, archived = false) {
  const read = request<unknown>(`/v1/documents${archived ? "?archived=true" : ""}`, signal)
  const check = currentDocumentOwner(userId, expected, signal)
  const value = await confirmedRead(read, check)
  if (!Array.isArray(value)) throw new Error("Die Belegliste konnte nicht bestätigt werden.")
  const docs = value.map((doc) => record(doc))
  if (new Set(docs.map((doc) => doc.id)).size !== docs.length) throw new Error("Die Belegliste enthält doppelte IDs.")
  return { owner: await check, documents: docs }
}
export async function listDocuments(userId: string, signal: AbortSignal, archived = false) {
  return ownedDocuments(userId, undefined, signal, archived)
}
export async function readDocument(id: string, owner: DocumentOwner, signal: AbortSignal): Promise<DocumentRecord> {
  if (!isDocumentId(id)) throw new Error("Dieser Beleg wurde nicht gefunden.")
  const read = request<unknown>(`/v1/documents/${encodeURIComponent(id)}`, signal)
  return record(await confirmedRead(read, currentDocumentOwner(owner.userId, owner, signal)), id)
}
export type DocumentDeletion = { operation?: "delete"; token: string; owner: DocumentOwner; document: DocumentRecord }
function deleteKey(owner: DocumentOwner) { return `va-document-delete:${owner.tenantId}:${owner.userId}` }
export function pendingDocumentDelete(owner: DocumentOwner): DocumentDeletion | null {
  const raw = sessionStorage.getItem(deleteKey(owner))
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as DocumentDeletion
    if (!value || !isDocumentId(value.token) || value.owner?.userId !== owner.userId || value.owner.tenantId !== owner.tenantId
      || typeof value.owner.sessionId !== "string" || !value.owner.sessionId || !record(value.document)) throw new Error()
    return value
  } catch {
    throw new Error("Der offene Löschauftrag ist nicht lesbar. Bitte den Auftrag klären, statt erneut zu löschen.")
  }
}
function clearDocumentDelete(attempt: DocumentDeletion) {
  // Never clear a newer command that replaced the one we just checked.
  if (sessionStorage.getItem(deleteKey(attempt.owner)) !== JSON.stringify(attempt))
    throw new Error("Der gespeicherte Löschauftrag hat sich geändert. Kein anderer Auftrag wurde bestätigt.")
  sessionStorage.removeItem(deleteKey(attempt.owner))
}
export async function confirmDocumentDelete(id: string, owner: DocumentOwner, signal: AbortSignal): Promise<string> {
  if (!isDocumentId(id) || !owner.sessionId) throw new Error("Beleg oder Anmeldung konnte nicht bestätigt werden.")
  const attempt = pendingDocumentDelete(owner)
  if (!attempt || attempt.document.id !== id) throw new Error("Für diesen Beleg ist kein offener Löschauftrag vorhanden.")
  if (attempt.owner.sessionId !== owner.sessionId) throw new Error("Der Auftrag gehört zu einer anderen Sitzung. Es wird kein neuer Löschauftrag gesendet.")
  await currentDocumentOwner(owner.userId, owner, signal)
  try {
    // A missing row in a filtered list, null JSON or an unrelated 404 is not proof.
    const retained = record(await request<unknown>(`/v1/documents/${encodeURIComponent(id)}`, signal), id)
    if (!attempt.operation && retained.archived === true && typeof retained.archived_at === "string" && Number.isFinite(Date.parse(retained.archived_at)) && retained.can_delete === false) {
      await currentDocumentOwner(owner.userId, owner, signal)
      clearDocumentDelete(attempt)
      return id
    }
  } catch (error) {
    if (!(error instanceof DocumentApiError) || error.status !== 404 || error.code !== "not_found") throw error
    await currentDocumentOwner(owner.userId, owner, signal)
    clearDocumentDelete(attempt)
    return id
  }
  await currentDocumentOwner(owner.userId, owner, signal)
  throw new Error("Der Beleg ist noch vorhanden. Der Löschauftrag bleibt ungeklärt. Diese Prüfung sendet keinen weiteren Löschauftrag.")
}
export const deleteDocument = (doc: DocumentRecord, owner: DocumentOwner, signal: AbortSignal): Promise<string> =>
  inOrder(writeKey(owner), () => sendDeleteDocument(doc, owner, signal))
async function sendDeleteDocument(doc: DocumentRecord, owner: DocumentOwner, signal: AbortSignal): Promise<string> {
  if (!owner.sessionId) throw new Error("Die Sitzung konnte nicht bestätigt werden. Bitte den Beleg neu öffnen.")
  if (storedDocumentWrite(owner) || pendingDocumentDelete(owner))
    throw new Error("Zuerst den offenen Belegauftrag prüfen. Es wird kein weiterer Auftrag gesendet.")
  const current = await readDocument(doc.id, owner, signal)
  const reason = documentDeleteBlockReason(current)
  if (reason) throw new Error(reason)
  if (current.updated_at !== doc.updated_at || current.number !== doc.number || current.info !== doc.info || current.date !== doc.date || current.bytes !== doc.bytes
    || current.kind !== doc.kind || current.filename !== doc.filename || current.content_sha256 !== doc.content_sha256)
    throw new Error("Der Beleg wurde inzwischen geändert. Bitte neu öffnen und vor dem Löschen prüfen.")
  await currentDocumentOwner(owner.userId, owner, signal)
  signal.throwIfAborted()
  if (storedDocumentWrite(owner) || pendingDocumentDelete(owner))
    throw new Error("Inzwischen wurde ein anderer Belegauftrag begonnen. Es wird kein weiterer Auftrag gesendet.")
  const attempt: DocumentDeletion = { operation: "delete", token: crypto.randomUUID(), owner, document: current }
  // Persist before DELETE; a lost response must never enable a blind replay.
  sessionStorage.setItem(deleteKey(owner), JSON.stringify(attempt))
  try {
    const result = await request<{ ok?: unknown; id?: unknown; deleted?: unknown; archived?: unknown } | null>(`/v1/documents/${encodeURIComponent(doc.id)}`, signal, "DELETE")
    if (!result || result.ok !== true || result.id !== doc.id || result.deleted !== true)
      throw new Error("Die Löschantwort konnte nicht bestätigt werden. Bitte nur den Löschstatus prüfen.")
  } catch (error) {
    // Explicit client/auth/domain rejection did not commit. A missing record
    // still needs owner-bound exact readback; transport/5xx stay unresolved.
    if (error instanceof DocumentApiError && error.status >= 400 && error.status < 500 && error.status !== 404)
      clearDocumentDelete(attempt)
    throw error
  }
  return confirmDocumentDelete(doc.id, owner, signal)
}
async function hashBytes(bytes: ArrayBuffer): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", bytes)
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("")
}
export function documentPreviewType(bytes: Uint8Array): { type: "pdf" | "image" | null; mime: string } {
  if (bytes.length >= 5 && String.fromCharCode(...bytes.subarray(0, 5)) === "%PDF-") return { type: "pdf", mime: "application/pdf" }
  if (bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value)) return { type: "image", mime: "image/png" }
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return { type: "image", mime: "image/jpeg" }
  return { type: null, mime: "application/octet-stream" }
}
export async function downloadDocument(id: string, owner: DocumentOwner, signal: AbortSignal) {
  const doc = await readDocument(id, owner, signal)
  if (!doc.filename || !doc.content_sha256 || doc.bytes < 1 || doc.bytes > MAX_ORIGINAL_BYTES)
    throw new Error("Für diesen Beleg ist kein lesbares, prüfbares Original vorhanden.")
  const response = await apiFetch(`/v1/documents/${encodeURIComponent(id)}/file`, {
    credentials: "same-origin", mode: "same-origin", cache: "no-store", redirect: "error", signal,
  })
  if (!response.ok) throw new DocumentApiError(response.status, (await response.json().catch(() => ({}))).error ?? "download_failed")
  if (!response.body || Number(response.headers.get("content-length")) > doc.bytes) {
    await response.body?.cancel()
    throw new Error("Die Größe der Originaldatei stimmt nicht mit dem Beleg überein.")
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array<ArrayBuffer>[] = []
  let length = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > doc.bytes || length > MAX_ORIGINAL_BYTES) { await reader.cancel(); throw new Error("Die Originaldatei ist größer als erwartet.") }
      chunks.push(new Uint8Array(value))
    }
  } finally { reader.releaseLock() }
  const bytes = await new Blob(chunks).arrayBuffer()
  if (length !== doc.bytes || await hashBytes(bytes) !== doc.content_sha256) throw new Error("Die Originaldatei stimmt nicht mit der gespeicherten Prüfsumme überein.")
  await currentDocumentOwner(owner.userId, owner, signal)
  const preview = documentPreviewType(new Uint8Array(bytes))
  return { document: doc, blob: new Blob([bytes], { type: preview.mime }), filename: doc.filename, previewType: preview.type }
}
function writeKey(owner: DocumentOwner): string { return `va-document-write:${owner.tenantId}:${owner.userId}` }
/** A request nobody is waiting for any more; one that is still under way in this window is none. */
export function pendingDocumentWrite(owner: DocumentOwner): DocumentWrite | null {
  return underWay(writeKey(owner)) ? null : storedDocumentWrite(owner)
}
function storedDocumentWrite(owner: DocumentOwner): DocumentWrite | null {
  const raw = sessionStorage.getItem(writeKey(owner))
  if (!raw) return null
  const value = JSON.parse(raw) as DocumentWrite
  if (!value || value.owner?.userId !== owner.userId || value.owner.tenantId !== owner.tenantId || !["create", "update", "link"].includes(value.type)
    || !Array.isArray(value.previousIds) || value.previousIds.some((id) => !isDocumentId(id))
    || typeof value.info !== "string" || typeof value.filename !== "string" || !isDocumentDate(value.date)
    || !Number.isSafeInteger(value.bytes) || value.bytes < 0
    || !(value.hash === null || (typeof value.hash === "string" && /^[a-f0-9]{64}$/.test(value.hash)))
    || (value.documentId !== undefined && !isDocumentId(value.documentId))
    || (value.type !== "create" && !isDocumentId(value.documentId)) || (value.type === "link" && !isDocumentId(value.bookingId))
    || (value.fields !== undefined && (!value.fields || typeof value.fields !== "object"
      || (value.fields.counterparty !== undefined && typeof value.fields.counterparty !== "string")
      || (value.fields.amount_cents !== undefined && value.fields.amount_cents !== null && !Number.isSafeInteger(value.fields.amount_cents))
      || (value.fields.currency !== undefined && value.fields.currency !== null && !isDocumentCurrency(value.fields.currency)))))
    throw new Error("Der offene Belegauftrag ist nicht lesbar. Bitte diesen Auftrag klären, statt erneut zu speichern.")
  return value
}
function storeWrite(attempt: DocumentWrite) { sessionStorage.setItem(writeKey(attempt.owner), JSON.stringify(attempt)) }
function snapshot(doc: DocumentRecord, owner: DocumentOwner, type: DocumentWrite["type"]): DocumentWrite {
  return { type, owner, documentId: doc.id, date: doc.date, info: doc.info, filename: doc.filename, bytes: doc.bytes, hash: doc.content_sha256, previousIds: [] }
}
function fieldsMatch(fields: DocumentWrite["fields"], doc: DocumentRecord): boolean {
  if (!fields) return true
  return (fields.counterparty === undefined || doc.counterparty === fields.counterparty)
    && (fields.amount_cents === undefined || documentAmountCents(doc) === fields.amount_cents)
    && (fields.currency === undefined || doc.currency === fields.currency)
}
function matches(attempt: DocumentWrite, doc: DocumentRecord): boolean {
  return doc.date === attempt.date && doc.filename === attempt.filename && doc.bytes === attempt.bytes && doc.content_sha256 === attempt.hash
    && (attempt.type === "link" || (doc.info === attempt.info && fieldsMatch(attempt.fields, doc)))
}
/** Prüft und normalisiert die strukturierten Angaben vor dem Senden. Gibt Body-Felder und Erwartung zurück. */
function documentFieldsBody(fields: Partial<DocumentFields>): { body: Record<string, string | null>; expected: NonNullable<DocumentWrite["fields"]> } {
  const body: Record<string, string | null> = {}
  const expected: NonNullable<DocumentWrite["fields"]> = {}
  if (fields.counterparty !== undefined) {
    const counterparty = fields.counterparty.trim()
    if (counterparty.length > MAX_COUNTERPARTY_LENGTH) throw new Error(`Die Gegenpartei darf höchstens ${MAX_COUNTERPARTY_LENGTH} Zeichen lang sein.`)
    body.counterparty = counterparty
    expected.counterparty = counterparty
  }
  if (fields.total_amount_eur !== undefined) {
    const cents = fields.total_amount_eur === null ? null : parseDocumentAmount(fields.total_amount_eur)
    if (cents === undefined) throw new Error("Bitte den Betrag so eingeben: 1.234,56.")
    body.total_amount_eur = documentAmountWire(cents)
    expected.amount_cents = cents
  }
  if (fields.currency !== undefined) {
    if (fields.currency !== null && !isDocumentCurrency(fields.currency)) throw new Error("Bitte eine Währung aus der Liste wählen.")
    body.currency = fields.currency
    expected.currency = fields.currency
  }
  if (expected.amount_cents != null && expected.currency == null) throw new Error("Zum Betrag fehlt die Währung.")
  return { body, expected }
}
async function write(attempt: DocumentWrite, path: string, method: string, body: FormData | object, signal: AbortSignal): Promise<unknown> {
  if (pendingDocumentDelete(attempt.owner)) throw new Error("Zuerst den offenen Löschauftrag prüfen. Es wird kein weiterer Auftrag gesendet.")
  if (storedDocumentWrite(attempt.owner)) throw new Error("Zuerst den offenen Speicherauftrag prüfen. Es wird kein zweiter Auftrag gesendet.")
  await currentDocumentOwner(attempt.owner.userId, attempt.owner, signal)
  storeWrite(attempt)
  claim(writeKey(attempt.owner))
  try { return await request<unknown>(path, signal, method, body) }
  catch (error) {
    // A definite validation/auth/conflict rejection precedes a commit. Network,
    // malformed success and server failures stay blocked until exact readback.
    if (error instanceof DocumentApiError && error.status >= 400 && error.status < 500) sessionStorage.removeItem(writeKey(attempt.owner))
    throw error
  }
}
export async function confirmDocumentWrite(owner: DocumentOwner, signal: AbortSignal): Promise<DocumentRecord> {
  await currentDocumentOwner(owner.userId, owner, signal)
  const attempt = storedDocumentWrite(owner)
  if (!attempt) throw new Error("Es ist kein offener Belegauftrag vorhanden.")
  let id = attempt.documentId
  if (!id) {
    const candidates = (await ownedDocuments(owner.userId, owner, signal)).documents.filter((doc) => !attempt.previousIds.includes(doc.id) && matches(attempt, doc))
    if (candidates.length !== 1) throw new Error("Der Upload konnte noch nicht eindeutig gefunden werden. Nicht erneut hochladen. Bitte die Belegliste prüfen.")
    id = candidates[0].id
    attempt.documentId = id
    storeWrite(attempt)
  }
  // The original is checked against the record read for it, so one reading serves both.
  const doc = attempt.hash ? (await downloadDocument(id, owner, signal)).document : await readDocument(id, owner, signal)
  if (!matches(attempt, doc)) throw new Error("Der gespeicherte Stand bestätigt den Auftrag nicht. Bitte nicht erneut speichern.")
  if (attempt.type === "link") {
    const booking = await readDocumentBooking(attempt.bookingId!, owner, signal)
    if (!booking.documents.some((item) => item.id === id) || !doc.links.some((link) => link.type === "booking" && link.id === booking.id))
      throw new Error("Die Verknüpfung ist noch nicht bestätigt. Es wurde keine weitere Buchung angelegt.")
  }
  await currentDocumentOwner(owner.userId, owner, signal)
  sessionStorage.removeItem(writeKey(owner))
  return doc
}
export const createDocument = (file: File, date: string, info: string, owner: DocumentOwner, signal: AbortSignal, fields: Partial<DocumentFields> = {}): Promise<DocumentRecord> =>
  inOrder(writeKey(owner), () => sendCreateDocument(file, date, info, owner, signal, fields))
async function sendCreateDocument(file: File, date: string, info: string, owner: DocumentOwner, signal: AbortSignal, fields: Partial<DocumentFields>): Promise<DocumentRecord> {
  const issue = documentFileIssue(file)
  if (issue) throw new Error(issue)
  if (!isDocumentDate(date)) throw new Error("Bitte das tatsächliche Belegdatum angeben.")
  // Leere Angaben werden beim Hochladen nicht gesendet; eine Währung nur zusammen mit einem Betrag.
  const structured = documentFieldsBody({
    ...(fields.counterparty?.trim() ? { counterparty: fields.counterparty } : {}),
    ...(fields.total_amount_eur ? { total_amount_eur: fields.total_amount_eur, currency: fields.currency ?? null } : {}),
  })
  const bytes = await file.arrayBuffer()
  if (bytes.byteLength !== file.size) throw new Error("Die ausgewählte Datei konnte nicht vollständig gelesen werden.")
  const hash = await hashBytes(bytes)
  await currentDocumentOwner(owner.userId, owner, signal)
  const attempt: DocumentWrite = { type: "create", owner, date, info, filename: file.name, bytes: file.size, hash, previousIds: [],
    ...(Object.keys(structured.expected).length ? { fields: structured.expected } : {}) }
  attempt.previousIds = (await ownedDocuments(owner.userId, owner, signal)).documents.filter((doc) => matches(attempt, doc)).map((doc) => doc.id)
  const body = new FormData()
  body.append("file", file, file.name)
  body.append("date", date)
  body.append("info", info)
  for (const [key, value] of Object.entries(structured.body)) if (value !== null) body.append(key, value)
  const result = await write(attempt, "/v1/documents", "POST", body, signal) as { id?: unknown } | null
  if (result && isDocumentId(result.id)) { attempt.documentId = result.id; storeWrite(attempt) }
  return confirmDocumentWrite(owner, signal)
}
/** Speichert Beschreibung und, falls angegeben, geänderte Gegenpartei, Betrag und Währung. */
export const updateDocument = (doc: DocumentRecord, edit: string | ({ info: string } & Partial<DocumentFields>), owner: DocumentOwner, signal: AbortSignal): Promise<DocumentRecord> =>
  inOrder(writeKey(owner), () => sendUpdateDocument(doc, edit, owner, signal))
async function sendUpdateDocument(doc: DocumentRecord, edit: string | ({ info: string } & Partial<DocumentFields>), owner: DocumentOwner, signal: AbortSignal): Promise<DocumentRecord> {
  const { info, ...fields } = typeof edit === "string" ? { info: edit } : edit
  const structured = documentFieldsBody(fields)
  const current = await readDocument(doc.id, owner, signal)
  if (current.archived) throw new Error("Archivierte Belege sind schreibgeschützt.")
  if (current.info !== doc.info || current.updated_at !== doc.updated_at || current.counterparty !== doc.counterparty
    || documentAmountCents(current) !== documentAmountCents(doc) || current.currency !== doc.currency)
    throw new Error("Die Angaben wurden zwischenzeitlich geändert. Bitte den Beleg neu öffnen.")
  const attempt: DocumentWrite = { ...snapshot(current, owner, "update"), info,
    ...(Object.keys(structured.expected).length ? { fields: structured.expected } : {}) }
  await write(attempt, `/v1/documents/${encodeURIComponent(doc.id)}`, "PUT", { info, ...structured.body }, signal)
  return confirmDocumentWrite(owner, signal)
}
function bookingRecord(value: unknown, id?: string): DocumentBooking {
  const booking = value as DocumentBooking | null
  if (!booking || !isDocumentId(booking.id) || (id && booking.id !== id) || typeof booking.type !== "string" || typeof booking.notes !== "string"
    || typeof booking.booking_date !== "string" || !isDocumentDate(booking.booking_date) || typeof booking.amount_eur !== "string"
    || typeof booking.currency !== "string" || typeof booking.document_number !== "string" || !["draft", "posted", "reversed"].includes(booking.lifecycle) || !validTaxFields(booking)
    || !Array.isArray(booking.documents) || booking.documents.some((doc) => !doc || !isDocumentId(doc.id))) throw new Error("Die Buchungsdaten konnten nicht bestätigt werden.")
  return booking
}
async function readDocumentBooking(id: string, owner: DocumentOwner, signal: AbortSignal): Promise<DocumentBooking> {
  if (!isDocumentId(id)) throw new Error("Diese Buchung wurde nicht gefunden.")
  const read = request(`/v1/bookings/${encodeURIComponent(id)}`, signal)
  return bookingRecord(await confirmedRead(read, currentDocumentOwner(owner.userId, owner, signal)), id)
}
export async function listDocumentBookings(owner: DocumentOwner, signal: AbortSignal): Promise<DocumentBooking[]> {
  // Read only: the check after the last page covers every page dispatched before it.
  const result = new Map<string, DocumentBooking>()
  for (let page = 1; ; page++) {
    const rows = await request<unknown>(`/v1/bookings?include_counter=true&limit=100&page=${page}`, signal)
    if (!Array.isArray(rows)) throw new Error("Die Buchungsliste konnte nicht bestätigt werden.")
    for (const value of rows) {
      const booking = bookingRecord(value)
      if (result.has(booking.id)) throw new Error("Die Buchungsliste hat sich beim Laden geändert. Bitte erneut laden.")
      result.set(booking.id, booking)
    }
    if (rows.length < 100) break
  }
  await currentDocumentOwner(owner.userId, owner, signal)
  return [...result.values()]
}
export const linkDocument = (doc: DocumentRecord, bookingId: string, owner: DocumentOwner, signal: AbortSignal): Promise<DocumentRecord> =>
  inOrder(writeKey(owner), () => sendLinkDocument(doc, bookingId, owner, signal))
async function sendLinkDocument(doc: DocumentRecord, bookingId: string, owner: DocumentOwner, signal: AbortSignal): Promise<DocumentRecord> {
  if (doc.kind === "bank_source") throw new Error("Bankimport-Nachweise werden ausschließlich über den Bankimport zugeordnet.")
  const { document: current } = await downloadDocument(doc.id, owner, signal)
  if (current.archived) throw new Error("Archivierte Belege können nicht neu verknüpft werden.")
  if (current.kind === "bank_source") throw new Error("Bankimport-Nachweise werden ausschließlich über den Bankimport zugeordnet.")
  const booking = await readDocumentBooking(bookingId, owner, signal)
  if (booking.documents.some((item) => item.id === doc.id)) throw new Error("Dieser Beleg ist bereits mit dem Vorgang verknüpft. Bitte den aktuellen Belegstand laden.")
  const attempt = { ...snapshot(current, owner, "link"), bookingId }
  await write(attempt, `/v1/bookings/${encodeURIComponent(bookingId)}/documents`, "POST", { document_id: doc.id }, signal)
  return confirmDocumentWrite(owner, signal)
}
