"use client"

import { useEffect, useRef, useState } from "react"
import { ArrowLeftIcon, BookOpenIcon, ChevronRightIcon, DownloadIcon, LinkIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Drawer, DrawerContent, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { PillTabs, PillTabsContent, PillTabsList, PillTabsTrigger } from "@/components/ui/pill-tabs"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { bankDocumentAhead, documentAhead, linkAhead, useAhead, type Ahead } from "@/lib/ahead"
import { documentQuery } from "@/lib/queries"
import { useResourceQuery } from "@/lib/resources"
import { useOwner } from "@/lib/use-session"
import { confirmDocumentWrite, createDocument, documentError, documentErrorField, downloadDocument, linkDocument, pendingDocumentDelete, pendingDocumentWrite, updateDocument, type DocumentDeletion, type DocumentOwner, type DocumentWrite } from "@/lib/document-api"
import { DOCUMENT_CURRENCIES, documentAmountCents, documentAmountInput, documentAmountWire, documentDate, documentFileIssue, documentReadyToBook, documentSize, hasDocumentOriginal, isDocumentDate, MAX_COUNTERPARTY_LENGTH, parseDocumentAmount, type DocumentBooking, type DocumentFields, type DocumentRecord, type DocumentView } from "@/lib/documents"
import { shortReceiptNumber } from "@/lib/booking-labels"
import { DocumentLinking, DocumentLinks } from "./document-linking"
import { DocumentFileField } from "./document-file-field"
import { DocumentPreview } from "./document-preview"

import { DocumentDelete, type DocumentDeleteGuard } from "./document-delete"
import { RelatedHints } from "@/components/bookkeeping/related-hints"

const nobody: DocumentOwner = { userId: "", tenantId: "" }
/** Open jobs of this sign-in; an unreadable one blocks the receipt. */
function openWork(owner: DocumentOwner | null): { deletion: DocumentDeletion | null; error: string | null } {
  try {
    if (owner) pendingDocumentWrite(owner)
    return { deletion: owner && pendingDocumentDelete(owner), error: null }
  } catch (cause) {
    return { deletion: null, error: documentError(cause) }
  }
}

/** `aside`: the write is running and its result already shows below. */
type Guard = { dirty: boolean; busy: boolean; uncertain: boolean; aside: boolean }
export function DocumentDrawer({ documentId, userId, initialView, opener, onClosed, onSaved, onBook }: {
  documentId?: string; userId: string; initialView: DocumentView; opener: HTMLElement; onClosed: () => void; onSaved: (message: string, deletedId?: string) => void; onBook?: (document: DocumentRecord, owner: DocumentOwner) => void
}) {
  const [open, setOpen] = useState(true)
  const [guard, setGuard] = useState<Guard>({ dirty: false, busy: false, uncertain: false, aside: false })
  const [discard, setDiscard] = useState(false)
  const [revision, setRevision] = useState(0)
  const deleted = useRef(false)
  const owner = useOwner(userId)
  const identityChanged = !owner
  const [work, setWork] = useState(() => openWork(owner))
  const deletion = work.deletion?.document.id === documentId ? work.deletion : null
  const detail = useResourceQuery(documentQuery(owner ?? nobody, documentId ?? ""), documentError, { revision, enabled: !!owner && !!documentId && !deletion })
  const current = deletion?.document ?? detail.data
  // The editor starts from a confirmed receipt. A later answer replaces it only while nothing is typed or running;
  // a save compares the receipt with the stored one anyway.
  const [shown, setDocument] = useState<DocumentRecord | null>(null)
  if (current && current !== shown && !guard.dirty && !guard.busy && !guard.uncertain) setDocument(current)
  const error = work.error ?? (shown ? null : detail.error)
  const loaded = !owner || work.error || (documentId && !shown) ? null : { owner, document: documentId ? shown! : undefined }
  useEffect(() => {
    if (!guard.dirty && !guard.busy && !guard.uncertain) return
    const prevent = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = "" }
    window.addEventListener("beforeunload", prevent)
    return () => window.removeEventListener("beforeunload", prevent)
  }, [guard])
  function close() {
    if (guard.busy && !identityChanged) return
    if (guard.dirty || guard.uncertain) setDiscard(true)
    else setOpen(false)
  }
  return <Drawer open={open && !guard.aside} swipeDirection="right" onOpenChange={(next, details) => { if (!next) { details.cancel(); close() } }} onOpenChangeComplete={(next) => { if (!next && !guard.aside) onClosed() }}>
    <DrawerContent keepMounted={open} className="h-dvh w-full max-w-full sm:w-[min(54rem,calc(100vw-3rem))] motion-reduce:transition-none" finalFocus={() => !deleted.current && opener.isConnected ? opener : document.getElementById("create-document")}>
      <DrawerHeader className="gap-2 p-4 pb-2 sm:p-6 sm:pb-2">
        <DrawerTitle className="break-words">{loaded?.document?.kind === "bank_source" ? "Bankimport-Nachweis" : documentId ? loaded?.document?.number ? `Beleg ${shortReceiptNumber(loaded.document.number)}` : "Beleg" : "Beleg hochladen"}</DrawerTitle>
        <DrawerDescription className="sr-only">{loaded?.document?.filename || "Beleg"}</DrawerDescription>
      </DrawerHeader>
      {identityChanged ? <div className="flex flex-1 flex-col gap-4 p-4 sm:p-6"><Alert variant="destructive"><AlertTitle>Konto gewechselt</AlertTitle><AlertDescription>Der Beleg ist ausgeblendet. Öffne die Seite im ursprünglichen Konto erneut.</AlertDescription></Alert><Button type="button" variant="outline" onClick={close}>Schließen</Button></div>
        : loaded ? <DocumentEditor key={`${loaded.owner.tenantId}:${loaded.owner.userId}:${loaded.owner.sessionId}:${documentId ?? "new"}:${loaded.document?.updated_at ?? ""}:${revision}`} initial={loaded.document} owner={loaded.owner} initialView={initialView} onGuard={setGuard} onClose={close} onBook={onBook && ((document) => { setOpen(false); onBook(document, loaded.owner) })} onSaved={(message, stepped, stay) => { if (!stay) setOpen(false); onSaved(message); if (stepped) onClosed() }} onDeleted={(message) => { deleted.current = true; setOpen(false); onSaved(message, documentId) }} />
          : <><div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4 sm:p-6">{error ? <Alert variant="destructive"><AlertTitle>Beleg nicht geladen</AlertTitle><AlertDescription>{error}<Button type="button" variant="outline" onClick={() => { setWork(openWork(owner)); setRevision((value) => value + 1) }}>Erneut laden</Button></AlertDescription></Alert> : <div role="status" aria-label="Beleg wird geladen" className="flex flex-col gap-6"><Skeleton className="h-10 w-2/3" /><Skeleton className="h-40 w-full" /><Skeleton className="h-28 w-full" /></div>}</div><Separator /><DrawerFooter className="flex-row justify-end p-4 sm:px-6"><Button variant="outline" onClick={close}>Schließen</Button></DrawerFooter></>}
      <AlertDialog open={discard} onOpenChange={setDiscard}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{guard.uncertain ? "Ungeklärten Auftrag schließen?" : "Änderungen verwerfen?"}</AlertDialogTitle><AlertDialogDescription>{guard.uncertain ? "Der Auftrag ist vielleicht schon gespeichert. Er bleibt in diesem Browser gesperrt, bis du den gespeicherten Stand geprüft hast." : "Deine Eingaben gehen verloren. Gespeicherte Belege bleiben unverändert."}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Weiter bearbeiten</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={() => { setDiscard(false); setOpen(false) }}>{guard.uncertain ? "Trotzdem schließen" : "Verwerfen"}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
    </DrawerContent>
  </Drawer>
}
function DocumentEditor({ initial, owner, initialView, onGuard, onClose, onSaved, onDeleted, onBook }: {
  initial?: DocumentRecord; owner: DocumentOwner; initialView: DocumentView; onGuard: (guard: Guard) => void; onClose: () => void; onSaved: (message: string, stepped: boolean, stay?: boolean) => void; onDeleted: (message: string) => void; onBook?: (document: DocumentRecord) => void
}) {
  const bankSource = initial?.kind === "bank_source"
  const archived = initial?.archived === true
  const [view, setView] = useState<DocumentView>(() => !initial || pendingDocumentDelete(owner) || ((bankSource || archived) && initialView === "link") ? "data" : initialView)
  const [uploaded, setUploaded] = useState<DocumentRecord | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [fileVersion, setFileVersion] = useState(0)
  const [date, setDate] = useState(initial?.date ?? "")
  // Bestätigter Serverstand. Nach „Beschreibung mitspeichern“ beim Verknüpfen
  // ersetzt er initial, damit ein zweiter Versuch nur noch verknüpft.
  const [current, setCurrent] = useState(initial)
  const [info, setInfo] = useState(initial?.info ?? "")
  const [counterparty, setCounterparty] = useState(initial?.counterparty ?? "")
  const [amount, setAmount] = useState(() => documentAmountInput(initial))
  const [currency, setCurrency] = useState(initial?.currency ?? "EUR")
  const [selected, setSelected] = useState<DocumentBooking | null>(null)
  const [pending, setPending] = useState<DocumentWrite | null>(() => pendingDocumentWrite(owner))
  const [deletion, setDeletion] = useState<DocumentDeleteGuard>(() => ({ busy: false, uncertain: !!pendingDocumentDelete(owner) }))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [issues, setIssues] = useState<{ file?: string; date?: string; counterparty?: string; amount?: string; currency?: string }>({})
  const action = useRef<AbortController | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const { aside, start, done, failed, active, gone } = useAhead()
  const downloads = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  // Initialwerte normalisiert vergleichen (null und "" gelten gleich), sonst wirkt ein frisch geöffneter Beleg geändert.
  const amountCents = parseDocumentAmount(amount)
  const savedCents = current ? documentAmountCents(current) : null
  const amountChanged = amountCents !== savedCents || (amountCents !== null && currency !== (current?.currency ?? "EUR"))
  const fieldsDirty = current ? counterparty.trim() !== (current.counterparty ?? "") || amountChanged : !!counterparty.trim() || !!amount.trim()
  const dirty = uploaded ? false : current ? info !== (current.info ?? "") || fieldsDirty : !!file || !!date || !!info || fieldsDirty
  const currencies = [...new Set([...DOCUMENT_CURRENCIES, ...(current?.currency ? [current.currency] : [])])].map((value) => ({ value, label: value }))
  const actionBusy = busy || deletion.busy
  const locked = actionBusy || !!pending || deletion.uncertain || archived
  const book = onBook && current && !locked && documentReadyToBook(current) ? () => onBook(current) : undefined
  useEffect(() => { onGuard({ dirty, busy: actionBusy, uncertain: !!pending || deletion.uncertain, aside }) }, [dirty, actionBusy, pending, deletion.uncertain, aside, onGuard])
  useEffect(() => {
    const urls = downloads.current
    return () => { if (!active()) action.current?.abort(); for (const [url, timer] of urls) { clearTimeout(timer); URL.revokeObjectURL(url) } }
  }, [active])
  async function download() {
    if (!initial || action.current) return
    const controller = new AbortController()
    action.current = controller
    setBusy(true)
    setError(null)
    try {
      const original = await downloadDocument(initial.id, owner, AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]))
      if (controller.signal.aborted) return
      const url = URL.createObjectURL(original.blob)
      downloads.current.set(url, setTimeout(() => { URL.revokeObjectURL(url); downloads.current.delete(url) }, 60000))
      const anchor = document.createElement("a")
      anchor.href = url
      anchor.download = original.filename
      document.body.append(anchor)
      try { anchor.click() } finally { anchor.remove() }
    } catch (error) { if (!controller.signal.aborted) setError(documentError(error)) }
    finally { if (!controller.signal.aborted) setBusy(false); if (action.current === controller) action.current = null }
  }
  function choose(files: FileList | File[]) {
    if (locked) return
    const selected = files.length === 1 ? files[0] : null
    const issue = selected ? documentFileIssue(selected) : "Bitte genau eine Datei je Beleg auswählen."
    setIssues((current) => ({ ...current, file: issue ?? undefined }))
    if (issue || !selected) {
      setFile(null)
      setFileVersion((value) => value + 1)
      if (input.current) input.current.value = ""
      return
    }
    setFile(selected)
    setFileVersion((value) => value + 1)
    setError(null)
  }
  async function run(work: (signal: AbortSignal) => Promise<DocumentRecord>, message: string | ((document: DocumentRecord) => string), changes?: Ahead[]) {
    if (action.current) return
    const controller = new AbortController()
    action.current = controller
    setBusy(true)
    setError(null)
    if (changes) start(controller, changes)
    try {
      const saved = await work(AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]))
      if (!controller.signal.aborted) {
        done(); setPending(null)
        // A new receipt that looks like another one stays open to show both.
        const twin = !initial && !!saved.duplicates?.length
        if (twin) setUploaded(saved)
        onSaved(typeof message === "function" ? message(saved) : message, !!changes && !gone(), twin)
      }
    } catch (error) {
      failed(documentError(error))
      if (!controller.signal.aborted) {
        const field = documentErrorField(error)
        if (field && view !== "link") setIssues((current) => ({ ...current, [field]: documentError(error) }))
        else setError(documentError(error))
        setPending(pendingDocumentWrite(owner))
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false)
      if (action.current === controller) action.current = null
    }
  }
  function fieldIssues() {
    return {
      counterparty: counterparty.trim().length > MAX_COUNTERPARTY_LENGTH ? `Höchstens ${MAX_COUNTERPARTY_LENGTH} Zeichen.` : undefined,
      amount: amountCents === undefined ? "Bitte so eingeben: 1.234,56" : undefined,
    }
  }
  // Nur geänderte Angaben senden. Eine Währung geht immer mit dem Betrag mit; ohne Betrag wird sie geleert.
  function changedFields(): Partial<DocumentFields> {
    if (!current || bankSource) return {}
    const changes: Partial<DocumentFields> = {}
    if (counterparty.trim() !== (current.counterparty ?? "")) changes.counterparty = counterparty.trim()
    if (amountChanged && amountCents !== undefined) {
      changes.total_amount_eur = documentAmountWire(amountCents)
      changes.currency = amountCents === null ? null : currency
    }
    return changes
  }
  /** The document with what is typed. */
  function edited(doc: DocumentRecord): DocumentRecord {
    const changes = changedFields()
    return {
      ...doc, info, ...(changes.counterparty === undefined ? {} : { counterparty: changes.counterparty }),
      ...(changes.total_amount_eur === undefined ? {} : { total_amount_eur: changes.total_amount_eur, total_amount: amountCents == null ? null : amountCents * 100, currency: changes.currency ?? null }),
    }
  }
  function save() {
    if (locked) return
    const found = fieldIssues()
    if (found.counterparty || found.amount) {
      setIssues((current) => ({ ...current, ...found }))
      setView("data")
      return
    }
    if (view === "link") {
      if (current && !bankSource && selected) {
        const withInfo = dirty
        const edit = { info, ...changedFields() }
        void run(async (signal) => {
          let base = current
          if (withInfo) { base = await updateDocument(current, edit, owner, signal); setCurrent(base) }
          return linkDocument(base, selected.id, owner, signal)
        }, withInfo ? "Angaben gespeichert und Beleg verknüpft" : "Beleg verknüpft", [
          ...(withInfo ? [documentAhead(owner, current.id, edited)] : []),
          linkAhead(owner, current.id, { type: "booking", booking_type: selected.type, id: selected.id, number: selected.document_number, date: selected.booking_date, label: selected.notes }),
          ...(selected.type === "bank" ? [bankDocumentAhead(owner, selected.id, current)] : []),
        ])
      }
      return
    }
    if (current) {
      if (dirty) { const edit = { info, ...changedFields() }; void run((signal) => updateDocument(current, edit, owner, signal), "Angaben gespeichert", [documentAhead(owner, current.id, edited)]) }
    } else {
      const next = { file: !file ? "Bitte eine Originaldatei auswählen." : documentFileIssue(file) ?? undefined, date: !isDocumentDate(date) ? "Bitte das tatsächliche Belegdatum angeben." : undefined }
      setIssues(next)
      if (next.file || next.date || !file) { setView("data"); return }
      const fields: Partial<DocumentFields> = { counterparty, total_amount_eur: documentAmountWire(amountCents ?? null), currency }
      void run((signal) => createDocument(file, date, info, owner, signal, fields), (saved) => saved.number ? `Beleg ${shortReceiptNumber(saved.number)} hochgeladen` : "Beleg hochgeladen")
    }
  }
  function clearFile() {
    setFile(null)
    setFileVersion((value) => value + 1)
    setIssues((current) => ({ ...current, file: undefined }))
    if (input.current) input.current.value = ""
  }
  const feedback = (error || pending || deletion.uncertain) && <Alert variant="destructive"><AlertTitle>{pending ? "Speicherung noch nicht bestätigt" : deletion.uncertain ? "Löschung noch nicht bestätigt" : "Nicht gespeichert"}</AlertTitle><AlertDescription>
    {error && <p className="break-words">{error}</p>}
    {deletion.uncertain && <p>Ein Löschauftrag ist noch offen. Prüfe den Löschstatus, bevor du weiter änderst.</p>}
    {pending && <><p>Der Vorgang ist vielleicht schon gespeichert. Lade nicht erneut hoch, sondern prüfe den gespeicherten Stand. Dabei wird nichts gesendet.</p><p className="break-all text-xs">{pending.filename || "Beleg ohne Originaldatei"}{pending.documentId && <span className="block">{pending.documentId}</span>}</p><Button type="button" variant="outline" className="h-auto min-h-8 whitespace-normal" disabled={busy} onClick={() => void run((signal) => confirmDocumentWrite(owner, signal), pending.type === "link" ? "Verknüpfung bestätigt" : "Gespeicherten Beleg bestätigt")}>{busy && <Spinner data-icon="inline-start" />}Gespeicherten Stand prüfen</Button></>}
  </AlertDescription></Alert>
  const infoField = <Field><FieldLabel htmlFor="document-info">Beschreibung</FieldLabel><Textarea id="document-info" value={info} disabled={locked} onChange={(event) => setInfo(event.target.value)} rows={3} placeholder={bankSource ? "Notiz zum Nachweis" : "Zum Beispiel: Hosting März, Laptop, Bahnticket"} /></Field>
  const structuredFields = !bankSource && <div className="grid grid-cols-[minmax(0,1fr)_6.5rem] items-start gap-3 @2xl/field-group:grid-cols-[minmax(0,1fr)_11rem_6.5rem]">
    <Field data-invalid={!!issues.counterparty} className="col-span-2 @2xl/field-group:col-span-1"><FieldLabel htmlFor="document-counterparty">Gegenpartei</FieldLabel><Input id="document-counterparty" autoComplete="off" value={counterparty} disabled={locked} aria-invalid={!!issues.counterparty} aria-describedby={issues.counterparty ? "document-counterparty-error" : undefined} placeholder="Zum Beispiel: Cloudflare" onChange={(event) => { setCounterparty(event.target.value); setIssues((current) => ({ ...current, counterparty: undefined })) }} />{issues.counterparty && <FieldError id="document-counterparty-error">{issues.counterparty}</FieldError>}</Field>
      <Field data-invalid={!!issues.amount}><FieldLabel htmlFor="document-amount">Betrag (brutto)</FieldLabel><Input id="document-amount" inputMode="decimal" autoComplete="off" className="tabular-nums" value={amount} disabled={locked} aria-invalid={!!issues.amount} aria-describedby={issues.amount ? "document-amount-error" : undefined} placeholder="0,00" onChange={(event) => { setAmount(event.target.value); setIssues((current) => ({ ...current, amount: undefined, currency: undefined })) }} onBlur={() => { if (parseDocumentAmount(amount) === undefined) setIssues((current) => ({ ...current, amount: "Bitte so eingeben: 1.234,56" })) }} />{issues.amount && <FieldError id="document-amount-error">{issues.amount}</FieldError>}</Field>
      <Field data-invalid={!!issues.currency}><FieldLabel htmlFor="document-currency">Währung</FieldLabel><Select items={currencies} value={currency} disabled={locked} onValueChange={(next) => { if (typeof next === "string") { setCurrency(next); setIssues((current) => ({ ...current, currency: undefined })) } }}><SelectTrigger id="document-currency" className="w-full min-w-0" aria-invalid={!!issues.currency}><SelectValue /></SelectTrigger><SelectContent alignItemWithTrigger={false}><SelectGroup>{currencies.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectGroup></SelectContent></Select>{issues.currency && <FieldError>{issues.currency}</FieldError>}</Field>
  </div>
  const twins = !bankSource && !archived && <RelatedHints owner={owner} issues={(current ?? initial)?.duplicates} />
  const createFields = <FieldGroup>
    <DocumentFileField id="document-file" file={file} issue={issues.file} disabled={locked} inputRef={input} onChoose={choose} onClear={clearFile} />
    <Field data-invalid={!!issues.date}><FieldLabel htmlFor="document-date">Belegdatum</FieldLabel><Input id="document-date" type="date" className="sm:max-w-xs" required disabled={locked} value={date} aria-invalid={!!issues.date} aria-describedby={issues.date ? "document-date-error" : "document-date-help"} onChange={(event) => { setDate(event.target.value); setIssues((current) => ({ ...current, date: undefined })) }} />{issues.date ? <FieldError id="document-date-error">{issues.date}</FieldError> : <FieldDescription id="document-date-help">Datum auf dem Beleg. Die Belegnummer vergibt OpenFibu beim Speichern.</FieldDescription>}</Field>
    {structuredFields}
    {infoField}
    {file && <div className="flex min-h-96 flex-col overflow-hidden rounded-lg border"><DocumentPreview key={fileVersion} file={file} owner={owner} /></div>}
  </FieldGroup>
  const dataFields = initial && <div className="flex flex-col gap-6">
    {twins}
    <dl className="grid gap-4 text-sm sm:grid-cols-3">
      {!bankSource && <div className="flex flex-col gap-1"><dt className="text-muted-foreground">Belegnummer</dt><dd className="break-all font-medium">{initial.number || "Ohne Nummer"}</dd></div>}
      <div className="flex flex-col gap-1"><dt className="text-muted-foreground">{bankSource ? "Nachweisdatum" : "Belegdatum"}</dt><dd>{documentDate(initial.date)}</dd></div>
      <div className="flex min-w-0 flex-col gap-1"><dt className="text-muted-foreground">Originaldatei</dt><dd className="break-all">{bankSource ? "Kontoauszug aus dem Bankabruf" : initial.filename || "Keine Datei"}{initial.bytes > 0 && <span className="block text-xs text-muted-foreground">{documentSize(initial.bytes)}</span>}</dd></div>
    </dl>
    {(archived || bankSource) && <div className="flex flex-wrap gap-2">{archived && <Badge variant="outline">Archiviert</Badge>}{bankSource && <Badge variant="outline">Bankimport-Nachweis, keine Rechnung</Badge>}</div>}
    <FieldGroup>{structuredFields}{infoField}</FieldGroup>
    <Separator />
    <DocumentLinks document={initial} onLink={!bankSource && !archived && hasDocumentOriginal(initial) && !locked ? () => setView("link") : undefined} onBook={book} unsaved={dirty} />
    {!bankSource && !archived && !hasDocumentOriginal(initial) && <p className="text-xs text-muted-foreground">Ohne Originaldatei ist keine neue Verknüpfung möglich.</p>}
    {bankSource && <Collapsible>
      <CollapsibleTrigger render={<Button type="button" variant="ghost" size="sm" className="group/trigger -ml-2.5 w-fit" />}><ChevronRightIcon data-icon="inline-start" className="transition-transform group-data-[panel-open]/trigger:rotate-90" />Technische Angaben</CollapsibleTrigger>
      <CollapsibleContent><dl className="grid gap-3 pt-2 text-xs text-muted-foreground"><div className="flex flex-col gap-0.5"><dt>Nachweiskennung</dt><dd className="break-all font-mono">{initial.number}</dd></div><div className="flex flex-col gap-0.5"><dt>Dateiname</dt><dd className="break-all font-mono">{initial.filename || "Keine Datei"}</dd></div></dl></CollapsibleContent>
    </Collapsible>}
  </div>
  if (uploaded) return <>
    <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4 sm:p-6">
      <p className="text-sm">Der Beleg ist als {shortReceiptNumber(uploaded.number) || uploaded.filename} gespeichert. Ist es derselbe wie unten, lösche einen von beiden.</p>
      <RelatedHints owner={owner} issues={uploaded.duplicates} />
    </div>
    <Separator /><DrawerFooter className="flex-row justify-end p-4 sm:px-6"><Button type="button" onClick={onClose}>Fertig</Button></DrawerFooter>
  </>
  return <form className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" noValidate onSubmit={(event) => { event.preventDefault(); save() }}>
    {!initial ? <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4 sm:p-6">{feedback}{createFields}</div>
      : view === "link" && !bankSource && !archived ? <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4 sm:p-6">{feedback}{dirty && <p className="text-sm text-muted-foreground">Deine geänderten Angaben werden beim Verknüpfen mitgespeichert.</p>}<DocumentLinking document={current ?? initial} owner={owner} selected={selected} onSelect={setSelected} onBook={dirty ? undefined : book} disabled={locked} /></div>
        : <PillTabs value={view} onValueChange={(value) => { if (!actionBusy && (value === "data" || value === "preview")) setView(value) }} className="min-h-0 flex-1 gap-0 overflow-hidden">
          <div className="flex shrink-0 px-4 pb-4 sm:px-6"><PillTabsList aria-label={bankSource ? "Nachweisansicht" : "Belegansicht"}><PillTabsTrigger value="data" disabled={actionBusy}>Angaben</PillTabsTrigger><PillTabsTrigger value="preview" disabled={actionBusy}>Vorschau</PillTabsTrigger></PillTabsList></div>
          <Separator />
          <PillTabsContent value="data" keepMounted className="overflow-y-auto p-4 sm:p-6"><div className="flex flex-col gap-6">{feedback}{dataFields}</div></PillTabsContent>
          <PillTabsContent value="preview" className="flex min-h-0 flex-1 flex-col overflow-y-auto">{feedback && <div className="p-4 pb-0 sm:px-6">{feedback}</div>}<DocumentPreview key={fileVersion} documentId={initial.id} file={null} owner={owner} /></PillTabsContent>
        </PillTabs>}
    <Separator /><DrawerFooter className="flex-row flex-wrap items-center justify-end gap-2 p-4 sm:px-6">
      {initial && view !== "link" && <div className="mr-auto flex flex-wrap gap-2">
        <DocumentDelete document={initial} owner={owner} disabled={busy || !!pending || archived} dirty={false} onGuard={setDeletion} onDeleted={() => onDeleted("Beleg gelöscht")} />
      </div>}
      {view === "link" && <Button type="button" variant="outline" className="mr-auto" disabled={actionBusy} onClick={() => { setSelected(null); setView("data") }}><ArrowLeftIcon data-icon="inline-start" />Zurück</Button>}
      {initial && hasDocumentOriginal(initial) && view !== "link" && <Button type="button" variant="outline" disabled={actionBusy || deletion.uncertain} onClick={() => void download()}><DownloadIcon data-icon="inline-start" />Herunterladen</Button>}
      {initial && !bankSource && !archived && view === "preview" && <Button type="button" variant="outline" disabled={locked || !hasDocumentOriginal(initial)} onClick={() => setView("link")}><LinkIcon data-icon="inline-start" />Verknüpfen</Button>}
      <Button type="button" variant="outline" disabled={actionBusy} onClick={onClose}>{dirty ? "Abbrechen" : "Schließen"}</Button>
      {book && !dirty && view !== "link" && <Button type="button" className="sm:hidden" onClick={book}><BookOpenIcon data-icon="inline-start" />Buchen</Button>}
      {!archived && (!initial || dirty || busy || view === "link") && <Button type="submit" disabled={locked || (view === "link" ? !selected || !initial || !hasDocumentOriginal(initial) : !!initial && !dirty)}>{busy ? <Spinner data-icon="inline-start" /> : view === "link" ? <LinkIcon data-icon="inline-start" /> : null}{busy ? "Wird gespeichert …" : view === "link" ? "Verknüpfen" : initial ? "Angaben speichern" : "Beleg hochladen"}</Button>}
    </DrawerFooter>
  </form>
}
