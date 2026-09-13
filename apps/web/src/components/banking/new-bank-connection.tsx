"use client"

import { useEffect, useRef, useState } from "react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { bankingError, bankingInvalidationEvent, bankingRequest, currentBankingOwner, endpointHost, loadBankConnections, validateBankConnection, type BankConnection, type BankingOwner } from "@/lib/banking-api"

export function NewBankConnection({ userId, owner, onClose, onCreated }: { userId: string; owner: BankingOwner; onClose: () => void; onCreated: (connection: BankConnection) => void }) {
  const [form, setForm] = useState({ name: "", bank_id: "", bank_url: "", user_id: "" })
  const [confirmed, setConfirmed] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [busy, setBusy] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const controller = useRef<AbortController | null>(null)
  const lock = useRef(false)
  useEffect(() => {
    const current = new AbortController()
    controller.current = current
    const invalidate = () => { current.abort(); setForm({ name: "", bank_id: "", bank_url: "", user_id: "" }); setConfirmed(false) }
    window.addEventListener(bankingInvalidationEvent, invalidate)
    return () => { current.abort(); window.removeEventListener(bankingInvalidationEvent, invalidate) }
  }, [])
  const issues = validateBankConnection(form)
  const host = endpointHost(form.bank_url)
  function close() { controller.current?.abort(); setForm({ name: "", bank_id: "", bank_url: "", user_id: "" }); setConfirmed(false); onClose() }
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSubmitted(true)
    if (Object.keys(issues).length || !confirmed || lock.current || uncertain || !controller.current) return
    lock.current = true; setBusy(true); setError(null)
    const signal = controller.current.signal
    let writing = false
    try {
      await currentBankingOwner(userId, owner, signal)
      signal.throwIfAborted()
      writing = true
      const result = await bankingRequest<BankConnection>("/v1/banking/connections", { method: "POST", body: { ...form, name: form.name.trim() }, signal })
      setForm((old) => ({ ...old, user_id: "" }))
      const saved = (await loadBankConnections(signal)).find((item) => item.id === result.id)
      if (!saved || saved.name !== form.name.trim() || saved.bank_id !== form.bank_id || saved.bank_url !== new URL(form.bank_url).toString() && saved.bank_url !== form.bank_url || saved.status !== "draft") throw new Error("Die gespeicherte Verbindung konnte nicht bestätigt werden. Bitte die Liste neu laden, statt dieselbe Verbindung erneut anzulegen.")
      await currentBankingOwner(userId, owner, signal)
      signal.throwIfAborted()
      onCreated(saved)
    } catch (cause) {
      setForm((old) => ({ ...old, user_id: "" }))
      if (!signal.aborted) { setError(bankingError(cause)); setUncertain(writing) }
    } finally { lock.current = false; if (!signal.aborted) setBusy(false) }
  }
  function update(key: keyof typeof form, value: string) {
    setForm((old) => ({ ...old, [key]: value }))
    if (key === "bank_url") setConfirmed(false)
  }
  return <Dialog open onOpenChange={(open) => { if (!open) close() }}><DialogContent className="max-h-[90dvh] min-w-0 overflow-y-auto sm:max-w-xl" showCloseButton={false}>
    <DialogHeader><DialogTitle>Bankverbindung hinzufügen</DialogTitle><DialogDescription>Übernimm die Zugangsdaten und den öffentlichen HTTPS-FinTS-Endpunkt aus der offiziellen Auskunft deiner Bank. Hier wird noch kein Bankkontakt hergestellt.</DialogDescription></DialogHeader>
    {error && <Alert variant="destructive"><AlertTitle>Verbindung nicht bestätigt</AlertTitle><AlertDescription><p>{error}</p>{uncertain && <p>Schließe den Dialog und lies die Verbindungsliste erneut. Der Anlageauftrag wird nicht automatisch wiederholt.</p>}</AlertDescription></Alert>}
    <form id="new-bank-connection" onSubmit={submit} noValidate autoComplete="off"><FieldGroup>
      <Field data-invalid={submitted && !!issues.name}><FieldLabel htmlFor="connection-name">Name der Verbindung</FieldLabel><Input id="connection-name" value={form.name} maxLength={200} aria-invalid={submitted && !!issues.name} disabled={busy || uncertain} onChange={(event) => update("name", event.target.value)} />{submitted && issues.name && <FieldError>{issues.name}</FieldError>}</Field>
      <Field data-invalid={submitted && !!issues.bank_id}><FieldLabel htmlFor="connection-blz">Bankleitzahl</FieldLabel><Input id="connection-blz" inputMode="numeric" value={form.bank_id} maxLength={8} aria-invalid={submitted && !!issues.bank_id} disabled={busy || uncertain} onChange={(event) => update("bank_id", event.target.value)} />{submitted && issues.bank_id && <FieldError>{issues.bank_id}</FieldError>}</Field>
      <Field data-invalid={submitted && !!issues.bank_url}><FieldLabel htmlFor="connection-url">Offizieller HTTPS-FinTS-Endpunkt</FieldLabel><Input id="connection-url" type="url" value={form.bank_url} maxLength={2048} autoCapitalize="none" spellCheck={false} aria-invalid={submitted && !!issues.bank_url} disabled={busy || uncertain} onChange={(event) => update("bank_url", event.target.value)} /><FieldDescription>Keine Onlinebanking-Loginseite, sondern die von deiner Bank veröffentlichte FinTS-Adresse. Server und DNS-Ziele werden zusätzlich geprüft.</FieldDescription>{submitted && issues.bank_url && <FieldError>{issues.bank_url}</FieldError>}</Field>
      <Field data-invalid={submitted && !!issues.user_id}><FieldLabel htmlFor="connection-user">Onlinebanking-Benutzerkennung</FieldLabel><Input id="connection-user" value={form.user_id} maxLength={128} autoComplete="off" autoCapitalize="none" spellCheck={false} aria-invalid={submitted && !!issues.user_id} disabled={busy || uncertain} onChange={(event) => update("user_id", event.target.value)} /><FieldDescription>Die Kennung, keine PIN. Die PIN wird erst im nächsten Schritt nach erneuter Zielprüfung abgefragt.</FieldDescription>{submitted && issues.user_id && <FieldError>{issues.user_id}</FieldError>}</Field>
      <Alert><AlertTitle>Bankdomain ausdrücklich prüfen</AlertTitle><AlertDescription><strong className="break-all">{host ?? "Noch kein gültiges öffentliches HTTPS-Ziel"}</strong><span>Nur fortfahren, wenn du den Endpunkt über eine offizielle Quelle deiner Bank geprüft hast.</span></AlertDescription></Alert>
      <Field orientation="horizontal"><Checkbox id="new-bank-endpoint-confirm" checked={confirmed} disabled={!host || busy || uncertain} onCheckedChange={setConfirmed} /><FieldLabel htmlFor="new-bank-endpoint-confirm" className="break-words">Ich bestätige den offiziellen FinTS-Endpunkt bei {host ?? "meiner Bank"}.</FieldLabel></Field>
    </FieldGroup></form>
    <DialogFooter><Button variant="outline" className="h-auto whitespace-normal" onClick={close}>Abbrechen</Button><Button form="new-bank-connection" type="submit" className="h-auto whitespace-normal" disabled={busy || uncertain || !confirmed}>{busy ? "Verbindung wird angelegt …" : "Verbindung anlegen und mit PIN fortfahren"}</Button></DialogFooter>
  </DialogContent></Dialog>
}
