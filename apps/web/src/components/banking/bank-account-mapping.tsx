import { confirmedRead } from "@/lib/session-check"

import { useEffect, useRef, useState } from "react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import {
  accountMappingError,
  bankingError,
  bankingInvalidationEvent,
  bankingRequest,
  currentBankingOwner,
  loadBankConnections,
  type AccountMapping,
  type BankAccount,
  type BankConnection,
  type BankOperation,
  type BankingOwner,
} from "@/lib/banking-api"

const normalizeIban = (iban: string) => iban.replace(/\s/g, "").toUpperCase()

/** Existing bank accounts the reported account may be linked to. */
function possibleTargets(iban: string, accounts: BankAccount[], connections: BankConnection[], connectionId: string) {
  return accounts.filter(
    (item) =>
      !item.is_cash &&
      (!item.iban || normalizeIban(item.iban) === normalizeIban(iban)) &&
      !connections.some(
        (other) =>
          other.status !== "disconnected" &&
          other.id !== connectionId &&
          other.accounts.some((link) => link.bank_account_id === item.id),
      ),
  )
}

/** A new account is the only choice when neither a candidate nor the same IBAN exists. */
function onlyNewAccount(iban: string, accounts: BankAccount[], connections: BankConnection[], connectionId: string) {
  return (
    !possibleTargets(iban, accounts, connections, connectionId).length &&
    !accounts.some((item) => !item.is_cash && iban && normalizeIban(item.iban) === normalizeIban(iban))
  )
}

