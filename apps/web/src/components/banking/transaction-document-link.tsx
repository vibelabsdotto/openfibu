"use client"

import { useEffect, useRef, useState } from "react"
import { FileUpIcon, LinkIcon } from "lucide-react"
import { BookkeepingDrawer } from "@/components/bookkeeping/bookkeeping-shared"
import { DocumentFileField } from "@/components/documents/document-file-field"
import { DocumentPreview } from "@/components/documents/document-preview"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from "@/components/ui/combobox"
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { confirmDocumentWrite, createDocument, documentError, linkDocument, listDocuments, pendingDocumentWrite, type DocumentWrite } from "@/lib/document-api"
import { documentAmountLabel, documentDate, documentFileIssue, firstLine, hasDocumentOriginal, isDocumentDate, type DocumentRecord } from "@/lib/documents"
import { shortReceiptNumber } from "@/lib/booking-labels"
import { rankReceiptCandidates, receiptFacts, type BankTransactionDetail, type ReceiptFit } from "@/lib/bank-transactions"
import { counterpartyLabel } from "@/lib/banking-display"
import { type BookkeepingOwner } from "@/lib/bookkeeping-api"
import { formatDate, formatMinor } from "@/lib/format"

type Mode = "upload" | "existing"
type Fit = ReceiptFit<DocumentRecord>

const closeDays = 7

function readPending(owner: BookkeepingOwner): { value: DocumentWrite | null; error: string | null } {
  try { return { value: pendingDocumentWrite(owner), error: null } }
  catch (error) { return { value: null, error: documentError(error) } }
}

/** Markierungen der Belegauswahl: Betrag passt/nah (gleiche Währung), andere Währung, Datum nah. */
export function ReceiptBadges({ fit, total }: { fit: Fit | undefined; total: string | null }) {
  if (!fit) return null
  return <>
    {fit.amountMatch ? <Badge className="tabular-nums">{total ? `passt: ${total}` : "Betrag passt"}</Badge>
      : fit.amountNear && total ? <Badge variant="outline" className="tabular-nums">nah: {total}</Badge>
      : fit.foreign && <Badge variant="outline">andere Währung</Badge>}
    {fit.days <= closeDays && <Badge variant="outline">Datum nah</Badge>}
  </>
}

/**
 * Beleg an einen Umsatz hängen: vorhandenen Beleg wählen oder neu hochladen.
 * Nutzt die bestehenden Beleg-Schreibwege (Upload, Verknüpfung) samt Rücklesung.
 */
