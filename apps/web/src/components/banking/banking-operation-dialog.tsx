import { useCallback, useEffect, useRef, useState } from "react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer"
import { Separator } from "@/components/ui/separator"
import { Spinner } from "@/components/ui/spinner"
import {
  activeBankOperation,
  bankingCodeMessage,
  bankingError,
  bankingInvalidationEvent,
  bankingRequest,
  BankingApiError,
  currentBankingOwner,
  type AccountMapping,
  type BankConnection,
  type BankOperation,
  type BankingOwner,
} from "@/lib/banking-api"
import { confirmedRead } from "@/lib/session-check"
import { BankAccountMapping } from "./bank-account-mapping"
import { BankOperationStep, type BankAnswer } from "./bank-operation-step"
import { BankProgress } from "./bank-progress"
import { readConnection } from "./connection-read"

/** How often the page asks whether the bank has answered. The API does the waiting at the bank. */
const askAgain = 2000

/** Connects a bank with its stored access data: approval if the bank wants one, then the accounts to fetch. */
export function BankingOperationDialog({
  userId,
  owner,
  connection,
  onClose,
  onCredentials,
  onSuccess,
}: {
  userId: string
  owner: BankingOwner
  connection: BankConnection
  onClose: () => void
  /** The bank may have refused the stored access data; this leads to the form that replaces it. */
  onCredentials: () => void
  onSuccess: (saved: BankConnection) => void
}) {
  const [operation, setOperation] = useState<BankOperation | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const controller = useRef<AbortController | null>(null)
  const current = useRef<BankOperation | null>(null)
  const finished = useRef(false)
  const callbacks = useRef({ onClose, onSuccess })
  useEffect(() => {
    callbacks.current = { onClose, onSuccess }
  }, [onClose, onSuccess])

  const cancel = useCallback((open = current.current) => {
    if (!open || !activeBankOperation(open) || finished.current) return
    // Has its own signal: closing aborts the running request, never the end of the bank dialog.
    void bankingRequest(`/v1/banking/operations/${encodeURIComponent(open.id)}/cancel`, {
      method: "POST",
      body: {},
      keepalive: true,
    }).catch(() => undefined)
  }, [])

  const receive = useCallback(
    (next: BankOperation) => {
      if (
        next.connection_id !== connection.id ||
        next.action !== "connect" ||
        !next.id ||
        !Number.isFinite(Date.parse(next.expires_at)) ||
        (current.current && current.current.id !== next.id)
      )
        throw new Error("Die Bankantwort gehört nicht zu diesem Vorgang.")
      current.current = next
      setOperation(next)
    },
    [connection.id],
  )

  useEffect(() => {
    const active = new AbortController()
    const { signal } = active
    controller.current = active
    current.current = null
    async function start() {
      try {
        await currentBankingOwner(userId, owner, signal)
        signal.throwIfAborted()
        const next = await bankingRequest<BankOperation>(
          `/v1/banking/connections/${encodeURIComponent(connection.id)}/operations`,
          { method: "POST", body: { action: "connect" }, signal },
        )
        if (signal.aborted) return cancel(next)
        receive(next)
      } catch (cause) {
        if (!signal.aborted) setError(bankingError(cause))
      } finally {
        if (!signal.aborted) setBusy(false)
      }
    }
    // A mount that is thrown away again never reaches the bank.
    const timer = setTimeout(() => void start())
    return () => {
      clearTimeout(timer)
      active.abort()
      cancel()
    }
  }, [attempt, userId, owner, connection.id, receive, cancel])

  useEffect(() => {
    const dispose = () => callbacks.current.onClose()
    window.addEventListener(bankingInvalidationEvent, dispose)
    window.addEventListener("pagehide", dispose)
    return () => {
      window.removeEventListener(bankingInvalidationEvent, dispose)
      window.removeEventListener("pagehide", dispose)
    }
  }, [])

  const request = useCallback(
    async (answer?: BankAnswer) => {
      const open = current.current, signal = controller.current?.signal
      if (!open || !signal || signal.aborted || finished.current) return
      if (answer) setBusy(true)
      setError(null)
      try {
        const path = `/v1/banking/operations/${encodeURIComponent(open.id)}`
        if (answer) await currentBankingOwner(userId, owner, signal)
        signal.throwIfAborted()
        const next = answer
          ? await bankingRequest<BankOperation>(`${path}/continue`, { method: "POST", body: answer, signal })
          : await confirmedRead(
              bankingRequest<BankOperation>(path, { method: "GET", signal }),
              currentBankingOwner(userId, owner, signal),
            )
        signal.throwIfAborted()
        receive(next)
      } catch (cause) {
        if (signal.aborted) return
        if (cause instanceof BankingApiError && cause.status === 410) receive({ ...open, state: "expired" })
        else setError(bankingError(cause))
      } finally {
        if (answer && !signal.aborted) setBusy(false)
      }
    },
    [userId, owner, receive],
  )

  const waiting = !busy && !error && !!operation && ["running", "approval_pending"].includes(operation.state)
  useEffect(() => {
    if (!waiting) return
    const timer = setTimeout(() => void request(), askAgain)
    return () => clearTimeout(timer)
  }, [waiting, operation, request])

  useEffect(() => {
    if (!operation || !activeBankOperation(operation)) return
    const timer = setTimeout(
      () => {
        cancel()
        receive({ ...operation, state: "expired" })
      },
      Math.max(0, Date.parse(operation.expires_at) - Date.now()),
    )
    return () => clearTimeout(timer)
  }, [operation, cancel, receive])

  async function saveMappings(accounts: AccountMapping[]) {
    const open = current.current, signal = controller.current?.signal
    if (open?.state !== "accounts_available" || busy || !signal || signal.aborted) return
    setBusy(true)
    setError(null)
    try {
      await currentBankingOwner(userId, owner, signal)
      await bankingRequest<BankConnection>(`/v1/banking/connections/${encodeURIComponent(connection.id)}/accounts`, {
        method: "PUT",
        body: { operation_id: open.id, accounts },
        signal,
      })
      const saved = await readConnection(connection.id, owner, signal)
      if (
        saved.status !== "connected" ||
        accounts.some(
          (mapping) =>
            !saved.accounts.some(
              (item) =>
                item.account_key === mapping.account_key &&
                (mapping.bank_account_id ? mapping.bank_account_id === item.bank_account_id : mapping.name === item.name),
            ),
        )
      )
        throw new Error("Die gespeicherten Konten passen nicht zur Auswahl. Schließe das Fenster und lade die Bankzugänge neu.")
      signal.throwIfAborted()
      finished.current = true
      callbacks.current.onSuccess(saved)
    } catch (cause) {
      if (!signal.aborted) setError(bankingError(cause))
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }

  const state = operation?.state
  const ended = !!operation && !activeBankOperation(operation)
  const failure =
    state === "expired"
      ? "Die Freigabe kam nicht rechtzeitig."
      : state === "cancelled"
        ? "Der Vorgang wurde abgebrochen."
        : ended
          ? ((operation.error && (bankingCodeMessage(operation.error.code) ?? operation.error.message)) ??
            "Die Bank hat den Vorgang nicht abgeschlossen.")
          : null
  const loading = !error && !ended && (!operation || state === "running" || (busy && state !== "accounts_available"))
  return (
    <Drawer
      open
      swipeDirection="right"
      onOpenChange={(open, details) => {
        if (!open) {
          details.cancel()
          onClose()
        }
      }}
    >
      <DrawerContent className="h-dvh w-full max-w-full sm:w-[min(40rem,calc(100vw-3rem))] motion-reduce:transition-none">
        <DrawerHeader className="gap-1 p-4 sm:p-6">
          <DrawerTitle>{connection.status === "connected" ? "Bankzugang prüfen" : "Bank verbinden"}</DrawerTitle>
          <DrawerDescription className="[overflow-wrap:anywhere]">{connection.name}</DrawerDescription>
          <BankProgress step={state === "accounts_available" ? 3 : 2} />
        </DrawerHeader>
        <Separator />
        <div aria-live="polite" className="flex min-h-0 min-w-0 flex-1 flex-col gap-5 overflow-y-auto p-4 sm:p-6">
          {(error || failure) && (
            <Alert variant="destructive">
              <AlertTitle>{failure ? "Nicht verbunden" : "Stand nicht bestätigt"}</AlertTitle>
              <AlertDescription>
                <p>{failure ?? error}</p>
                {ended || !operation ? (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="outline"
                      className="w-fit"
                      onClick={() => {
                        setOperation(null)
                        setError(null)
                        setBusy(true)
                        setAttempt((value) => value + 1)
                      }}
                    >
                      Noch einmal versuchen
                    </Button>
                    <Button variant="outline" className="w-fit" onClick={onCredentials}>
                      Zugangsdaten ersetzen
                    </Button>
                  </div>
                ) : (
                  <Button variant="outline" className="w-fit" disabled={busy} onClick={() => void request()}>
                    Stand prüfen
                  </Button>
                )}
              </AlertDescription>
            </Alert>
          )}
          {loading && (
            <p role="status" className="flex items-center gap-2 text-sm">
              <Spinner aria-hidden />
              Warte auf die Bank
            </p>
          )}
          {operation && !ended && !loading && (
            <BankOperationStep prompt={operation} busy={busy} onAnswer={(answer) => void request(answer)} />
          )}
          {operation && state === "accounts_available" && (
            <BankAccountMapping
              operation={operation}
              connection={connection}
              owner={owner}
              userId={userId}
              busy={busy || !!error}
              onSave={(accounts) => void saveMappings(accounts)}
            />
          )}
        </div>
        <Separator />
        <DrawerFooter className="flex-row flex-wrap justify-end gap-2 p-4 sm:px-6">
          <Button variant="outline" onClick={onClose}>
            {ended || !operation ? "Schließen" : "Abbrechen"}
          </Button>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  )
}
