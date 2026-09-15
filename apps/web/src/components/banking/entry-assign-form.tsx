"use client"

import { useEffect, useState } from "react"
import { BookkeepingDrawer } from "@/components/bookkeeping/bookkeeping-shared"
import { useBookkeepingResource } from "@/components/bookkeeping/use-bookkeeping-resource"
import { TaxDetails } from "@/components/taxes/tax-details"
import { useTaxCaseCatalog } from "@/components/taxes/use-tax-case-catalog"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from "@/components/ui/combobox"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Skeleton } from "@/components/ui/skeleton"
import { toast } from "@/components/ui/toast"
import { validBankDetail, type BankTransactionDetail, type EntryCandidate } from "@/lib/bank-transactions"
import { BookkeepingUiError, bookkeepingError, bookkeepingId, bookkeepingRequest, currentBookkeepingOwner, readJournal, sameIds, validJournal, type BookkeepingOwner, type JournalRow } from "@/lib/bookkeeping-api"
import { formatDate, formatMoney } from "@/lib/invoices"
import { taxRecord } from "@/lib/tax-model"
import { allocationAvailable, assertCommand, clearCommand, commandStorageKey, entryMatchesJournal, freeze, readBank, readCommand, requestSignal, sameBankSource, sameJournalFinancial, storeCommand, useBankCommand } from "./transaction-commands"

type Pending = { bank: BankTransactionDetail; entry: JournalRow; payload: { entry_id: string } }
const unresolved = "Die ursprüngliche Zuordnung ist noch ungeklärt. Nur den Stand dieser Buchung prüfen. Ein weiterer Schreibversuch oder eine andere Auswahl ist gesperrt."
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
  const [pending, setPending] = useState<Pending | null>(null)
  const [storageReady, setStorageReady] = useState(false)
  const { busy, error, setError, run } = useBankCommand(owner)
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
      throw new BookkeepingUiError("Die Buchung oder ihre Bankzuordnung stimmt nicht vollständig mit der bestätigten Auswahl überein. Nicht erneut zuordnen; den ursprünglichen Vorgang fachlich klären.")
    await currentBookkeepingOwner(owner.userId, owner, requestSignal(signal))
    signal.throwIfAborted()
    clearCommand(key, intent); setPending(null)
    toast.add({ title: "Buchung zugeordnet und zurückgelesen", description: "Betrag, Konten, Steuerangaben und Belege blieben unverändert. Es entstand keine neue Buchung oder Zahlung.", type: "success", timeout: 6000 })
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
        throw new BookkeepingUiError("Die Auswahl hat sich geändert. Bankquelle und Buchung erneut laden und prüfen. Es wurde keine Zuordnung gesendet.")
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
    })
  }
  const candidateItems = candidates.data?.bank_id === row.id && Array.isArray(candidates.data.items) ? candidates.data.items : []
  return <BookkeepingDrawer title={pending ? "Zuordnungsauftrag prüfen" : "Bestehende Buchung zuordnen"} description="Eine vorhandene, vollständig passende Buchung an diese Kontobewegung binden. Keine neue Buchung, keine neue Zahlung und keine Änderung am Betrag." opener={opener} onClosed={onClosed} busy={busy} dirty={!!pending}
    footer={pending ? <Button variant="outline" disabled={busy} onClick={() => run((signal) => confirm(pending, signal))}>Gespeicherten Stand prüfen</Button> : <Button disabled={busy || !storageReady || !available || !currentDetail || selectedDetail.loading} onClick={assign}>Buchung zuordnen</Button>}>
    {error && <Alert variant="destructive"><AlertTitle>Zuordnung nicht bestätigt</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
    {pending ? <Alert><AlertTitle>Ursprüngliche Buchung bleibt ausgewählt</AlertTitle><AlertDescription>{pending.entry.notes || pending.entry.document_number || "Entwurf"} · {formatMoney(pending.entry.amount, pending.entry.currency)}. {unresolved}<span className="block break-all text-xs">Buchung: {pending.payload.entry_id}</span></AlertDescription></Alert> : <>
      <Alert><AlertTitle>Nur vollständig passende Entwürfe</AlertTitle><AlertDescription>Betrag, Währung, Bankseite und Verwendung müssen passen. Bereits verbrauchte Quellen und festgeschriebene Buchungen werden nicht angeboten.</AlertDescription></Alert>
      {!available && <Alert><AlertTitle>Quelle nicht verfügbar</AlertTitle><AlertDescription>Für eine neue Zuordnung muss die Bankquelle unbenutzt sein. Offene Aufträge bleiben prüfbar.</AlertDescription></Alert>}
      <Field><FieldLabel htmlFor="entry-assign-select">Passender Entwurf</FieldLabel><FieldDescription>Suche nach Buchungstext, Belegnummer oder Datum.</FieldDescription>
        {candidates.loading ? <Skeleton className="h-10 w-full" /> : candidates.error ? <Alert variant="destructive"><AlertTitle>Kandidaten nicht geladen</AlertTitle><AlertDescription>{candidates.error}<Button variant="outline" onClick={() => { setSelected(null); setRevision((value) => value + 1) }}>Erneut laden</Button></AlertDescription></Alert>
          : !candidateItems.length ? <p className="text-sm text-muted-foreground">Kein vollständig passender Entwurf vorhanden.</p>
            : <Combobox items={candidateItems} value={selected} disabled={busy || !available || !storageReady} onValueChange={(value) => { setSelected(value); setError(null) }} itemToStringLabel={(entry) => entry.notes || entry.document_number || "Entwurf"} isItemEqualToValue={(a, b) => a.id === b.id} filter={(entry, query) => `${entry.notes} ${entry.document_number} ${entry.booking_date}`.toLocaleLowerCase("de-DE").includes(query.toLocaleLowerCase("de-DE"))}>
              <ComboboxInput id="entry-assign-select" placeholder="Entwurf suchen …" showClear /><ComboboxContent><ComboboxEmpty>Kein passender Entwurf gefunden.</ComboboxEmpty><ComboboxList>{(entry: EntryCandidate) => <ComboboxItem key={entry.id} value={entry}><div className="flex min-w-0 flex-col gap-1 py-1"><span className="break-words">{entry.notes || entry.document_number || "Entwurf ohne Text"}</span><span className="text-xs text-muted-foreground">{formatDate(entry.booking_date)} · {formatMoney(entry.amount, entry.currency)} · Belege: {entry.document_count}</span></div></ComboboxItem>}</ComboboxList></ComboboxContent>
            </Combobox>}
      </Field>
      {selectedDetail.error && <Alert variant="destructive"><AlertTitle>Buchung nicht bestätigt</AlertTitle><AlertDescription>{selectedDetail.error}</AlertDescription></Alert>}
      {currentDetail && <><p className="text-sm">{currentDetail.notes} · {formatMoney(currentDetail.amount, currentDetail.currency)} · {formatDate(currentDetail.booking_date)}</p><p className="text-sm">Soll {currentDetail.debit_account?.number} {currentDetail.debit_account?.name} · Haben {currentDetail.credit_account?.number} {currentDetail.credit_account?.name}</p><TaxDetails value={currentDetail} catalog={catalog.data} /></>}
    </>}
  </BookkeepingDrawer>
}
