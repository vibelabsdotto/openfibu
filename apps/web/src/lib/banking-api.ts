import {apiFetch} from "./changes"
import { readAuthSession } from "@/lib/auth-session"
import { confirmedRead } from "@/lib/session-check"
export type PageResult<T> = { items: T[]; total: number }
export type BankingStatus = { configured: boolean; can_manage: boolean; reason: string | null; product_version: string; pin_storage: "memory_only"; credential_storage?: { available: boolean; reason: string | null } }
export type LinkedAccount = { id: string; bank_account_id: string; account_key: string; name: string; iban: string; currency: string; can_sync: boolean; last_sync_at: string | null; balance_eur?: string | null; balance_as_of?: string | null }
export type BankConnection = { id: string; name: string; bank_id: string; bank_url: string; user_id_hint: string; status: "draft" | "connected" | "disconnected" | "error"; selected_tan_method_id: number | null; selected_tan_media_name: string | null; last_sync_at: string | null; credentials?: { stored: boolean; updated_at: string | null }; accounts: LinkedAccount[] }
export type DiscoveredAccount = { account_key: string; account_number: string; sub_account: string; iban: string; bic: string; name: string; holder: string; currency: string; can_sync: boolean; can_balance: boolean }
export type BankOperation = { id: string; connection_id: string; action: "connect" | "sync"; state: "running" | "select_tan_method" | "select_tan_media" | "tan_required" | "approval_pending" | "accounts_available" | "preview_ready" | "completed" | "failed" | "expired" | "cancelled"; expires_at: string; tan_methods?: { id: number; name: string; decoupled: boolean }[]; tan_media?: string[]; challenge?: { text: string; decoupled: boolean; retry_after_ms: number }; accounts?: DiscoveredAccount[]; import_id?: string; transaction_count?: number; error?: { code: string; message: string } }
export type ImportSummary = { id: string; archived?: boolean; archived_at?: string | null; can_delete?: boolean; delete_block_reason?: string | null; connection_id: string; connection_name: string; status: "preview" | "committed" | "failed" | "discarded"; version: number; from: string; to: string; created_at: string; counts: { new: number; duplicate: number; review: number; unsupported: number; imported: number; removed?: number } }
export type ImportItem = { id: string; archived?: boolean; archived_at?: string | null; can_delete?: boolean; delete_block_reason?: string | null; bank_account_id: string; account_name: string; booking_date: string; value_date: string | null; amount: number; amount_eur: string; currency: string; counterparty_name: string; counterparty_iban: string; purpose: string; status: "new" | "duplicate" | "review" | "unsupported" | "imported"; review_reason: string | null; booking_id: string | null }
/** Retained reads also expose withdrawn occurrences, never new import choices. */
export type RetainedImportItem = Omit<ImportItem, "status"> & { status: ImportItem["status"] | "removed"; recovery?: import("@/lib/removal-api").BankRecovery | null }
export type ImportDetail = ImportSummary & { items: RetainedImportItem[] }
export type BankingOwner = { userId: string; tenantId: string; sessionId: string }
export type BankAccount = { id: string; name: string; holder: string; iban: string; bic: string; bank_name: string; skr_account: string; is_cash: boolean }
export type AccountMapping = { account_key: string; bank_account_id?: string; name?: string; skr_account?: string }
export type BankingFieldIssue = { path: string; message: string }
export const bankingRequestTimeout = 120_000
export const bankingInvalidationEvent = "va-banking-invalidated"

/**
 * Fachlicher Lesezugriff auf erfasste Umsätze und die dafür nötigen
 * Stammdaten. Bewusst nicht an die Owner-only-Bankverwaltung gekoppelt:
 * Mitglieder lesen Umsätze im Rahmen ihrer Mandantenrechte.
 */
export async function transactionsRequest<T>(path: string, options: { method?: "GET" | "POST"; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const allowed = path.startsWith("/v1/bookings") || path.startsWith("/v1/bank-accounts")
  if (!allowed) throw new Error("Ungültiger Umsatz-API-Pfad.")
  const timeout = AbortSignal.timeout(bankingRequestTimeout)
  const response = await apiFetch(path, {
    method: options.method ?? "GET", credentials: "same-origin", cache: "no-store", redirect: "error",
    signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
    ...(options.body !== undefined ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(options.body) } : {}),
  })
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    if (response.status === 401 || response.status === 403) invalidateBanking()
    throw new BankingApiError(response.status, typeof body.error === "string" ? body.error : "request_failed")
  }
  return response.json() as Promise<T>
}

