"use client"

import { useEffect, useState } from "react"
import { ChevronDownIcon, LightbulbIcon, RefreshCwIcon } from "lucide-react"
import { AccountField } from "@/components/bookkeeping/account-field"
import { BookkeepingDrawer, BookkeepingSelect } from "@/components/bookkeeping/bookkeeping-shared"
import { RelatedHints } from "@/components/bookkeeping/related-hints"
import { useBookkeepingResource } from "@/components/bookkeeping/use-bookkeeping-resource"
import { SphereSelect } from "@/components/nonprofit/sphere-field"
import { TaxCaseSummary, TaxCatalogState } from "@/components/taxes/tax-details"
import { useTaxCaseCatalog } from "@/components/taxes/use-tax-case-catalog"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSeparator, FieldSet } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"
import { draftAhead } from "@/lib/ahead"
import { RATIONALE_MAX, rationalePayload, validBankDetail, validKontierungDraft, validKontierungPreview, validRationale, type BankSuggestion, type BankTransactionDetail, type KontierungDraft, type KontierungPayload, type KontierungPreview } from "@/lib/bank-transactions"
import { BookkeepingApiError, BookkeepingUiError, bookkeepingError, bookkeepingId, bookkeepingRequest, currentBookkeepingOwner, type BookkeepingOwner } from "@/lib/bookkeeping-api"
import { parseNumber } from "@/lib/company-setup"
import type { Sphere } from "@/lib/nonprofit"
import { formatDate } from "@/lib/format"
import { formatMoney, isIsoDate, minorInput, parseMinor } from "@/lib/invoices"
import { isPurchaseWithoutVat, sameTaxFields, taxRecord } from "@/lib/tax-model"
import { useCompanyVat } from "@/lib/use-company-vat"
import { deriveTax, emptyTaxInput, isPaymentPair, issueText, KontierungTaxFields, taxInputFromFields, type DerivedTax, type TaxInput } from "./kontierung-tax-fields"
import { allocationAvailable, assertCommand, clearCommand, commandStorageKey, confirmKontierung, freeze, readCommand, requestSignal, storeCommand, useBankCommand } from "./transaction-commands"

