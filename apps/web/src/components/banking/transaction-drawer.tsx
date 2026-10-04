"use client"
import { useRemovalPending } from "@/components/removal/removal-workflow"

import { useEffect, useMemo, useState } from "react"
import { FileTextIcon, LightbulbIcon, LockKeyholeIcon, PlusIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"

import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import {
  suggestionMissingLabels,
  type BankSuggestion,
} from "@/lib/bank-transactions"
import { bankingError } from "@/lib/banking-api"
import { bankingAllocationDetails, bankingAllocationLabel, bankingJournalLabels } from "@/lib/banking-display"
import { bookkeepingRequest, ownerKey, pendingPosting, type BookkeepingOwner } from "@/lib/bookkeeping-api"
import { formatDate, formatMoney } from "@/lib/invoices"
import { BookkeepingDrawer, BookkeepingDrawerActions, ResourceState } from "@/components/bookkeeping/bookkeeping-shared"
import { PostingDialog } from "@/components/bookkeeping/posting-dialog"
import { BookkeepingDocumentDrawer, SourceLinks } from "@/components/bookkeeping/bookkeeping-sources"
import { RecordRemoval } from "@/components/bookkeeping/record-removal"
import { KontierungForm } from "./kontierung-form"
import { EntryAssignForm } from "./entry-assign-form"
import { InvoiceAssignForm, hasPendingInvoiceAssignment } from "./invoice-assign-form"
import { allocationAvailable, hasPendingBankCommand } from "./transaction-commands"
import { useTransactionDetail } from "./transactions-table"
import { ImportPreview, type ImportFilters } from "./import-preview"
import { DocumentDrawer } from "@/components/documents/document-drawer"

const lifecycleLabels: Record<string, string> = { draft: "Entwurf", posted: "Festgeschrieben", reversed: "Storniert" }

function accountLabel(account: { number: string; name: string } | null) {
  return account ? `${account.number} ${account.name}` : "Nicht bestimmt"
}

/**
 * Detail-Drawer einer Kontobewegung: Bankdaten schreibgeschützt, Belege,
 * Zuordnungs- und Journalstand, Vorschlag sowie Neu-Kontierung als Entwurf.
 */
type TransactionDrawerProps = {
  owner: BookkeepingOwner
  bankId: string
  opener: HTMLElement
  onChanged: () => void
  onClosed: () => void
}
export function TransactionDrawer(props: TransactionDrawerProps) {
  const { userId, tenantId, sessionId } = props.owner
  const owner = useMemo(() => ({ userId, tenantId, sessionId }), [userId, tenantId, sessionId])
  return <TransactionDrawerSession key={`${ownerKey(owner)}:${props.bankId}`} {...props} owner={owner} />
}
function TransactionDrawerSession({ owner, bankId, opener, onChanged, onClosed }: TransactionDrawerProps) {
  const detail = useTransactionDetail(bankId, owner)
  const row = detail.data
  const allocation = bankingAllocationDetails(row)
  const receipts = row?.documents.filter((doc) => doc.kind !== "bank_source" && doc.id !== row.import_source?.document_id) ?? []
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
  const [importOpener, setImportOpener] = useState<HTMLElement | null>(null)
  const [importFilters, setImportFilters] = useState<ImportFilters>({ query: "", status: "all", accountId: "all" })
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

  function refresh() {
    detail.refresh()
    setPostingPending(hasPendingPosting())
    onChanged()
  }

  return <BookkeepingDrawer
    title={row ? (row.counterparty_name || "Kontobewegung ohne Gegenpartei") : "Kontobewegung"}
    description="Erfasste Bankbewegung: Quelle für Belege, Kontierung und Zuordnung. Der Bankkopf ist kein Journalentwurf."
    opener={opener}
    onClosed={onClosed}
    finalFocus={removed ? () => window.document.getElementById("transactions-title") ?? window.document.getElementById("bookkeeping-title") : undefined}
  >
    {postingPending && <Alert><AlertTitle>Festschreibung noch zu prüfen</AlertTitle><AlertDescription>Ein Auftrag dieser Sitzung ist noch offen. Den gespeicherten Stand prüfen.<Button variant="outline" className="h-auto min-h-8 w-fit whitespace-normal" onClick={(event) => setPosting({ ids: [], opener: event.currentTarget })}><LockKeyholeIcon data-icon="inline-start" />Offenen Auftrag prüfen</Button></AlertDescription></Alert>}
    <ResourceState
      loading={detail.loading && !row}
      error={detail.error ?? (!detail.loading && !row ? "Die Kontobewegung konnte nicht bestätigt werden." : null)}
      empty={false}
      onRetry={detail.refresh}
      emptyTitle="Kontobewegung nicht gefunden"
      emptyDescription="Diese Bankbewegung ist im aktuellen Mandanten nicht verfügbar."
    >
      {row && <>
        <BookkeepingDrawerActions><RecordRemoval resource="bookings" owner={owner} record={{ ...row, archived }} label="Kontobewegung"
          description="Die Kontobewegung wird aus der aktiven Liste entfernt. Zugeordnete, noch nicht festgeschriebene Buchungsentwürfe werden nur von der Bankquelle gelöst, nicht gelöscht. Festgeschriebene oder stornierte Buchungen bleiben geschützt. Originale und Historie bleiben erhalten."
          disabled={!!posting || !!kontierung || !!invoiceAssign || !!entryAssign || hasPendingInvoiceAssignment(owner, row.id) || hasPendingBankCommand("entry-assignment", owner, row.id) || hasPendingBankCommand("kontierung", owner, row.id)}
          onRemoved={() => { setRemoved(true); refresh() }} /></BookkeepingDrawerActions>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex flex-wrap gap-2">
            {archived && <Badge variant="outline">Archiviert</Badge>}
            <Badge variant="outline" className="h-auto max-w-full whitespace-normal">{bankingAllocationLabel(row)}</Badge>
            <Badge variant={row.journal_status === "posted" ? "secondary" : "outline"} className="h-auto max-w-full whitespace-normal">{bankingJournalLabels[row.journal_status]}</Badge>
          </div>
          <p className={`text-xl font-semibold tabular-nums ${row.amount < 0 ? "text-destructive" : ""}`}>{formatMoney(row.amount, row.currency)}</p>
        </div>
        <dl className="grid gap-4 text-sm sm:grid-cols-2">
          <div><dt className="text-muted-foreground">Buchungsdatum</dt><dd>{formatDate(row.booking_date)}</dd></div>
          <div><dt className="text-muted-foreground">Bankkonto</dt><dd className="break-words">{row.bank_account?.name || "Nicht zugeordnet"}</dd></div>
          <div><dt className="text-muted-foreground">Gegenpartei</dt><dd className="break-words">{row.counterparty_name || "Nicht übermittelt"}</dd></div>
          <div><dt className="text-muted-foreground">Gegen-IBAN</dt><dd className="break-all">{row.counterparty_iban || "Nicht übermittelt"}</dd></div>
          <div className="sm:col-span-2"><dt className="text-muted-foreground">Verwendungszweck</dt><dd className="whitespace-pre-wrap break-words">{row.purpose || row.notes || "Nicht übermittelt"}</dd></div>
          <div><dt className="text-muted-foreground">Gebunden, einschließlich Steuerreservierung</dt><dd>{formatMoney(row.allocated, row.currency)}</dd></div>
          <div><dt className="text-muted-foreground">Für neue Kontierung verfügbar</dt><dd className="font-medium">{formatMoney(row.remainder, row.currency)}</dd></div>
          {allocation && <>
            <div><dt className="text-muted-foreground">Bankwirkung vorhandener Journalzeilen</dt><dd>{formatMoney(allocation.ledger, row.currency)}</dd></div>
            <div><dt className="text-muted-foreground">Zusätzlich reservierte Entwurfssteuer</dt><dd>{formatMoney(allocation.reservedTax, row.currency)}</dd></div>
          </>}
        </dl>
        {row.allocation_valid === false && <Alert variant="destructive"><AlertTitle>Zuordnungsstand nicht gültig</AlertTitle><AlertDescription>Der angezeigte Rest ist keine Freigabe. Konten und bestehende Zuordnungen prüfen; keine zusätzliche Buchung zur Statuskorrektur anlegen.</AlertDescription></Alert>}
        {row.remainder === 0 && <Alert><AlertTitle>Kein Betrag für eine neue Zuordnung verfügbar</AlertTitle><AlertDescription>Vorhandene Zuordnungen und gegebenenfalls reservierte Entwurfssteuer binden den Bankbetrag bereits. Festschreibung und Nachweise sind eigene Prüfungen. Eine weitere Buchung behebt keine Nachweislücke.</AlertDescription></Alert>}
        {allocation?.evidence === "missing" && <Alert><AlertTitle>Originalnachweis der Bankquelle offen</AlertTitle><AlertDescription>Ein verknüpftes Dokument allein bestätigt den Nachweisstatus nicht. Bereits festgeschriebene Zahlungszeilen bleiben festgeschrieben; der Gesamtstatus berücksichtigt zusätzlich den Nachweis dieser Bankquelle.</AlertDescription></Alert>}
        <p className="text-sm text-muted-foreground">Der Journal-Gesamtstatus enthält auch den Nachweisstatus. Den tatsächlichen Lebenszyklus jeder Buchung zeigt die Liste unten. Neue Entwürfe werden erst mit der Periodensperre festgeschrieben.</p>
        <p className="break-all text-xs text-muted-foreground">Kontobewegung: {row.id}</p>
        {(row.import_source || bankSources.length > 0) && <><Separator /><section className="flex min-w-0 flex-col items-start gap-3" aria-label="Bankimport-Nachweise">
          <h3 className="font-medium">Bankimport-Nachweise</h3>
          <p className="text-sm text-muted-foreground">Verknüpfte Bankoriginale, getrennt von Rechnungsbelegen.</p>
          {bankSources.map((doc) => <Button key={doc.id} variant="link" className="h-auto max-w-full justify-start whitespace-normal p-0 text-left [overflow-wrap:anywhere]" onClick={(event) => setSourceDocument({ id: doc.id, opener: event.currentTarget })}><FileTextIcon data-icon="inline-start" />{doc.filename || doc.number || "Original ansehen"}</Button>)}
          {row.import_source && <div className="flex flex-wrap gap-2">
            {!bankSources.some((doc) => doc.id === row.import_source!.document_id) && <Button variant="outline" onClick={(event) => setSourceDocument({ id: row.import_source!.document_id, opener: event.currentTarget })}><FileTextIcon data-icon="inline-start" />Original ansehen</Button>}
            <Button variant="link" className="h-auto whitespace-normal" onClick={(event) => setImportOpener(event.currentTarget)}>Zugehörigen Import ansehen</Button>
          </div>}
        </section></>}
        <Separator />
        <section className="flex min-w-0 flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-medium">Belege</h3>

          </div>
          {receipts.length ? <ul className="flex flex-col gap-2">{receipts.map((doc) => <li key={doc.id} className="flex flex-wrap items-center gap-2 text-sm">
            <Button variant="link" className="h-auto max-w-full whitespace-normal p-0 text-left" onClick={(event) => setDocument({ id: doc.id, opener: event.currentTarget })}>{doc.number || "Originalbeleg öffnen"}</Button>
            <span>{formatDate(doc.date)}</span>
            <span className="text-muted-foreground">{doc.filename}</span>
          </li>)}</ul> : <p className="text-sm text-muted-foreground">Kein Beleg verknüpft.</p>}
        </section>
        <Separator />
        {!archived && !removalPending && <section className="flex min-w-0 flex-col gap-3">
          <h3 className="font-medium">Kontierungsvorschlag</h3>
          {currentSuggestion?.error ? <Alert variant="destructive"><AlertTitle>Vorschlag nicht verfügbar</AlertTitle><AlertDescription>{currentSuggestion.error}</AlertDescription></Alert>
            : suggestionLoading && !currentSuggestion ? <Skeleton className="h-20 w-full" />
              : currentSuggestion?.value?.missing ? <Alert><AlertTitle>Kein belastbarer Vorschlag</AlertTitle><AlertDescription>{suggestionMissingLabels[currentSuggestion.value.missing] ?? currentSuggestion.value.missing}</AlertDescription></Alert>
                : currentSuggestion?.value ? <div className="flex flex-col gap-2 rounded-lg border p-3 text-sm">
                  <p className="flex items-center gap-2 font-medium"><LightbulbIcon data-icon="inline-start" />Historischer Kontierungshinweis</p>
                  <p className="break-words text-muted-foreground">{currentSuggestion.value.source?.label ?? "Quelle nicht benannt"}</p>
                  <p>Konto: {currentSuggestion.value.coa_id ?? "Nicht vorgeschlagen"} · Steuersatz: {currentSuggestion.value.tax_rate === null ? "Ungeklärt" : `${currentSuggestion.value.tax_rate} %`}</p>
                  <p className="text-muted-foreground">Gleiche IBAN oder gleicher Kontakt ist nur ein Hinweis. Geschäftsvorfall, Richtung, Währung und aktuelle Steuerbehandlung vor jeder Übernahme prüfen. Dieser Vorschlag speichert nichts.</p>
                  {currentSuggestion.value.source && <SourceLinks owner={owner} sources={[{ kind: "booking", id: currentSuggestion.value.source.id, label: "Historische Quelle prüfen" }]} documents={[]} onSaved={refresh} />}
                </div> : null}
        </section>}
        <Separator />
        <section className="flex min-w-0 flex-col gap-3">
          <h3 className="font-medium">Bestehende Buchungen dieser Bewegung</h3>
          {row.entries.length ? <ul className="flex flex-col gap-3">{row.entries.map((entry) => <li key={entry.id} className="flex flex-col gap-2 rounded-lg border p-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={entry.lifecycle === "posted" ? "secondary" : "outline"}>{lifecycleLabels[entry.lifecycle] ?? entry.lifecycle}</Badge>
                <span className="tabular-nums">{formatMoney(entry.amount, entry.currency)}</span>
              </div>

            </div>
            <p className="break-words">Soll {accountLabel(entry.debit_account)} · Haben {accountLabel(entry.credit_account)}</p>
            <p className="break-words text-xs text-muted-foreground">{entry.notes || "Ohne Buchungstext"} · Belege am Satz: {entry.document_ids.length}</p>
            <SourceLinks owner={owner} sources={[{ kind: "booking", id: entry.id, label: `${entry.document_number || "Buchung"} · Journal, Historie und Ursprünge` }]} documents={[]} onSaved={refresh} />
          </li>)}</ul> : <p className="text-sm text-muted-foreground">Keine Buchungen zugeordnet.</p>}
        </section>
        <BookkeepingDrawerActions>
          {!archived && !removalPending && <>
            <Button className="h-auto min-h-8 whitespace-normal" variant="outline" disabled={(!allocationAvailable(row) || row.amount <= 0 || row.allocated !== 0 || row.entries.length > 0) && !hasPendingInvoiceAssignment(owner, row.id)} onClick={(event) => setInvoiceAssign(event.currentTarget)}>Rechnung zuordnen</Button>
            <Button className="h-auto min-h-8 whitespace-normal" variant="outline" disabled={(!allocationAvailable(row) || row.allocated !== 0 || row.entries.length > 0) && !hasPendingBankCommand("entry-assignment", owner, row.id)} onClick={(event) => setEntryAssign(event.currentTarget)}>Buchung zuordnen</Button>
            <Button className="h-auto min-h-8 whitespace-normal" variant="outline" disabled={!allocationAvailable(row) && !hasPendingBankCommand("kontierung", owner, row.id)} onClick={(event) => setKontierung(event.currentTarget)}><PlusIcon data-icon="inline-start" />Neu kontieren</Button>
          </>}
          <Button variant="outline" disabled={!receipts.length} onClick={(event) => { if (receipts[0]) setDocument({ id: receipts[0].id, opener: event.currentTarget }) }}><FileTextIcon data-icon="inline-start" />Beleg ansehen</Button>
          <Button variant="outline" disabled={detail.loading} onClick={refresh}>Aktualisieren</Button>
        </BookkeepingDrawerActions>
      </>}
    </ResourceState>
    {!archived && row && kontierung && <KontierungForm owner={owner} row={row} suggestion={currentSuggestion?.value ?? null} opener={kontierung} onSaved={() => { setKontierung(null); refresh() }} onClosed={() => setKontierung(null)} />}
    {!archived && row && entryAssign && <EntryAssignForm owner={owner} row={row} opener={entryAssign} onSaved={() => { setEntryAssign(null); refresh() }} onClosed={() => setEntryAssign(null)} />}
    {!archived && row && invoiceAssign && <InvoiceAssignForm owner={owner} row={row} opener={invoiceAssign} onSaved={() => { setInvoiceAssign(null); refresh() }} onClosed={() => setInvoiceAssign(null)} />}
    {posting && <PostingDialog owner={owner} ids={posting.ids} opener={posting.opener} onSaved={refresh} onClosed={() => { setPosting(null); setPostingPending(hasPendingPosting()) }} />}
    {document && <BookkeepingDocumentDrawer owner={owner} documentId={document.id} opener={document.opener} onClosed={() => setDocument(null)} onSaved={refresh} />}
    {sourceDocument && <DocumentDrawer userId={owner.userId} documentId={sourceDocument.id} initialView="preview" opener={sourceDocument.opener} onClosed={() => setSourceDocument(null)} onSaved={refresh} />}
    {importOpener && row?.import_source && <ImportPreview userId={owner.userId} owner={owner} importId={row.import_source.run_id} filters={importFilters} opener={importOpener} onFiltersChange={setImportFilters} onClose={() => setImportOpener(null)} onCommitted={refresh} onRestored={refresh} />}
  </BookkeepingDrawer>
}
