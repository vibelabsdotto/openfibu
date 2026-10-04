"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { authClient } from "@/lib/auth-client"
import { currentInvoiceOwner, invoiceRequest, type InvoiceOwner } from "@/lib/invoice-api"
import { assertReminder, reminderRequest, ReminderApiError, type Reminder } from "@/lib/reminders"

type Attempt = {
  attempt: string; idempotency_key: string; to: string; cc: string[]; bcc: string[];
  status: "sending" | "unknown" | "failed" | "provider_accepted";
  provider_message_id: string | null; started_at: string;
  evidence: { invoice_id: string; level: number; subject: string; text: string; content_sha256: string; remaining_eur: string }
}
type SavedReminder = Reminder & { send_attempts: Attempt[] }
type Command = { body: { idempotency_key: string; to: string; cc: string[]; bcc: string[] }; invoice_id: string; reminder_id: string; level: number }
const labels = { sending: "Versand läuft", unknown: "Versandstatus unklar", failed: "Nicht versandt", provider_accepted: "Vom Versanddienst angenommen" }
const messages: Record<string, string> = {
  missing_recipient: "Bitte eine Empfängeradresse angeben.", invalid_recipient: "Mindestens eine Adresse ist ungültig.",
  duplicate_recipient: "Eine Adresse wurde mehrfach angegeben.", copy_limit_exceeded: "CC und BCC dürfen zusammen höchstens zehn Adressen enthalten.",
  recipient_not_allowed: "Diese Empfängeradresse ist nicht freigegeben. Freie Empfänger erfordern die konfigurierte Freigabe und die Owner-Rolle.",
  email_daily_limit: "Das gemeinsame Tageslimit für E-Mails ist erreicht.", email_not_configured: "Der E-Mail-Versand ist nicht eingerichtet.",
  pending_tax_completion_required: "Die Steuerergänzung muss vor der Mahnung abgeschlossen und übermittelt werden.",
  reminder_not_sendable: "Nur überfällige Rechnungen mit positivem Restbetrag können angemahnt werden.",
  reminder_send_blocked: "Diese Mahnung hat bereits einen angenommenen oder ungeklärten Versandauftrag. Bitte den Verlauf prüfen.",
  reminder_send_changed: "Der Zahlungs- oder Rechnungsstand hat sich vor dem Versand geändert. Es wurde keine E-Mail übergeben.",
  email_send_failed: "Der Versanddienst hat die E-Mail abgelehnt.",
  email_delivery_state_unknown: "Der Versandstatus ist unklar. Nur zurücklesen, nicht erneut senden.",
  idempotency_conflict: "Der gespeicherte Auftrag passt nicht zum Serverstand. Kein neuer Versand wurde freigegeben.",
  email_attempt_expired: "Der reservierte Versand ist abgelaufen. Bitte den gespeicherten Auftrag prüfen.",
}
const knownAdmissionErrors = new Set(["missing_recipient", "invalid_recipient", "duplicate_recipient", "copy_limit_exceeded", "recipient_not_allowed", "email_daily_limit", "email_not_configured", "pending_tax_completion_required", "reminder_not_sendable", "workflow_record_archived"])
const split = (raw: string) => raw.split(/[,;\s]+/).map((value) => value.trim()).filter(Boolean)
const errorText = (cause: unknown) => cause instanceof ReminderApiError
  ? messages[cause.code] ?? cause.message : cause instanceof Error ? cause.message : "Der Auftrag ist nicht bestätigt. Bitte den Versandstand prüfen."

function checked(value: unknown, target: Reminder): SavedReminder {
  const saved = assertReminder(value) as SavedReminder
  if (saved.id !== target.id || saved.invoice_id !== target.invoice_id || !Array.isArray(saved.send_attempts) || saved.send_attempts.some((a) =>
    !a || typeof a.attempt !== "string" || typeof a.idempotency_key !== "string" || !Object.hasOwn(labels, a.status) ||
    typeof a.to !== "string" || !Array.isArray(a.cc) || !Array.isArray(a.bcc) || !a.cc.every((v) => typeof v === "string") || !a.bcc.every((v) => typeof v === "string") ||
    a.evidence?.invoice_id !== target.invoice_id || ![1, 2, 3].includes(a.evidence?.level) || typeof a.evidence?.text !== "string" ||
    typeof a.evidence?.subject !== "string" || !/^[a-f0-9]{64}$/.test(a.evidence?.content_sha256) ||
    a.status === "provider_accepted" && !a.provider_message_id))
    throw new Error("Der Versandverlauf konnte nicht bestätigt werden.")
  return saved
}

