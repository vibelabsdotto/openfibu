"use client"

import { useEffect, useState } from "react"
import { AccountField } from "@/components/bookkeeping/account-field"
import { BookkeepingDrawer } from "@/components/bookkeeping/bookkeeping-shared"
import { RelatedLink } from "@/components/bookkeeping/related-hints"
import { useBookkeepingResource } from "@/components/bookkeeping/use-bookkeeping-resource"
import { SphereSelect } from "@/components/nonprofit/sphere-field"
import { TaxCatalogState } from "@/components/taxes/tax-details"
import { useTaxCaseCatalog } from "@/components/taxes/use-tax-case-catalog"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from "@/components/ui/combobox"
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSeparator, FieldSet } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { rationalePayload } from "@/lib/bank-transactions"
import { shortReceiptNumber } from "@/lib/booking-labels"
import { BookkeepingApiError, bookkeepingError, bookkeepingRequest, BookkeepingUiError, type BookkeepingAccount, type BookkeepingOwner } from "@/lib/bookkeeping-api"
import { bulkPayload, type BulkForm, type BulkPreview } from "@/lib/bulk-kontierung"
import { documentError } from "@/lib/document-api"
import { documentDate, documentTitle, hasDocumentOriginal, type DocumentRecord } from "@/lib/documents"
import { formatDate, formatMinor } from "@/lib/format"
import { documentsQuery } from "@/lib/queries"
import { useResourceQuery } from "@/lib/resources"
import { useCompanyVat } from "@/lib/use-company-vat"
import { RationaleField } from "./kontierung-form"
import { deriveTax, emptyTaxInput, isPaymentPair, issueText, KontierungTaxFields, taxInputFromFields } from "./kontierung-tax-fields"
import { requestSignal, useBankCommand } from "./transaction-commands"

const PREVIEW_DELAY = 500
type Result = { key: string; nonce: number; preview: BulkPreview } | { key: string; nonce: number; error: string }

