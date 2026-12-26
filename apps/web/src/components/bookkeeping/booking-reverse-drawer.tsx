"use client"

import { useEffect, useRef, useState } from "react"
import { ArrowRightIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Item } from "@/components/ui/item"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"
import { BookkeepingApiError, bookkeepingError, bookkeepingId, bookkeepingRequest, readJournal, type BookkeepingAccount, type BookkeepingOwner, type JournalDetail } from "@/lib/bookkeeping-api"
import { bookingText } from "@/lib/booking-labels"
import { formatDate, formatMinor, formatMonth } from "@/lib/format"
import { isIsoDate } from "@/lib/invoices"
import { reversalDay } from "@/lib/reversal"
import { BookkeepingDrawer } from "./bookkeeping-shared"

const MIN_REASON = 10

function Account({ side, account }: { side: string; account: BookkeepingAccount | null }) {
  return <div className="flex min-w-0 flex-1 flex-col"><span className="text-xs text-muted-foreground">{side}</span><span className="break-words">{account ? <><span className="tabular-nums">{account.number}</span> {account.name}</> : "Nicht angegeben"}</span></div>
}

/** Storno via `POST /v1/bookings/:id/reverse`; success only after the original reads back as reversed. */
export function BookingReverseDrawer({ owner, row, locked, opener, onClosed, onDone }: { owner: BookkeepingOwner; row: JournalDetail; locked: Set<string>; opener: HTMLElement; onClosed: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("")
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const action = useRef<AbortController | null>(null)
  useEffect(() => () => action.current?.abort(), [])
  // The same day the server takes without a date; what is shown here is what gets sent.
  const proposed = reversalDay(row.booking_date, locked)
  const [date, setDate] = useState(proposed)
  const month = formatMonth(date.slice(0, 7))
  const dateIssue = !isIsoDate(date) ? "Trage ein vollständiges Datum ein." : date < row.booking_date ? `Ein Storno kann nicht vor der Buchung vom ${formatDate(row.booking_date)} liegen.`
    : locked.has(date.slice(0, 7)) ? `${month} ist gesperrt. Wähle einen Tag in einem offenen Monat.` : null
  const ready = reason.trim().length >= MIN_REASON && !dateIssue
  const label = row.document_number || "Buchung ohne Belegnummer"
  async function submit() {
    if (action.current || !ready) return
    const controller = new AbortController(); action.current = controller
    const signal = () => AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])
    setBusy(true); setError(null)
    let failure: unknown = null
    let created: string | null = null
    try {
      const result = await bookkeepingRequest<{ id?: unknown; reversal_of?: unknown } | null>(owner, `/v1/bookings/${encodeURIComponent(row.id)}/reverse`, signal(), "POST", { reason: reason.trim(), date })
      created = bookkeepingId(result?.id) && result?.reversal_of === row.id ? result.id : null
    } catch (cause) { failure = cause }
    try {
      // The endpoint has no replay key. Only a reversal that reads back with this origin counts.
      const reversal = created ? await readJournal(owner, created, signal()) : null
      const confirmed = reversal?.reversal_of === row.id
      const current = confirmed ? null : await readJournal(owner, row.id, signal())
      // Datum und Monat der Erfolgsmeldung kommen aus der gespeicherten Gegenbuchung, nicht aus der Uhr des Browsers.
      const draft = confirmed ? reversal : current?.reversal_draft_id ? await readJournal(owner, current.reversal_draft_id, signal()).catch(() => null) : null
      if (controller.signal.aborted) return
      setConfirm(false)
      if (confirmed || current?.reversal_draft_id || current?.reversed_by) {
        setDone(true); onDone()
        const booked = draft?.reversal_of === row.id ? draft.booking_date : null
        toast.add({ title: `${label} storniert`, description: booked ? `Die Gegenbuchung steht als Entwurf am ${formatDate(booked)} im ${formatMonth(booked.slice(0, 7))}.` : "Die Gegenbuchung steht als Entwurf im Journal.", type: "success" })
        return
      }
      setError(failure instanceof BookkeepingApiError && failure.code === "period_locked" ? failure.detail ?? `${month} ist gesperrt. Wähle einen Tag in einem offenen Monat.` : failure ? bookkeepingError(failure) : "Der Storno ist nicht bestätigt. Lade die Buchung neu, bevor du es erneut versuchst.")
    } catch (cause) { if (!controller.signal.aborted) { setConfirm(false); setError(bookkeepingError(failure ?? cause)) } }
    finally { action.current = null; if (!controller.signal.aborted) setBusy(false) }
  }
  return <BookkeepingDrawer size="sm" title={`${label} stornieren`} description="Gegenbuchung prüfen und Storno bestätigen." opener={opener} onClosed={onClosed} busy={busy} dirty={(!!reason.trim() || date !== proposed) && !done} closed={done}
    footer={<Button variant="destructive" disabled={busy || !ready || done} onClick={() => setConfirm(true)}>Stornieren</Button>}>
    <p className="text-sm text-muted-foreground">Ein Storno löscht nichts. OpenFibu legt eine Gegenbuchung mit umgekehrtem Vorzeichen an. Beide Buchungen bleiben im Journal.</p>
    {error && <Alert variant="destructive"><AlertTitle>Storno nicht bestätigt</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
    <section className="flex min-w-0 flex-col gap-2" aria-label="Vorschau der Gegenbuchung">
      <h3 className="text-sm font-medium">Gegenbuchung</h3>
      <Item variant="outline" className="flex-col items-stretch gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2"><span className="text-sm tabular-nums">{dateIssue ? "Datum fehlt" : formatDate(date)}</span><span className="text-lg font-semibold tabular-nums">{formatMinor(-row.amount, row.currency)}</span></div>
        <div className="flex min-w-0 items-start gap-2 text-sm"><Account side="Soll" account={row.debit_account} /><ArrowRightIcon aria-hidden className="mt-4 shrink-0 text-muted-foreground" /><Account side="Haben" account={row.credit_account} /></div>
        {row.tax_amount !== 0 && <p className="text-sm text-muted-foreground tabular-nums">Steuer {formatMinor(-row.tax_amount, row.currency)}</p>}
        <p className="break-words text-sm">Storno: {bookingText(row.notes) || "ohne Buchungstext"}</p>
      </Item>
    </section>
    <Field data-invalid={!!dateIssue || undefined}><FieldLabel htmlFor="booking-reverse-date">Datum der Gegenbuchung</FieldLabel><Input id="booking-reverse-date" type="date" className="sm:max-w-xs" min={row.booking_date} value={date} disabled={busy || done} aria-invalid={!!dateIssue} onChange={(event) => setDate(event.target.value)} />
      {dateIssue ? <FieldError>{dateIssue}</FieldError> : <FieldDescription>{date !== proposed ? "" : proposed === row.booking_date ? "Vorgeschlagen ist der Tag der Buchung. " : `${formatMonth(row.booking_date.slice(0, 7))} ist gesperrt. Vorgeschlagen ist der erste offene Tag danach. `}Die Gegenbuchung bleibt ein Entwurf, bis du {month} sperrst. Bis dahin kannst du sie löschen.</FieldDescription>}</Field>
    <Field><FieldLabel htmlFor="booking-reverse-reason">Begründung</FieldLabel><Textarea id="booking-reverse-reason" maxLength={500} value={reason} disabled={busy || done} required onChange={(event) => setReason(event.target.value)} /><FieldDescription>Pflichtfeld, mindestens 10 Zeichen. Steht danach im Verlauf beider Buchungen.</FieldDescription></Field>
    <AlertDialog open={confirm} onOpenChange={(next, details) => { if (!next && busy) { details.cancel(); return } setConfirm(next) }}>
      <AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>{label} stornieren?</AlertDialogTitle><AlertDialogDescription>Die Gegenbuchung über {formatMinor(-row.amount, row.currency)} wird sofort als Entwurf am {formatDate(date)} angelegt.</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel disabled={busy}>Abbrechen</AlertDialogCancel><AlertDialogAction variant="destructive" disabled={busy} onClick={() => void submit()}>{busy && <Spinner data-icon="inline-start" />}Stornieren</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </BookkeepingDrawer>
}
