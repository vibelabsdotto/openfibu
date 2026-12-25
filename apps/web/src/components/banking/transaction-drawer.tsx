"use client"
import { RemovalAction, useRemovalPending } from "@/components/removal/removal-workflow"

import Link from "@/lib/navigation"
import { useEffect, useMemo, useState } from "react"
import { cn } from "cn"
import { CalendarCheckIcon, ChevronDownIcon, FileTextIcon, FileUpIcon, LightbulbIcon, LockKeyholeIcon, PlusIcon, RefreshCwIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from "@/components/ui/item"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { bankRemovalDescription, transactionReceipts, validLiability, type BankCandidates, type BankSuggestion } from "@/lib/bank-transactions"
import { bankingError } from "@/lib/banking-api"
import { bankingAllocationDetails, bankingStatus, counterpartyLabel, maskCardNumbers, monthCloseHref } from "@/lib/banking-display"
import { bookkeepingRequest, ownerKey, pendingPosting, type BookkeepingOwner } from "@/lib/bookkeeping-api"
import { bookingText, shortReceiptNumber } from "@/lib/booking-labels"
import { formatDate } from "@/lib/format"
import { formatMoney } from "@/lib/invoices"
import { useBookkeepingResource } from "@/components/bookkeeping/use-bookkeeping-resource"
import { LiabilitySettleForm, liabilityLabel } from "./liability-settle-form"
import { PaymentDocumentForm, paymentsWithoutReceipt } from "./payment-document-form"
import { BookkeepingDrawer, BookkeepingDrawerActions, ResourceState } from "@/components/bookkeeping/bookkeeping-shared"
import { PostingDialog } from "@/components/bookkeeping/posting-dialog"
import { BookkeepingDocumentDrawer, SourceLinks } from "@/components/bookkeeping/bookkeeping-sources"
import { KontierungForm } from "./kontierung-form"
import { EntryAssignForm } from "./entry-assign-form"
import { InvoiceAssignForm, hasPendingInvoiceAssignment } from "./invoice-assign-form"
import { allocationAvailable, hasPendingBankCommand } from "./transaction-commands"
import { TransactionDocumentLink } from "./transaction-document-link"
import { useTransactionDetail } from "./transactions-table"
import { ImportPreview, type ImportFilters } from "./import-preview"
import { DocumentDrawer } from "@/components/documents/document-drawer"

const lifecycleLabels: Record<string, string> = { draft: "Entwurf", posted: "Festgeschrieben", reversed: "Storniert" }

function bankSourceLabel(doc: { filename: string; date: string }) {
  const format = /\.xml$/i.test(doc.filename) ? "CAMT" : /\.(sta|mt940|txt)$/i.test(doc.filename) ? "MT940" : null
  return [`Bankoriginal${format ? ` (${format}` : ""}`, doc.date ? `${format ? ", " : " ("}Abruf ${formatDate(doc.date)})` : format ? ")" : ""].join("")
}

function accountLabel(account: { number: string; name: string } | null) {
  return account ? `${account.number} ${account.name}` : "Nicht bestimmt"
}

/**
 * Detail-Drawer eines Umsatzes: Bankdaten schreibgeschützt, Belege,
 * Zuordnungs- und Journalstand, Vorschlag sowie Neu-Kontierung als Entwurf.
 */
type TransactionDrawerProps = {
  owner: BookkeepingOwner
  bankId: string
  opener: HTMLElement
  onChanged: () => void
  onClosed: () => void
  /** Öffnet direkt die Belegzuordnung, etwa aus der Spalte "Beleg". */
  intent?: "document"
}
export function TransactionDrawer(props: TransactionDrawerProps) {
  const { userId, tenantId, sessionId } = props.owner
  const owner = useMemo(() => ({ userId, tenantId, sessionId }), [userId, tenantId, sessionId])
  return <TransactionDrawerSession key={`${ownerKey(owner)}:${props.bankId}`} {...props} owner={owner} />
}
function TransactionDrawerSession({ owner, bankId, opener, onChanged, onClosed, intent }: TransactionDrawerProps) {
  const detail = useTransactionDetail(bankId, owner)
  const row = detail.data
  const allocation = bankingAllocationDetails(row)
  // Belegstatus wie der Server: direkte Belege plus Belege der zugeordneten Buchungen.
  const receipts = row ? transactionReceipts(row, row.import_source ? [row.import_source.document_id] : []) : []
  const bankSources = row?.documents.filter((doc) => doc.kind === "bank_source" || doc.id === row.import_source?.document_id) ?? []
  const [removed, setRemoved] = useState(false)
  const archived = removed || !!row?.archived
  const removalPending = useRemovalPending("bookings", owner)
  const [posting, setPosting] = useState<{ ids: string[]; opener: HTMLElement } | null>(null)
  const hasPendingPosting = () => { try { return !!pendingPosting(owner) } catch { return true } }
  const [postingPending, setPostingPending] = useState(hasPendingPosting)
  const [document, setDocument] = useState<{ id: string; opener: HTMLElement } | null>(null)
  const [kontierung, setKontierung] = useState<HTMLElement | null>(null)
  const [invoiceAssign, setInvoiceAssign] = useState<HTMLElement | null>(null)
  const [entryAssign, setEntryAssign] = useState<HTMLElement | null>(null)
  const [settle, setSettle] = useState<HTMLElement | null>(null)
  const [paymentDocument, setPaymentDocument] = useState<HTMLElement | null>(null)
  // Nach einem Teilausgleich den Rest direkt kontieren, sobald der neue Stand geladen ist.
  const [restAfterSettle, setRestAfterSettle] = useState<{ entries: number; opener: HTMLElement } | null>(null)
  const [candidateRevision, setCandidateRevision] = useState(0)
  const [documentLink, setDocumentLink] = useState<HTMLElement | null>(null)
  const [autoDocumentLink, setAutoDocumentLink] = useState(intent === "document")
  const [importOpener, setImportOpener] = useState<HTMLElement | null>(null)
  const [importFilters, setImportFilters] = useState<ImportFilters>({ query: "", accountId: "all" })
  const [sourceDocument, setSourceDocument] = useState<{ id: string; opener: HTMLElement } | null>(null)
  const [suggestion, setSuggestion] = useState<{ key: string; value: BankSuggestion | null; error: string | null; loading: boolean } | null>(null)
  const suggestionKey = `${bankId}:${row?.updated_at ?? ""}`

  useEffect(() => {
    if (!row || archived) return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])
    void bookkeepingRequest<unknown>(owner, `/v1/bookings/suggest?bank_id=${encodeURIComponent(bankId)}`, signal).then((value) => {
      if (!controller.signal.aborted) setSuggestion({ key: suggestionKey, value: value as BankSuggestion, error: null, loading: false })
    }).catch((cause) => {
      if (!controller.signal.aborted) setSuggestion({ key: suggestionKey, value: null, error: bankingError(cause), loading: false })
    })
    return () => controller.abort()
  }, [owner, bankId, row, suggestionKey, archived])

  const currentSuggestion = suggestion?.key === suggestionKey ? suggestion : null
  const suggestionLoading = !!row && !currentSuggestion
  const editable = !!row && !archived && !removalPending
  const linkOpener = documentLink ?? (autoDocumentLink && editable && receipts.length === 0 ? opener : null)
  const open = !!row && allocationAvailable(row)
  const outgoing = !!row && row.amount < 0
  const liabilityResource = useBookkeepingResource<BankCandidates>(owner, editable && open && outgoing ? `/v1/bookings/bank-transactions/${encodeURIComponent(bankId)}/candidates` : null, candidateRevision)
  const liabilities = liabilityResource.data?.bank_id === bankId && Array.isArray(liabilityResource.data.liabilities) ? liabilityResource.data.liabilities.filter(validLiability) : []
  const exactLiability = liabilities.find((item) => item.matches_remainder) ?? null
  const paymentsMissingReceipt = row && !archived ? paymentsWithoutReceipt(row) : []
  const kontierungOpener = kontierung ?? (restAfterSettle && row && row.entries.length > restAfterSettle.entries && allocationAvailable(row) ? restAfterSettle.opener : null)
  const status = row ? bankingStatus({ ...row, has_documents: row.has_documents ?? receipts.length > 0 }) : null
  const entryById = new Map((row?.entries ?? []).map((entry) => [entry.id, entry]))
  const pendingCommand = !!row && (hasPendingInvoiceAssignment(owner, row.id) || hasPendingBankCommand("entry-assignment", owner, row.id) || hasPendingBankCommand("kontierung", owner, row.id) || hasPendingBankCommand("settlement", owner, row.id))

  function refresh() {
    detail.refresh()
    setCandidateRevision((value) => value + 1)
    setPostingPending(hasPendingPosting())
    onChanged()
  }
  function documentActionFocus() {
    return window.document.getElementById("transaction-document-action") ?? window.document.getElementById("transaction-detail-amount")
  }

  return <BookkeepingDrawer
    title={row ? (counterpartyLabel(row) || "Umsatz ohne Gegenpartei") : "Umsatz"}
    description={row ? [formatDate(row.booking_date), row.bank_account?.name].filter(Boolean).join(", ") : ""}
    opener={opener}
    onClosed={onClosed}
    finalFocus={removed ? () => window.document.getElementById("transactions-title") ?? window.document.getElementById("bookkeeping-title") : undefined}
  >
    {postingPending && <Alert><AlertTitle>Festschreibung noch nicht bestätigt</AlertTitle><AlertDescription>Prüfe den offenen Auftrag dieser Sitzung.<Button variant="outline" className="h-auto min-h-8 w-fit whitespace-normal" onClick={(event) => setPosting({ ids: [], opener: event.currentTarget })}><LockKeyholeIcon data-icon="inline-start" />Offenen Auftrag prüfen</Button></AlertDescription></Alert>}
    <ResourceState
      loading={detail.loading && !row}
      error={detail.error ?? (!detail.loading && !row ? "Der Umsatz konnte nicht geladen werden." : null)}
      empty={false}
      onRetry={detail.refresh}
      emptyTitle="Umsatz nicht gefunden"
      emptyDescription="Dieser Umsatz ist in diesem Unternehmen nicht verfügbar."
    >
      {row && <>
        <BookkeepingDrawerActions>{!archived && <div className="mr-auto flex min-w-0 flex-col gap-3"><RemovalAction resource="bookings" owner={owner} record={{ ...row, archived }} label="Umsatz" wording={{ action: "Umsatz zurücknehmen", done: "Umsatz zurückgenommen" }}
          description={bankRemovalDescription}
          finalFocus={() => window.document.getElementById("transaction-detail-amount")}
          disabled={!!posting || !!kontierungOpener || !!invoiceAssign || !!entryAssign || !!settle || !!paymentDocument || !!linkOpener || pendingCommand}
          onRemoved={() => { setRemoved(true); refresh() }} /></div>}</BookkeepingDrawerActions>
        <BookkeepingDrawerActions>
          <Tooltip>
            <TooltipTrigger render={<Button variant="outline" size="icon" aria-label="Umsatz neu laden" disabled={detail.loading} onClick={refresh} />}><RefreshCwIcon /></TooltipTrigger>
            <TooltipContent>Neu laden</TooltipContent>
          </Tooltip>
        </BookkeepingDrawerActions>

        <section aria-label="Überblick" className="flex flex-col gap-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <p id="transaction-detail-amount" tabIndex={-1} className={cn("text-2xl font-semibold tabular-nums outline-none", row.amount < 0 && "text-destructive")}>{formatMoney(row.amount, row.currency)}</p>
            <div className="flex flex-wrap gap-1.5">
              {archived ? <Badge variant="outline">Zurückgenommen</Badge>
                : status && <Badge variant={status.done ? "secondary" : "outline"} className="h-auto max-w-full whitespace-normal">{status.label}</Badge>}
            </div>
          </div>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-3">
            <div className="flex flex-col gap-0.5"><dt className="text-muted-foreground">Buchungsdatum</dt><dd className="tabular-nums">{formatDate(row.booking_date)}</dd></div>
            <div className="order-last col-span-2 flex min-w-0 flex-col gap-0.5 sm:order-none sm:col-span-1"><dt className="text-muted-foreground">Bankkonto</dt><dd className="break-words">{row.bank_account?.name || "Nicht zugeordnet"}</dd></div>
            <div className="flex flex-col gap-0.5"><dt className="text-muted-foreground">Noch zuzuordnen</dt><dd className="font-medium tabular-nums">{formatMoney(row.remainder, row.currency)}</dd></div>
            <div className="col-span-2 flex min-w-0 flex-col gap-0.5 sm:col-span-3"><dt className="text-muted-foreground">Verwendungszweck</dt><dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{maskCardNumbers(row.purpose || row.notes) || "Nicht übermittelt"}</dd></div>
          </dl>
        </section>
        {row.allocation_valid === false && <Alert variant="destructive"><AlertTitle>Zuordnungsstand ungültig</AlertTitle><AlertDescription>Prüfe Konten und bestehende Zuordnungen. Lege keine zusätzliche Buchung an, um den Status zu korrigieren.</AlertDescription></Alert>}
        {allocation?.evidence === "missing" && <Alert role="status"><AlertTitle>Bankoriginal fehlt</AlertTitle><AlertDescription>Der Abruf dieses Umsatzes ist nicht als Original gespeichert. Ein Beleg ersetzt das nicht.</AlertDescription></Alert>}
        {!archived && status && (status.kind === "until_close" || status.kind === "missing_document") && <Item variant="muted" size="sm" className="flex-wrap">
          <ItemMedia variant="icon"><CalendarCheckIcon /></ItemMedia>
          <ItemContent className="min-w-0">
            <ItemTitle>{status.kind === "until_close" ? "Zugeordnet und belegt" : "Zugeordnet, Beleg fehlt"}</ItemTitle>
            <ItemDescription className="line-clamp-none">{status.kind === "until_close" ? "Festgeschrieben wird mit dem Monatsabschluss." : paymentsMissingReceipt.length ? "Hänge die Rechnung an die Zahlung, dann ist der Umsatz bereit für den Monatsabschluss." : "Ordne einen Beleg zu, dann ist der Umsatz bereit für den Monatsabschluss."}</ItemDescription>
          </ItemContent>
          <ItemActions>{status.kind === "missing_document" && editable && paymentsMissingReceipt.length > 0
            ? <Button size="sm" className="h-auto min-h-7 whitespace-normal" disabled={pendingCommand} onClick={(event) => setPaymentDocument(event.currentTarget)}><FileTextIcon data-icon="inline-start" />Rechnungsbeleg an Zahlung hängen</Button>
            : <Link href={monthCloseHref(row.booking_date)} className={buttonVariants({ variant: "outline", size: "sm" })}>Monat abschließen</Link>}</ItemActions>
        </Item>}

        <Separator />
        <section aria-labelledby="transaction-documents-title" className="flex min-w-0 flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <h3 id="transaction-documents-title" className="font-medium">Belege</h3>
            {receipts.length > 0 && editable && <Button id="transaction-document-action" variant="ghost" size="sm" onClick={(event) => setDocumentLink(event.currentTarget)}><PlusIcon data-icon="inline-start" />Weiterer Beleg</Button>}
          </div>
          {receipts.length ? <ItemGroup className="gap-2">{receipts.map((doc) => <Item key={doc.id} variant="outline" size="sm">
            <ItemMedia variant="icon"><FileTextIcon /></ItemMedia>
            <ItemContent className="min-w-0">
              <ItemTitle>Beleg {shortReceiptNumber(doc.number) || "ohne Nummer"}</ItemTitle>
              <ItemDescription className="line-clamp-2 [overflow-wrap:anywhere]">{doc.via_booking_id ? `über Buchung ${shortReceiptNumber(bookingText(entryById.get(doc.via_booking_id)?.notes)) || "ohne Buchungstext"}` : doc.filename}</ItemDescription>
            </ItemContent>
            <ItemActions>
              <span className="text-xs text-muted-foreground tabular-nums">{formatDate(doc.date)}</span>
              <Button variant="outline" size="sm" onClick={(event) => setDocument({ id: doc.id, opener: event.currentTarget })}>Öffnen</Button>
            </ItemActions>
          </Item>)}</ItemGroup>
            : row.has_documents ? <Item variant="outline" size="sm">
              <ItemMedia variant="icon"><FileTextIcon /></ItemMedia>
              <ItemContent className="min-w-0">
                <ItemTitle>Belegt durch die Rechnung</ItemTitle>
                <ItemDescription className="truncate">{row.entries.map((entry) => bookingText(entry.notes)).filter(Boolean).join(", ") || "Rechnungszahlung"}</ItemDescription>
              </ItemContent>
            </Item>
            : <Empty className="border p-5">
              <EmptyHeader>
                <EmptyMedia variant="icon"><FileUpIcon /></EmptyMedia>
                <EmptyTitle>Noch kein Beleg</EmptyTitle>
                <EmptyDescription>Lade die Rechnung oder Quittung hoch oder wähle einen vorhandenen Beleg.</EmptyDescription>
              </EmptyHeader>
              {editable && <EmptyContent><Button id="transaction-document-action" onClick={(event) => setDocumentLink(event.currentTarget)}><FileUpIcon data-icon="inline-start" />Beleg zuordnen</Button></EmptyContent>}
            </Empty>}
        </section>

        {editable && (open || pendingCommand) && <>
          <Separator />
          <section aria-labelledby="transaction-assign-title" className="flex min-w-0 flex-col gap-3">
            <h3 id="transaction-assign-title" className="font-medium">Verbuchen</h3>
            <ItemGroup className="gap-2">
              {outgoing ? <Item variant={exactLiability ? "outline" : "outline"} size="sm" className={cn(exactLiability && "border-foreground/30")}>
                <ItemContent className="min-w-0">
                  <ItemTitle>Verbindlichkeit ausgleichen</ItemTitle>
                  <ItemDescription className="break-words">{exactLiability ? `${liabilityLabel(exactLiability)} über ${formatMoney(exactLiability.open_amount, exactLiability.currency)} ist offen.` : liabilities.length ? `${liabilities.length === 1 ? "1 offene Verbindlichkeit" : `${liabilities.length} offene Verbindlichkeiten`}, keine mit genau diesem Betrag.` : "Zahlung zu einer erfassten Eingangsrechnung."}</ItemDescription>
                </ItemContent>
                <ItemActions><Button variant={exactLiability ? "default" : "outline"} size="sm" disabled={(!open || (!liabilities.length && !liabilityResource.loading)) && !hasPendingBankCommand("settlement", owner, row.id)} aria-label="Verbindlichkeit ausgleichen" onClick={(event) => setSettle(event.currentTarget)}>Ausgleichen</Button></ItemActions>
              </Item>
                : <Item variant="outline" size="sm">
                  <ItemContent><ItemTitle>Rechnung zuordnen</ItemTitle><ItemDescription>Zahlungseingang zu einer gestellten Rechnung.</ItemDescription></ItemContent>
                  <ItemActions><Button variant="outline" size="sm" disabled={(!open || row.allocated !== 0 || row.entries.length > 0) && !hasPendingInvoiceAssignment(owner, row.id)} aria-label="Rechnung zuordnen" onClick={(event) => setInvoiceAssign(event.currentTarget)}>Auswählen</Button></ItemActions>
                </Item>}
              <Item variant="outline" size="sm">
                <ItemContent><ItemTitle>Buchung zuordnen</ItemTitle><ItemDescription>Vorhandenen Buchungsentwurf mit gleichem Betrag verbinden.</ItemDescription></ItemContent>
                <ItemActions><Button variant="outline" size="sm" disabled={(!open || row.allocated !== 0 || row.entries.length > 0) && !hasPendingBankCommand("entry-assignment", owner, row.id)} aria-label="Buchung zuordnen" onClick={(event) => setEntryAssign(event.currentTarget)}>Auswählen</Button></ItemActions>
              </Item>
              <Item variant="outline" size="sm">
                <ItemContent>
                  <ItemTitle>Neu kontieren</ItemTitle>
                  <ItemDescription>Konto und Steuer selbst festlegen, als Entwurf.</ItemDescription>
                </ItemContent>
                <ItemActions><Button variant="outline" size="sm" disabled={!open && !hasPendingBankCommand("kontierung", owner, row.id)} aria-label="Neu kontieren" onClick={(event) => setKontierung(event.currentTarget)}>Kontieren</Button></ItemActions>
              </Item>
            </ItemGroup>
            {suggestionLoading ? <Skeleton className="h-12 w-full" />
              : currentSuggestion?.error ? <p className="text-xs text-muted-foreground">Kontierungsvorschlag nicht verfügbar: {currentSuggestion.error}</p>
                : currentSuggestion?.value && !currentSuggestion.value.missing ? <Item variant="muted" size="sm">
                  <ItemMedia variant="icon"><LightbulbIcon /></ItemMedia>
                  <ItemContent className="min-w-0">
                    <ItemTitle>Vorschlag aus früherer Buchung</ItemTitle>
                    <ItemDescription className="break-words">{currentSuggestion.value.tax_rate === null ? "Steuersatz offen." : `Steuersatz ${currentSuggestion.value.tax_rate} %.`} Übernehmen kannst du ihn beim Kontieren.</ItemDescription>
                    {currentSuggestion.value.source && <SourceLinks owner={owner} sources={[{ kind: "booking", id: currentSuggestion.value.source.id, label: currentSuggestion.value.source.label ?? "Frühere Buchung" }]} documents={[]} onSaved={refresh} />}
                  </ItemContent>
                </Item> : null}
          </section>
        </>}

        <Separator />
        <section aria-labelledby="transaction-entries-title" className="flex min-w-0 flex-col gap-3">
          <h3 id="transaction-entries-title" className="font-medium">Buchungen</h3>
          {row.entries.length ? <ItemGroup className="gap-2">{row.entries.map((entry) => <Item key={entry.id} variant="outline" size="sm" className="items-start">
            <ItemContent className="min-w-0 gap-1">
              <ItemTitle className="w-full min-w-0 [overflow-wrap:anywhere]">{shortReceiptNumber(bookingText(entry.notes)) || "Ohne Buchungstext"}</ItemTitle>
              <ItemDescription className="[overflow-wrap:anywhere]">Soll {accountLabel(entry.debit_account)}, Haben {accountLabel(entry.credit_account)}</ItemDescription>
              <SourceLinks owner={owner} sources={[{ kind: "booking", id: entry.id, label: entry.document_number || "im Journal" }]} documents={[]} onSaved={refresh} />
            </ItemContent>
            <ItemActions className="flex-col items-end gap-1">
              <span className="font-medium tabular-nums">{formatMoney(entry.amount, entry.currency)}</span>
              <Badge variant={entry.lifecycle === "posted" ? "secondary" : "outline"}>{lifecycleLabels[entry.lifecycle] ?? entry.lifecycle}</Badge>
              {entry.document_ids.length > 0 && <span className="text-xs text-muted-foreground">{entry.document_ids.length === 1 ? "1 Beleg" : `${entry.document_ids.length} Belege`}</span>}
            </ItemActions>
          </Item>)}</ItemGroup> : <p className="text-sm text-muted-foreground">Noch keine Buchung zugeordnet.</p>}
        </section>

        <Separator />
        <Collapsible className="flex min-w-0 flex-col gap-3">
          <CollapsibleTrigger render={<Button variant="ghost" className="group/details w-fit px-0 hover:bg-transparent" />}>
            Bankdetails und Herkunft<ChevronDownIcon data-icon="inline-end" className="transition-transform group-data-[panel-open]/details:rotate-180" />
          </CollapsibleTrigger>
          <CollapsibleContent className="flex min-w-0 flex-col gap-4">
            <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
              <div className="flex min-w-0 flex-col gap-0.5"><dt className="text-muted-foreground">Gegenpartei</dt><dd className="break-words">{row.counterparty_name || "Nicht übermittelt"}</dd></div>
              <div className="flex min-w-0 flex-col gap-0.5"><dt className="text-muted-foreground">IBAN</dt><dd className="break-all">{row.counterparty_iban || "Nicht übermittelt"}</dd></div>
              {counterpartyLabel(row) !== row.counterparty_name && <div className="flex min-w-0 flex-col gap-0.5"><dt className="text-muted-foreground">Bezeichnung der Bank</dt><dd className="break-words">{row.counterparty_name}</dd></div>}
            </dl>
            {allocation && allocation.reservedTax !== 0 && <p className="text-sm text-muted-foreground">{formatMoney(Math.abs(allocation.reservedTax), row.currency)} sind für Steuer aus Entwürfen reserviert.</p>}
            {(row.import_source || bankSources.length > 0) && <section className="flex min-w-0 flex-col items-start gap-2" aria-label="Bankimport-Nachweise">
              <h4 className="text-sm font-medium">Bankoriginal</h4>
              {bankSources.map((doc) => <Button key={doc.id} variant="link" className="h-auto max-w-full justify-start whitespace-normal p-0 text-left [overflow-wrap:anywhere]" onClick={(event) => setSourceDocument({ id: doc.id, opener: event.currentTarget })}><FileTextIcon data-icon="inline-start" />{bankSourceLabel(doc)}</Button>)}
              {row.import_source && <div className="flex flex-wrap gap-2">
                {!bankSources.some((doc) => doc.id === row.import_source!.document_id) && <Button variant="outline" size="sm" onClick={(event) => setSourceDocument({ id: row.import_source!.document_id, opener: event.currentTarget })}><FileTextIcon data-icon="inline-start" />Original ansehen</Button>}
                <Button variant="outline" size="sm" onClick={(event) => setImportOpener(event.currentTarget)}>Import ansehen</Button>
              </div>}
            </section>}
          </CollapsibleContent>
        </Collapsible>
      </>}
    </ResourceState>
    {row && editable && linkOpener && <TransactionDocumentLink owner={owner} row={row} opener={linkOpener} finalFocus={documentActionFocus} onSaved={() => { setDocumentLink(null); setAutoDocumentLink(false); refresh() }} onClosed={() => { setDocumentLink(null); setAutoDocumentLink(false) }} />}
    {!archived && row && kontierungOpener && <KontierungForm key={`${row.id}:${row.remainder}`} owner={owner} row={row} suggestion={currentSuggestion?.value ?? null} opener={kontierungOpener} onSaved={() => { setKontierung(null); setRestAfterSettle(null); refresh() }} onClosed={() => { setKontierung(null); setRestAfterSettle(null) }} />}
    {!archived && row && settle && <LiabilitySettleForm owner={owner} row={row} suggestion={currentSuggestion?.value ?? null} opener={settle} onSaved={(rest) => { const opener = settle; setSettle(null); if (rest) setRestAfterSettle({ entries: row.entries.length, opener }); refresh() }} onClosed={() => setSettle(null)} />}
    {!archived && row && paymentDocument && <PaymentDocumentForm owner={owner} row={row} opener={paymentDocument} onSaved={() => { setPaymentDocument(null); refresh() }} onClosed={() => setPaymentDocument(null)} />}
    {!archived && row && entryAssign && <EntryAssignForm owner={owner} row={row} opener={entryAssign} onSaved={() => { setEntryAssign(null); refresh() }} onClosed={() => setEntryAssign(null)} />}
    {!archived && row && invoiceAssign && <InvoiceAssignForm owner={owner} row={row} opener={invoiceAssign} onSaved={() => { setInvoiceAssign(null); refresh() }} onClosed={() => setInvoiceAssign(null)} />}
    {posting && <PostingDialog owner={owner} ids={posting.ids} opener={posting.opener} onSaved={refresh} onClosed={() => { setPosting(null); setPostingPending(hasPendingPosting()) }} />}
    {document && <BookkeepingDocumentDrawer owner={owner} documentId={document.id} opener={document.opener} onClosed={() => setDocument(null)} onSaved={refresh} />}
    {sourceDocument && <DocumentDrawer userId={owner.userId} documentId={sourceDocument.id} initialView="preview" opener={sourceDocument.opener} onClosed={() => setSourceDocument(null)} onSaved={refresh} />}
    {importOpener && row?.import_source && <ImportPreview userId={owner.userId} owner={owner} importId={row.import_source.run_id} filters={importFilters} opener={importOpener} onFiltersChange={setImportFilters} onClose={() => setImportOpener(null)} onCommitted={refresh} onRestored={refresh} />}
  </BookkeepingDrawer>
}