/** The same account, tax facts and, if wanted, receipt for several bank transactions: one request, all or none. */
export function BulkKontierungDrawer({ owner, bankIds, opener, onSaved, onClosed }: { owner: BookkeepingOwner; bankIds: string[]; opener: HTMLElement; onSaved: () => void; onClosed: () => void }) {
  const [form, setForm] = useState<BulkForm>({ ...emptyTaxInput, accountId: "", documentId: "", notes: "", rationale: "", sphere: "", taxDay: "booking_date" })
  const [result, setResult] = useState<Result | null>(null)
  const [nonce, setNonce] = useState(0)
  const [revision, setRevision] = useState(0)
  // Set while the answer to a write is missing. The same key is then asked, never a new one.
  const [open, setOpen] = useState<{ key: string; body: object } | null>(null)
  const [saved, setSaved] = useState(false)
  const { busy, error, setError, run } = useBankCommand(owner)
  const catalog = useTaxCaseCatalog(owner.userId, owner, revision)
  const { smallBusiness, vat } = useCompanyVat()
  const accounts = useBookkeepingResource<BookkeepingAccount[]>(owner, "/v1/skr?framework=04", revision)
  const receipts = useResourceQuery(documentsQuery(owner), documentError)
  const documents = (receipts.data?.documents ?? []).filter((doc) => doc.kind === "document" && !doc.archived && hasDocumentOriginal(doc))
  const account = accounts.data?.find((item) => item.id === form.accountId)
  // Every bank account of the framework behaves the same here.
  const postingKind = account && isPaymentPair("1800", account.number) ? "payment" as const : "manual" as const
  const tax = deriveTax({ ...form, taxDate: form.taxDay === "booking_date" ? "2000-01-01" : form.taxDate }, catalog.data, postingKind)
  const missing = [!account && "Konto", form.taxDay === "same" && !form.taxDate && postingKind === "manual" && "Steuerdatum", ...tax.missing].filter((value, index, all): value is string => !!value && all.indexOf(value) === index)
  const key = missing.length || open || saved ? null : JSON.stringify(bulkPayload(bankIds, form, tax.fields, postingKind))
  useEffect(() => {
    if (!key) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void bookkeepingRequest<BulkPreview>(owner, "/v1/bookings/kontierung/bulk-preview", requestSignal(controller.signal, 60000), "POST", JSON.parse(key) as object)
        .then((preview) => { if (!controller.signal.aborted) setResult(preview?.count === (JSON.parse(key) as { bank_ids: string[] }).bank_ids.length && Array.isArray(preview.items) ? { key, nonce, preview } : { key, nonce, error: "Die Vorschau kam unvollständig zurück. Lade sie neu." }) })
        .catch((cause) => { if (!controller.signal.aborted) setResult({ key, nonce, error: bookkeepingError(cause) }) })
    }, PREVIEW_DELAY)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [key, nonce, owner])
  const fresh = key && result?.key === key && result.nonce === nonce ? result : null
  const loading = !!key && !fresh
  const preview = result && "preview" in result && (key || open) ? result.preview : null
  const current = fresh && "preview" in fresh ? fresh.preview : null

  function change(patch: Partial<BulkForm>) {
    if (busy || open) return
    setError(null)
    // § 15 Abs. 2 Satz 1 Nr. 1, § 19 Abs. 1 UStG: no input tax for a small business. A default, still editable.
    const sale = smallBusiness && patch.taxCategory === "small-business-sale" ? vat?.defaults?.sale : undefined
    setForm((before) => ({ ...before, ...patch, ...(smallBusiness && patch.taxCategory && patch.taxCategory !== "small-business-sale" ? { deduction: "not-deductible" as const } : {}), ...(sale ? { ...taxInputFromFields(sale, catalog.data), taxDate: before.taxDate } : {}) }))
  }
  async function stored(id: string, signal: AbortSignal) {
    const answer = await bookkeepingRequest<{ count: number; saved: true } | null>(owner, `/v1/bookings/kontierung/bulk/${id}`, requestSignal(signal))
    return answer?.saved === true && answer.count === bankIds.length
  }
  function done() {
    setSaved(true); setOpen(null)
    toast.add({ title: bankIds.length === 1 ? "1 Umsatz als Entwurf gebucht" : `${bankIds.length} Umsätze als Entwurf gebucht`, type: "success" })
    onSaved()
  }
  function send(command: { key: string; body: object }) {
    run(async (signal) => {
      setOpen(command)
      try {
        await bookkeepingRequest<unknown>(owner, "/v1/bookings/kontierung/bulk", requestSignal(signal, 90000), "POST", command.body)
      } catch (cause) {
        signal.throwIfAborted()
        // A refusal below 500 wrote nothing. Everything else is looked up under its key.
        if (cause instanceof BookkeepingApiError && cause.status < 500) { setOpen(null); setNonce((value) => value + 1); throw cause }
        if (!await stored(command.key, signal)) throw new BookkeepingUiError("Noch nicht bestätigt. Setze denselben Auftrag fort, dann wird nichts doppelt gebucht.")
      }
      signal.throwIfAborted()
      done()
    })
  }
  function save() {
    if (!current?.can_save || !key) return
    const id = crypto.randomUUID()
    send({ key: id, body: { ...(JSON.parse(key) as object), ...rationalePayload(form.rationale), ...(form.sphere ? { sphere: form.sphere } : {}), expected_fingerprint: current.fingerprint, idempotency_key: id } })
  }
  const disabled = busy || !!open
  const count = bankIds.length === 1 ? "1 Umsatz" : `${bankIds.length} Umsätze`
  const affected = (ids: string[]) => ids.length === bankIds.length ? "" : ids.length === 1 ? " (1 Umsatz)" : ` (${ids.length} Umsätze)`
  return <BookkeepingDrawer title={`${count} kontieren`} description="Mehrere Umsätze gleich kontieren." opener={opener} onClosed={onClosed} busy={busy} closed={saved} dirty={!!form.accountId || !!open}
    discardText={open ? "Der Auftrag kann schon gespeichert sein. Prüfe danach die Umsätze, bevor du sie noch einmal buchst." : "Deine Eingaben gehen verloren. Es wurde nichts gebucht."}
    footer={open && !busy ? <Button onClick={() => send(open)}>Denselben Auftrag fortsetzen</Button> : <Button disabled={disabled || !current?.can_save} onClick={save}>{busy && <Spinner data-icon="inline-start" aria-hidden />}{busy ? "Speichert …" : `${count} als Entwurf buchen`}</Button>}>
    <p className="text-sm text-muted-foreground">Alle bekommen dasselbe Konto und dieselben Steuerangaben. Gebucht wird je Umsatz der offene Rest, entweder alle oder keiner.</p>
    {error && <Alert variant="destructive"><AlertTitle>{open ? "Noch nicht bestätigt" : "Nicht gebucht"}</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
    <TaxCatalogState resource={catalog} onRetry={() => setRevision((value) => value + 1)} />
    {accounts.error && <Alert variant="destructive"><AlertTitle>Konten nicht geladen</AlertTitle><AlertDescription>{accounts.error}<Button variant="outline" onClick={() => setRevision((value) => value + 1)}>Erneut laden</Button></AlertDescription></Alert>}
    <FieldGroup>
      <AccountField label="Konto" description="Das Konto neben der Bank, etwa Werbekosten. Soll und Haben ergeben sich aus dem Umsatz." accounts={accounts.data ?? []} value={form.accountId} disabled={disabled || accounts.loading} onChange={(accountId) => change({ accountId })} />
      <FieldSeparator />
      <KontierungTaxFields value={form} derived={tax} catalog={catalog.data} postingKind={postingKind} disabled={disabled} onChange={change}
        taxDateField={<Field className="@md/field-group:col-span-2"><FieldLabel id="bulk-tax-day">Steuerdatum</FieldLabel>
          <ToggleGroup aria-labelledby="bulk-tax-day" variant="outline" className="flex-wrap" disabled={disabled} value={[form.taxDay]} onValueChange={(next: string[]) => { if (next[0] === "booking_date" || next[0] === "same") change({ taxDay: next[0] }) }}>
            <ToggleGroupItem value="booking_date" className="h-auto min-h-8 whitespace-normal px-3 text-muted-foreground aria-pressed:text-foreground">Tag des Umsatzes</ToggleGroupItem>
            <ToggleGroupItem value="same" className="h-auto min-h-8 whitespace-normal px-3 text-muted-foreground aria-pressed:text-foreground">Ein Datum für alle</ToggleGroupItem>
          </ToggleGroup>
          {form.taxDay === "same" && <Input type="date" aria-label="Steuerdatum für alle" className="sm:max-w-xs" disabled={disabled} value={form.taxDate} onChange={(event) => change({ taxDate: event.target.value })} />}
          <FieldDescription>Maßgebend ist der Tag der Leistung. Weicht er vom Tag des Umsatzes ab, wähle ein Datum für alle.</FieldDescription></Field>} />
      <FieldSeparator />
      <FieldSet className="min-w-0"><FieldLegend>Beleg und Texte</FieldLegend><FieldGroup>
        <Field><FieldLabel htmlFor="bulk-document">Gemeinsamer Beleg (optional)</FieldLabel>
          <Combobox items={documents} value={documents.find((doc) => doc.id === form.documentId) ?? null} disabled={disabled || receipts.loading || !!receipts.error} onValueChange={(doc) => change({ documentId: doc?.id ?? "" })}
            itemToStringValue={(doc) => doc.id} itemToStringLabel={(doc) => `${shortReceiptNumber(doc.number)} ${documentTitle(doc)}`} isItemEqualToValue={(a, b) => a.id === b.id}
            filter={(doc, query) => `${doc.number} ${doc.filename} ${doc.info} ${doc.counterparty} ${doc.date} ${documentDate(doc.date)}`.toLocaleLowerCase("de-DE").includes(query.trim().toLocaleLowerCase("de-DE"))}>
            <ComboboxInput id="bulk-document" placeholder="Nummer, Datei oder Beschreibung" disabled={disabled} showClear />
            <ComboboxContent><ComboboxEmpty>Kein Beleg gefunden.</ComboboxEmpty><ComboboxList>{(doc: DocumentRecord) => <ComboboxItem key={doc.id} value={doc}><span className="flex min-w-0 flex-col"><span className="truncate">{documentTitle(doc)}</span><span className="text-xs text-muted-foreground">Beleg {shortReceiptNumber(doc.number)}, {documentDate(doc.date)}</span></span></ComboboxItem>}</ComboboxList></ComboboxContent>
          </Combobox>
          <FieldDescription>{receipts.error ?? "Etwa die Monatsrechnung zu allen Abbuchungen. Neue Belege lädst du unter Belege hoch."}</FieldDescription></Field>
        <Field><FieldLabel htmlFor="bulk-notes">Buchungstext</FieldLabel><Textarea id="bulk-notes" rows={2} disabled={disabled} value={form.notes} onChange={(event) => change({ notes: event.target.value })} /><FieldDescription>Gilt für alle, etwa „Anzeigen September“.</FieldDescription></Field>
        <SphereSelect owner={owner} value={form.sphere} disabled={disabled} onChange={(sphere) => change({ sphere })} />
        <RationaleField id="bulk-rationale" value={form.rationale} disabled={disabled} onChange={(rationale) => change({ rationale })} />
      </FieldGroup></FieldSet>
    </FieldGroup>
    {fresh && "error" in fresh && <Alert variant="destructive"><AlertTitle>Vorschau nicht geladen</AlertTitle><AlertDescription>{fresh.error}<Button variant="outline" className="w-fit" onClick={() => setNonce((value) => value + 1)}>Erneut laden</Button></AlertDescription></Alert>}
    {missing.length > 0 && !open && <p role="status" className="text-sm text-muted-foreground">Für die Vorschau fehlt noch: {missing.join(", ")}.</p>}
    {loading && !preview && <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner aria-hidden />Vorschau wird geladen …</p>}
    {preview && <>
      <Card size="sm" className="shrink-0" aria-busy={loading}>
        <CardHeader><CardTitle>Vorschau</CardTitle><CardAction>{loading ? <Badge variant="outline"><Spinner data-icon="inline-start" aria-hidden />Wird aktualisiert</Badge> : preview.can_save ? <Badge variant="secondary">Bereit zum Buchen</Badge> : <Badge variant="destructive">Gesperrt</Badge>}</CardAction></CardHeader>
        <CardContent className={loading ? "flex flex-col gap-4 opacity-60" : "flex flex-col gap-4"}>
          <dl className="grid min-w-0 grid-cols-2 gap-3 sm:grid-cols-4">
            <div><dt className="text-muted-foreground">Summe</dt><dd className="text-lg font-semibold tabular-nums">{formatMinor(preview.total, preview.currency)}</dd></div>
            <div><dt className="text-muted-foreground">Umsätze</dt><dd className="tabular-nums">{preview.count}</dd></div>
            <div><dt className="text-muted-foreground">Netto</dt><dd className="tabular-nums">{formatMinor(preview.net, preview.currency)}</dd></div>
            <div><dt className="text-muted-foreground">Steuer</dt><dd className="tabular-nums">{formatMinor(preview.tax, preview.currency)}</dd></div>
          </dl>
          <ul aria-label="Umsätze dieser Buchung" className="flex max-h-72 flex-col divide-y overflow-y-auto rounded-lg border">{preview.items.map((item) => <li key={item.bank_id} className="flex min-w-0 items-baseline justify-between gap-3 px-3 py-2 text-sm">
            <span className="flex min-w-0 flex-col"><span className="truncate">{item.counterparty || item.notes || "Umsatz"}</span><span className="text-xs text-muted-foreground tabular-nums">{formatDate(item.booking_date)}</span></span>
            <span className={item.can_save ? "shrink-0 tabular-nums" : "shrink-0 text-destructive tabular-nums"}>{formatMinor(Math.sign(item.bank_amount) * item.gross, item.currency)}</span>
          </li>)}</ul>
        </CardContent>
      </Card>
      {preview.blocking_issues.length > 0 && <Alert variant="destructive"><AlertTitle>Vor dem Buchen beheben</AlertTitle><AlertDescription><ul className="flex list-disc flex-col gap-1 pl-4">{preview.blocking_issues.map((issue, index) => <li key={index}>{issueText(issue.message)}{affected(issue.bank_ids)}</li>)}</ul></AlertDescription></Alert>}
      {preview.warning_issues.length > 0 && <Alert role="status"><AlertTitle>Hinweise</AlertTitle><AlertDescription><ul className="flex list-disc flex-col gap-1 pl-4">{preview.warning_issues.map((issue, index) => <li key={index}>{issue.code === "booking_evidence_required" ? "Ohne Beleg bleibt die Buchung ein Entwurf." : issueText(issue.message)}{affected(issue.bank_ids)}{issue.related && <RelatedLink owner={owner} related={issue.related} />}</li>)}</ul></AlertDescription></Alert>}
    </>}
  </BookkeepingDrawer>
}
