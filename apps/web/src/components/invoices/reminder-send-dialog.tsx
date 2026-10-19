"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { PlusIcon, Trash2Icon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Drawer, DrawerContent, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@/components/ui/item"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"
import { formatDate, formatDateTime, formatMinor } from "@/lib/format"
import {
  assertDuePreview,
  assertReminder,
  assertReminderList,
  assertReminderPreview,
  reminderError,
  reminderLevelLabel,
  reminderLevels,
  reminderRequest,
  reminderState,
  reminderStateLabel,
  remindActionLabel,
  ReminderApiError,
  type DuePreviewItem,
  type Reminder,
  type ReminderLevel,
  type ReminderPreview,
} from "@/lib/reminders"

type SendBody = { invoice_id: string; level: ReminderLevel; idempotency_key: string; to: string; cc: string[]; bcc: string[]; resend?: true }
type MarkBody = { invoice_id: string; level: ReminderLevel; sent_at: string; notes: string; idempotency_key: string }

const split = (raw: string) => raw.split(/[,;\s]+/).map((value) => value.trim()).filter(Boolean)
/** Which input a preview belongs to; „senden“ needs a preview for exactly this input. */
const previewKeyOf = (level: ReminderLevel, recipients: { to: string; cc: string; bcc: string }) =>
  JSON.stringify([level, recipients.to.trim(), split(recipients.cc), split(recipients.bcc)])
const unclear = "Ob die E-Mail rausging, ist unklar. Prüfe den Versandstand."
const markUnclearText = "Ich prüfe im Mahnverlauf, ob die Markierung gespeichert wurde."
const markStillUnclear = "Im Mahnverlauf steht keine passende Markierung. Versuche es mit denselben Angaben erneut, doppelt gespeichert wird dabei nichts."
/** Rejected before anything was reserved: a new attempt may use a new key. */
const definitive = new Set([
  "bad_request", "invalid_level", "invalid_idempotency_key", "invoice_not_found", "not_found",
  "missing_recipient", "invalid_recipient", "duplicate_recipient", "copy_limit_exceeded", "recipient_not_allowed",
  "email_daily_limit", "email_not_configured", "pending_tax_completion_required", "reminder_not_sendable",
  "reminder_send_blocked", "reminder_level_already_sent", "idempotency_conflict", "workflow_record_archived",
])
/** A 4xx answer is a clear rejection: nothing was saved, the next attempt gets a new key. */
const markRejected = (cause: unknown) => cause instanceof ReminderApiError && cause.status >= 400 && cause.status < 500
/** sent_at of a marked reminder as calendar day („2026-10-17 00:00:00+00“ → „2026-10-17“). */
const markedDay = (sentAt: string | null) => sentAt?.slice(0, 10) ?? null

function berlinToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date())
}

function sentAttempt(reminder: Reminder) {
  return reminder.send_attempts?.find((attempt) => attempt.status === "provider_accepted") ?? null
}

/** Eine Zeile Mahnverlauf: was ist passiert, wann, an wen. */
export function reminderHistoryLine(reminder: Reminder): string {
  const state = reminderState(reminder)
  const accepted = sentAttempt(reminder)
  if (state === "sent") return `Versendet am ${formatDateTime(reminder.sent_at ?? accepted?.started_at ?? null)}${accepted ? ` an ${accepted.to}` : ""}`
  if (state === "marked") return `Als gemahnt markiert am ${formatDate(reminder.sent_at)}`
  const last = reminder.send_attempts?.at(-1)
  if (state === "failed") return last ? `Nicht versendet (Versuch am ${formatDateTime(last.started_at)})` : "Nicht versendet"
  return `${reminderStateLabel(reminder)}, gestartet am ${formatDateTime(last?.started_at ?? null)}`
}

/**
 * Erinnern oder Mahnen in einem Schritt: Stufe, Empfänger, E-Mail-Vorschau,
 * Senden. „Als gemahnt markieren“ ohne Versand ist die bewusste Nebenaktion.
 */
