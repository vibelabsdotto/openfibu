"use client"

import { useEffect, useMemo, useState } from "react"
import { FileTextIcon, LightbulbIcon, LockKeyholeIcon, PlusIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from "@/components/ui/combobox"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { toast } from "@/components/ui/toast"
import {
  allocationLabels, journalStatusLabels, suggestionMissingLabels, validKontierungPreview,
  type BankSuggestion, type BankTransactionEntry, type EntryCandidate, type KontierungPreview,
} from "@/lib/bank-transactions"
import { bankingError, transactionsRequest } from "@/lib/banking-api"
import { formatDate, formatMoney, type Invoice } from "@/lib/invoices"
import { BookkeepingDrawer, BookkeepingSelect, ResourceState } from "@/components/bookkeeping/bookkeeping-shared"
import { useBookkeepingResource } from "@/components/bookkeeping/use-bookkeeping-resource"
import { PostingDialog } from "@/components/bookkeeping/posting-dialog"
import { BookkeepingDocumentDrawer } from "@/components/bookkeeping/bookkeeping-sources"
import { TaxCatalogState, TaxDetails } from "@/components/taxes/tax-details"
import { useTaxCaseCatalog } from "@/components/taxes/use-tax-case-catalog"
import { useTransactionDetail } from "./transactions-table"

const lifecycleLabels: Record<string, string> = { draft: "Entwurf", posted: "Festgeschrieben", reversed: "Storniert" }

function accountLabel(account: { number: string; name: string } | null) {
  return account ? `${account.number} ${account.name}` : "Nicht bestimmt"
}

/**
 * Detail-Drawer einer Kontobewegung: Bankdaten schreibgeschützt, Belege,
 * Zuordnungs- und Journalstand, Vorschlag sowie Neu-Kontierung als Entwurf.
 */
export function TransactionDrawer({ owner, bankId, opener, onChanged, onClosed }: {
  owner: { userId: string; tenantId: string; sessionId: string }
  bankId: string
  opener: HTMLElement
  onChanged: () => void
  onClosed: () => void
}) {
  const detail = useTransactionDetail(bankId)
  const row = detail.data
  const [posting, setPosting] = useState<{ entry: BankTransactionEntry; opener: HTMLElement } | null>(null)
  const [document, setDocument] = useState<{ id: string; opener: HTMLElement } | null>(null)
  const [kontierung, setKontierung] = useState<HTMLElement | null>(null)
  const [invoiceAssign, setInvoiceAssign] = useState<HTMLElement | null>(null)
  const [entryAssign, setEntryAssign] = useState<HTMLElement | null>(null)
  const [suggestion, setSuggestion] = useState<{ key: string; value: BankSuggestion | null; error: string | null; loading: boolean } | null>(null)
  const suggestionKey = `${bankId}:${row?.updated_at ?? ""}`

  useEffect(() => {
    if (!row) return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])
    void transactionsRequest<unknown>(`/v1/bookings/suggest?bank_id=${encodeURIComponent(bankId)}`, { signal }).then((value) => {
      if (!controller.signal.aborted) setSuggestion({ key: suggestionKey, value: value as BankSuggestion, error: null, loading: false })
    }).catch((cause) => {
      if (!controller.signal.aborted) setSuggestion({ key: suggestionKey, value: null, error: bankingError(cause), loading: false })
    })
    return () => controller.abort()
  }, [bankId, row, suggestionKey])

  const currentSuggestion = suggestion?.key === suggestionKey ? suggestion : null
  const suggestionLoading = !!row && !currentSuggestion

  function refresh() {
    detail.refresh()
    onChanged()
  }

  return <BookkeepingDrawer
    title={row ? (row.counterparty_name || "Kontobewegung ohne Gegenpartei") : "Kontobewegung"}
    description="Erfasste Bankbewegung: Quelle für Belege, Kontierung und Zuordnung. Der Bankkopf ist kein Journalentwurf."
    opener={opener}
    onClosed={onClosed}
  >
    <ResourceState
      loading={detail.loading && !row}
      error={detail.error ?? (!detail.loading && !row ? "Die Kontobewegung konnte nicht bestätigt werden." : null)}
      empty={false}
      onRetry={detail.refresh}
      emptyTitle="Kontobewegung nicht gefunden"
      emptyDescription="Diese Bankbewegung ist im aktuellen Mandanten nicht verfügbar."
    >
      {row && <>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex flex-wrap gap-2">
            <Badge variant="outline">{allocationLabels[row.allocation_status]}</Badge>
            <Badge variant={row.journal_status === "posted" ? "secondary" : "outline"}>{journalStatusLabels[row.journal_status]}</Badge>
          </div>
          <p className={`text-xl font-semibold tabular-nums ${row.amount < 0 ? "text-destructive" : ""}`}>{formatMoney(row.amount, row.currency)}</p>
        </div>
        <dl className="grid gap-4 text-sm sm:grid-cols-2">
          <div><dt className="text-muted-foreground">Buchungsdatum</dt><dd>{formatDate(row.booking_date)}</dd></div>
          <div><dt className="text-muted-foreground">Bankkonto</dt><dd className="break-words">{row.bank_account?.name || "Nicht zugeordnet"}</dd></div>
          <div><dt className="text-muted-foreground">Gegenpartei</dt><dd className="break-words">{row.counterparty_name || "Nicht übermittelt"}</dd></div>
          <div><dt className="text-muted-foreground">Gegen-IBAN</dt><dd className="break-all">{row.counterparty_iban || "Nicht übermittelt"}</dd></div>
          <div className="sm:col-span-2"><dt className="text-muted-foreground">Verwendungszweck</dt><dd className="whitespace-pre-wrap break-words">{row.purpose || row.notes || "Nicht übermittelt"}</dd></div>
          <div><dt className="text-muted-foreground">Bereits zugeordnet</dt><dd>{formatMoney(row.allocated, row.currency)}</dd></div>
          <div><dt className="text-muted-foreground">Offener Rest</dt><dd className="font-medium">{formatMoney(row.remainder, row.currency)}</dd></div>
        </dl>
        <p className="break-all text-xs text-muted-foreground">Kontobewegung: {row.id}</p>
        <Separator />
        <section className="flex min-w-0 flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-medium">Belege</h3>
            <Button variant="outline" className="h-auto min-h-8" disabled={!row.documents.length} onClick={(event) => { if (row.documents[0]) setDocument({ id: row.documents[0].id, opener: event.currentTarget }) }}>
              <FileTextIcon data-icon="inline-start" />Beleg ansehen
            </Button>
          </div>
          {row.documents.length ? <ul className="flex flex-col gap-2">{row.documents.map((doc) => <li key={doc.id} className="flex flex-wrap items-center gap-2 text-sm">
            <Badge variant="outline">{doc.number || "Ohne Nummer"}</Badge>
            <span>{formatDate(doc.date)}</span>
            <span className="text-muted-foreground">{doc.filename}</span>
          </li>)}</ul> : <p className="text-sm text-muted-foreground">Kein Beleg verknüpft. Ein Beleg ist ein Nachweis, keine Kontierung.</p>}
        </section>
        <Separator />
        <section className="flex min-w-0 flex-col gap-3">
          <h3 className="font-medium">Kontierungsvorschlag</h3>
          {currentSuggestion?.error ? <Alert variant="destructive"><AlertTitle>Vorschlag nicht verfügbar</AlertTitle><AlertDescription>{currentSuggestion.error}</AlertDescription></Alert>
            : suggestionLoading && !currentSuggestion ? <Skeleton className="h-20 w-full" />
              : currentSuggestion?.value?.missing ? <Alert><AlertTitle>Kein belastbarer Vorschlag</AlertTitle><AlertDescription>{suggestionMissingLabels[currentSuggestion.value.missing] ?? currentSuggestion.value.missing}</AlertDescription></Alert>
                : currentSuggestion?.value ? <div className="flex flex-col gap-2 rounded-lg border p-3 text-sm">
                  <p className="flex items-center gap-2 font-medium"><LightbulbIcon data-icon="inline-start" />Vorschlag aus bestätigter Historie</p>
                  <p className="break-words text-muted-foreground">{currentSuggestion.value.source?.label ?? "Quelle nicht benannt"}</p>
                  <p>Konto: {currentSuggestion.value.coa_id ?? "Nicht vorgeschlagen"} · Steuersatz: {currentSuggestion.value.tax_rate === null ? "Ungeklärt" : `${currentSuggestion.value.tax_rate} %`}</p>
                  <p className="text-xs text-muted-foreground">Ein Vorschlag ist kein gespeicherter Status. Er füllt den Entwurf nach ausdrücklicher Übernahme.</p>
                </div> : null}
        </section>
        <Separator />
        <section className="flex min-w-0 flex-col gap-3">
          <h3 className="font-medium">Bestehende Buchungen dieser Bewegung</h3>
          {row.entries.length ? <ul className="flex flex-col gap-3">{row.entries.map((entry) => <li key={entry.id} className="flex flex-col gap-2 rounded-lg border p-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={entry.lifecycle === "posted" ? "secondary" : "outline"}>{lifecycleLabels[entry.lifecycle] ?? entry.lifecycle}</Badge>
                <span className="tabular-nums">{formatMoney(entry.amount, entry.currency)}</span>
              </div>
              {entry.lifecycle === "draft" && <Button variant="outline" size="sm" onClick={(event) => setPosting({ entry, opener: event.currentTarget })}><LockKeyholeIcon data-icon="inline-start" />Festschreiben</Button>}
            </div>
            <p className="break-words">Soll {accountLabel(entry.debit_account)} · Haben {accountLabel(entry.credit_account)}</p>
            <p className="break-words text-xs text-muted-foreground">{entry.notes || "Ohne Buchungstext"} · Belege am Satz: {entry.document_ids.length}</p>
          </li>)}</ul> : <p className="text-sm text-muted-foreground">Noch kein Buchungssatz vorhanden. Diese Kontobewegung ist bisher nur erfasst.</p>}
        </section>
        <Separator />
        <FieldGroup className="grid gap-3 sm:grid-cols-3">
          <Field><FieldLabel>Rechnung zuordnen</FieldLabel><FieldDescription>Zahlung zu einer bestehenden Ausgangsrechnung erfassen und buchen.</FieldDescription><Button className="h-auto min-h-8 w-fit whitespace-normal" variant="outline" disabled={row.amount <= 0} onClick={(event) => setInvoiceAssign(event.currentTarget)}>Rechnung zuordnen</Button></Field>
          <Field><FieldLabel>Bestehende Buchung zuordnen</FieldLabel><FieldDescription>Einen vorhandenen, vollständig passenden Entwurf ausdrücklich an diese Kontobewegung binden.</FieldDescription><Button className="h-auto min-h-8 w-fit whitespace-normal" variant="outline" onClick={(event) => setEntryAssign(event.currentTarget)}>Buchung zuordnen</Button></Field>
          <Field><FieldLabel>Neu kontieren</FieldLabel><FieldDescription>Belegten Vorgang prüfen und als Journalentwurf speichern.</FieldDescription><Button className="h-auto min-h-8 w-fit whitespace-normal" variant="outline" onClick={(event) => setKontierung(event.currentTarget)}><PlusIcon data-icon="inline-start" />Neu kontieren</Button></Field>
          <Field><FieldLabel>Stand aktualisieren</FieldLabel><FieldDescription>Belege, Zuordnung und Journalstatus erneut lesen.</FieldDescription><Button className="h-auto min-h-8 w-fit whitespace-normal" variant="outline" disabled={detail.loading} onClick={refresh}>Aktualisieren</Button></Field>
        </FieldGroup>
      </>}
    </ResourceState>
    {row && kontierung && <KontierungForm owner={owner} row={row} suggestion={currentSuggestion?.value ?? null} opener={kontierung} onSaved={() => { setKontierung(null); refresh() }} onClosed={() => setKontierung(null)} />}
    {row && entryAssign && <EntryAssignForm owner={owner} row={row} opener={entryAssign} onSaved={() => { setEntryAssign(null); refresh() }} onClosed={() => setEntryAssign(null)} />}
    {row && invoiceAssign && <InvoiceAssignForm owner={owner} row={row} opener={invoiceAssign} onSaved={() => { setInvoiceAssign(null); refresh() }} onClosed={() => setInvoiceAssign(null)} />}
    {posting && <PostingDialog owner={owner} ids={[posting.entry.id]} opener={posting.opener} onSaved={() => { setPosting(null); refresh() }} onClosed={() => setPosting(null)} />}
    {document && <BookkeepingDocumentDrawer owner={owner} documentId={document.id} opener={document.opener} onClosed={() => setDocument(null)} onSaved={refresh} />}
  </BookkeepingDrawer>
}