export function BankAccountMapping({
  operation,
  connection,
  owner,
  userId,
  busy,
  onSave,
}: {
  operation: BankOperation
  connection: BankConnection
  owner: BankingOwner
  userId: string
  busy: boolean
  onSave: (mappings: AccountMapping[]) => void
}) {
  const [resources, setResources] = useState<{ accounts: BankAccount[]; connections: BankConnection[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const [selections, setSelections] = useState<Record<string, { target: string | null; name: string; skr: string }>>({})
  const controllerRef = useRef<AbortController | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    controllerRef.current = controller
    const invalidate = () => {
      controller.abort()
      setResources(null)
      setSelections({})
    }
    window.addEventListener(bankingInvalidationEvent, invalidate)
    async function load() {
      try {
        const check = () => currentBankingOwner(userId, owner, controller.signal)
        const [accounts, connections] = await confirmedRead(
          Promise.all([
            bankingRequest<BankAccount[]>("/v1/bank-accounts", { signal: controller.signal }),
            loadBankConnections(controller.signal, check),
          ]),
          check(),
        )
        controller.signal.throwIfAborted()
        if (!Array.isArray(accounts)) throw new Error("Der Bankkontenstamm konnte nicht gelesen werden.")
        const available = (operation.accounts ?? []).filter((item) => item.can_sync && item.currency === "EUR")
        setSelections(
          Object.fromEntries(
            available.map((item) => {
              const iban = normalizeIban(item.iban)
              const matches = accounts.filter((target) => iban && !target.is_cash && normalizeIban(target.iban) === iban)
              const unique =
                matches.length === 1 && available.filter((other) => normalizeIban(other.iban) === iban).length === 1
              const linked = connections.some(
                (other) =>
                  other.id !== connection.id &&
                  other.status !== "disconnected" &&
                  other.accounts.some((link) => link.bank_account_id === matches[0]?.id),
              )
              const fallback = onlyNewAccount(item.iban, accounts, connections, connection.id) ? "__new__" : null
              return [
                item.account_key,
                { target: unique && !linked ? matches[0].id : fallback, name: item.name || connection.name, skr: "" },
              ]
            }),
          ),
        )
        setResources({ accounts, connections })
        setError(null)
      } catch (cause) {
        if (!controller.signal.aborted) setError(bankingError(cause))
      }
    }
    void load()
    return () => {
      controller.abort()
      window.removeEventListener(bankingInvalidationEvent, invalidate)
    }
  }, [userId, owner, revision, operation.accounts, connection.id, connection.name])
  const accounts = operation.accounts ?? []
  const mappings: AccountMapping[] = Object.entries(selections).map(([account_key, selection]) =>
    selection.target && selection.target !== "__new__"
      ? { account_key, bank_account_id: selection.target }
      : {
          account_key,
          name: selection.target === "__new__" ? selection.name.trim() : "",
          ...(selection.skr ? { skr_account: selection.skr } : {}),
        },
  )
  const validation = Object.values(selections).some((item) => !item.target)
    ? "Wähle für jedes Konto ein Fachkonto oder lege eines an."
    : resources
      ? accountMappingError(accounts, mappings, resources.accounts, resources.connections, connection.id)
      : "Kontenstamm wird geladen."
  function update(key: string, patch: Partial<{ target: string | null; name: string; skr: string }>) {
    setSelections((old) => ({ ...old, [key]: { ...old[key], ...patch } }))
  }
  if (!resources)
    return error ? (
      <Alert variant="destructive">
        <AlertTitle>Kontenstamm nicht verfügbar</AlertTitle>
        <AlertDescription>
          <p>{error}</p>
          <Button variant="outline" onClick={() => setRevision((value) => value + 1)}>
            Konten erneut lesen
          </Button>
        </AlertDescription>
      </Alert>
    ) : (
      <div role="status">
        <span className="sr-only">Kontenstamm wird geladen</span>
        <Skeleton className="h-40 w-full" />
      </div>
    )
  return (
    <FieldGroup>
      <FieldSet disabled={busy}>
        <FieldLegend>Welche Konten soll OpenFibu abrufen?</FieldLegend>
        <FieldDescription>Prüfe Kontoinhaber und IBAN. Abrufbare EUR-Konten sind ausgewählt.</FieldDescription>
        {!accounts.length && (
          <Alert>
            <AlertTitle>Keine Konten gemeldet</AlertTitle>
            <AlertDescription>
              Die Bank hat keine Konten geliefert. Schließe den Vorgang und prüfe im Onlinebanking, ob deine Kennung
              Kontozugriff hat.
            </AlertDescription>
          </Alert>
        )}
        <FieldGroup>
          {accounts.map((account, index) => {
            const selected = selections[account.account_key]
            const eligible = account.can_sync && account.currency === "EUR"
            const targets = possibleTargets(account.iban, resources.accounts, resources.connections, connection.id)
            const options = [
              { value: "__new__", label: "Neues Bank-Fachkonto anlegen", iban: null as string | null },
              ...targets.map((item) => ({
                value: item.id,
                label: item.iban ? `${item.name}, ${item.iban}` : `${item.name}, ohne IBAN`,
                name: item.name,
                iban: item.iban || "Ohne IBAN",
              })),
            ]
            return (
              <FieldSet key={account.account_key} className="min-w-0 rounded-lg border p-3">
                <Field orientation="horizontal" data-disabled={!eligible}>
                  <Checkbox
                    id={`bank-account-${index}`}
                    disabled={!eligible || busy}
                    checked={!!selected}
                    onCheckedChange={(checked) => {
                      setSelections((old) => {
                        const next = { ...old }
                        if (checked)
                          next[account.account_key] = {
                            target: onlyNewAccount(
                              account.iban,
                              resources.accounts,
                              resources.connections,
                              connection.id,
                            )
                              ? "__new__"
                              : null,
                            name: account.name || connection.name,
                            skr: "",
                          }
                        else delete next[account.account_key]
                        return next
                      })
                    }}
                  />
                  <FieldContent className="min-w-0">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <FieldLabel htmlFor={`bank-account-${index}`} className="[overflow-wrap:anywhere]">
                        {account.name || account.account_number}
                      </FieldLabel>
                      <Badge variant={eligible ? "secondary" : "outline"}>
                        {eligible ? account.currency : `${account.currency || "Währung unbekannt"}, nicht abrufbar`}
                      </Badge>
                    </div>
                    <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-sm text-muted-foreground">
                      <dt>{account.iban ? "IBAN" : "Kontonummer"}</dt>
                      <dd className="font-mono text-xs leading-5 [overflow-wrap:anywhere]">
                        {account.iban || account.account_number}
                      </dd>
                      {account.holder && (
                        <>
                          <dt>Inhaber</dt>
                          <dd className="[overflow-wrap:anywhere]">{account.holder}</dd>
                        </>
                      )}
                    </dl>
                  </FieldContent>
                </Field>
                {selected && (
                  <FieldGroup>
                    <Field>
                      <FieldLabel htmlFor={`account-target-${index}`}>Buchhalterisches Fachkonto</FieldLabel>
                      <Select
                        items={options}
                        value={selected.target}
                        disabled={busy}
                        onValueChange={(value) => update(account.account_key, { target: value })}
                      >
                        <SelectTrigger id={`account-target-${index}`} className="w-full min-w-0">
                          <SelectValue placeholder="Fachkonto wählen" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectGroup>
                            {options.map((item) => (
                              <SelectItem key={item.value} value={item.value}>
                                {item.iban === null ? (
                                  item.label
                                ) : (
                                  <span className="flex min-w-0 flex-col">
                                    <span className="[overflow-wrap:anywhere]">
                                      {"name" in item ? item.name : item.label}
                                    </span>
                                    <span className="font-mono text-xs text-muted-foreground">{item.iban}</span>
                                  </span>
                                )}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                      <FieldDescription>Ein leeres IBAN-Feld wird mit der Bankangabe ergänzt.</FieldDescription>
                    </Field>
                    {selected.target === "__new__" && (
                      <>
                        <Field>
                          <FieldLabel htmlFor={`account-name-${index}`}>Name des neuen Bankkontos</FieldLabel>
                          <Input
                            id={`account-name-${index}`}
                            maxLength={200}
                            value={selected.name}
                            disabled={busy}
                            onChange={(event) => update(account.account_key, { name: event.target.value })}
                          />
                        </Field>
                        <Field>
                          <FieldLabel htmlFor={`account-skr-${index}`}>SKR-Kontonummer, optional</FieldLabel>
                          <Input
                            id={`account-skr-${index}`}
                            inputMode="numeric"
                            maxLength={8}
                            value={selected.skr}
                            disabled={busy}
                            onChange={(event) => update(account.account_key, { skr: event.target.value })}
                          />
                          <FieldDescription>
                            Nur ein Bankkonto deines Kontenrahmens, kein Erlös- oder Aufwandskonto. Leer heißt: das
                            nächste freie ab 1800.
                          </FieldDescription>
                        </Field>
                      </>
                    )}
                  </FieldGroup>
                )}
              </FieldSet>
            )
          })}
        </FieldGroup>
      </FieldSet>
      {validation && mappings.length > 0 && (
        <p role="status" className="text-sm text-muted-foreground">
          {validation}
        </p>
      )}
      <Button
        className="h-auto min-h-8 w-fit whitespace-normal"
        disabled={busy || !!validation}
        onClick={() => onSave(mappings)}
      >
        {busy
          ? "Zuordnung wird gespeichert …"
          : `${mappings.length === 1 ? "1 Konto" : `${mappings.length} Konten`} zuordnen und Einrichtung abschließen`}
      </Button>
    </FieldGroup>
  )
}
