"use client"

import { useEffect, useRef, useState } from "react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Drawer, DrawerContent, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Separator } from "@/components/ui/separator"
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
      if (!saved || saved.name !== form.name.trim() || saved.bank_id !== form.bank_id || saved.bank_url !== new URL(form.bank_url).toString() && saved.bank_url !== form.bank_url || saved.status !== "draft") throw new Error("Der gespeicherte Stand bestätigt die neue Verbindung nicht.")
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
  return <Drawer open swipeDirection="right" onOpenChange={(open, details) => { if (!open) { details.cancel(); close() } }}>
    <DrawerContent className="h-dvh w-full max-w-full sm:w-[min(32rem,calc(100vw-3rem))] motion-reduce:transition-none">
      <DrawerHeader className="gap-1 p-4 sm:p-6"><DrawerTitle>Bankverbindung hinzufügen</DrawerTitle><DrawerDescription>Die Angaben stehen in der FinTS-Auskunft deiner Bank. Beim Speichern wird die Bank noch nicht kontaktiert.</DrawerDescription></DrawerHeader>
      <Separator />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-5 overflow-y-auto p-4 sm:p-6">
        {error && <Alert variant="destructive"><AlertTitle>Verbindung nicht bestätigt</AlertTitle><AlertDescription><p>{error}</p>{uncertain && <p>Schließe das Fenster und lade den gespeicherten Stand neu. Leg die Verbindung nur an, wenn sie dort fehlt.</p>}</AlertDescription></Alert>}
        <form id="new-bank-connection" onSubmit={submit} noValidate autoComplete="off"><FieldGroup>
          <Field data-invalid={submitted && !!issues.name}><FieldLabel htmlFor="connection-name">Name der Verbindung</FieldLabel><Input id="connection-name" value={form.name} maxLength={200} aria-invalid={submitted && !!issues.name} disabled={busy || uncertain} onChange={(event) => update("name", event.target.value)} />{submitted && issues.name && <FieldError>{issues.name}</FieldError>}</Field>
          <Field data-invalid={submitted && !!issues.bank_id}><FieldLabel htmlFor="connection-blz">Bankleitzahl</FieldLabel><Input id="connection-blz" inputMode="numeric" value={form.bank_id} maxLength={8} aria-invalid={submitted && !!issues.bank_id} disabled={busy || uncertain} onChange={(event) => update("bank_id", event.target.value)} />{submitted && issues.bank_id && <FieldError>{issues.bank_id}</FieldError>}</Field>
          <Field data-invalid={submitted && !!issues.bank_url}><FieldLabel htmlFor="connection-url">FinTS-Endpunkt</FieldLabel><Input id="connection-url" type="url" placeholder="https://" value={form.bank_url} maxLength={2048} autoCapitalize="none" spellCheck={false} aria-invalid={submitted && !!issues.bank_url} disabled={busy || uncertain} onChange={(event) => update("bank_url", event.target.value)} /><FieldDescription>Die HTTPS-Adresse aus der FinTS-Auskunft deiner Bank, nicht die Login-Seite des Onlinebankings.</FieldDescription>{submitted && issues.bank_url && <FieldError>{issues.bank_url}</FieldError>}</Field>
          <Field data-invalid={submitted && !!issues.user_id}><FieldLabel htmlFor="connection-user">Onlinebanking-Benutzerkennung</FieldLabel><Input id="connection-user" value={form.user_id} maxLength={128} autoComplete="off" autoCapitalize="none" spellCheck={false} aria-invalid={submitted && !!issues.user_id} disabled={busy || uncertain} onChange={(event) => update("user_id", event.target.value)} /><FieldDescription>Nur die Kennung. Die PIN gibst du im nächsten Schritt ein.</FieldDescription>{submitted && issues.user_id && <FieldError>{issues.user_id}</FieldError>}</Field>
          <Alert role="status"><AlertTitle className="[overflow-wrap:anywhere]">{host ?? "Noch keine gültige HTTPS-Adresse"}</AlertTitle><AlertDescription>Fahre nur fort, wenn diese Domain aus einer offiziellen Quelle deiner Bank stammt.</AlertDescription></Alert>
          <Field orientation="horizontal"><Checkbox id="new-bank-endpoint-confirm" checked={confirmed} disabled={!host || busy || uncertain} onCheckedChange={setConfirmed} /><FieldLabel htmlFor="new-bank-endpoint-confirm" className="[overflow-wrap:anywhere]">Ich bestätige den offiziellen FinTS-Endpunkt bei {host ?? "meiner Bank"}.</FieldLabel></Field>
        </FieldGroup></form>
      </div>
      <Separator />
      <DrawerFooter className="flex-row flex-wrap justify-end gap-2 p-4 sm:px-6"><Button variant="outline" className="h-auto min-h-8 whitespace-normal" onClick={close}>{uncertain ? "Schließen" : "Abbrechen"}</Button><Button form="new-bank-connection" type="submit" className="h-auto min-h-8 whitespace-normal" disabled={busy || uncertain || !confirmed}>{busy ? "Verbindung wird gespeichert …" : "Speichern und PIN eingeben"}</Button></DrawerFooter>
    </DrawerContent>
  </Drawer>
}
