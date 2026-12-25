"use client"

import { useEffect, useState } from "react"
import { BookkeepingDrawer } from "@/components/bookkeeping/bookkeeping-shared"
import { useBookkeepingResource } from "@/components/bookkeeping/use-bookkeeping-resource"
import { TaxDetails } from "@/components/taxes/tax-details"
import { useTaxCaseCatalog } from "@/components/taxes/use-tax-case-catalog"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from "@/components/ui/combobox"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Skeleton } from "@/components/ui/skeleton"
import { toast } from "@/components/ui/toast"
import { assignedAhead } from "@/lib/ahead"
import { validBankDetail, type BankTransactionDetail, type EntryCandidate } from "@/lib/bank-transactions"
import { BookkeepingUiError, bookkeepingError, bookkeepingId, bookkeepingRequest, currentBookkeepingOwner, readJournal, sameIds, validJournal, type BookkeepingOwner, type JournalRow } from "@/lib/bookkeeping-api"
import { formatDate, formatMoney } from "@/lib/invoices"
import { taxRecord } from "@/lib/tax-model"
import { allocationAvailable, assertCommand, clearCommand, commandStorageKey, entryMatchesJournal, freeze, readBank, readCommand, requestSignal, sameBankSource, sameJournalFinancial, storeCommand, useBankCommand } from "./transaction-commands"

type Pending = { bank: BankTransactionDetail; entry: JournalRow; payload: { entry_id: string } }
const unresolved = "Die Zuordnung ist noch ungeklärt. Prüfe den Stand dieser Buchung. Eine andere Auswahl oder ein neuer Versuch ist gesperrt."
function validPending(value: unknown, bankId: string): value is Pending {
  return taxRecord(value) && validBankDetail(value.bank, bankId) && taxRecord(value.payload) &&
    bookkeepingId(value.payload.entry_id) && validJournal(value.entry as JournalRow) &&
    (value.entry as JournalRow).id === value.payload.entry_id && (value.entry as JournalRow).lifecycle === "draft"
}
function candidateMatches(entry: EntryCandidate, journal: JournalRow) {
  return entry.id === journal.id && entry.lifecycle === "draft" && journal.lifecycle === "draft" &&
    entry.amount === journal.amount && entry.currency === journal.currency && entry.booking_date === journal.booking_date &&
    entry.notes === journal.notes && entry.document_number === journal.document_number && entry.posting_kind === journal.posting_kind &&
    entry.coa_id === (journal.debit_account?.id ?? null) && entry.counter_coa_id === (journal.credit_account?.id ?? null) &&
    entry.document_count === journal.documents.length && !journal.sources.some((source) => source.kind === "bank" || source.kind === "invoice")
}

