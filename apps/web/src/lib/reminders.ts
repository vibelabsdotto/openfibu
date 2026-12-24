import {apiFetch} from "./changes"

export type ReminderLevel = 1 | 2 | 3

export type ReminderAttempt = {
  attempt: string
  idempotency_key: string
  to: string
  cc: string[]
  bcc: string[]
  status: "sending" | "unknown" | "failed" | "provider_accepted"
  provider_message_id: string | null
  started_at: string
  evidence?: { remaining_eur?: string; level?: number }
}

export type Reminder = {
  id: string
  invoice_id: string
  invoice_number: string | null
  level: ReminderLevel
  /** Null until the e-mail was accepted; marked reminders carry their own date. */
  sent_at: string | null
  notes: string
  archived?: boolean
  archived_at?: string | null
  can_delete?: boolean
  delete_block_reason?: string | null
  send_attempts?: ReminderAttempt[]
  delivery_status?: ReminderAttempt["status"] | "not_sent"
}

export type DuePreviewItem = {
  invoice_id: string
  number: string
  due_date: string | null
  status: string
  /** False: issued but never sent. The overdue tab offers „Rechnung senden“ instead of a reminder. */
  sent: boolean
  remaining: number
  remaining_eur: string
  overdue: boolean
  reminders_sent: number
  last_reminder_at: string | null
  buyer_name: string | null
  buyer_email: string | null
  suggested_level: ReminderLevel | null
  reminder_blocked_reason: "pending_tax_completion_required" | "invoice_not_sent" | null
  delivery_notice: string | null
}

export type ReminderPreview = {
  invoice_id: string
  invoice_number: string
  level: ReminderLevel
  label: string
  to: string
  cc: string[]
  bcc: string[]
  subject: string
  text: string
  due_date: string | null
  remaining: number
  remaining_eur: string
}

export const reminderLevels: { value: ReminderLevel; label: string; short: string }[] = [
  { value: 1, label: "Zahlungserinnerung", short: "Stufe 1" },
  { value: 2, label: "Mahnung", short: "Stufe 2" },
  { value: 3, label: "Letzte Mahnung", short: "Stufe 3" },
]

export function reminderLevelLabel(level: number): string {
  return reminderLevels.find((entry) => entry.value === level)?.label ?? `Stufe ${level}`
}

/** Knopf in Liste und Drawer: Stufe 1 erinnert, ab Stufe 2 wird gemahnt. */
export function remindActionLabel(level: number | null | undefined): string {
  return !level || level <= 1 ? "Erinnern" : "Mahnen"
}

/** Zustand einer gespeicherten Mahnung für Verlauf und Liste. */
export function reminderState(reminder: Reminder): "sent" | "marked" | "sending" | "unknown" | "failed" {
  const attempts = reminder.send_attempts ?? []
  const last = attempts.at(-1)
  if (attempts.some((attempt) => attempt.status === "provider_accepted")) return "sent"
  if (last && last.status !== "failed") return last.status === "sending" ? "sending" : "unknown"
  return reminder.sent_at ? "marked" : "failed"
}

export function reminderStateLabel(reminder: Reminder): string {
  switch (reminderState(reminder)) {
    case "sent": return "Versendet"
    case "marked": return "Als gemahnt markiert"
    case "sending": return "Versand läuft"
    case "unknown": return "Versand unklar"
    default: return "Nicht versendet"
  }
}

const messages: Record<string, string> = {
  invalid_level: "Die Mahnstufe ist ungültig. Zulässig sind Zahlungserinnerung, Mahnung und letzte Mahnung.",
  pending_tax_completion_required: "Schließe zuerst die Steuerergänzung der Rechnung ab.",
  invoice_not_found: "Die Rechnung wurde nicht gefunden.",
  reminder_send_history: "Diese Mahnung wurde per E-Mail versendet. Sie lässt sich nicht mehr ändern oder löschen.",
  reminder_not_sendable: "Mahnen lassen sich nur versendete, überfällige Rechnungen mit offenem Betrag.",
  reminder_level_already_sent: "Diese Stufe ging schon raus. Wähle die nächste Stufe oder bestätige, dass du sie erneut senden willst.",
  invalid_sent_at: "Das Datum ist ungültig. Gib ein Datum im Kalender an.",
  sent_at_in_future: "Das Datum liegt in der Zukunft. Gib ein Datum bis heute an.",
  invalid_idempotency_key: "Die Anfrage war unvollständig. Schließe den Drawer und versuche es erneut.",
  reminder_send_blocked: "Für diese Rechnung läuft schon ein Versand oder sein Stand ist unklar. Prüfe den Versandstand.",
  reminder_send_changed: "Zahlungs- oder Rechnungsstand haben sich geändert. Es ging keine E-Mail raus.",
  missing_recipient: "Bitte eine Empfängeradresse angeben.",
  invalid_recipient: "Mindestens eine Adresse ist ungültig.",
  duplicate_recipient: "Eine Adresse wurde mehrfach angegeben.",
  copy_limit_exceeded: "CC und BCC dürfen zusammen höchstens zehn Adressen enthalten.",
  recipient_not_allowed: "Diese Adresse ist nicht freigegeben. Gesendet wird an die E-Mail-Adresse des Kunden.",
  email_daily_limit: "Das Tageslimit für E-Mails ist erreicht.",
  email_not_configured: "Der E-Mail-Versand ist nicht eingerichtet. Es ging keine E-Mail raus.",
  email_send_failed: "Die E-Mail wurde abgelehnt und nicht versendet.",
  email_delivery_state_unknown: "Ob die E-Mail rausging, ist unklar. Prüfe den Versandstand.",
  email_attempt_expired: "Ob die E-Mail rausging, ist unklar. Prüfe den Versandstand.",
  idempotency_conflict: "Der Versand passt nicht zum gespeicherten Stand. Es ging keine E-Mail raus.",
  workflow_record_archived: "Die Rechnung ist archiviert.",
}

