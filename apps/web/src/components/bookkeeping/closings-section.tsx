"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { AlertCircleIcon, ChevronRightIcon, DownloadIcon, FileArchiveIcon, FilePlusIcon, InfoIcon, RefreshCwIcon, XIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Drawer, DrawerContent, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
import { BookkeepingRowMenu } from "./bookkeeping-row-menu"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@/components/ui/item"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import {
  addClosingEvent,
  closingError,
  createClosing,
  downloadClosingDocument,
  isClosingId,
  listClosings,
  readClosing,
  type ClosingEventType,
  type ClosingRecord,
} from "@/lib/closings"

const statusLabels: Record<ClosingRecord["status"], { label: string; variant: "secondary" | "default" | "destructive" }> = {
  prepared: { label: "Vorbereitet", variant: "secondary" },
  approved_preparation: { label: "Freigegeben (Vorbereitung)", variant: "default" },
  rejected: { label: "Abgelehnt", variant: "destructive" },
}

const eventTypeLabels: Record<ClosingEventType, string> = {
  approved_preparation: "Vorbereitung freigeben",
  rejected: "Vorbereitung ablehnen",
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace(".", ",")} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(".", ",")} MB`
}

function formatDateTime(value: string): string {
  if (!value) return "–"
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Berlin" }).format(date)
}

function currentYear(): number {
  return Number(new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", year: "numeric" }).format(new Date()))
}

export function ClosingsSection() {
  const [closings, setClosings] = useState<ClosingRecord[] | null>(null)
  const [total, setTotal] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const [filterYear, setFilterYear] = useState("")

  const [year, setYear] = useState(String(currentYear() - 1))
  const [reason, setReason] = useState("")
  const [replacesId, setReplacesId] = useState("")
  const [showReplaces, setShowReplaces] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const [createBusy, setCreateBusy] = useState(false)

  const detailOpener = useRef<HTMLElement | null>(null)
  const [detailId, setDetailId] = useState<string | null>(null)
  const [detail, setDetail] = useState<ClosingRecord | null>(null)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [detailRevision, setDetailRevision] = useState(0)

  const [eventType, setEventType] = useState<ClosingEventType>("approved_preparation")
  const [eventDocumentId, setEventDocumentId] = useState("")
  const [eventReference, setEventReference] = useState("")
  const [eventNote, setEventNote] = useState("")
  const [eventError, setEventError] = useState<string | null>(null)
  const [eventBusy, setEventBusy] = useState(false)
  const [downloadBusy, setDownloadBusy] = useState<string | null>(null)
  const [downloadError, setDownloadError] = useState<string | null>(null)

  const reload = useCallback(() => setRevision((value) => value + 1), [])

  useEffect(() => {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 20000)
    let active = true
    async function load() {
      try {
        const parsedYear = filterYear.trim() ? Number(filterYear.trim()) : undefined
        const list = await listClosings(controller.signal, {
          ...(parsedYear !== undefined && Number.isInteger(parsedYear) ? { year: parsedYear } : {}),
          limit: 25,
        })
        if (active) {
          setClosings(list.data)
          setTotal(list.total)
          setError(null)
        }
      } catch (loadError) {
        if (active) {
          setError(closingError(loadError))
          setClosings([])
          setTotal(0)
        }
      } finally {
        clearTimeout(timeout)
      }
    }
    void load()
    return () => {
      active = false
      clearTimeout(timeout)
      controller.abort()
    }
  }, [revision, filterYear])

  useEffect(() => {
    if (!detailId) return
    const id = detailId
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 20000)
    let active = true
    async function load() {
      try {
        const record = await readClosing(id, controller.signal)
        if (active) {
          setDetail(record)
          setDetailError(null)
          setEventDocumentId("")
        }
      } catch (loadError) {
        if (active) {
          setDetail(null)
          setDetailError(closingError(loadError))
        }
      } finally {
        clearTimeout(timeout)
      }
    }
    void load()
    return () => {
      active = false
      clearTimeout(timeout)
      controller.abort()
    }
  }, [detailId, detailRevision])

  async function submitCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (createBusy) return
    setCreateError(null)
    const parsedYear = Number(year)
    if (!Number.isInteger(parsedYear) || parsedYear < 1900 || parsedYear > 9998) {
      setCreateError("Das Jahr muss zwischen 1900 und 9998 liegen.")
      return
    }
    if (!reason.trim()) {
      setCreateError("Gib eine Begründung ein, zum Beispiel was dieser Stand festhält.")
      return
    }
    if (replacesId.trim() && !isClosingId(replacesId)) {
      setCreateError("Die Vorgänger-ID ist keine gültige Abschluss-ID.")
      return
    }
    setCreateBusy(true)
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 60000)
    try {
      const record = await createClosing({ year: parsedYear, reason, replaces_id: replacesId.trim() || undefined }, controller.signal)
      setReason("")
      setReplacesId("")
      setShowReplaces(false)
      setDetailId(record.id)
      reload()
    } catch (createFailure) {
      setCreateError(closingError(createFailure))
    } finally {
      clearTimeout(timeout)
      setCreateBusy(false)
    }
  }

  async function submitEvent() {
    if (!detail || eventBusy) return
    setEventError(null)
    if (!isClosingId(eventDocumentId)) {
      setEventError("Die Nachweis-ID muss die UUID eines archivierten Originals sein.")
      return
    }
    if (!eventReference.trim() || !eventNote.trim()) {
      setEventError("Referenz und Notiz sind Pflicht. Sie dokumentieren deine Entscheidung.")
      return
    }
    setEventBusy(true)
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 60000)
    try {
      const record = await addClosingEvent(
        detail.id,
        { type: eventType, document_id: eventDocumentId, reference: eventReference, note: eventNote },
        controller.signal
      )
      setDetail(record)
      setEventReference("")
      setEventNote("")
      setEventDocumentId("")
      reload()
    } catch (eventFailure) {
      setEventError(closingError(eventFailure))
    } finally {
      clearTimeout(timeout)
      setEventBusy(false)
    }
  }

  async function downloadDocument(documentId: string, fallbackName: string | null) {
    if (!detail || downloadBusy) return
    setDownloadBusy(documentId)
    setDownloadError(null)
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 60000)
    try {
      const { blob, filename } = await downloadClosingDocument(detail.id, documentId, controller.signal)
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement("a")
      anchor.href = url
      anchor.download = fallbackName ?? filename
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      setTimeout(() => URL.revokeObjectURL(url), 5000)
    } catch (downloadFailure) {
      setDownloadError(closingError(downloadFailure))
    } finally {
      clearTimeout(timeout)
      setDownloadBusy(null)
    }
  }

  function openDetail(opener: HTMLElement | null, id: string) {
    detailOpener.current = opener
    setDetailRevision((value) => value + 1)
    setDetailId(id)
  }

  function startFollowUp(closing: ClosingRecord) {
    setReplacesId(closing.id)
    setShowReplaces(true)
    setYear(String(closing.year))
    // The menu restores focus to its trigger on close; move it to the form afterwards.
    requestAnimationFrame(() => requestAnimationFrame(focusCreate))
  }

  function focusCreate() {
    const field = document.getElementById("closing-year")
    field?.scrollIntoView({ behavior: "smooth", block: "center" })
    field?.focus({ preventScroll: true })
  }

  const loading = closings === null
  const status = detail ? statusLabels[detail.status] : null

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle id="closings-title" tabIndex={-1} className="outline-none"><h2>Abschlüsse</h2></CardTitle>
          <CardDescription>
            Halte den Stand deines Journals für ein Geschäftsjahr fest und erfasse die Freigabe. Das ist eine Vorbereitung,
            kein fertiger HGB- oder Steuerabschluss und keine Übermittlung an Behörden.
          </CardDescription>
          <CardAction>
            <Tooltip>
              <TooltipTrigger render={<Button variant="outline" size="icon" aria-label="Liste neu laden" onClick={reload} />}><RefreshCwIcon /></TooltipTrigger>
              <TooltipContent>Liste neu laden</TooltipContent>
            </Tooltip>
          </CardAction>
        </CardHeader>
        <CardContent className="flex min-w-0 flex-col gap-4">
          {error && (
            <Alert variant="destructive">
              <AlertCircleIcon />
              <AlertTitle>Abschlüsse konnten nicht geladen werden</AlertTitle>
              <AlertDescription>
                {error}
                <Button variant="outline" className="mt-2 w-fit" onClick={reload}>
                  Erneut versuchen
                </Button>
              </AlertDescription>
            </Alert>
          )}
          {(filterYear || total > 0) && <div className="flex flex-wrap items-end gap-3">
            <Field className="w-32">
              <FieldLabel htmlFor="closing-filter-year">Jahr</FieldLabel>
              <Input
                id="closing-filter-year"
                inputMode="numeric"
                placeholder="Alle"
                value={filterYear}
                onChange={(event) => setFilterYear(event.target.value.replace(/[^0-9]/g, "").slice(0, 4))}
              />
            </Field>
            {!loading && <p className="pb-1.5 text-sm text-muted-foreground">{total} {total === 1 ? "Abschluss" : "Abschlüsse"}</p>}
          </div>}
          {loading ? (
            <div role="status" aria-label="Abschlüsse werden geladen" className="flex flex-col gap-2">
              {Array.from({ length: 4 }, (_, index) => (
                <Skeleton key={index} className="h-12 w-full" />
              ))}
            </div>
          ) : closings.length === 0 && !error ? (
            <Empty className="border">
              <EmptyHeader>
                <EmptyMedia variant="icon"><FileArchiveIcon /></EmptyMedia>
                <EmptyTitle>{filterYear ? `Kein Abschluss für ${filterYear}` : "Noch keine Abschlüsse"}</EmptyTitle>
                <EmptyDescription>Lege die erste Abschlussvorbereitung für ein Geschäftsjahr an.</EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button variant="outline" onClick={focusCreate}><FilePlusIcon data-icon="inline-start" />Abschluss anlegen</Button>
              </EmptyContent>
            </Empty>
          ) : (
            <div className="overflow-x-auto rounded-lg border">
              <Table aria-label="Abschlussvorbereitungen">
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-3">Jahr</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="hidden md:table-cell">Erstellt</TableHead>
                    <TableHead className="hidden lg:table-cell">Prüfpunkte</TableHead>
                    <TableHead className="pr-3 text-right"><span className="sr-only">Aktionen</span></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {closings.map((closing) => {
                    const badge = statusLabels[closing.status]
                    return (
                      <TableRow key={closing.id}>
                        <TableCell className="pl-3 font-medium tabular-nums">{closing.year}<span className="ml-2 text-xs font-normal text-muted-foreground">Version {closing.version}</span></TableCell>
                        <TableCell>
                          <Badge variant={badge.variant}>{badge.label}</Badge>
                        </TableCell>
                        <TableCell className="hidden whitespace-nowrap md:table-cell">{formatDateTime(closing.created_at)}</TableCell>
                        <TableCell className="hidden lg:table-cell">
                          {closing.blocking_issues.length ? (
                            <Badge variant="destructive">{closing.blocking_issues.length} offen</Badge>
                          ) : (
                            <span className="text-muted-foreground">Keine</span>
                          )}
                        </TableCell>
                        <TableCell className="pr-3 text-right">
                          <div className="flex justify-end gap-1">
                            <Button variant="outline" size="sm" onClick={(event) => openDetail(event.currentTarget, closing.id)}>
                              Details
                            </Button>
                            <BookkeepingRowMenu label={`Abschluss ${closing.year}, Version ${closing.version}`} blockedReason="Abschlussakten sind ab der Vorbereitung unveränderliche Nachweisstände. Auch abgelehnte oder ersetzte Versionen bleiben erhalten, es gibt keinen Löschweg.">
                              {(opener) => <>
                                <DropdownMenuItem onClick={() => openDetail(opener(), closing.id)}>Details ansehen</DropdownMenuItem>
                                <DropdownMenuItem onClick={() => startFollowUp(closing)}>Folgeversion anlegen</DropdownMenuItem>
                              </>}
                            </BookkeepingRowMenu>
                          </div>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle><h2>Abschluss anlegen</h2></CardTitle>
          <CardDescription>OpenFibu hält den aktuellen Stand deines Journals für das Kalenderjahr fest. Andere Geschäftsjahre werden nicht unterstützt.</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={(event) => void submitCreate(event)} className="flex min-w-0 flex-col gap-4">
            {createError && (
              <Alert variant="destructive">
                <AlertCircleIcon />
                <AlertTitle>Abschluss nicht angelegt</AlertTitle>
                <AlertDescription>{createError}</AlertDescription>
              </Alert>
            )}
            <FieldGroup className="gap-4">
              <Field className="w-32">
                <FieldLabel htmlFor="closing-year">Jahr</FieldLabel>
                <Input id="closing-year" inputMode="numeric" value={year} disabled={createBusy} onChange={(event) => setYear(event.target.value.replace(/[^0-9]/g, "").slice(0, 4))} />
              </Field>
              <Field>
                <FieldLabel htmlFor="closing-reason">Begründung</FieldLabel>
                <Textarea
                  id="closing-reason"
                  value={reason}
                  maxLength={2000}
                  rows={3}
                  disabled={createBusy}
                  placeholder="Was hält dieser Abschlussstand fest?"
                  onChange={(event) => setReason(event.target.value)}
                />
              </Field>
              <Collapsible open={showReplaces || !!replacesId.trim()} onOpenChange={setShowReplaces} className="flex flex-col gap-3">
                <CollapsibleTrigger render={<Button type="button" variant="ghost" size="sm" className="group -ml-2 w-fit" />}>
                  <ChevronRightIcon data-icon="inline-start" className="transition-transform group-data-panel-open:rotate-90" />Als Folgeversion anlegen
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <Field>
                    <FieldLabel htmlFor="closing-replaces">Vorgänger-ID</FieldLabel>
                    <Input
                      id="closing-replaces"
                      value={replacesId}
                      disabled={createBusy}
                      placeholder="UUID der direkten Vorgängerversion"
                      onChange={(event) => setReplacesId(event.target.value)}
                    />
                    <FieldDescription>Nur für eine Korrektur. Sie verweist immer auf die direkte Vorgängerversion. Am einfachsten über „Folgeversion anlegen“ im Menü einer Zeile.</FieldDescription>
                  </Field>
                </CollapsibleContent>
              </Collapsible>
            </FieldGroup>
            <Button type="submit" className="w-fit" disabled={createBusy}>
              {createBusy ? <Spinner data-icon="inline-start" aria-hidden /> : <FilePlusIcon data-icon="inline-start" />}
              {createBusy ? "Abschluss wird angelegt …" : "Abschluss anlegen"}
            </Button>
          </form>
        </CardContent>
      </Card>

      <Drawer open={detailId !== null} swipeDirection="right"
        onOpenChange={(open, details) => { if (!open) { if (eventBusy) { details.cancel(); return } setDetailId(null) } }}
        onOpenChangeComplete={(open) => { if (!open) { setDetail(null); setDetailError(null); setEventError(null); setDownloadError(null) } }}>
        <DrawerContent className="h-dvh w-full max-w-full sm:w-[min(40rem,calc(100vw-3rem))] motion-reduce:transition-none"
          finalFocus={() => detailOpener.current?.isConnected ? detailOpener.current : document.getElementById("closings-title")}>
          <DrawerHeader className="flex-row items-start justify-between gap-4 p-4 sm:px-6">
            <div className="flex min-w-0 flex-col gap-1">
              <DrawerTitle>{detail ? `Abschluss ${detail.year}, Version ${detail.version}` : "Abschlussdetails"}</DrawerTitle>
              <DrawerDescription>{detail ? `Erstellt am ${formatDateTime(detail.created_at)} von ${detail.created_by || "unbekannt"}` : "Wird geladen …"}</DrawerDescription>
            </div>
            <Button variant="ghost" size="icon" aria-label="Schließen" disabled={eventBusy} onClick={() => setDetailId(null)}><XIcon /></Button>
          </DrawerHeader>
          <Separator />
          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-6 overflow-y-auto p-4 sm:p-6">
            {detailError && (
              <Alert variant="destructive">
                <AlertCircleIcon />
                <AlertTitle>Abschluss nicht verfügbar</AlertTitle>
                <AlertDescription>
                  {detailError}
                  <Button variant="outline" className="mt-2 w-fit" onClick={() => setDetailRevision((value) => value + 1)}>
                    Erneut versuchen
                  </Button>
                </AlertDescription>
              </Alert>
            )}

            {!detail && !detailError && (
              <div role="status" aria-label="Abschluss wird geladen" className="flex flex-col gap-2">
                {Array.from({ length: 6 }, (_, index) => (
                  <Skeleton key={index} className="h-10 w-full" />
                ))}
              </div>
            )}

            {detail && status && <>
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={status.variant}>{status.label}</Badge>
                  {detail.blocking_issues.length > 0 && <Badge variant="destructive">{detail.blocking_issues.length} {detail.blocking_issues.length === 1 ? "offener Prüfpunkt" : "offene Prüfpunkte"}</Badge>}
                </div>
                {detail.reason && <p className="text-sm whitespace-pre-wrap break-words">{detail.reason}</p>}
                <p className="font-mono text-xs break-all text-muted-foreground" title={detail.snapshot_hash}>Snapshot {detail.snapshot_hash.slice(0, 16)}…</p>
              </div>

              {detail.blocking_issues.length > 0 && (
                <section aria-labelledby="closing-issues-title" className="flex flex-col gap-2">
                  <h3 id="closing-issues-title" className="text-sm font-medium">Offene Prüfpunkte</h3>
                  <ItemGroup className="gap-2">
                    {detail.blocking_issues.map((issue, index) => (
                      <Item key={`${issue.code}-${index}`} variant="outline" size="sm">
                        <ItemContent className="min-w-0">
                          <ItemTitle className="line-clamp-none">{issue.action}</ItemTitle>
                          <ItemDescription className="line-clamp-none font-mono text-xs break-all">
                            {issue.code}
                            {issue.ids && issue.ids.length > 0 && <span className="block">{issue.ids.join(", ")}</span>}
                          </ItemDescription>
                        </ItemContent>
                      </Item>
                    ))}
                  </ItemGroup>
                </section>
              )}

              <section aria-labelledby="closing-documents-title" className="flex flex-col gap-2">
                <h3 id="closing-documents-title" className="text-sm font-medium">Abschlussdokumente <span className="text-muted-foreground tabular-nums">{detail.documents.length}</span></h3>
                {downloadError && (
                  <Alert variant="destructive">
                    <AlertCircleIcon />
                    <AlertTitle>Dokument nicht heruntergeladen</AlertTitle>
                    <AlertDescription>{downloadError}</AlertDescription>
                  </Alert>
                )}
                {detail.documents.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Dieser Stand enthält keine archivierten Dokumente.</p>
                ) : (
                  <ItemGroup className="gap-2">
                    {detail.documents.map((document) => (
                      <Item key={document.document_id} variant="outline" size="sm">
                        <ItemContent className="min-w-0">
                          <ItemTitle className="max-w-full truncate" title={document.filename ?? document.document_id}>{document.filename ?? "Abschlussdokument"}</ItemTitle>
                          <ItemDescription className="text-xs">{formatBytes(document.bytes)}<span className="block font-mono break-all">{document.document_id}</span></ItemDescription>
                        </ItemContent>
                        <ItemActions>
                          <Button variant="outline" size="sm" disabled={downloadBusy !== null} onClick={() => void downloadDocument(document.document_id, document.filename)}>
                            {downloadBusy === document.document_id ? <Spinner data-icon="inline-start" aria-hidden /> : <DownloadIcon data-icon="inline-start" />}
                            Herunterladen
                          </Button>
                        </ItemActions>
                      </Item>
                    ))}
                  </ItemGroup>
                )}
              </section>

              <section aria-labelledby="closing-events-title" className="flex flex-col gap-2">
                <h3 id="closing-events-title" className="text-sm font-medium">Entscheidung</h3>
                {detail.events.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Noch keine Entscheidung erfasst. Pro Version ist genau eine Entscheidung möglich.</p>
                ) : (
                  <ItemGroup className="gap-2">
                    {detail.events.map((event) => (
                      <Item key={event.id} variant="outline" size="sm" className="items-start">
                        <ItemContent className="min-w-0 gap-1.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant={event.type === "approved_preparation" ? "default" : "destructive"}>
                              {event.type === "approved_preparation" ? "Freigegeben" : "Abgelehnt"}
                            </Badge>
                            <span className="text-xs text-muted-foreground">{formatDateTime(event.created_at)}, {event.created_by}</span>
                          </div>
                          <p>Referenz: {event.reference}</p>
                          <p className="leading-relaxed whitespace-pre-wrap text-muted-foreground">{event.note}</p>
                          <p className="font-mono text-xs break-all text-muted-foreground">Nachweis {event.document_id}</p>
                        </ItemContent>
                      </Item>
                    ))}
                  </ItemGroup>
                )}
              </section>

              {detail.events.length === 0 && (
                <section aria-labelledby="closing-event-form-title" className="flex flex-col gap-4 rounded-xl border p-4">
                  <h3 id="closing-event-form-title" className="text-sm font-medium">Entscheidung erfassen</h3>
                  <Alert role="note">
                    <InfoIcon />
                    <AlertTitle>Die Freigabe ist eine verantwortliche Erklärung</AlertTitle>
                    <AlertDescription>
                      Sie bestätigt die Prüfung genau dieses Stands. Sie sperrt keine Perioden und bucht keine Eröffnungs-,
                      Abschluss- oder Rücklagenwerte. Offene Prüfpunkte und fehlende Pflichtunterlagen sperren die Freigabe.
                    </AlertDescription>
                  </Alert>
                  {eventError && (
                    <Alert variant="destructive">
                      <AlertCircleIcon />
                      <AlertTitle>Entscheidung nicht gespeichert</AlertTitle>
                      <AlertDescription>{eventError}</AlertDescription>
                    </Alert>
                  )}
                  <FieldGroup className="gap-4">
                    <Field>
                      <FieldLabel id="closing-event-type-label">Entscheidung</FieldLabel>
                      <ToggleGroup aria-labelledby="closing-event-type-label" variant="outline" className="flex-wrap" disabled={eventBusy} value={[eventType]} onValueChange={(value) => { const next = value[0]; if (next === "approved_preparation" || next === "rejected") setEventType(next) }}>
                        {(Object.keys(eventTypeLabels) as ClosingEventType[]).map((type) => <ToggleGroupItem key={type} value={type} className="px-3 text-muted-foreground aria-pressed:text-foreground">{eventTypeLabels[type]}</ToggleGroupItem>)}
                      </ToggleGroup>
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="closing-event-reference">Referenz</FieldLabel>
                      <Input
                        id="closing-event-reference"
                        value={eventReference}
                        maxLength={200}
                        disabled={eventBusy}
                        placeholder="Protokoll- oder Aktenzeichen"
                        onChange={(event) => setEventReference(event.target.value)}
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="closing-event-document">Nachweis-ID</FieldLabel>
                      <Input
                        id="closing-event-document"
                        value={eventDocumentId}
                        disabled={eventBusy}
                        placeholder="UUID des archivierten Originals"
                        onChange={(event) => setEventDocumentId(event.target.value)}
                      />
                      <FieldDescription>Verweist auf ein archiviertes Original dieses Mandanten, etwa das unterschriebene Protokoll.</FieldDescription>
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="closing-event-note">Notiz</FieldLabel>
                      <Textarea
                        id="closing-event-note"
                        value={eventNote}
                        maxLength={2000}
                        rows={3}
                        disabled={eventBusy}
                        placeholder="Begründung der Entscheidung"
                        onChange={(event) => setEventNote(event.target.value)}
                      />
                    </Field>
                  </FieldGroup>
                  <Button className="w-fit" disabled={eventBusy} onClick={() => void submitEvent()}>
                    {eventBusy && <Spinner data-icon="inline-start" aria-hidden />}
                    {eventBusy ? "Wird gespeichert …" : "Entscheidung speichern"}
                  </Button>
                </section>
              )}

              {detail.decisions.length > 0 && (
                <section aria-labelledby="closing-decisions-title" className="flex flex-col gap-2">
                  <h3 id="closing-decisions-title" className="text-sm font-medium">Entscheidungen im Snapshot <span className="text-muted-foreground tabular-nums">{detail.decisions.length}</span></h3>
                  <ItemGroup className="gap-2">
                    {detail.decisions.map((decision) => (
                      <Item key={decision.kind} variant="outline" size="sm">
                        <ItemContent className="min-w-0">
                          <ItemTitle className="line-clamp-none font-mono text-xs">{decision.kind}</ItemTitle>
                          <ItemDescription className="line-clamp-none">{decision.note}<span className="block font-mono text-xs break-all">Nachweis {decision.document_id}</span></ItemDescription>
                        </ItemContent>
                      </Item>
                    ))}
                  </ItemGroup>
                </section>
              )}
            </>}
          </div>
          <Separator />
          <DrawerFooter className="p-4 sm:flex-row sm:justify-end sm:px-6">
            <Button variant="outline" disabled={eventBusy} onClick={() => setDetailId(null)}>
              Schließen
            </Button>
          </DrawerFooter>
        </DrawerContent>
      </Drawer>
    </div>
  )
}
