"use client"

import { useEffect, useRef, useState } from "react"
import { BookkeepingDrawer } from "@/components/bookkeeping/bookkeeping-shared"
import { DocumentPreview } from "@/components/documents/document-preview"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Field, FieldContent, FieldDescription, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { rankReceiptCandidates, receiptFacts, type BankTransactionDetail, type BankTransactionEntry } from "@/lib/bank-transactions"
import { counterpartyLabel } from "@/lib/banking-display"
import { type BookkeepingOwner } from "@/lib/bookkeeping-api"
import { bookingText } from "@/lib/booking-labels"
import { confirmDocumentWrite, documentError, linkDocument, listDocuments, pendingDocumentWrite, type DocumentWrite } from "@/lib/document-api"
import { documentAmountLabel, documentDate, firstLine, hasDocumentOriginal, type DocumentRecord } from "@/lib/documents"
import { formatDate } from "@/lib/format"
import { formatMoney } from "@/lib/invoices"
import { ReceiptBadges } from "./transaction-document-link"

const shortList = 5

/**
 * Zahlungsbuchungen dieses Umsatzes ohne eigenen Rechnungsbeleg. Ältere
 * Zahlungen hängen nur am Bankoriginal; erst der Rechnungsbeleg an der
 * Zahlung macht den Ausgleich für den Server erkennbar.
 */
export function paymentsWithoutReceipt(row: BankTransactionDetail): BankTransactionEntry[] {
  const withReceipt = new Set((row.entry_documents ?? []).filter((doc) => doc.kind !== "bank_source").map((doc) => doc.booking_id))
  const open = row.entries.filter((entry) => entry.lifecycle === "draft" && !entry.archived && !withReceipt.has(entry.id))
  return open.filter((entry) => entry.posting_kind === "payment")
}

function bookedReceipt(doc: DocumentRecord) {
  return doc.links.some((link) => link.type === "booking")
}

function readPending(owner: BookkeepingOwner): { value: DocumentWrite | null; error: string | null } {
  try { return { value: pendingDocumentWrite(owner), error: null } }
  catch (error) { return { value: null, error: documentError(error) } }
}

/**
 * Rechnungsbeleg an eine vorhandene Zahlungsbuchung hängen. Reine
 * Verknüpfung über POST /v1/bookings/:id/documents, keine neue Buchung.
 */
