export type ClosingStatus = "prepared" | "approved_preparation" | "rejected"
export type ClosingEventType = "approved_preparation" | "rejected"

export type ClosingBlockingIssue = { code: string; action: string; ids?: string[] }
export type ClosingDecision = { kind: string; document_id: string; note: string; amount?: number }
export type ClosingDocument = { document_id: string; content_sha256: string; bytes: number; filename: string | null }
export type ClosingEvent = {
  id: string
  type: ClosingEventType
  document_id: string
  created_at: string
  reference: string
  note: string
  created_by: string
}

export type ClosingRecord = {
  id: string
  year: number
  version: number
  replaces_id: string | null
  reason: string
  created_by: string
  created_at: string
  snapshot_hash: string
  source_hash: string
  status: ClosingStatus
  blocking_issues: ClosingBlockingIssue[]
  decisions: ClosingDecision[]
  documents: ClosingDocument[]
  events: ClosingEvent[]
  source_booking_ids: string[]
}

export type ClosingList = { data: ClosingRecord[]; total: number; page: number; limit: number }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isClosingId(value: string): boolean {
  return UUID_RE.test(value.trim())
}

function parseBlockingIssue(value: unknown): ClosingBlockingIssue {
  if (!isRecord(value) || typeof value.code !== "string" || typeof value.action !== "string")
    throw new Error("Der Abschlussstand enthält einen ungültigen Prüfpunkt.")
  const ids = value.ids === undefined ? undefined : Array.isArray(value.ids) ? value.ids.filter((id): id is string => typeof id === "string") : undefined
  return ids ? { code: value.code, action: value.action, ids } : { code: value.code, action: value.action }
}

function parseDecision(value: unknown): ClosingDecision {
  if (!isRecord(value) || typeof value.kind !== "string" || typeof value.document_id !== "string" || typeof value.note !== "string")
    throw new Error("Der Abschlussstand enthält eine ungültige Abschlussentscheidung.")
  return typeof value.amount === "number" && Number.isSafeInteger(value.amount)
    ? { kind: value.kind, document_id: value.document_id, note: value.note, amount: value.amount }
    : { kind: value.kind, document_id: value.document_id, note: value.note }
}

function parseDocument(value: unknown): ClosingDocument {
  if (!isRecord(value) || typeof value.document_id !== "string" || typeof value.content_sha256 !== "string" || typeof value.bytes !== "number" || !Number.isSafeInteger(value.bytes))
    throw new Error("Der Abschlussstand enthält ein ungültiges Abschlussdokument.")
  const bytes = value.bytes
  const metadata = isRecord(value.metadata) ? value.metadata : null
  const filename = metadata && typeof metadata.filename === "string" && metadata.filename ? metadata.filename : null
  return { document_id: value.document_id, content_sha256: value.content_sha256, bytes, filename }
}

function parseEvent(value: unknown): ClosingEvent {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    (value.type !== "approved_preparation" && value.type !== "rejected") ||
    typeof value.document_id !== "string" ||
    typeof value.created_at !== "string" ||
    typeof value.reference !== "string" ||
    typeof value.note !== "string" ||
    typeof value.created_by !== "string"
  )
    throw new Error("Der Abschlussstand enthält ein ungültiges Abschlussereignis.")
  return { id: value.id, type: value.type, document_id: value.document_id, created_at: value.created_at, reference: value.reference, note: value.note, created_by: value.created_by }
}

