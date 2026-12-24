"use client"

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react"
import Link from "@/lib/navigation"
import { ChevronRightIcon, DownloadIcon, FilePlusIcon, RefreshCwIcon } from "lucide-react"
import { BookkeepingDrawer, ResourceState } from "@/components/bookkeeping/bookkeeping-shared"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from "@/components/ui/combobox"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@/components/ui/item"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import {
  addClosingEvent,
  closingError,
  createClosing,
  downloadClosingDocument,
  latestBookingYear,
  listClosings,
  listEvidenceDocuments,
  readClosing,
  type ClosingEventType,
  type ClosingRecord,
  type ClosingStatus,
  type EvidenceDocument,
} from "@/lib/closings"
import { documentSize } from "@/lib/documents"
import { formatDate, formatDateTime, formatMinor } from "@/lib/format"

const LIST_LIMIT = 100

const statusLabels: Record<ClosingStatus, { label: string; variant: "secondary" | "default" | "destructive" }> = {
  prepared: { label: "Zur Freigabe", variant: "secondary" },
  approved_preparation: { label: "Freigegeben", variant: "default" },
  rejected: { label: "Abgelehnt", variant: "destructive" },
}

const decisionLabels: Record<string, string> = {
  fiscal_basis: "Grundlage des Geschäftsjahres",
  opening: "Eröffnungsbilanz",
  carryforward: "Vortrag ins Folgejahr",
  result: "Ergebnisverwendung",
  reserve: "Rücklage",
  notes: "Anhang",
  tax_reconciliation: "Überleitung zur Steuerbilanz",
  reconciliations: "Abstimmungen",
}

function currentYear(): number {
  return Number(new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", year: "numeric" }).format(new Date()))
}

function validYear(value: string): boolean {
  const year = Number(value)
  return /^\d{4}$/.test(value) && year >= 1900 && year <= 9998
}

function versionLabel(closing: ClosingRecord): string {
  return `Abschluss ${closing.year}, Version ${closing.version}`
}

function StatusBadge({ status }: { status: ClosingStatus }) {
  const badge = statusLabels[status]
  return <Badge variant={badge.variant}>{badge.label}</Badge>
}

function MonthsHint() {
  return <p className="text-sm text-muted-foreground">
    Sperre die Monate des Jahres vorher unter <Link href="/bookkeeping?tab=months" className="font-medium text-foreground underline underline-offset-4">Monate</Link>. Nur gesperrte Monate sind festgeschrieben.
  </p>
}

function Section({ title, children }: { title: ReactNode; children: ReactNode }) {
  const id = useId()
  return <section aria-labelledby={id} className="flex min-w-0 flex-col gap-2">
    <h3 id={id} className="text-sm font-medium">{title}</h3>
    {children}
  </section>
}

function Disclosure({ label, children }: { label: string; children: ReactNode }) {
  return <Collapsible className="flex min-w-0 flex-col gap-2">
    <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="group -ml-2 w-fit" />}>
      <ChevronRightIcon data-icon="inline-start" className="transition-transform group-data-panel-open:rotate-90" />{label}
    </CollapsibleTrigger>
    <CollapsibleContent className="min-w-0">{children}</CollapsibleContent>
  </Collapsible>
}

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
    {rows.map(([label, value]) => <div key={label} className="contents">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{value}</dd>
    </div>)}
  </dl>
}

