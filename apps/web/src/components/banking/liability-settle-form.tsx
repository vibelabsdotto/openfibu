"use client"

import { useEffect, useState } from "react"
import { ChevronDownIcon, FileTextIcon, LightbulbIcon } from "lucide-react"
import { BookkeepingDrawer } from "@/components/bookkeeping/bookkeeping-shared"
import { useBookkeepingResource } from "@/components/bookkeeping/use-bookkeeping-resource"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Field, FieldContent, FieldDescription, FieldLabel, FieldSet, FieldLegend } from "@/components/ui/field"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { draftAhead } from "@/lib/ahead"
import {
  rationalePayload, validBankDetail, validKontierungDraft, validKontierungPreview, validLiability, validRationale,
  type BankCandidates, type BankSuggestion, type BankTransactionDetail, type KontierungDraft, type KontierungPreview, type LiabilitySettlement,
} from "@/lib/bank-transactions"
import { BookkeepingApiError, BookkeepingUiError, bookkeepingError, bookkeepingId, bookkeepingRequest, currentBookkeepingOwner, type BookkeepingOwner } from "@/lib/bookkeeping-api"
import { counterpartyLabel } from "@/lib/banking-display"
import { bookingText, shortReceiptNumber } from "@/lib/booking-labels"
import { formatDate } from "@/lib/format"
import { formatMoney } from "@/lib/invoices"
import { taxRecord } from "@/lib/tax-model"
import { RationaleField } from "./kontierung-form"
import { allocationAvailable, assertCommand, clearCommand, commandStorageKey, confirmKontierung, freeze, readCommand, requestSignal, storeCommand, useBankCommand } from "./transaction-commands"

/**
 * Offene Verbindlichkeit ausgleichen: derselbe Kontierungsweg wie „Neu
 * kontieren“ (Vorschau, Fingerprint, Wiederholungsschlüssel), nur dass der
 * Server Konten, Betrag und Steuer aus dem Beleg ableitet. Es entsteht genau
 * eine Zahlungsbuchung Verbindlichkeit an Bank mit demselben Beleg.
 */
type Payload = { bank_id: string; settles_document_id: string; rationale?: string }
type Pending = { payload: Payload; draft: KontierungDraft; source: BankTransactionDetail; bank_effect: number; expected_fingerprint: string; idempotency_key: string; label: string }
type SavedResult = { id: string; bank_id: string; saved: true; replayed: boolean }
const unresolved = "Der Ausgleich ist noch ungeklärt. Prüfe den gespeicherten Stand, bevor du etwas anderes buchst."

function validPending(value: unknown, bankId: string): value is Pending {
  return taxRecord(value) && taxRecord(value.payload) && value.payload.bank_id === bankId && bookkeepingId(value.payload.settles_document_id) && validRationale(value.payload.rationale) &&
    validKontierungDraft(value.draft) && validBankDetail(value.source, bankId) && Number.isSafeInteger(value.bank_effect) &&
    typeof value.expected_fingerprint === "string" && /^[a-f0-9]{64}$/.test(value.expected_fingerprint) &&
    bookkeepingId(value.idempotency_key) && typeof value.label === "string"
}

export function liabilityLabel(item: Pick<LiabilitySettlement, "document_number">) {
  return item.document_number ? `Beleg ${shortReceiptNumber(item.document_number)}` : "Beleg ohne Nummer"
}

type Account = { id: string; number: string; name: string }

/**
 * `onSaved(rest)`: Bei einem Teilausgleich bleibt ein Rest offen; der Aufrufer
 * öffnet dann die Kontierung für den Rest. Konten für den Rest schlägt nur die
 * Historie vor, übernommen werden sie erst ausdrücklich im Kontierungsformular.
 */
