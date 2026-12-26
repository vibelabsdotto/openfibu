"use client"

import { useEffect, useRef, useState } from "react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Badge } from "@/components/ui/badge"
import { Drawer, DrawerContent, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { Field, FieldLabel } from "@/components/ui/field"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { BookkeepingApiError, BookkeepingUiError, bookkeepingError, bookkeepingRequest, confirmPosting, currentBookkeepingOwner, pendingPosting, sameIds, storePosting, validJournal, type BookkeepingOwner, type PostingIntent, type PostingPreview, type PostingResult } from "@/lib/bookkeeping-api"
import { listPeriods } from "@/lib/periods"
import { BookingIssues, BookingItemsTable } from "./booking-items"
import { periodLabel } from "./period-lock-dialog"
import { TaxCatalogState } from "@/components/taxes/tax-details"
import { useTaxCaseCatalog } from "@/components/taxes/use-tax-case-catalog"

/** Betroffene Perioden (JJJJ-MM) der Auswahl, aufsteigend, ohne Duplikate. */
function distinctMonths(items: Array<{ booking_date: string }>): string[] {
  const months = new Set<string>()
  for (const item of items) {
    const month = item.booking_date.slice(0, 7)
    if (/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) months.add(month)
  }
  return [...months].sort()
}

export function PostingDialog({ owner, ids, opener, onClosed, onSaved }: { owner: BookkeepingOwner; ids: string[]; opener: HTMLElement; onClosed: () => void; onSaved: () => void }) {
  const [open, setOpen] = useState(true)
  const [preview, setPreview] = useState<PostingPreview | null>(null)
  const [pending, setPending] = useState<PostingIntent | null>(null)
  const [storageReady, setStorageReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [reviewed, setReviewed] = useState(false)

  const [lockedMonths, setLockedMonths] = useState<Set<string> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const catalog = useTaxCaseCatalog(owner.userId, owner, revision)
  const action = useRef<AbortController | null>(null)
  const succeeded = useRef(false)
  const stableDrawerFocus = useRef(opener.closest('[data-slot="drawer-popup"]')?.querySelector<HTMLElement>('[aria-label="Drawer schließen"]') ?? null)
  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])
    async function load() {
      try {
        await currentBookkeepingOwner(owner.userId, owner, signal)
        const existing = pendingPosting(owner)
        const periods = await listPeriods(signal).catch(() => null)
        if (controller.signal.aborted) return
        setStorageReady(true)
        setLockedMonths(periods ? new Set(periods.filter((entry) => entry.locked).map((entry) => entry.period)) : null)
        if (existing) { setPending(existing); return }
        const data = await bookkeepingRequest<PostingPreview>(owner, "/v1/bookings/posting-preview", signal, "POST", { ids })
        if (typeof data.can_post !== "boolean" || !Array.isArray(data.items) || !sameIds(data.ids, ids) || !sameIds(data.items.map((item) => item.id), ids) || !data.items.every(validJournal) || !/^[a-f0-9]{64}$/i.test(data.fingerprint) || !Array.isArray(data.blocking_issues) || !Array.isArray(data.warning_issues)) throw new BookkeepingUiError("Die Vorschau bestätigt die exakte Auswahl nicht.")
        if (!controller.signal.aborted) { setPreview(data); setError(null) }
      } catch (cause) { if (!controller.signal.aborted) setError(bookkeepingError(cause)) }
    }
    void load()
    return () => controller.abort()
  }, [owner, ids, revision])
  useEffect(() => () => action.current?.abort(), [])
  useEffect(() => {
    if (!busy && !pending) return
    const prevent = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = "" }
    window.addEventListener("beforeunload", prevent)
    return () => window.removeEventListener("beforeunload", prevent)
  }, [busy, pending])
  function completed() {
    succeeded.current = true
    setPending(null); setOpen(false)
    toast.add({
      title: "Buchungen festgeschrieben",
      type: "success",
      timeout: 8000,
    })
    onSaved()
  }
  function run(work: (signal: AbortSignal) => Promise<unknown>) {
    if (action.current) return
    const controller = new AbortController(); action.current = controller
    setBusy(true); setError(null)
    void work(AbortSignal.any([controller.signal, AbortSignal.timeout(60000)])).then(() => {
      if (!controller.signal.aborted) completed()
    }).catch((cause) => { if (!controller.signal.aborted) setError(bookkeepingError(cause)) }).finally(() => {
      if (action.current === controller) action.current = null
      if (!controller.signal.aborted) setBusy(false)
    })
  }
  async function commit(intent: PostingIntent, signal: AbortSignal): Promise<string | null> {

    await currentBookkeepingOwner(owner.userId, owner, signal)
    storePosting(owner, intent); setPending(intent)
    let response: PostingResult
    try { response = await bookkeepingRequest<PostingResult>(owner, "/v1/bookings/posting", signal, "POST", { ids: intent.ids, expected_fingerprint: intent.expected_fingerprint, idempotency_key: intent.idempotency_key }) }
    catch (cause) {
      if (cause instanceof BookkeepingApiError && [400, 409, 422].includes(cause.status) && ["posting_changed", "posting_blocked", "entry_required", "bad_request"].includes(cause.code)) {
        storePosting(owner, null); setPending(null); setPreview(null); setReviewed(false)
      }
      throw cause
    }
    if (response.posted !== true || !sameIds(response.ids, intent.ids)) throw new BookkeepingUiError("Die Schreibantwort bestätigt den Umfang nicht. Nur den gespeicherten Auftrag prüfen.")
    await currentBookkeepingOwner(owner.userId, owner, signal)
    storePosting(owner, null)
    return null
  }
  const items = pending?.items ?? preview?.items ?? []
  const months = distinctMonths(items)
  return <Drawer open={open} swipeDirection="right" onOpenChange={(next, details) => { if (!next && busy) details.cancel(); else setOpen(next) }} onOpenChangeComplete={(next) => { if (!next) onClosed() }}>
    <DrawerContent className="h-dvh w-full max-w-full sm:w-[min(48rem,calc(100vw-3rem))] motion-reduce:transition-none" finalFocus={() => succeeded.current ? stableDrawerFocus.current?.isConnected ? stableDrawerFocus.current : document.getElementById("bookkeeping-title") : opener.isConnected ? opener : document.getElementById("bookkeeping-title")}>
      <DrawerHeader className="p-4 sm:p-6"><DrawerTitle>{pending ? "Offenen Festschreibungsauftrag prüfen" : "Festschreiben per Monatssperre"}</DrawerTitle><DrawerDescription>{pending ? "Ein alter Festschreibungsauftrag dieser Sitzung ist noch nicht bestätigt. Neue Buchungen werden nur noch festgeschrieben, wenn du ihren Monat sperrst." : "Einzelne Buchungen lassen sich nicht festschreiben. Sie werden festgeschrieben, wenn du ihren Monat sperrst."}</DrawerDescription></DrawerHeader>
      <Separator />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-5 overflow-y-auto p-4 *:shrink-0 sm:p-6">
        {error && <Alert variant="destructive"><AlertTitle>{pending ? "Ergebnis noch ungeklärt" : "Festschreibung nicht bestätigt"}</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
        {pending ? <Alert><AlertTitle>Erst den Stand prüfen</AlertTitle><AlertDescription>Der Auftrag kann schon gespeichert sein oder noch laufen. „Gespeicherten Stand prüfen“ liest ihn zurück. „Denselben Auftrag fortsetzen“ sendet ihn unverändert noch einmal.</AlertDescription></Alert>
          : !preview && !error && <div role="status" aria-label="Vorschau wird geladen" className="flex flex-col gap-3"><Skeleton className="h-10 w-1/2" /><Skeleton className="h-32 w-full" /></div>}
        <TaxCatalogState resource={catalog} />
        {!!items.length && <>
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-lg font-medium tabular-nums">{items.length === 1 ? "1 Buchung" : `${items.length} Buchungen`}</p>
            {months.map((month) => <Badge key={month} variant={lockedMonths?.has(month) ? "destructive" : "outline"}>{periodLabel(month)}{lockedMonths === null ? "" : lockedMonths.has(month) ? ", gesperrt" : ", offen"}</Badge>)}
            {preview && (preview.blocking_issues.length ? <Badge variant="destructive">{preview.blocking_issues.length} Blocker</Badge> : <Badge variant="secondary">Bereit</Badge>)}
          </div>
          {preview && <BookingIssues blocking={preview.blocking_issues} warnings={preview.warning_issues} items={preview.items} fallback="Buchung" owner={owner} />}
          <BookingItemsTable label="Festzuschreibende Buchungen" items={items} issues={preview ? [...preview.blocking_issues, ...preview.warning_issues] : []} catalog={catalog.data} />
        </>}
        {!pending && preview?.can_post && !preview.blocking_issues.length && <Field orientation="horizontal"><Checkbox id="posting-reviewed" checked={reviewed} disabled={busy} onCheckedChange={setReviewed} /><FieldLabel htmlFor="posting-reviewed">{items.length === 1 ? "Ich habe die Buchung geprüft. Sie wird unveränderbar festgeschrieben." : `Ich habe alle ${items.length} Buchungen geprüft. Sie werden unveränderbar festgeschrieben.`}</FieldLabel></Field>}
      </div>
      <Separator />
      <DrawerFooter className="flex-row flex-wrap justify-end gap-2 p-4 sm:px-6">
        <Button variant="outline" className="mr-auto" disabled={busy} onClick={() => setOpen(false)}>{pending ? "Schließen, Auftrag bleibt offen" : "Abbrechen"}</Button>
        {pending ? <><Button variant="outline" className="h-auto min-h-8 whitespace-normal" disabled={busy} onClick={() => run((signal) => confirmPosting(owner, pending, signal))}>Gespeicherten Stand prüfen</Button><Button className="h-auto min-h-8 whitespace-normal" disabled={busy} onClick={() => run((signal) => commit(pending, signal))}>{busy && <Spinner data-icon="inline-start" />}Denselben Auftrag fortsetzen</Button></> : preview?.can_post && !preview.blocking_issues.length ? <Button disabled={busy || !reviewed || !storageReady} onClick={() => { if (preview && reviewed) run((signal) => commit({ ids: [...preview.ids], expected_fingerprint: preview.fingerprint, idempotency_key: crypto.randomUUID(), items: preview.items }, signal)) }}>{busy && <Spinner data-icon="inline-start" />}Festschreiben</Button> : error || preview ? <Button variant="outline" disabled={busy || !storageReady} onClick={() => { setPreview(null); setReviewed(false); setError(null); setRevision((value) => value + 1) }}>Auswahl erneut prüfen</Button> : null}
      </DrawerFooter>
    </DrawerContent>
  </Drawer>
}
