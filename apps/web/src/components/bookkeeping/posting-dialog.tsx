"use client"

import { useEffect, useRef, useState } from "react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldLabel } from "@/components/ui/field"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { BookkeepingApiError, BookkeepingUiError, bookkeepingError, bookkeepingIssue, bookkeepingRequest, confirmPosting, currentBookkeepingOwner, pendingPosting, sameIds, storePosting, validJournal, type BookkeepingOwner, type PostingIntent, type PostingPreview, type PostingResult } from "@/lib/bookkeeping-api"
import { listPeriods, lockPeriod } from "@/lib/periods"
import { formatDate, formatMoney } from "@/lib/invoices"
import { ResourceState } from "./bookkeeping-shared"
import { TaxCatalogState, TaxDetails } from "@/components/taxes/tax-details"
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
  const [lockPeriods, setLockPeriods] = useState(false)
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
  function completed(lockFailed: string | null) {
    succeeded.current = true
    setPending(null); setOpen(false)
    toast.add({
      title: lockFailed
        ? `Festgeschrieben, aber Periode ${lockFailed} nicht gesperrt`
        : "Buchungen festgeschrieben und zurückgelesen",
      description: lockFailed ? "Die Buchungen sind gespeichert. Die Sperre im Buchungen-Tab erneut versuchen." : undefined,
      type: lockFailed ? "warning" : "success",
      timeout: 8000,
    })
    onSaved()
  }
  function run(work: (signal: AbortSignal) => Promise<unknown>) {
    if (action.current) return
    const controller = new AbortController(); action.current = controller
    setBusy(true); setError(null)
    void work(AbortSignal.any([controller.signal, AbortSignal.timeout(60000)])).then((result) => {
      if (!controller.signal.aborted) completed(typeof result === "string" ? result : null)
    }).catch((cause) => { if (!controller.signal.aborted) setError(bookkeepingError(cause)) }).finally(() => {
      if (action.current === controller) action.current = null
      if (!controller.signal.aborted) setBusy(false)
    })
  }
  async function commit(intent: PostingIntent, signal: AbortSignal): Promise<string | null> {
    const wantLock = lockPeriods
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
    await confirmPosting(owner, intent, signal)
    if (!wantLock) return null
    let failed: string | null = null
    for (const month of distinctMonths(intent.items)) {
      if (lockedMonths?.has(month)) continue
      try {
        const controller = new AbortController()
        const timeout = setTimeout(() => controller.abort(), 15000)
        try {
          await lockPeriod(month, undefined, controller.signal)
        } finally {
          clearTimeout(timeout)
        }
      } catch {
        failed ??= month
      }
      if (signal.aborted) return failed
    }
    return failed
  }
  const items = pending?.items ?? preview?.items ?? []
  const dates = items.map((item) => item.booking_date).sort()
  const months = distinctMonths(items)
  return <Dialog open={open} onOpenChange={(next, details) => { if (!next && busy) details.cancel(); else setOpen(next) }} onOpenChangeComplete={(next) => { if (!next) onClosed() }}>
    <DialogContent showCloseButton={false} className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl" finalFocus={() => succeeded.current ? stableDrawerFocus.current?.isConnected ? stableDrawerFocus.current : document.getElementById("bookkeeping-title") : opener.isConnected ? opener : document.getElementById("bookkeeping-title")}>
      <DialogHeader><DialogTitle>{pending ? "Festschreibungsauftrag prüfen" : "Ausgewählte Buchungen festschreiben"}</DialogTitle><DialogDescription>Nur diese Buchungen werden atomar festgeschrieben. Danach sind sie nicht mehr frei bearbeitbar. Perioden werden nur gesperrt, wenn du es unten auswählst.</DialogDescription></DialogHeader>
      {error && <Alert variant="destructive"><AlertTitle>{pending ? "Ergebnis noch ungeklärt" : "Festschreibung nicht bestätigt"}</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
      {pending ? <Alert><AlertTitle>Offener Auftrag dieser Sitzung</AlertTitle><AlertDescription>Der erste Auftrag kann bereits gespeichert sein oder noch laufen. Zuerst zurücklesen. „Denselben Auftrag fortsetzen“ verwendet unverändert dieselben IDs, denselben Fingerprint und denselben Wiederholungsschlüssel.</AlertDescription></Alert> : <ResourceState loading={!preview && !error} error={null} empty={false} onRetry={() => { setPreview(null); setReviewed(false); setError(null); setRevision((value) => value + 1) }} emptyTitle="Keine Auswahl" emptyDescription="Wähle Entwürfe aus.">{null}</ResourceState>}
      <TaxCatalogState resource={catalog} />
      {!!items.length && <><p className="text-sm font-medium">{items.length} {items.length === 1 ? "Buchung" : "Buchungen"} · {formatDate(dates[0])} bis {formatDate(dates.at(-1))}</p><ul className="flex max-h-60 flex-col gap-2 overflow-y-auto rounded-lg border p-3">{items.map((item) => <li key={item.id} className="flex flex-wrap justify-between gap-2 text-sm"><span className="min-w-0 break-words">{item.document_number || "Ohne Belegnummer"} · {formatDate(item.booking_date)}<span className="block text-xs text-muted-foreground">{item.notes || "Ohne Buchungstext"}</span></span><span className="tabular-nums">{formatMoney(item.amount, item.currency)}</span><TaxDetails value={item} catalog={catalog.data} /></li>)}</ul></>}
      {months.length > 0 && <div className="flex flex-col gap-2">
        <p className="text-sm font-medium">Betroffene Perioden</p>
        <p className="text-sm text-muted-foreground">{months.map((month) => lockedMonths === null ? month : lockedMonths.has(month) ? `${month} (gesperrt)` : `${month} (offen)`).join(" · ")}</p>
        {!pending && preview?.can_post && !preview.blocking_issues.length && months.some((month) => lockedMonths && !lockedMonths.has(month)) && <Field orientation="horizontal"><Checkbox id="posting-lock-periods" checked={lockPeriods} disabled={busy || lockedMonths === null} onCheckedChange={setLockPeriods} /><FieldLabel htmlFor="posting-lock-periods">Offene Perioden nach der Festschreibung sperren. Der Server lehnt danach Buchungen in diesen Monaten ab.</FieldLabel></Field>}
      </div>}
      {preview && [...preview.blocking_issues, ...preview.warning_issues].map((issue, index) => <Alert key={`${issue.id}:${issue.code}:${index}`} variant={index < preview.blocking_issues.length ? "destructive" : "default"}><AlertTitle>{index < preview.blocking_issues.length ? "Blocker" : "Hinweis"}: {preview.items.find((item) => item.id === issue.id)?.document_number || issue.id}</AlertTitle><AlertDescription>{bookkeepingIssue(issue.code)}<span className="mt-1 block text-xs">Prüfcode: {issue.code}</span></AlertDescription></Alert>)}
      {!pending && preview?.can_post && !preview.blocking_issues.length && <Field orientation="horizontal"><Checkbox id="posting-reviewed" checked={reviewed} disabled={busy} onCheckedChange={setReviewed} /><FieldLabel htmlFor="posting-reviewed">Ich habe die Auswahl geprüft und möchte genau diese Buchungen unveränderbar festschreiben.</FieldLabel></Field>}
      <DialogFooter className="flex-wrap">
        <Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>{pending ? "Schließen, Auftrag bleibt offen" : "Abbrechen"}</Button>
        {pending ? <><Button variant="outline" className="h-auto min-h-8 whitespace-normal" disabled={busy} onClick={() => run((signal) => confirmPosting(owner, pending, signal))}>Gespeicherten Stand prüfen</Button><Button className="h-auto min-h-8 whitespace-normal" disabled={busy} onClick={() => run((signal) => commit(pending, signal))}>{busy && <Spinner data-icon="inline-start" />}Denselben Auftrag fortsetzen</Button></> : preview?.can_post && !preview.blocking_issues.length ? <Button disabled={busy || !reviewed || !storageReady} onClick={() => { if (preview && reviewed) run((signal) => commit({ ids: [...preview.ids], expected_fingerprint: preview.fingerprint, idempotency_key: crypto.randomUUID(), items: preview.items }, signal)) }}>{busy && <Spinner data-icon="inline-start" />}Jetzt festschreiben</Button> : error || preview ? <Button variant="outline" disabled={busy || !storageReady} onClick={() => { setPreview(null); setReviewed(false); setError(null); setRevision((value) => value + 1) }}>Auswahl erneut prüfen</Button> : null}
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
