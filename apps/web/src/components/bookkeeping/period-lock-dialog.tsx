"use client"

import { useEffect, useRef, useState } from "react"
import { ChevronDownIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Drawer, DrawerContent, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { Textarea } from "@/components/ui/textarea"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { BookkeepingApiError, bookkeepingError, currentBookkeepingOwner, type BookkeepingOwner } from "@/lib/bookkeeping-api"
import { clearLock, commitLock, confirmLock, lockPreview, pendingLock, persistLock, type LockIntent, type LockPreview, type LockResult } from "@/lib/period-lock"
import { isPeriodValue } from "@/lib/periods"
import { BookingIssues, BookingItemsTable } from "./booking-items"

const monthNames = Array.from({ length: 12 }, (_, index) => new Intl.DateTimeFormat("de-DE", { month: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2026, index, 1))))
export const monthItems = monthNames.map((label, index) => ({ value: String(index + 1).padStart(2, "0"), label }))
/** "2026-10" → "Oktober 2026" */
export const periodLabel = (period: string) => isPeriodValue(period) ? `${monthNames[Number(period.slice(5, 7)) - 1]} ${period.slice(0, 4)}` : period

export function PeriodLockDialog({ owner, period, opener, onClosed, onSaved }: { owner: BookkeepingOwner; period: string; opener: HTMLElement; onClosed: () => void; onSaved: () => void }) {
  const [open, setOpen] = useState(true)
  const [preview, setPreview] = useState<LockPreview | null>(null)
  const [pending, setPending] = useState<LockIntent | null>(null)
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [reviewed, setReviewed] = useState(false)
  const [note, setNote] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const action = useRef<AbortController | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])
    void (async () => {
      try {
        await currentBookkeepingOwner(owner.userId, owner, signal)
        const existing = pendingLock(owner)
        if (existing) { setPending(existing); setReady(true); return }
        const data = await lockPreview(owner, period, signal)
        if (!controller.signal.aborted) { setPreview(data); setReady(true) }
      } catch (cause) { if (!controller.signal.aborted) setError(bookkeepingError(cause)) }
    })()
    return () => controller.abort()
  }, [owner, period, revision])
  useEffect(() => () => action.current?.abort(), [])
  useEffect(() => {
    if (!pending && !busy) return
    const prevent = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = "" }
    window.addEventListener("beforeunload", prevent)
    return () => window.removeEventListener("beforeunload", prevent)
  }, [pending, busy])
  function completed(result: LockResult) {
    setPending(null); setOpen(false)
    toast.add({ title: result.locked ? `${periodLabel(result.period)} gesperrt` : "Auftrag bestätigt, Periode inzwischen wieder offen", description: result.locked ? "Die Buchungen sind festgeschrieben und zurückgelesen." : "Die früher festgeschriebenen Buchungen bleiben unveränderbar. Dieser Auftrag sperrt die Periode nicht erneut.", type: "success" })
    onSaved()
  }
  async function run(intent: LockIntent, write: boolean, fresh = false) {
    if (action.current) return
    const controller = new AbortController(); action.current = controller
    const signal = () => AbortSignal.any([controller.signal, AbortSignal.timeout(120000)])
    setBusy(true); setError(null)
    try {
      await currentBookkeepingOwner(owner.userId, owner, signal())
      persistLock(owner, intent); setPending(intent)
      if (write) {
        // Recovery always checks the exact command before a deliberate same-key retry.
        if (!fresh) {
          try { const result = await confirmLock(owner, intent, signal()); if (!controller.signal.aborted) completed(result); return }
          catch { await currentBookkeepingOwner(owner.userId, owner, signal()) }
        }
        try { await commitLock(owner, intent, signal()) }
        catch (cause) {
          // Only a first, definitive validation rejection permits a new review.
          if (fresh && cause instanceof BookkeepingApiError && cause.status === 409 && ["period_lock_changed", "period_lock_blocked"].includes(cause.code)) {
            await currentBookkeepingOwner(owner.userId, owner, signal())
            clearLock(owner, intent); setPending(null); setPreview(null); setReviewed(false)
            setError(cause.code === "period_lock_changed" ? "Die Vorschau hat sich geändert. Lade sie neu und prüfe die Buchungen erneut." : "Die Periode enthält Blocker. Lade die Vorschau neu und kläre die Hinweise je Buchung.")
            return
          }
          // Transport/HTTP ambiguity: fresh timeout, same lifecycle, no automatic POST.
        }
      }
      const result = await confirmLock(owner, intent, signal())
      if (!controller.signal.aborted) completed(result)
    } catch (cause) { if (!controller.signal.aborted) setError(bookkeepingError(cause)) }
    finally { if (action.current === controller) action.current = null; if (!controller.signal.aborted) setBusy(false) }
  }
  const items = pending?.items ?? preview?.items ?? []
  const target = pending?.period ?? period
  const canCommit = ready && preview?.can_lock && !preview.period_state.locked && !preview.blocking_issues.length
  const otherMonths = items.filter((item) => !item.booking_date.startsWith(target) && !(item.tax_date ?? item.booking_date).startsWith(target)).length
  return <Drawer open={open} swipeDirection="right" onOpenChange={(next, details) => { if (!next && busy) details.cancel(); else setOpen(next) }} onOpenChangeComplete={(next) => { if (!next) onClosed() }}>
    <DrawerContent className="h-dvh w-full max-w-full sm:w-[min(54rem,calc(100vw-3rem))] motion-reduce:transition-none" finalFocus={() => opener.isConnected ? opener : document.getElementById("bookkeeping-title")}>
      <DrawerHeader className="p-4 sm:p-6"><DrawerTitle>{pending ? `Offene Sperre ${periodLabel(target)} prüfen` : `${periodLabel(target)} sperren`}</DrawerTitle><DrawerDescription>{pending ? "Ein früherer Sperrauftrag dieser Sitzung ist noch nicht bestätigt." : "Alle Entwürfe dieses Monats werden festgeschrieben, danach ist der Monat gesperrt."}</DrawerDescription></DrawerHeader>
      <Separator />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-5 overflow-y-auto p-4 *:shrink-0 sm:p-6">
        {error && <Alert variant="destructive"><AlertTitle>{pending ? "Ergebnis noch ungeklärt" : "Prüfung nicht abgeschlossen"}</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
        {pending && <Alert><AlertTitle>Erst den Stand prüfen</AlertTitle><AlertDescription>Der Auftrag kann schon abgeschlossen sein oder noch laufen. „Gespeicherten Stand prüfen“ liest ihn zurück. „Denselben Auftrag fortsetzen“ sendet ihn unverändert mit demselben Schlüssel.<span className="break-all text-xs">Schlüssel {pending.payload.idempotency_key}</span></AlertDescription></Alert>}
        {!ready && !error && <div role="status" aria-label="Vorschau wird geladen" className="flex flex-col gap-3"><Skeleton className="h-16 w-full" /><Skeleton className="h-40 w-full" /></div>}
        {(preview || pending) && <>
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-lg font-medium tabular-nums">{items.length === 1 ? "1 Buchung" : `${items.length} Buchungen`}</p>
            {otherMonths > 0 && <Badge variant="outline">{otherMonths} aus anderen Monaten</Badge>}
            {preview && (preview.blocking_issues.length ? <Badge variant="destructive">{preview.blocking_issues.length} Blocker</Badge> : <Badge variant="secondary">Bereit zum Sperren</Badge>)}
          </div>
          {preview && <BookingIssues blocking={preview.blocking_issues} warnings={preview.warning_issues} items={preview.items} fallback={periodLabel(target)} />}
          <Collapsible className="rounded-lg border">
            <CollapsibleTrigger render={<Button variant="ghost" className="w-full justify-between" />}>Was beim Sperren passiert<ChevronDownIcon data-icon="inline-end" /></CollapsibleTrigger>
            <CollapsibleContent className="flex flex-col gap-2 px-3 pb-3 text-sm text-muted-foreground">
              <p>Buchungsmonat und wirksamer Steuermonat bestimmen die Auswahl. Ohne eigenes Steuerdatum gilt das Buchungsdatum. Zusammengehörige Buchungszeilen und nötige Stornoursprünge kommen vollständig hinzu, auch aus anderen Monaten. Filter in der Buchungsliste ändern daran nichts.</p>
              <p>Entsperren erlaubt später nur Ergänzungen. Festgeschriebene Buchungen bleiben unverändert.</p>
              <p>Das ist kein Jahresabschluss und keine Bestätigung, dass die Steuerdaten vollständig sind.</p>
            </CollapsibleContent>
          </Collapsible>
          {items.length ? <BookingItemsTable label={`Buchungen für ${periodLabel(target)}`} items={items} issues={preview ? [...preview.blocking_issues, ...preview.warning_issues] : []} />
            : <p className="text-sm text-muted-foreground">Keine offenen Entwürfe in diesem Monat. Du kannst ihn trotzdem sperren.</p>}
        </>}
        <Field><FieldLabel htmlFor="period-lock-note">Notiz</FieldLabel><Textarea id="period-lock-note" maxLength={500} value={pending?.payload.note ?? note} disabled={busy || !!pending} onChange={(event) => setNote(event.target.value)} /><FieldDescription>Optional, wird mit der Sperre gespeichert.</FieldDescription></Field>
        {!pending && canCommit && <Field orientation="horizontal"><Checkbox id="period-lock-reviewed" checked={reviewed} disabled={busy} onCheckedChange={setReviewed} /><FieldLabel htmlFor="period-lock-reviewed">Ich habe alle {items.length === 1 ? "Buchung" : `${items.length} Buchungen`} geprüft, auch die aus anderen Monaten. Sie werden festgeschrieben.</FieldLabel></Field>}
      </div>
      <Separator />
      <DrawerFooter className="flex-row flex-wrap justify-end gap-2 p-4 sm:px-6"><Button variant="outline" className="mr-auto" disabled={busy} onClick={() => setOpen(false)}>{pending ? "Schließen, Auftrag bleibt offen" : "Abbrechen"}</Button>
        {pending ? <><Button variant="outline" className="h-auto min-h-8 whitespace-normal" disabled={busy} onClick={() => void run(pending, false)}>Gespeicherten Stand prüfen</Button><Button className="h-auto min-h-8 whitespace-normal" disabled={busy} onClick={() => void run(pending, true)}>{busy && <Spinner data-icon="inline-start" />}Denselben Auftrag fortsetzen</Button></> : <><Button variant="outline" disabled={busy} onClick={() => { setPreview(null); setReady(false); setReviewed(false); setError(null); setRevision((value) => value + 1) }}>Vorschau neu laden</Button><Button className="h-auto min-h-8 whitespace-normal" disabled={busy || !canCommit || !reviewed} onClick={() => { if (preview && reviewed) void run({ owner, period, payload: { version: "period-lock-v1", expected_fingerprint: preview.fingerprint, idempotency_key: crypto.randomUUID(), note }, ids: [...preview.ids], items: preview.items }, true, true) }}>{busy && <Spinner data-icon="inline-start" />}Festschreiben und sperren</Button></>}
      </DrawerFooter>
    </DrawerContent>
  </Drawer>
}