export function TransactionDocumentLink({ owner, row, opener, finalFocus, onSaved, onClosed }: {
  owner: BookkeepingOwner
  row: BankTransactionDetail
  opener: HTMLElement
  finalFocus?: () => HTMLElement | null | false
  onSaved: () => void
  onClosed: () => void
}) {
  const [mode, setMode] = useState<Mode>("upload")
  const [docs, setDocs] = useState<{ list?: DocumentRecord[]; error?: string }>({})
  const [revision, setRevision] = useState(0)
  const [selected, setSelected] = useState<DocumentRecord | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [fileVersion, setFileVersion] = useState(0)
  const [date, setDate] = useState("")
  const [info, setInfo] = useState("")
  const [issues, setIssues] = useState<{ file?: string; date?: string }>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(() => readPending(owner))
  const action = useRef<AbortController | null>(null)
  const input = useRef<HTMLInputElement>(null)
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

  // Passende zuerst: gleicher Betrag, dann nahe Beträge (nur gleiche Währung), sonst Gegenpartei und Datum.
  const ranked = rankReceiptCandidates((docs.list ?? [])
    .filter((doc) => doc.kind === "document" && !doc.archived && hasDocumentOriginal(doc) && !doc.links.some((link) => link.type === "booking" && link.id === row.id)),
  { amount: row.amount, date: row.booking_date, counterparty: counterpartyLabel(row), currency: row.currency })
  const fits = new Map<string, Fit>(ranked.map((entry) => [entry.doc.id, entry]))
  const candidates = ranked.map((entry) => entry.doc)
  const fit = (doc: DocumentRecord) => fits.get(doc.id)
  const blocked = !!pending.value || !!pending.error
  const dirty = mode === "upload" ? !!file || !!date || !!info : !!selected

  function choose(files: FileList | File[]) {
    if (busy || blocked) return
    const chosen = files.length === 1 ? files[0] : null
    const issue = chosen ? documentFileIssue(chosen) : "Bitte genau eine Datei auswählen."
    setIssues((current) => ({ ...current, file: issue ?? undefined }))
    setFile(issue ? null : chosen)
    setFileVersion((value) => value + 1)
    if (issue && input.current) input.current.value = ""
  }
  function clearFile() {
    setFile(null)
    setFileVersion((value) => value + 1)
    if (input.current) input.current.value = ""
  }

  function run(work: (signal: AbortSignal) => Promise<DocumentRecord>, message: (document: DocumentRecord) => string, onFailure?: () => void) {
    if (action.current) return
    const controller = new AbortController()
    action.current = controller
    setBusy(true)
    setError(null)
    void work(AbortSignal.any([controller.signal, AbortSignal.timeout(90000)])).then((saved) => {
      if (controller.signal.aborted) return
      setPending({ value: null, error: null })
      toast.add({ title: message(saved), type: "success", timeout: 5000 })
      onSaved()
    }).catch((cause) => {
      if (controller.signal.aborted) return
      setError(documentError(cause))
      setPending(readPending(owner))
      onFailure?.()
    }).finally(() => {
      if (action.current === controller) action.current = null
      if (!controller.signal.aborted) setBusy(false)
    })
  }

  function submit() {
    if (busy || blocked) return
    if (mode === "existing") {
      if (selected) run((signal) => linkDocument(selected, row.id, owner, signal), (saved) => `Beleg ${saved.number} zugeordnet`)
      return
    }
    const next = { file: !file ? "Bitte eine Datei auswählen." : documentFileIssue(file) ?? undefined, date: !isDocumentDate(date) ? "Bitte das Datum auf dem Beleg angeben." : undefined }
    setIssues(next)
    if (next.file || next.date || !file) return
    let created: DocumentRecord | null = null
    run(async (signal) => {
      created = await createDocument(file, date, info, owner, signal)
      return linkDocument(created, row.id, owner, signal)
    }, (saved) => `Beleg ${saved.number} hochgeladen und zugeordnet`, () => {
      // The upload is confirmed but the link is not. Offer the saved document
      // for a separate, explicit link instead of uploading it a second time.
      const saved = created as DocumentRecord | null
      if (!saved) return
      setMode("existing")
      setSelected(saved)
      clearFile()
      setDate("")
      setInfo("")
      setRevision((value) => value + 1)
    })
  }

  function recover() {
    const write = pending.value
    if (!write || busy) return
    const controller = new AbortController()
    action.current = controller
    setBusy(true)
    setError(null)
    void confirmDocumentWrite(owner, AbortSignal.any([controller.signal, AbortSignal.timeout(60000)])).then((saved) => {
      if (controller.signal.aborted) return
      setPending({ value: null, error: null })
      if (write.type === "link" && write.bookingId === row.id) {
        toast.add({ title: `Beleg ${saved.number} zugeordnet`, type: "success", timeout: 5000 })
        onSaved()
      } else {
        toast.add({ title: "Gespeicherten Stand bestätigt", type: "success", timeout: 5000 })
        setRevision((value) => value + 1)
      }
    }).catch((cause) => { if (!controller.signal.aborted) setError(documentError(cause)) })
      .finally(() => {
        if (action.current === controller) action.current = null
        if (!controller.signal.aborted) setBusy(false)
      })
  }

  const submitLabel = mode === "upload" ? "Hochladen und zuordnen" : "Beleg zuordnen"
  return <BookkeepingDrawer title="Beleg zuordnen" description="Beleg für diesen Umsatz hochladen oder einen vorhandenen Beleg wählen." opener={opener} finalFocus={finalFocus} onClosed={onClosed} busy={busy} dirty={dirty}
    footer={<Button disabled={busy || blocked || (mode === "existing" ? !selected : false)} onClick={submit}>{busy ? <Spinner data-icon="inline-start" /> : mode === "upload" ? <FileUpIcon data-icon="inline-start" /> : <LinkIcon data-icon="inline-start" />}{busy ? "Wird gespeichert …" : submitLabel}</Button>}>
    <div className="flex flex-wrap items-baseline justify-between gap-2 rounded-lg bg-muted/50 px-3 py-2 text-sm">
      <span className="min-w-0 break-words font-medium">{row.counterparty_name || "Umsatz ohne Gegenpartei"}</span>
      <span className="flex items-baseline gap-3"><span className="text-muted-foreground tabular-nums">{formatDate(row.booking_date)}</span><span className="font-medium tabular-nums">{formatMinor(row.amount, row.currency)}</span></span>
    </div>
    {pending.error && <Alert variant="destructive"><AlertTitle>Offener Belegauftrag nicht lesbar</AlertTitle><AlertDescription>{pending.error}</AlertDescription></Alert>}
    {pending.value && <Alert variant="destructive"><AlertTitle>Ein Belegauftrag ist noch nicht bestätigt</AlertTitle><AlertDescription>
      <p>Er ist vielleicht schon gespeichert. Prüfe den Stand, bevor du etwas Neues hochlädst. Dabei wird nichts gesendet.</p>
      <p className="break-all text-xs">{pending.value.filename || "Beleg ohne Datei"}</p>
      <Button variant="outline" className="w-fit" disabled={busy} onClick={recover}>{busy && <Spinner data-icon="inline-start" />}Gespeicherten Stand prüfen</Button>
    </AlertDescription></Alert>}
    {error && <Alert variant="destructive"><AlertTitle>Nicht zugeordnet</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
    <ToggleGroup aria-label="Beleg wählen" className="max-w-full max-sm:w-full" variant="outline" spacing={0} data-horizontal="" value={[mode]} disabled={busy} onValueChange={(value: string[]) => { if (value[0] === "upload" || value[0] === "existing") { setMode(value[0]); setError(null) } }}>
      <ToggleGroupItem value="upload" className="text-muted-foreground aria-pressed:text-foreground max-sm:flex-1">Neuer Beleg</ToggleGroupItem>
      <ToggleGroupItem value="existing" className="text-muted-foreground aria-pressed:text-foreground max-sm:flex-1">Vorhandener Beleg{candidates.length ? ` (${candidates.length})` : ""}</ToggleGroupItem>
    </ToggleGroup>
    {mode === "upload" ? <FieldGroup>
      <DocumentFileField id="transaction-document-file" file={file} issue={issues.file} disabled={busy || blocked} inputRef={input} onChoose={choose} onClear={clearFile} />
      <Field data-invalid={!!issues.date}>
        <FieldLabel htmlFor="transaction-document-date">Belegdatum</FieldLabel>
        <Input id="transaction-document-date" type="date" className="sm:max-w-xs" required disabled={busy || blocked} value={date} aria-invalid={!!issues.date} onChange={(event) => { setDate(event.target.value); setIssues((current) => ({ ...current, date: undefined })) }} />
        {issues.date ? <FieldError>{issues.date}</FieldError> : <FieldDescription>Datum auf dem Beleg, nicht das Buchungsdatum der Bank.</FieldDescription>}
      </Field>
      <Field>
        <FieldLabel htmlFor="transaction-document-info">Beschreibung</FieldLabel>
        <Textarea id="transaction-document-info" rows={2} disabled={busy || blocked} value={info} placeholder="Zum Beispiel: Hosting März" onChange={(event) => setInfo(event.target.value)} />
      </Field>
      {file && <div className="flex min-h-96 flex-col overflow-hidden rounded-lg border"><DocumentPreview key={fileVersion} file={file} owner={owner} /></div>}
    </FieldGroup> : <FieldGroup>
      <Field>
        <FieldLabel htmlFor="transaction-document-select">Beleg</FieldLabel>
        <FieldDescription>Belege mit gleichem oder nahem Betrag stehen oben. Belege in anderer Währung ordnet die Liste nach Datum.</FieldDescription>
        {!docs.list && !docs.error ? <Skeleton className="h-10 w-full" /> : docs.error ? <Alert variant="destructive"><AlertTitle>Belege nicht geladen</AlertTitle><AlertDescription>{docs.error}<Button variant="outline" className="w-fit" onClick={() => { setDocs({}); setRevision((value) => value + 1) }}>Erneut laden</Button></AlertDescription></Alert>
          : !candidates.length ? <p className="text-sm text-muted-foreground">Keine passenden Belege vorhanden. Lade den Beleg neu hoch.</p>
            : <Combobox items={candidates} value={selected} disabled={busy || blocked} onValueChange={(value) => { setSelected(value); setError(null) }}
              itemToStringValue={(doc) => doc.id} itemToStringLabel={(doc) => `${doc.number} ${receiptFacts(doc).counterparty || firstLine(doc.info) || doc.filename}`} isItemEqualToValue={(a, b) => a.id === b.id}
              filter={(doc, query) => `${doc.number} ${doc.filename} ${doc.info} ${receiptFacts(doc).counterparty ?? ""} ${doc.date} ${documentDate(doc.date)}`.toLocaleLowerCase("de-DE").includes(query.toLocaleLowerCase("de-DE"))}>
              <ComboboxInput id="transaction-document-select" placeholder="Nummer, Datei oder Beschreibung" showClear />
              <ComboboxContent><ComboboxEmpty>Kein Beleg gefunden.</ComboboxEmpty><ComboboxList>{(doc: DocumentRecord) => {
                const facts = receiptFacts(doc)
                const match = fit(doc)
                const total = facts.amount !== null ? documentAmountLabel(doc) : null
                return <ComboboxItem key={doc.id} value={doc}>
                  <div className="flex w-full min-w-0 items-start justify-between gap-3 py-1">
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="truncate">{facts.counterparty || firstLine(doc.info) || doc.filename}</span>
                      <span className="truncate text-xs text-muted-foreground">Beleg {shortReceiptNumber(doc.number)}, {documentDate(doc.date)}</span>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      {total && !match?.amountMatch && !match?.amountNear && <span className="text-xs tabular-nums text-muted-foreground">{total}</span>}
                      <div className="flex flex-wrap justify-end gap-1">
                        <ReceiptBadges fit={match} total={total} />
                        {doc.links.length > 0 && <Badge variant="secondary">verknüpft</Badge>}
                      </div>
                    </div>
                  </div>
                </ComboboxItem>
              }}</ComboboxList></ComboboxContent>
            </Combobox>}
      </Field>
      {selected && <div className="flex min-h-96 flex-col overflow-hidden rounded-lg border"><DocumentPreview key={selected.id} documentId={selected.id} file={null} owner={owner} /></div>}
    </FieldGroup>}
  </BookkeepingDrawer>
}