export function PaymentDocumentForm({ owner, row, opener, onSaved, onClosed }: {
  owner: BookkeepingOwner
  row: BankTransactionDetail
  opener: HTMLElement
  onSaved: () => void
  onClosed: () => void
}) {
  const payments = paymentsWithoutReceipt(row)
  const [entryId, setEntryId] = useState<string | null>(null)
  const entry = payments.find((item) => item.id === (entryId ?? (payments.length === 1 ? payments[0].id : null))) ?? null
  const [docs, setDocs] = useState<{ list?: DocumentRecord[]; error?: string }>({})
  const [revision, setRevision] = useState(0)
  const [docId, setDocId] = useState<string | null>(null)
  const [showAll, setShowAll] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(() => readPending(owner))
  const action = useRef<AbortController | null>(null)
  const { userId, tenantId } = owner

  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])
    void listDocuments(userId, signal).then((result) => {
      if (controller.signal.aborted) return
      if (result.owner.userId !== userId || result.owner.tenantId !== tenantId) throw new Error("Konto oder Unternehmen gewechselt. Bitte die Seite neu laden.")
      setDocs({ list: result.documents })
    }).catch((cause) => { if (!controller.signal.aborted) setDocs({ error: documentError(cause) }) })
    return () => controller.abort()
  }, [userId, tenantId, revision])
  useEffect(() => () => action.current?.abort(), [])

  // Passende zuerst: Belegbetrag zur Zahlung (nur gleiche Währung), dann Gegenpartei und Datum.
  const target = { amount: entry?.amount ?? row.amount, date: row.booking_date, counterparty: counterpartyLabel(row), currency: entry?.currency ?? row.currency }
  const candidates = (docs.list ?? []).filter((doc) => doc.kind === "document" && !doc.archived && hasDocumentOriginal(doc) && !(entry && doc.links.some((link) => link.type === "booking" && link.id === entry.id)))
  // Ohne Belegbeträge zählt zusätzlich: Eine Rechnung, die schon an ihrer
  // Aufwandsbuchung hängt, ist eher die gesuchte als ein loser Zahlungsbeleg.
  const byFit = rankReceiptCandidates(candidates, target)
  const ranked = byFit.some((item) => item.amountDiff !== null) ? byFit
    : [...byFit].sort((a, b) => Number(b.amountMatch) - Number(a.amountMatch) || Number(b.counterpartyMatch) - Number(a.counterpartyMatch) || Number(bookedReceipt(b.doc)) - Number(bookedReceipt(a.doc)))
  const listed = showAll ? ranked : ranked.slice(0, shortList)
  const selected = ranked.find((item) => item.doc.id === docId)?.doc ?? null
  const blocked = !!pending.value || !!pending.error

  function run(work: (signal: AbortSignal) => Promise<DocumentRecord>, done: (saved: DocumentRecord) => void) {
    if (action.current) return
    const controller = new AbortController()
    action.current = controller
    setBusy(true)
    setError(null)
    void work(AbortSignal.any([controller.signal, AbortSignal.timeout(90000)])).then((saved) => {
      if (controller.signal.aborted) return
      setPending({ value: null, error: null })
      done(saved)
    }).catch((cause) => {
      if (controller.signal.aborted) return
      setError(documentError(cause))
      setPending(readPending(owner))
    }).finally(() => {
      if (action.current === controller) action.current = null
      if (!controller.signal.aborted) setBusy(false)
    })
  }

  function submit() {
    if (!entry || !selected || busy || blocked) return
    const paymentId = entry.id
    run((signal) => linkDocument(selected, paymentId, owner, signal), (saved) => {
      toast.add({ title: `Beleg ${saved.number} an die Zahlung gehängt`, type: "success", timeout: 5000 })
      onSaved()
    })
  }
  function recover() {
    const write = pending.value
    if (!write || busy) return
    run((signal) => confirmDocumentWrite(owner, signal), (saved) => {
      if (write.type === "link" && payments.some((item) => item.id === write.bookingId)) {
        toast.add({ title: `Beleg ${saved.number} an die Zahlung gehängt`, type: "success", timeout: 5000 })
        onSaved()
      } else {
        toast.add({ title: "Gespeicherten Stand bestätigt", type: "success", timeout: 5000 })
        setRevision((value) => value + 1)
      }
    })
  }

  return <BookkeepingDrawer title="Rechnungsbeleg an Zahlung hängen" description={`${counterpartyLabel(row) || "Umsatz"}, ${formatDate(row.booking_date)}, ${formatMoney(row.amount, row.currency)}`} opener={opener} onClosed={onClosed} busy={busy} dirty={!!selected}
    footer={pending.value ? <Button variant="outline" className="h-auto min-h-8 whitespace-normal" disabled={busy} onClick={recover}>{busy && <Spinner data-icon="inline-start" aria-hidden />}Offenen Auftrag prüfen</Button>
      : <Button disabled={!entry || !selected || busy || blocked} onClick={submit}>{busy && <Spinner data-icon="inline-start" aria-hidden />}{busy ? "Speichert …" : "Beleg anhängen"}</Button>}>
    {error && <Alert variant="destructive"><AlertTitle>Nicht angehängt</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
    {pending.value && <Alert role="status"><AlertTitle>Offener Belegauftrag aus dieser Sitzung</AlertTitle><AlertDescription>Prüfe zuerst den gespeicherten Stand. Erst danach lässt sich ein weiterer Beleg anhängen.</AlertDescription></Alert>}
    {pending.error && <Alert variant="destructive"><AlertTitle>Offener Auftrag nicht lesbar</AlertTitle><AlertDescription>{pending.error}</AlertDescription></Alert>}
    {!payments.length ? <p className="text-sm text-muted-foreground">Jede Zahlungsbuchung dieses Umsatzes hat schon einen Beleg.</p> : <>
      {payments.length > 1 ? <FieldSet>
        <FieldLegend variant="label">Zahlung</FieldLegend>
        <RadioGroup value={entry?.id ?? ""} onValueChange={(next) => { setEntryId(String(next)); setError(null) }} disabled={busy || blocked}>
          {payments.map((item) => <FieldLabel key={item.id} htmlFor={`payment-${item.id}`}>
            <Field orientation="horizontal">
              <RadioGroupItem value={item.id} id={`payment-${item.id}`} />
              <FieldContent className="min-w-0">
                <span className="font-medium [overflow-wrap:anywhere]">{bookingText(item.notes) || "Zahlung ohne Buchungstext"}</span>
                <FieldDescription className="tabular-nums">{formatMoney(item.amount, item.currency)}, Soll {item.debit_account?.number ?? "?"} an {item.credit_account?.number ?? "?"}</FieldDescription>
              </FieldContent>
            </Field>
          </FieldLabel>)}
        </RadioGroup>
      </FieldSet> : entry && <dl className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted-foreground">Zahlung</dt><dd className="text-right tabular-nums">{formatMoney(entry.amount, entry.currency)}</dd>
        <dd className="col-span-2 line-clamp-2 text-muted-foreground [overflow-wrap:anywhere]">{bookingText(entry.notes) || "Ohne Buchungstext"}</dd>
      </dl>}
      <FieldSet>
        <FieldLegend variant="label">Rechnungsbeleg</FieldLegend>
        <FieldDescription>Belege mit gleichem oder nahem Betrag stehen oben, Belege in anderer Währung nach Datum. Es entsteht keine neue Buchung.</FieldDescription>
        {!docs.list && !docs.error ? <Skeleton className="h-24 w-full" />
          : docs.error ? <Alert variant="destructive"><AlertTitle>Belege nicht geladen</AlertTitle><AlertDescription>{docs.error}<Button variant="outline" className="w-fit" onClick={() => { setDocs({}); setRevision((value) => value + 1) }}>Erneut laden</Button></AlertDescription></Alert>
            : !ranked.length ? <p className="text-sm text-muted-foreground">Keine Belege vorhanden. Lade die Rechnung unter Belege hoch.</p>
              : <RadioGroup value={docId ?? ""} onValueChange={(next) => { setDocId(String(next)); setError(null) }} disabled={busy || blocked || !entry}>
                {listed.map((fit) => {
                  const { doc, counterpartyMatch } = fit
                  const facts = receiptFacts(doc)
                  const total = facts.amount !== null ? documentAmountLabel(doc) : null
                  return <FieldLabel key={doc.id} htmlFor={`payment-document-${doc.id}`}>
                    <Field orientation="horizontal">
                      <RadioGroupItem value={doc.id} id={`payment-document-${doc.id}`} />
                      <FieldContent className="min-w-0">
                        <span className="flex flex-wrap items-center gap-1.5 font-medium">Beleg {doc.number || "ohne Nummer"}
                          <ReceiptBadges fit={fit} total={total} />
                          {counterpartyMatch && <Badge variant="outline">Gegenpartei passt</Badge>}
                          {doc.links.length > 0 && <Badge variant="secondary">verknüpft</Badge>}
                        </span>
                        <FieldDescription className="line-clamp-2 [overflow-wrap:anywhere]">{facts.counterparty || firstLine(doc.info) || doc.filename}</FieldDescription>
                        <FieldDescription className="tabular-nums">{[documentDate(doc.date), total].filter(Boolean).join(", ")}</FieldDescription>
                      </FieldContent>
                    </Field>
                  </FieldLabel>
                })}
              </RadioGroup>}
        {ranked.length > shortList && <Button variant="ghost" size="sm" className="w-fit" onClick={() => setShowAll((open) => !open)}>{showAll ? "Nur die passendsten zeigen" : `Alle Belege (${ranked.length})`}</Button>}
      </FieldSet>
      {selected && <div className="flex min-h-96 flex-col overflow-hidden rounded-lg border"><DocumentPreview key={selected.id} documentId={selected.id} file={null} owner={owner} /></div>}
    </>}
  </BookkeepingDrawer>
}