export function ReminderSendDialog(props: { reminder: Reminder; onClose: () => void; onSent: () => void; finalFocus: () => HTMLElement | null }) {
  const session = authClient.useSession()
  const user = session.data?.user as { id?: string; tenantId?: string; disabled?: boolean } | undefined
  const userId = user?.id, tenantId = user?.tenantId, sessionId = session.data?.session.id
  const allowed = !session.error && !user?.disabled
  const owner = useMemo(() => allowed && userId && tenantId && sessionId ? { userId, tenantId, sessionId } : null, [allowed, userId, tenantId, sessionId])
  if (!owner) return null
  return <ReminderSendForm key={`${owner.userId}:${owner.tenantId}:${owner.sessionId}:${props.reminder.id}`} {...props} owner={owner} />
}

function ReminderSendForm({ reminder, owner, onClose, onSent, finalFocus }: { reminder: Reminder; owner: InvoiceOwner; onClose: () => void; onSent: () => void; finalFocus: () => HTMLElement | null }) {
  const storageKey = `va-reminder-send:${owner.userId}:${owner.tenantId}:${owner.sessionId}:${reminder.id}`
  const [saved, setSaved] = useState<SavedReminder | null>(null)
  const [command, setCommand] = useState<Command | null>(null)
  const [to, setTo] = useState(""), [cc, setCc] = useState(""), [bcc, setBcc] = useState("")
  const [busy, setBusy] = useState(false), [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const lock = useRef(false)
  const life = useRef({ active: true })

  useEffect(() => {
    const current = { active: true }
    life.current = current
    const controller = new AbortController()
    void (async () => {
      await currentInvoiceOwner(owner.userId, owner)
      const raw = localStorage.getItem(storageKey)
      const retained = raw ? JSON.parse(raw) as Command : null
      if (retained && (retained.reminder_id !== reminder.id || retained.invoice_id !== reminder.invoice_id || !retained.body?.idempotency_key || typeof retained.body.to !== "string" || !Array.isArray(retained.body.cc) || !Array.isArray(retained.body.bcc)))
        throw new Error("Der lokal gespeicherte Versandauftrag konnte nicht gelesen werden. Kein neuer Versand wird freigegeben.")
      const [value, invoice] = await Promise.all([
        reminderRequest<unknown>(`/v1/reminders/${reminder.id}`, { signal: controller.signal }),
        invoiceRequest<{ id: string; buyer_snapshot: { email?: string } }>(`/v1/invoices/${reminder.invoice_id}`, { signal: controller.signal }),
      ])
      await currentInvoiceOwner(owner.userId, owner)
      if (!current.active) return
      if (invoice.id !== reminder.invoice_id) throw new Error("Rechnungsbezug konnte nicht bestätigt werden.")
      setSaved(checked(value, reminder))
      setCommand(retained)
      setTo(retained?.body.to ?? invoice.buyer_snapshot?.email ?? "")
      setCc(retained?.body.cc.join(", ") ?? "")
      setBcc(retained?.body.bcc.join(", ") ?? "")
      setLoaded(true)
    })().catch((cause) => { if (current.active) setError(errorText(cause)) })
    return () => { current.active = false; controller.abort() }
  }, [owner, reminder, storageKey])

  const currentAttempt = command ? saved?.send_attempts.find((a) => a.idempotency_key === command.body.idempotency_key) : null
  const blocked = saved?.send_attempts.some((a) => a.status !== "failed") ?? true

  function clearConfirmed(cmd: Command) {
    if (localStorage.getItem(storageKey) !== JSON.stringify(cmd)) throw new Error("Der lokal gespeicherte Auftrag wurde geändert. Bitte neu öffnen.")
    localStorage.removeItem(storageKey)
    setCommand(null)
  }

  async function run(mode: "send" | "read") {
    if (lock.current || !loaded) return
    const current = life.current
    lock.current = true; setBusy(true); setError(null)
    let actualRejection: ReminderApiError | null = null
    try {
      await currentInvoiceOwner(owner.userId, owner)
      if (!current.active) return
      let cmd = command
      if (mode === "send") {
        if (cmd && currentAttempt || !cmd && blocked) return
        if (!cmd) {
          cmd = { body: { idempotency_key: crypto.randomUUID(), to: to.trim(), cc: split(cc), bcc: split(bcc) }, reminder_id: reminder.id, invoice_id: reminder.invoice_id, level: saved!.level }
          if (localStorage.getItem(storageKey)) throw new Error("Ein anderer gespeicherter Versandauftrag existiert bereits. Bitte neu öffnen.")
          localStorage.setItem(storageKey, JSON.stringify(cmd))
          setCommand(cmd)
        } else if (localStorage.getItem(storageKey) !== JSON.stringify(cmd)) throw new Error("Der gespeicherte Auftrag hat sich geändert. Bitte neu öffnen.")
        try {
          await reminderRequest(`/v1/reminders/${reminder.id}/send`, { method: "POST", body: cmd.body, signal: AbortSignal.timeout(30000) })
        } catch (cause) {
          if (cause instanceof ReminderApiError && knownAdmissionErrors.has(cause.code)) actualRejection = cause
          // Always read the exact request after a response loss or provider failure.
          if (current.active) setError(errorText(cause))
        }
      }
      const result = checked(await reminderRequest(`/v1/reminders/${reminder.id}`), reminder)
      await currentInvoiceOwner(owner.userId, owner)
      if (!current.active) return
      setSaved(result)
      const match = cmd && result.send_attempts.find((a) => a.idempotency_key === cmd.body.idempotency_key)
      if (match && cmd) {
        if (match.to !== cmd.body.to || JSON.stringify(match.cc) !== JSON.stringify(cmd.body.cc) || JSON.stringify(match.bcc) !== JSON.stringify(cmd.body.bcc) || match.evidence.level !== cmd.level)
          throw new Error("Der gelesene Versuch stimmt nicht mit dem gespeicherten Auftrag überein.")
        if (match.status === "provider_accepted") {
          clearConfirmed(cmd)
          toast.add({ title: "Mahnung vom Versanddienst angenommen", description: "Die Annahme ist kein Zustellnachweis.", type: "success", timeout: 5000 })
          onSent(); onClose()
        } else if (match.status === "failed") {
          clearConfirmed(cmd)
          setError("Dieser Versuch wurde nachweislich nicht versandt. Ein neuer Auftrag ist nach Prüfung der Empfänger möglich.")
        } else setError("Der Auftrag läuft oder sein Ergebnis ist unklar. Kein erneuter Versand. Bitte später nur den Status prüfen.")
      } else if (cmd && actualRejection) {
        clearConfirmed(cmd)
        setError(errorText(actualRejection))
      } else if (cmd) setError("Noch kein Versuch gespeichert. Nur den unveränderten Auftrag ausdrücklich fortsetzen; keinen neuen Auftrag anlegen.")
    } catch (cause) {
      if (current.active) setError(actualRejection ? `${errorText(actualRejection)} Das Zurücklesen ist fehlgeschlagen; der Auftrag bleibt gespeichert.` : errorText(cause))
    } finally {
      if (current.active) { lock.current = false; setBusy(false) }
    }
  }

  return <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
    <DialogContent finalFocus={finalFocus} className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
      <DialogHeader><DialogTitle>Mahnung per E-Mail versenden</DialogTitle><DialogDescription>Rechnung {reminder.invoice_number ?? reminder.invoice_id}. Stufe {saved?.level ?? reminder.level}. Interne Notizen werden nicht mitgesandt.</DialogDescription></DialogHeader>
      <FieldGroup>
        <Field><FieldLabel htmlFor="reminder-send-to">Empfänger</FieldLabel><Input id="reminder-send-to" type="email" value={to} disabled={!loaded || busy || !!command || blocked} onChange={(event) => setTo(event.target.value)} /></Field>
        <Field><FieldLabel htmlFor="reminder-send-cc">Kopie, CC</FieldLabel><Input id="reminder-send-cc" value={cc} disabled={!loaded || busy || !!command || blocked} onChange={(event) => setCc(event.target.value)} /></Field>
        <Field><FieldLabel htmlFor="reminder-send-bcc">Verdeckte Kopie, BCC</FieldLabel><Input id="reminder-send-bcc" value={bcc} disabled={!loaded || busy || !!command || blocked} onChange={(event) => setBcc(event.target.value)} /><FieldDescription>Adressen durch Komma trennen. Zusammen höchstens zehn Kopien. Freie Empfänger benötigen die serverseitige Freigabe.</FieldDescription></Field>
      </FieldGroup>
      {saved?.send_attempts.map((attempt) => <section key={attempt.attempt} className="flex flex-col gap-2 rounded-lg border p-3 text-sm [overflow-wrap:anywhere]" aria-label="E-Mail-Versandversuch">
        <strong>{labels[attempt.status]}</strong><span>{attempt.started_at}</span><span>An: {attempt.to}</span>
        {!!attempt.cc.length && <span>CC: {attempt.cc.join(", ")}</span>}{!!attempt.bcc.length && <span>BCC: {attempt.bcc.join(", ")}</span>}
        <span>Offen beim Auftrag: {attempt.evidence.remaining_eur} EUR</span><span>Auftrag: {attempt.idempotency_key}</span>
      </section>)}
      {error && <Alert variant="destructive"><AlertTitle>Versandstand prüfen</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
      <DialogFooter className="flex-wrap">
        <Button variant="outline" disabled={busy} onClick={onClose}>Schließen</Button>
        <Button variant="outline" disabled={!loaded || busy} onClick={() => void run("read")}>Status prüfen</Button>
        <Button disabled={!loaded || busy || !!currentAttempt || !command && (blocked || !to.trim())} onClick={() => void run("send")} className="h-auto min-h-8 whitespace-normal">{busy && <Spinner data-icon="inline-start" />}{command ? "Gespeicherten Auftrag fortsetzen" : "Mahnung versenden"}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
