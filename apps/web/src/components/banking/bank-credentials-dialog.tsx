import { readConnection } from "./connection-read"

import { useEffect, useRef, useState } from "react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { FieldGroup } from "@/components/ui/field"
import {
  bankFieldIssues,
  bankFieldValues,
  bankingError,
  bankingInvalidationEvent,
  bankingRequest,
  currentBankingOwner,
  BankingApiError,
  type BankConnection,
  type BankField,
  type BankingOwner,
} from "@/lib/banking-api"
import { BankFields } from "./bank-fields"

export type CredentialAction = "store" | "delete"

/** Access data goes in and never comes back: the dialog only confirms that it is stored, and since when. */
export function BankCredentialsDialog({
  userId,
  owner,
  connection,
  fields,
  action,
  onClose,
  onSaved,
}: {
  userId: string
  owner: BankingOwner
  connection: BankConnection
  /** What this bank asks for. */
  fields: BankField[]
  action: CredentialAction
  onClose: () => void
  onSaved: (saved: BankConnection) => void
}) {
  const [values, setValues] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [attempted, setAttempted] = useState(false)
  const lock = useRef(false)
  const controller = useRef<AbortController | null>(null)
  useEffect(() => {
    const current = new AbortController()
    controller.current = current
    const abort = () => {
      current.abort()
      setValues({})
    }
    window.addEventListener(bankingInvalidationEvent, abort)
    return () => {
      current.abort()
      window.removeEventListener(bankingInvalidationEvent, abort)
    }
  }, [])
  const missing = action === "store" && Object.keys(bankFieldIssues(fields, values)).length > 0
  const replacing = !!connection.credentials?.stored
  function close() {
    controller.current?.abort()
    onClose()
  }
  async function save(event?: React.FormEvent<HTMLFormElement>) {
    event?.preventDefault()
    if (lock.current || attempted || !controller.current || missing) return
    const body = action === "store" ? bankFieldValues(fields, values) : undefined
    lock.current = true
    setBusy(true)
    setError(null)
    setAttempted(true)
    const signal = controller.current.signal
    let sent = false
    setValues((old) => Object.fromEntries(Object.entries(old).filter(([name]) => !fields.some((field) => field.secret && field.name === name))))
    try {
      await currentBankingOwner(userId, owner, signal)
      signal.throwIfAborted()
      const path = `/v1/banking/connections/${encodeURIComponent(connection.id)}/credentials`
      sent = true
      const result = await bankingRequest<BankConnection>(
        path,
        action === "store" ? { method: "PUT", body, signal } : { method: "DELETE", signal },
      )
      const saved = await readConnection(connection.id, owner, signal)
      if (
        result.id !== saved.id ||
        saved.credentials?.stored !== (action === "store") ||
        saved.credentials?.updated_at !== result.credentials?.updated_at
      )
        throw new Error("Der gespeicherte Stand bestätigt die Änderung nicht.")
      onSaved(saved)
    } catch (cause) {
      if (signal.aborted) return
      setError(bankingError(cause))
      if (!sent || (cause instanceof BankingApiError && cause.status < 500 && cause.status !== 408)) setAttempted(false)
      else await checkSaved(signal)
    } finally {
      lock.current = false
      if (!signal.aborted) setBusy(false)
    }
  }
  async function checkSaved(signal: AbortSignal) {
    try {
      const current = await readConnection(connection.id, owner, signal)
      if (
        current.credentials?.stored === (action === "store") &&
        (action === "delete" ||
          !replacing ||
          (current.credentials.updated_at && current.credentials.updated_at !== connection.credentials?.updated_at))
      )
        onSaved(current)
      else setError("Änderung noch nicht bestätigt. Prüfe den gespeicherten Stand erneut.")
    } catch (cause) {
      if (!signal.aborted) setError(bankingError(cause))
    }
  }
  const copy =
    action === "delete"
      ? {
          title: "Zugangsdaten löschen?",
          description:
            "Sie werden vom Server gelöscht. Konten und Umsätze bleiben. Neue Umsätze kommen erst wieder, wenn du die Zugangsdaten neu einträgst.",
          confirm: "Zugangsdaten endgültig löschen",
        }
      : {
          title: replacing ? "Zugangsdaten ersetzen" : "Zugangsdaten eintragen",
          description:
            "Damit ruft OpenFibu die Umsätze ab. Sie werden verschlüsselt gespeichert und nie wieder angezeigt, auch nicht dir oder einem Agenten.",
          confirm: replacing ? "Zugangsdaten ersetzen" : "Zugangsdaten speichern",
        }
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <AlertDialogContent className="max-h-[90dvh] max-w-[calc(100%-2rem)] overflow-y-auto sm:max-w-lg">
        <AlertDialogHeader>
          <AlertDialogTitle>{copy.title}</AlertDialogTitle>
          <AlertDialogDescription>
            <span className="font-medium text-foreground [overflow-wrap:anywhere]">{connection.name}</span>.{" "}
            {copy.description}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <Alert variant="destructive">
            <AlertTitle>Änderung nicht bestätigt</AlertTitle>
            <AlertDescription>
              {error}
              {attempted && (
                <Button
                  variant="outline"
                  onClick={() => controller.current && void checkSaved(controller.current.signal)}
                >
                  Stand prüfen
                </Button>
              )}
            </AlertDescription>
          </Alert>
        )}
        {action === "store" && (
          <form id="bank-credentials" onSubmit={(event) => void save(event)} autoComplete="off">
            <FieldGroup>
              <BankFields
                id="bank-credentials"
                fields={fields}
                values={values}
                disabled={busy || attempted}
                onChange={(name, value) => setValues((old) => ({ ...old, [name]: value }))}
              />
            </FieldGroup>
          </form>
        )}
        <AlertDialogFooter>
          <Button variant="outline" className="h-auto whitespace-normal" onClick={close}>
            {attempted ? "Schließen" : "Abbrechen"}
          </Button>
          {action === "store" ? (
            <Button
              type="submit"
              form="bank-credentials"
              className="h-auto whitespace-normal"
              disabled={busy || attempted || missing}
            >
              {busy ? "Wird gespeichert …" : copy.confirm}
            </Button>
          ) : (
            <Button
              variant="destructive"
              className="h-auto whitespace-normal"
              disabled={busy || attempted}
              onClick={() => void save()}
            >
              {busy ? "Wird gelöscht …" : copy.confirm}
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