type PostingKind = "manual" | "payment"
type FormValues = TaxInput & { coaId: string; counterCoaId: string; amount: string; bookingDate: string; documentId: string; notes: string; rationale: string; sphere: Sphere | ""; postingKind: PostingKind }
type Account = { id: string; number: string; name: string }
type PreviewResult = { key: string; nonce: number; payload: KontierungPayload; preview: KontierungPreview } | { key: string; nonce: number; error: string }
type Pending = { payload: KontierungPayload; draft: KontierungDraft; source: BankTransactionDetail; bank_effect: number; expected_fingerprint: string; idempotency_key: string }
type SavedResult = { id: string; bank_id: string; saved: true; replayed: boolean }
const PREVIEW_DELAY = 500
const unresolved = "Der Auftrag ist noch nicht bestätigt und kann schon gespeichert sein. Prüfe den gespeicherten Stand oder setze denselben Auftrag unverändert fort."
// Server texts that only describe internal steps get a plain user sentence.
const issueOverrides: Record<string, string> = { booking_evidence_required: "Ohne Beleg bleibt die Buchung ein Entwurf." }
function validPending(value: unknown, bankId: string): value is Pending {
  return taxRecord(value) && taxRecord(value.payload) && value.payload.bank_id === bankId &&
    (typeof value.payload.gross_amount_eur === "string" || typeof value.payload.amount_eur === "string") && validRationale(value.payload.rationale) && validKontierungDraft(value.draft) && validBankDetail(value.source, bankId) &&
    Number.isSafeInteger(value.bank_effect) && bookkeepingId(value.idempotency_key) && typeof value.expected_fingerprint === "string" && /^[a-f0-9]{64}$/i.test(value.expected_fingerprint)
}
function initialForm(row: BankTransactionDetail): FormValues {
  return {
    ...emptyTaxInput,
    coaId: row.amount > 0 ? row.bank_coa_id ?? "" : "", counterCoaId: row.amount < 0 ? row.bank_coa_id ?? "" : "",
    amount: minorInput(Math.abs(row.remainder)).replace(/(,\d{2})0{1,2}$/, "$1"), bookingDate: row.booking_date, documentId: "", notes: "", rationale: "", sphere: "", postingKind: "manual",
  }
}
type Prepared = { payload: KontierungPayload } | { missing: string[] } | { error: string }
/** Builds the exact preview/save payload, or names what is still missing. */
function prepare(form: FormValues, row: BankTransactionDetail, tax: DerivedTax, postingKind: PostingKind, accountsReady: boolean): Prepared {
  const missing = [
    !form.coaId && "Sollkonto", !form.counterCoaId && "Habenkonto", !form.amount.trim() && "Betrag", !form.bookingDate && "Buchungsdatum",
  ].filter((value): value is string => !!value)
  if (form.coaId && form.counterCoaId && !accountsReady) missing.push("Konten")
  let minor: bigint | null = null
  // "1.000" is one thousand, as in every other amount field.
  const amount = String(parseNumber(form.amount) ?? "")
  if (form.amount.trim()) {
    try { minor = parseMinor(amount) } catch { return { error: "Gib einen positiven Betrag ein, zum Beispiel 42,00." } }
    if (minor <= BigInt(0) || minor > BigInt(Number.MAX_SAFE_INTEGER)) return { error: "Der Betrag ist null, negativ oder zu groß. Korrigiere den Betrag." }
  }
  if (form.bookingDate && !isIsoDate(form.bookingDate)) return { error: "Trage ein vollständiges Buchungsdatum ein." }
  if (form.coaId && form.counterCoaId) {
    if (!bookkeepingId(form.coaId) || !bookkeepingId(form.counterCoaId) || form.coaId === form.counterCoaId) return { error: "Wähle zwei verschiedene Konten für Soll und Haben." }
    if ((row.amount > 0 ? form.coaId : form.counterCoaId) !== row.bank_coa_id) return { error: "Das Bankkonto gehört bei Zufluss ins Soll, bei Abfluss ins Haben." }
  }
  if (form.documentId && !row.documents.some((doc) => doc.id === form.documentId)) return { error: "Dieser Beleg gehört nicht zu diesem Umsatz. Wähle einen anderen Beleg." }
  missing.push(...tax.missing)
  if (missing.length) return { missing }
  return {
    payload: {
      bank_id: row.id, gross_amount_eur: amount, coa_id: form.coaId, counter_coa_id: form.counterCoaId,
      notes: form.notes, booking_date: form.bookingDate, tax_date: tax.taxDate, document_id: form.documentId || null, posting_kind: postingKind,
      ...tax.fields,
    },
  }
}
/** Returns a reason when the server answer cannot back a save. */
function previewProblem(value: unknown, payload: KontierungPayload, bankId: string): string | null {
  if (!validKontierungPreview(value, bankId)) return "Die Vorschau kam unvollständig zurück. Lade sie neu."
  if (value.can_save && isPurchaseWithoutVat({ ...payload, tax_amount: 0 }) && (!value.draft || !isPurchaseWithoutVat(value.draft)
    || !sameTaxFields({ ...payload, tax_model_version: value.draft.tax_model_version, tax_rule_version: value.draft.tax_rule_version }, value.draft)
    || value.effect.tax_components_expected)) return "Der Server bestätigt den Einkauf ohne Umsatzsteuer nicht. Prüfe die Steuerangaben."
  return null
}
const accountText = (account: { number: string; name: string } | null) => account ? `${account.number} ${account.name}` : "Nicht bestätigt"

