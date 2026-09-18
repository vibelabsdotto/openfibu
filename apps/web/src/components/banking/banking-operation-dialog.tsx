"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { activeBankOperation, BankingApiError, bankingCodeMessage, bankingError, bankingInvalidationEvent, bankingRequest, currentBankingOwner, decoupledDelay, endpointHost, loadBankConnections, type AccountMapping, type BankConnection, type BankOperation, type BankingOwner, type ImportDetail } from "@/lib/banking-api"
import { BankAccountMapping } from "./bank-account-mapping"

export type BankingOperationDialogProps = {
  userId: string; owner: BankingOwner; connection: BankConnection; action: "connect" | "sync";
  sync?: { account_ids: string[]; from: string; to: string };
  onClose: () => void;
  onSuccess: (result: { connection?: BankConnection; importDetail?: ImportDetail; empty?: boolean }) => void;
}
const operationLabels: Record<BankOperation["state"], string> = {
  running: "Bankanfrage läuft", select_tan_method: "TAN-Verfahren wählen", select_tan_media: "TAN-Medium wählen",
  tan_required: "TAN eingeben", approval_pending: "In der Banking-App freigeben", accounts_available: "Eigene Konten zuordnen",
  preview_ready: "Importvorschau bereit", completed: "Bankvorgang abgeschlossen", failed: "Bankvorgang abgelehnt", expired: "Bankvorgang abgelaufen", cancelled: "Bankvorgang abgebrochen",
}
export function BankingOperationDialog({ userId, owner, connection, action, sync, onClose, onSuccess }: BankingOperationDialogProps) {
  const [pin, setPin] = useState("")
  const [tan, setTan] = useState("")
  const [confirmed, setConfirmed] = useState(false)
  const [method, setMethod] = useState<string | null>(null)
  const [media, setMedia] = useState<string | null>(null)
  const [operation, setOperation] = useState<BankOperation | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [blocked, setBlocked] = useState(false)
  const [hasStarted, setHasStarted] = useState(false)
  const [pollCount, setPollCount] = useState(0)
  const [now, setNow] = useState<number | null>(null)
  const controller = useRef<AbortController | null>(null)
  const operationRef = useRef<BankOperation | null>(null)
  const inFlight = useRef(false)
  const mounted = useRef(false)
  const started = useRef(false)
  const finished = useRef(false)
  const receivedAt = useRef(0)
  const deadline = useRef(Infinity)
  const polls = useRef(0)
  const callbacks = useRef({ onClose, onSuccess })
  useEffect(() => { callbacks.current = { onClose, onSuccess } }, [onClose, onSuccess])
  const host = endpointHost(connection.bank_url)

  const cancel = useCallback(() => {
    const current = operationRef.current
    if (current && activeBankOperation(current) && !finished.current) {
      // The cancel request has its own bounded signal so aborting an in-flight
      // request cannot also abort disposal of the server's ephemeral dialog.
      void bankingRequest<BankOperation>(`/v1/banking/operations/${encodeURIComponent(current.id)}/cancel`, { method: "POST", body: {}, keepalive: true }).catch(() => undefined)
    }
  }, [])
  const close = useCallback(() => {
    setPin(""); setTan(""); setConfirmed(false)
    cancel()
    controller.current?.abort()
    callbacks.current.onClose()
  }, [cancel])
  useEffect(() => {
    mounted.current = true
    controller.current = new AbortController()
    const dispose = () => { setPin(""); setTan(""); setOperation(null); close() }
    window.addEventListener(bankingInvalidationEvent, dispose)
    window.addEventListener("pagehide", dispose)
    const clock = window.setInterval(() => setNow(Date.now()), 1000)
    return () => {
      mounted.current = false
      controller.current?.abort()
      cancel()
      clearInterval(clock)
      window.removeEventListener(bankingInvalidationEvent, dispose)
      window.removeEventListener("pagehide", dispose)
    }
  }, [close, cancel])

  const receive = useCallback((next: BankOperation) => {
    if (next.connection_id !== connection.id || next.action !== action || !next.id || !(next.state in operationLabels) || !Number.isFinite(Date.parse(next.expires_at))) throw new Error("Die Bankantwort gehört nicht zu diesem Vorgang oder ist unvollständig.")
    if (operationRef.current && operationRef.current.id !== next.id) throw new Error("Die Bank hat eine andere Vorgangs-ID geliefert.")
    operationRef.current = next
    deadline.current = Math.min(deadline.current, Date.parse(next.expires_at))
    receivedAt.current = Date.now()
    setPin(""); setTan(""); setMethod(null); setMedia(null)
    if (mounted.current) setOperation(next)
  }, [action, connection.id])

  async function verifyResult(next: BankOperation, signal: AbortSignal) {
    await currentBankingOwner(userId, owner, signal)
    if (action === "sync") {
      if (next.state === "completed" && next.transaction_count === 0 && !next.import_id) {
        const saved = await bankingRequest<BankOperation>(`/v1/banking/operations/${encodeURIComponent(next.id)}`, { signal })
        if (saved.id !== next.id || saved.connection_id !== connection.id || saved.action !== "sync" || saved.state !== "completed" || saved.transaction_count !== 0 || saved.import_id) throw new Error("Der leere Bankabruf konnte nicht bestätigt werden.")
        await currentBankingOwner(userId, owner, signal)
        signal.throwIfAborted()
        finished.current = true
        callbacks.current.onSuccess({ empty: true })
        return
      }
      if (!next.import_id) throw new Error("Die Bank hat keine gespeicherte Importvorschau bestätigt.")
      const detail = await bankingRequest<ImportDetail>(`/v1/banking/imports/${encodeURIComponent(next.import_id)}`, { signal })
      if (detail.id !== next.import_id || detail.connection_id !== connection.id || !Array.isArray(detail.items) || detail.status === "failed") throw new Error("Die gespeicherte Vorschau konnte nicht bestätigt werden.")
      await currentBankingOwner(userId, owner, signal)
      signal.throwIfAborted()
      finished.current = true
      callbacks.current.onSuccess({ importDetail: detail })
    } else {
      const saved = (await loadBankConnections(signal)).find((item) => item.id === connection.id)
      if (!saved || saved.status !== "connected" || !saved.accounts.length) throw new Error("Die Verbindung ist noch nicht mit gespeicherten Kontenzuordnungen bestätigt.")
      await currentBankingOwner(userId, owner, signal)
      signal.throwIfAborted()
      finished.current = true
      callbacks.current.onSuccess({ connection: saved })
    }
  }

  async function run(body: { tan_method_id: number } | { tan_media_name: string } | { tan: string } | Record<string, never> | null, readOnly = false) {
    if (inFlight.current || !controller.current || controller.current.signal.aborted || finished.current) return
    inFlight.current = true
    setBusy(true); setError(null); setPin(""); setTan("")
    const signal = controller.current.signal
    try {
      await currentBankingOwner(userId, owner, signal)
      signal.throwIfAborted()
      const current = operationRef.current
      if (!current) throw new Error("Kein laufender Bankvorgang vorhanden.")
      if (Date.now() >= deadline.current) throw new BankingApiError(410, "operation_expired")
      if (!readOnly && current.state === "approval_pending") {
        const delay = decoupledDelay(current)
        if (delay === null || Date.now() < receivedAt.current + delay || polls.current >= 60) throw new Error("Die nächste Freigabeprüfung ist noch nicht erlaubt oder das Versuchslimit wurde erreicht.")
        polls.current++
        setPollCount(polls.current)
      }
      const next = await bankingRequest<BankOperation>(`/v1/banking/operations/${encodeURIComponent(current.id)}${readOnly ? "" : "/continue"}`, { method: readOnly ? "GET" : "POST", ...(readOnly ? {} : { body: body ?? {} }), signal })
      body = null
      signal.throwIfAborted()
      await currentBankingOwner(userId, owner, signal)
      receive(next)
      setBlocked(false)
      if (next.state === "preview_ready" || next.state === "completed") await verifyResult(next, signal)
    } catch (cause) {
      body = null
      if (mounted.current && !signal.aborted) {
        setError(bankingError(cause)); setBlocked(true)
        if (cause instanceof BankingApiError && cause.status === 410 && operationRef.current) receive({ ...operationRef.current, state: "expired", challenge: undefined })
      }
    } finally { body = null; inFlight.current = false; if (mounted.current) setBusy(false) }
  }
  const runRef = useRef(run)
  useEffect(() => { runRef.current = run })
  useEffect(() => {
    if (!operation || finished.current || !activeBankOperation(operation)) return
    const remaining = Math.min(Date.parse(operation.expires_at), deadline.current) - (now ?? Date.now())
    if (remaining <= 0) {
      cancel(); controller.current?.abort()
      setPin(""); setTan(""); setBlocked(true)
      receive({ ...operation, state: "expired", challenge: undefined })
      setError("Das Zeitlimit wurde erreicht. Temporäre Eingaben wurden verworfen. Schließe diesen Vorgang vor einer erneuten Anmeldung.")
      return
    }
    if (busy || blocked) return
    const delay = operation.state === "running" ? 2000 : decoupledDelay(operation)
    if (delay === null || (operation.state !== "running" && polls.current >= 60)) return
    const wait = Math.max(0, receivedAt.current + delay - Date.now())
    const timer = setTimeout(() => { void runRef.current(null, operation.state === "running") }, wait)
    return () => clearTimeout(timer)
  }, [operation, busy, blocked, now, cancel, receive])

  async function start(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!pin || !confirmed || !host || started.current || inFlight.current || connection.status === "disconnected" || !controller.current) return
    let body: { action: "connect" | "sync"; pin: string; account_ids?: string[]; from?: string; to?: string } | null = { action, pin, ...(action === "sync" ? sync : {}) }
    setPin(""); setTan(""); setBusy(true); setError(null)
    started.current = true; inFlight.current = true
    setHasStarted(true)
    deadline.current = Date.now() + 600_000
    const signal = controller.current.signal
    try {
      await currentBankingOwner(userId, owner, signal)
      signal.throwIfAborted()
      const next = await bankingRequest<BankOperation>(`/v1/banking/connections/${encodeURIComponent(connection.id)}/operations`, { method: "POST", body, signal })
      body = null
      // Remember an ID for cancellation even if close raced the response.
      if (!mounted.current || signal.aborted) {
        void bankingRequest(`/v1/banking/operations/${encodeURIComponent(next.id)}/cancel`, { method: "POST", body: {}, keepalive: true }).catch(() => undefined)
        return
      }
      receive(next)
      await currentBankingOwner(userId, owner, signal)
      if (next.state === "preview_ready" || next.state === "completed") await verifyResult(next, signal)
    } catch (cause) {
      body = null
      if (mounted.current && !signal.aborted) { setError(bankingError(cause)); setBlocked(true) }
    } finally { body = null; inFlight.current = false; if (mounted.current) setBusy(false) }
  }

  async function saveMappings(accounts: AccountMapping[]) {
    const current = operationRef.current
    if (!current || current.state !== "accounts_available" || inFlight.current || !controller.current) return
    setBusy(true); setError(null); inFlight.current = true
    const signal = controller.current.signal
    try {
      await currentBankingOwner(userId, owner, signal)
      const result = await bankingRequest<BankConnection>(`/v1/banking/connections/${encodeURIComponent(connection.id)}/accounts`, { method: "PUT", body: { operation_id: current.id, accounts }, signal })
      if (result.id !== connection.id) throw new Error("Die gespeicherte Zuordnung gehört zu einer anderen Verbindung.")
      const saved = (await loadBankConnections(signal)).find((item) => item.id === connection.id)
      if (!saved || saved.status !== "connected" || accounts.some((mapping) => !saved.accounts.some((item) => item.account_key === mapping.account_key && (!mapping.bank_account_id || mapping.bank_account_id === item.bank_account_id) && (mapping.bank_account_id || mapping.name === item.name)))) throw new Error("Die gespeicherten Kontenzuordnungen bestätigen die Auswahl nicht. Bitte den gespeicherten Stand lesen, nicht erneut zuordnen.")
      await currentBankingOwner(userId, owner, signal)
      signal.throwIfAborted()
      finished.current = true
      callbacks.current.onSuccess({ connection: saved })
    } catch (cause) { if (mounted.current && !signal.aborted) { setError(bankingError(cause)); setBlocked(true) } }
    finally { inFlight.current = false; if (mounted.current) setBusy(false) }
  }
  const terminal = operation && !activeBankOperation(operation)
  const invalidChallenge = operation?.state === "approval_pending" && decoupledDelay(operation) === null
  const methodOptions = operation?.tan_methods?.map((item) => ({ value: String(item.id), label: `${item.name}${item.decoupled ? " · App-Freigabe" : ""}` })) ?? []
  const mediaOptions = operation?.tan_media?.map((item) => ({ value: item, label: item || "Ohne Medienbezeichnung" })) ?? []
  return <Dialog open onOpenChange={(open) => { if (!open) close() }}>
    <DialogContent className="max-h-[90dvh] min-w-0 overflow-y-auto sm:max-w-2xl" showCloseButton={false}>
      <DialogHeader><DialogTitle>{action === "connect" ? "Bankverbindung einrichten" : "Bankumsätze abrufen"}</DialogTitle><DialogDescription>{connection.name} · BLZ {connection.bank_id}. PIN und TAN bleiben nur für diesen Vorgang im Arbeitsspeicher. Es erfolgt keine automatische Wiederholung einer Anmeldung.</DialogDescription></DialogHeader>
      <Alert><AlertTitle>Bestätigtes Bankziel</AlertTitle><AlertDescription><strong className="break-all">{host ?? "Ungültiger Bankendpunkt"}</strong><span className="break-all">{connection.bank_url}</span><span>Vergleiche diese Domain und den FinTS-Endpunkt mit der offiziellen Auskunft deiner Bank. Keine PIN eingeben, wenn das Ziel unbekannt ist.</span></AlertDescription></Alert>
      {connection.status === "disconnected" && <Alert variant="destructive"><AlertTitle>Neue Verbindung erforderlich</AlertTitle><AlertDescription>Die Login-Kennung wurde beim Trennen oder Wiederherstellen entfernt. Lege eine neue Verbindung mit echten Bankangaben an und ordne die erhaltenen Fachkonten erneut zu. Eine PIN allein reicht nicht.</AlertDescription></Alert>}
      {error && <Alert variant="destructive"><AlertTitle>Bankvorgang nicht bestätigt</AlertTitle><AlertDescription><p>{error}</p>{!operation && hasStarted && <p>Die Vorgangs-ID ist nicht bekannt. Prüfe die Verbindung nach dem Schließen. Ein nicht bestätigter Dialog verfällt spätestens nach zehn Minuten; bis dahin nicht erneut anmelden.</p>}{operation && !terminal && <Button variant="outline" className="h-auto w-fit whitespace-normal" disabled={busy} onClick={() => void run(null, true)}>Gespeicherten Vorgangsstatus lesen, ohne Bankabruf</Button>}</AlertDescription></Alert>}
      {!operation && !hasStarted && connection.status !== "disconnected" && <form onSubmit={start} autoComplete="off"><FieldGroup>
        <Field orientation="horizontal"><Checkbox id="bank-endpoint-confirm" checked={confirmed} disabled={busy || !host} onCheckedChange={(checked) => { setConfirmed(checked); setPin("") }} /><FieldLabel htmlFor="bank-endpoint-confirm" className="break-words">Ich habe den offiziellen HTTPS-Endpunkt bei {host ?? "meiner Bank"} geprüft.</FieldLabel></Field>
        {confirmed && <Field><FieldLabel htmlFor="bank-pin">Onlinebanking-PIN</FieldLabel><Input id="bank-pin" type="password" autoComplete="off" spellCheck={false} autoCapitalize="none" value={pin} disabled={busy} maxLength={128} onChange={(event) => setPin(event.target.value)} /><FieldDescription>Neu für diesen Abruf eingeben. Die PIN wird unmittelbar nach dem Absenden aus dem Formular entfernt.</FieldDescription></Field>}
        {action === "sync" && sync && <p className="text-sm text-muted-foreground">{sync.account_ids.length} ausgewählte Konten · {sync.from} bis {sync.to}. Übernommen wird erst nach deiner Prüfung der Vorschau.</p>}
        <Button type="submit" className="h-auto whitespace-normal" disabled={busy || !pin || !confirmed || !host}>Mit der Bank verbinden</Button>
      </FieldGroup></form>}
      {busy && <p role="status" className="flex items-center gap-2"><Spinner />Bankanfrage läuft. Bitte nicht erneut absenden.</p>}
      {operation && <section aria-live="polite" className="flex min-w-0 flex-col gap-4">
        <h2 className="font-medium">{operationLabels[operation.state]}</h2>
        {!terminal && <p className="text-sm text-muted-foreground">Dieser Dialog ist nur bis {new Date(operation.expires_at).toLocaleTimeString("de-DE")} gültig.</p>}
        {operation.error && <Alert variant="destructive"><AlertTitle>Bankvorgang nicht abgeschlossen</AlertTitle><AlertDescription>{bankingCodeMessage(operation.error.code) ?? "Der Bankvorgang wurde abgebrochen. Es wurden keine unvollständigen Umsätze übernommen. Bitte den gespeicherten Stand und die Instanzkonfiguration prüfen. Es erfolgt keine automatische Wiederholung."}</AlertDescription></Alert>}
        {operation.challenge && <Alert><AlertTitle>Freigabehinweis der Bank</AlertTitle><AlertDescription><p className="whitespace-pre-wrap break-words">{operation.challenge.text}</p><p>Nur Text wird angezeigt. Optische TAN-Verfahren, externe Bilder und QR-Codes werden hier nicht dargestellt. Falls ein solches Verfahren benötigt wird, abbrechen und ein unterstütztes Verfahren wählen.</p></AlertDescription></Alert>}
        {operation.state === "select_tan_method" && !blocked && <FieldGroup><Field><FieldLabel htmlFor="bank-tan-method">TAN-Verfahren</FieldLabel><Select items={methodOptions} value={method} onValueChange={setMethod} disabled={busy}><SelectTrigger id="bank-tan-method" className="w-full min-w-0"><SelectValue placeholder="Verfahren ausdrücklich auswählen" /></SelectTrigger><SelectContent><SelectGroup>{methodOptions.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectGroup></SelectContent></Select><FieldDescription>Die Bank kann nach der Auswahl eine weitere Synchronisierung und Freigabe verlangen.</FieldDescription></Field>{!methodOptions.length && <p>Die Bank hat kein unterstütztes TAN-Verfahren geliefert. Bitte abbrechen.</p>}<Button className="h-auto whitespace-normal" disabled={busy || method === null} onClick={() => void run({ tan_method_id: Number(method) })}>Gewähltes TAN-Verfahren verwenden</Button></FieldGroup>}
        {operation.state === "select_tan_media" && !blocked && <FieldGroup><Field><FieldLabel htmlFor="bank-tan-media">TAN-Medium</FieldLabel><Select items={mediaOptions} value={media} onValueChange={setMedia} disabled={busy}><SelectTrigger id="bank-tan-media" className="w-full min-w-0"><SelectValue placeholder="TAN-Medium ausdrücklich auswählen" /></SelectTrigger><SelectContent><SelectGroup>{mediaOptions.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectGroup></SelectContent></Select></Field>{!mediaOptions.length && <p>Die Bank hat kein TAN-Medium geliefert. Bitte abbrechen und bei der Bank prüfen.</p>}<Button className="h-auto whitespace-normal" disabled={busy || media === null} onClick={() => void run({ tan_media_name: media! })}>Gewähltes TAN-Medium verwenden</Button></FieldGroup>}
        {operation.state === "tan_required" && !blocked && <form autoComplete="off" onSubmit={(event) => { event.preventDefault(); if (tan && !busy) void run({ tan }) }}><FieldGroup><Field><FieldLabel htmlFor="bank-tan">TAN für diesen Vorgang</FieldLabel><Input id="bank-tan" type="password" autoComplete="off" autoCapitalize="none" spellCheck={false} value={tan} maxLength={128} disabled={busy} onChange={(event) => setTan(event.target.value)} /><FieldDescription>Die TAN wird unmittelbar nach dem Absenden aus dem Formular entfernt.</FieldDescription></Field><Button type="submit" className="h-auto whitespace-normal" disabled={busy || !tan}>TAN einmalig senden</Button></FieldGroup></form>}
        {operation.state === "approval_pending" && <Alert><AlertTitle>{invalidChallenge ? "Freigabeformat nicht unterstützt" : "Freigabe in deiner Banking-App erforderlich"}</AlertTitle><AlertDescription>{invalidChallenge ? "Die Bank hat keine gültige Wartezeit für die App-Freigabe geliefert. Brich den Vorgang ab; es erfolgen keine automatischen Bankanfragen." : pollCount >= 60 ? "Das Limit für Freigabeprüfungen wurde erreicht. Bitte abbrechen und den Bankstatus prüfen." : blocked ? "Die automatische Prüfung ist nach einem Fehler angehalten. Lies zunächst den Vorgangsstatus." : "Bestätige nur den erwarteten Lesezugriff. Der Status wird mit der von der Bank vorgegebenen Wartezeit nacheinander geprüft. Du kannst jederzeit abbrechen."}</AlertDescription></Alert>}
        {operation.state === "accounts_available" && !blocked && <BankAccountMapping operation={operation} connection={connection} owner={owner} userId={userId} busy={busy} onSave={(accounts) => void saveMappings(accounts)} />}
        {operation.state === "expired" && <p>Der Dialog ist abgelaufen. PIN und TAN wurden verworfen. Schließe ihn vor einer neuen Anmeldung.</p>}
        {operation.state === "cancelled" && <p>Der Bankdialog wurde abgebrochen. Es wurden keine Umsätze übernommen.</p>}
      </section>}
      <DialogFooter><Button variant="outline" className="h-auto whitespace-normal" onClick={close}>{terminal ? "Schließen" : "Abbrechen und Bankdialog schließen"}</Button></DialogFooter>
    </DialogContent>
  </Dialog>
}
