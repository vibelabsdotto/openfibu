import { useId, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { deriveTax, emptyTaxInput, isPaymentPair, issueText, KontierungTaxFields, taxInputFromFields, type TaxInput } from "@/components/banking/kontierung-tax-fields"
import { RationaleField } from "@/components/banking/kontierung-form"
import { requestSignal, useBankCommand } from "@/components/banking/transaction-commands"
import { SphereSelect } from "@/components/nonprofit/sphere-field"
import { TaxCatalogState } from "@/components/taxes/tax-details"
import { useTaxCaseCatalog } from "@/components/taxes/use-tax-case-catalog"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSeparator, FieldSet } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { rationalePayload } from "@/lib/bank-transactions"
import { amountWire, findCreated, parseGross, splitGross, type BookingPayload } from "@/lib/booking-draft"
import { BookkeepingApiError, bookkeepingId, bookkeepingRequest, BookkeepingUiError, readJournal, validJournal, type BookkeepingAccount, type BookkeepingOwner, type JournalList } from "@/lib/bookkeeping-api"
import { aheadId, journalDraftAhead, linkAhead, type Ahead } from "@/lib/ahead"
import { bookkeepingQuery, journalEntryPath } from "@/lib/queries"
import { useCompanyForm } from "@/lib/company-form"
import { documentAmountInput, documentTitle, firstLine, type DocumentRecord } from "@/lib/documents"
import { formatMoney, isIsoDate } from "@/lib/invoices"
import type { Sphere } from "@/lib/nonprofit"
import { useCompanyVat } from "@/lib/use-company-vat"
import { AccountField } from "./account-field"
import { BookkeepingDrawer } from "./bookkeeping-shared"
import { useBookkeepingResource } from "./use-bookkeeping-resource"

type Kind = "expense" | "free"
type Payment = "open" | "self" | "bank" | "cash" | "other"
type Form = TaxInput & { kind: Kind; debitId: string; creditId: string; payment: Payment | ""; amount: string; bookingDate: string; notes: string; rationale: string; sphere: Sphere | "" }
type Attempt = { payload: BookingPayload; amount: bigint; tax: bigint | null; known: string[] }
export type CreatedBooking = { id: string; hint: string | null }

/** Accounts a purchase may debit under the server rule, without the income accounts 70xx and 71xx. */
const expenseAccount = /^(?:0\d{3}|1[01]\d{2}|[56]\d{3}|7[2-6]\d{2})$/
const bankAccount = /^18\d{2}$/
const paymentLabels: Record<Payment, string> = { open: "Noch offen", self: "Selbst ausgelegt", bank: "Bankkonto", cash: "Kasse", other: "Anderes Konto" }
const unresolved = "Die Buchung kann schon gespeichert sein. Prüfe den gespeicherten Stand, bevor du sie noch einmal anlegst."

function initialForm(receipt?: DocumentRecord): Form {
  const euro = !receipt?.currency || receipt.currency === "EUR"
  const amount = euro ? documentAmountInput(receipt) : ""
  const text = receipt ? [receipt.counterparty.trim(), firstLine(receipt.info)].filter(Boolean).join(", ") : ""
  return {
    ...emptyTaxInput, taxCategory: "domestic-purchase", kind: "expense", debitId: "", creditId: "", payment: "",
    amount: parseGross(amount) ? amount : "", bookingDate: receipt?.date ?? "", notes: text, rationale: "", sphere: "",
  }
}

function Toggle<T extends string>({ label, options, value, disabled, description, onChange }: { label: string; options: { value: T; label: string }[]; value: T | ""; disabled: boolean; description?: string; onChange: (value: T) => void }) {
  const id = useId()
  return <Field>
    <FieldLabel id={id}>{label}</FieldLabel>
    <ToggleGroup aria-labelledby={id} variant="outline" className="flex-wrap" disabled={disabled} value={value ? [value] : []} onValueChange={(next) => { if (next[0]) onChange(next[0] as T) }}>
      {options.map((option) => <ToggleGroupItem key={option.value} value={option.value} className="h-auto min-h-8 whitespace-normal px-3 text-muted-foreground aria-pressed:text-foreground">{option.label}</ToggleGroupItem>)}
    </ToggleGroup>
    {description && <FieldDescription>{description}</FieldDescription>}
  </Field>
}