/** Neuen Geschäftsvorfall kontieren: Prüfung ist schreibfrei, gespeichert wird ein Entwurf. */
function KontierungForm({ owner, row, suggestion, opener, onSaved, onClosed }: {
  owner: { userId: string; tenantId: string; sessionId: string }
  row: { id: string; amount: number; currency: string; amount_eur: string; bank_coa_id: string | null }
  suggestion: BankSuggestion | null
  opener: HTMLElement
  onSaved: () => void
  onClosed: () => void
}) {
  const [revision, setRevision] = useState(0)
  const catalog = useTaxCaseCatalog(owner.userId, owner, revision)
  const accounts = useBookkeepingResource<Array<{ id: string; number: string; name: string }>>(owner, "/v1/skr?framework=04", revision)
  const [coaId, setCoaId] = useState(suggestion?.coa_id ?? "")
  const [counterCoaId, setCounterCoaId] = useState(row.bank_coa_id ?? "")
  const [amount, setAmount] = useState(row.amount_eur)
  const [taxCategory, setTaxCategory] = useState(suggestion?.tax_category ?? "")
  const [taxRate, setTaxRate] = useState(suggestion?.tax_rate === null || suggestion?.tax_rate === undefined ? "" : String(suggestion.tax_rate))
  const [taxSubcase, setTaxSubcase] = useState(suggestion?.tax_subcase ?? "")
  const [deduction, setDeduction] = useState(suggestion?.input_tax_deduction ?? "")
  const [postingKind, setPostingKind] = useState<"manual" | "payment">("manual")
  const [notes, setNotes] = useState("")
  const [preview, setPreview] = useState<KontierungPreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  // Die Bankseite ist die Gegenpartei des Buchungssatzes: bei Abfluss wird sie
  // zur Habenseite, bei Zufluss zur Sollseite. Die Wahl bleibt beim Nutzer und
  // ist über die Kontoauswahl jederzeit änderbar.

  function buildBody() {
    const body: Record<string, unknown> = {
      bank_id: row.id,
      coa_id: coaId || null,
      counter_coa_id: counterCoaId || null,
      amount_eur: amount,
      notes,
      posting_kind: postingKind,
    }
    if (taxCategory) body.tax_category = taxCategory
    if (taxSubcase) body.tax_subcase = taxSubcase
    if (taxRate !== "") { body.tax_rate_status = "known"; body.tax_rate = taxRate }
    if (deduction) body.input_tax_deduction = deduction
    return body
  }

  async function checkPreview() {
    setBusy(true); setError(null)
    try {
      const controller = new AbortController()
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])
      const value = await transactionsRequest<unknown>("/v1/bookings/kontierung-preview", { method: "POST", body: buildBody(), signal })
      if (!validKontierungPreview(value, row.id)) throw new Error("Die Kontierungsprüfung konnte nicht bestätigt werden.")
      setPreview(value)
      if (!value.can_save) setError("Die Prüfung meldet Blocker. Bitte die Hinweise beachten.")
    } catch (cause) { setError(bankingError(cause)); setPreview(null) } finally { setBusy(false) }
  }

  async function saveDraft() {
    if (!preview?.can_save) return
    setBusy(true); setError(null)
    try {
      const controller = new AbortController()
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])
      const body: Record<string, unknown> = {
        amount_eur: preview.effect.amount_eur,
        coa_id: coaId || null,
        counter_coa_id: counterCoaId || null,
        notes,
        posting_kind: postingKind,
      }
      if (taxCategory) body.tax_category = taxCategory
      if (taxSubcase) body.tax_subcase = taxSubcase
      if (taxRate !== "") { body.tax_rate_status = "known"; body.tax_rate = taxRate }
      if (deduction) body.input_tax_deduction = deduction
      const created = await transactionsRequest<{ id?: unknown }>(`/v1/bookings/${encodeURIComponent(row.id)}/entries`, { method: "POST", body, signal })
      const id = (created as { id?: unknown })?.id
      if (typeof id !== "string") throw new Error("Der Entwurf wurde nicht bestätigt.")
      const readBack = await transactionsRequest<unknown>(`/v1/bookings/bank-transactions/${encodeURIComponent(row.id)}`, { signal })
      const entries = (readBack as { entries?: Array<{ id: string; lifecycle: string }> }).entries ?? []
      const saved = entries.find((entry) => entry.id === id)
      if (!saved || saved.lifecycle !== "draft") throw new Error("Der Entwurf ist an der Kontobewegung nicht bestätigt. Keinen zweiten Schreibversuch senden.")
      toast.add({ title: "Kontierungsentwurf gespeichert", description: "Der Entwurf ist noch nicht festgeschrieben. Im Journal prüfen und dort ausdrücklich festschreiben.", type: "success", timeout: 6000 })
      onSaved()
    } catch (cause) { setError(bankingError(cause)) } finally { setBusy(false) }
  }

  return <BookkeepingDrawer title="Neuen Vorgang kontieren" description="Schreibfreie Prüfung, danach ausdrücklich als Entwurf speichern. Die Festschreibung bleibt ein eigener Schritt im Journal." opener={opener} onClosed={onClosed}
    footer={<><Button variant="outline" disabled={busy} onClick={checkPreview}>{busy ? "Prüft …" : "Wirkung prüfen"}</Button><Button disabled={busy || !preview?.can_save} onClick={saveDraft}>Als Entwurf speichern</Button></>}>
    <TaxCatalogState resource={catalog} onRetry={() => setRevision((value) => value + 1)} />
    {error && <Alert variant="destructive"><AlertTitle>Kontierung nicht bestätigt</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
    <FieldGroup className="grid gap-3 sm:grid-cols-2">
      <Field><FieldLabel htmlFor="kontierung-coa">Buchungskonto (Soll)</FieldLabel>
        <BookkeepingSelect label="Buchungskonto" value={coaId} disabled={accounts.loading || !!accounts.error} options={[{ value: "", label: accounts.loading ? "Konten werden geladen" : "Konto wählen" }, ...(accounts.data ?? []).map((account) => ({ value: account.id, label: `${account.number} ${account.name}` }))]} onChange={setCoaId} />
        <FieldDescription>Aufwands- oder Anlagenkonto des Geschäftsvorfalls.</FieldDescription></Field>
      <Field><FieldLabel htmlFor="kontierung-counter">Gegenkonto (Haben)</FieldLabel>
        <BookkeepingSelect label="Gegenkonto" value={counterCoaId} disabled={accounts.loading || !!accounts.error} options={[{ value: "", label: accounts.loading ? "Konten werden geladen" : "Konto wählen" }, ...(accounts.data ?? []).map((account) => ({ value: account.id, label: `${account.number} ${account.name}` }))]} onChange={setCounterCoaId} />
        <FieldDescription>Ohne Vorgabe wird die Bankseite dieser Bewegung verwendet.</FieldDescription></Field>
      <Field><FieldLabel htmlFor="kontierung-amount">Betrag (EUR)</FieldLabel><Input id="kontierung-amount" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} /><FieldDescription>Der ganze Bankbetrag wird kontiert.</FieldDescription></Field>
      <Field><FieldLabel htmlFor="kontierung-rate">Steuersatz</FieldLabel>
        <BookkeepingSelect label="Steuersatz" value={taxRate} options={[{ value: "", label: "Ungeklärt" }, { value: "19", label: "19 %" }, { value: "7", label: "7 %" }, { value: "0", label: "0 %" }]} onChange={(value) => { setTaxRate(value); if (value === "0") setDeduction("not-applicable") }} /></Field>
      <Field><FieldLabel htmlFor="kontierung-kind">Buchungsart</FieldLabel>
        <BookkeepingSelect label="Buchungsart" value={postingKind} options={[{ value: "manual", label: "Manueller Vorgang (Aufwand/Ertrag)" }, { value: "payment", label: "Reine Zahlung (Bestandskonten)" }]} onChange={(value) => setPostingKind(value as "manual" | "payment")} />
        <FieldDescription>Reine Zahlungen wie Kapitalbewegungen benötigen zwei Bestandskonten und keinen Steuerbetrag.</FieldDescription></Field>
      <Field><FieldLabel htmlFor="kontierung-category">Steuerfall</FieldLabel>
        <BookkeepingSelect label="Steuerfall" value={taxCategory} disabled={!catalog.data} options={[{ value: "", label: catalog.data ? "Ungeklärt" : "Katalog lädt" }, ...(catalog.data?.cases ?? []).map((item) => ({ value: item.id, label: item.label }))]} onChange={(value) => { setTaxCategory(value); setTaxSubcase("") }} /></Field>
      {taxCategory && <Field><FieldLabel>Unterfall</FieldLabel>
        <BookkeepingSelect label="Unterfall" value={taxSubcase} options={[{ value: "", label: "Kein Unterfall" }, ...((catalog.data?.cases.find((item) => item.id === taxCategory)?.subcases) ?? []).map((item) => ({ value: item.id, label: item.label }))]} onChange={setTaxSubcase} /></Field>}
      <Field className="sm:col-span-2"><FieldLabel htmlFor="kontierung-notes">Buchungstext</FieldLabel><Input id="kontierung-notes" value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="Worum geht es?" /></Field>
    </FieldGroup>
    {preview && <><Separator />
      <div className="flex flex-col gap-2 text-sm">
        <p className="font-medium">Erwartete Wirkung</p>
        <p>{formatMoney(preview.effect.amount, preview.effect.currency)} · Steuer {formatMoney(preview.effect.tax_amount, preview.effect.currency)}</p>
        <p className="break-words">Soll {accountLabel(preview.accounts.debit)} · Haben {accountLabel(preview.accounts.credit)}</p>
        <p className="break-words text-muted-foreground">Bankseite: {accountLabel(preview.accounts.bank)}</p>
      </div>
      {preview.blocking_issues.map((issue, index) => <Alert key={`${issue.code}:${index}`} variant="destructive"><AlertTitle>Blocker</AlertTitle><AlertDescription>{issue.message}<span className="mt-1 block text-xs">Prüfcode: {issue.code}</span></AlertDescription></Alert>)}
      {preview.warning_issues.map((issue, index) => <Alert key={`${issue.code}:${index}`}><AlertTitle>Hinweis</AlertTitle><AlertDescription>{issue.message}<span className="mt-1 block text-xs">Prüfcode: {issue.code}</span></AlertDescription></Alert>)}
      <TaxDetails value={preview.tax} catalog={catalog.data} />
    </>}
  </BookkeepingDrawer>
}