export function KontierungForm({ owner, row, suggestion, opener, onSaved, onClosed }: {
  owner: BookkeepingOwner; row: BankTransactionDetail; suggestion: BankSuggestion | null; opener: HTMLElement; onSaved: () => void; onClosed: () => void;
}) {
  const [form, setForm] = useState(() => initialForm(row))
  const [result, setResult] = useState<PreviewResult | null>(null)
  const [previewNonce, setPreviewNonce] = useState(0)
  const [stored, setPending] = useState<Pending | null>(null)
  const [storageReady, setStorageReady] = useState(false)
  const [revision, setRevision] = useState(0)
  const [replayAllowed, setReplayAllowed] = useState(false)
  const { busy, error, setError, run, aside } = useBankCommand(owner)
  // The form keeps its look while it steps aside; only an unsettled write turns it into a check.
  const pending = aside ? null : stored
  const catalog = useTaxCaseCatalog(owner.userId, owner, revision)
  const { smallBusiness, vat } = useCompanyVat()
  const accounts = useBookkeepingResource<Account[]>(owner, "/v1/skr?framework=04", revision)
  const key = commandStorageKey("kontierung", owner, row.id)
  const available = allocationAvailable(row)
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

  // Posting kind follows the account pair (server rule paymentPair); only unknown account numbers ask.
  const accountById = (id: string) => accounts.data?.find((account) => account.id === id)
  const debit = accountById(form.coaId)
  const credit = accountById(form.counterCoaId)
  const kindKnown = !!debit && !!credit
  const askKind = !!form.coaId && !!form.counterCoaId && !kindKnown && !!accounts.data
  const postingKind: PostingKind = kindKnown ? (isPaymentPair(debit.number, credit.number) ? "payment" : "manual") : form.postingKind
  const tax = deriveTax(form, catalog.data, postingKind)
  const prepared = prepare(form, row, tax, postingKind, !!accounts.data)
  const previewKey = "payload" in prepared && available && storageReady && !pending ? JSON.stringify(prepared.payload) : null

  // Debounced automatic preview; cleanup drops stale requests and answers.
  useEffect(() => {
    if (!previewKey) return
    const payload = freeze(JSON.parse(previewKey) as KontierungPayload)
    const nonce = previewNonce
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void bookkeepingRequest<unknown>(owner, "/v1/bookings/kontierung-preview", requestSignal(controller.signal), "POST", payload).then((value) => {
        if (controller.signal.aborted) return
        const problem = previewProblem(value, payload, row.id)
        setResult(problem ? { key: previewKey, nonce, error: problem } : { key: previewKey, nonce, payload, preview: freeze(value as KontierungPreview) })
      }).catch((cause) => {
        if (!controller.signal.aborted) setResult({ key: previewKey, nonce, error: bookkeepingError(cause) })
      })
    }, PREVIEW_DELAY)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [previewKey, previewNonce, owner, row.id])
  const fresh = previewKey && result?.key === previewKey && result.nonce === previewNonce ? result : null
  const previewLoading = !!previewKey && !fresh
  // While a newer preview loads, the last answer stays visible but cannot be saved.
  const shown = previewKey && result && "preview" in result ? result : null
  const current = fresh && "preview" in fresh ? fresh : null

  /** § 15 Abs. 2 Satz 1 Nr. 1, § 19 Abs. 1 UStG: no input tax for a small business. A default, still editable. */
  function smallBusinessTax(patch: Partial<FormValues>): Partial<FormValues> {
    if (!smallBusiness || !patch.taxCategory) return {}
    if (patch.taxCategory !== "small-business-sale") return { deduction: "not-deductible" }
    const sale = vat?.defaults?.sale
    return sale ? { ...taxInputFromFields(sale, catalog.data), taxDate: patch.taxDate ?? form.taxDate } : {}
  }
  function change(patch: Partial<FormValues>) {
    if (pending || !storageReady) return
    setError(null)
    setForm((before) => ({ ...before, ...patch, ...smallBusinessTax(patch) }))
  }
  function applySuggestion() {
    if (!suggestion || suggestion.missing) return
    const kind = suggestion.posting_kind === "payment" || suggestion.posting_kind === "manual" ? suggestion.posting_kind : form.postingKind
    change({
      ...(row.amount > 0 ? { counterCoaId: suggestion.coa_id ?? "" } : { coaId: suggestion.coa_id ?? "" }),
      ...taxInputFromFields(suggestion, catalog.data), taxDate: form.taxDate, postingKind: kind,
    })
  }
  async function confirm(intent: Pending, signal: AbortSignal) {
    assertCommand(key, intent)
    const saved = await bookkeepingRequest<SavedResult | null>(owner, `/v1/bookings/kontierung/${encodeURIComponent(intent.idempotency_key)}`, requestSignal(signal))
    if (saved === null) return false
    if (!saved || saved.saved !== true || !bookkeepingId(saved.id) || saved.bank_id !== row.id || typeof saved.replayed !== "boolean") throw new BookkeepingUiError("Der gespeicherte Auftrag lässt sich nicht bestätigen. Speichere ihn nicht erneut.")
    await confirmKontierung(owner, row.id, saved.id, intent.draft, intent.source, intent.bank_effect, intent.payload.rationale ?? "", signal)
    signal.throwIfAborted()
    clearCommand(key, intent); setPending(null)
    toast.add({ title: "Als Entwurf gespeichert", type: "success", timeout: 4000 })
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
        clearCommand(key, intent); setPending(null); setReplayAllowed(false); setPreviewNonce((value) => value + 1)
        throw new BookkeepingUiError("Nicht gespeichert, weil sich der Stand geändert hat. Die Vorschau wird neu geladen. Prüfe sie und speichere erneut.")
      }
      setReplayAllowed(true)
      throw new BookkeepingUiError(`${failure ? `${bookkeepingError(failure)} ` : ""}${unresolved}`)
    }
  }
  function saveDraft() {
    if (!current || !current.preview.can_save || !current.preview.draft || pending || !available || !storageReady) return
    const submitted = current
    run(async (signal) => {
      await currentBookkeepingOwner(owner.userId, owner, requestSignal(signal))
      signal.throwIfAborted()
      const existing = readCommand(key, (value): value is Pending => validPending(value, row.id))
      if (existing) { setPending(existing); if (!await confirm(existing, signal)) throw new BookkeepingUiError(unresolved); return }
      // Die Herleitung ändert die Vorschau nicht; sie geht erst mit dem Speichern mit und gehört zum Wiederholungsschlüssel.
      const intent = freeze(structuredClone({ payload: { ...submitted.payload, ...rationalePayload(form.rationale), ...(form.sphere ? { sphere: form.sphere } : {}) }, draft: submitted.preview.draft!, source: row, bank_effect: submitted.preview.effect.bank_effect, expected_fingerprint: submitted.preview.fingerprint, idempotency_key: crypto.randomUUID() }))
      setPending(intent); setReplayAllowed(false)
      storeCommand(key, intent)
      await send(intent, signal, true)
    }, draftAhead(owner, row, submitted.preview))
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
  const disabled = busy || !!pending || !storageReady
  const accountsBlocked = disabled || accounts.loading || !!accounts.error
  const suggestedAccount = suggestion?.coa_id ? accountById(suggestion.coa_id) : undefined
  const canSave = !!current?.preview.can_save && !!current.preview.draft && !previewLoading
  const preview = (current ?? shown)?.preview ?? null
  const related = preview?.warning_issues.filter((issue) => issue.related)
  const plainWarnings = preview?.warning_issues.filter((issue) => !issue.related) ?? []
  const previewError = fresh && "error" in fresh ? fresh.error : null
  return <BookkeepingDrawer aside={aside} title={pending ? "Offenen Auftrag prüfen" : "Umsatz kontieren"} description={`${row.counterparty_name || "Umsatz"} · ${formatDate(row.booking_date)} · ${formatMoney(row.amount, row.currency)}`} opener={opener} onClosed={onClosed} busy={busy} dirty={!!pending}
    footer={pending ? <><Button variant="outline" className="h-auto min-h-8 whitespace-normal" disabled={busy} onClick={() => recover(false)}>Gespeicherten Stand prüfen</Button><Button className="h-auto min-h-8 whitespace-normal" disabled={busy || !replayAllowed} onClick={() => recover(true)}>Denselben Auftrag fortsetzen</Button></>
      : <Button disabled={disabled || !available || !canSave} onClick={saveDraft}>{busy && <Spinner data-icon="inline-start" aria-hidden />}{busy ? "Speichert …" : "Als Entwurf speichern"}</Button>}>
    {error && <Alert variant="destructive"><AlertTitle>{pending ? "Auftrag noch ungeklärt" : "Nicht gespeichert"}</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
    {pending ? <>
      <Alert role="status"><AlertTitle>Offener Auftrag aus dieser Sitzung</AlertTitle><AlertDescription>Prüfe zuerst den gespeicherten Stand. Schließen verwirft den Auftrag nicht.</AlertDescription></Alert>
      <dl className="grid min-w-0 grid-cols-2 gap-3 text-sm sm:grid-cols-3">
        <div><dt className="text-muted-foreground">{pending.draft.tax_amount ? "Netto" : "Betrag"}</dt><dd className="tabular-nums">{formatMoney(pending.draft.amount, pending.draft.currency)}</dd></div>
        <div><dt className="text-muted-foreground">Steuer</dt><dd className="tabular-nums">{formatMoney(pending.draft.tax_amount, pending.draft.currency)}</dd></div>
        <div><dt className="text-muted-foreground">Buchungsdatum</dt><dd>{formatDate(pending.draft.booking_date)}</dd></div>
        <div className="col-span-full min-w-0"><dt className="text-muted-foreground">Steuer</dt><dd><TaxCaseSummary value={pending.draft} catalog={catalog.data} /></dd></div>
        {pending.draft.notes && <div className="col-span-full min-w-0"><dt className="text-muted-foreground">Buchungstext</dt><dd className="whitespace-pre-wrap break-words">{pending.draft.notes}</dd></div>}
        {pending.payload.rationale && <div className="col-span-full min-w-0"><dt className="text-muted-foreground">Herleitung</dt><dd className="whitespace-pre-wrap break-words">{pending.payload.rationale}</dd></div>}
      </dl>
      <Collapsible className="flex min-w-0 flex-col gap-2">
        <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="-mx-2.5 w-fit text-muted-foreground" />}>Technische Angaben<ChevronDownIcon data-icon="inline-end" /></CollapsibleTrigger>
        <CollapsibleContent><p className="break-all text-xs text-muted-foreground">Auftrag {pending.idempotency_key}</p></CollapsibleContent>
      </Collapsible>
    </> : <>
      <TaxCatalogState resource={catalog} onRetry={() => setRevision((value) => value + 1)} />
      {accounts.error && <Alert variant="destructive"><AlertTitle>Konten nicht geladen</AlertTitle><AlertDescription>{accounts.error}<Button variant="outline" onClick={() => setRevision((value) => value + 1)}>Erneut laden</Button></AlertDescription></Alert>}
      {!available && <Alert role="status"><AlertTitle>Nichts mehr zu kontieren</AlertTitle><AlertDescription>Dieser Umsatz hat keinen offenen Rest in Euro.</AlertDescription></Alert>}
      {suggestion && !suggestion.missing && <Item variant="outline" size="sm">
        <ItemMedia variant="icon"><LightbulbIcon /></ItemMedia>
        <ItemContent className="min-w-0"><ItemTitle>Vorschlag aus deiner Historie</ItemTitle>
          <ItemDescription className="break-words">{suggestedAccount ? `Gegenkonto ${suggestedAccount.number} ${suggestedAccount.name}. ` : ""}Füllt Gegenkonto und Steuerangaben vor.</ItemDescription></ItemContent>
        <ItemActions><Button variant="outline" size="sm" disabled={disabled} onClick={applySuggestion}>Übernehmen</Button></ItemActions>
      </Item>}
      <FieldGroup>
        <FieldSet className="min-w-0">
          <FieldLegend>Konten und Betrag</FieldLegend>
          <FieldGroup className="grid grid-cols-1 gap-4 @md/field-group:grid-cols-2">
            <AccountField label="Sollkonto" description={row.amount > 0 ? "Zufluss: Bankkonto im Soll." : "Konto des Geschäftsvorfalls."} accounts={accounts.data ?? []} value={form.coaId} disabled={accountsBlocked} onChange={(coaId) => change({ coaId })} />
            <AccountField label="Habenkonto" description={row.amount < 0 ? "Abfluss: Bankkonto im Haben." : "Konto des Geschäftsvorfalls."} accounts={accounts.data ?? []} value={form.counterCoaId} disabled={accountsBlocked} onChange={(counterCoaId) => change({ counterCoaId })} />
            <Field><FieldLabel htmlFor="kontierung-amount">Betrag vom Umsatz (EUR)</FieldLabel><Input id="kontierung-amount" disabled={disabled} inputMode="decimal" value={form.amount} onChange={(event) => change({ amount: event.target.value })} /><FieldDescription>{postingKind === "payment" ? "" : "Brutto wie auf dem Konto, die Steuer wird herausgerechnet. "}Noch offen: {formatMoney(Math.abs(row.remainder), row.currency)}.</FieldDescription></Field>
            <Field><FieldLabel htmlFor="kontierung-booking-date">Buchungsdatum</FieldLabel><Input id="kontierung-booking-date" type="date" disabled={disabled} value={form.bookingDate} onChange={(event) => change({ bookingDate: event.target.value })} /></Field>
            {askKind && <Field className="@md/field-group:col-span-2"><FieldLabel>Buchungsart</FieldLabel><BookkeepingSelect label="Buchungsart" value={form.postingKind} disabled={disabled} options={[{ value: "manual", label: "Geschäftsvorfall mit Steuerangaben" }, { value: "payment", label: "Reine Zahlung ohne Steuer" }]} onChange={(value) => change({ postingKind: value as PostingKind })} /><FieldDescription>Reine Zahlung nur zwischen Bank und Geldtransit, Verbindlichkeit oder Personenkonto.</FieldDescription></Field>}
          </FieldGroup>
        </FieldSet>
        <FieldSeparator />
        <KontierungTaxFields value={form} derived={tax} catalog={catalog.data} postingKind={postingKind} disabled={disabled} onChange={change} />
        <FieldSeparator />
        <FieldSet className="min-w-0">
          <FieldLegend>Beleg und Texte</FieldLegend>
          <FieldGroup>
            <Field><FieldLabel>Beleg</FieldLabel><BookkeepingSelect label="Beleg" value={form.documentId} disabled={disabled || row.documents.length === 0} options={[{ value: "", label: row.documents.length ? "Kein Beleg ausgewählt" : "Kein Beleg zugeordnet" }, ...row.documents.map((doc) => ({ value: doc.id, label: `${doc.number || "Ohne Nummer"}, ${doc.filename}` }))]} onChange={(documentId) => change({ documentId })} />{row.documents.length > 0 && <FieldDescription>Zur Wahl stehen die Belege dieses Umsatzes.</FieldDescription>}</Field>
            <Field><FieldLabel htmlFor="kontierung-notes">Buchungstext</FieldLabel><Textarea id="kontierung-notes" rows={2} disabled={disabled} value={form.notes} onChange={(event) => change({ notes: event.target.value })} /><FieldDescription>Kurz und lesbar, etwa „Hosting September“. Steht im Journal.</FieldDescription></Field>
            <SphereSelect owner={owner} value={form.sphere} disabled={disabled} onChange={(sphere) => change({ sphere })} />
            <RationaleField id="kontierung-rationale" value={form.rationale} disabled={disabled} onChange={(rationale) => change({ rationale })} />
          </FieldGroup>
        </FieldSet>
      </FieldGroup>
      {available && ("missing" in prepared ? <p role="status" className="text-sm text-muted-foreground">Für die Vorschau fehlt noch: {prepared.missing.join(", ")}.</p>
        : "error" in prepared ? <p role="alert" className="text-sm text-destructive">{prepared.error}</p>
        : previewError ? <Alert variant="destructive"><AlertTitle>Vorschau nicht geladen</AlertTitle><AlertDescription>{previewError}<Button variant="outline" className="w-fit" onClick={() => setPreviewNonce((value) => value + 1)}>Erneut laden</Button></AlertDescription></Alert>
        : preview ? <>
          <Card size="sm" className="shrink-0" aria-busy={previewLoading}>
            <CardHeader><CardTitle>Vorschau</CardTitle><CardAction className="flex items-center gap-2">
              {previewLoading ? <Badge variant="outline"><Spinner data-icon="inline-start" aria-hidden />Wird aktualisiert</Badge> : preview.can_save ? <Badge variant="secondary">Bereit zum Speichern</Badge> : <Badge variant="destructive">Gesperrt</Badge>}
              <Button variant="ghost" size="icon-sm" aria-label="Vorschau neu laden" disabled={previewLoading || disabled} onClick={() => setPreviewNonce((value) => value + 1)}><RefreshCwIcon /></Button>
            </CardAction></CardHeader>
            <CardContent className={previewLoading ? "opacity-60" : undefined}>
              <dl className="grid min-w-0 grid-cols-2 gap-3 sm:grid-cols-3">
                <div><dt className="text-muted-foreground">{preview.effect.tax_amount ? "Netto" : "Betrag"}</dt><dd className="tabular-nums">{formatMoney(preview.effect.amount, preview.effect.currency)}</dd></div>
                <div><dt className="text-muted-foreground">Steuer</dt><dd className="tabular-nums">{formatMoney(preview.effect.tax_amount, preview.effect.currency)}</dd></div>
                <div><dt className="text-muted-foreground">Bankbetrag</dt><dd className="tabular-nums">{formatMoney(preview.effect.bank_effect, preview.effect.currency)}</dd></div>
                <div className="col-span-2 min-w-0 sm:col-span-1"><dt className="text-muted-foreground">Soll</dt><dd className="break-words">{accountText(preview.accounts.debit)}</dd></div>
                <div className="col-span-2 min-w-0 sm:col-span-1"><dt className="text-muted-foreground">Haben</dt><dd className="break-words">{accountText(preview.accounts.credit)}</dd></div>
              </dl>
            </CardContent>
          </Card>
          {preview.blocking_issues.length > 0 && <Alert variant="destructive"><AlertTitle>Vor dem Speichern beheben</AlertTitle><AlertDescription>
            <ul className="flex list-disc flex-col gap-1 pl-4">{preview.blocking_issues.map((issue, index) => <li key={`block:${index}`}>{issueOverrides[issue.code] ?? issueText(issue.message)}</li>)}</ul>
          </AlertDescription></Alert>}
          <RelatedHints owner={owner} issues={related} />
          {plainWarnings.length > 0 && <Alert role="status"><AlertTitle>Hinweise</AlertTitle><AlertDescription>
            <ul className="flex list-disc flex-col gap-1 pl-4">{plainWarnings.map((issue, index) => <li key={`warning:${index}`}>{issueOverrides[issue.code] ?? issueText(issue.message)}</li>)}</ul>
          </AlertDescription></Alert>}
        </>
        : <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner aria-hidden />Vorschau wird geladen …</p>)}
    </>}
  </BookkeepingDrawer>
}

/** Optionale Herleitung: Begründung, Kursrechnung, Rechtsgrundlage. Steht im Buchungsdetail, nicht in der Journalliste. */
export function RationaleField({ id, value, disabled, onChange }: { id: string; value: string; disabled?: boolean; onChange: (value: string) => void }) {
  const near = value.length > RATIONALE_MAX - 200
  return <Field>
    <FieldLabel htmlFor={id}>Herleitung (optional)</FieldLabel>
    <Textarea id={id} rows={3} maxLength={RATIONALE_MAX} disabled={disabled} value={value} onChange={(event) => onChange(event.target.value)} />
    <FieldDescription>Details wie Kursrechnung oder Begründung gehören hierher, der Buchungstext bleibt kurz.{near ? ` ${value.length} von ${RATIONALE_MAX} Zeichen.` : ""}</FieldDescription>
  </Field>
}
