export const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/

export type Period = {
  period: string
  locked: boolean
  locked_at: string | null
  locked_by: string | null
  note: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

export function isPeriodValue(value: string): boolean {
  return PERIOD_RE.test(value.trim())
}

export function parsePeriod(value: unknown): Period {
  if (!isRecord(value) || typeof value.period !== "string" || !PERIOD_RE.test(value.period))
    throw new Error("Die Periodenliste enthält einen ungültigen Zeitraum.")
  if (typeof value.locked !== "boolean") throw new Error("Die Periodenliste enthält einen ungültigen Sperrstatus.")
  return {
    period: value.period,
    locked: value.locked,
    locked_at: value.locked_at === null || value.locked_at === undefined ? null : String(value.locked_at),
    locked_by: value.locked_by === null || value.locked_by === undefined ? null : String(value.locked_by),
    note: typeof value.note === "string" ? value.note : "",
  }
}

function parsePeriodList(value: unknown): Period[] {
  if (!Array.isArray(value)) throw new Error("Die Periodenliste konnte nicht bestätigt werden.")
  const periods = value.map(parsePeriod)
  if (new Set(periods.map((period) => period.period)).size !== periods.length)
    throw new Error("Die Periodenliste enthält doppelte Zeiträume.")
  return periods
}

const periodMessages: Record<string, string> = {
  period_lock_preview_required: "Diese Periode enthält Entwürfe. Öffne die Periodenvorschau und bestätige die vollständige Auswahl.",
  period_lock_changed: "Die Periodenvorschau hat sich geändert. Lade die vollständige Auswahl neu und prüfe sie erneut.",
  period_lock_blocked: "Die Periode enthält fachliche Blocker. Prüfe die Hinweise zu jeder betroffenen Buchung.",
  idempotency_conflict: "Der Auftragsschlüssel gehört zu einem anderen Inhalt. Nur den gespeicherten Auftrag prüfen, keinen neuen Schlüssel erzeugen.",
  period_lock_version_unsupported: "Diese Version der Periodensperre wird nicht unterstützt. Bitte die Anwendung aktualisieren.",
  bad_period: "Der Zeitraum muss im Format JJJJ-MM angegeben sein, zum Beispiel 2026-01.",
  period_reason_required: "Zum Entsperren ist eine Begründung erforderlich. Sie wird als Audit-Grund gespeichert.",
  period_locked: "Diese Periode ist gesperrt. Buchungen mit Buchungs- oder Steuerdatum in diesem Monat werden serverseitig abgelehnt.",
  not_found: "Dieser Zeitraum wurde nicht gefunden. Lade die Liste neu.",
  owner_only: "Nur die Eigentümerrolle kann Perioden sperren oder entsperren.",
}

export class PeriodApiError extends Error {
  constructor(public status: number, public code: string) {
    super(
      Object.hasOwn(periodMessages, code)
        ? periodMessages[code]
        : status === 401
          ? "Deine Sitzung ist abgelaufen. Bitte erneut anmelden."
          : status === 403
            ? "Dir fehlt die Berechtigung für diesen Vorgang."
            : status === 404
              ? "Dieser Zeitraum wurde nicht gefunden. Lade die Liste neu."
              : status === 400 || status === 422
                ? "Die Angaben wurden abgelehnt. Prüfe Zeitraum und Begründung."
                : `Die Anfrage ist fehlgeschlagen (${status}).`
    )
  }
}

export function periodError(error: unknown): string {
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
    throw new PeriodApiError(response.status, typeof details?.error === "string" ? details.error : "request_failed")
  }
  return response.json() as Promise<T>
}

export async function listPeriods(signal: AbortSignal): Promise<Period[]> {
  return parsePeriodList(await request<unknown>("/v1/periods", signal))
}

export async function lockPeriod(period: string, note: string | undefined, signal: AbortSignal): Promise<Period> {
  const normalized = period.trim()
  if (!isPeriodValue(normalized)) throw new PeriodApiError(400, "bad_period")
  const trimmed = note?.trim()
  return parsePeriod(await request<unknown>(`/v1/periods/${encodeURIComponent(normalized)}/lock`, signal, "POST", trimmed ? { note: trimmed } : {}))
}

export async function unlockPeriod(period: string, reason: string, signal: AbortSignal): Promise<Period> {
  const normalized = period.trim()
  if (!isPeriodValue(normalized)) throw new PeriodApiError(400, "bad_period")
  if (!reason.trim()) throw new PeriodApiError(400, "period_reason_required")
  return parsePeriod(
    await request<unknown>(`/v1/periods/${encodeURIComponent(normalized)}/unlock`, signal, "POST", { reason: reason.trim() })
  )
}