/** Zuordnung eines vorhandenen, vollständig passenden Entwurfs an diese Bewegung. */
function EntryAssignForm({ owner, row, opener, onSaved, onClosed }: {
  owner: { userId: string; tenantId: string; sessionId: string }
  row: { id: string; amount: number; amount_eur: string; currency: string }
  opener: HTMLElement
  onSaved: () => void
  onClosed: () => void
}) {
  const [revision, setRevision] = useState(0)
  const candidates = useBookkeepingResource<{ bank_id: string; items: EntryCandidate[] }>(owner, `/v1/bookings/bank-transactions/${encodeURIComponent(row.id)}/candidates`, revision)
  const [selected, setSelected] = useState<EntryCandidate | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function assign() {
    if (!selected) return
    setBusy(true); setError(null)
    try {
      const controller = new AbortController()
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])
      const result = await transactionsRequest<{ bank_id?: string; entry?: { id: string; parent_booking_id: string | null } }>(
        `/v1/bookings/bank-transactions/${encodeURIComponent(row.id)}/entries`,
        { method: "POST", body: { entry_id: selected.id }, signal },
      )
      if (result.entry?.id !== selected.id || result.entry?.parent_booking_id !== row.id)
        throw new Error("Die Zuordnung wurde nicht bestätigt. Keinen zweiten Schreibversuch senden; den aktuellen Stand prüfen.")
      toast.add({ title: "Buchung zugeordnet", description: "Die vorhandene Buchung wurde an diese Kontobewegung gebunden. Es entstand keine neue Buchung und keine neue Zahlung.", type: "success", timeout: 6000 })
      onSaved()
    } catch (cause) { setError(bankingError(cause)) } finally { setBusy(false) }
  }

  return <BookkeepingDrawer title="Bestehende Buchung zuordnen" description="Es wird ausschließlich eine vorhandene, vollständig passende Buchung gebunden. Keine neue Buchung, keine neue Zahlung, keine Änderung am Betrag." opener={opener} onClosed={onClosed}
    footer={<Button disabled={busy || !selected} onClick={assign}>{busy ? "Ordnet zu …" : "Buchung zuordnen"}</Button>}>
    {error && <Alert variant="destructive"><AlertTitle>Zuordnung nicht bestätigt</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
    <Alert><AlertTitle>Nur vollständig passende Entwürfe</AlertTitle><AlertDescription>Betrag, Währung, Bankseite, Konten und Verwendung müssen übereinstimmen. Bereits festgeschriebene Buchungen und bereits anderweitig verbrauchte Quellen werden nicht angeboten.</AlertDescription></Alert>
    <Field><FieldLabel htmlFor="entry-assign-select">Passender Entwurf</FieldLabel>
      <FieldDescription>Suche nach Buchungstext, Belegnummer oder Datum.</FieldDescription>
      {candidates.loading && !candidates.data ? <Skeleton className="h-10 w-full" />
        : candidates.error ? <Alert variant="destructive"><AlertTitle>Kandidaten nicht geladen</AlertTitle><AlertDescription>{candidates.error}<Button variant="outline" className="w-fit" onClick={() => setRevision((value) => value + 1)}>Erneut laden</Button></AlertDescription></Alert>
          : !candidates.data?.items.length ? <p className="text-sm text-muted-foreground">Kein vollständig passender Entwurf vorhanden. Lege die Kontierung über „Neu kontieren“ an.</p>
            : <Combobox items={candidates.data.items} value={selected} onValueChange={setSelected}
              itemToStringLabel={(entry) => entry.notes || entry.document_number || "Entwurf"}
              isItemEqualToValue={(a, b) => a.id === b.id}
              filter={(entry, query) => `${entry.notes} ${entry.document_number} ${entry.booking_date}`.toLocaleLowerCase("de-DE").includes(query.toLocaleLowerCase("de-DE"))}>
              <ComboboxInput id="entry-assign-select" placeholder="Entwurf suchen …" showClear />
              <ComboboxContent><ComboboxEmpty>Kein passender Entwurf gefunden.</ComboboxEmpty><ComboboxList>{(entry: EntryCandidate) => <ComboboxItem key={entry.id} value={entry}>
                <div className="flex min-w-0 flex-col gap-1 py-1">
                  <span className="break-words">{entry.notes || entry.document_number || "Entwurf ohne Text"}</span>
                  <span className="text-xs text-muted-foreground">{formatDate(entry.booking_date)} · {formatMoney(entry.amount, entry.currency)} · Soll {(entry.debit_account ?? {}).number ?? "—"} · Belege: {entry.document_count}</span>
                </div>
              </ComboboxItem>}</ComboboxList></ComboboxContent>
            </Combobox>}
    </Field>
    {selected && <Alert><AlertTitle>Ausgewählte Zuordnung</AlertTitle><AlertDescription>
      <p>{selected.notes || selected.document_number || "Entwurf"} · {formatMoney(selected.amount, selected.currency)} · {formatDate(selected.booking_date)}</p>
      <p>Soll {(selected.debit_account ?? {}).number ?? "—"} {selected.debit_account?.name ?? ""} · Haben {(selected.credit_account ?? {}).number ?? "—"} {selected.credit_account?.name ?? ""}</p>
      <p>Erst mit „Buchung zuordnen“ bestätigen. Betrag und Zahlungsstand bleiben unverändert.</p>
    </AlertDescription></Alert>}
  </BookkeepingDrawer>
}