export function ReminderDrawer({
  invoiceId,
  initialMode = "send",
  onClose,
  onDone,
  finalFocus,
}: {
  invoiceId: string
  initialMode?: "send" | "mark"
  onClose: () => void
  onDone: () => void
  finalFocus: () => HTMLElement | null
}) {
  const [open, setOpen] = useState(true)
  const [mode, setMode] = useState(initialMode)
  const [due, setDue] = useState<DuePreviewItem | null>(null)
  const [history, setHistory] = useState<Reminder[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [level, setLevel] = useState<ReminderLevel>(1)
  const [to, setTo] = useState("")
  const [cc, setCc] = useState("")
  const [bcc, setBcc] = useState("")
  const [copiesOpen, setCopiesOpen] = useState(false)
  const [preview, setPreview] = useState<{ key: string; value: ReminderPreview } | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [previewBusy, setPreviewBusy] = useState(false)
  const [command, setCommand] = useState<SendBody | null>(null)
  const [resendConfirmed, setResendConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [markDate, setMarkDate] = useState(berlinToday)
  const [markNotes, setMarkNotes] = useState("")
  const [markInvalid, setMarkInvalid] = useState(false)
  // One key per opened form; renewed only after a clear 4xx rejection.
  const [markKey, setMarkKey] = useState(() => crypto.randomUUID())
  // Set while the outcome of a mark is unclear: retries repeat exactly this body.
  const [markCommand, setMarkCommand] = useState<MarkBody | null>(null)
  const lock = useRef(false)
  const previewSeq = useRef(0)

  const loadPreview = useCallback((nextLevel: ReminderLevel, recipients: { to: string; cc: string; bcc: string }) => {
    const seq = ++previewSeq.current
    const key = previewKeyOf(nextLevel, recipients)
    // Drop the old preview at once: it belongs to the previous input.
    setPreview(null)
    setPreviewError(null)
    setPreviewBusy(true)
    reminderRequest<unknown>("/v1/reminders/preview", {
      method: "POST",
      body: { invoice_id: invoiceId, level: nextLevel, ...(recipients.to.trim() ? { to: recipients.to.trim() } : {}), cc: split(recipients.cc), bcc: split(recipients.bcc) },
    })
      .then((value) => {
        if (seq !== previewSeq.current) return
        setPreview({ key, value: assertReminderPreview(value, invoiceId, nextLevel) })
        setPreviewError(null)
      })
      .catch((cause: unknown) => {
        if (seq !== previewSeq.current) return
        setPreview(null)
        setPreviewError(reminderError(cause))
      })
      .finally(() => { if (seq === previewSeq.current) setPreviewBusy(false) })
  }, [invoiceId])

  useEffect(() => {
    const controller = new AbortController()
    Promise.all([
      reminderRequest<unknown>("/v1/reminders?due_within_days=0", { signal: controller.signal }),
      reminderRequest<unknown>(`/v1/reminders?invoice_id=${encodeURIComponent(invoiceId)}`, { signal: controller.signal }),
    ])
      .then(([dueList, list]) => {
        if (controller.signal.aborted) return
        const item = assertDuePreview(dueList).find((entry) => entry.invoice_id === invoiceId) ?? null
        const reminders = assertReminderList(list)
        const firstLevel = item?.suggested_level ?? 1
        setDue(item)
        setHistory(reminders)
        setLevel(firstLevel)
        setTo(item?.buyer_email ?? "")
        setLoaded(true)
        if (item?.overdue && !item.reminder_blocked_reason) loadPreview(firstLevel, { to: item.buyer_email ?? "", cc: "", bcc: "" })
      })
      .catch((cause: unknown) => { if (!controller.signal.aborted) setLoadError(reminderError(cause)) })
    return () => controller.abort()
  }, [invoiceId, loadPreview])

  const pending = history.find((reminder) => ["sending", "unknown"].includes(reminderState(reminder)))
  const sendable = !!due?.overdue && !due.reminder_blocked_reason
  const number = due?.number ?? history[0]?.invoice_number ?? "Rechnung"
  const locked = busy || !!command
  const markLocked = busy || !!markCommand
  // A level that already went out (sent or marked) is only sent again on purpose.
  const levelDone = history.find((reminder) => reminder.level === level && reminder.sent_at !== null) ?? null
  const previewFresh = !previewBusy && !!preview && preview.key === previewKeyOf(level, { to, cc, bcc })

  function close() {
    if (busy) return
    setOpen(false)
  }

  function reloadHistory() {
    return reminderRequest<unknown>(`/v1/reminders?invoice_id=${encodeURIComponent(invoiceId)}`)
      .then((value) => {
        const list = assertReminderList(value)
        setHistory(list)
        return list
      })
  }

  async function send() {
    if (lock.current || !sendable) return
    if (!command && (!previewFresh || (levelDone && !resendConfirmed))) return
    lock.current = true
    setBusy(true)
    setError(null)
    const body: SendBody = command ?? {
      invoice_id: invoiceId, level, idempotency_key: crypto.randomUUID(), to: to.trim(), cc: split(cc), bcc: split(bcc),
      ...(levelDone && resendConfirmed ? { resend: true as const } : {}),
    }
    setCommand(body)
    try {
      const result = await reminderRequest<{ delivery_status?: string; reminder?: unknown }>("/v1/reminders/send", {
        method: "POST",
        body,
        signal: AbortSignal.timeout(30000),
      })
      const reminder = assertReminder(result.reminder)
      const attempt = reminder.send_attempts?.find((entry) => entry.idempotency_key === body.idempotency_key)
      if (reminder.invoice_id !== invoiceId || reminder.level !== body.level || !attempt || attempt.to !== body.to && !!body.to)
        throw new Error("Der Versandstand passt nicht zu deinen Angaben. Prüfe den Mahnverlauf.")
      setHistory((rows) => [reminder, ...rows.filter((row) => row.id !== reminder.id)])
      if (attempt.status === "provider_accepted") {
        setCommand(null)
        toast.add({ title: `${reminderLevelLabel(body.level)} versendet`, description: `Rechnung ${number} an ${attempt.to}`, type: "success", timeout: 5000 })
        onDone()
        setOpen(false)
      } else if (attempt.status === "failed") {
        setCommand(null)
        setError("Die E-Mail wurde nicht versendet. Prüfe die Empfänger und sende erneut.")
      } else setError(unclear)
    } catch (cause) {
      if (cause instanceof ReminderApiError && definitive.has(cause.code)) setCommand(null)
      // Another tab may have sent this level meanwhile: show it in the history.
      if (cause instanceof ReminderApiError && cause.code === "reminder_level_already_sent") void reloadHistory().catch(() => undefined)
      setError(cause instanceof ReminderApiError || cause instanceof Error ? reminderError(cause) : unclear)
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  function markDone(saved: Reminder, body: MarkBody) {
    setMarkCommand(null)
    setError(null)
    toast.add({ title: "Als gemahnt markiert", description: `${reminderLevelLabel(body.level)} zu Rechnung ${number}`, type: "success", timeout: 5000 })
    onDone()
    setOpen(false)
    return saved
  }

  async function mark() {
    if (lock.current) return
    if (!markCommand && (!markDate || markDate > berlinToday())) {
      setMarkInvalid(true)
      return
    }
    lock.current = true
    setBusy(true)
    setError(null)
    const body: MarkBody = markCommand ?? { invoice_id: invoiceId, level, sent_at: markDate, notes: markNotes.trim(), idempotency_key: markKey }
    const before = new Set(history.map((reminder) => reminder.id))
    try {
      const saved = assertReminder(await reminderRequest<unknown>("/v1/reminders", { method: "POST", body }))
      if (saved.invoice_id !== invoiceId || saved.level !== body.level || markedDay(saved.sent_at) !== body.sent_at || saved.notes !== body.notes)
        throw new Error("Die Markierung ließ sich nicht bestätigen.")
      markDone(saved, body)
    } catch (cause) {
      if (markRejected(cause)) {
        // Clear rejection: nothing was saved. A corrected attempt gets a new key.
        setMarkCommand(null)
        setMarkKey(crypto.randomUUID())
        setError(reminderError(cause))
      } else {
        // Network error, 5xx or an unconfirmed answer: compare with the history first.
        setMarkCommand(body)
        setError(markUnclearText)
        try {
          const list = await reloadHistory()
          const found = list.find((reminder) =>
            !before.has(reminder.id) && reminder.level === body.level &&
            markedDay(reminder.sent_at) === body.sent_at && reminder.notes === body.notes)
          if (found) markDone(found, body)
          else setError(markStillUnclear)
        } catch {
          setError(markStillUnclear)
        }
      }
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  const levelSelect = (
    <Field className="min-w-0">
      <FieldLabel htmlFor="reminder-level">Stufe</FieldLabel>
      <Select
        items={reminderLevels.map((entry) => ({ value: String(entry.value), label: entry.label }))}
        value={String(level)}
        disabled={mode === "mark" ? markLocked : locked}
        onValueChange={(value) => {
          const next = Number(value) as ReminderLevel
          setLevel(next)
          setResendConfirmed(false)
          if (mode === "send" && sendable) loadPreview(next, { to, cc, bcc })
        }}
      >
        <SelectTrigger id="reminder-level" className="w-full min-w-0">
          <SelectValue />
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false}>
          <SelectGroup>
            {reminderLevels.map((entry) => (
              <SelectItem key={entry.value} value={String(entry.value)}>
                {entry.label}
                {due?.suggested_level === entry.value && <span className="text-muted-foreground">vorgeschlagen</span>}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </Field>
  )

  return (
    <Drawer
      open={open}
      swipeDirection="right"
      onOpenChange={(next, details) => {
        if (next) return
        details.cancel()
        close()
      }}
      onOpenChangeComplete={(next) => { if (!next) onClose() }}
    >
      <DrawerContent finalFocus={finalFocus} className="h-dvh w-full max-w-full sm:w-[min(40rem,calc(100vw-3rem))] motion-reduce:transition-none">
        <DrawerHeader className="gap-1 p-4 sm:p-6">
          <DrawerTitle>{mode === "mark" ? "Als gemahnt markieren" : `${remindActionLabel(level)}: Rechnung ${number}`}</DrawerTitle>
          <DrawerDescription className="[overflow-wrap:anywhere]">
            {due ? `${due.buyer_name ?? "Kunde"}, ${formatMinor(due.remaining)} offen, fällig seit ${formatDate(due.due_date)}` : `Rechnung ${number}`}
          </DrawerDescription>
        </DrawerHeader>
        <Separator />
        <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4 sm:p-6">
          {loadError && <Alert variant="destructive"><AlertTitle>Nicht geladen</AlertTitle><AlertDescription>{loadError}</AlertDescription></Alert>}
          {error && (
            <Alert variant="destructive">
              <AlertTitle>{mode === "mark" ? (markCommand ? "Ergebnis unklar" : "Nicht gespeichert") : "Nicht versendet"}</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          {!loaded && !loadError ? (
            <div role="status" aria-label="Wird geladen" className="flex flex-col gap-3">
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-40 w-full" />
            </div>
          ) : loaded && (
            <>
              {!due?.overdue && (
                <Alert role="note">
                  <AlertTitle>Nicht überfällig</AlertTitle>
                  <AlertDescription>Mahnen lässt sich eine Rechnung erst nach ihrer Fälligkeit, solange ein Betrag offen ist.</AlertDescription>
                </Alert>
              )}
              {due?.reminder_blocked_reason === "invoice_not_sent" && (
                <Alert role="note">
                  <AlertTitle>Noch nicht versendet</AlertTitle>
                  <AlertDescription>Die Rechnung ging noch nicht an den Kunden. Sende zuerst die Rechnung, erinnern kannst du danach.</AlertDescription>
                </Alert>
              )}
              {due?.reminder_blocked_reason === "pending_tax_completion_required" && (
                <Alert variant="destructive">
                  <AlertTitle>Erst die Steuerergänzung</AlertTitle>
                  <AlertDescription>{due.delivery_notice ?? "Stelle zuerst die Steuerergänzung aus und sende sie."}</AlertDescription>
                </Alert>
              )}
              {pending && mode === "send" && (
                <Alert role="note">
                  <AlertTitle>{reminderStateLabel(pending)}</AlertTitle>
                  <AlertDescription>Für die {reminderLevelLabel(pending.level)} läuft schon ein Versand. Ein zweiter ist gesperrt, bis sein Stand klar ist.</AlertDescription>
                </Alert>
              )}
              {mode === "send" && sendable && (
                <FieldGroup className="gap-5">
                  <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5 sm:grid-cols-2">
                    {levelSelect}
                    <Field className="min-w-0">
                      <FieldLabel htmlFor="reminder-to">Empfänger</FieldLabel>
                      <Input
                        id="reminder-to"
                        type="email"
                        value={to}
                        disabled={locked}
                        onChange={(event) => setTo(event.target.value)}
                        onBlur={() => { if (preview?.key !== previewKeyOf(level, { to, cc, bcc })) loadPreview(level, { to, cc, bcc }) }}
                      />
                    </Field>
                  </div>
                  {levelDone && (
                    <Alert role="note">
                      <AlertTitle>
                        {reminderLevelLabel(level)} {reminderState(levelDone) === "marked" ? "schon als gemahnt markiert" : "schon versendet"} am {formatDate(levelDone.sent_at)}
                      </AlertTitle>
                      <AlertDescription className="flex flex-col gap-3">
                        {due?.suggested_level && due.suggested_level !== level
                          ? `Vorgeschlagen ist die nächste Stufe: ${reminderLevelLabel(due.suggested_level)}.`
                          : "Eine weitere E-Mail derselben Stufe geht nur raus, wenn du das bestätigst."}
                        <Field orientation="horizontal">
                          <Checkbox id="reminder-resend" checked={resendConfirmed} onCheckedChange={setResendConfirmed} disabled={locked} />
                          <FieldLabel htmlFor="reminder-resend" className="font-normal">Stufe erneut senden</FieldLabel>
                        </Field>
                      </AlertDescription>
                    </Alert>
                  )}
                  <Collapsible open={copiesOpen || !!cc || !!bcc} onOpenChange={setCopiesOpen}>
                    {!(copiesOpen || cc || bcc) && (
                      <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="w-fit" disabled={locked} />}>
                        <PlusIcon data-icon="inline-start" />
                        CC oder BCC
                      </CollapsibleTrigger>
                    )}
                    <CollapsibleContent>
                      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5 sm:grid-cols-2">
                        <Field className="min-w-0"><FieldLabel htmlFor="reminder-cc">CC</FieldLabel><Input id="reminder-cc" value={cc} disabled={locked} onChange={(event) => setCc(event.target.value)} onBlur={() => { if (preview?.key !== previewKeyOf(level, { to, cc, bcc })) loadPreview(level, { to, cc, bcc }) }} /></Field>
                        <Field className="min-w-0"><FieldLabel htmlFor="reminder-bcc">BCC</FieldLabel><Input id="reminder-bcc" value={bcc} disabled={locked} onChange={(event) => setBcc(event.target.value)} onBlur={() => { if (preview?.key !== previewKeyOf(level, { to, cc, bcc })) loadPreview(level, { to, cc, bcc }) }} /></Field>
                      </div>
                      <FieldDescription className="mt-2">Mehrere Adressen mit Komma trennen.</FieldDescription>
                    </CollapsibleContent>
                  </Collapsible>
                  <section aria-labelledby="reminder-preview-title" className="flex flex-col gap-2">
                    <h3 id="reminder-preview-title" className="flex items-center gap-2 text-sm font-medium">
                      E-Mail
                      {previewBusy && <Spinner aria-label="Vorschau wird geladen" />}
                    </h3>
                    {previewError ? (
                      <Alert variant="destructive"><AlertTitle>Keine Vorschau</AlertTitle><AlertDescription>{previewError}</AlertDescription></Alert>
                    ) : preview ? (
                      <div className="flex min-w-0 flex-col gap-3 rounded-lg border bg-muted/30 p-4 text-sm">
                        {!previewFresh && (
                          <p className="text-muted-foreground">Die Vorschau passt nicht mehr zu deinen Angaben. Sie wird aktualisiert, sobald du das Feld verlässt.</p>
                        )}
                        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
                          <dt className="text-muted-foreground">An</dt>
                          <dd className="[overflow-wrap:anywhere]">{[preview.value.to, ...preview.value.cc].join(", ")}</dd>
                          <dt className="text-muted-foreground">Betreff</dt>
                          <dd className="font-medium [overflow-wrap:anywhere]">{preview.value.subject}</dd>
                        </dl>
                        <Separator />
                        <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{preview.value.text}</p>
                      </div>
                    ) : (
                      <Skeleton className="h-48 w-full" />
                    )}
                  </section>
                </FieldGroup>
              )}
              {mode === "mark" && (
                <FieldGroup className="gap-5">
                  <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5 sm:grid-cols-2">
                    {levelSelect}
                    <Field className="min-w-0" data-invalid={markInvalid}>
                      <FieldLabel htmlFor="reminder-mark-date">Gemahnt am</FieldLabel>
                      <Input
                        id="reminder-mark-date"
                        type="date"
                        value={markDate}
                        max={berlinToday()}
                        disabled={markLocked}
                        aria-invalid={markInvalid}
                        onChange={(event) => { setMarkDate(event.target.value); setMarkInvalid(false) }}
                      />
                      {markInvalid && <FieldError>Gib ein Datum bis heute an.</FieldError>}
                    </Field>
                  </div>
                  <Field>
                    <FieldLabel htmlFor="reminder-mark-notes">Notiz</FieldLabel>
                    <Textarea id="reminder-mark-notes" rows={3} value={markNotes} disabled={markLocked} placeholder="z. B. per Post" onChange={(event) => setMarkNotes(event.target.value)} />
                    <FieldDescription>Es geht keine E-Mail raus. Die Mahnung zählt für die nächste Stufe.</FieldDescription>
                  </Field>
                </FieldGroup>
              )}
              {history.length > 0 && <ReminderHistoryList reminders={history} />}
            </>
          )}
        </div>
        <Separator />
        <DrawerFooter className="flex-row flex-wrap justify-end gap-2 p-4 sm:p-6">
          {mode === "send" && loaded && sendable && (
            <Button variant="ghost" className="mr-auto" disabled={locked} onClick={() => { setMode("mark"); setError(null) }}>
              Als gemahnt markieren
            </Button>
          )}
          {mode === "mark" && (
            <Button variant="ghost" className="mr-auto" disabled={markLocked} onClick={() => { setMode("send"); setError(null); if (sendable && !previewFresh) loadPreview(level, { to, cc, bcc }) }}>
              Per E-Mail senden
            </Button>
          )}
          <Button variant="outline" disabled={busy} onClick={close}>Schließen</Button>
          {mode === "send" && sendable && (
            <Button
              disabled={!loaded || busy || (!command && (!!pending || !to.trim() || !previewFresh || (!!levelDone && !resendConfirmed)))}
              onClick={() => void send()}
              className="h-auto min-h-8 whitespace-normal"
            >
              {busy && <Spinner data-icon="inline-start" aria-hidden />}
              {command ? "Versandstand prüfen" : levelDone ? `${reminderLevelLabel(level)} erneut senden` : `${remindActionLabel(level)} und senden`}
            </Button>
          )}
          {mode === "mark" && (
            <Button disabled={busy || !loaded || !sendable} onClick={() => void mark()}>
              {busy && <Spinner data-icon="inline-start" aria-hidden />}
              {markCommand ? "Erneut versuchen" : "Als gemahnt markieren"}
            </Button>
          )}
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  )
}

function ReminderHistoryList({ reminders, onDelete }: { reminders: Reminder[]; onDelete?: (reminder: Reminder) => void }) {
  const sorted = [...reminders].sort((a, b) => (b.sent_at ?? "9").localeCompare(a.sent_at ?? "9") || b.level - a.level)
  return (
    <section aria-labelledby="reminder-history-title" className="flex flex-col gap-3">
      <h3 id="reminder-history-title" className="text-sm font-medium">Mahnverlauf</h3>
      <ItemGroup className="gap-2">
        {sorted.map((reminder) => {
          const state = reminderState(reminder)
          return (
            <Item key={reminder.id} role="listitem" variant="outline" size="sm">
              <ItemContent className="min-w-0">
                <ItemTitle className="flex-wrap">
                  {reminderLevelLabel(reminder.level)}
                  {(state === "unknown" || state === "sending" || state === "failed") && (
                    <Badge variant={state === "failed" ? "outline" : "secondary"}>{reminderStateLabel(reminder)}</Badge>
                  )}
                </ItemTitle>
                <ItemDescription className="[overflow-wrap:anywhere]">{reminderHistoryLine(reminder)}</ItemDescription>
                {reminder.notes && <ItemDescription className="whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">{reminder.notes}</ItemDescription>}
              </ItemContent>
              {onDelete && !reminder.send_attempts?.length && reminder.can_delete !== false && (
                <ItemActions>
                  <Button variant="ghost" size="icon-sm" aria-label={`${reminderLevelLabel(reminder.level)} löschen`} onClick={() => onDelete(reminder)}>
                    <Trash2Icon />
                  </Button>
                </ItemActions>
              )}
            </Item>
          )
        })}
      </ItemGroup>
    </section>
  )
}

/** Mahnverlauf im Rechnungs-Drawer; rendert nichts ohne Mahnungen. */
export function InvoiceReminderHistory({ invoiceId, revision, onSentCount }: { invoiceId: string; revision: number; onSentCount?: (count: number) => void }) {
  const [reminders, setReminders] = useState<Reminder[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [target, setTarget] = useState<Reminder | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    reminderRequest<unknown>(`/v1/reminders?invoice_id=${encodeURIComponent(invoiceId)}`, { signal: controller.signal })
      .then((value) => {
        if (controller.signal.aborted) return
        const list = assertReminderList(value)
        setReminders(list)
        setError(null)
        onSentCount?.(list.filter((reminder) => reminder.sent_at !== null).length)
      })
      .catch((cause: unknown) => { if (!controller.signal.aborted) setError(reminderError(cause)) })
    return () => controller.abort()
  }, [invoiceId, revision, reload, onSentCount])

  async function confirmDelete() {
    if (!target || deleteBusy) return
    setDeleteBusy(true)
    setDeleteError(null)
    try {
      await reminderRequest<unknown>(`/v1/reminders/${encodeURIComponent(target.id)}`, { method: "DELETE" })
      const rest = assertReminderList(await reminderRequest<unknown>(`/v1/reminders?invoice_id=${encodeURIComponent(invoiceId)}`))
      if (rest.some((row) => row.id === target.id)) throw new Error("Die Mahnung ist noch vorhanden. Lade den Drawer neu, statt erneut zu löschen.")
      setReminders(rest)
      onSentCount?.(rest.filter((reminder) => reminder.sent_at !== null).length)
      setTarget(null)
      toast.add({ title: "Mahnung gelöscht", type: "success", timeout: 5000 })
    } catch (cause) {
      setDeleteError(reminderError(cause))
    } finally {
      setDeleteBusy(false)
    }
  }

  if (error) return (
    <Alert variant="destructive">
      <AlertTitle>Mahnverlauf nicht geladen</AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-2">{error}<Button variant="outline" size="sm" onClick={() => setReload((value) => value + 1)}>Erneut versuchen</Button></AlertDescription>
    </Alert>
  )
  if (!reminders?.length) return null
  return (
    <>
      <ReminderHistoryList reminders={reminders} onDelete={(reminder) => { setDeleteError(null); setTarget(reminder) }} />
      <AlertDialog open={!!target} onOpenChange={(next, details) => { if (next) return; if (deleteBusy) details.cancel(); else setTarget(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{target ? reminderLevelLabel(target.level) : "Mahnung"} löschen?</AlertDialogTitle>
            <AlertDialogDescription>
              {target ? `Die Markierung vom ${formatDate(target.sent_at)} wird gelöscht. Die Rechnung bleibt unverändert.` : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteError && <Alert variant="destructive"><AlertTitle>Nicht gelöscht</AlertTitle><AlertDescription>{deleteError}</AlertDescription></Alert>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleteBusy}>Abbrechen</AlertDialogCancel>
            <Button variant="destructive" disabled={deleteBusy} onClick={() => void confirmDelete()}>
              {deleteBusy && <Spinner data-icon="inline-start" aria-hidden />}Löschen
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