export function ClosingsSection() {
  const [list, setList] = useState<{ items: ClosingRecord[]; total: number } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const [suggestedYear, setSuggestedYear] = useState<number | null>(null)
  const [create, setCreate] = useState<{ opener: HTMLElement; predecessor: ClosingRecord | null } | null>(null)
  const [detail, setDetail] = useState<{ id: string; opener: HTMLElement } | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    void listClosings(AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]), { limit: LIST_LIMIT })
      .then((result) => {
        if (controller.signal.aborted) return
        setList({ items: result.data, total: result.total })
        setError(null)
      })
      .catch((cause) => {
        if (controller.signal.aborted) return
        setError(closingError(cause))
      })
    return () => controller.abort()
  }, [revision])

  useEffect(() => {
    const controller = new AbortController()
    // Only a suggestion. Without it the form falls back to the current year.
    void latestBookingYear(AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]))
      .then((year) => { if (!controller.signal.aborted) setSuggestedYear(year) })
      .catch(() => undefined)
    return () => controller.abort()
  }, [])

  const items = list?.items ?? []
  const latestByYear = new Map<number, ClosingRecord>()
  for (const closing of items) {
    const current = latestByYear.get(closing.year)
    if (!current || closing.version > current.version) latestByYear.set(closing.year, closing)
  }
  const replaced = new Set(items.flatMap((closing) => closing.replaces_id ? [closing.replaces_id] : []))
  const reload = () => setRevision((value) => value + 1)
  const openCreate = (opener: HTMLElement) => setCreate({ opener, predecessor: null })

  return <div className="flex min-w-0 flex-col gap-4">
    <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <p className="max-w-prose text-sm text-muted-foreground">Ein Abschluss friert den Journalstand eines Kalenderjahres ein und dokumentiert deine Freigabe.</p>
      <div className="flex shrink-0 items-center gap-2">
        <Tooltip>
          <TooltipTrigger render={<Button variant="ghost" size="icon" aria-label="Abschlüsse neu laden" onClick={reload} />}><RefreshCwIcon /></TooltipTrigger>
          <TooltipContent>Neu laden</TooltipContent>
        </Tooltip>
        {items.length > 0 && <Button onClick={(event) => openCreate(event.currentTarget)}><FilePlusIcon data-icon="inline-start" />Abschluss anlegen</Button>}
      </div>
    </div>

    <ResourceState loading={list === null && !error} error={list === null ? error : null} empty={items.length === 0} onRetry={reload}
      emptyTitle="Noch kein Abschluss" emptyDescription="Lege einen Abschluss an, sobald alle Monate des Jahres gesperrt sind."
      emptyAction={<Button onClick={(event) => openCreate(event.currentTarget)}><FilePlusIcon data-icon="inline-start" />Abschluss anlegen</Button>}>
      {error && <Alert variant="destructive"><AlertTitle>Liste nicht aktualisiert</AlertTitle><AlertDescription>{error}<Button variant="outline" className="w-fit" onClick={reload}>Erneut laden</Button></AlertDescription></Alert>}
      <div className="min-w-0 overflow-x-auto rounded-xl border bg-background">
        <Table aria-label="Abschlüsse">
          <TableHeader>
            <TableRow>
              <TableHead scope="col" className="pl-3">Jahr</TableHead>
              <TableHead scope="col">Status</TableHead>
              <TableHead scope="col" className="hidden sm:table-cell">Angelegt</TableHead>
              <TableHead scope="col" className="hidden md:table-cell">Prüfpunkte</TableHead>
              <TableHead scope="col" className="pr-3 text-right"><span className="sr-only">Aktionen</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((closing) => <TableRow key={closing.id}>
              <TableCell className="pl-3">
                <span className="block font-medium tabular-nums">{closing.year}</span>
                <span className="block text-xs text-muted-foreground">Version {closing.version}</span>
              </TableCell>
              <TableCell>
                <div className="flex flex-wrap gap-1">
                  <StatusBadge status={closing.status} />
                  {replaced.has(closing.id) && <Badge variant="outline">Ersetzt</Badge>}
                </div>
              </TableCell>
              <TableCell className="hidden whitespace-nowrap tabular-nums sm:table-cell">{formatDate(closing.created_at)}</TableCell>
              <TableCell className="hidden md:table-cell">
                {closing.blocking_issues.length
                  ? <Badge variant="destructive">{closing.blocking_issues.length} offen</Badge>
                  : <span className="text-muted-foreground">Keine offen</span>}
              </TableCell>
              <TableCell className="pr-3 text-right">
                <Button variant="outline" size="sm" aria-label={`Details: ${versionLabel(closing)}`} onClick={(event) => setDetail({ id: closing.id, opener: event.currentTarget })}>Details</Button>
              </TableCell>
            </TableRow>)}
          </TableBody>
        </Table>
      </div>
      {list && list.total > items.length && <p className="text-sm text-muted-foreground">Gezeigt werden die neuesten {items.length} von {list.total} Abschlüssen.</p>}
    </ResourceState>

    {create && <CreateClosingDrawer
      key={create.predecessor?.id ?? "new"}
      opener={create.opener}
      initialPredecessor={create.predecessor}
      suggestedYear={suggestedYear}
      latestByYear={latestByYear}
      onSettled={reload}
      onClosed={(created) => {
        const opener = create.opener
        setCreate(null)
        if (created) setDetail({ id: created.id, opener })
      }}
    />}

    {detail && <ClosingDetailDrawer
      key={detail.id}
      id={detail.id}
      opener={detail.opener}
      items={items}
      onChanged={reload}
      onClosed={(followUp) => {
        const opener = detail.opener
        setDetail(null)
        if (followUp) setCreate({ opener, predecessor: followUp })
      }}
    />}
  </div>
}