/** Zahlung zu einer bestehenden Ausgangsrechnung über den vorhandenen Zahlungsservice. */
function InvoiceAssignForm({ owner, row, opener, onSaved, onClosed }: {
  owner: { userId: string; tenantId: string; sessionId: string }
  row: { id: string; amount: number; amount_eur: string; currency: string; booking_date: string; counterparty_name: string }
  opener: HTMLElement
  onSaved: () => void
  onClosed: () => void
}) {
  const invoices = useBookkeepingResource<Invoice[]>(owner, "/v1/invoices?type=invoice")
  const [selected, setSelected] = useState<Invoice | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const payable = useMemo(
    () => (invoices.data ?? []).filter((invoice) => ["final", "sent", "partial", "overdue", "paid"].includes(invoice.status)),
    [invoices.data],
  )

  async function assign() {
    if (!selected || !confirmed) return
    setBusy(true); setError(null)
    const idempotencyKey = crypto.randomUUID()
    try {
      const controller = new AbortController()
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60000)])
      const response = await fetch(`/v1/invoices/${encodeURIComponent(selected.id)}/payments`, {
        method: "POST", credentials: "same-origin", cache: "no-store", redirect: "error", signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ booking_id: row.id, amount_eur: row.amount_eur, paid_at: row.booking_date, idempotency_key: idempotencyKey }),
      })
      if (!response.ok) {
        const body = await response.json().catch(() => ({}))
        const code = typeof body.error === "string" ? body.error : "request_failed"
        // Ein ungewisses Ergebnis wird über den gespeicherten Auftrag geklärt,
        // nicht durch einen zweiten Schreibversuch.
        const status = await fetch(`/v1/invoices/payment-commands/${encodeURIComponent(idempotencyKey)}`, { credentials: "same-origin", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(15000) }).then((r) => r.json()).catch(() => null)
        throw new Error(status?.booked ? "Die Zahlung wurde bereits gespeichert und zurückgelesen." : `Die Zahlung wurde abgelehnt (${code}). Es wurde keine zweite Zahlung erzeugt.`)
      }
      const result = await response.json() as { payment?: { id?: string; booking_id?: string } }
      if (!result.payment?.id) throw new Error("Die Zahlung wurde nicht bestätigt. Den gespeicherten Stand prüfen, nicht erneut senden.")
      toast.add({ title: "Zahlung erfasst und gebucht", description: `Die Rechnung ${selected.number ?? ""} wurde über den Rechnungsservice ausgeglichen. Es entstand keine zweite Erlösbuchung.`, type: "success", timeout: 6000 })
      onSaved()
    } catch (cause) { setError(cause instanceof Error ? cause.message : bankingError(cause)) } finally { setBusy(false) }
  }

  return <BookkeepingDrawer title="Rechnung zuordnen" description="Der bestehende Rechnungs-Zahlungsservice bucht die Zahlung unmittelbar fest. Das ist kein Entwurf." opener={opener} onClosed={onClosed}
    footer={<Button disabled={busy || !selected || !confirmed} onClick={assign}>{busy ? "Bucht …" : "Zahlung erfassen und buchen"}</Button>}>
    {error && <Alert variant="destructive"><AlertTitle>Zuordnung nicht bestätigt</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
    <Alert><AlertTitle>Diese Aktion schreibt fest</AlertTitle><AlertDescription>Die Zahlungsbuchungen werden sofort und unveränderbar festgeschrieben. Sie sind anschließend nur über den vorhandenen Korrekturweg änderbar. Monatsleistungsrechnungen verweisen auf ihren gesonderten Ablauf.</AlertDescription></Alert>
    <Field><FieldLabel htmlFor="invoice-assign-select">Offene Rechnung</FieldLabel>
      <FieldDescription>Suche nach Nummer oder Kunde. Nur tatsächlich finalisierte Rechnungen sind auswählbar.</FieldDescription>
      {invoices.loading && !invoices.data ? <Skeleton className="h-10 w-full" /> : invoices.error ? <Alert variant="destructive"><AlertTitle>Rechnungen nicht geladen</AlertTitle><AlertDescription>{invoices.error}</AlertDescription></Alert>
        : !payable.length ? <p className="text-sm text-muted-foreground">Keine bezahlbare Rechnung vorhanden.</p>
          : <Combobox items={payable} value={selected} onValueChange={setSelected}
            itemToStringLabel={(invoice) => `${invoice.number ?? "Entwurf"} · ${invoice.buyer_name ?? ""}`}
            isItemEqualToValue={(a, b) => a.id === b.id}
            filter={(invoice, query) => `${invoice.number ?? ""} ${invoice.buyer_name ?? ""}`.toLocaleLowerCase("de-DE").includes(query.toLocaleLowerCase("de-DE"))}>
            <ComboboxInput id="invoice-assign-select" placeholder="Rechnung suchen …" showClear />
            <ComboboxContent><ComboboxEmpty>Keine passende Rechnung gefunden.</ComboboxEmpty><ComboboxList>{(invoice: Invoice) => <ComboboxItem key={invoice.id} value={invoice}>
              <div className="flex min-w-0 flex-col gap-1 py-1">
                <span>{invoice.number ?? "Ohne Nummer"}{invoice.monthly_service ? " · Monatsleistung" : ""}</span>
                <span className="text-xs text-muted-foreground">{formatDate(invoice.issue_date)} · {formatMoney(invoice.gross_total, "EUR")} · offen {formatMoney(invoice.remaining, "EUR")} · {invoice.buyer_name ?? "Ohne Kunde"}</span>
              </div>
            </ComboboxItem>}</ComboboxList></ComboboxContent>
          </Combobox>}
    </Field>
    {selected?.monthly_service && <Alert><AlertTitle>Monatsleistungsrechnung</AlertTitle><AlertDescription>Für diese Rechnung gilt der gesonderte Zahlungsablauf mit Positionsallokationen. Die normale Zuordnung wird serverseitig abgewiesen.</AlertDescription></Alert>}
    {selected && <Alert><AlertTitle>Wirkung prüfen</AlertTitle><AlertDescription>
      <p>Rechnung {selected.number ?? "ohne Nummer"} · Zahlung {formatMoney(row.amount, row.currency)} vom {formatDate(row.booking_date)}</p>
      <p>Die Zahlung wird festgeschrieben und die Kontobewegung vollständig verbraucht. Es entsteht keine neue Erlösbuchung.</p>
    </AlertDescription></Alert>}
    <Field orientation="horizontal">
      <input id="invoice-assign-confirm" type="checkbox" className="size-4" checked={confirmed} disabled={!selected} onChange={(event) => setConfirmed(event.target.checked)} />
      <FieldLabel htmlFor="invoice-assign-confirm">Ich bestätige, dass die Zahlungsbuchungen unmittelbar festgeschrieben werden.</FieldLabel>
    </Field>
  </BookkeepingDrawer>
}
