import { readConnection } from "./connection-read"
import { BankProgress } from "./bank-progress"
import { confirmedRead } from "@/lib/session-check"

import { useCallback, useEffect, useRef, useState } from "react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer"
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { Spinner } from "@/components/ui/spinner"
import {
  activeBankOperation,
  BankingApiError,
  bankingCodeMessage,
  bankingError,
  bankingInvalidationEvent,
  bankingRequest,
  currentBankingOwner,
  decoupledDelay,
  endpointHost,
  type AccountMapping,
  type BankConnection,
  type BankOperation,
  type BankingOwner,
  type ImportDetail,
} from "@/lib/banking-api"
import { formatDate } from "@/lib/format"
import { BankAccountMapping } from "./bank-account-mapping"

export type BankingOperationDialogProps = {
  userId: string
  owner: BankingOwner
  connection: BankConnection
  action: "connect" | "sync"
  confirmedHost?: boolean
  sync?: { account_ids: string[]; from: string; to: string }
  onClose: () => void
  onSuccess: (result: { connection?: BankConnection; importDetail?: ImportDetail; empty?: boolean }) => void
}
const operationLabels: Record<BankOperation["state"], string> = {
  running: "Bankanfrage läuft",
  select_tan_method: "TAN-Verfahren wählen",
  select_tan_media: "TAN-Medium wählen",
  tan_required: "TAN eingeben",
  approval_pending: "In der Banking-App freigeben",
  accounts_available: "Eigene Konten zuordnen",
  preview_ready: "Importvorschau bereit",
  completed: "Bankvorgang abgeschlossen",
  failed: "Bankvorgang abgelehnt",
  expired: "Bankvorgang abgelaufen",
  cancelled: "Bankvorgang abgebrochen",
}
export function BankingOperationDialog({
  confirmedHost = false,
  userId,
  owner,
  connection,
  action,
  sync,
  onClose,
  onSuccess,
}: BankingOperationDialogProps) {
  const [pin, setPin] = useState("")
  const storedCredentials = !!connection.credentials?.stored
  const [useStored, setUseStored] = useState(storedCredentials)
  const [tan, setTan] = useState("")
  // The address of a connected bank was confirmed when it was set up and cannot change afterwards.
  const hostKnown = confirmedHost || connection.status === "connected"
  const [confirmed, setConfirmed] = useState(hostKnown)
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
  useEffect(() => {
    callbacks.current = { onClose, onSuccess }
  }, [onClose, onSuccess])
  const host = endpointHost(connection.bank_url)

  const cancel = useCallback(() => {
    const current = operationRef.current
    if (current && activeBankOperation(current) && !finished.current) {
      // The cancel request has its own bounded signal so aborting an in-flight
      // request cannot also abort disposal of the server's ephemeral dialog.
      void bankingRequest<BankOperation>(`/v1/banking/operations/${encodeURIComponent(current.id)}/cancel`, {
        method: "POST",
        body: {},
        keepalive: true,
      }).catch(() => undefined)
    }
  }, [])
  const close = useCallback(() => {
    setPin("")
    setTan("")
    setConfirmed(false)
    cancel()
    controller.current?.abort()
    callbacks.current.onClose()
  }, [cancel])
  useEffect(() => {
    mounted.current = true
    controller.current = new AbortController()
    const dispose = () => {
      setPin("")
      setTan("")
      setOperation(null)
      close()
    }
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

  const receive = useCallback(
    (next: BankOperation) => {
      if (
        next.connection_id !== connection.id ||
        next.action !== action ||
        !next.id ||
        !(next.state in operationLabels) ||
        !Number.isFinite(Date.parse(next.expires_at))
      )
        throw new Error("Die Bankantwort gehört nicht zu diesem Vorgang oder ist unvollständig.")
      if (operationRef.current && operationRef.current.id !== next.id)
        throw new Error("Die Bank hat eine andere Vorgangs-ID geliefert.")
      const previous = operationRef.current
      if (
        previous?.state === "accounts_available" &&
        next.state === "accounts_available" &&
        JSON.stringify(previous.accounts) === JSON.stringify(next.accounts)
      )
        next = { ...next, accounts: previous.accounts }
      operationRef.current = next
      deadline.current = Math.min(deadline.current, Date.parse(next.expires_at))
      receivedAt.current = Date.now()
      setPin("")
      setTan("")
      setMethod(null)
      setMedia(null)
      if (mounted.current) setOperation(next)
    },
    [action, connection.id],
  )

  async function verifyResult(next: BankOperation, signal: AbortSignal) {
    if (action === "sync") {
      if (next.state === "completed" && next.transaction_count === 0 && !next.import_id) {
        const saved = await bankingRequest<BankOperation>(`/v1/banking/operations/${encodeURIComponent(next.id)}`, {
          signal,
        })
        if (
          saved.id !== next.id ||
          saved.connection_id !== connection.id ||
          saved.action !== "sync" ||
          saved.state !== "completed" ||
          saved.transaction_count !== 0 ||
          saved.import_id
        )
          throw new Error("Der leere Bankabruf konnte nicht bestätigt werden.")
        await currentBankingOwner(userId, owner, signal)
        signal.throwIfAborted()
        finished.current = true
        callbacks.current.onSuccess({ empty: true })
        return
      }
      if (!next.import_id) throw new Error("Die Bank hat keine gespeicherte Importvorschau bestätigt.")
      const detail = await confirmedRead(
        bankingRequest<ImportDetail>(`/v1/banking/imports/${encodeURIComponent(next.import_id)}`, { signal }),
        currentBankingOwner(userId, owner, signal),
      )
      if (
        detail.id !== next.import_id ||
        detail.connection_id !== connection.id ||
        !Array.isArray(detail.items) ||
        detail.status === "failed"
      )
        throw new Error("Die gespeicherte Vorschau konnte nicht bestätigt werden.")
      signal.throwIfAborted()
      finished.current = true
      callbacks.current.onSuccess({ importDetail: detail })
    } else {
      const saved = await readConnection(connection.id, owner, signal)
      if (!saved || saved.status !== "connected" || !saved.accounts.length)
        throw new Error("Der Bankzugang ist noch nicht mit gespeicherten Kontenzuordnungen bestätigt.")
      signal.throwIfAborted()
      finished.current = true
      callbacks.current.onSuccess({ connection: saved })
    }
  }

  async function run(
    body: { tan_method_id: number } | { tan_media_name: string } | { tan: string } | Record<string, never> | null,
    readOnly = false,
  ) {
    if (inFlight.current || !controller.current || controller.current.signal.aborted || finished.current) return
    inFlight.current = true
    setBusy(true)
    setError(null)
    setPin("")
    setTan("")
    const signal = controller.current.signal
    try {
      if (!readOnly) await currentBankingOwner(userId, owner, signal)
      signal.throwIfAborted()
      const current = operationRef.current
      if (!current) throw new Error("Kein laufender Bankvorgang vorhanden.")
      if (Date.now() >= deadline.current) throw new BankingApiError(410, "operation_expired")
      if (!readOnly && current.state === "approval_pending") {
        const delay = decoupledDelay(current)
        if (delay === null || Date.now() < receivedAt.current + delay || polls.current >= 60)
          throw new Error("Die nächste Freigabeprüfung ist noch nicht erlaubt oder das Versuchslimit wurde erreicht.")
        polls.current++
        setPollCount(polls.current)
      }
      const pending = bankingRequest<BankOperation>(
        `/v1/banking/operations/${encodeURIComponent(current.id)}${readOnly ? "" : "/continue"}`,
        { method: readOnly ? "GET" : "POST", ...(readOnly ? {} : { body: body ?? {} }), signal },
      )
      body = null
      signal.throwIfAborted()
      const next = readOnly ? await confirmedRead(pending, currentBankingOwner(userId, owner, signal)) : await pending
      if (!readOnly) await currentBankingOwner(userId, owner, signal)
      signal.throwIfAborted()
      receive(next)
      setBlocked(false)
      if (next.state === "preview_ready" || next.state === "completed") await verifyResult(next, signal)
    } catch (cause) {
      body = null
      if (mounted.current && !signal.aborted) {
        setError(bankingError(cause))
        setBlocked(true)
        if (cause instanceof BankingApiError && cause.status === 410 && operationRef.current)
          receive({ ...operationRef.current, state: "expired", challenge: undefined })
      }
    } finally {
      body = null
      inFlight.current = false
      if (mounted.current) setBusy(false)
    }
  }
  const runRef = useRef(run)
  useEffect(() => {
    runRef.current = run
  })
  useEffect(() => {
    if (!operation || finished.current || !activeBankOperation(operation)) return
    const remaining = Math.min(Date.parse(operation.expires_at), deadline.current) - (now ?? Date.now())
    if (remaining <= 0) {
      cancel()
      controller.current?.abort()
      setPin("")
      setTan("")
      setBlocked(true)
      receive({ ...operation, state: "expired", challenge: undefined })
      setError("Das Zeitlimit ist abgelaufen. PIN und TAN sind verworfen. Du kannst dich erneut anmelden.")
      return
    }
    if (busy || blocked) return
    const delay = operation.state === "running" ? 2000 : decoupledDelay(operation)
    if (delay === null || (operation.state !== "running" && polls.current >= 60)) return
    const wait = Math.max(0, receivedAt.current + delay - Date.now())
    const timer = setTimeout(() => {
      void runRef.current(null, operation.state === "running")
    }, wait)
    return () => clearTimeout(timer)
  }, [operation, busy, blocked, now, cancel, receive])

  async function start(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (
      (!pin && !useStored) ||
      !confirmed ||
      !host ||
      started.current ||
      inFlight.current ||
      connection.status === "disconnected" ||
      !controller.current
    )
      return
    // Without a PIN the API uses the connection's stored encrypted credentials.
    let body: { action: "connect" | "sync"; pin?: string; account_ids?: string[]; from?: string; to?: string } | null =
      { action, ...(useStored ? {} : { pin }), ...(action === "sync" ? sync : {}) }
    setPin("")
    setTan("")
    setBusy(true)
    setError(null)
    started.current = true
    inFlight.current = true
    setHasStarted(true)
    let sent = false
    deadline.current = Date.now() + 600_000
    const signal = controller.current.signal
    try {
      await currentBankingOwner(userId, owner, signal)
      signal.throwIfAborted()
      sent = true
      const next = await bankingRequest<BankOperation>(
        `/v1/banking/connections/${encodeURIComponent(connection.id)}/operations`,
        { method: "POST", body, signal },
      )
      body = null
      // Remember an ID for cancellation even if close raced the response.
      if (!mounted.current || signal.aborted) {
        void bankingRequest(`/v1/banking/operations/${encodeURIComponent(next.id)}/cancel`, {
          method: "POST",
          body: {},
          keepalive: true,
        }).catch(() => undefined)
        return
      }
      receive(next)
      await currentBankingOwner(userId, owner, signal)
      if (next.state === "preview_ready" || next.state === "completed") await verifyResult(next, signal)
    } catch (cause) {
      body = null
      if (mounted.current && !signal.aborted) {
        const rejected = !sent || (cause instanceof BankingApiError && [400, 422, 429].includes(cause.status))
        if (rejected) {
          started.current = false
          setHasStarted(false)
        }
        setError(bankingError(cause))
        setBlocked(!rejected)
      }
    } finally {
      body = null
      inFlight.current = false
      if (mounted.current) setBusy(false)
    }
  }

  async function saveMappings(accounts: AccountMapping[]) {
    const current = operationRef.current
    if (!current || current.state !== "accounts_available" || inFlight.current || !controller.current) return
    setBusy(true)
    setError(null)
    inFlight.current = true
    const signal = controller.current.signal
    try {
      await currentBankingOwner(userId, owner, signal)
      const result = await bankingRequest<BankConnection>(
        `/v1/banking/connections/${encodeURIComponent(connection.id)}/accounts`,
        { method: "PUT", body: { operation_id: current.id, accounts }, signal },
      )
      if (result.id !== connection.id) throw new Error("Die gespeicherte Zuordnung gehört zu einem anderen Bankzugang.")
      const saved = await readConnection(connection.id, owner, signal)
      if (
        !saved ||
        saved.status !== "connected" ||
        accounts.some(
          (mapping) =>
            !saved.accounts.some(
              (item) =>
                item.account_key === mapping.account_key &&
                (!mapping.bank_account_id || mapping.bank_account_id === item.bank_account_id) &&
                (mapping.bank_account_id || mapping.name === item.name),
            ),
        )
      )
        throw new Error(
          "Die gespeicherten Kontenzuordnungen bestätigen die Auswahl nicht. Bitte den gespeicherten Stand lesen, nicht erneut zuordnen.",
        )
      signal.throwIfAborted()
      finished.current = true
      callbacks.current.onSuccess({ connection: saved })
    } catch (cause) {
      if (mounted.current && !signal.aborted) {
        setError(bankingError(cause))
        setBlocked(true)
      }
    } finally {
      inFlight.current = false
      if (mounted.current) setBusy(false)
    }
  }
  const terminal = operation && !activeBankOperation(operation)
  const invalidChallenge = operation?.state === "approval_pending" && decoupledDelay(operation) === null
  const methodOptions =
    operation?.tan_methods?.map((item) => ({
      value: String(item.id),
      label: item.decoupled ? `${item.name}, App-Freigabe` : item.name,
    })) ?? []
  const mediaOptions = operation?.tan_media?.map((item) => ({ value: item, label: item || "Ohne Bezeichnung" })) ?? []
  const target: { label: string; value: string; strong?: boolean }[] = [
    { label: "Bankserver", value: host ?? "Ungültiger Bankendpunkt", strong: true },
    { label: "FinTS-Endpunkt", value: connection.bank_url },
    { label: "Bankleitzahl", value: connection.bank_id },
    ...(action === "sync" && sync
      ? [
          { label: "Konten", value: String(sync.account_ids.length) },
          { label: "Zeitraum", value: `${formatDate(sync.from)} bis ${formatDate(sync.to)}` },
        ]
      : []),
  ]
  return (
    <Drawer
      open
      swipeDirection="right"
      onOpenChange={(open, details) => {
        if (!open) {
          details.cancel()
          close()
        }
      }}
    >
      <DrawerContent className="h-dvh w-full max-w-full sm:w-[min(40rem,calc(100vw-3rem))] motion-reduce:transition-none">
        <DrawerHeader className="gap-1 p-4 sm:p-6">
          <DrawerTitle>
            {action === "sync"
              ? "Umsätze abrufen"
              : connection.status === "connected"
                ? "Bankzugang prüfen"
                : "Bankzugang einrichten"}
          </DrawerTitle>
          <DrawerDescription className="[overflow-wrap:anywhere]">{connection.name}</DrawerDescription>
          {action === "connect" && (
            <BankProgress step={!operation ? 1 : operation.state === "accounts_available" ? 3 : 2} />
          )}
        </DrawerHeader>
        <Separator />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-5 overflow-y-auto p-4 sm:p-6">
          <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 rounded-lg border p-3 text-sm">
            {target.map((item) => (
              <div key={item.label} className="contents">
                <dt className="text-muted-foreground">{item.label}</dt>
                <dd className={item.strong ? "font-medium [overflow-wrap:anywhere]" : "[overflow-wrap:anywhere]"}>
                  {item.value}
                </dd>
              </div>
            ))}
          </dl>
          {connection.status === "disconnected" && (
            <Alert variant="destructive">
              <AlertTitle>Neuer Bankzugang nötig</AlertTitle>
              <AlertDescription>
                Nach dem Trennen ist keine Login-Kennung mehr gespeichert. Leg einen neuen Bankzugang an und ordne die
                Konten dort wieder zu.
              </AlertDescription>
            </Alert>
          )}
          {error && (
            <Alert variant="destructive">
              <AlertTitle>Bankvorgang nicht bestätigt</AlertTitle>
              <AlertDescription>
                <p>{error}</p>
                {!operation && hasStarted && (
                  <p>
                    Die Vorgangs-ID ist nicht bekannt. Prüfe nach dem Schließen den Bankzugang und melde dich frühestens
                    nach zehn Minuten erneut an, wenn der Bankdialog verfallen ist.
                  </p>
                )}
                {operation && !terminal && (
                  <Button
                    variant="outline"
                    className="h-auto min-h-8 w-fit whitespace-normal"
                    disabled={busy}
                    onClick={() => void run(null, true)}
                  >
                    Vorgangsstatus lesen, ohne Bankabruf
                  </Button>
                )}
              </AlertDescription>
            </Alert>
          )}
          {!operation && !hasStarted && connection.status !== "disconnected" && (
            <form onSubmit={start} autoComplete="off">
              <FieldGroup>
                {!hostKnown && (
                  <Field orientation="horizontal">
                    <Checkbox
                      id="bank-endpoint-confirm"
                      checked={confirmed}
                      disabled={busy || !host}
                      onCheckedChange={(checked) => {
                        setConfirmed(checked)
                        setPin("")
                      }}
                    />
                    <FieldContent>
                      <FieldLabel htmlFor="bank-endpoint-confirm" className="[overflow-wrap:anywhere]">
                        Ich habe den offiziellen HTTPS-Endpunkt bei {host ?? "meiner Bank"} geprüft.
                      </FieldLabel>
                      <FieldDescription>
                        Gib deine PIN nur ein, wenn diese Adresse aus einer offiziellen Quelle deiner Bank stammt.
                      </FieldDescription>
                    </FieldContent>
                  </Field>
                )}
                {confirmed && storedCredentials && (
                  <Field orientation="horizontal">
                    <Checkbox
                      id="bank-use-stored"
                      checked={useStored}
                      disabled={busy}
                      onCheckedChange={(checked) => {
                        setUseStored(checked)
                        setPin("")
                      }}
                    />
                    <FieldContent>
                      <FieldLabel htmlFor="bank-use-stored">Hinterlegte Zugangsdaten verwenden</FieldLabel>
                      <FieldDescription>
                        Der Server nutzt den verschlüsselt gespeicherten Anmeldenamen und die PIN. Die Freigabe
                        bestätigst du in deiner Banking-App.
                      </FieldDescription>
                    </FieldContent>
                  </Field>
                )}
                {confirmed && !useStored && (
                  <Field>
                    <FieldLabel htmlFor="bank-pin">Onlinebanking-PIN</FieldLabel>
                    <Input
                      id="bank-pin"
                      type="password"
                      autoFocus={hostKnown}
                      autoComplete="off"
                      spellCheck={false}
                      autoCapitalize="none"
                      value={pin}
                      disabled={busy}
                      maxLength={128}
                      onChange={(event) => setPin(event.target.value)}
                    />
                    <FieldDescription>
                      Gilt nur für diesen Vorgang. Nach dem Absenden ist das Feld wieder leer.
                    </FieldDescription>
                  </Field>
                )}
                {action === "sync" && sync && (
                  <p className="text-sm text-muted-foreground">
                    Du prüfst die Umsätze in einer Vorschau, bevor etwas übernommen wird.
                  </p>
                )}
                <Button
                  type="submit"
                  className="h-auto min-h-8 w-fit whitespace-normal"
                  disabled={busy || (!pin && !useStored) || !confirmed || !host}
                >
                  Mit der Bank verbinden
                </Button>
              </FieldGroup>
            </form>
          )}
          {busy && operation?.state !== "approval_pending" && (
            <p role="status" className="flex items-center gap-2 text-sm">
              <Spinner aria-hidden />
              Warte auf die Bank. Bitte nicht erneut absenden.
            </p>
          )}
          {operation && (
            <section aria-live="polite" className="flex min-w-0 flex-col gap-4">
              <div className="flex flex-col gap-0.5">
                <h2 className="font-medium">{operationLabels[operation.state]}</h2>
                {!terminal && (
                  <p className="text-sm text-muted-foreground">
                    Gültig bis {new Date(operation.expires_at).toLocaleTimeString("de-DE")} Uhr
                  </p>
                )}
              </div>
              {operation.error && (
                <Alert variant="destructive">
                  <AlertTitle>Bankvorgang nicht abgeschlossen</AlertTitle>
                  <AlertDescription>
                    {bankingCodeMessage(operation.error.code) ??
                      "Es wurden keine Umsätze übernommen. Prüfe den Bankzugang und starte den Vorgang bei Bedarf neu."}
                  </AlertDescription>
                </Alert>
              )}
              {operation.challenge && (
                <Alert role="status">
                  <AlertTitle>Hinweis deiner Bank</AlertTitle>
                  <AlertDescription>
                    <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{operation.challenge.text}</p>
                    <p>
                      OpenFibu zeigt nur Text. Braucht dein Verfahren einen QR-Code oder eine Grafik, brich ab und wähle
                      ein anderes TAN-Verfahren.
                    </p>
                  </AlertDescription>
                </Alert>
              )}
              {operation.state === "select_tan_method" && !blocked && (
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor="bank-tan-method">TAN-Verfahren</FieldLabel>
                    <Select items={methodOptions} value={method} onValueChange={setMethod} disabled={busy}>
                      <SelectTrigger id="bank-tan-method" className="w-full min-w-0">
                        <SelectValue placeholder="Verfahren wählen" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {methodOptions.map((item) => (
                            <SelectItem key={item.value} value={item.value}>
                              {item.label}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                    <FieldDescription>Die Bank kann danach eine weitere Freigabe verlangen.</FieldDescription>
                  </Field>
                  {!methodOptions.length && (
                    <p className="text-sm">
                      Die Bank bietet kein unterstütztes TAN-Verfahren an. Brich den Vorgang ab.
                    </p>
                  )}
                  <Button
                    className="h-auto min-h-8 w-fit whitespace-normal"
                    disabled={busy || method === null}
                    onClick={() => void run({ tan_method_id: Number(method) })}
                  >
                    Gewähltes TAN-Verfahren verwenden
                  </Button>
                </FieldGroup>
              )}
              {operation.state === "select_tan_media" && !blocked && (
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor="bank-tan-media">TAN-Medium</FieldLabel>
                    <Select items={mediaOptions} value={media} onValueChange={setMedia} disabled={busy}>
                      <SelectTrigger id="bank-tan-media" className="w-full min-w-0">
                        <SelectValue placeholder="TAN-Medium wählen" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {mediaOptions.map((item) => (
                            <SelectItem key={item.value} value={item.value}>
                              {item.label}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </Field>
                  {!mediaOptions.length && (
                    <p className="text-sm">
                      Die Bank hat kein TAN-Medium gemeldet. Brich ab und prüfe deine TAN-Geräte im Onlinebanking.
                    </p>
                  )}
                  <Button
                    className="h-auto min-h-8 w-fit whitespace-normal"
                    disabled={busy || media === null}
                    onClick={() => void run({ tan_media_name: media! })}
                  >
                    Gewähltes TAN-Medium verwenden
                  </Button>
                </FieldGroup>
              )}
              {operation.state === "tan_required" && !blocked && (
                <form
                  autoComplete="off"
                  onSubmit={(event) => {
                    event.preventDefault()
                    if (tan && !busy) void run({ tan })
                  }}
                >
                  <FieldGroup>
                    <Field>
                      <FieldLabel htmlFor="bank-tan">TAN für diesen Vorgang</FieldLabel>
                      <Input
                        id="bank-tan"
                        type="password"
                        autoComplete="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        value={tan}
                        maxLength={128}
                        disabled={busy}
                        onChange={(event) => setTan(event.target.value)}
                      />
                      <FieldDescription>Nach dem Absenden ist das Feld wieder leer.</FieldDescription>
                    </Field>
                    <Button type="submit" className="h-auto min-h-8 w-fit whitespace-normal" disabled={busy || !tan}>
                      TAN einmalig senden
                    </Button>
                  </FieldGroup>
                </form>
              )}
              {operation.state === "approval_pending" && (
                <Alert role="status">
                  <AlertTitle>
                    {invalidChallenge ? "Freigabeformat nicht unterstützt" : "Freigabe in deiner Banking-App"}
                  </AlertTitle>
                  <AlertDescription>
                    {invalidChallenge
                      ? "Die Bank hat keine gültige Wartezeit gemeldet. Brich den Vorgang ab."
                      : pollCount >= 60
                        ? "Zu viele Freigabeprüfungen. Brich ab und prüfe den Status in deiner Banking-App."
                        : blocked
                          ? "Die automatische Prüfung ist nach einem Fehler angehalten. Lies zuerst den Vorgangsstatus."
                          : "Bestätige in der App nur den Lesezugriff. OpenFibu prüft die Freigabe im Takt, den die Bank vorgibt."}
                  </AlertDescription>
                </Alert>
              )}
              {operation.state === "accounts_available" && (
                <BankAccountMapping
                  operation={operation}
                  connection={connection}
                  owner={owner}
                  userId={userId}
                  busy={busy || blocked}
                  onSave={(accounts) => void saveMappings(accounts)}
                />
              )}
              {(operation.state === "failed" || operation.state === "expired") && (
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    controller.current = new AbortController()
                    operationRef.current = null
                    started.current = false
                    polls.current = 0
                    setPollCount(0)
                    setOperation(null)
                    setBlocked(false)
                    setHasStarted(false)
                    setError(null)
                  }}
                >
                  Erneut anmelden
                </Button>
              )}
              {operation.state === "cancelled" && <p className="text-sm">Es wurden keine Umsätze übernommen.</p>}
            </section>
          )}
        </div>
        <Separator />
        <DrawerFooter className="flex-row flex-wrap justify-end gap-2 p-4 sm:px-6">
          <Button variant="outline" className="h-auto min-h-8 whitespace-normal" onClick={close}>
            {terminal ? "Schließen" : "Abbrechen und Bankdialog schließen"}
          </Button>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  )
}
