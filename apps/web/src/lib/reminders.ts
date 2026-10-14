"use client"

export type ReminderLevel = 1 | 2 | 3

export type Reminder = {
  id: string
  invoice_id: string
  invoice_number: string | null
  level: ReminderLevel
  sent_at: string
  notes: string
  archived?: boolean
  archived_at?: string | null
  can_delete?: boolean
  delete_block_reason?: string | null
}

export type DuePreviewItem = {
  invoice_id: string
  number: string
  due_date: string | null
  status: string
  remaining: number
  remaining_eur: string
  overdue: boolean
  reminders_sent: number
  suggested_level: ReminderLevel | null
  reminder_blocked_reason: "pending_tax_completion_required" | null
  delivery_notice: string | null
}

export type ReminderInput = {
  invoice_id: string
  level: ReminderLevel
  sent_at?: string
  notes?: string
}

export type ReminderUpdate = {
  level?: ReminderLevel
  sent_at?: string
  notes?: string
}

export const reminderLevels: { value: ReminderLevel; label: string; short: string }[] = [
  { value: 1, label: "Zahlungserinnerung", short: "Stufe 1" },
  { value: 2, label: "Mahnung", short: "Stufe 2" },
  { value: 3, label: "Letzte Mahnung", short: "Stufe 3" },
]

export function reminderLevelLabel(level: number): string {
  return reminderLevels.find((entry) => entry.value === level)?.label ?? `Stufe ${level}`
}

export class ReminderApiError extends Error {
  constructor(
    public status: number,
    public code: string,
  ) {
    super(
      status === 401
        ? "Deine Sitzung ist abgelaufen. Bitte melde dich erneut an."
        : status === 403
          ? "Dir fehlt die Berechtigung für diesen Vorgang."
          : status === 404
            ? "Diese Mahnung oder die zugehörige Rechnung ist nicht mehr verfügbar. Bitte die Übersicht neu laden."
            : status === 429
              ? "Zu viele Anfragen. Bitte kurz warten und den gespeicherten Stand prüfen."
              : code === "invalid_level"
                ? "Die Mahnstufe ist ungültig. Zulässig sind Stufe 1 (Zahlungserinnerung), Stufe 2 (Mahnung) und Stufe 3 (letzte Mahnung)."
                : code === "pending_tax_completion_required"
                  ? "Für diese Rechnung ist erst die Steuernummer-Ergänzung abzuschließen, bevor eine Mahnung angelegt werden kann."
                  : code === "invoice_not_found"
                    ? "Die zugehörige Rechnung wurde nicht gefunden. Bitte eine andere Rechnung wählen."
                    : code === "reminder_send_history"
                      ? "Diese Mahnung wurde bereits per E-Mail versendet. Sie lässt sich nicht mehr ändern oder löschen."
                      : status === 409
                      ? "Der Stand hat sich geändert oder der Vorgang ist geschützt. Bitte die aktuelle Übersicht laden, statt alte Angaben zu überschreiben."
                      : status === 400 || status === 422
                        ? "Die Angaben wurden abgelehnt. Bitte Rechnung, Mahnstufe und Mahndatum prüfen."
                        : status >= 500
                          ? "Die Anfrage ist wegen eines Serverfehlers nicht bestätigt. Bitte den gespeicherten Stand prüfen, bevor du es erneut versuchst."
                          : `Die Anfrage wurde abgelehnt (${status}, ${code}).`,
    )
  }
}

export function reminderError(error: unknown): string {
  return error instanceof Error && error.name === "Error"
    ? error.message
    : "Die Verbindung wurde unterbrochen. Bitte den gespeicherten Stand prüfen."
}

export async function reminderRequest<T>(
  path: string,
  options: {
    method?: "GET" | "POST" | "PUT" | "DELETE"
    body?: unknown
    signal?: AbortSignal
  } = {},
): Promise<T> {
  const response = await fetch(path, {
    method: options.method ?? "GET",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal: options.signal ?? AbortSignal.timeout(15000),
    ...(options.body
      ? {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(options.body),
        }
      : {}),
  })
  if (!response.ok) {
    const error = await response.json().catch(() => ({}))
    throw new ReminderApiError(
      response.status,
      typeof error.error === "string" ? error.error : "request_failed",
    )
  }
  if (response.status === 204) return undefined as T
  return response.json() as Promise<T>
}

const idPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function assertReminder(value: unknown): Reminder {
  const reminder = value as Reminder | null
  if (
    !reminder ||
    typeof reminder.id !== "string" ||
    typeof reminder.invoice_id !== "string" ||
    ![1, 2, 3].includes(reminder.level) ||
    typeof reminder.sent_at !== "string" ||
    typeof reminder.notes !== "string" ||
    (reminder.invoice_number !== null && typeof reminder.invoice_number !== "string")
  )
    throw new Error("Die Mahndaten konnten nicht bestätigt werden. Bitte die Übersicht neu laden.")
  return reminder
}

export function assertReminderList(value: unknown): Reminder[] {
  if (!Array.isArray(value)) throw new Error("Die Mahnliste konnte nicht bestätigt werden.")
  return value.map(assertReminder)
}

export function assertDuePreview(value: unknown): DuePreviewItem[] {
  if (!Array.isArray(value)) throw new Error("Die Fälligkeitsvorschau konnte nicht bestätigt werden.")
  for (const row of value) {
    const item = row as DuePreviewItem | null
    if (
      !item ||
      typeof item.invoice_id !== "string" ||
      !idPattern.test(item.invoice_id) ||
      typeof item.number !== "string" ||
      typeof item.overdue !== "boolean" ||
      typeof item.remaining !== "number" ||
      typeof item.reminders_sent !== "number" ||
      (item.suggested_level !== null && ![1, 2, 3].includes(item.suggested_level))
    )
      throw new Error("Die Fälligkeitsvorschau konnte nicht bestätigt werden.")
  }
  return value as DuePreviewItem[]
}
