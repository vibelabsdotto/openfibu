import {apiFetch} from "./changes"
import { currentDocumentOwner, type DocumentOwner } from "@/lib/document-api"

export type BankRecovery = { action: "restore_bank_transaction"; method: "POST"; path: string; booking_id: string }
/** Quelle eines von der App erzeugten Entwurfs (`generated_draft`), von der API mitgeliefert. */
export type RemovalBlockSource =
  | { type: "invoice"; id: string; number: string | null; document_type?: string }
  | { type: "asset"; id: string; name: string }
  | { type: "booking"; id: string; number: string | null }
  /** Bei `bank_import`: der Importlauf, den man im Bankabruf zurücknimmt. */
  | { type: "bank_import"; id: string }
export type RemovalRecord = { id: string; type?: string; archived?: boolean; archived_at?: string | null; can_delete?: boolean; delete_block_reason?: string | null; delete_block_source?: RemovalBlockSource | null; updated_at?: string; recovery?: BankRecovery | null }
export type RemovalBlockLink = { href: string; label: string }

function blockSource(record: RemovalRecord): RemovalBlockSource | null {
  const source = record.delete_block_source
  return record.delete_block_reason === "generated_draft" && source && idPattern.test(source.id) ? source : null
}
function sourceName(source: RemovalBlockSource) {
  if (source.type === "invoice") return `${source.document_type === "quote" ? "Angebot" : "Rechnung"}${source.number ? ` ${source.number}` : ""}`
  if (source.type === "asset") return `Anlage${source.name ? ` „${source.name}“` : ""}`
  if (source.type === "bank_import") return "Bankabruf"
  return `Buchung${source.number ? ` ${source.number}` : ""}`
}
/** Link zur Stelle, an der ein gesperrter Vorgang korrigiert wird. Nur mit Quelle vom Server. */
export function removalBlockLink(record: RemovalRecord): RemovalBlockLink | null {
  // Importierter Umsatz: Die API nennt den Lauf, der Link öffnet ihn im Bankabruf.
  if (record.delete_block_reason === "bank_import") {
    const run = record.delete_block_source
    const id = run?.type === "bank_import" && idPattern.test(run.id) ? `&import=${encodeURIComponent(run.id)}` : ""
    return { href: `/transactions?tab=import${id}`, label: "Zum Bankabruf" }
  }
  const source = blockSource(record)
  if (!source) return null
  const id = encodeURIComponent(source.id)
  if (source.type === "invoice") return { href: `/invoices?invoice_id=${id}`, label: `Zur ${sourceName(source)}`.replace("Zur Angebot", "Zum Angebot") }
  if (source.type === "asset") return { href: "/bookkeeping?tab=assets", label: `Zur ${sourceName(source)}` }
  return { href: `/bookkeeping?booking=${id}`, label: `Zur ${sourceName(source)}` }
}
export type RemovalCommand = { operation?: "delete"; token: string; resource: string; record: RemovalRecord; label: string; description: string; owner: DocumentOwner }
export const removalChangeEvent = "va-removal-change"
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function removalBlockReason(record: RemovalRecord): string | null {
  if (record.archived) return "Archiviert. Angaben, Originale und Historie bleiben lesbar, ändern lässt sich nichts mehr."
  const reason = record.delete_block_reason
  if (record.can_delete === true && reason === null) return null
  switch (reason) {
    case "archived": return "Schon archiviert. Löschen ist nicht mehr möglich, die Angaben bleiben lesbar."
    case "archived_reference": return "Eine verknüpfte Angabe ist archiviert. Wähle stattdessen eine aktive Angabe."
    case "has_children": return "Hängt noch an anderen Einträgen. Lösche oder ändere zuerst diese Einträge."
    case "quote_in_use": return "Aus diesem Angebot ist schon eine Rechnung entstanden. Das Angebot bleibt deshalb erhalten."
    case "delete_kind_unsupported": return "Diese Art von Eintrag lässt sich nicht löschen."
    case "not_found": return "Diesen Eintrag gibt es nicht mehr. Lade die Übersicht neu."
    case "generated_draft": {
      const source = blockSource(record)
      if (source?.type === "invoice") return `Daran hängt eine Buchung, die die App aus ${sourceName(source).replace(/^Rechnung/, "der Rechnung").replace(/^Angebot/, "dem Angebot")} erzeugt hat. Löschen geht hier nicht. Korrigiere den Vorgang dort, zum Beispiel per Storno.`
      if (source?.type === "asset") return `Daran hängt eine Buchung, die die App aus der ${sourceName(source)} erzeugt hat. Löschen geht hier nicht. Korrigiere den Vorgang an der Anlage.`
      if (source?.type === "booking") return `Das ist ein Storno-Entwurf zur ${sourceName(source)}, den die App erzeugt hat. Löschen geht hier nicht.`
      return "Daran hängt eine Buchung, die die App aus einer Rechnung oder Anlage erzeugt hat, etwa der Zahlungseingang. Löschen geht hier nicht. Korrigiere den Vorgang an der Rechnung oder Anlage, zum Beispiel per Storno."
    }
    case "posted": case "reversed": case "booking_posted": case "journal_posted": case "journal_reversed": case "posted_booking": case "posted_reference": case "booking_finalized":
      return "Eine festgeschriebene oder stornierte Buchung hängt daran. Korrigiere sie in der Buchhaltung per Storno."
    case "invoice_issued": case "issued_invoice": case "invoice_finalized": case "issued": case "sent":
      return "Die Rechnung ist schon ausgestellt oder versendet und bleibt erhalten. Korrigiere sie bei Bedarf per Storno oder Korrektur."
    case "approved": case "submitted": case "closing_approved": case "filing_submitted":
      return "Ein abgeschlossener Abschluss oder eine abgegebene Meldung braucht diesen Eintrag. Er bleibt erhalten."
    case "retained_snapshot": return "Ein Abschluss, eine Meldung oder ein Anlagenstand braucht diesen Eintrag. Er bleibt erhalten."
    case "system_record": return "Diesen Eintrag braucht die App selbst. Er lässt sich nicht löschen."
    case "issued_number_range": return "Aus diesem Nummernkreis sind schon Nummern vergeben. Er bleibt erhalten."
    case "retained_identity": return "Frühere Rechnungen beziehen sich auf diese Vorlage. Sie bleibt erhalten."
    case "template_in_use": return "Aus dieser Vorlage sind schon Rechnungen oder Monatsleistungen entstanden. Sie bleibt deshalb erhalten. Unbenutzte Vorlagen lassen sich löschen."
    case "final_use": return "Eine Zahlung, Abschreibung oder ein anderer abgeschlossener Vorgang hängt daran. Kläre zuerst diesen Vorgang."
    case "sent_record": return "Schon versendet. Der Eintrag bleibt erhalten."
    case "unverifiable_reference": case "foreign_tenant_reference": return "Die App kann nicht sicher prüfen, wo der Eintrag noch verwendet wird. Löschen bleibt deshalb gesperrt."
    case "bank_import": return "Der Umsatz stammt aus einem Bankabruf und lässt sich nicht einzeln zurücknehmen. Unter Bankabruf kannst du den ganzen Import zurücknehmen, mit allen Umsätzen daraus."
    case "liability_settled": return "Diese Verbindlichkeit ist mit einer Zahlung ausgeglichen. Lösche zuerst die Buchung „Ausgleich Verbindlichkeit“, danach lässt sich die Verbindlichkeit löschen."
    case "import_not_committed": return "Diese Vorschau hat noch keine Umsätze übernommen. Zurücknehmen geht erst nach der Übernahme."
    case "no_imported_transactions": case "not_imported_by_run": return "Dieser Import hat keine Umsätze übernommen, die sich zurücknehmen lassen."
    case "already_removed": return "Dieser Import ist schon zurückgenommen. Originale und Historie bleiben erhalten."
    case "cash_account": case "cash_account_protected": case "system_account":
      return "Dieses Konto braucht die App selbst. Es lässt sich nicht löschen."
    case "invoice_attachment": case "invoice_linked": case "invoice_referenced":
      return "Eine Rechnung verwendet diesen Eintrag. Entferne ihn zuerst dort, sofern die Rechnung noch ein Entwurf ist."
    case "booking_linked": case "document_in_use": case "retained_evidence": case "protected_reference": case "document_referenced":
      return "Eine Buchung oder ein Umsatz verwendet diesen Eintrag. Löse zuerst diese Verknüpfung."
    case "bank_source": case "document_bank_source":
      return "Das ist der Nachweis eines Bankimports und bleibt erhalten. Nimm bei Bedarf den Import zurück."
    case "asset_posted": case "asset_acquisition_posted": case "posted_acquisition":
      return "Die Anschaffung ist festgeschrieben. Korrigiere die Anlage über Abgang oder Storno."
    case "in_use": case "referenced":
      return "Der Eintrag wird noch verwendet. Löse zuerst die Verwendung."
    default: return "Löschen ist gerade nicht möglich. Öffne den Eintrag neu und prüfe, wo er verwendet wird."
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
    ? null : "Dieser Umsatz lässt sich nicht wieder aufnehmen."
}
function path(resource: string, id: string) {
  if ((!/^[a-z][a-z-]*$/.test(resource) && !["banking/imports", "banking/bookings"].includes(resource)) || !idPattern.test(id)) throw new Error("Dieser Eintrag lässt sich hier nicht bearbeiten.")
  if (resource === "banking/bookings") return `/v1/bookings/${encodeURIComponent(id)}`
  return `/v1/${resource}/${encodeURIComponent(id)}`
}
class RemovalApiError extends Error {
  constructor(public status: number, public code: string, public reason?: string) {
    super(status === 401 ? "Die Sitzung ist abgelaufen. Bitte erneut anmelden."
      : status === 403 ? "Für diesen Vorgang fehlt die Berechtigung."
      : reason ? removalBlockReason({ id: "", can_delete: false, delete_block_reason: reason })!
      : status === 404 ? "Diesen Eintrag gibt es nicht mehr. Lade die Übersicht neu."
      : status === 429 ? "Zu viele Anfragen. Bitte kurz warten und den gespeicherten Status prüfen."
      : status >= 500 ? "Die Anfrage ist wegen eines Serverfehlers nicht bestätigt. Bitte den gespeicherten Status prüfen, bevor du erneut löschst."
      : "Die Anfrage wurde abgelehnt. Öffne den Eintrag neu und versuche es noch einmal.")
  }
}
async function request(url: string, signal: AbortSignal, method = "GET"): Promise<unknown> {
  const response = await apiFetch(url, { method, signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]), credentials: "same-origin", mode: "same-origin", redirect: "error", cache: "no-store" })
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
    throw new Error("Der aktuelle Stand des Eintrags konnte nicht bestätigt werden. Lade die Übersicht neu.")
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
    throw new Error("Der Eintrag ist noch vorhanden. Lade die Übersicht neu, bevor du erneut löschst.")
  }
  const result = record(await request(path(attempt.resource, attempt.record.id), signal), attempt.record.id)
  await currentDocumentOwner(owner.userId, owner, signal)
  const restored = attempt.resource === "banking/bookings"
  if (restored ? result.archived !== false || result.archived_at !== null || result.type !== "bank" : result.archived !== true || !result.archived_at || result.can_delete !== false)
    throw new Error(restored ? "Die Wiederaufnahme ist noch nicht bestätigt. Der Auftrag bleibt offen. Diese Prüfung sendet keinen weiteren Schreibauftrag." : "Die Rücknahme ist noch nicht bestätigt. Der Auftrag bleibt offen. Diese Prüfung sendet nichts erneut.")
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
  if (restoration && current.type !== "bank") throw new Error("Nur der ursprüngliche Umsatz kann wieder aufgenommen werden.")
  if (reason) throw new Error(reason)
  if (selected.updated_at && current.updated_at && selected.updated_at !== current.updated_at)
    throw new Error("Der Eintrag wurde inzwischen geändert. Schließe ihn und öffne den aktuellen Stand neu.")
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
  await removeRecord(resource, { id }, "Eintrag", "Eintrag löschen. Historie und andere Vorgänge bleiben erhalten.", owner, signal)
}