export function parseClosing(value: unknown): ClosingRecord {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.year !== "number" || !Number.isInteger(value.year))
    throw new Error("Der Abschlussstand konnte nicht bestätigt werden.")
  if (!isRecord(value.snapshot)) throw new Error("Der Abschlussstand enthält keinen gültigen Snapshot.")
  const snapshot = value.snapshot
  const blocking = Array.isArray(snapshot.blocking_issues) ? snapshot.blocking_issues.map(parseBlockingIssue) : []
  const decisions = Array.isArray(snapshot.decisions) ? snapshot.decisions.map(parseDecision) : []
  const documents = Array.isArray(value.documents) ? value.documents.map(parseDocument) : []
  const events = Array.isArray(value.events) ? value.events.map(parseEvent) : []
  const status = value.status === "approved_preparation" || value.status === "rejected" ? value.status : "prepared"
  return {
    id: value.id,
    year: value.year,
    version: typeof value.version === "number" ? value.version : 0,
    replaces_id: typeof value.replaces_id === "string" ? value.replaces_id : null,
    reason: typeof value.reason === "string" ? value.reason : "",
    created_by: typeof value.created_by === "string" ? value.created_by : "",
    created_at: typeof value.created_at === "string" ? value.created_at : "",
    snapshot_hash: typeof value.snapshot_hash === "string" ? value.snapshot_hash : "",
    source_hash: typeof value.source_hash === "string" ? value.source_hash : "",
    status,
    blocking_issues: blocking,
    decisions,
    documents,
    events,
    source_booking_ids: Array.isArray(value.source_booking_ids) ? value.source_booking_ids.filter((id): id is string => typeof id === "string") : [],
  }
}

function parseClosingList(value: unknown): ClosingList {
  if (!isRecord(value) || !Array.isArray(value.data) || typeof value.total !== "number")
    throw new Error("Die Abschlussliste konnte nicht bestätigt werden.")
  return {
    data: value.data.map(parseClosing),
    total: value.total,
    page: typeof value.page === "number" ? value.page : 1,
    limit: typeof value.limit === "number" ? value.limit : 25,
  }
}

const closingMessages: Record<string, string> = {
  closing_version_conflict: "Es gibt bereits eine neuere Abschlussversion für dieses Jahr. Lade die Liste neu und lege eine Folgeversion der aktuellen Version an.",
  closing_stale: "Der Abschlussstand ist nicht mehr aktuell: Der Buchungsstand hat sich geändert oder der Rechnerstand wurde aktualisiert. Lege eine neue Abschlussversion an.",
  closing_blocked: "Der Abschluss ist durch offene Prüfpunkte blockiert. Kläre zuerst die aufgeführten Sperrgründe in den Buchungen und Originalen.",
  closing_event_conflict: "Für diese Abschlussversion wurde bereits eine Entscheidung erfasst. Eine Korrektur braucht eine neue Version.",
  closing_capture_unverifiable: "Der zugrunde liegende Buchungsstand kann derzeit nicht verlässlich geprüft werden. Versuche es später erneut.",
  closing_evidence_invalid: "Das gespeicherte Abschlussdokument stimmt nicht mit seinem Prüfsummennachweis überein und wurde nicht ausgeliefert.",
  closing_busy: "Der Abschluss wird gerade verarbeitet. Prüfe gleich den gespeicherten Stand, ohne den Auftrag erneut zu senden.",
  owner_only: "Nur die Eigentümerrolle kann Abschlüsse erzeugen oder Abschlussentscheidungen erfassen.",
  period_locked: "Eine beteiligte Periode ist gesperrt. Buchungen in gesperrten Monaten werden serverseitig abgelehnt.",
  not_found: "Dieser Abschluss wurde nicht gefunden. Lade die Liste neu.",
  bad_period: "Der Zeitraum muss im Format JJJJ-MM angegeben sein.",
}

export class ClosingApiError extends Error {
  constructor(public status: number, public code: string, public blockingIssues: ClosingBlockingIssue[] = []) {
    super(
      Object.hasOwn(closingMessages, code)
        ? closingMessages[code]
        : status === 401
          ? "Deine Sitzung ist abgelaufen. Bitte erneut anmelden."
          : status === 403
            ? "Dir fehlt die Berechtigung für diesen Vorgang."
            : status === 404
              ? "Dieser Abschluss wurde nicht gefunden. Lade die Liste neu."
              : status === 409
                ? "Der Vorgang wurde abgelehnt, weil sich der Stand geändert hat. Lade neu und prüfe die aktuelle Version."
                : status === 400 || status === 422
                  ? "Die Angaben wurden abgelehnt. Prüfe Jahr, Begründung und Dokument-IDs."
                  : `Die Anfrage ist fehlgeschlagen (${status}).`
    )
  }
}

