"use client"

import { useEffect, useRef, useState } from "react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { accountMappingError, bankingError, bankingInvalidationEvent, bankingRequest, currentBankingOwner, loadBankConnections, type AccountMapping, type BankAccount, type BankConnection, type BankOperation, type BankingOwner } from "@/lib/banking-api"

export function BankAccountMapping({ operation, connection, owner, userId, busy, onSave }: { operation: BankOperation; connection: BankConnection; owner: BankingOwner; userId: string; busy: boolean; onSave: (mappings: AccountMapping[]) => void }) {
  const [resources, setResources] = useState<{ accounts: BankAccount[]; connections: BankConnection[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const [selections, setSelections] = useState<Record<string, { target: string | null; name: string; skr: string }>>({})
  const [confirmed, setConfirmed] = useState(false)
  const controllerRef = useRef<AbortController | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    controllerRef.current = controller
    const invalidate = () => { controller.abort(); setResources(null); setSelections({}); setConfirmed(false) }
    window.addEventListener(bankingInvalidationEvent, invalidate)
    async function load() {
      try {
        await currentBankingOwner(userId, owner, controller.signal)
        const [accounts, connections] = await Promise.all([bankingRequest<BankAccount[]>("/v1/bank-accounts", { signal: controller.signal }), loadBankConnections(controller.signal)])
        await currentBankingOwner(userId, owner, controller.signal)
        controller.signal.throwIfAborted()
        if (!Array.isArray(accounts)) throw new Error("Der Bankkontenstamm konnte nicht gelesen werden.")
        setResources({ accounts, connections })
        setError(null)
      } catch (cause) { if (!controller.signal.aborted) setError(bankingError(cause)) }
    }
    void load()
    return () => { controller.abort(); window.removeEventListener(bankingInvalidationEvent, invalidate) }
  }, [userId, owner, revision])
  const accounts = operation.accounts ?? []
  const mappings: AccountMapping[] = Object.entries(selections).map(([account_key, selection]) => selection.target && selection.target !== "__new__" ? { account_key, bank_account_id: selection.target } : { account_key, name: selection.target === "__new__" ? selection.name.trim() : "", ...(selection.skr ? { skr_account: selection.skr } : {}) })
  const validation = resources ? accountMappingError(accounts, mappings, resources.accounts, resources.connections, connection.id) : "Kontenstamm wird geladen."
  function update(key: string, patch: Partial<{ target: string | null; name: string; skr: string }>) {
    setSelections((old) => ({ ...old, [key]: { ...old[key], ...patch } }))
    setConfirmed(false)
  }
  if (!resources) return error ? <Alert variant="destructive"><AlertTitle>Kontenstamm nicht verfügbar</AlertTitle><AlertDescription><p>{error}</p><Button variant="outline" onClick={() => setRevision((value) => value + 1)}>Konten erneut lesen</Button></AlertDescription></Alert> : <div role="status"><span className="sr-only">Kontenstamm wird geladen</span><Skeleton className="h-40 w-full" /></div>
  return <FieldGroup>
    <FieldSet disabled={busy}>
      <FieldLegend>Eigene Bankkonten auswählen und zuordnen</FieldLegend>
      <FieldDescription>Nur gebuchte EUR-Umsätze werden unterstützt. Kassenkonten und Fachkonten anderer aktiver Bankverbindungen sind ausgeschlossen. Beim Trennen oder Wiederherstellen erhaltene Fachkonten können erneut zugeordnet werden. Bestehende Zuordnungen dieser Verbindung bleiben erhalten.</FieldDescription>
      {!accounts.length && <Alert><AlertTitle>Keine eigenen Konten gemeldet</AlertTitle><AlertDescription>Die Bank hat keine zuordenbaren Konten geliefert. Bitte den Vorgang schließen und die Zugriffsrechte bei der Bank prüfen.</AlertDescription></Alert>}
      <FieldGroup>
        {accounts.map((account, index) => {
          const selected = selections[account.account_key]
          const eligible = account.can_sync && account.currency === "EUR"
          const targets = resources.accounts.filter((item) => !item.is_cash && (!item.iban || item.iban.replace(/\s/g, "").toUpperCase() === account.iban.replace(/\s/g, "").toUpperCase()) && !resources.connections.some((other) => other.status !== "disconnected" && other.id !== connection.id && other.accounts.some((link) => link.bank_account_id === item.id)))
          const options = [{ value: "__new__", label: "Neues Bank-Fachkonto anlegen" }, ...targets.map((item) => ({ value: item.id, label: `${item.name} · ${item.iban || "IBAN noch nicht hinterlegt"}` }))]
          return <FieldSet key={account.account_key} className="min-w-0 rounded-lg border p-3">
            <Field orientation="horizontal" data-disabled={!eligible}>
              <Checkbox id={`bank-account-${index}`} disabled={!eligible || busy} checked={!!selected} onCheckedChange={(checked) => { setSelections((old) => { const next = { ...old }; if (checked) next[account.account_key] = { target: null, name: account.name || connection.name, skr: "" }; else delete next[account.account_key]; return next }); setConfirmed(false) }} />
              <FieldContent><FieldLabel htmlFor={`bank-account-${index}`} className="break-words">{account.name || account.account_number} · {account.currency}</FieldLabel><FieldDescription className="break-all">{account.iban || `Kontonummer ${account.account_number}`} · {account.holder}{!eligible ? " · Kein abrufbares EUR-Konto" : ""}</FieldDescription></FieldContent>
            </Field>
            {selected && <FieldGroup>
              <Field><FieldLabel htmlFor={`account-target-${index}`}>Buchhalterisches Fachkonto</FieldLabel><Select items={options} value={selected.target} disabled={busy} onValueChange={(value) => update(account.account_key, { target: value })}><SelectTrigger id={`account-target-${index}`} className="w-full min-w-0"><SelectValue placeholder="Zuordnung ausdrücklich wählen" /></SelectTrigger><SelectContent><SelectGroup>{options.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectGroup></SelectContent></Select><FieldDescription>Bestehende IBANs müssen übereinstimmen. Bei einem Fachkonto ohne IBAN wird sie nach deiner Bestätigung aus dem Bankkonto übernommen; die API prüft zusätzlich frühere Kontoidentitäten.</FieldDescription></Field>
              {selected.target === "__new__" && <><Field><FieldLabel htmlFor={`account-name-${index}`}>Name des neuen Bankkontos</FieldLabel><Input id={`account-name-${index}`} maxLength={200} value={selected.name} disabled={busy} onChange={(event) => update(account.account_key, { name: event.target.value })} /></Field><Field><FieldLabel htmlFor={`account-skr-${index}`}>SKR-Bankkonto, optional</FieldLabel><Input id={`account-skr-${index}`} inputMode="numeric" maxLength={8} value={selected.skr} disabled={busy} onChange={(event) => update(account.account_key, { skr: event.target.value })} /><FieldDescription>Nur die Bankkontonummer deines Kontenrahmens eintragen, kein Erlös- oder Aufwandskonto.</FieldDescription></Field></>}
            </FieldGroup>}
          </FieldSet>
        })}
      </FieldGroup>
    </FieldSet>
    <Field orientation="horizontal"><Checkbox id="mapping-confirm" checked={confirmed} disabled={busy || !!validation} onCheckedChange={setConfirmed} /><FieldLabel htmlFor="mapping-confirm">Ich habe Kontoinhaber, IBAN und Fachkonto für die ausgewählten eigenen Konten geprüft.</FieldLabel></Field>
    {validation && mappings.length > 0 && <p role="status" className="text-sm text-muted-foreground">{validation}</p>}
    <Button className="h-auto whitespace-normal" disabled={busy || !confirmed || !!validation} onClick={() => onSave(mappings)}>{busy ? "Zuordnung wird gespeichert …" : `${mappings.length} Bankkonten zuordnen und Verbindung abschließen`}</Button>
  </FieldGroup>
}
