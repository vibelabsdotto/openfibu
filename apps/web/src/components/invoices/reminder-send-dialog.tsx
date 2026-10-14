"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { PlusIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Drawer, DrawerContent, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@/components/ui/item"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { authClient } from "@/lib/auth-client"
import { currentInvoiceOwner, invoiceRequest, type InvoiceOwner } from "@/lib/invoice-api"
import { assertReminder, reminderLevelLabel, reminderRequest, ReminderApiError, type Reminder } from "@/lib/reminders"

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
const formatStarted = (value: string) => {
  const time = Date.parse(value)
  return Number.isFinite(time) ? new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short" }).format(new Date(time)) : value
}
const formatEur = (value: string) => {
  const amount = Number(value)
  return Number.isFinite(amount) ? new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" }).format(amount) : `${value} EUR`
}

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
  const [open, setOpen] = useState(true)
  const [copiesOpen, setCopiesOpen] = useState(false)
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
          onSent(); setOpen(false)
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

  return <Drawer open={open} swipeDirection="right"
    onOpenChange={(next, details) => {
      if (next) return
      if (busy) details.cancel()
      else setOpen(false)
    }}
    onOpenChangeComplete={(next) => { if (!next) onClose() }}
  >
    <DrawerContent finalFocus={finalFocus} className="h-dvh w-full max-w-full sm:w-[min(32rem,calc(100vw-3rem))] motion-reduce:transition-none">
      <DrawerHeader className="gap-1 p-4 sm:p-6">
        <DrawerTitle>{reminderLevelLabel(saved?.level ?? reminder.level)} senden</DrawerTitle>
        <DrawerDescription>Rechnung {reminder.invoice_number ?? reminder.invoice_id}. Interne Notizen gehen nicht mit.</DrawerDescription>
      </DrawerHeader>
      <Separator />
      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4 sm:p-6">
        {error && <Alert variant="destructive"><AlertTitle>Versandstand prüfen</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
        {!loaded && !error ? (
          <div role="status" aria-label="Versandstand wird geladen" className="flex flex-col gap-3">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-8 w-full" />
          </div>
        ) : (
          <FieldGroup className="gap-4">
            {!command && blocked && loaded && (
              <Alert role="note">
                <AlertTitle>Bereits beauftragt</AlertTitle>
                <AlertDescription>Für diese Mahnung gibt es schon einen Versand. Den Stand siehst du unten.</AlertDescription>
              </Alert>
            )}
            <Field>
              <FieldLabel htmlFor="reminder-send-to">Empfänger</FieldLabel>
              <Input id="reminder-send-to" type="email" value={to} disabled={!loaded || busy || !!command || blocked} onChange={(event) => setTo(event.target.value)} />
            </Field>
            <Collapsible open={copiesOpen || !!cc || !!bcc} onOpenChange={setCopiesOpen}>
              {!(copiesOpen || cc || bcc) && (
                <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="w-fit" disabled={!loaded || busy || !!command || blocked} />}>
                  <PlusIcon data-icon="inline-start" />
                  CC oder BCC hinzufügen
                </CollapsibleTrigger>
              )}
              <CollapsibleContent>
                <FieldGroup className="gap-4">
                  <Field><FieldLabel htmlFor="reminder-send-cc">CC</FieldLabel><Input id="reminder-send-cc" value={cc} disabled={!loaded || busy || !!command || blocked} onChange={(event) => setCc(event.target.value)} /></Field>
                  <Field><FieldLabel htmlFor="reminder-send-bcc">BCC</FieldLabel><Input id="reminder-send-bcc" value={bcc} disabled={!loaded || busy || !!command || blocked} onChange={(event) => setBcc(event.target.value)} /><FieldDescription>Mehrere Adressen mit Komma trennen. Höchstens zehn Kopien.</FieldDescription></Field>
                </FieldGroup>
              </CollapsibleContent>
            </Collapsible>
          </FieldGroup>
        )}
        {!!saved?.send_attempts.length && <section aria-labelledby="reminder-send-history" className="flex flex-col gap-3">
          <h3 id="reminder-send-history" className="text-sm font-medium">Versandverlauf</h3>
          <ItemGroup className="gap-2">
            {saved.send_attempts.map((attempt) => <Item key={attempt.attempt} role="listitem" variant="outline" size="sm" aria-label="E-Mail-Versandversuch">
              <ItemContent className="min-w-0">
                <ItemTitle className="flex-wrap">{labels[attempt.status]}</ItemTitle>
                <ItemDescription className="line-clamp-none [overflow-wrap:anywhere]">
                  {formatStarted(attempt.started_at)} an {attempt.to}
                  {!!attempt.cc.length && <><br />CC: {attempt.cc.join(", ")}</>}
                  {!!attempt.bcc.length && <><br />BCC: {attempt.bcc.join(", ")}</>}
                  <br />Offen beim Auftrag: {formatEur(attempt.evidence.remaining_eur)}
                </ItemDescription>
                <ItemDescription className="text-xs [overflow-wrap:anywhere]">Auftrag {attempt.idempotency_key}</ItemDescription>
              </ItemContent>
            </Item>)}
          </ItemGroup>
        </section>}
      </div>
      <Separator />
      <DrawerFooter className="flex-row flex-wrap justify-end gap-2 p-4 sm:p-6">
        <Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>Schließen</Button>
        {(!!command || !!saved?.send_attempts.length) && <Button variant="outline" disabled={!loaded || busy} onClick={() => void run("read")}>Status prüfen</Button>}
        {!(loaded && !command && blocked) && <Button disabled={!loaded || busy || !!currentAttempt || !command && (blocked || !to.trim())} onClick={() => void run("send")} className="h-auto min-h-8 whitespace-normal">{busy && <Spinner data-icon="inline-start" aria-hidden />}{command ? "Gespeicherten Auftrag fortsetzen" : "Senden"}</Button>}
      </DrawerFooter>
    </DrawerContent>
  </Drawer>
}