function CreateClosingDrawer({ opener, initialPredecessor, suggestedYear, latestByYear, onSettled, onClosed }: {
  opener: HTMLElement
  initialPredecessor: ClosingRecord | null
  suggestedYear: number | null
  latestByYear: Map<number, ClosingRecord>
  onSettled: () => void
  onClosed: (created: ClosingRecord | null) => void
}) {
  const formId = useId()
  const [initialYear] = useState(() => String(initialPredecessor?.year ?? suggestedYear ?? currentYear()))
  const [year, setYear] = useState(initialYear)
  const [predecessor, setPredecessor] = useState(initialPredecessor)
  const [reasonDraft, setReasonDraft] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [created, setCreated] = useState<ClosingRecord | null>(null)
  const action = useRef<AbortController | null>(null)
  useEffect(() => () => action.current?.abort(), [])

  const shownYear = predecessor ? String(predecessor.year) : year
  const reason = reasonDraft ?? (predecessor ? `Korrektur Jahresabschluss ${shownYear}` : `Jahresabschluss ${shownYear}`)
  const existing = !predecessor && validYear(year) ? latestByYear.get(Number(year)) : undefined
  const dirty = !created && (reasonDraft !== null || year !== initialYear || predecessor !== initialPredecessor)

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || created) return
    if (!validYear(shownYear)) { setError("Gib ein Jahr zwischen 1900 und 9998 ein."); return }
    if (!reason.trim()) { setError("Gib einen Anlass ein."); return }
    const controller = new AbortController()
    action.current = controller
    setBusy(true)
    setError(null)
    void createClosing({ year: Number(shownYear), reason, replaces_id: predecessor?.id }, AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]))
      .then((record) => {
        if (controller.signal.aborted) return
        setCreated(record)
        toast.add({ title: `${versionLabel(record)} angelegt`, type: "success" })
        onSettled()
      })
      .catch((cause) => {
        if (controller.signal.aborted) return
        setError(closingError(cause))
        // An interrupted request may still have been stored. Show the server state.
        onSettled()
      })
      .finally(() => {
        if (action.current === controller) action.current = null
        if (!controller.signal.aborted) setBusy(false)
      })
  }

  return <BookkeepingDrawer size="sm" title={predecessor ? `Folgeversion für ${predecessor.year}` : "Neuer Abschluss"}
    description="Journalstand eines Kalenderjahres festhalten." opener={opener} onClosed={() => onClosed(created)}
    busy={busy} dirty={dirty} closed={!!created}
    footer={<Button type="submit" form={formId} disabled={busy || !!created}>
      {busy ? <Spinner data-icon="inline-start" aria-hidden /> : <FilePlusIcon data-icon="inline-start" />}
      {busy ? "Wird angelegt …" : predecessor ? "Folgeversion anlegen" : "Anlegen"}
    </Button>}>
    <form id={formId} onSubmit={submit} className="flex min-w-0 flex-col gap-5">
      {error && <Alert variant="destructive"><AlertTitle>Nicht angelegt</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
      {predecessor && <Item variant="outline" size="sm">
        <ItemContent className="min-w-0">
          <ItemTitle>Ersetzt Version {predecessor.version} von {predecessor.year}</ItemTitle>
          <ItemDescription className="line-clamp-none">{statusLabels[predecessor.status].label}, angelegt am {formatDate(predecessor.created_at)}</ItemDescription>
        </ItemContent>
      </Item>}
      <FieldGroup className="gap-4">
        {!predecessor && <Field className="w-32">
          <FieldLabel htmlFor={`${formId}-year`}>Jahr</FieldLabel>
          <Input id={`${formId}-year`} inputMode="numeric" autoComplete="off" value={year} disabled={busy || !!created}
            onChange={(event) => { setYear(event.target.value.replace(/[^0-9]/g, "").slice(0, 4)); setError(null) }} />
        </Field>}
        {!predecessor && suggestedYear !== null && year === String(suggestedYear) && !existing && <p className="-mt-2 text-sm text-muted-foreground">Letztes Jahr mit Buchungen.</p>}
        {existing && <Alert>
          <AlertTitle>Für {existing.year} gibt es schon Version {existing.version}</AlertTitle>
          <AlertDescription>
            Ein neuer Stand für dieses Jahr ist eine Folgeversion.
            <Button type="button" variant="outline" className="w-fit" disabled={busy} onClick={() => { setPredecessor(existing); setError(null) }}>Als Folgeversion von Version {existing.version}</Button>
          </AlertDescription>
        </Alert>}
        <Field>
          <FieldLabel htmlFor={`${formId}-reason`}>Anlass</FieldLabel>
          <Input id={`${formId}-reason`} value={reason} maxLength={2000} disabled={busy || !!created}
            onChange={(event) => { setReasonDraft(event.target.value); setError(null) }} />
          <FieldDescription>Bleibt mit dem Stand gespeichert.</FieldDescription>
        </Field>
      </FieldGroup>
      <MonthsHint />
    </form>
  </BookkeepingDrawer>
}

