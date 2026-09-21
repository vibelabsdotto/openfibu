import { currentDocumentOwner, type DocumentOwner } from "@/lib/document-api"

export type BankRecovery = { action: "restore_bank_transaction"; method: "POST"; path: string; booking_id: string }
export type RemovalRecord = { id: string; type?: string; archived?: boolean; archived_at?: string | null; can_delete?: boolean; delete_block_reason?: string | null; updated_at?: string; recovery?: BankRecovery | null }
export type RemovalCommand = { operation?: "delete"; token: string; resource: string; record: RemovalRecord; label: string; description: string; owner: DocumentOwner }
export const removalChangeEvent = "va-removal-change"
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function removalBlockReason(record: RemovalRecord): string | null {
  if (record.archived) return "Archiviert. Angaben, Originale und Historie bleiben schreibgeschützt zugänglich."
  const reason = record.delete_block_reason
  if (record.can_delete === true && reason === null) return null
  switch (reason) {
    case "archived": return "Dieser Datensatz ist bereits archiviert und kann nicht endgültig gelöscht werden."
    case "archived_reference": return "Eine verknüpfte Angabe ist archiviert. Diese Verwendung ist nicht mehr zulässig."
    case "has_children": return "Dieser Datensatz hat noch untergeordnete Vorgänge. Diese werden nicht mitgelöscht. Prüfe und bearbeite sie zuerst einzeln."
    case "quote_in_use": return "Aus diesem Angebot wurde bereits ein weiterer Vorgang erstellt. Das ursprüngliche Angebot bleibt erhalten."
    case "delete_kind_unsupported": return "Für diese Art von Datensatz ist keine Löschung freigegeben. Der Datensatz bleibt unverändert."
    case "not_found": return "Dieser Datensatz ist nicht mehr vorhanden. Bitte die Übersicht neu laden."
    case "posted": case "reversed": case "booking_posted": case "journal_posted": case "journal_reversed": case "posted_booking": case "posted_reference": case "booking_finalized":
      return "Eine festgeschriebene oder stornierte Buchung schützt diesen Vorgang. Nutze den vorgesehenen Korrekturweg."
    case "invoice_issued": case "issued_invoice": case "invoice_finalized": case "issued": case "sent":
      return "Eine bereits ausgestellte oder versendete Rechnung schützt diesen Datensatz. Rechnung und Original bleiben erhalten."
    case "approved": case "submitted": case "closing_approved": case "filing_submitted":
      return "Ein freigegebener Abschluss oder eine abgegebene Meldung bleibt als unveränderliche Akte erhalten."
    case "retained_snapshot": return "Ein unveränderlicher Abschluss-, Abgabe- oder Anlagenstand benötigt diesen Datensatz weiterhin. Auch vorbereitete Akten bleiben erhalten."
    case "system_record": return "Dieser Systemdatensatz bleibt im aktiven Bestand geschützt."
    case "issued_number_range": return "Dieser Nummernkreis hat bereits Nummern vergeben und bleibt geschützt."
    case "retained_identity": return "Die Identität dieser Vorlage wird für die sichere Wiederholung früherer Aufträge benötigt. Sie kann nicht gelöscht werden."
    case "final_use": return "Der Datensatz ist mit einem geschützten Vorgang verknüpft. Diese Verwendung muss über den zugehörigen Fachablauf geklärt werden; eine endgültige Löschung ist nicht freigegeben."
    case "sent_record": return "Dieser Datensatz wurde bereits versendet und bleibt geschützt."
    case "unverifiable_reference": case "foreign_tenant_reference": return "Eine abhängige Verwendung kann nicht sicher geprüft werden. Die Entfernung bleibt gesperrt."
    case "import_not_committed": return "Nur bereits übernommene Bankimporte können zurückgezogen werden. Eine Vorschau hat noch keine Kontobewegungen angelegt."
    case "no_imported_transactions": case "not_imported_by_run": return "Dieser Import hat keine eigenen aktiven Kontobewegungen, die zurückgezogen werden könnten."
    case "already_removed": return "Dieser Import wurde bereits zurückgezogen. Originale und Historie bleiben erhalten."
    case "cash_account": case "cash_account_protected": case "system_account":
      return "Dieses System- oder Kassenkonto kann nicht aus dem aktiven Bestand entfernt werden."
    case "invoice_attachment": case "invoice_linked": case "invoice_referenced":
      return "Dieser Datensatz wird von einer geschützten Rechnung verwendet. Das Original bleibt erhalten."
    case "booking_linked": case "document_in_use": case "retained_evidence": case "protected_reference": case "document_referenced":
      return "Eine geschützte Verwendung benötigt diesen Datensatz weiterhin. Die aktive Entfernung wurde nicht freigegeben."
    case "bank_source": case "document_bank_source":
      return "Dieser Bankimport-Nachweis wird weiterhin benötigt. Prüfe zuerst den zugehörigen Import und seine Verwendungen."
    case "asset_posted": case "asset_acquisition_posted": case "posted_acquisition":
      return "Die festgeschriebene Anschaffung schützt diese Anlage. Eine Entfernung ersetzt keine Anlagenkorrektur."
    case "in_use": case "referenced":
      return "Dieser Datensatz wird noch benötigt. Die API hat die Entfernung nicht freigegeben."
    default: return `Die Entfernung wurde nicht freigegeben.${typeof reason === "string" && /^[a-z][a-z0-9_]{0,79}$/.test(reason) ? ` Sperrgrund: ${reason}.` : ""} Bitte den aktuellen Datensatz neu öffnen und seine Verwendung prüfen.`
  }
}
export function removalError(error: unknown) { return error instanceof Error && error.name === "Error" ? error.message : "Die Verbindung wurde unterbrochen. Nur den gespeicherten Status prüfen, keinen weiteren Schreibauftrag senden." }
export function removalStorageKey(resource: string, owner: DocumentOwner) { return `va-removal:${owner.tenantId}:${owner.userId}:${resource}` }
export function removalSnapshot(resource: string, owner: DocumentOwner) {
  if (typeof sessionStorage === "undefined") return ""
  try { return sessionStorage.getItem(removalStorageKey(resource, owner)) ?? "" }
  catch { return "unreadable" }
}
export function parseRemoval(raw: string, resource: string, owner: DocumentOwner): RemovalCommand | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as RemovalCommand
    if (!value || !idPattern.test(value.token) || value.resource !== resource || !idPattern.test(value.record?.id)
      || value.owner?.userId !== owner.userId || value.owner.tenantId !== owner.tenantId || !value.owner.sessionId
      || typeof value.label !== "string" || typeof value.description !== "string") throw new Error()
    return value
  } catch { throw new Error("Der offene Entfernungsauftrag ist nicht lesbar. Bitte den Auftrag klären, statt einen neuen zu senden.") }
}
function pending(resource: string, owner: DocumentOwner) { return parseRemoval(removalSnapshot(resource, owner), resource, owner) }
function changed() { window.dispatchEvent(new Event(removalChangeEvent)) }
function clear(attempt: RemovalCommand) {
  if (removalSnapshot(attempt.resource, attempt.owner) !== JSON.stringify(attempt)) throw new Error("Der gespeicherte Auftrag hat sich geändert. Es wurde kein anderer Auftrag bestätigt.")
  sessionStorage.removeItem(removalStorageKey(attempt.resource, attempt.owner))
  changed()
}
export function removalActionBlockReason(resource: string, record: RemovalRecord) {
  if (resource !== "banking/bookings") return removalBlockReason(record)
  const recovery = record.recovery
  return record.archived !== false && recovery?.action === "restore_bank_transaction" && recovery.method === "POST"
    && recovery.booking_id === record.id && recovery.path === `/v1/banking/bookings/${record.id}/restore`
    ? null : "Die API bietet für diese Kontobewegung keine Wiederaufnahme an."
}
function path(resource: string, id: string) {
  if ((!/^[a-z][a-z-]*$/.test(resource) && !["banking/imports", "banking/bookings"].includes(resource)) || !idPattern.test(id)) throw new Error("Ressource oder Datensatz-ID ist ungültig.")
  if (resource === "banking/bookings") return `/v1/bookings/${encodeURIComponent(id)}`
  return `/v1/${resource}/${encodeURIComponent(id)}`
}
class RemovalApiError extends Error {
  constructor(public status: number, public code: string, public reason?: string) {
    super(status === 401 ? "Die Sitzung ist abgelaufen. Bitte erneut anmelden."
      : status === 403 ? "Für diesen Vorgang fehlt die Berechtigung."
      : reason ? removalBlockReason({ id: "", can_delete: false, delete_block_reason: reason })!
      : status === 404 ? "Der genaue Datensatz ist nicht mehr auffindbar. Bitte die Übersicht neu laden."
      : status === 429 ? "Zu viele Anfragen. Bitte kurz warten und den gespeicherten Status prüfen."
      : status >= 500 ? "Die Anfrage ist wegen eines Serverfehlers nicht bestätigt. Bitte den gespeicherten Status prüfen, bevor du erneut löschst."
      : `Die Anfrage wurde abgelehnt.${/^[a-z][a-z0-9_]{0,79}$/.test(code) ? ` Fehlercode: ${code}.` : ""} Bitte den aktuellen Datensatz neu öffnen.`)
  }
}
async function request(url: string, signal: AbortSignal, method = "GET"): Promise<unknown> {
  const response = await fetch(url, { method, signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]), credentials: "same-origin", mode: "same-origin", redirect: "error", cache: "no-store" })
  const value = await response.json().catch(() => null)
  if (!response.ok) throw new RemovalApiError(response.status, typeof value?.error === "string" ? value.error : "request_failed",
    typeof value?.delete_block_reason === "string" ? value.delete_block_reason : undefined)
  return value
}
function record(value: unknown, id: string): RemovalRecord {
  const result = value as RemovalRecord | null
  if (!result || result.id !== id || typeof result.archived !== "boolean" || typeof result.can_delete !== "boolean"
    || !(result.delete_block_reason === null || typeof result.delete_block_reason === "string")
    || !(result.archived_at === null || (typeof result.archived_at === "string" && Number.isFinite(Date.parse(result.archived_at)))))
    throw new Error("Die Identität oder der Archivstatus des Datensatzes konnte nicht bestätigt werden.")
  return result
}
export async function confirmRemoval(attempt: RemovalCommand, owner: DocumentOwner, signal: AbortSignal): Promise<string> {
  if (!owner.sessionId || attempt.owner.sessionId !== owner.sessionId) throw new Error("Der Auftrag gehört zu einer anderen Sitzung. Es wird kein weiterer Auftrag gesendet.")
  if (removalSnapshot(attempt.resource, owner) !== JSON.stringify(attempt)) throw new Error("Dieser gespeicherte Auftrag ist nicht mehr aktuell.")
  await currentDocumentOwner(owner.userId, owner, signal)
  if (attempt.operation === "delete") {
    try { await request(path(attempt.resource, attempt.record.id), signal) }
    catch (error) {
      if (!(error instanceof RemovalApiError) || error.status !== 404 || error.code !== "not_found") throw error
      await currentDocumentOwner(owner.userId, owner, signal)
      signal.throwIfAborted()
      clear(attempt)
      return attempt.record.id
    }
    throw new Error("Der Datensatz ist noch vorhanden. Nur den gespeicherten Status prüfen; keinen weiteren Löschauftrag senden.")
  }
  const result = record(await request(path(attempt.resource, attempt.record.id), signal), attempt.record.id)
  await currentDocumentOwner(owner.userId, owner, signal)
  const restored = attempt.resource === "banking/bookings"
  if (restored ? result.archived !== false || result.archived_at !== null || result.type !== "bank" : result.archived !== true || !result.archived_at || result.can_delete !== false)
    throw new Error(restored ? "Die Wiederaufnahme ist noch nicht bestätigt. Der Auftrag bleibt offen. Diese Prüfung sendet keinen weiteren Schreibauftrag." : "Der Datensatz ist noch nicht als archiviert bestätigt. Der Auftrag bleibt offen. Diese Prüfung sendet keinen weiteren Entfernungsauftrag.")
  signal.throwIfAborted()
  clear(attempt)
  return result.id
}
export async function removeRecord(resource: string, selected: RemovalRecord, label: string, description: string, owner: DocumentOwner, signal: AbortSignal): Promise<string> {
  if (!owner.sessionId) throw new Error("Die Sitzung konnte nicht bestätigt werden. Bitte die Seite neu öffnen.")
  if (pending(resource, owner)) throw new Error("Zuerst den offenen Entfernungsauftrag prüfen.")
  await currentDocumentOwner(owner.userId, owner, signal)
  const current = record(await request(path(resource, selected.id), signal), selected.id)
  const restoration = resource === "banking/bookings"
  const reason = restoration ? removalActionBlockReason(resource, { ...current, recovery: selected.recovery }) : removalBlockReason(current)
  if (restoration && current.type !== "bank") throw new Error("Nur die ursprüngliche Banktransaktion kann wieder aufgenommen werden.")
  if (reason) throw new Error(reason)
  if (selected.updated_at && current.updated_at && selected.updated_at !== current.updated_at)
    throw new Error("Der Datensatz wurde inzwischen geändert. Bitte schließen und den aktuellen Stand neu öffnen.")
  await currentDocumentOwner(owner.userId, owner, signal)
  signal.throwIfAborted()
  if (pending(resource, owner)) throw new Error("Inzwischen wurde ein anderer Auftrag begonnen. Bitte diesen zuerst prüfen.")
  const attempt: RemovalCommand = { ...(!restoration && resource !== "banking/imports" ? { operation: "delete" as const } : {}), token: crypto.randomUUID(), resource, record: restoration ? { ...current, recovery: selected.recovery } : current, owner, label, description }
  sessionStorage.setItem(removalStorageKey(resource, owner), JSON.stringify(attempt))
  changed()
  let value: unknown
  try { value = await request(restoration ? `/v1/banking/bookings/${encodeURIComponent(current.id)}/restore` : resource === "banking/imports" ? `${path(resource, current.id)}/withdraw` : path(resource, current.id), signal, restoration || resource === "banking/imports" ? "POST" : "DELETE") }
  catch (error) {
    if (error instanceof RemovalApiError && error.status >= 400 && error.status < 500 && error.status !== 404) { clear(attempt); throw error }
    // Read after a lost response, with a fresh request timeout. Never repeat DELETE.
    signal.throwIfAborted()
    return confirmRemoval(attempt, owner, signal)
  }
  const result = value as { ok?: unknown; id?: unknown; deleted?: unknown; withdrawn?: unknown; restored?: unknown; archived?: unknown } | null
  if (!result || result.ok !== true || result.id !== current.id || (restoration ? result.restored !== true || result.archived !== false : attempt.operation === "delete" ? result.deleted !== true || result.archived === true : result.withdrawn !== true || result.archived !== true))
    throw new Error("Die Entfernungsantwort passt nicht zum Auftrag. Nur den gespeicherten Status prüfen.")
  return confirmRemoval(attempt, owner, signal)
}

/** Endgültige Löschung: nur für nachweislich nie festgeschriebene Entwürfe.
 * Ein physisches DELETE bestätigt sich über 404 auf dieselbe ID, nicht über
 * einen Archivstatus. Bei Antwortverlust wird dieselbe ID erneut gelesen,
 * aber niemals ein zweiter DELETE gesendet. */
export async function deleteRecord(resource: string, id: string, owner: DocumentOwner, signal: AbortSignal): Promise<void> {
  const attempt = pending(resource, owner)
  if (attempt) {
    if (attempt.record.id !== id) throw new Error("Zuerst den offenen Löschauftrag prüfen.")
    await confirmRemoval(attempt, owner, signal)
    return
  }
  await removeRecord(resource, { id }, "Datensatz", "Datensatz löschen. Historie und andere Vorgänge bleiben erhalten.", owner, signal)
}