export function LiabilitySettleForm({ owner, row, suggestion = null, opener, onSaved, onClosed }: {
  owner: BookkeepingOwner; row: BankTransactionDetail; suggestion?: BankSuggestion | null; opener: HTMLElement; onSaved: (rest?: { amount: number }) => void; onClosed: () => void;
}) {
  const [revision, setRevision] = useState(0)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [showAll, setShowAll] = useState(false)
  const [rationale, setRationale] = useState("")
  const [stored, setPending] = useState<Pending | null>(null)
  const [storageReady, setStorageReady] = useState(false)
  const [preview, setPreview] = useState<{ key: string; value: KontierungPreview | null; error: string | null } | null>(null)
  const { busy, error, setError, run, aside } = useBankCommand(owner)
  const pending = aside ? null : stored
  const key = commandStorageKey("settlement", owner, row.id)
  const available = allocationAvailable(row) && row.amount < 0
  const candidates = useBookkeepingResource<BankCandidates>(owner, storageReady && !pending ? `/v1/bookings/bank-transactions/${encodeURIComponent(row.id)}/candidates` : null, revision)
  const all = candidates.data?.bank_id === row.id && Array.isArray(candidates.data.liabilities) ? candidates.data.liabilities.filter(validLiability) : []
  const exact = all.filter((item) => item.matches_remainder)
  // Ohne exakten Betrag: Belege derselben Gegenpartei zuerst, sonst Serverreihenfolge.
  const party = counterpartyLabel(row).toLocaleLowerCase("de-DE").split(/[\s,/]+/).find((word) => word.length >= 4) ?? ""
  const sameParty = (item: LiabilitySettlement) => !!party && (item.document_info ?? "").toLocaleLowerCase("de-DE").includes(party)
  const others = all.filter((item) => !item.matches_remainder).sort((a, b) => Number(sameParty(b)) - Number(sameParty(a)))
  const listed = showAll || !exact.length ? [...exact, ...others] : exact
  const effectiveId = selectedId ?? (exact.length === 1 ? exact[0].document_id : null)
  const selected = all.find((item) => item.document_id === effectiveId) ?? null
  const rest = selected ? Math.abs(row.remainder) - selected.open_amount : 0
  const partial = !!selected && rest > 0
  const accounts = useBookkeepingResource<Account[]>(owner, partial && suggestion?.coa_id && !suggestion.missing ? "/v1/skr?framework=04" : null, 0)
  const suggestedAccount = suggestion?.coa_id ? accounts.data?.find((account) => account.id === suggestion.coa_id) : undefined
  const previewKey = selected && available && storageReady && !pending ? `${row.id}:${selected.document_id}:${selected.open_amount}:${revision}` : null

  useEffect(() => {
    const controller = new AbortController()
    const signal = requestSignal(controller.signal)
    void currentBookkeepingOwner(owner.userId, owner, signal).then(() => {
      signal.throwIfAborted()
      setPending(readCommand(key, (value): value is Pending => validPending(value, row.id)))
      setStorageReady(true)
    }).catch((cause) => { if (!controller.signal.aborted) setError(bookkeepingError(cause)) })
    return () => controller.abort()
  }, [owner, row.id, key, setError])

  // Schreibfreie Vorschau sobald ein Beleg gewählt ist.
  useEffect(() => {
    if (!previewKey || !selected) return
    const controller = new AbortController()
    const payload: Payload = { bank_id: row.id, settles_document_id: selected.document_id }
    void bookkeepingRequest<unknown>(owner, "/v1/bookings/kontierung-preview", requestSignal(controller.signal), "POST", payload).then((value) => {
      if (controller.signal.aborted) return
      const valid = validKontierungPreview(value, row.id) && value.draft?.document_id === selected.document_id && value.settlement?.document_id === selected.document_id
      setPreview(valid ? { key: previewKey, value: freeze(value), error: null } : { key: previewKey, value: null, error: "Die Vorschau kam unvollständig zurück. Lade sie neu." })
    }).catch((cause) => {
      if (!controller.signal.aborted) setPreview({ key: previewKey, value: null, error: bookkeepingError(cause) })
    })
    return () => controller.abort()
  }, [previewKey, selected, owner, row.id])
  const current = preview?.key === previewKey ? preview : null
  const previewLoading = !!previewKey && !current

  async function confirm(intent: Pending, signal: AbortSignal) {
    assertCommand(key, intent)
    const saved = await bookkeepingRequest<SavedResult | null>(owner, `/v1/bookings/kontierung/${encodeURIComponent(intent.idempotency_key)}`, requestSignal(signal))
    if (saved === null) return false
    if (!saved || saved.saved !== true || !bookkeepingId(saved.id) || saved.bank_id !== row.id || typeof saved.replayed !== "boolean") throw new BookkeepingUiError("Der gespeicherte Ausgleich lässt sich nicht bestätigen. Speichere ihn nicht erneut.")
    await confirmKontierung(owner, row.id, saved.id, intent.draft, intent.source, intent.bank_effect, intent.payload.rationale ?? "", signal)
    signal.throwIfAborted()
    clearCommand(key, intent); setPending(null)
    const left = Math.abs(intent.source.remainder) - Math.abs(intent.draft.amount)
    toast.add({ title: "Verbindlichkeit ausgeglichen", description: `${intent.label}: Zahlungsbuchung als Entwurf gespeichert.${left > 0 ? ` Rest ${formatMoney(left, intent.draft.currency)} jetzt kontieren.` : ""}`, type: "success", timeout: 5000 })
    onSaved(left > 0 ? { amount: left } : undefined)
    return true
  }
  async function send(intent: Pending, signal: AbortSignal, firstAttempt = false) {
    assertCommand(key, intent)
    let failure: unknown = null
    try {
      await bookkeepingRequest<unknown>(owner, "/v1/bookings/kontierung", requestSignal(signal, 60000), "POST", { ...intent.payload, expected_fingerprint: intent.expected_fingerprint, idempotency_key: intent.idempotency_key })
    } catch (cause) {
      signal.throwIfAborted()
      if (cause instanceof BookkeepingUiError) throw cause
      failure = cause
    }
    if (!await confirm(intent, signal)) {
      // Nur eine ausdrückliche Ablehnung des ersten Versuchs beweist, dass nichts gespeichert wurde.
      if (firstAttempt && failure instanceof BookkeepingApiError && failure.status === 409 && ["kontierung_changed", "kontierung_blocked"].includes(failure.code)) {
        signal.throwIfAborted()
        clearCommand(key, intent); setPending(null); setRevision((value) => value + 1)
        throw new BookkeepingUiError("Nicht gespeichert, weil sich der Stand geändert hat. Die offenen Verbindlichkeiten werden neu geladen.")
      }
      throw new BookkeepingUiError(`${failure ? `${bookkeepingError(failure)} ` : ""}${unresolved}`)
    }
  }
  function settle() {
    const value = current?.value
    if (!selected || !value?.can_save || !value.draft || pending || !available || !storageReady) return
    const label = liabilityLabel(selected)
    run(async (signal) => {
      await currentBookkeepingOwner(owner.userId, owner, requestSignal(signal))
      signal.throwIfAborted()
      const existing = readCommand(key, (item): item is Pending => validPending(item, row.id))
      if (existing) { setPending(existing); if (!await confirm(existing, signal)) throw new BookkeepingUiError(unresolved); return }
      // Herleitung nur im Speicher-Payload: Sie ändert die Vorschau nicht, zählt aber zur Wiederholung.
      const intent = freeze(structuredClone({ payload: { bank_id: row.id, settles_document_id: selected.document_id, ...rationalePayload(rationale) }, draft: value.draft!, source: row, bank_effect: value.effect.bank_effect, expected_fingerprint: value.fingerprint, idempotency_key: crypto.randomUUID(), label }))
      setPending(intent)
      storeCommand(key, intent)
      await send(intent, signal, true)
      // A rest leads straight into the next form, so that one waits for the confirmed state.
    }, partial ? undefined : draftAhead(owner, row, value))
  }
  function recover() {
    if (!pending) return
    const intent = pending
    run(async (signal) => {
      if (await confirm(intent, signal)) return
      await send(intent, signal)
    })
  }

  const value = current?.value ?? null
  const canSave = !!value?.can_save && !!value.draft && !previewLoading && !busy
  return <BookkeepingDrawer aside={aside} title={pending ? "Offenen Ausgleich prüfen" : "Offene Verbindlichkeit ausgleichen"} description={`${row.counterparty_name || "Umsatz"}, ${formatDate(row.booking_date)}, ${formatMoney(row.amount, row.currency)}`} opener={opener} onClosed={onClosed} busy={busy} dirty={!!pending}
    footer={pending ? <Button variant="outline" className="h-auto min-h-8 whitespace-normal" disabled={busy} onClick={recover}>Gespeicherten Stand prüfen</Button>
      : <Button disabled={!canSave || !available} className="h-auto min-h-8 whitespace-normal" onClick={settle}>{busy && <Spinner data-icon="inline-start" aria-hidden />}{busy ? "Speichert …" : partial ? "Ausgleichen, dann Rest kontieren" : "Verbindlichkeit ausgleichen"}</Button>}>
    {error && <Alert variant="destructive"><AlertTitle>{pending ? "Ausgleich noch ungeklärt" : "Nicht gespeichert"}</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
    {pending ? <>
      <Alert role="status"><AlertTitle>Offener Ausgleich aus dieser Sitzung</AlertTitle><AlertDescription>{unresolved} Schließen verwirft den Auftrag nicht.</AlertDescription></Alert>
      <dl className="grid min-w-0 grid-cols-2 gap-3 text-sm">
        <div className="min-w-0"><dt className="text-muted-foreground">Verbindlichkeit</dt><dd className="break-words">{pending.label}</dd></div>
        <div><dt className="text-muted-foreground">Betrag</dt><dd className="tabular-nums">{formatMoney(pending.draft.amount, pending.draft.currency)}</dd></div>
        {pending.payload.rationale && <div className="col-span-2 min-w-0"><dt className="text-muted-foreground">Herleitung</dt><dd className="whitespace-pre-wrap break-words">{pending.payload.rationale}</dd></div>}
      </dl>
    </> : <>
      {!available && <Alert role="status"><AlertTitle>Nichts mehr auszugleichen</AlertTitle><AlertDescription>Dieser Umsatz hat keinen offenen Rest als Zahlungsausgang in Euro.</AlertDescription></Alert>}
      {candidates.loading ? <Skeleton className="h-24 w-full" />
        : candidates.error ? <Alert variant="destructive"><AlertTitle>Offene Verbindlichkeiten nicht geladen</AlertTitle><AlertDescription>{candidates.error}<Button variant="outline" className="w-fit" onClick={() => { setSelectedId(null); setRevision((n) => n + 1) }}>Erneut laden</Button></AlertDescription></Alert>
          : !all.length ? <p className="text-sm text-muted-foreground">Keine offene Verbindlichkeit bis {formatMoney(Math.abs(row.remainder), row.currency)} gefunden. Erfasse die Eingangsrechnung als Beleg mit Buchung an 3300 oder kontiere den Umsatz neu.</p>
            : <FieldSet>
              <FieldLegend variant="label">Offene Verbindlichkeit</FieldLegend>
              <FieldDescription>{exact.length ? "Passt genau zum offenen Betrag dieses Umsatzes." : `Kein Beleg passt genau zu ${formatMoney(Math.abs(row.remainder), row.currency)}. Prüfe vorher, ob die Rechnung schon anders bezahlt wurde.`}</FieldDescription>
              <RadioGroup value={effectiveId ?? ""} onValueChange={(next) => { setSelectedId(String(next)); setError(null) }} disabled={busy || !available}>
                {listed.map((item) => <FieldLabel key={item.document_id} htmlFor={`liability-${item.document_id}`}>
                  <Field orientation="horizontal">
                    <RadioGroupItem value={item.document_id} id={`liability-${item.document_id}`} />
                    <FieldContent className="min-w-0">
                      <span className="flex flex-wrap items-center gap-2 font-medium">{liabilityLabel(item)}{item.matches_remainder && <Badge variant="secondary">Betrag passt</Badge>}</span>
                      <FieldDescription className="line-clamp-2 [overflow-wrap:anywhere]">{item.document_info || bookingText(item.entries[0]?.notes) || "Ohne Beschreibung"}</FieldDescription>
                      <FieldDescription className="tabular-nums">{formatDate(item.document_date)}, offen {formatMoney(item.open_amount, item.currency)} auf {item.account.number}</FieldDescription>
                    </FieldContent>
                  </Field>
                </FieldLabel>)}
              </RadioGroup>
              {exact.length > 0 && others.length > 0 && <Button variant="ghost" size="sm" className="w-fit" onClick={() => setShowAll((open) => !open)}>{showAll ? "Nur passende zeigen" : `Weitere offene Verbindlichkeiten (${others.length})`}</Button>}
            </FieldSet>}
      {selected && <Card size="sm" className="shrink-0">
        <CardHeader><CardTitle>Zahlungsbuchung</CardTitle></CardHeader>
        <CardContent className="flex flex-col gap-3">
          {previewLoading ? <Skeleton className="h-16 w-full" />
            : current?.error ? <Alert variant="destructive"><AlertTitle>Vorschau nicht geladen</AlertTitle><AlertDescription>{current.error}<Button variant="outline" className="w-fit" onClick={() => setRevision((n) => n + 1)}>Erneut laden</Button></AlertDescription></Alert>
              : value && <>
                <dl className="grid min-w-0 grid-cols-2 gap-3 text-sm">
                  <div className="min-w-0"><dt className="text-muted-foreground">Soll</dt><dd className="break-words">{value.accounts.debit ? `${value.accounts.debit.number} ${value.accounts.debit.name}` : "Nicht bestimmt"}</dd></div>
                  <div className="min-w-0"><dt className="text-muted-foreground">Haben</dt><dd className="break-words">{value.accounts.credit ? `${value.accounts.credit.number} ${value.accounts.credit.name}` : "Nicht bestimmt"}</dd></div>
                  <div><dt className="text-muted-foreground">Betrag</dt><dd className="tabular-nums">{formatMoney(value.effect.amount, value.effect.currency)}</dd></div>
                  <div><dt className="text-muted-foreground">Buchungsdatum</dt><dd>{value.draft ? formatDate(value.draft.booking_date) : "–"}</dd></div>
                  <div className="col-span-2 flex min-w-0 items-center gap-1.5"><FileTextIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden /><span className="break-words">{liabilityLabel(selected)} wird mit der Buchung verknüpft.</span></div>
                </dl>
                <p className="text-sm text-muted-foreground">Reine Zahlung ohne Steuer. Aufwand und Vorsteuer stehen schon in der Buchung zum Beleg. Die Zahlungsbuchung bleibt ein Entwurf bis zum Monatsabschluss.</p>
                {partial && <Alert role="status">
                  <AlertTitle className="tabular-nums">Teilausgleich: Rest {formatMoney(rest, row.currency)} bleibt offen</AlertTitle>
                  <AlertDescription>
                    <p>{liabilityLabel(selected)} deckt {formatMoney(selected.open_amount, selected.currency)} von {formatMoney(Math.abs(row.remainder), row.currency)}. Nach dem Speichern öffnet sich die Kontierung für den Rest.</p>
                    {suggestion && !suggestion.missing && suggestion.coa_id
                      ? <p className="flex items-start gap-1.5"><LightbulbIcon className="mt-0.5 size-4 shrink-0" aria-hidden />Vorschlag für den Rest: {suggestedAccount ? `${suggestedAccount.number} ${suggestedAccount.name}` : "Konto aus einer früheren Buchung"}{suggestion.tax_rate !== null ? `, ${suggestion.tax_rate} %` : ""}. Übernehmen kannst du ihn dort mit einem Klick.</p>
                      : <p>Für den Rest gibt es keinen Kontenvorschlag aus früheren Buchungen. Das Konto wählst du dort selbst.</p>}
                  </AlertDescription>
                </Alert>}
                {value.blocking_issues.length > 0 && <Alert variant="destructive"><AlertTitle>Ausgleich so nicht möglich</AlertTitle><AlertDescription><ul className="list-disc pl-4">{value.blocking_issues.map((issue) => <li key={issue.code}>{issue.message}</li>)}</ul></AlertDescription></Alert>}
              </>}
          <Collapsible className="flex min-w-0 flex-col gap-2">
            <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="-mx-2.5 w-fit text-muted-foreground" />}>Buchungen zum Beleg<ChevronDownIcon data-icon="inline-end" /></CollapsibleTrigger>
            <CollapsibleContent>
              <ul className="flex flex-col gap-1.5 text-sm">{selected.entries.map((entry) => <li key={entry.id} className="flex min-w-0 justify-between gap-3">
                <span className="min-w-0 truncate">{entry.debit_account_number ?? "?"} an {entry.credit_account_number ?? "?"}, {formatDate(entry.booking_date)}{entry.lifecycle === "draft" ? ", Entwurf" : ""}</span>
                <span className="shrink-0 tabular-nums">{formatMoney(entry.amount, selected.currency)}</span>
              </li>)}</ul>
            </CollapsibleContent>
          </Collapsible>
        </CardContent>
      </Card>}
      {selected && <RationaleField id="settle-rationale" value={rationale} disabled={busy || !available} onChange={(value) => { setRationale(value); setError(null) }} />}
    </>}
  </BookkeepingDrawer>
}
