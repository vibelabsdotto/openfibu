"use client"

import { useEffect, useRef, useState } from "react"
import { ArrowLeftIcon, DownloadIcon, FileTextIcon, LinkIcon, UploadIcon, XIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Drawer, DrawerContent, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { PillTabs, PillTabsContent, PillTabsList, PillTabsTrigger } from "@/components/ui/pill-tabs"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { authClient } from "@/lib/auth-client"
import { confirmDocumentWrite, createDocument, currentDocumentOwner, documentError, downloadDocument, linkDocument, pendingDocumentDelete, pendingDocumentWrite, readDocument, updateDocument, type DocumentOwner, type DocumentWrite } from "@/lib/document-api"
import { DOCUMENT_ACCEPT, documentFileIssue, documentSize, hasDocumentOriginal, isDocumentDate, type DocumentBooking, type DocumentRecord, type DocumentView } from "@/lib/documents"
import { DocumentLinking, DocumentLinks } from "./document-linking"
import { DocumentPreview } from "./document-preview"

import { DocumentDelete, type DocumentDeleteGuard } from "./document-delete"

type Guard = { dirty: boolean; busy: boolean; uncertain: boolean }
export function DocumentDrawer({ documentId, userId, initialView, opener, onClosed, onSaved }: {
  documentId?: string; userId: string; initialView: DocumentView; opener: HTMLElement; onClosed: () => void; onSaved: (message: string, deletedId?: string) => void
}) {
  const [open, setOpen] = useState(true)
  const [guard, setGuard] = useState<Guard>({ dirty: false, busy: false, uncertain: false })
  const [discard, setDiscard] = useState(false)
  const [loaded, setLoaded] = useState<{ owner: DocumentOwner; document?: DocumentRecord } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const deleted = useRef(false)
  const session = authClient.useSession()
  const liveUser = session.data?.user as { id?: string; tenantId?: string } | undefined
  const identityChanged = (!session.isPending && !liveUser) || (!!liveUser && (liveUser.id !== userId || (!!loaded && (liveUser.tenantId !== loaded.owner.tenantId || session.data?.session.id !== loaded.owner.sessionId))))
  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])
    async function load() {
      try {
        const owner = await currentDocumentOwner(userId, undefined, signal)
        const deletion = pendingDocumentDelete(owner)
        const document = documentId ? deletion?.document.id === documentId ? deletion.document : await readDocument(documentId, owner, signal) : undefined
        await currentDocumentOwner(userId, owner, signal)
        pendingDocumentWrite(owner)
        if (!controller.signal.aborted) { setLoaded({ owner, document }); setError(null) }
      } catch (error) { if (!controller.signal.aborted) { setLoaded(null); setError(documentError(error)) } }
    }
    void load()
    return () => controller.abort()
  }, [documentId, userId, revision])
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
  return <Drawer open={open} swipeDirection="right" onOpenChange={(next, details) => { if (!next) { details.cancel(); close() } }} onOpenChangeComplete={(next) => { if (!next) onClosed() }}>
    <DrawerContent className="h-dvh w-full max-w-full sm:w-[min(54rem,calc(100vw-3rem))] motion-reduce:transition-none" finalFocus={() => !deleted.current && opener.isConnected ? opener : document.getElementById("create-document")}>
      <DrawerHeader className="gap-2 p-4 pb-2 sm:p-6 sm:pb-2">
        <DrawerTitle>{loaded?.document?.kind === "bank_source" ? "Bankimport-Nachweis" : documentId ? "Belegdetails" : "Beleg erstellen"}</DrawerTitle>
        <DrawerDescription className="sr-only">{loaded?.document?.filename || "Beleg"}</DrawerDescription>
      </DrawerHeader>
      {identityChanged ? <div className="flex flex-1 flex-col gap-4 p-4 sm:p-6"><Alert variant="destructive"><AlertTitle>Konto gewechselt</AlertTitle><AlertDescription>Der Beleg wurde ausgeblendet. Öffne die Seite im ursprünglichen Konto erneut.</AlertDescription></Alert><Button type="button" variant="outline" onClick={close}>Schließen</Button></div>
        : loaded ? <DocumentEditor key={`${loaded.owner.tenantId}:${loaded.owner.userId}:${loaded.owner.sessionId}:${documentId ?? "new"}:${revision}`} initial={loaded.document} owner={loaded.owner} initialView={initialView} onGuard={setGuard} onClose={close} onSaved={(message) => { setOpen(false); onSaved(message) }} onDeleted={(message) => { deleted.current = true; setOpen(false); onSaved(message, documentId) }} />
          : <><div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4 sm:p-6">{error ? <Alert variant="destructive"><AlertTitle>Beleg nicht geladen</AlertTitle><AlertDescription>{error}<Button type="button" variant="outline" onClick={() => { setError(null); setRevision((value) => value + 1) }}>Erneut laden</Button></AlertDescription></Alert> : <div role="status" aria-label="Beleg wird geladen" className="flex flex-col gap-6"><Skeleton className="h-10 w-2/3" /><Skeleton className="h-40 w-full" /><Skeleton className="h-28 w-full" /></div>}</div><Separator /><DrawerFooter className="flex-row justify-end p-4 sm:px-6"><Button variant="outline" onClick={close}>Schließen</Button></DrawerFooter></>}
      <AlertDialog open={discard} onOpenChange={setDiscard}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{guard.uncertain ? "Ungeklärten Auftrag schließen?" : "Änderungen verwerfen?"}</AlertDialogTitle><AlertDialogDescription>{guard.uncertain ? "Der Vorgang kann bereits gespeichert sein. Der offene Auftrag bleibt in diesem Browser gesperrt, bis der gespeicherte Stand bestätigt wurde. Schließen macht keine Speicherung rückgängig." : "Deine ungespeicherten Eingaben gehen verloren. Gespeicherte Belege und Originaldateien bleiben unverändert."}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Weiter bearbeiten</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={() => { setDiscard(false); setOpen(false) }}>{guard.uncertain ? "Trotzdem schließen" : "Verwerfen"}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
    </DrawerContent>
  </Drawer>
}
function DocumentEditor({ initial, owner, initialView, onGuard, onClose, onSaved, onDeleted }: {
  initial?: DocumentRecord; owner: DocumentOwner; initialView: DocumentView; onGuard: (guard: Guard) => void; onClose: () => void; onSaved: (message: string) => void; onDeleted: (message: string) => void
}) {
  const bankSource = initial?.kind === "bank_source"
  const archived = initial?.archived === true
  const [view, setView] = useState<DocumentView>(() => !initial || pendingDocumentDelete(owner) || ((bankSource || archived) && initialView === "link") ? "data" : initialView)
  const [file, setFile] = useState<File | null>(null)
  const [fileVersion, setFileVersion] = useState(0)
  const [date, setDate] = useState(initial?.date ?? "")
  const [info, setInfo] = useState(initial?.info ?? "")
  const [selected, setSelected] = useState<DocumentBooking | null>(null)
  const [pending, setPending] = useState<DocumentWrite | null>(() => pendingDocumentWrite(owner))
  const [deletion, setDeletion] = useState<DocumentDeleteGuard>(() => ({ busy: false, uncertain: !!pendingDocumentDelete(owner) }))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [issues, setIssues] = useState<{ file?: string; date?: string }>({})
  const action = useRef<AbortController | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const downloads = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const dirty = initial ? info !== initial.info : !!file || !!date || !!info
  const actionBusy = busy || deletion.busy
  const locked = actionBusy || !!pending || deletion.uncertain || archived
  useEffect(() => { onGuard({ dirty, busy: actionBusy, uncertain: !!pending || deletion.uncertain }) }, [dirty, actionBusy, pending, deletion.uncertain, onGuard])
  useEffect(() => {
    const urls = downloads.current
    return () => { action.current?.abort(); for (const [url, timer] of urls) { clearTimeout(timer); URL.revokeObjectURL(url) } }
  }, [])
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
  async function run(work: (signal: AbortSignal) => Promise<DocumentRecord>, message: string) {
    if (action.current) return
    const controller = new AbortController()
    action.current = controller
    setBusy(true)
    setError(null)
    try {
      await work(AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]))
      if (!controller.signal.aborted) { setPending(null); onSaved(message) }
    } catch (error) {
      if (!controller.signal.aborted) {
        setError(documentError(error))
        setPending(pendingDocumentWrite(owner))
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false)
      if (action.current === controller) action.current = null
    }
  }
  function save() {
    if (locked) return
    if (view === "link") {
      if (initial && !bankSource && selected) void run((signal) => linkDocument(initial, selected.id, owner, signal), "Beleg verknüpft")
      return
    }
    if (initial) {
      if (dirty) void run((signal) => updateDocument(initial, info, owner, signal), "Beleg gespeichert")
    } else {
      const next = { file: !file ? "Bitte eine Originaldatei auswählen." : documentFileIssue(file) ?? undefined, date: !isDocumentDate(date) ? "Bitte das tatsächliche Belegdatum angeben." : undefined }
      setIssues(next)
      if (next.file || next.date || !file) { setView("data"); return }
      void run((signal) => createDocument(file, date, info, owner, signal), "Beleg gespeichert")
    }
  }
  const feedback = (error || pending || deletion.uncertain) && <Alert variant="destructive"><AlertTitle>{pending ? "Speicherung noch nicht bestätigt" : deletion.uncertain ? "Löschung noch nicht bestätigt" : "Bitte Angaben prüfen"}</AlertTitle><AlertDescription>
    {error && <p className="break-words">{error}</p>}
    {deletion.uncertain && <p>Ein Löschauftrag ist noch ungeklärt. Die angezeigten Angaben können vom Stand vor dem Löschen stammen. Prüfe den Löschstatus unten oder öffne den Auftrag über die Belegübersicht. Weitere Änderungen bleiben gesperrt.</p>}
    {pending && <><p>Dieser Vorgang kann bereits gespeichert sein. Nicht erneut hochladen oder verknüpfen. „Gespeicherten Stand prüfen“ liest nur zurück und sendet keinen neuen Auftrag.</p><p className="break-all">{pending.filename || "Beleg ohne Originaldatei"}{pending.documentId ? ` · ${pending.documentId}` : ""}</p><Button type="button" variant="outline" className="h-auto min-h-8 whitespace-normal" disabled={busy} onClick={() => void run((signal) => confirmDocumentWrite(owner, signal), pending.type === "link" ? "Verknüpfung bestätigt" : "Gespeicherten Beleg bestätigt")}>{busy && <Spinner data-icon="inline-start" />}Gespeicherten Stand prüfen</Button></>}
  </AlertDescription></Alert>
  const dataFields = <div className="flex flex-col gap-6">
    {archived && <Badge variant="outline" className="self-start">Archiviert</Badge>}
    <FieldSet disabled={locked}><FieldLegend>Originaldatei</FieldLegend>
      {initial ? <div className="flex min-w-0 flex-col gap-3"><div className="flex items-start gap-3"><FileTextIcon className="mt-0.5 size-5 shrink-0 text-muted-foreground" /><div className="flex min-w-0 flex-col gap-1"><p className="break-all">{initial.filename || "Ohne Originaldatei"}</p>{initial.bytes > 0 && <p className="text-xs text-muted-foreground">{documentSize(initial.bytes)}</p>}</div></div>{bankSource && <Badge variant="outline" className="self-start">Bankimport-Nachweis</Badge>}</div>
        : <Field data-invalid={!!issues.file} data-disabled={locked}><div className="flex flex-col gap-3 rounded-lg border border-dashed p-5 sm:p-6" onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = locked ? "none" : "copy" }} onDrop={(event) => { event.preventDefault(); if (!locked) choose(event.dataTransfer.files) }}>
          <UploadIcon className="size-6 text-muted-foreground" /><FieldLabel htmlFor="document-file">Datei auswählen oder hier hineinziehen</FieldLabel>
          <Input ref={input} id="document-file" type="file" accept={DOCUMENT_ACCEPT} aria-invalid={!!issues.file} aria-describedby="document-file-help" disabled={locked} onChange={(event) => { if (event.target.files?.length) choose(event.target.files) }} />
          <FieldDescription id="document-file-help">PDF, PNG, JPEG, XML, Text oder ZIP. Höchstens 10 MB. Die Datei wird erst beim Speichern hochgeladen.</FieldDescription>
          {file && <div className="flex min-w-0 items-start justify-between gap-3"><p className="min-w-0 break-all text-sm">{file.name} · {documentSize(file.size)}</p><Button type="button" variant="ghost" size="icon-sm" aria-label="Ausgewählte Datei entfernen" disabled={locked} onClick={() => { setFile(null); setFileVersion((value) => value + 1); if (input.current) input.current.value = "" }}><XIcon /></Button></div>}
        </div>{issues.file && <FieldDescription role="alert">{issues.file}</FieldDescription>}</Field>}
    </FieldSet>
    <FieldSet disabled={locked}><FieldLegend>{bankSource ? "Import-Nachweis" : "Belegangaben"}</FieldLegend><FieldGroup className="grid gap-5 sm:grid-cols-2">
      <Field><FieldLabel htmlFor="document-number">{bankSource ? "Import-Nachweis-ID" : "Belegnummer"}</FieldLabel><Input id="document-number" value={initial?.number ?? "Wird beim Speichern vergeben"} readOnly /><FieldDescription>{bankSource ? "Technische Kennung des Nachweises. Keine Rechnungsnummer und nicht aus dem Belegnummernkreis." : "Automatisch aus dem Belegnummernkreis."}</FieldDescription></Field>
      <Field data-invalid={!!issues.date}><FieldLabel htmlFor="document-date">{bankSource ? "Nachweisdatum" : "Belegdatum"}{!initial && " *"}</FieldLabel><Input id="document-date" type="date" required={!initial} readOnly={!!initial} disabled={locked} value={date} aria-invalid={!!issues.date} aria-describedby={issues.date ? "document-date-error" : undefined} onChange={(event) => { setDate(event.target.value); setIssues((current) => ({ ...current, date: undefined })) }} />{bankSource && <FieldDescription>Datum des Bankimport-Nachweises, kein Rechnungsdatum.</FieldDescription>}{issues.date && <FieldDescription id="document-date-error" role="alert">{issues.date}</FieldDescription>}</Field>
    </FieldGroup><Field><FieldLabel htmlFor="document-info">Beschreibung</FieldLabel><Textarea id="document-info" value={info} disabled={locked} onChange={(event) => setInfo(event.target.value)} rows={4} placeholder={bankSource ? "Beschreibung des Bankimport-Nachweises" : "Worum geht es bei diesem Beleg?"} /></Field></FieldSet>
    {initial && <><Separator /><DocumentLinks document={initial} />{!bankSource && !archived && dirty && <p className="text-xs text-muted-foreground">Speichere die geänderte Beschreibung, bevor du einen Vorgang verknüpfst.</p>}{!bankSource && !archived && !hasDocumentOriginal(initial) && <p className="text-xs text-muted-foreground">Für eine neue Verknüpfung wird eine prüfbare Originaldatei benötigt.</p>}</>}
  </div>
  return <form className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" noValidate onSubmit={(event) => { event.preventDefault(); save() }}>
    {view === "link" && initial && !bankSource && !archived ? <>

      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4 sm:p-6">{feedback}<DocumentLinking document={initial} owner={owner} selected={selected} onSelect={setSelected} disabled={locked} /></div>
    </> : <PillTabs value={view} onValueChange={(value) => { if (!actionBusy && (value === "data" || value === "preview")) setView(value) }} className="min-h-0 flex-1 gap-0 overflow-hidden">
      <div className="flex shrink-0 px-4 pb-4 sm:px-6 sm:pb-6"><PillTabsList aria-label={bankSource ? "Nachweisansicht" : "Belegansicht"}><PillTabsTrigger value="data" disabled={actionBusy}>Daten</PillTabsTrigger><PillTabsTrigger value="preview" disabled={actionBusy}>Vorschau</PillTabsTrigger></PillTabsList></div>
      <Separator />
      <PillTabsContent value="data" keepMounted className="overflow-y-auto p-4 sm:p-6"><div className="flex flex-col gap-6">{feedback}{dataFields}</div></PillTabsContent>
      <PillTabsContent value="preview" className="flex min-h-0 flex-1 flex-col overflow-y-auto">{feedback && <div className="p-4 pb-0 sm:px-6">{feedback}</div>}<DocumentPreview key={fileVersion} documentId={initial?.id} file={file} owner={owner} /></PillTabsContent>
    </PillTabs>}
    <Separator /><DrawerFooter className="flex-row flex-wrap justify-end gap-2 p-4 sm:px-6">
      {initial && <div className="mr-auto flex flex-wrap gap-2">
        <DocumentDelete document={initial} owner={owner} disabled={busy || !!pending || archived} dirty={dirty} onGuard={setDeletion} onDeleted={() => onDeleted("Beleg gelöscht")} />
      </div>}
      {view === "link" && <Button type="button" variant="outline" disabled={actionBusy} onClick={() => setView("data")}><ArrowLeftIcon data-icon="inline-start" />Zurück</Button>}
      {initial && !bankSource && !archived && view !== "link" && <Button type="button" variant="outline" disabled={locked || dirty || !hasDocumentOriginal(initial)} onClick={() => setView("link")}><LinkIcon data-icon="inline-start" />Verknüpfen</Button>}
      {initial && hasDocumentOriginal(initial) && <Button type="button" variant="outline" disabled={actionBusy || deletion.uncertain} onClick={() => void download()}><DownloadIcon data-icon="inline-start" />Original</Button>}
      <Button type="button" variant="outline" disabled={actionBusy} onClick={onClose}>{dirty ? "Abbrechen" : "Schließen"}</Button>
      {!archived && (view !== "preview" || !initial || dirty) && <Button type="submit" disabled={locked || (view === "link" ? !selected || !initial || !hasDocumentOriginal(initial) : !!initial && !dirty)}>{busy ? <Spinner data-icon="inline-start" /> : view === "link" ? <LinkIcon data-icon="inline-start" /> : null}{busy ? "Wird geprüft …" : view === "link" ? "Verknüpfen" : initial ? "Änderungen speichern" : "Beleg speichern"}</Button>}
    </DrawerFooter>
  </form>
}
