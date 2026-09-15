"use client"

import { useEffect, useMemo, useState } from "react"
import { FileTextIcon, LightbulbIcon, LockKeyholeIcon, PlusIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import {
  allocationLabels, journalStatusLabels, suggestionMissingLabels,
  type BankSuggestion, type BankTransactionEntry,
} from "@/lib/bank-transactions"
import { bankingError } from "@/lib/banking-api"
import { bookkeepingRequest, ownerKey, type BookkeepingOwner } from "@/lib/bookkeeping-api"
import { formatDate, formatMoney } from "@/lib/invoices"
import { BookkeepingDrawer, ResourceState } from "@/components/bookkeeping/bookkeeping-shared"
import { PostingDialog } from "@/components/bookkeeping/posting-dialog"
import { BookkeepingDocumentDrawer } from "@/components/bookkeeping/bookkeeping-sources"
import { KontierungForm } from "./kontierung-form"
import { EntryAssignForm } from "./entry-assign-form"
import { InvoiceAssignForm, hasPendingInvoiceAssignment } from "./invoice-assign-form"
import { allocationAvailable, hasPendingBankCommand } from "./transaction-commands"
import { useTransactionDetail } from "./transactions-table"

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
    void bookkeepingRequest<unknown>(owner, `/v1/bookings/suggest?bank_id=${encodeURIComponent(bankId)}`, signal).then((value) => {
      if (!controller.signal.aborted) setSuggestion({ key: suggestionKey, value: value as BankSuggestion, error: null, loading: false })
    }).catch((cause) => {
      if (!controller.signal.aborted) setSuggestion({ key: suggestionKey, value: null, error: bankingError(cause), loading: false })
    })
    return () => controller.abort()
  }, [owner, bankId, row, suggestionKey])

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
          <Field><FieldLabel>Rechnung zuordnen</FieldLabel><FieldDescription>Zahlung zu einer bestehenden Ausgangsrechnung erfassen und buchen.</FieldDescription><Button className="h-auto min-h-8 w-fit whitespace-normal" variant="outline" disabled={(!allocationAvailable(row) || row.amount <= 0 || row.allocated !== 0 || row.entries.length > 0) && !hasPendingInvoiceAssignment(owner, row.id)} onClick={(event) => setInvoiceAssign(event.currentTarget)}>Rechnung zuordnen</Button></Field>
          <Field><FieldLabel>Bestehende Buchung zuordnen</FieldLabel><FieldDescription>Einen vorhandenen, vollständig passenden Entwurf ausdrücklich an diese Kontobewegung binden.</FieldDescription><Button className="h-auto min-h-8 w-fit whitespace-normal" variant="outline" disabled={(!allocationAvailable(row) || row.allocated !== 0 || row.entries.length > 0) && !hasPendingBankCommand("entry-assignment", owner, row.id)} onClick={(event) => setEntryAssign(event.currentTarget)}>Buchung zuordnen</Button></Field>
          <Field><FieldLabel>Neu kontieren</FieldLabel><FieldDescription>Belegten Vorgang prüfen und als Journalentwurf speichern.</FieldDescription><Button className="h-auto min-h-8 w-fit whitespace-normal" variant="outline" disabled={!allocationAvailable(row) && !hasPendingBankCommand("kontierung", owner, row.id)} onClick={(event) => setKontierung(event.currentTarget)}><PlusIcon data-icon="inline-start" />Neu kontieren</Button></Field>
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
