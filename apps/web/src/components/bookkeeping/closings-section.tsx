"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { AlertCircleIcon, DownloadIcon, FilePlusIcon, InfoIcon, RefreshCwIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { BookkeepingRowMenu } from "./bookkeeping-row-menu"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { Empty, EmptyDescription, EmptyTitle } from "@/components/ui/empty"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Textarea } from "@/components/ui/textarea"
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
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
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
      setCreateError("Eine Begründung ist erforderlich. Sie beschreibt, was dieser Abschlussstand festhält.")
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
      setEventError("Die Dokument-ID muss eine gültige UUID eines archivierten Originals sein.")
      return
    }
    if (!eventReference.trim() || !eventNote.trim()) {
      setEventError("Referenz und Notiz sind erforderlich und dokumentieren die verantwortliche Entscheidung.")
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

  const loading = closings === null
  const status = detail ? statusLabels[detail.status] : null

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Abschlüsse</CardTitle>
          <CardDescription>
            Jahresabschluss-Vorbereitung anlegen, Ereignisse einsehen und Abschlussdokumente herunterladen. Das ist eine
            Vorbereitung, kein fertiger HGB- oder Steuerabschluss und keine Behördenübermittlung.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex min-w-0 flex-col gap-4">
          <Alert>
            <InfoIcon />
            <AlertTitle>Freigabe ist eine verantwortliche Erklärung</AlertTitle>
            <AlertDescription>
              Die Freigabe bestätigt die Prüfung genau dieses Standes. Sie sperrt keine Perioden und bucht keine
              Eröffnungs-, Abschluss- oder Rücklagenwerte. Offene Prüfpunkte und fehlende Pflichtunterlagen sperren die
              Freigabe serverseitig.
            </AlertDescription>
          </Alert>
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
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <Field className="sm:max-w-40">
              <FieldLabel htmlFor="closing-filter-year">Jahr filtern</FieldLabel>
              <Input
                id="closing-filter-year"
                inputMode="numeric"
                placeholder="Alle"
                value={filterYear}
                onChange={(event) => setFilterYear(event.target.value.replace(/[^0-9]/g, "").slice(0, 4))}
              />
            </Field>
            <Button variant="outline" size="icon" aria-label="Abschlussliste aktualisieren" title="Aktualisieren" onClick={reload}>
              <RefreshCwIcon />
            </Button>
            {!loading && <p className="text-sm text-muted-foreground">{total} {total === 1 ? "Abschluss" : "Abschlüsse"}</p>}
          </div>
          {loading ? (
            <div role="status" aria-label="Abschlüsse werden geladen" className="flex flex-col gap-2">
              {Array.from({ length: 4 }, (_, index) => (
                <Skeleton key={index} className="h-12 w-full" />
              ))}
            </div>
          ) : closings.length === 0 && !error ? (
            <Empty>
              <EmptyTitle>Noch keine Abschlüsse</EmptyTitle>
              <EmptyDescription>Lege unten die erste Abschlussvorbereitung für ein Geschäftsjahr an.</EmptyDescription>
            </Empty>
          ) : (
            <div className="overflow-x-auto">
              <Table aria-label="Abschlussvorbereitungen">
                <TableHeader>
                  <TableRow>
                    <TableHead>Jahr</TableHead>
                    <TableHead>Version</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="hidden md:table-cell">Erstellt</TableHead>
                    <TableHead className="hidden lg:table-cell">Prüfpunkte</TableHead>
                    <TableHead className="text-right">Aktion</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {closings.map((closing) => {
                    const badge = statusLabels[closing.status]
                    return (
                      <TableRow key={closing.id}>
                        <TableCell className="font-medium tabular-nums">{closing.year}</TableCell>
                        <TableCell className="tabular-nums">v{closing.version}</TableCell>
                        <TableCell>
                          <Badge variant={badge.variant}>{badge.label}</Badge>
                        </TableCell>
                        <TableCell className="hidden whitespace-nowrap md:table-cell">{formatDateTime(closing.created_at)}</TableCell>
                        <TableCell className="hidden lg:table-cell">
                          {closing.blocking_issues.length ? (
                            <Badge variant="destructive">{closing.blocking_issues.length} offen</Badge>
                          ) : (
                            <Badge variant="secondary">Keine</Badge>
                          )}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex justify-end gap-2">
                            <Button variant="outline" size="sm" onClick={(event) => { detailOpener.current = event.currentTarget; setDetailRevision((value) => value + 1); setDetailId(closing.id) }}>
                              Details
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              title="Folgeversion dieser Version anlegen"
                              onClick={() => {
                                setReplacesId(closing.id)
                                setYear(String(closing.year))
                                document.getElementById("closing-year")?.scrollIntoView({ behavior: "smooth", block: "center" })
                                document.getElementById("closing-year")?.focus({ preventScroll: true })
                              }}
                            >
                              Neue Version
                            </Button>
                            <BookkeepingRowMenu label={`Abschluss ${closing.year}, Version ${closing.version}`} blockedReason="Abschlussakten sind bereits ab der Vorbereitung unveränderliche Nachweisstände. Auch abgelehnte oder ersetzte Versionen bleiben erhalten; es gibt keinen Löschweg.">
                              {(opener) => <DropdownMenuItem onClick={() => { detailOpener.current = opener(); setDetailRevision((value) => value + 1); setDetailId(closing.id) }}>Details ansehen</DropdownMenuItem>}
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
          <CardTitle>Abschluss anlegen</CardTitle>
          <CardDescription>
            Der Server erzeugt den Snapshot selbst aus dem aktuellen Journal. Nur Kalenderjahre werden unterstützt.
          </CardDescription>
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
            <FieldGroup className="grid grid-cols-1 gap-4 sm:grid-cols-[10rem_1fr]">
              <Field>
                <FieldLabel htmlFor="closing-year">Jahr</FieldLabel>
                <Input id="closing-year" inputMode="numeric" value={year} disabled={createBusy} onChange={(event) => setYear(event.target.value.replace(/[^0-9]/g, "").slice(0, 4))} />
              </Field>
              <Field>
                <FieldLabel htmlFor="closing-replaces">Vorgänger-ID (nur für Folgeversion)</FieldLabel>
                <Input
                  id="closing-replaces"
                  value={replacesId}
                  disabled={createBusy}
                  placeholder="UUID der unmittelbar vorherigen Version"
                  onChange={(event) => setReplacesId(event.target.value)}
                />
                <FieldDescription>Leer lassen für die erste Version eines Jahres. Eine Korrektur verweist immer auf die direkte Vorgängerversion.</FieldDescription>
              </Field>
            </FieldGroup>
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
            <div>
              <Button type="submit" disabled={createBusy}>
                {createBusy ? (
                  <>
                    <Spinner data-icon="inline-start" />
                    Abschluss wird berechnet …
                  </>
                ) : (
                  <>
                    <FilePlusIcon data-icon="inline-start" />
                    Abschluss erzeugen
                  </>
                )}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <Dialog open={detailId !== null} onOpenChange={(open) => { if (!open) { setDetailId(null); setDetail(null); setDetailError(null); setEventError(null); setDownloadError(null) } }}>
        <DialogContent className="max-h-[90dvh] min-w-0 overflow-y-auto sm:max-w-3xl" finalFocus={() => detailOpener.current?.isConnected ? detailOpener.current : document.getElementById("bookkeeping-title")}>
          <DialogHeader>
            <DialogTitle>
              {detail ? `Abschluss ${detail.year} · Version ${detail.version}` : "Abschlussdetails"}
            </DialogTitle>
            <DialogDescription>
              {detail ? (
                <>Erstellt {formatDateTime(detail.created_at)} von {detail.created_by || "–"}. {detail.reason}</>
              ) : (
                "Der Abschlussstand wird geladen."
              )}
            </DialogDescription>
          </DialogHeader>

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

          {detail && status && (
            <div className="flex min-w-0 flex-col gap-5">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={status.variant}>{status.label}</Badge>
                {detail.blocking_issues.length > 0 && <Badge variant="destructive">{detail.blocking_issues.length} offene Prüfpunkte</Badge>}
                <span className="font-mono text-xs break-all text-muted-foreground">Snapshot {detail.snapshot_hash.slice(0, 16)}…</span>
              </div>

              {detail.blocking_issues.length > 0 && (
                <section aria-label="Offene Prüfpunkte" className="flex flex-col gap-2">
                  <h3 className="text-sm font-medium">Offene Prüfpunkte</h3>
                  <ul className="flex flex-col gap-2">
                    {detail.blocking_issues.map((issue, index) => (
                      <li key={`${issue.code}-${index}`} className="rounded-lg border p-3 text-sm">
                        <p className="font-mono text-xs">{issue.code}</p>
                        <p className="mt-1 leading-relaxed">{issue.action}</p>
                        {issue.ids && issue.ids.length > 0 && (
                          <p className="mt-1 font-mono text-xs break-all text-muted-foreground">{issue.ids.join(", ")}</p>
                        )}
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              <section aria-label="Abschlussdokumente" className="flex flex-col gap-2">
                <h3 className="text-sm font-medium">Abschlussdokumente ({detail.documents.length})</h3>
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
                  <ul className="flex flex-col gap-2">
                    {detail.documents.map((document) => (
                      <li key={document.document_id} className="flex flex-col gap-2 rounded-lg border p-3 sm:flex-row sm:items-center sm:justify-between">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium" title={document.filename ?? document.document_id}>
                            {document.filename ?? "Abschlussdokument"}
                          </p>
                          <p className="font-mono text-xs break-all text-muted-foreground">
                            {document.document_id} · {formatBytes(document.bytes)}
                          </p>
                        </div>
                        <Button
                          variant="outline"
                          size="sm"
                          className="w-fit shrink-0"
                          disabled={downloadBusy !== null}
                          onClick={() => void downloadDocument(document.document_id, document.filename)}
                        >
                          {downloadBusy === document.document_id ? <Spinner data-icon="inline-start" /> : <DownloadIcon data-icon="inline-start" />}
                          Herunterladen
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section aria-label="Abschlussereignisse" className="flex flex-col gap-2">
                <h3 className="text-sm font-medium">Abschlussereignisse ({detail.events.length})</h3>
                {detail.events.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Noch keine Entscheidung erfasst. Pro Version ist genau eine Entscheidung möglich.</p>
                ) : (
                  <ul className="flex flex-col gap-2">
                    {detail.events.map((event) => (
                      <li key={event.id} className="rounded-lg border p-3 text-sm">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant={event.type === "approved_preparation" ? "default" : "destructive"}>
                            {event.type === "approved_preparation" ? "Freigegeben" : "Abgelehnt"}
                          </Badge>
                          <span className="text-xs text-muted-foreground">
                            {formatDateTime(event.created_at)} · {event.created_by}
                          </span>
                        </div>
                        <p className="mt-2"><span className="font-medium">Referenz:</span> {event.reference}</p>
                        <p className="mt-1 leading-relaxed">{event.note}</p>
                        <p className="mt-1 font-mono text-xs break-all text-muted-foreground">Beleg {event.document_id}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {detail.events.length === 0 && (
                <section aria-label="Abschlussentscheidung erfassen" className="flex flex-col gap-3 rounded-xl border p-4">
                  <h3 className="text-sm font-medium">Entscheidung erfassen</h3>
                  {eventError && (
                    <Alert variant="destructive">
                      <AlertCircleIcon />
                      <AlertTitle>Entscheidung nicht gespeichert</AlertTitle>
                      <AlertDescription>{eventError}</AlertDescription>
                    </Alert>
                  )}
                  <FieldGroup className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <Field>
                      <FieldLabel htmlFor="closing-event-type">Entscheidung</FieldLabel>
                      <Select items={[{ value: "approved_preparation", label: eventTypeLabels.approved_preparation }, { value: "rejected", label: eventTypeLabels.rejected }]} value={eventType} onValueChange={(value) => { if (value === "approved_preparation" || value === "rejected") setEventType(value) }}>
                        <SelectTrigger id="closing-event-type"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectGroup>
                            <SelectItem value="approved_preparation">{eventTypeLabels.approved_preparation}</SelectItem>
                            <SelectItem value="rejected">{eventTypeLabels.rejected}</SelectItem>
                          </SelectGroup>
                        </SelectContent>
                      </Select>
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
                  </FieldGroup>
                  <Field>
                    <FieldLabel htmlFor="closing-event-document">Dokument-ID (archiviertes Original)</FieldLabel>
                    <Input
                      id="closing-event-document"
                      value={eventDocumentId}
                      disabled={eventBusy}
                      placeholder="UUID des Nachweisdokuments"
                      onChange={(event) => setEventDocumentId(event.target.value)}
                    />
                    <FieldDescription>Das Ereignis referenziert ein tatsächlich archiviertes Original desselben Mandanten.</FieldDescription>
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
                  <div>
                    <Button disabled={eventBusy} onClick={() => void submitEvent()}>
                      {eventBusy ? (
                        <>
                          <Spinner data-icon="inline-start" />
                          Wird gespeichert …
                        </>
                      ) : (
                        "Entscheidung speichern"
                      )}
                    </Button>
                  </div>
                </section>
              )}

              {detail.decisions.length > 0 && (
                <section aria-label="Abschlussentscheidungen im Snapshot" className="flex flex-col gap-2">
                  <h3 className="text-sm font-medium">Entscheidungen im Snapshot ({detail.decisions.length})</h3>
                  <ul className="flex flex-col gap-2">
                    {detail.decisions.map((decision) => (
                      <li key={decision.kind} className="rounded-lg border p-3 text-sm">
                        <p className="font-mono text-xs">{decision.kind}</p>
                        <p className="mt-1 leading-relaxed">{decision.note}</p>
                        <p className="mt-1 font-mono text-xs break-all text-muted-foreground">Beleg {decision.document_id}</p>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={() => { setDetailId(null); setDetail(null); setDetailError(null); setEventError(null); setDownloadError(null) }}>
              Schließen
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
