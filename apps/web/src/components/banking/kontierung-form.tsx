"use client"

import { useEffect, useRef, useState } from "react"
import { ChevronDownIcon, LightbulbIcon } from "lucide-react"
import { BookkeepingDrawer, BookkeepingSelect } from "@/components/bookkeeping/bookkeeping-shared"
import { useBookkeepingResource } from "@/components/bookkeeping/use-bookkeeping-resource"
import { TaxCatalogState, TaxDetails } from "@/components/taxes/tax-details"
import { useTaxCaseCatalog } from "@/components/taxes/use-tax-case-catalog"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSeparator, FieldSet } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"
import { validBankDetail, validKontierungDraft, validKontierungPreview, type BankSuggestion, type BankTransactionDetail, type KontierungDraft, type KontierungPayload, type KontierungPreview } from "@/lib/bank-transactions"
import { BookkeepingApiError, BookkeepingUiError, bookkeepingError, bookkeepingId, bookkeepingRequest, currentBookkeepingOwner, type BookkeepingOwner } from "@/lib/bookkeeping-api"
import { formatMoney, isIsoDate, minorInput, parseMinor } from "@/lib/invoices"
import { inputTaxDeductionLabels, isPurchaseWithoutVat, purchaseWithoutVatLabel, sameTaxFields, supportsPurchaseWithoutVat, taxRateStatusLabels, taxRecord, type InputTaxDeduction, type TaxRateStatus } from "@/lib/tax-model"
import { allocationAvailable, assertCommand, clearCommand, commandStorageKey, confirmKontierung, freeze, readCommand, requestSignal, storeCommand, useBankCommand } from "./transaction-commands"