/** A booking without a bank transaction, always saved as a draft: an expense
 * from a receipt, or any debit and credit pair. */
export function BookingCreateDrawer({ owner, receipt, opener, onSaved, onClosed }: { owner: BookkeepingOwner; receipt?: DocumentRecord; opener: HTMLElement; onSaved: (booking: CreatedBooking) => void; onClosed: () => void }) {
  const [initial] = useState(() => initialForm(receipt))
  const [form, setForm] = useState(initial)
  const [revision, setRevision] = useState(0)
  const [attempt, setAttempt] = useState<Attempt | null>(null)
  const { busy, error, setError, run, aside } = useBankCommand(owner)
  const client = useQueryClient()
  const catalog = useTaxCaseCatalog(owner.userId, owner, revision)
  const { smallBusiness, vat } = useCompanyVat()
  const company = useCompanyForm(owner.userId)
  const resource = useBookkeepingResource<BookkeepingAccount[]>(owner, "/v1/skr?framework=04", revision)
  const accounts = Array.isArray(resource.data) ? resource.data : []
  const byNumber = (number: string) => accounts.find((account) => account.number === number)
  const byId = (id: string) => accounts.find((account) => account.id === id)

  // Cash accounting counts a payment, so it offers no payable. Private money of a sole owner counts as paid (2180).
  const cashBasis = !!company && company.profile.profit_method !== "balance"
  const capital = company?.form.capital
  const selfAccount = byNumber(capital === "owner" ? "2180" : capital === "share_capital" || capital === "share_capital_with_partners" ? "3510" : "")
  const banks = accounts.filter((account) => bankAccount.test(account.number))
  const available: Record<Payment, boolean> = { open: !cashBasis && !!byNumber("3300"), self: !!selfAccount && (!cashBasis || (capital === "owner" && company.profile.profit_method === "euer")), bank: banks.length > 0, cash: !!byNumber("1600"), other: true }
  const payments = (Object.keys(paymentLabels) as Payment[]).filter((value) => available[value])
  const payment: Payment | "" = form.payment && available[form.payment] ? form.payment : form.payment || !available.open || !company ? "" : "open"
  const expense = form.kind === "expense"
  const choosesCredit = !expense || payment === "bank" || payment === "other"
  const credit = choosesCredit ? byId(form.creditId) : payment === "open" ? byNumber("3300") : payment === "self" ? selfAccount : payment === "cash" ? byNumber("1600") : undefined
  const debit = byId(form.debitId)
  const postingKind = debit && credit && isPaymentPair(debit.number, credit.number) ? "payment" as const : "manual" as const

  // § 15 Abs. 2 Satz 1 Nr. 1, § 19 Abs. 1 UStG: no input tax for a small business. A default, still editable.
  const taxInput: TaxInput = smallBusiness && !form.deduction && form.taxCategory ? { ...form, deduction: "not-deductible" } : form
  const tax = deriveTax(taxInput, catalog.data, postingKind)
  const gross = parseGross(form.amount)
  const rate = tax.fields.tax_rate_status === "known" ? tax.fields.tax_rate : null
  const includesVat = postingKind === "manual" && (tax.fields.tax_category === "domestic-purchase" || tax.fields.tax_category === "domestic-sale")
  const split = gross && includesVat && rate !== null ? splitGross(gross, rate) : null
  const missing = [
    !debit && (expense ? "Aufwandskonto" : "Sollkonto"), !credit && (!expense ? "Habenkonto" : payment ? "Zahlungskonto" : "Zahlungsweg"),
    gross === null && "Betrag", !form.bookingDate && "Buchungsdatum", !form.notes.trim() && "Buchungstext", ...tax.missing,
  ].filter((value): value is string => !!value)
  const problem = gross === undefined ? "Gib einen Betrag über null ein, zum Beispiel 59,50."
    : form.bookingDate && !isIsoDate(form.bookingDate) ? "Trage ein vollständiges Buchungsdatum ein."
      : debit && debit.id === credit?.id ? "Wähle zwei verschiedene Konten für Soll und Haben." : null
  const disabled = busy || !!attempt
  const foreign = !!receipt?.currency && receipt.currency !== "EUR"

  function change(patch: Partial<Form>) {
    if (disabled) return
    setError(null)
    const sale = smallBusiness && patch.taxCategory === "small-business-sale" ? vat?.defaults?.sale : undefined
    setForm((before) => ({ ...before, ...patch, ...(sale ? { ...taxInputFromFields(sale, catalog.data), taxDate: before.taxDate } : {}) }))
  }
  function changeKind(kind: Kind) {
    change({ ...emptyTaxInput, kind, taxDate: form.taxDate, taxCategory: kind === "expense" ? "domestic-purchase" : "", creditId: "", ...(kind === "expense" && debit && !expenseAccount.test(debit.number) ? { debitId: "" } : {}) })
  }

  async function readDay(payload: BookingPayload, signal: AbortSignal) {
    const list = await bookkeepingRequest<JournalList>(owner, `/v1/bookings/journal?from=${payload.booking_date}&to=${payload.booking_date}&coa=${payload.coa_id}&limit=100&page=1&sort=booking_date&direction=desc`, requestSignal(signal))
    if (!list || !Array.isArray(list.items) || !list.items.every(validJournal)) throw new BookkeepingUiError("Der gespeicherte Stand ließ sich nicht lesen. Versuche es noch einmal.")
    return list.items
  }
  async function finish(id: string, signal: AbortSignal) {
    // The booking exists from here on; a failed read only costs the hint.
    const detail = await readJournal(owner, id, requestSignal(signal)).catch(() => null)
    signal.throwIfAborted()
    if (detail) client.setQueryData(bookkeepingQuery(owner, journalEntryPath(id)).queryKey, detail)
    // A freshly linked original is checked when the month is locked; that is no task for the user.
    const issue = detail?.issues.find((item) => item.code !== "booking_evidence_review_required")
    onSaved({ id, hint: detail?.warning_issues?.[0]?.message ?? (issue ? issueText(issue.message) : null) })
  }
  function save() {
    if (attempt || missing.length || problem || !debit || !credit || !gross) return
    const amount = split?.net ?? gross
    const payload: BookingPayload = {
      type: "entry", posting_kind: postingKind, coa_id: debit.id, counter_coa_id: credit.id, booking_date: form.bookingDate, tax_date: tax.taxDate,
      amount_eur: amountWire(amount), ...(split ? { tax_amount_eur: amountWire(split.tax) } : {}), ...tax.fields,
      ...(receipt ? { document_id: receipt.id } : {}), notes: form.notes.trim(), ...rationalePayload(form.rationale), ...(form.sphere ? { sphere: form.sphere } : {}),
    }
    run(async (signal) => {
      const next: Attempt = { payload, amount, tax: split?.tax ?? null, known: (await readDay(payload, signal)).map((row) => row.id) }
      let id: string | undefined
      try {
        const saved = await bookkeepingRequest<{ id?: unknown }>(owner, "/v1/bookings", requestSignal(signal, 60000), "POST", payload)
        if (bookkeepingId(saved?.id)) id = saved.id
      } catch (cause) {
        // A refusal below 500 wrote nothing; everything else may have.
        if (cause instanceof BookkeepingApiError && cause.status < 500) throw cause
        signal.throwIfAborted()
      }
      if (!id) {
        setAttempt(next)
        id = findCreated(await readDay(payload, signal), next.known, payload, next)?.id
        if (!id) throw new BookkeepingUiError(unresolved)
      }
      await finish(id, signal)
    }, ahead(payload))
  }
  /** The draft as a row of the journal, or as a link of the receipt it comes from. */
  function ahead(payload: BookingPayload): Ahead[] {
    if (!debit || !credit) return []
    const id = aheadId(), now = new Date().toISOString()
    if (receipt) return [linkAhead(owner, receipt.id, { type: "booking", booking_type: "entry", id, number: "", date: payload.booking_date, label: payload.notes })]
    return [journalDraftAhead(owner, {
      ...tax.fields, posting_kind: postingKind, tax_model_version: "datev-v1", tax_rule_version: "datev-v1",
      id, booking_date: payload.booking_date, tax_date: payload.tax_date, document_number: "", notes: payload.notes, currency: "EUR",
      amount: Number(split?.net ?? gross), amount_eur: payload.amount_eur, tax_amount: Number(split?.tax ?? 0), tax_amount_eur: payload.tax_amount_eur ?? "0.00",
      lifecycle: "draft", origin: "manual", created_at: now, updated_at: now, posted_at: null, reversal_of: null, reversed_by: null,
      debit_account: debit, credit_account: credit, contact: null, sources: [], documents: [],
    })]
  }
  function check() {
    if (!attempt) return
    run(async (signal) => {
      const found = findCreated(await readDay(attempt.payload, signal), attempt.known, attempt.payload, attempt)
      if (found) return finish(found.id, signal)
      setAttempt(null)
      throw new BookkeepingUiError("Die Buchung ist nicht gespeichert. Du kannst sie jetzt noch einmal anlegen.")
    })
  }

  const accountsBlocked = disabled || resource.loading || !!resource.error
  const paymentHint = payment === "open" ? "Steht als Verbindlichkeit. Kommt der Umsatz von der Bank, gleichst du sie dort aus."
    : payment === "self" ? capital === "owner" ? "Aus eigener Tasche bezahlt. Gilt als Privateinlage. Holst du dir das Geld zurück, ist das eine Privatentnahme und keine zweite Ausgabe." : "Von einem Gesellschafter bezahlt. Das Unternehmen schuldet ihm den Betrag."
      : payment === "bank" ? "Nur wählen, wenn dieser Umsatz nicht über den Bankabruf kommt. Sonst zählt er doppelt."
        : payment === "other" && cashBasis ? "In der EÜR zählen nur Buchungen über Bank, Kasse oder Privateinlage." : undefined
  return <BookkeepingDrawer aside={aside} title={receipt ? "Beleg buchen" : "Buchung anlegen"} description={receipt ? documentTitle(receipt) : "Neue Buchung ohne Bankumsatz"} opener={opener} onClosed={onClosed} busy={busy}
    dirty={!!attempt || JSON.stringify(form) !== JSON.stringify(initial)} discardText={attempt ? unresolved : "Deine Eingaben gehen verloren. Es wurde nichts gebucht."}
    finalFocus={() => opener.isConnected ? opener : document.getElementById("bookkeeping-title") ?? document.getElementById("create-document")}
    footer={attempt ? <Button disabled={busy} className="h-auto min-h-8 whitespace-normal" onClick={check}>{busy && <Spinner data-icon="inline-start" aria-hidden />}Gespeicherten Stand prüfen</Button>
      : <Button disabled={busy || missing.length > 0 || !!problem} onClick={save}>{busy && <Spinner data-icon="inline-start" aria-hidden />}{busy ? "Speichert …" : "Als Entwurf speichern"}</Button>}>
    {error && <Alert variant="destructive"><AlertTitle>{attempt ? "Noch nicht bestätigt" : "Nicht gespeichert"}</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
    <TaxCatalogState resource={catalog} onRetry={() => setRevision((value) => value + 1)} />
    {resource.error && <Alert variant="destructive"><AlertTitle>Konten nicht geladen</AlertTitle><AlertDescription>{resource.error}<Button variant="outline" onClick={() => setRevision((value) => value + 1)}>Erneut laden</Button></AlertDescription></Alert>}
    {foreign && <Alert role="status"><AlertTitle>Beleg in {receipt.currency}</AlertTitle><AlertDescription>Trage den Betrag in Euro ein und schreibe den Kurs in die Herleitung.</AlertDescription></Alert>}
    <FieldGroup>
      <Toggle label="Was buchst du?" value={form.kind} disabled={disabled} options={[{ value: "expense", label: "Ausgabe" }, { value: "free", label: "Andere Buchung" }]} onChange={changeKind} />
      <FieldSet className="min-w-0">
        <FieldLegend>Konten und Betrag</FieldLegend>
        <FieldGroup className="grid grid-cols-1 gap-4 @md/field-group:grid-cols-2">
          {expense ? <>
            <AccountField label="Wofür?" description="Konto für die Ausgabe, etwa Bürobedarf oder Miete." accounts={accounts.filter((account) => expenseAccount.test(account.number))} value={form.debitId} disabled={accountsBlocked} onChange={(debitId) => change({ debitId })} />
            <div className="flex min-w-0 flex-col gap-4">
              <Toggle label="Wie bezahlt?" value={payment} disabled={accountsBlocked} options={payments.map((value) => ({ value, label: paymentLabels[value] }))} description={paymentHint} onChange={(next) => change({ payment: next, creditId: next === "bank" && banks.length === 1 ? banks[0].id : "" })} />
              {choosesCredit && <AccountField label={payment === "bank" ? "Welches Bankkonto?" : "Zahlungskonto"} accounts={payment === "bank" ? banks : accounts} value={form.creditId} disabled={accountsBlocked} onChange={(creditId) => change({ creditId })} />}
            </div>
          </> : <>
            <AccountField label="Sollkonto" accounts={accounts} value={form.debitId} disabled={accountsBlocked} onChange={(debitId) => change({ debitId })} />
            <AccountField label="Habenkonto" accounts={accounts} value={form.creditId} disabled={accountsBlocked} onChange={(creditId) => change({ creditId })} />
            <FieldDescription className="@md/field-group:col-span-2">Ein Bankkonto nur wählen, wenn der Umsatz nicht über den Bankabruf kommt.</FieldDescription>
          </>}
          <Field data-invalid={gross === undefined || undefined}><FieldLabel htmlFor="booking-create-amount">{includesVat || expense ? "Betrag laut Beleg, brutto (EUR)" : "Betrag (EUR)"}</FieldLabel>
            <Input id="booking-create-amount" inputMode="decimal" autoComplete="off" className="tabular-nums" placeholder="0,00" disabled={disabled} aria-invalid={gross === undefined} value={form.amount} onChange={(event) => change({ amount: event.target.value })} />
            {gross === undefined ? <FieldError>{problem}</FieldError> : split && <FieldDescription className="tabular-nums">Netto {formatMoney(split.net)}, Umsatzsteuer {formatMoney(split.tax)}.</FieldDescription>}</Field>
          <Field><FieldLabel htmlFor="booking-create-date">Buchungsdatum</FieldLabel><Input id="booking-create-date" type="date" disabled={disabled} value={form.bookingDate} onChange={(event) => change({ bookingDate: event.target.value })} />{cashBasis && expense ? <FieldDescription>Für die EÜR zählt der Tag, an dem du bezahlt hast.</FieldDescription> : receipt?.date && receipt.date === form.bookingDate && <FieldDescription>Vom Beleg übernommen.</FieldDescription>}</Field>
        </FieldGroup>
      </FieldSet>
      <FieldSeparator />
      <KontierungTaxFields value={taxInput} derived={tax} catalog={catalog.data} postingKind={postingKind} disabled={disabled} onChange={change} />
      <FieldSeparator />
      <FieldSet className="min-w-0">
        <FieldLegend>Texte</FieldLegend>
        <FieldGroup>
          <Field><FieldLabel htmlFor="booking-create-notes">Buchungstext</FieldLabel><Textarea id="booking-create-notes" rows={2} disabled={disabled} value={form.notes} onChange={(event) => change({ notes: event.target.value })} /><FieldDescription>Kurz und lesbar, etwa „Hosting Dezember“. Steht im Journal.</FieldDescription></Field>
          <SphereSelect owner={owner} value={form.sphere} disabled={disabled} onChange={(sphere) => change({ sphere })} />
          <RationaleField id="booking-create-rationale" value={form.rationale} disabled={disabled} onChange={(rationale) => change({ rationale })} />
        </FieldGroup>
      </FieldSet>
    </FieldGroup>
    {!attempt && !resource.loading && (problem && gross !== undefined ? <p role="alert" className="text-sm text-destructive">{problem}</p>
      : missing.length > 0 ? <p role="status" className="text-sm text-muted-foreground">Es fehlt noch: {missing.join(", ")}.</p>
        : !receipt && <p role="status" className="text-sm text-muted-foreground">Ohne Beleg bleibt die Buchung ein Entwurf. Den Beleg kannst du später verknüpfen.</p>)}
  </BookkeepingDrawer>
}
