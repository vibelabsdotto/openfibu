"use client"

import { useEffect, useRef, useState } from "react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"
import { bookkeepingError, bookkeepingRequest, BookkeepingUiError, type BookkeepingOwner } from "@/lib/bookkeeping-api"
import { formatDateTime, formatMonth } from "@/lib/format"
import { parsePeriod, type PeriodEvent } from "@/lib/periods"
import { BookkeepingDrawer } from "./bookkeeping-shared"

/** Lock notes and unlock reasons of one month, newest first. */
export function PeriodHistory({ history, note }: { history: PeriodEvent[]; note?: string }) {
  if (!history.length) return note ? <section className="flex flex-col gap-1 text-sm"><h3 className="font-medium">Notiz</h3><p className="whitespace-pre-wrap break-words text-muted-foreground">{note}</p></section> : null
  return <section className="flex min-w-0 flex-col gap-2" aria-label="Verlauf des Monats">
    <h3 className="text-sm font-medium">Verlauf</h3>
    <ol className="flex flex-col gap-3 border-l pl-4">{history.map((event, index) => <li key={`${event.at}:${index}`} className="flex flex-col gap-0.5 text-sm">
      <p><span className="font-medium">{event.action === "lock" ? "Gesperrt" : "Entsperrt"}</span> <span className="text-muted-foreground tabular-nums">{formatDateTime(event.at)}</span></p>
      <p className="break-words text-xs text-muted-foreground">von {event.actor || "unbekannt"}</p>
      {event.reason && <p className="whitespace-pre-wrap break-words">{event.reason}</p>}
    </li>)}</ol>
  </section>
}

export function PeriodUnlockDrawer({ owner, period, history, note, opener, onClosed, onSaved }: { owner: BookkeepingOwner; period: string; history: PeriodEvent[]; note: string; opener: HTMLElement; onClosed: () => void; onSaved: () => void }) {
  const [reason, setReason] = useState("")
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const action = useRef<AbortController | null>(null)
  useEffect(() => () => action.current?.abort(), [])
  async function submit() {
    if (action.current || !reason.trim()) return
    const controller = new AbortController(); action.current = controller
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])
    setBusy(true); setError(null)
    try {
      const result = parsePeriod(await bookkeepingRequest<unknown>(owner, `/v1/periods/${encodeURIComponent(period)}/unlock`, signal, "POST", { reason: reason.trim() }))
      const periods = await bookkeepingRequest<unknown[]>(owner, "/v1/periods", signal)
      if (result.period !== period || result.locked || !Array.isArray(periods) || !periods.map(parsePeriod).some((item) => item.period === period && !item.locked)) throw new BookkeepingUiError("Das Entsperren wurde nicht bestätigt. Prüfe den aktuellen Stand, bevor du es erneut versuchst.")
      if (!controller.signal.aborted) { setDone(true); onSaved(); toast.add({ title: `${formatMonth(period)} entsperrt`, description: "Festgeschriebene Buchungen bleiben unverändert.", type: "success" }) }
    } catch (cause) { if (!controller.signal.aborted) setError(bookkeepingError(cause)) }
    finally { action.current = null; if (!controller.signal.aborted) setBusy(false) }
  }
  return <BookkeepingDrawer size="sm" title={`${formatMonth(period)} entsperren`} description="Monat für Ergänzungen öffnen." opener={opener} onClosed={onClosed} busy={busy} dirty={!!reason.trim() && !done} closed={done}
    footer={<Button disabled={busy || !reason.trim() || done} onClick={() => void submit()}>{busy && <Spinner data-icon="inline-start" />}Entsperren</Button>}>
    <p className="text-sm text-muted-foreground">Danach kannst du in diesem Monat wieder buchen und stornieren. Festgeschriebene Buchungen bleiben festgeschrieben. Neue Buchungen werden festgeschrieben, wenn du den Monat wieder sperrst.</p>
    {error && <Alert variant="destructive"><AlertTitle>Entsperren nicht bestätigt</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
    <Field><FieldLabel htmlFor="period-unlock-reason">Begründung</FieldLabel><Textarea id="period-unlock-reason" maxLength={500} value={reason} disabled={busy || done} required onChange={(event) => setReason(event.target.value)} /><FieldDescription>Pflichtfeld. Steht danach im Verlauf des Monats.</FieldDescription></Field>
    <PeriodHistory history={history} note={note} />
  </BookkeepingDrawer>
}