type FormValues = {
  coaId: string; counterCoaId: string; amount: string; bookingDate: string; taxDate: string; documentId: string; notes: string;
  postingKind: "manual" | "payment"; taxCategory: string; taxSubcase: string; taxRateStatus: TaxRateStatus; taxRate: string;
  deduction: InputTaxDeduction; deductionPercent: string; deductionBasis: string; deductionReason: string; taxContext: string;
}
type Checked = { serial: string; payload: KontierungPayload; preview: KontierungPreview }
type Pending = { payload: KontierungPayload; draft: KontierungDraft; source: BankTransactionDetail; bank_effect: number; expected_fingerprint: string; idempotency_key: string }
type SavedResult = { id: string; bank_id: string; saved: true; replayed: boolean }
const unresolved = "Der Auftrag ist noch nicht bestätigt und kann schon gespeichert sein. Prüfe den gespeicherten Stand oder setze denselben Auftrag unverändert fort."
function validPending(value: unknown, bankId: string): value is Pending {
  return taxRecord(value) && taxRecord(value.payload) && value.payload.bank_id === bankId &&
    typeof value.payload.amount_eur === "string" && validKontierungDraft(value.draft) && validBankDetail(value.source, bankId) &&
    Number.isSafeInteger(value.bank_effect) && bookkeepingId(value.idempotency_key) && typeof value.expected_fingerprint === "string" && /^[a-f0-9]{64}$/i.test(value.expected_fingerprint)
}
function initialForm(row: BankTransactionDetail): FormValues {
  return {
    coaId: row.amount > 0 ? row.bank_coa_id ?? "" : "", counterCoaId: row.amount < 0 ? row.bank_coa_id ?? "" : "",
    amount: minorInput(Math.abs(row.remainder)), bookingDate: row.booking_date, taxDate: "", documentId: "", notes: "",
    postingKind: "manual", taxCategory: "", taxSubcase: "", taxRateStatus: "unknown", taxRate: "",
    deduction: "unknown", deductionPercent: "", deductionBasis: "", deductionReason: "", taxContext: "{}",
  }
}
function numeric(value: string, label: string): number {
  if (!/^\d+(?:[.,]\d{1,4})?$/.test(value)) throw new BookkeepingUiError(`${label}: Gib eine Zahl mit höchstens vier Nachkommastellen ein.`)
  const result = Number(value.replace(",", "."))
  if (!Number.isFinite(result)) throw new BookkeepingUiError(`${label}: Diese Zahl lässt sich nicht verarbeiten. Gib einen kleineren Wert ein.`)
  return result
}
function buildPayload(form: FormValues, row: BankTransactionDetail): KontierungPayload {
  let minor: bigint
  try { minor = parseMinor(form.amount) } catch { throw new BookkeepingUiError("Gib einen positiven Buchungsbetrag ein, zum Beispiel 42,00.") }
  if (minor <= BigInt(0) || minor > BigInt(Number.MAX_SAFE_INTEGER)) throw new BookkeepingUiError("Der Buchungsbetrag ist null, negativ oder zu groß. Korrigiere den Betrag.")
  if (!isIsoDate(form.bookingDate) || (form.taxDate && !isIsoDate(form.taxDate))) throw new BookkeepingUiError("Trage ein vollständiges Buchungsdatum ein und prüfe das Steuerdatum.")
  if (!bookkeepingId(form.coaId) || !bookkeepingId(form.counterCoaId) || form.coaId === form.counterCoaId) throw new BookkeepingUiError("Wähle zwei verschiedene Konten für Soll und Haben.")
  if ((row.amount > 0 ? form.coaId : form.counterCoaId) !== row.bank_coa_id) throw new BookkeepingUiError("Das Bankkonto gehört bei Zufluss ins Soll, bei Abfluss ins Haben.")
  if (form.documentId && !row.documents.some((doc) => doc.id === form.documentId)) throw new BookkeepingUiError("Dieser Beleg ist nicht mit der Kontobewegung verknüpft. Wähle einen anderen Beleg.")
  let context: unknown
  try { context = JSON.parse(form.taxContext) } catch { throw new BookkeepingUiError("Der Steuerkontext ist kein gültiges JSON. Trage nur die Pflichtangaben des Steuerfalls ein.") }
  if (!taxRecord(context)) throw new BookkeepingUiError("Der Steuerkontext muss ein JSON-Objekt sein, zum Beispiel {}.")
  return {
    bank_id: row.id, amount_eur: form.amount.trim().replace(",", "."), coa_id: form.coaId, counter_coa_id: form.counterCoaId,
    notes: form.notes, booking_date: form.bookingDate, tax_date: form.taxDate || null, document_id: form.documentId || null,
    posting_kind: form.postingKind, tax_category: form.taxCategory || null, tax_subcase: form.taxSubcase || null,
    tax_rate_status: form.taxRateStatus, tax_rate: form.taxRateStatus === "known" ? numeric(form.taxRate, "Steuersatz") : null,
    input_tax_deduction: form.deduction,
    input_tax_deduction_percent: form.deductionPercent === "" ? null : numeric(form.deductionPercent, "Vorsteueranteil"),
    input_tax_deduction_basis: form.deductionBasis === "" ? null : form.deductionBasis,
    input_tax_deduction_reason: form.deductionReason === "" ? null : form.deductionReason, tax_context: context,
  }
}

