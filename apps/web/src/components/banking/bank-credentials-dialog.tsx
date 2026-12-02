"use client"

import { useEffect, useRef, useState } from "react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { bankingError, bankingInvalidationEvent, bankingRequest, currentBankingOwner, loadBankConnections, type BankConnection, type BankingOwner } from "@/lib/banking-api"

export type CredentialAction = "store" | "delete"

/**
 * Write-only FinTS-Zugangsdaten. Die API gibt Anmeldename und PIN nie zurück;
 * der Dialog bestätigt nur „hinterlegt“ und den Zeitpunkt aus dem Rücklesen.
 */
export function BankCredentialsDialog({ userId, owner, connection, action, onClose, onSaved }: { userId: string; owner: BankingOwner; connection: BankConnection; action: CredentialAction; onClose: () => void; onSaved: () => void }) {
  const [login, setLogin] = useState("")
  const [pin, setPin] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [attempted, setAttempted] = useState(false)
  const lock = useRef(false)
  const controller = useRef<AbortController | null>(null)
  useEffect(() => {
    const current = new AbortController()
    controller.current = current
    const abort = () => { current.abort(); setLogin(""); setPin("") }
    window.addEventListener(bankingInvalidationEvent, abort)
    return () => { current.abort(); window.removeEventListener(bankingInvalidationEvent, abort) }
  }, [])
  const replacing = !!connection.credentials?.stored
  function close() { controller.current?.abort(); setLogin(""); setPin(""); onClose() }
  async function save(event?: React.FormEvent<HTMLFormElement>) {
    event?.preventDefault()
    if (lock.current || attempted || !controller.current || action === "store" && (!login.trim() || !pin)) return
    const body = action === "store" ? { user_id: login.trim(), pin } : undefined
    lock.current = true; setBusy(true); setError(null); setAttempted(true)
    const signal = controller.current.signal
    try {
      await currentBankingOwner(userId, owner, signal)
      signal.throwIfAborted()
      const path = `/v1/banking/connections/${encodeURIComponent(connection.id)}/credentials`
      await bankingRequest<BankConnection>(path, action === "store" ? { method: "PUT", body, signal } : { method: "DELETE", signal })
      setLogin(""); setPin("")
      const saved = (await loadBankConnections(signal)).find((item) => item.id === connection.id)
      if (!saved || saved.credentials?.stored !== (action === "store")) throw new Error("Der gespeicherte Stand bestätigt die Änderung nicht.")
      await currentBankingOwner(userId, owner, signal)
      signal.throwIfAborted()
      onSaved()
    } catch (cause) {
      setLogin(""); setPin("")
      if (!signal.aborted) setError(bankingError(cause))
    } finally { lock.current = false; if (!signal.aborted) setBusy(false) }
  }
  const copy = action === "delete"
    ? { title: "Zugangsdaten löschen?", description: "Anmeldename und PIN werden vom Server gelöscht. Abrufe per CLI oder Agent sind danach nicht mehr möglich. In der Web-App kannst du weiter mit PIN-Eingabe abrufen, sobald du die Zugangsdaten neu hinterlegt hast.", confirm: "Zugangsdaten endgültig löschen" }
    : { title: replacing ? "Zugangsdaten ersetzen" : "Zugangsdaten hinterlegen", description: "Damit kann ein Agent mit API-Token Umsätze abrufen, ohne Anmeldename oder PIN zu sehen. Beides wird verschlüsselt auf dem Server gespeichert und nie wieder angezeigt, auch nicht dir. Freigaben bestätigst du weiter in deiner Banking-App.", confirm: replacing ? "Zugangsdaten ersetzen" : "Zugangsdaten verschlüsselt speichern" }
  return <AlertDialog open onOpenChange={(open) => { if (!open) close() }}><AlertDialogContent className="max-h-[90dvh] max-w-[calc(100%-2rem)] overflow-y-auto sm:max-w-lg">
    <AlertDialogHeader><AlertDialogTitle>{copy.title}</AlertDialogTitle><AlertDialogDescription><span className="font-medium text-foreground [overflow-wrap:anywhere]">{connection.name}</span>. {copy.description}</AlertDialogDescription></AlertDialogHeader>
    {error && <Alert variant="destructive"><AlertTitle>Änderung nicht bestätigt</AlertTitle><AlertDescription>{error} Schließe das Fenster und lade neu.</AlertDescription></Alert>}
    {action === "store" && <form id="bank-credentials" onSubmit={(event) => void save(event)} autoComplete="off"><FieldGroup>
      <Field><FieldLabel htmlFor="bank-credentials-login">Anmeldename</FieldLabel><Input id="bank-credentials-login" value={login} maxLength={128} autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={busy || attempted} onChange={(event) => setLogin(event.target.value)} /><FieldDescription>Deine Onlinebanking-Kennung, zum Beispiel die Postbank ID bei FYRST.</FieldDescription></Field>
      <Field><FieldLabel htmlFor="bank-credentials-pin">PIN</FieldLabel><Input id="bank-credentials-pin" type="password" value={pin} maxLength={128} autoComplete="new-password" autoCapitalize="none" spellCheck={false} disabled={busy || attempted} onChange={(event) => setPin(event.target.value)} /><FieldDescription>Nach dem Speichern ist das Feld leer. Die PIN lässt sich nicht wieder anzeigen, nur ersetzen oder löschen.</FieldDescription></Field>
    </FieldGroup></form>}
    <AlertDialogFooter>
      <Button variant="outline" className="h-auto whitespace-normal" onClick={close}>{attempted ? "Schließen" : "Abbrechen"}</Button>
      {action === "store"
        ? <Button type="submit" form="bank-credentials" className="h-auto whitespace-normal" disabled={busy || attempted || !login.trim() || !pin}>{busy ? "Wird verschlüsselt gespeichert …" : copy.confirm}</Button>
        : <Button variant="destructive" className="h-auto whitespace-normal" disabled={busy || attempted} onClick={() => void save()}>{busy ? "Wird gelöscht …" : copy.confirm}</Button>}
    </AlertDialogFooter>
  </AlertDialogContent></AlertDialog>
}