export function closingError(error: unknown): string {
  return error instanceof Error && error.name === "Error"
    ? error.message
    : "Die Verbindung wurde unterbrochen. Prüfe den gespeicherten Stand, bevor du es erneut versuchst."
}

async function request<T>(path: string, signal: AbortSignal, method = "GET", body?: object): Promise<T> {
  const response = await fetch(path, {
    method,
    credentials: "same-origin",
    mode: "same-origin",
    redirect: "error",
    cache: "no-store",
    signal,
    ...(body ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } } : {}),
  })
  if (!response.ok) {
    const details = await response.json().catch(() => ({}))
    const blocking = isRecord(details) && Array.isArray(details.blocking_issues) ? details.blocking_issues.map(parseBlockingIssue) : []
    throw new ClosingApiError(response.status, typeof details?.error === "string" ? details.error : "request_failed", blocking)
  }
  return response.json() as Promise<T>
}

export async function listClosings(signal: AbortSignal, options: { year?: number; page?: number; limit?: number } = {}): Promise<ClosingList> {
  const params = new URLSearchParams()
  if (options.year !== undefined) params.set("year", String(options.year))
  if (options.page !== undefined) params.set("page", String(options.page))
  if (options.limit !== undefined) params.set("limit", String(options.limit))
  const query = params.size ? `?${params.toString()}` : ""
  return parseClosingList(await request<unknown>(`/v1/closings${query}`, signal))
}

export async function readClosing(id: string, signal: AbortSignal): Promise<ClosingRecord> {
  if (!isClosingId(id)) throw new ClosingApiError(400, "not_found")
  return parseClosing(await request<unknown>(`/v1/closings/${encodeURIComponent(id.trim())}`, signal))
}

export async function createClosing(input: { year: number; reason: string; replaces_id?: string }, signal: AbortSignal): Promise<ClosingRecord> {
  if (!Number.isInteger(input.year) || input.year < 1900 || input.year > 9998) throw new ClosingApiError(400, "bad_request")
  if (!input.reason.trim()) throw new ClosingApiError(400, "bad_request")
  const replaces = input.replaces_id?.trim()
  if (replaces && !isClosingId(replaces)) throw new ClosingApiError(400, "bad_request")
  return parseClosing(
    await request<unknown>("/v1/closings", signal, "POST", {
      year: input.year,
      reason: input.reason.trim(),
      ...(replaces ? { replaces_id: replaces } : {}),
    })
  )
}

export async function addClosingEvent(
  id: string,
  input: { type: ClosingEventType; document_id: string; reference: string; note: string },
  signal: AbortSignal
): Promise<ClosingRecord> {
  if (!isClosingId(id)) throw new ClosingApiError(400, "not_found")
  if (!isClosingId(input.document_id) || !input.reference.trim() || !input.note.trim()) throw new ClosingApiError(400, "bad_request")
  return parseClosing(
    await request<unknown>(`/v1/closings/${encodeURIComponent(id.trim())}/events`, signal, "POST", {
      type: input.type,
      document_id: input.document_id.trim(),
      reference: input.reference.trim(),
      note: input.note.trim(),
    })
  )
}

export async function downloadClosingDocument(closingId: string, documentId: string, signal: AbortSignal): Promise<{ blob: Blob; filename: string }> {
  if (!isClosingId(closingId) || !isClosingId(documentId)) throw new ClosingApiError(400, "not_found")
  const response = await fetch(`/v1/closings/${encodeURIComponent(closingId.trim())}/documents/${encodeURIComponent(documentId.trim())}`, {
    method: "GET",
    credentials: "same-origin",
    mode: "same-origin",
    redirect: "error",
    cache: "no-store",
    signal,
  })
  if (!response.ok) {
    const details = await response.json().catch(() => ({}))
    throw new ClosingApiError(response.status, typeof details?.error === "string" ? details.error : "request_failed")
  }
  const blob = await response.blob()
  const disposition = response.headers.get("Content-Disposition") ?? ""
  const match = /filename="([^"]+)"/.exec(disposition)
  return { blob, filename: match?.[1] && match[1].includes(".") ? match[1] : `abschlussdokument-${documentId.trim()}.bin` }
}