export function KontierungForm({ owner, row, suggestion, opener, onSaved, onClosed }: {
  owner: BookkeepingOwner; row: BankTransactionDetail; suggestion: BankSuggestion | null; opener: HTMLElement; onSaved: () => void; onClosed: () => void;
}) {
  const [form, setForm] = useState(() => initialForm(row))
  const [checked, setChecked] = useState<Checked | null>(null)
  const [pending, setPending] = useState<Pending | null>(null)
  const [storageReady, setStorageReady] = useState(false)
  const [revision, setRevision] = useState(0)
  const [replayAllowed, setReplayAllowed] = useState(false)
  const [moreTaxOpen, setMoreTaxOpen] = useState(false)
  const [moreTaxNeeded, setMoreTaxNeeded] = useState(false)
  const { busy, error, setError, run } = useBankCommand(owner)
  const previewRequest = useRef<AbortController | null>(null)
  const formVersion = useRef(0)
  const catalog = useTaxCaseCatalog(owner.userId, owner, revision)
  const accounts = useBookkeepingResource<Array<{ id: string; number: string; name: string }>>(owner, "/v1/skr?framework=04", revision)
  const key = commandStorageKey("kontierung", owner, row.id)
  const serial = JSON.stringify(form)
  const preview = checked?.serial === serial ? checked.preview : null
  const available = allocationAvailable(row)
  useEffect(() => {
    const controller = new AbortController()
    const signal = requestSignal(controller.signal)
    void currentBookkeepingOwner(owner.userId, owner, signal).then(() => {
      signal.throwIfAborted()
      setPending(readCommand(key, (value): value is Pending => validPending(value, row.id)))
      setStorageReady(true)
    }).catch((cause) => { if (!controller.signal.aborted) setError(bookkeepingError(cause)) })
    return () => { controller.abort(); previewRequest.current?.abort() }
  }, [owner, row.id, key, setError])

  function change(patch: Partial<FormValues>) {
    if (pending || !storageReady) return
    formVersion.current += 1
    previewRequest.current?.abort()
    setChecked(null); setError(null)
    setForm((before) => ({ ...before, ...patch }))
  }
  function applySuggestion() {
    if (!suggestion || suggestion.missing) return
    change({
      ...(row.amount > 0 ? { counterCoaId: suggestion.coa_id ?? "" } : { coaId: suggestion.coa_id ?? "" }),
      taxCategory: suggestion.tax_category ?? "", taxSubcase: suggestion.tax_subcase ?? "",
      taxRateStatus: suggestion.tax_rate_status ?? "unknown", taxRate: suggestion.tax_rate == null ? "" : String(suggestion.tax_rate),
      deduction: suggestion.input_tax_deduction ?? "unknown", deductionPercent: suggestion.input_tax_deduction_percent == null ? "" : String(suggestion.input_tax_deduction_percent),
      deductionBasis: suggestion.input_tax_deduction_basis ?? "", deductionReason: suggestion.input_tax_deduction_reason ?? "",
      taxContext: JSON.stringify(suggestion.tax_context ?? {}, null, 2),
    })
  }
  function checkPreview() {
    if (busy || pending || !available || !storageReady) return
    const version = formVersion.current
    const currentSerial = serial
    setChecked(null)
    run(async (signal) => {
      const payload = freeze(structuredClone(buildPayload(form, row)))
      const controller = new AbortController()
      previewRequest.current = controller
      try {
        const value = await bookkeepingRequest<unknown>(owner, "/v1/bookings/kontierung-preview", requestSignal(AbortSignal.any([signal, controller.signal])), "POST", payload)
        signal.throwIfAborted()
        if (version !== formVersion.current || controller.signal.aborted) return
        if (!validKontierungPreview(value, row.id)) throw new BookkeepingUiError("Die Prüfung kam unvollständig zurück. Prüfe die Wirkung erneut.")
        if (value.can_save && isPurchaseWithoutVat({ ...payload, tax_amount: 0 }) && (!value.draft || !isPurchaseWithoutVat(value.draft)
          || !sameTaxFields({ ...payload, tax_model_version: value.draft.tax_model_version, tax_rule_version: value.draft.tax_rule_version }, value.draft)
          || value.effect.tax_components_expected)) throw new BookkeepingUiError("Die Prüfung bestätigt den Einkauf ohne Umsatzsteuer nicht. Prüfe die Steuerangaben und starte die Prüfung neu.")
        setChecked(freeze({ serial: currentSerial, payload, preview: value }))
        if (!value.can_save) setError("Speichern ist gesperrt. Behebe die Blocker unter „Geprüfte Wirkung“ und prüfe erneut.")
      } catch (cause) { if (!controller.signal.aborted && version === formVersion.current) throw cause }
      finally { if (previewRequest.current === controller) previewRequest.current = null }
    })
  }
  async function confirm(intent: Pending, signal: AbortSignal) {
    assertCommand(key, intent)
    const result = await bookkeepingRequest<SavedResult | null>(owner, `/v1/bookings/kontierung/${encodeURIComponent(intent.idempotency_key)}`, requestSignal(signal))
    if (result === null) return false
    if (!result || result.saved !== true || !bookkeepingId(result.id) || result.bank_id !== row.id || typeof result.replayed !== "boolean") throw new BookkeepingUiError("Der gespeicherte Auftrag lässt sich nicht bestätigen. Speichere ihn nicht erneut.")
    await confirmKontierung(owner, row.id, result.id, intent.draft, intent.source, intent.bank_effect, signal)
    signal.throwIfAborted()
    clearCommand(key, intent); setPending(null)
    toast.add({ title: "Entwurf gespeichert", description: "Festgeschrieben wird er erst mit der Periodensperre.", type: "success", timeout: 6000 })
    onSaved()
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
    // A fresh read timeout also recovers when the POST timed out after commit.
    if (!await confirm(intent, signal)) {
      // Only an explicit rejection of the first write is a non-write proof.
      // A transport failure or a replay never unlocks a fresh command.
      if (firstAttempt && failure instanceof BookkeepingApiError && failure.status === 409 && ["kontierung_changed", "kontierung_blocked"].includes(failure.code)) {
        signal.throwIfAborted()
        clearCommand(key, intent); setPending(null); setChecked(null); setReplayAllowed(false)
        throw new BookkeepingUiError("Nicht gespeichert, weil sich der geprüfte Stand geändert hat. Prüfe die Wirkung erneut.")
      }
      setReplayAllowed(true)
      throw new BookkeepingUiError(`${failure ? `${bookkeepingError(failure)} ` : ""}${unresolved}`)
    }
  }
  function saveDraft() {
    if (!checked || checked.serial !== serial || !checked.preview.can_save || !checked.preview.draft || pending || !available || !storageReady) return
    const submitted = checked
    run(async (signal) => {
      await currentBookkeepingOwner(owner.userId, owner, requestSignal(signal))
      signal.throwIfAborted()
      const existing = readCommand(key, (value): value is Pending => validPending(value, row.id))
      if (existing) { setPending(existing); if (!await confirm(existing, signal)) throw new BookkeepingUiError(unresolved); return }
      const intent = freeze(structuredClone({ payload: submitted.payload, draft: submitted.preview.draft!, source: row, bank_effect: submitted.preview.effect.bank_effect, expected_fingerprint: submitted.preview.fingerprint, idempotency_key: crypto.randomUUID() }))
      setPending(intent); setReplayAllowed(false)
      storeCommand(key, intent)
      await send(intent, signal, true)
    })
  }
  function recover(replay: boolean) {
    if (!pending) return
    const intent = pending
    run(async (signal) => {
      setReplayAllowed(false)
      if (await confirm(intent, signal)) return
      if (replay) await send(intent, signal)
      else { setReplayAllowed(true); throw new BookkeepingUiError(unresolved) }
    })
  }
  const selectedCase = catalog.data?.cases.find((item) => item.id === form.taxCategory)
  const purchaseWithoutVatAvailable = supportsPurchaseWithoutVat(selectedCase) && form.postingKind === "manual" && (!form.taxSubcase || form.taxSubcase === "ordinary")
  const purchaseWithoutVatSelected = isPurchaseWithoutVat({ tax_category: form.taxCategory, tax_subcase: form.taxSubcase || null,
    tax_rate_status: form.taxRateStatus, tax_rate: form.taxRateStatus === "known" ? form.taxRate : null,
    input_tax_deduction: form.deduction, posting_kind: form.postingKind, tax_amount: 0 })
  const requiredFields = [...new Set([...(selectedCase?.required_fields ?? []), ...(selectedCase?.subcases.find((item) => item.id === form.taxSubcase)?.required_fields ?? [])])]
  const disabled = busy || !!pending || !storageReady
  const accountOptions = [{ value: "", label: accounts.loading ? "Konten werden geladen" : "Konto wählen" }, ...(accounts.data ?? []).map((account) => ({ value: account.id, label: `${account.number} ${account.name}` }))]
  const moreTaxFilled = !!(form.taxDate || form.deductionPercent || form.deductionBasis || form.deductionReason || !["", "{}"].includes(form.taxContext.replace(/\s/g, "")))
  const moreTaxRequired = moreTaxFilled || requiredFields.length > 0
  // Open the section once it holds values or the case requires context; the user may close it again.
  if (moreTaxNeeded !== moreTaxRequired) { setMoreTaxNeeded(moreTaxRequired); if (moreTaxRequired) setMoreTaxOpen(true) }
  const suggestedAccount = suggestion?.coa_id ? accounts.data?.find((account) => account.id === suggestion.coa_id) : undefined
  return <BookkeepingDrawer title={pending ? "Kontierungsauftrag prüfen" : "Neuen Vorgang kontieren"} description="Wirkung schreibfrei prüfen, dann als Entwurf speichern. Festgeschrieben wird erst mit der Periodensperre." opener={opener} onClosed={onClosed} busy={busy} dirty={!!pending}
    footer={pending ? <><Button variant="outline" className="h-auto min-h-8 whitespace-normal" disabled={busy} onClick={() => recover(false)}>Gespeicherten Stand prüfen</Button><Button className="h-auto min-h-8 whitespace-normal" disabled={busy || !replayAllowed} onClick={() => recover(true)}>Denselben Auftrag fortsetzen</Button></>
      : <><Button variant="outline" disabled={disabled || !available || !catalog.data || !!accounts.error} onClick={checkPreview}>{busy ? "Prüft …" : "Wirkung prüfen"}</Button><Button disabled={disabled || !available || !preview?.can_save} onClick={saveDraft}>Als Entwurf speichern</Button></>}>
    {error && <Alert variant="destructive"><AlertTitle>{pending ? "Auftrag noch ungeklärt" : "Kontierung nicht bestätigt"}</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
    {pending ? <>
      <Alert role="status"><AlertTitle>Offener Auftrag aus dieser Sitzung</AlertTitle><AlertDescription><p>Prüfe zuerst den gespeicherten Stand. Schließen verwirft den Auftrag nicht.</p><p className="break-all text-xs">Auftrag: {pending.idempotency_key}</p></AlertDescription></Alert>
      <dl className="grid min-w-0 grid-cols-2 gap-3 text-sm sm:grid-cols-3">
        <div><dt className="text-muted-foreground">Betrag</dt><dd className="tabular-nums">{formatMoney(pending.draft.amount, pending.draft.currency)}</dd></div>
        <div><dt className="text-muted-foreground">Steuer</dt><dd className="tabular-nums">{formatMoney(pending.draft.tax_amount, pending.draft.currency)}</dd></div>
        <div><dt className="text-muted-foreground">Buchungsdatum</dt><dd>{pending.draft.booking_date}</dd></div>
        {pending.draft.notes && <div className="col-span-full min-w-0"><dt className="text-muted-foreground">Buchungstext</dt><dd className="whitespace-pre-wrap break-words">{pending.draft.notes}</dd></div>}
      </dl>
      <TaxDetails value={pending.draft} catalog={catalog.data} />
    </> : <>
      <TaxCatalogState resource={catalog} onRetry={() => setRevision((value) => value + 1)} />
      {accounts.error && <Alert variant="destructive"><AlertTitle>Konten nicht geladen</AlertTitle><AlertDescription>{accounts.error}<Button variant="outline" onClick={() => setRevision((value) => value + 1)}>Erneut laden</Button></AlertDescription></Alert>}
      {!available && <Alert role="status"><AlertTitle>Kein Bankrest verfügbar</AlertTitle><AlertDescription>Diese Kontobewegung hat keinen Rest in unterstützter Währung. Offene Aufträge kannst du weiter prüfen.</AlertDescription></Alert>}
      {suggestion && !suggestion.missing && <Item variant="outline" size="sm">
        <ItemMedia variant="icon"><LightbulbIcon /></ItemMedia>
        <ItemContent className="min-w-0"><ItemTitle>Vorschlag aus deiner Historie</ItemTitle>
          <ItemDescription className="break-words">{suggestedAccount ? `Gegenkonto ${suggestedAccount.number} ${suggestedAccount.name}. ` : ""}Füllt Gegenkonto und Steuerangaben vor. Prüfe sie vor dem Speichern.</ItemDescription></ItemContent>
        <ItemActions><Button variant="outline" size="sm" disabled={disabled} onClick={applySuggestion}>Vorschlag übernehmen</Button></ItemActions>
      </Item>}
      <FieldGroup>
        <FieldSet className="min-w-0">
          <FieldLegend>Konten und Betrag</FieldLegend>
          <FieldGroup className="grid gap-4 sm:grid-cols-2">
            <Field><FieldLabel>Sollkonto</FieldLabel><BookkeepingSelect label="Sollkonto" value={form.coaId} disabled={disabled || accounts.loading || !!accounts.error} options={accountOptions} onChange={(coaId) => change({ coaId })} /><FieldDescription>{row.amount > 0 ? "Zufluss: Bankkonto im Soll." : "Konto des Geschäftsvorfalls."}</FieldDescription></Field>
            <Field><FieldLabel>Habenkonto</FieldLabel><BookkeepingSelect label="Habenkonto" value={form.counterCoaId} disabled={disabled || accounts.loading || !!accounts.error} options={accountOptions} onChange={(counterCoaId) => change({ counterCoaId })} /><FieldDescription>{row.amount < 0 ? "Abfluss: Bankkonto im Haben." : "Konto des Geschäftsvorfalls."}</FieldDescription></Field>
            <Field><FieldLabel htmlFor="kontierung-amount">Buchungsbetrag (EUR)</FieldLabel><Input id="kontierung-amount" disabled={disabled} inputMode="decimal" value={form.amount} onChange={(event) => change({ amount: event.target.value })} /><FieldDescription>Bei Steuerpflicht netto. Verfügbarer Bankrest: {formatMoney(row.remainder, row.currency)}.</FieldDescription></Field>
            <Field><FieldLabel>Buchungsart</FieldLabel><BookkeepingSelect label="Buchungsart" value={form.postingKind} disabled={disabled} options={[{ value: "manual", label: "Manueller Vorgang" }, { value: "payment", label: "Reine Zahlung zwischen Bestandskonten" }]} onChange={(value) => change({ postingKind: value as FormValues["postingKind"] })} /><FieldDescription>Bei reiner Zahlung Steuersatz und Vorsteuerabzug auf „Nicht anwendbar“ setzen.</FieldDescription></Field>
            <Field><FieldLabel htmlFor="kontierung-booking-date">Buchungsdatum</FieldLabel><Input id="kontierung-booking-date" type="date" disabled={disabled} value={form.bookingDate} onChange={(event) => change({ bookingDate: event.target.value })} /></Field>
          </FieldGroup>
        </FieldSet>
        <FieldSeparator />
        <FieldSet className="min-w-0">
          <FieldLegend>Steuer</FieldLegend>
          <FieldGroup className="grid gap-4 sm:grid-cols-2">
            <Field><FieldLabel>Steuerfall</FieldLabel><BookkeepingSelect label="Steuerfall" disabled={disabled || !catalog.data} value={form.taxCategory} options={[{ value: "", label: "Kein bestätigter Steuerfall" }, ...(catalog.data?.cases ?? []).map((item) => ({ value: item.id, label: item.label }))]} onChange={(taxCategory) => change({ taxCategory, taxSubcase: "" })} /></Field>
            <Field><FieldLabel>Unterfall</FieldLabel><BookkeepingSelect label="Unterfall" disabled={disabled || !selectedCase} value={form.taxSubcase} options={[{ value: "", label: "Kein Unterfall" }, ...(selectedCase?.subcases ?? []).map((item) => ({ value: item.id, label: item.label }))]} onChange={(taxSubcase) => change({ taxSubcase })} /></Field>
            {purchaseWithoutVatAvailable && <Field className="sm:col-span-2"><FieldLabel>Einkauf ohne Umsatzsteuer</FieldLabel><Button variant="outline" className="h-auto min-h-8 w-fit max-w-full whitespace-normal" disabled={disabled} aria-pressed={purchaseWithoutVatSelected} onClick={() => change({ taxRateStatus: "not-applicable", taxRate: "", deduction: "not-deductible", deductionPercent: "", deductionBasis: "", deductionReason: "" })}>{purchaseWithoutVatLabel}</Button><FieldDescription>Nur wenn der Beleg keine Umsatzsteuer ausweist. Mit ausgewiesener Umsatzsteuer den Steuersatz erfassen, auch ohne Vorsteuerabzug. Nicht für Reverse Charge oder Kursdifferenzen.</FieldDescription></Field>}
            {purchaseWithoutVatSelected && <Alert role="status" className="sm:col-span-2"><AlertTitle>{purchaseWithoutVatLabel}</AlertTitle><AlertDescription>Steuer 0, kein Vorsteuerabzug. Gib den vollen Aufwand als Buchungsbetrag ein. DATEV-Export ist dafür nicht unterstützt.</AlertDescription></Alert>}
            <Field><FieldLabel>Satzstatus</FieldLabel><BookkeepingSelect label="Satzstatus" disabled={disabled} value={form.taxRateStatus} options={Object.entries(taxRateStatusLabels).map(([value, label]) => ({ value, label }))} onChange={(value) => change({ taxRateStatus: value as TaxRateStatus })} /><FieldDescription>0 % ist ein bekannter Satz, nicht „Nicht anwendbar“.</FieldDescription></Field>
            <Field><FieldLabel htmlFor="kontierung-rate">Steuersatz (%)</FieldLabel><Input id="kontierung-rate" inputMode="decimal" disabled={disabled || form.taxRateStatus !== "known"} value={form.taxRate} onChange={(event) => change({ taxRate: event.target.value })} /><FieldDescription>{selectedCase ? `Laut Katalog: ${selectedCase.allowed_rates.join(", ") || "kein bekannter Satz"}` : "Wähle zuerst den Steuerfall."}</FieldDescription></Field>
            <Field><FieldLabel>Vorsteuerabzug</FieldLabel><BookkeepingSelect label="Vorsteuerabzug" value={form.deduction} disabled={disabled} options={Object.entries(inputTaxDeductionLabels).map(([value, label]) => ({ value, label }))} onChange={(value) => change({ deduction: value as InputTaxDeduction })} /></Field>
          </FieldGroup>
          <Collapsible open={moreTaxOpen} onOpenChange={setMoreTaxOpen} className="flex min-w-0 flex-col gap-4">
            <CollapsibleTrigger render={<Button variant="ghost" className="-mx-2.5 h-auto min-h-8 w-fit max-w-full justify-start whitespace-normal" />}>
              <ChevronDownIcon data-icon="inline-start" className={moreTaxOpen ? "rotate-180 transition-transform" : "transition-transform"} />
              Weitere Steuerangaben
              {requiredFields.length > 0 ? <Badge variant="outline">Pflichtangaben</Badge> : moreTaxFilled && <Badge variant="secondary">Ausgefüllt</Badge>}
            </CollapsibleTrigger>
            <CollapsibleContent>
              <FieldGroup className="grid gap-4 sm:grid-cols-2">
                <Field><FieldLabel htmlFor="kontierung-tax-date">Steuerdatum</FieldLabel><Input id="kontierung-tax-date" type="date" disabled={disabled} value={form.taxDate} onChange={(event) => change({ taxDate: event.target.value })} /><FieldDescription>Leer, wenn es dem Buchungsdatum entspricht.</FieldDescription></Field>
                <Field><FieldLabel htmlFor="kontierung-deduction-percent">Bestätigter Vorsteueranteil (%)</FieldLabel><Input id="kontierung-deduction-percent" disabled={disabled} inputMode="decimal" value={form.deductionPercent} onChange={(event) => change({ deductionPercent: event.target.value })} /><FieldDescription>Bei Aufteilung den belegten Anteil. Leer bleibt unbestätigt.</FieldDescription></Field>
                <Field><FieldLabel htmlFor="kontierung-deduction-basis">Grundlage des Vorsteueranteils</FieldLabel><Input id="kontierung-deduction-basis" disabled={disabled} value={form.deductionBasis} onChange={(event) => change({ deductionBasis: event.target.value })} /></Field>
                <Field><FieldLabel htmlFor="kontierung-deduction-reason">Begründung des Vorsteuerabzugs</FieldLabel><Input id="kontierung-deduction-reason" disabled={disabled} value={form.deductionReason} onChange={(event) => change({ deductionReason: event.target.value })} /></Field>
                <Field className="sm:col-span-2"><FieldLabel htmlFor="kontierung-context">Steuerkontext (JSON)</FieldLabel><Textarea id="kontierung-context" className="font-mono" disabled={disabled} value={form.taxContext} onChange={(event) => change({ taxContext: event.target.value })} /><FieldDescription>{requiredFields.length ? `Pflichtangaben für diesen Fall: ${requiredFields.join(", ")}.` : "Für diesen Fall keine Pflichtangaben."}</FieldDescription></Field>
              </FieldGroup>
            </CollapsibleContent>
          </Collapsible>
        </FieldSet>
        <FieldSeparator />
        <FieldSet className="min-w-0">
          <FieldLegend>Beleg und Buchungstext</FieldLegend>
          <FieldGroup>
            <Field><FieldLabel>Originalbeleg</FieldLabel><BookkeepingSelect label="Originalbeleg" value={form.documentId} disabled={disabled} options={[{ value: "", label: "Kein Beleg ausgewählt" }, ...row.documents.map((doc) => ({ value: doc.id, label: `${doc.number || "Ohne Nummer"}, ${doc.filename}` }))]} onChange={(documentId) => change({ documentId })} /><FieldDescription>Zur Wahl stehen die Belege dieser Kontobewegung. Den Originalnachweis prüft die Festschreibung.</FieldDescription></Field>
            <Field><FieldLabel htmlFor="kontierung-notes">Buchungstext</FieldLabel><Textarea id="kontierung-notes" disabled={disabled} value={form.notes} onChange={(event) => change({ notes: event.target.value })} /></Field>
          </FieldGroup>
        </FieldSet>
      </FieldGroup>
      {preview && <>
        <Card size="sm" className="shrink-0">
          <CardHeader><CardTitle>Geprüfte Wirkung</CardTitle><CardAction>{preview.can_save ? <Badge variant="secondary">Speicherbar</Badge> : <Badge variant="destructive">Gesperrt</Badge>}</CardAction></CardHeader>
          <CardContent>
            <dl className="grid min-w-0 grid-cols-2 gap-3 sm:grid-cols-3">
              <div><dt className="text-muted-foreground">Betrag</dt><dd className="tabular-nums">{formatMoney(preview.effect.amount, preview.effect.currency)}</dd></div>
              <div><dt className="text-muted-foreground">Steuer</dt><dd className="tabular-nums">{formatMoney(preview.effect.tax_amount, preview.effect.currency)}</dd></div>
              <div><dt className="text-muted-foreground">Bankwirkung</dt><dd className="tabular-nums">{formatMoney(preview.effect.bank_effect, preview.effect.currency)}</dd></div>
              <div className="col-span-2 min-w-0 sm:col-span-1"><dt className="text-muted-foreground">Soll</dt><dd className="break-words">{preview.accounts.debit ? `${preview.accounts.debit.number} ${preview.accounts.debit.name}` : "Nicht bestätigt"}</dd></div>
              <div className="col-span-2 min-w-0 sm:col-span-1"><dt className="text-muted-foreground">Haben</dt><dd className="break-words">{preview.accounts.credit ? `${preview.accounts.credit.number} ${preview.accounts.credit.name}` : "Nicht bestätigt"}</dd></div>
            </dl>
          </CardContent>
        </Card>
        {preview.blocking_issues.length > 0 && <Alert variant="destructive"><AlertTitle>Vor dem Speichern beheben</AlertTitle><AlertDescription>
          <ul className="flex list-disc flex-col gap-1 pl-4">{preview.blocking_issues.map((issue, index) => <li key={`block:${index}`}>{issue.message}</li>)}</ul>
          <p className="mt-2 break-all text-xs text-muted-foreground">Prüfcodes: {preview.blocking_issues.map((issue) => issue.code).join(", ")}</p>
        </AlertDescription></Alert>}
        {preview.warning_issues.length > 0 && <Alert role="status"><AlertTitle>Hinweise</AlertTitle><AlertDescription>
          <ul className="flex list-disc flex-col gap-1 pl-4">{preview.warning_issues.map((issue, index) => <li key={`warning:${index}`}>{issue.message}</li>)}</ul>
          <p className="mt-2 break-all text-xs">Prüfcodes: {preview.warning_issues.map((issue) => issue.code).join(", ")}</p>
        </AlertDescription></Alert>}
        <TaxDetails value={preview.draft ?? preview.tax} catalog={catalog.data} />
      </>}
    </>}
  </BookkeepingDrawer>
}