export function invalidateBanking() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(bankingInvalidationEvent))
}
export function bankingCodeMessage(code: string): string | undefined {
  const messages: Record<string, string> = {
    preview_stale: "Die Importvorschau ist nicht mehr aktuell. Lade sie neu und prüfe die Auswahl erneut.",
    import_discarded: "Diese Vorschau wurde verworfen. Für neue Umsätze startest du einen neuen Abruf.",
    import_not_preview: "Nur offene Vorschauen lassen sich verwerfen. Lade den Import neu.",
    commit_conflict: "Dieser Importlauf wurde bereits mit einer anderen Auswahl übernommen. Lies den gespeicherten Import; aus diesem Lauf ist keine weitere Übernahme möglich.",
    transaction_not_importable: "Ein ausgewählter Umsatz kann nicht übernommen werden. Lade die Vorschau und prüfe den Status der ausgewählten Zeilen.",
    operation_active: "Für diesen Bankzugang läuft bereits ein Vorgang. Schließe zuerst den laufenden Vorgang ab.",
    operation_busy: "Der Bankvorgang verarbeitet noch eine Anfrage. Lies seinen gespeicherten Status, ohne die Anfrage erneut zu senden.",
    connection_busy: "Dieser Bankzugang wird gerade geändert. Warte das Ende der Änderung ab und lade dann neu.",
    account_mapping_changed: "Die Kontenzuordnung hat sich geändert. Prüfe die gespeicherten Kontenzuordnungen.",
    period_locked: "Der Zeitraum ist gesperrt. Umsätze mit diesem Datum lassen sich nicht mehr erfassen.",
    connection_reauthentication_required: "Die Zugangsdaten dieses Bankzugangs sind nicht mehr hinterlegt. Lege einen neuen Bankzugang an und ordne die Konten wieder zu.",
    connection_not_connected: "Dieser Bankzugang ist nicht verbunden. Schließe die Einrichtung unter Umsätze, Bankzugänge ab.",
    existing_bank_account_required: "Dieses Bankkonto ist bereits bekannt. Ordne das erhaltene Fachkonto zu, statt ein neues anzulegen.",
    bank_account_identity_mismatch: "Die Kontoidentität stimmt nicht mit dem bestehenden Fachkonto überein. Prüfe IBAN und Kontonummer.",
    bank_account_already_linked: "Dieses Fachkonto ist bereits aktiv zugeordnet. Pro Fachkonto ist nur eine aktive FinTS-Zuordnung möglich.",
    invalid_skr_account: "Das SKR-Bankkonto muss im SKR04-Kontenstamm vorhanden sein. Lass die optionale Angabe leer, wenn sie noch nicht feststeht.",
    invalid_date_range: "Der Zeitraum darf höchstens 366 Tage umfassen. Bitte Anfangs- und Enddatum prüfen.",
    connection_disconnected: "Der Bankzugang wurde getrennt. Lege einen neuen Bankzugang mit Bankadresse und Benutzerkennung an und ordne die Konten wieder zu.",
    fints_bank_rejected: "Die Bank hat den Vorgang abgelehnt. Prüfe Zugang und Freigabe bei deiner Bank, bevor du ausdrücklich einen neuen Versuch startest.",
    fints_unsupported_challenge: "Dieses optische oder strukturierte TAN-Verfahren wird nicht unterstützt. Bitte abbrechen und ein unterstütztes Verfahren wählen.",
    fints_tan_media_unavailable: "Für dieses TAN-Verfahren ist kein auswählbares Freigabegerät verfügbar. Bitte die Einrichtung bei deiner Bank prüfen.",
    fints_parse_error: "Die Umsatzdaten konnten nicht vollständig gelesen werden. Aus diesem Bankabruf werden keine Umsätze übernommen.",
    fints_protocol_error: "Die Bankantwort ist unvollständig oder nicht unterstützt. Der Bankabruf wird nicht übernommen.",
    fints_poll_limit: "Das Limit für App-Freigabeprüfungen wurde erreicht. Bitte den Vorgang schließen.",
    fints_account_unavailable: "Das gewählte Konto ist nicht eindeutig verfügbar oder unterstützt keinen EUR-Umsatzabruf.",
    fints_product_id_missing: "Bankabruf ist auf diesem Server nicht eingerichtet.",
    fints_single_process_required: "Bankabruf ist auf diesem Server nicht eingerichtet.",
    bank_source_validator_unavailable: "Die Bankoriginale lassen sich auf diesem Server gerade nicht prüfen. Es wurden keine Umsätze übernommen.",
    bank_source_invalid: "Die Bankoriginale sind unvollständig oder haben ein nicht unterstütztes Format. Es wurden keine Umsätze übernommen.",
    bank_source_storage_failed: "Die Bankoriginale konnten nicht gespeichert werden. Es wurden keine Umsätze übernommen.",
    session_expired: "Die Web-Sitzung ist abgelaufen. Bitte erneut anmelden.",
    credentials_missing: "Für diesen Bankzugang sind keine Zugangsdaten hinterlegt. Trage sie unter Einstellungen, Bankzugänge ein oder gib die PIN für diesen Abruf ein.",
    fints_credentials_key_missing: "Auf diesem Server fehlt der Schlüssel für Bankzugangsdaten (FINTS_CREDENTIALS_KEY). Zugangsdaten lassen sich hier nicht hinterlegen.",
    fints_credentials_key_changed: "Die hinterlegten Zugangsdaten passen nicht mehr zum Serverschlüssel. Trage sie neu ein.",
    fints_credentials_unreadable: "Die hinterlegten Zugangsdaten lassen sich nicht lesen. Trage sie neu ein.",
    statement_unreadable: "Die Datei ist kein vollständiger Kontoauszug im Format CAMT.052 oder CAMT.053 (XML).",
    statement_zipped: "Das ist eine ZIP-Datei. Entpacke sie und lade die XML-Dateien darin einzeln hoch.",
    statement_ledger_account_missing: "In deinem Kontenrahmen ist kein Bankkonto von 1800 bis 1889 mehr frei. Lege dort zuerst ein weiteres an.",
    statement_account_ambiguous: "Der Auszug lässt sich keinem einzelnen Bankkonto zuordnen. Die IBAN muss in der Datei und in deinen Bankkonten genau einmal vorkommen.",
    statement_account_unknown: "Zu der IBAN in diesem Auszug gibt es noch kein Bankkonto. Gib ihm einen Namen, dann wird es angelegt.",
    statement_account_vivid: "Dieses Konto wird bereits über Vivid abgerufen. Ein Auszug würde dieselben Umsätze doppelt anlegen.",
    statement_iban_unsupported: "Auszüge lassen sich bisher nur für Konten mit deutscher IBAN hochladen.",
    session_required: "Das geht nur mit deiner Web-Sitzung als Inhaber.",
  }
  return Object.hasOwn(messages, code) ? messages[code] : undefined
}
export class BankingApiError extends Error {
  constructor(public status: number, public code: string, public fields: BankingFieldIssue[] = []) {
    // Never reflect arbitrary bank or transport messages that could contain credentials.
    super(bankingCodeMessage(code) ?? (status === 401 ? "Deine Sitzung ist abgelaufen. Bitte erneut anmelden."
      : status === 403 ? "Das darf nur der Inhaber."
      : status === 409 ? "Die Anfrage wurde abgelehnt, der Grund ist nicht bekannt. Sende sie nicht unverändert noch einmal."
      : status === 410 ? "Der Bankvorgang ist abgelaufen. Die temporären Zugangsdaten wurden verworfen."
      : status === 422 ? "Die Bank oder Eingabeprüfung hat den Vorgang abgelehnt. Prüfe Bankadresse, Zugang und die gewählte Freigabe. Kein automatischer Anmeldeversuch erfolgt."
      : status === 503 ? "Bankabruf ist gerade nicht verfügbar."
      : status === 404 ? "Dieser Bankvorgang ist nicht mehr verfügbar."
      : "Die Bankanfrage konnte nicht bestätigt werden. Prüfe den gespeicherten Stand, bevor du einen neuen Vorgang startest."))
  }
}
export function bankingError(error: unknown): string {
  return error instanceof Error && error.name === "Error" ? error.message : "Die Verbindung wurde unterbrochen oder hat das Zeitlimit erreicht. Prüfe den gespeicherten Stand. Die Anmeldung wird nicht automatisch wiederholt."
}
export async function bankingRequest<T>(path: string, options: { method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; body?: unknown; signal?: AbortSignal; keepalive?: boolean } = {}): Promise<T> {
  if (!path.startsWith("/v1/banking/") && path !== "/v1/bank-accounts" && !path.startsWith("/v1/bank-accounts?")) throw new Error("Ungültiger Banking-API-Pfad.")
  const timeout = AbortSignal.timeout(bankingRequestTimeout)
  const response = await apiFetch(path, {
    method: options.method ?? "GET", credentials: "same-origin", cache: "no-store", redirect: "error",
    signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
    keepalive: options.keepalive ?? false,
    ...(options.body instanceof FormData ? { body: options.body } : options.body !== undefined ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(options.body) } : {}),
  })
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    if (response.status === 401 || response.status === 403) invalidateBanking()
    throw new BankingApiError(response.status, typeof body.error === "string" ? body.error : "request_failed")
  }
  return response.json() as Promise<T>
}
// Fresh session read, shared with every other owner check in the same tick.
export async function currentBankingOwner(expectedUserId: string, expectedOwner?: BankingOwner, signal?: AbortSignal): Promise<BankingOwner> {
  const timeout = AbortSignal.timeout(10_000)
  const { data, error } = await readAuthSession(signal ? AbortSignal.any([signal, timeout]) : timeout)
  if (error) {
    if (error.status === 401 || error.status === 403) invalidateBanking()
    throw new BankingApiError(error.status, "session_unavailable")
  }
  const user = data?.user as { id?: string; tenantId?: string; disabled?: boolean } | undefined
  const session = data?.session as { id?: string; expiresAt?: string | Date } | undefined
  // The auth client revives ISO dates; accept both forms with identical meaning.
  if (!user?.id || !user.tenantId || user.disabled || !session?.id || (session.expiresAt && new Date(session.expiresAt).getTime() <= Date.now()) || user.id !== expectedUserId || (expectedOwner && (expectedOwner.userId !== user.id || expectedOwner.tenantId !== user.tenantId || expectedOwner.sessionId !== session.id))) {
    invalidateBanking()
    throw new Error("Sitzung, Konto oder Unternehmen geändert. Bankdaten wurden verworfen. Bitte die Seite neu öffnen.")
  }
  return { userId: user.id, tenantId: user.tenantId, sessionId: session.id }
}
/** Nutzertext für `status.configured === false`. Die Ursache gehört höchstens in „Technische Angaben“. */
export function bankingConfigurationMessage(reason?: string | null) {
  return reason === "fints_single_process_required" ? "Bankabruf ist auf diesem Server nicht passend eingerichtet." : "Bankabruf ist auf diesem Server nicht eingerichtet."
}
/** Technische Ursache für das aufklappbare Detail, nie im Fließtext. */
export function bankingConfigurationDetail(reason: string | null | undefined): string | null {
  return reason === "fints_product_id_missing" ? "FinTS-Produkt-ID fehlt (fints_product_id_missing)."
    : reason === "fints_single_process_required" ? "FinTS braucht genau einen API-Prozess (FINTS_API_REPLICAS=1)."
    : reason ? reason : null
}
/** `confirm` runs right after each page is dispatched and settles with it. */
export async function loadBankConnections(signal?: AbortSignal, confirm?: () => Promise<unknown>): Promise<BankConnection[]> {
  const all = new Map<string, BankConnection>()
  for (let page = 1; page <= 100; page++) {
    const read = bankingRequest<PageResult<BankConnection>>(`/v1/banking/connections?page=${page}&limit=100`, { signal })
    const data = confirm ? await confirmedRead(read, confirm()) : await read
    if (!Array.isArray(data.items) || !Number.isInteger(data.total) || data.total < data.items.length) throw new Error("Die Liste der Bankzugänge ist unvollständig.")
    data.items.forEach((item) => all.set(item.id, item))
    if (all.size === data.total) return [...all.values()]
    if (!data.items.length || all.size > data.total) break
  }
  throw new Error("Die Liste der Bankzugänge hat sich geändert oder ist unvollständig. Bitte neu laden.")
}
export function endpointHost(value: string): string | null {
  try {
    const url = new URL(value)
    if (url.protocol !== "https:" || url.username || url.password || url.hash || url.port || !url.hostname.includes(".") || url.hostname.endsWith(".")) return null
    if (/^(?:localhost|.*\.localhost|.*\.local|.*\.internal)$/.test(url.hostname) || /^[\d.]+$/.test(url.hostname) || url.hostname.includes(":")) return null
    return url.hostname
  } catch { return null }
}
export function validateBankConnection(value: { name: string; bank_id: string; bank_url: string; user_id: string }): Record<string, string> {
  const issues: Record<string, string> = {}
  if (!value.name.trim()) issues.name = "Gib einen Namen für diesen Bankzugang ein."
  if (!/^\d{8}$/.test(value.bank_id)) issues.bank_id = "Die Bankleitzahl muss exakt acht Ziffern enthalten."
  if (!endpointHost(value.bank_url)) issues.bank_url = "Gib den offiziellen öffentlichen HTTPS-FinTS-Endpunkt ohne Zugangsdaten, Fragment oder Sonderport ein."
  if (!value.user_id.trim()) issues.user_id = "Gib die Onlinebanking-Benutzerkennung ein."
  return issues
}
export function decoupledDelay(operation: BankOperation): number | null {
  const delay = operation.challenge?.retry_after_ms
  return operation.state === "approval_pending" && operation.challenge?.decoupled === true && typeof delay === "number" && Number.isFinite(delay) && delay >= 0 ? Math.max(1000, delay) : null
}
export function activeBankOperation(operation: BankOperation) {
  return !["failed", "expired", "cancelled", "completed", "preview_ready"].includes(operation.state)
}
export function accountMappingError(accounts: DiscoveredAccount[], mappings: AccountMapping[], existing: BankAccount[], connections: BankConnection[], connectionId: string): string | null {
  if (!mappings.length) return "Wähle mindestens ein eigenes Bankkonto ausdrücklich aus."
  const seen = new Set<string>()
  for (const mapping of mappings) {
    const account = accounts.find((item) => item.account_key === mapping.account_key)
    if (!account || account.currency !== "EUR" || !account.can_sync) return "Nur abrufbare eigene EUR-Konten können zugeordnet werden."
    if (seen.has(mapping.account_key)) return "Ein Bankkonto wurde mehrfach ausgewählt."
    seen.add(mapping.account_key)
    if (mapping.bank_account_id) {
      const target = existing.find((item) => item.id === mapping.bank_account_id && !item.is_cash)
      if (!target || target.iban && target.iban.replace(/\s/g, "").toUpperCase() !== account.iban.replace(/\s/g, "").toUpperCase()) return "Die IBAN des bestehenden Fachkontos muss mit dem eigenen Bankkonto übereinstimmen."
      if (mappings.filter((item) => item.bank_account_id === mapping.bank_account_id).length > 1) return "Ein Fachkonto kann nur einem Bankkonto zugeordnet sein."
      if (connections.some((connection) => connection.status !== "disconnected" && connection.id !== connectionId && connection.accounts.some((item) => item.bank_account_id === mapping.bank_account_id))) return "Dieses Fachkonto gehört schon zu einem anderen aktiven Bankzugang."
    } else if (!mapping.name?.trim()) return "Gib für jedes neue Fachkonto einen Namen ein."
    else if (mapping.skr_account && !/^\d{4,8}$/.test(mapping.skr_account)) return "Das optionale SKR-Konto muss vier bis acht Ziffern enthalten."
  }
  return null
}

export function bankCode(value:string) {
  const number = value.replace(/\s/g,"").toUpperCase()
  if (/^\d{8}$/.test(number)) return number
  if (!/^DE\d{20}$/.test(number)) return ""
  const checksum = BigInt(number.slice(4) + "1314" + number.slice(2,4))
  return checksum % 97n === 1n ? number.slice(4,12) : ""
}