function ClosingDetailDrawer({ id, opener, items, onChanged, onClosed }: {
  id: string
  opener: HTMLElement
  items: ClosingRecord[]
  onChanged: () => void
  onClosed: (followUp: ClosingRecord | null) => void
}) {
  const formId = useId()
  const [closing, setClosing] = useState<ClosingRecord | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const [followUp, setFollowUp] = useState<ClosingRecord | null>(null)

  const [type, setType] = useState<ClosingEventType>("approved_preparation")
  const [evidence, setEvidence] = useState<EvidenceDocument | null>(null)
  const [reference, setReference] = useState("")
  const [note, setNote] = useState("")
  const [eventBusy, setEventBusy] = useState(false)
  const [eventError, setEventError] = useState<string | null>(null)
  const [docs, setDocs] = useState<{ list?: EvidenceDocument[]; error?: string }>({})
  const [docsRevision, setDocsRevision] = useState(0)
  const [downloadBusy, setDownloadBusy] = useState<string | null>(null)
  const [downloadError, setDownloadError] = useState<string | null>(null)
  const action = useRef<AbortController | null>(null)
  useEffect(() => () => action.current?.abort(), [])

  useEffect(() => {
    const controller = new AbortController()
    void readClosing(id, AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]))
      .then((record) => {
        if (controller.signal.aborted) return
        setClosing(record)
        setLoadError(null)
      })
      .catch((cause) => { if (!controller.signal.aborted) setLoadError(closingError(cause)) })
    return () => controller.abort()
  }, [id, revision])

  const needsEvidence = !!closing && closing.events.length === 0
  useEffect(() => {
    if (!needsEvidence) return
    const controller = new AbortController()
    void listEvidenceDocuments(AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]))
      .then((list) => { if (!controller.signal.aborted) setDocs({ list }) })
      .catch((cause) => { if (!controller.signal.aborted) setDocs({ error: closingError(cause) }) })
    return () => controller.abort()
  }, [needsEvidence, docsRevision])

  const predecessor = closing?.replaces_id ? items.find((item) => item.id === closing.replaces_id) ?? null : null
  const successor = closing ? items.find((item) => item.replaces_id === closing.id) ?? null : null
  const approveBlocked = !closing ? null
    : successor ? "Freigeben kannst du nur die neueste Version."
      : closing.blocking_issues.length ? "Freigeben geht erst, wenn alle Prüfpunkte erledigt sind."
        : null
  const formDirty = !!evidence || !!reference.trim() || !!note.trim()
  const documentName = (documentId: string) => closing?.documents.find((doc) => doc.document_id === documentId)?.filename ?? "Beleg"

  function submitEvent() {
    if (!closing || eventBusy) return
    if (type === "approved_preparation" && approveBlocked) { setEventError(approveBlocked); return }
    if (!evidence) { setEventError("Wähle den Beleg, der deine Entscheidung nachweist."); return }
    if (!reference.trim()) { setEventError("Gib ein Aktenzeichen oder eine Protokollnummer an."); return }
    if (!note.trim()) { setEventError("Begründe deine Entscheidung kurz."); return }
    const controller = new AbortController()
    action.current = controller
    setEventBusy(true)
    setEventError(null)
    const decided = type
    void addClosingEvent(closing.id, { type: decided, document_id: evidence.id, reference, note }, AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]))
      .then((record) => {
        if (controller.signal.aborted) return
        setClosing(record)
        setEvidence(null)
        setReference("")
        setNote("")
        toast.add({ title: decided === "approved_preparation" ? `${versionLabel(record)} freigegeben` : `${versionLabel(record)} abgelehnt`, type: "success" })
        onChanged()
      })
      .catch((cause) => { if (!controller.signal.aborted) setEventError(closingError(cause)) })
      .finally(() => {
        if (action.current === controller) action.current = null
        if (!controller.signal.aborted) setEventBusy(false)
      })
  }

  function download(documentId: string, filename: string | null) {
    if (!closing || downloadBusy) return
    setDownloadBusy(documentId)
    setDownloadError(null)
    void downloadClosingDocument(closing.id, documentId, AbortSignal.timeout(60000))
      .then(({ blob, filename: served }) => {
        const url = URL.createObjectURL(blob)
        const anchor = document.createElement("a")
        anchor.href = url
        anchor.download = filename ?? served
        document.body.appendChild(anchor)
        anchor.click()
        anchor.remove()
        setTimeout(() => URL.revokeObjectURL(url), 5000)
      })
      .catch((cause) => setDownloadError(closingError(cause)))
      .finally(() => setDownloadBusy(null))
  }

  const downloadButton = (documentId: string, filename: string | null, label: string) =>
    <Button variant="outline" size="sm" aria-label={`${label} herunterladen`} disabled={downloadBusy !== null} onClick={() => download(documentId, filename)}>
      {downloadBusy === documentId ? <Spinner data-icon="inline-start" aria-hidden /> : <DownloadIcon data-icon="inline-start" />}
      Herunterladen
    </Button>

  const eventTypeOptions: { value: ClosingEventType; label: string }[] = [
    { value: "approved_preparation", label: "Freigeben" },
    { value: "rejected", label: "Ablehnen" },
  ]

  return <BookkeepingDrawer title={closing ? versionLabel(closing) : "Abschluss"} description="Stand, Prüfpunkte und Freigabe des Abschlusses."
    opener={opener} onClosed={() => onClosed(followUp)} busy={eventBusy} dirty={formDirty && !followUp} closed={!!followUp}
    footer={closing && !successor ? <Button variant="outline" disabled={eventBusy} onClick={() => setFollowUp(closing)}><FilePlusIcon data-icon="inline-start" />Folgeversion anlegen</Button> : undefined}>
    {loadError && <Alert variant="destructive">
      <AlertTitle>Abschluss nicht geladen</AlertTitle>
      <AlertDescription>{loadError}<Button variant="outline" className="w-fit" onClick={() => setRevision((value) => value + 1)}>Erneut laden</Button></AlertDescription>
    </Alert>}

    {!closing && !loadError && <div role="status" aria-label="Abschluss wird geladen" className="flex flex-col gap-2">
      {Array.from({ length: 5 }, (_, index) => <Skeleton key={index} className="h-10 w-full" />)}
    </div>}

    {closing && <>
      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge status={closing.status} />
          {successor && <Badge variant="outline">Ersetzt</Badge>}
          {closing.blocking_issues.length > 0 && <Badge variant="destructive">{closing.blocking_issues.length} {closing.blocking_issues.length === 1 ? "Prüfpunkt offen" : "Prüfpunkte offen"}</Badge>}
        </div>
        <Facts rows={[
          ["Anlass", closing.reason || "Ohne Angabe"],
          ["Angelegt", `${formatDateTime(closing.created_at)}${closing.created_by ? ` von ${closing.created_by}` : ""}`],
          ["Buchungen", String(closing.source_booking_ids.length)],
          ...(closing.replaces_id ? [["Ersetzt", predecessor ? `Version ${predecessor.version} vom ${formatDate(predecessor.created_at)}` : `Version ${closing.version - 1}`] as [string, ReactNode]] : []),
          ...(successor ? [["Ersetzt durch", `Version ${successor.version} vom ${formatDate(successor.created_at)}`] as [string, ReactNode]] : []),
        ]} />
      </div>

      {closing.blocking_issues.length > 0 && <Section title="Offene Prüfpunkte">
        <ItemGroup className="gap-2">
          {closing.blocking_issues.map((issue, index) => <Item key={`${issue.code}-${index}`} variant="outline" size="sm">
            <ItemContent className="min-w-0">
              <ItemTitle className="line-clamp-none">{issue.action}</ItemTitle>
              {issue.ids && issue.ids.length > 0 && <ItemDescription>{issue.ids.length === 1 ? "1 Datensatz betroffen" : `${issue.ids.length} Datensätze betroffen`}</ItemDescription>}
            </ItemContent>
          </Item>)}
        </ItemGroup>
      </Section>}

      <Section title="Entscheidung">
        {closing.events.length > 0 ? <ItemGroup className="gap-2">
          {closing.events.map((event) => <Item key={event.id} variant="outline" size="sm" className="items-start">
            <ItemContent className="min-w-0 gap-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={event.type === "approved_preparation" ? "default" : "destructive"}>{event.type === "approved_preparation" ? "Freigegeben" : "Abgelehnt"}</Badge>
                <span className="text-xs text-muted-foreground">{formatDateTime(event.created_at)}{event.created_by ? ` von ${event.created_by}` : ""}</span>
              </div>
              <p className="break-words">Aktenzeichen: {event.reference}</p>
              <p className="leading-relaxed break-words whitespace-pre-wrap text-muted-foreground">{event.note}</p>
              <p className="break-all text-muted-foreground">Nachweis: {documentName(event.document_id)}</p>
            </ItemContent>
            <ItemActions>{downloadButton(event.document_id, closing.documents.find((doc) => doc.document_id === event.document_id)?.filename ?? null, `Nachweis ${documentName(event.document_id)}`)}</ItemActions>
          </Item>)}
        </ItemGroup> : <form id={formId} className="flex min-w-0 flex-col gap-4 rounded-xl border p-4" onSubmit={(event) => { event.preventDefault(); submitEvent() }}>
          <p className="text-sm text-muted-foreground">Die Freigabe bestätigt genau diesen Stand. Sie sperrt keine Monate und bucht nichts. Pro Version gibt es eine Entscheidung.</p>
          {eventError && <Alert variant="destructive"><AlertTitle>Entscheidung nicht gespeichert</AlertTitle><AlertDescription>{eventError}</AlertDescription></Alert>}
          <FieldGroup className="gap-4">
            <Field>
              <FieldLabel id={`${formId}-type`}>Entscheidung</FieldLabel>
              <ToggleGroup aria-labelledby={`${formId}-type`} variant="outline" className="flex-wrap" disabled={eventBusy} value={[type]}
                onValueChange={(value) => { const next = value[0]; if (next === "approved_preparation" || next === "rejected") { setType(next); setEventError(null) } }}>
                {eventTypeOptions.map((option) => <ToggleGroupItem key={option.value} value={option.value} className="px-3 text-muted-foreground aria-pressed:text-foreground">{option.label}</ToggleGroupItem>)}
              </ToggleGroup>
              {type === "approved_preparation" && approveBlocked && <FieldDescription>{approveBlocked}</FieldDescription>}
            </Field>
            <Field>
              <FieldLabel htmlFor={`${formId}-evidence`}>Nachweisbeleg</FieldLabel>
              {!docs.list && !docs.error ? <Skeleton className="h-9 w-full" />
                : docs.error ? <Alert variant="destructive"><AlertTitle>Belege nicht geladen</AlertTitle><AlertDescription>{docs.error}<Button type="button" variant="outline" className="w-fit" onClick={() => { setDocs({}); setDocsRevision((value) => value + 1) }}>Erneut laden</Button></AlertDescription></Alert>
                  : !docs.list?.length ? <p className="text-sm text-muted-foreground">Noch keine Belege vorhanden.</p>
                    : <Combobox items={docs.list} value={evidence} disabled={eventBusy} onValueChange={(value) => { setEvidence(value); setEventError(null) }}
                      itemToStringValue={(doc) => doc.id} itemToStringLabel={(doc) => `${doc.number} ${doc.filename}`} isItemEqualToValue={(a, b) => a.id === b.id}
                      filter={(doc, query) => `${doc.number} ${doc.filename} ${doc.info} ${formatDate(doc.date)}`.toLocaleLowerCase("de-DE").includes(query.toLocaleLowerCase("de-DE"))}>
                      <ComboboxInput id={`${formId}-evidence`} placeholder="Belegnummer oder Dateiname" showClear />
                      <ComboboxContent>
                        <ComboboxEmpty>Kein Beleg gefunden.</ComboboxEmpty>
                        <ComboboxList>{(doc: EvidenceDocument) => <ComboboxItem key={doc.id} value={doc}>
                          <div className="flex w-full min-w-0 items-start justify-between gap-3 py-1">
                            <div className="flex min-w-0 flex-col gap-0.5">
                              <span className="break-words">Beleg {doc.number}</span>
                              <span className="break-all text-xs text-muted-foreground">{doc.filename}</span>
                            </div>
                            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{formatDate(doc.date)}</span>
                          </div>
                        </ComboboxItem>}</ComboboxList>
                      </ComboboxContent>
                    </Combobox>}
              <FieldDescription>Zum Beispiel das unterschriebene Protokoll. Neue Belege lädst du unter <Link href="/documents" className="underline underline-offset-4">Belege</Link> hoch.</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor={`${formId}-reference`}>Aktenzeichen oder Protokollnummer</FieldLabel>
              <Input id={`${formId}-reference`} value={reference} maxLength={200} disabled={eventBusy} onChange={(event) => { setReference(event.target.value); setEventError(null) }} />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${formId}-note`}>Begründung</FieldLabel>
              <Textarea id={`${formId}-note`} value={note} maxLength={2000} rows={3} disabled={eventBusy} onChange={(event) => { setNote(event.target.value); setEventError(null) }} />
            </Field>
          </FieldGroup>
          <Button type="submit" className="w-fit" disabled={eventBusy || (type === "approved_preparation" && !!approveBlocked)}>
            {eventBusy && <Spinner data-icon="inline-start" aria-hidden />}
            {eventBusy ? "Wird gespeichert …" : type === "approved_preparation" ? "Freigabe speichern" : "Ablehnung speichern"}
          </Button>
        </form>}
      </Section>

      {closing.decisions.length > 0 && <Section title="Abschlussangaben">
        <ItemGroup className="gap-2">
          {closing.decisions.map((decision) => <Item key={decision.kind} variant="outline" size="sm">
            <ItemContent className="min-w-0">
              <ItemTitle className="line-clamp-none">{decisionLabels[decision.kind] ?? "Weitere Angabe"}{decision.amount !== undefined && <span className="ml-2 font-normal tabular-nums text-muted-foreground">{formatMinor(decision.amount)}</span>}</ItemTitle>
              <ItemDescription className="line-clamp-none break-words">{decision.note}</ItemDescription>
            </ItemContent>
          </Item>)}
        </ItemGroup>
      </Section>}

      {downloadError && <Alert variant="destructive"><AlertTitle>Nicht heruntergeladen</AlertTitle><AlertDescription>{downloadError}</AlertDescription></Alert>}

      {closing.documents.length > 0 && <Disclosure label={`Belege im Abschluss (${closing.documents.length})`}>
        <ItemGroup className="gap-2">
          {closing.documents.map((doc) => <Item key={doc.document_id} variant="outline" size="sm">
            <ItemContent className="min-w-0">
              <ItemTitle className="max-w-full truncate" title={doc.filename ?? undefined}>{doc.filename ?? "Beleg"}</ItemTitle>
              <ItemDescription>{documentSize(doc.bytes)}</ItemDescription>
            </ItemContent>
            <ItemActions>{downloadButton(doc.document_id, doc.filename, doc.filename ?? "Beleg")}</ItemActions>
          </Item>)}
        </ItemGroup>
      </Disclosure>}

      <Disclosure label="Technische Angaben">
        <div className="flex min-w-0 flex-col gap-3 rounded-lg bg-muted/50 p-3 font-mono text-xs break-all">
          <Facts rows={[
            ["Abschluss-ID", closing.id],
            ...(closing.replaces_id ? [["Vorgänger-ID", closing.replaces_id] as [string, ReactNode]] : []),
            ["Prüfsumme Stand", closing.snapshot_hash],
            ["Prüfsumme Quellen", closing.source_hash],
          ]} />
          {closing.blocking_issues.length > 0 && <ul className="flex flex-col gap-1">
            {closing.blocking_issues.map((issue, index) => <li key={`${issue.code}-${index}`}>{issue.code}{issue.ids?.length ? `: ${issue.ids.join(", ")}` : ""}</li>)}
          </ul>}
        </div>
      </Disclosure>
    </>}
  </BookkeepingDrawer>
}