export class ReminderApiError extends Error {
  public code: string
  constructor(
    public status: number,
    code: string,
  ) {
    // The API passes email_not_configured through on 501. Older builds hid
    // the code behind the generic 5xx filter; 501 only comes from the mailer.
    const known = status === 501 && !messages[code] ? "email_not_configured" : code
    super(
      messages[known] ??
        (status === 401
          ? "Deine Sitzung ist abgelaufen. Bitte melde dich erneut an."
          : status === 403
            ? "Dir fehlt die Berechtigung für diesen Vorgang."
            : status === 404
              ? "Diese Mahnung oder die zugehörige Rechnung ist nicht mehr verfügbar."
              : status === 429
                ? "Zu viele Anfragen. Bitte kurz warten."
                : status === 409
                  ? "Der Stand hat sich geändert. Lade die Übersicht neu."
                  : status === 400 || status === 422
                    ? "Die Angaben wurden abgelehnt. Prüfe Rechnung, Stufe und Empfänger."
                    : status >= 500
                      ? "Serverfehler. Prüfe den Stand, bevor du es erneut versuchst."
                      : `Die Anfrage wurde abgelehnt (Fehler ${status}).`),
    )
    this.code = known
  }
}

export function reminderError(error: unknown): string {
  return error instanceof Error && (error.name === "Error" || error instanceof ReminderApiError)
    ? error.message
    : "Die Verbindung wurde unterbrochen. Prüfe den Stand, bevor du es erneut versuchst."
}

export async function reminderRequest<T>(
  path: string,
  options: {
    method?: "GET" | "POST" | "PUT" | "DELETE"
    body?: unknown
    signal?: AbortSignal
  } = {},
): Promise<T> {
  const response = await apiFetch(path, {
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
    (reminder.sent_at !== null && typeof reminder.sent_at !== "string") ||
    typeof reminder.notes !== "string" ||
    (reminder.invoice_number !== null && typeof reminder.invoice_number !== "string") ||
    (reminder.send_attempts !== undefined && !Array.isArray(reminder.send_attempts))
  )
    throw new Error("Die Mahndaten konnten nicht bestätigt werden. Lade die Übersicht neu.")
  return reminder
}

export function assertReminderList(value: unknown): Reminder[] {
  if (!Array.isArray(value)) throw new Error("Die Mahnliste konnte nicht bestätigt werden.")
  return value.map(assertReminder)
}

export function assertDuePreview(value: unknown): DuePreviewItem[] {
  if (!Array.isArray(value)) throw new Error("Die überfälligen Rechnungen konnten nicht geladen werden.")
  for (const row of value) {
    const item = row as DuePreviewItem | null
    if (
      !item ||
      typeof item.invoice_id !== "string" ||
      !idPattern.test(item.invoice_id) ||
      typeof item.number !== "string" ||
      typeof item.overdue !== "boolean" ||
      typeof item.sent !== "boolean" ||
      typeof item.remaining !== "number" ||
      typeof item.reminders_sent !== "number" ||
      (item.suggested_level !== null && ![1, 2, 3].includes(item.suggested_level))
    )
      throw new Error("Die überfälligen Rechnungen konnten nicht geladen werden.")
  }
  return value as DuePreviewItem[]
}

export function assertReminderPreview(value: unknown, invoiceId: string, level: ReminderLevel): ReminderPreview {
  const preview = value as ReminderPreview | null
  if (
    !preview ||
    preview.invoice_id !== invoiceId ||
    preview.level !== level ||
    typeof preview.to !== "string" ||
    typeof preview.subject !== "string" ||
    typeof preview.text !== "string" ||
    !Array.isArray(preview.cc) ||
    !Array.isArray(preview.bcc)
  )
    throw new Error("Die Vorschau der E-Mail ließ sich nicht laden.")
  return preview
}