export function EntryAssignForm({ owner, row, opener, onSaved, onClosed }: {
  owner: BookkeepingOwner; row: BankTransactionDetail; opener: HTMLElement; onSaved: () => void; onClosed: () => void;
}) {
  const [revision, setRevision] = useState(0)
  const [selected, setSelected] = useState<EntryCandidate | null>(null)
  const [stored, setPending] = useState<Pending | null>(null)
  const [storageReady, setStorageReady] = useState(false)
  const { busy, error, setError, run, aside } = useBankCommand(owner)
  const pending = aside ? null : stored
  const candidates = useBookkeepingResource<{ bank_id: string; items: EntryCandidate[] }>(owner, storageReady && !pending ? `/v1/bookings/bank-transactions/${encodeURIComponent(row.id)}/candidates` : null, revision)
  const selectedDetail = useBookkeepingResource<JournalRow>(owner, selected && !pending ? `/v1/bookings/journal/${encodeURIComponent(selected.id)}` : null)
  const catalog = useTaxCaseCatalog(owner.userId, owner)
  const key = commandStorageKey("entry-assignment", owner, row.id)
  const available = allocationAvailable(row) && row.allocated === 0 && row.entries.length === 0
  const currentDetail = selected && selectedDetail.data?.id === selected.id && validJournal(selectedDetail.data) && candidateMatches(selected, selectedDetail.data) ? selectedDetail.data : null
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

  async function confirm(intent: Pending, signal: AbortSignal) {
    assertCommand(key, intent)
    const [bank, journal] = await Promise.all([readBank(owner, row.id, signal), readJournal(owner, intent.payload.entry_id, requestSignal(signal))])
    const entry = bank.entries.find((item) => item.id === intent.payload.entry_id)
    const documents = [...new Set([...intent.entry.documents.map((doc) => doc.id), ...intent.bank.documents.map((doc) => doc.id)])]
    if (!entry) throw new BookkeepingUiError(unresolved)
    if (!sameBankSource(bank, intent.bank) || entry.parent_booking_id !== row.id || !sameJournalFinancial(journal, intent.entry) ||
      !entryMatchesJournal(entry, journal) || journal.posted_at !== null || !sameIds(entry.document_ids, intent.entry.documents.map((doc) => doc.id)) ||
      !sameIds(journal.documents.map((doc) => doc.id), documents) ||
      !sameIds(journal.sources.filter((source) => source.kind === "bank").map((source) => source.id), [row.id]) ||
      journal.sources.some((source) => source.kind === "invoice") || bank.entries.length !== 1 || bank.remainder !== 0 || bank.allocated !== bank.amount)
      throw new BookkeepingUiError("Buchung oder Bankzuordnung passen nicht zur bestätigten Auswahl. Ordne nicht erneut zu, sondern kläre den ursprünglichen Vorgang fachlich.")
    await currentBookkeepingOwner(owner.userId, owner, requestSignal(signal))
    signal.throwIfAborted()
    clearCommand(key, intent); setPending(null)
    toast.add({ title: "Buchung zugeordnet", description: "Betrag, Konten, Steuer und Belege bleiben unverändert. Es entstand keine neue Buchung oder Zahlung.", type: "success", timeout: 6000 })
    onSaved()
  }
  function assign() {
    if (!selected || !currentDetail || !available || pending || !storageReady || busy) return
    const choice = freeze(structuredClone({ selected, journal: currentDetail }))
    run(async (signal) => {
      await currentBookkeepingOwner(owner.userId, owner, requestSignal(signal))
      const existing = readCommand(key, (value): value is Pending => validPending(value, row.id))
      if (existing) { setPending(existing); await confirm(existing, signal); return }
      const [bank, journal] = await Promise.all([readBank(owner, row.id, signal), readJournal(owner, choice.selected.id, requestSignal(signal))])
      signal.throwIfAborted()
      if (!sameBankSource(bank, row) || !allocationAvailable(bank) || bank.allocated !== 0 || bank.entries.length !== 0 ||
        !candidateMatches(choice.selected, journal) || !sameJournalFinancial(journal, choice.journal) ||
        !sameIds(journal.documents.map((doc) => doc.id), choice.journal.documents.map((doc) => doc.id)))
        throw new BookkeepingUiError("Die Auswahl hat sich geändert, es wurde nichts zugeordnet. Lade die Entwürfe neu und wähle erneut.")
      const intent = freeze(structuredClone({ bank, entry: journal, payload: { entry_id: choice.selected.id } }))
      setPending(intent)
      storeCommand(key, intent)
      try {
        await bookkeepingRequest<unknown>(owner, `/v1/bookings/bank-transactions/${encodeURIComponent(row.id)}/entries`, requestSignal(signal, 60000), "POST", intent.payload)
      } catch (cause) {
        signal.throwIfAborted()
        if (cause instanceof BookkeepingUiError) throw cause
        // This command has no durable key. Recovery is strictly read-only.
      }
      await confirm(intent, signal)
    }, [assignedAhead(owner, row, {
      ...choice.journal, parent_booking_id: row.id, coa_id: choice.selected.coa_id, counter_coa_id: choice.selected.counter_coa_id,
      document_ids: choice.journal.documents.map((doc) => doc.id), allocation_effect: row.remainder,
    }, row.remainder)])
  }
  const candidateItems = candidates.data?.bank_id === row.id && Array.isArray(candidates.data.items) ? candidates.data.items : []
  const accountText = (account: { number: string; name: string } | null | undefined) => account ? `${account.number} ${account.name}` : "Nicht angegeben"
  return <BookkeepingDrawer aside={aside} title={pending ? "Zuordnungsauftrag prüfen" : "Bestehende Buchung zuordnen"} description="Bindet einen passenden Buchungsentwurf an diesen Umsatz. Es entsteht keine neue Buchung oder Zahlung, der Betrag bleibt gleich." opener={opener} onClosed={onClosed} busy={busy} dirty={!!pending}
    footer={pending ? <Button variant="outline" disabled={busy} onClick={() => run((signal) => confirm(pending, signal))}>Gespeicherten Stand prüfen</Button> : <Button disabled={busy || !storageReady || !available || !currentDetail || selectedDetail.loading} onClick={assign}>Buchung zuordnen</Button>}>
    {error && <Alert variant="destructive"><AlertTitle>Zuordnung nicht bestätigt</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
    {pending ? <>
      <Alert role="status"><AlertTitle>Offene Zuordnung aus dieser Sitzung</AlertTitle><AlertDescription><p>{unresolved}</p><p className="break-all text-xs">Buchung: {pending.payload.entry_id}</p></AlertDescription></Alert>
      <dl className="grid min-w-0 grid-cols-2 gap-3 text-sm">
        <div className="min-w-0"><dt className="text-muted-foreground">Buchung</dt><dd className="break-words">{pending.entry.notes || pending.entry.document_number || "Entwurf"}</dd></div>
        <div><dt className="text-muted-foreground">Betrag</dt><dd className="tabular-nums">{formatMoney(pending.entry.amount, pending.entry.currency)}</dd></div>
      </dl>
    </> : <>
      {!available && <Alert role="status"><AlertTitle>Umsatz bereits verwendet</AlertTitle><AlertDescription>Zuordnen geht nur bei einem noch nicht verwendeten Umsatz. Offene Aufträge kannst du weiter prüfen.</AlertDescription></Alert>}
      <FieldGroup>
        <Field><FieldLabel htmlFor="entry-assign-select">Passender Entwurf</FieldLabel><FieldDescription>Nur Entwürfe mit gleichem Betrag, gleicher Währung und Bankseite. Suche nach Text, Belegnummer oder Datum.</FieldDescription>
          {candidates.loading ? <Skeleton className="h-8 w-full" /> : candidates.error ? <Alert variant="destructive"><AlertTitle>Entwürfe nicht geladen</AlertTitle><AlertDescription>{candidates.error}<Button variant="outline" className="w-fit" onClick={() => { setSelected(null); setRevision((value) => value + 1) }}>Erneut laden</Button></AlertDescription></Alert>
            : !candidateItems.length ? <p className="text-sm text-muted-foreground">Kein passender Entwurf vorhanden.</p>
              : <Combobox items={candidateItems} value={selected} disabled={busy || !available || !storageReady} onValueChange={(value) => { setSelected(value); setError(null) }} itemToStringLabel={(entry) => entry.notes || entry.document_number || "Entwurf"} isItemEqualToValue={(a, b) => a.id === b.id} filter={(entry, query) => `${entry.notes} ${entry.document_number} ${entry.booking_date}`.toLocaleLowerCase("de-DE").includes(query.toLocaleLowerCase("de-DE"))}>
                <ComboboxInput id="entry-assign-select" placeholder="Entwurf suchen …" showClear /><ComboboxContent><ComboboxEmpty>Kein passender Entwurf gefunden.</ComboboxEmpty><ComboboxList>{(entry: EntryCandidate) => <ComboboxItem key={entry.id} value={entry}>
                  <div className="flex min-w-0 flex-1 items-start justify-between gap-3 py-1">
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="break-words font-medium">{entry.notes || entry.document_number || "Entwurf ohne Text"}</span>
                      <span className="break-words text-xs text-muted-foreground">{entry.notes && entry.document_number ? `${entry.document_number} vom ` : "Vom "}{formatDate(entry.booking_date)}</span>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-0.5 text-right">
                      <span className="tabular-nums">{formatMoney(entry.amount, entry.currency)}</span>
                      <span className="text-xs text-muted-foreground">{entry.document_count === 1 ? "1 Beleg" : `${entry.document_count} Belege`}</span>
                    </div>
                  </div>
                </ComboboxItem>}</ComboboxList></ComboboxContent>
              </Combobox>}
        </Field>
      </FieldGroup>
      {selectedDetail.error && <Alert variant="destructive"><AlertTitle>Buchung nicht bestätigt</AlertTitle><AlertDescription>{selectedDetail.error}</AlertDescription></Alert>}
      {currentDetail && <>
        <Card size="sm" className="shrink-0">
          <CardHeader><CardTitle className="break-words">{currentDetail.notes || currentDetail.document_number || "Entwurf ohne Text"}</CardTitle></CardHeader>
          <CardContent>
            <dl className="grid min-w-0 grid-cols-2 gap-3">
              <div className="min-w-0"><dt className="text-muted-foreground">Soll</dt><dd className="break-words">{accountText(currentDetail.debit_account)}</dd></div>
              <div className="min-w-0"><dt className="text-muted-foreground">Haben</dt><dd className="break-words">{accountText(currentDetail.credit_account)}</dd></div>
              <div><dt className="text-muted-foreground">Betrag</dt><dd className="tabular-nums">{formatMoney(currentDetail.amount, currentDetail.currency)}</dd></div>
              <div><dt className="text-muted-foreground">Buchungsdatum</dt><dd>{formatDate(currentDetail.booking_date)}</dd></div>
            </dl>
          </CardContent>
        </Card>
        <TaxDetails value={currentDetail} catalog={catalog.data} />
      </>}
    </>}
  </BookkeepingDrawer>
}
