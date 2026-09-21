"use client"

import { useEffect, useRef, useState } from "react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldLabel } from "@/components/ui/field"
import { Textarea } from "@/components/ui/textarea"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { BookkeepingApiError, bookkeepingError, bookkeepingIssue, currentBookkeepingOwner, type BookkeepingOwner } from "@/lib/bookkeeping-api"
import { clearLock, commitLock, confirmLock, lockPreview, pendingLock, persistLock, type LockIntent, type LockPreview, type LockResult } from "@/lib/period-lock"
import { formatDate, formatMoney } from "@/lib/invoices"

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
    toast.add({ title: result.locked ? "Periode gesperrt, Buchungen zurückgelesen" : "Auftrag bestätigt, Periode inzwischen wieder offen", description: result.locked ? undefined : "Die früher festgeschriebenen Buchungen bleiben unveränderbar. Dieser Auftrag sperrt die Periode nicht erneut.", type: "success" })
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
            setError(cause.code === "period_lock_changed" ? "Die Vorschau hat sich geändert. Alle Buchungen erneut laden und prüfen." : "Die Periode enthält fachliche Blocker. Die Vorschau erneut laden und die Hinweise je Buchung klären.")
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
  return <Dialog open={open} onOpenChange={(next, details) => { if (!next && busy) details.cancel(); else setOpen(next) }} onOpenChangeComplete={(next) => { if (!next) onClosed() }}>
    <DialogContent showCloseButton={false} className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-3xl" finalFocus={() => opener.isConnected ? opener : document.getElementById("bookkeeping-title")}>
      <DialogHeader><DialogTitle>Periode {target}: {pending ? "offenen Sperrauftrag prüfen" : "prüfen und sperren"}</DialogTitle><DialogDescription>Die Entwürfe der Periode werden gemeinsam verbindlich ins Journal übernommen und die Periode wird gesperrt. Listenfilter im Journal begrenzen diese Auswahl nicht.</DialogDescription></DialogHeader>
      <Alert><AlertTitle>Vollständige Buchungsvorgänge</AlertTitle><AlertDescription>Buchungsmonat und wirksamer Steuermonat bestimmen die Auswahl. Zusammengehörige Buchungszeilen und nötige Stornoursprünge kommen vollständig hinzu, auch aus anderen Monaten. Ohne eigenes Steuerdatum gilt das Buchungsdatum. Entsperren erlaubt nur Ergänzungen, keine Änderung bereits verbindlicher Buchungen. Dies ist kein Jahresabschluss und keine Bestätigung der steuerlichen Vollständigkeit.</AlertDescription></Alert>
      {error && <Alert variant="destructive"><AlertTitle>{pending ? "Ergebnis noch ungeklärt" : "Prüfung nicht abgeschlossen"}</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
      {pending && <Alert><AlertTitle>Gespeicherter Auftrag dieser Sitzung</AlertTitle><AlertDescription>Der Auftrag kann bereits abgeschlossen sein oder noch laufen. Zuerst seinen Stand prüfen. Fortsetzen sendet nur den ursprünglichen Inhalt mit demselben Schlüssel. Schlüssel: <span className="break-all">{pending.payload.idempotency_key}</span></AlertDescription></Alert>}
      {!ready && !error && <p role="status">Vollständige Periodenvorschau wird geladen …</p>}
      {(preview || pending) && <><p className="text-sm font-medium">Exakte Auswahl: {items.length} Buchungen</p>{!items.length ? <p className="text-sm text-muted-foreground">Keine aktiven Entwürfe in dieser Periode. Die leere Periode kann gesperrt werden.</p> : <ul className="flex max-h-80 flex-col gap-3 overflow-y-auto rounded-lg border p-3">{items.map((item) => <li key={item.id} className="flex min-w-0 flex-col gap-1 border-b pb-3 text-sm last:border-0"><span className="break-words font-medium">{item.document_number || "Ohne Belegnummer"} · {formatMoney(item.amount, item.currency)}</span><span className="break-words">{item.notes || "Ohne Buchungstext"}</span><span>Buchungsdatum: {formatDate(item.booking_date)} · Wirksames Steuerdatum: {formatDate(item.tax_date ?? item.booking_date)}{item.tax_date === null ? " (Buchungsdatum)" : ""}</span><span className="break-words">Soll: {item.debit_account ? `${item.debit_account.number} · ${item.debit_account.name}` : "Nicht angegeben"} · Haben: {item.credit_account ? `${item.credit_account.number} · ${item.credit_account.name}` : "Nicht angegeben"}</span><span>Steuerbetrag: {formatMoney(item.tax_amount, item.currency)}</span><span className="break-all text-xs text-muted-foreground">ID: {item.id}</span></li>)}</ul>}</>}
      {preview && [...preview.blocking_issues, ...preview.warning_issues].map((issue, index) => <Alert key={`${issue.id}:${issue.code}:${index}`} variant={index < preview.blocking_issues.length ? "destructive" : "default"}><AlertTitle>{index < preview.blocking_issues.length ? "Blocker" : "Hinweis"}: {preview.items.find((item) => item.id === issue.id)?.document_number || issue.id || target}</AlertTitle><AlertDescription>{bookkeepingIssue(issue.code)}<span className="block break-all text-xs">Buchung: {issue.id || target} · Prüfcode: {issue.code}</span></AlertDescription></Alert>)}
      <Field><FieldLabel htmlFor="period-lock-note">Notiz zur Sperre</FieldLabel><Textarea id="period-lock-note" maxLength={500} value={pending?.payload.note ?? note} disabled={busy || !!pending} onChange={(event) => setNote(event.target.value)} /></Field>
      {!pending && canCommit && <Field orientation="horizontal"><Checkbox id="period-lock-reviewed" checked={reviewed} disabled={busy} onCheckedChange={setReviewed} /><FieldLabel htmlFor="period-lock-reviewed">Ich habe die vollständige Auswahl einschließlich anderer Monate geprüft. Diese Buchungen verbindlich übernehmen und die Periode sperren.</FieldLabel></Field>}
      <DialogFooter className="flex-wrap"><Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>{pending ? "Schließen, Auftrag bleibt offen" : "Abbrechen"}</Button>
        {pending ? <><Button variant="outline" className="h-auto min-h-8 whitespace-normal" disabled={busy} onClick={() => void run(pending, false)}>Gespeicherten Stand prüfen</Button><Button className="h-auto min-h-8 whitespace-normal" disabled={busy} onClick={() => void run(pending, true)}>Denselben Auftrag fortsetzen</Button></> : <><Button variant="outline" disabled={busy} onClick={() => { setPreview(null); setReady(false); setReviewed(false); setError(null); setRevision((value) => value + 1) }}>Vorschau neu laden</Button><Button className="h-auto min-h-8 whitespace-normal" disabled={busy || !canCommit || !reviewed} onClick={() => { if (preview && reviewed) void run({ owner, period, payload: { version: "period-lock-v1", expected_fingerprint: preview.fingerprint, idempotency_key: crypto.randomUUID(), note }, ids: [...preview.ids], items: preview.items }, true, true) }}>{busy && <Spinner data-icon="inline-start" />}Periode sperren</Button></>}
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
