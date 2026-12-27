import { onDemand, useQuietWork } from "@/lib/on-demand"
import { useFilters } from "@/lib/navigation"

import {useQueryClient} from "@tanstack/react-query"
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { useTable } from "@tanstack/react-table"
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  FileTextIcon,
  SearchIcon,
  UploadIcon,
  XIcon,
} from "lucide-react"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group"
import {
  Pagination,
  PaginationContent,
  PaginationItem,
} from "@/components/ui/pagination"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { toast } from "@/components/ui/toast"
import {
  documentError,
  downloadDocument,
  pendingDocumentDelete,
  type DocumentDeletion,
  type DocumentOwner,
} from "@/lib/document-api"
import type { BookkeepingOwner } from "@/lib/bookkeeping-api"
import { documentBookingsQuery, documentQuery, documentsQuery } from "@/lib/queries"
import { preload, useResourceQuery } from "@/lib/resources"
import { usePeek } from "@/lib/use-peek"
import { type DocumentRecord, type DocumentView } from "@/lib/documents"
const BookingCreateDrawer = onDemand(() => import("@/components/bookkeeping/booking-create-drawer").then((module) => module.BookingCreateDrawer))
const DocumentDrawer = onDemand(() => import("./document-drawer").then((module) => module.DocumentDrawer))
import { RefreshButton } from "@/components/refresh-button"
import { OverlaySuspense } from "@/components/overlay-suspense"
import { DocumentDelete, type DocumentDeleteGuard } from "./document-delete"
import {
  documentTableColumns,
  documentTableFeatures,
  type BookDocument,
  type OpenDocument,
  type DeleteDocument,
} from "./document-table-columns"

const pageSize = 25
const emptyDocuments: DocumentRecord[] = []
const linkOptions = [
  { value: "all", label: "Alle" },
  { value: "unlinked", label: "Nicht verknüpft" },
  { value: "linked", label: "Verknüpft" },
]

type DocumentSelection = {
  id?: string
  view: DocumentView
  opener: HTMLElement
  ownerKey: string
  /** Every opening is its own drawer: an earlier one may still be saving. */
  at: number
}
type ReceiptBooking = { receipt: DocumentRecord; owner: BookkeepingOwner; opener: HTMLElement }
function ownerKey(owner: DocumentOwner | null) {
  return owner ? JSON.stringify([owner.userId, owner.tenantId]) : ""
}

export function DocumentsPage({ owner }: { owner: DocumentOwner }) {
  // A changed user, tenant or session drops the rows, the open receipt and running downloads.
  return <DocumentsWorkspace key={JSON.stringify([owner.userId, owner.tenantId, owner.sessionId])} owner={owner} />
}
type StoredDeletion = { deletion: DocumentDeletion | null; error: string | null }
const noDeletion: StoredDeletion = { deletion: null, error: null }
const noSubscription = () => () => {}
/** An open delete of this sign-in; unreadable storage counts as an error of the list. */
function readDeletion(owner: DocumentOwner): StoredDeletion {
  try {
    return { deletion: pendingDocumentDelete(owner), error: null }
  } catch (cause) {
    return { deletion: null, error: documentError(cause) }
  }
}

function DocumentsWorkspace({ owner }: { owner: DocumentOwner }) {
  const [revision, setRevision] = useState(0)
  const client = useQueryClient()
  const resource = useResourceQuery(documentsQuery(owner), documentError, { revision })
  const [stored, setDeletion] = useState(() => readDeletion(owner))
  // The server has no session storage, so its page and the first one in the browser leave it out.
  const inBrowser = useSyncExternalStore(noSubscription, () => true, () => false)
  const { deletion, error: storageError } = inBrowser ? stored : noDeletion
  const userId = owner.userId
  const urlFilters = useFilters()
  const [selection, setSelection] = useState<DocumentSelection | null>(null)
  const [booking, setBooking] = useState<ReceiptBooking | null>(null)
  // Opens once the receipt drawer has closed, so both never compete for the focus.
  const nextBooking = useRef<ReceiptBooking | null>(null)
  const [deleteSelection, setDeleteSelection] = useState<{ document: DocumentRecord; opener: HTMLElement; owner: DocumentOwner } | null>(null)
  const [downloadError, setDownloadError] = useState<string | null>(null)
  const [downloadingId, setDownloadingId] = useState<string | null>(null)
  const downloadRequest = useRef<AbortController | null>(null)
  const downloads = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const createButton = useRef<HTMLButtonElement>(null)
  const loading = resource.loading || resource.refreshing
  const error = storageError ?? resource.error
  const allDocuments = resource.data?.documents ?? emptyDocuments
  const documents = useMemo(() => allDocuments.filter((document) => !document.archived && document.kind === "document"), [allDocuments])
  const currentOwnerKey = ownerKey(owner)
  const forget = useCallback((id: string) => {
    client.setQueryData<{ owner: DocumentOwner; documents: DocumentRecord[] }>(documentsQuery(owner).queryKey, (current) =>
      current && { ...current, documents: current.documents.filter((document) => document.id !== id) })
    setDeletion(noDeletion)
  }, [client, owner])

  useEffect(() => {
    const urls = downloads.current
    return () => {
      downloadRequest.current?.abort()
      downloadRequest.current = null
      for (const [url, timeout] of urls) {
        clearTimeout(timeout)
        URL.revokeObjectURL(url)
      }
      urls.clear()
    }
  }, [currentOwnerKey])

  const openDocument = useCallback<OpenDocument>((id, view, opener) => {
    setDownloadError(null)
    setSelection({ id, view, opener, ownerKey: ownerKey(owner), at: performance.now() })
  }, [owner])

  const startDownload = useCallback((id: string) => {
    if (downloadRequest.current) return
    const controller = new AbortController()
    downloadRequest.current = controller
    setDownloadError(null)
    setDownloadingId(id)
    const timeout = setTimeout(() => controller.abort(), 60000)
    const download = async () => {
      try {
        // The API helper also verifies the live user/tenant before and after I/O.
        const result = await downloadDocument(id, owner, controller.signal)
        if (
          controller.signal.aborted ||
          downloadRequest.current !== controller
        ) return
        const url = URL.createObjectURL(result.blob)
        const cleanup = setTimeout(() => {
          URL.revokeObjectURL(url)
          downloads.current.delete(url)
        }, 60000)
        downloads.current.set(url, cleanup)
        const anchor = document.createElement("a")
        anchor.href = url
        anchor.download = result.filename
        document.body.append(anchor)
        try {
          anchor.click()
        } finally {
          anchor.remove()
        }
      } catch (error) {
        if (
          downloadRequest.current === controller
        ) {
          setDownloadError(
            controller.signal.aborted
              ? "Der Download hat zu lange gedauert. Bitte versuche es erneut."
              : documentError(error),
          )
        }
      } finally {
        clearTimeout(timeout)
        if (downloadRequest.current === controller) {
          downloadRequest.current = null
          setDownloadingId(null)
        }
      }
    }
    void download()
  }, [owner])

  const openDelete = useCallback<DeleteDocument>((document, opener) => {
    setDeleteSelection({ document, opener, owner })
  }, [owner])
  const openBooking = useCallback<BookDocument>((receipt, opener) => {
    if (owner.sessionId) setBooking({ receipt, owner: { ...owner, sessionId: owner.sessionId }, opener })
  }, [owner])
  const updateDeleteGuard = useCallback((guard: DocumentDeleteGuard) => {
    if (guard.uncertain) setDeletion(readDeletion(owner))
  }, [owner])
  useQuietWork([DocumentDrawer.preload, BookingCreateDrawer.preload, () => preload(client, documentBookingsQuery(owner))])
  const peek = usePeek("[data-document-id]", ({ dataset }) => {
    void DocumentDrawer.preload()
    preload(client, documentQuery(owner, dataset.documentId!))
  })
  const columns = useMemo(
    // The column factory stores event handlers; it never invokes them in render.
    // eslint-disable-next-line react-hooks/refs
    () => documentTableColumns(openDocument, startDownload, downloadingId, openDelete, openBooking),
    [openDocument, startDownload, downloadingId, openDelete, openBooking],
  )
  const table = useTable({
    features: documentTableFeatures,
    data: documents,
    columns,
    getRowId: (document) => document.id,
    initialState: {
      columnFilters:urlFilters.columns({number:"q",links:"links",date:"year"}),
      sorting: [{ id: "date", desc: true }],
      pagination: { pageIndex: 0, pageSize },
    },
    // Preserve durable row openers while a same-owner refresh is in flight.
    autoResetPageIndex: false,
    enableMultiSort: false,
    enableSortingRemoval: false,
  })
  const query = (table.getColumn("number")?.getFilterValue() as string) ?? ""
  const links = (table.getColumn("links")?.getFilterValue() as string) ?? "all"
  const year = (table.getColumn("date")?.getFilterValue() as string) ?? "all"
  const years = useMemo(() => {
    const values = new Set(
      documents.map((document) => document.date.slice(0, 4)).filter((value) => /^\d{4}$/.test(value)),
    )
    // Keep an active year readable even if the refreshed list no longer has it.
    if (year !== "all") values.add(year)
    return [
      { value: "all", label: "Alle Jahre" },
      ...[...values].sort().reverse().map((value) => ({ value, label: value })),
    ]
  }, [documents, year])
  const pageCount = Math.max(1, table.getPageCount())
  const pageIndex = table.state.pagination.pageIndex
  const currentPage = pageIndex + 1
  const filteredCount = table.getFilteredRowModel().rows.length
  const rows = table.getRowModel().rows
  const hasFilters = !!query || links !== "all" || year !== "all"
  const previousOwnerKey = useRef(currentOwnerKey)

  useEffect(() => {
    if (pageIndex >= pageCount) table.setPageIndex(pageCount - 1)
  }, [table, pageIndex, pageCount])
  useEffect(() => {
    // useTable returns a new wrapper with new options; only an owner change
    // may reset filters, not an ordinary table render or same-owner refresh.
    if (previousOwnerKey.current === currentOwnerKey) return
    previousOwnerKey.current = currentOwnerKey
    table.resetColumnFilters()
    table.setPageIndex(0)
  }, [table, currentOwnerKey])

  function filter(columnId: string, value: string) {
    urlFilters.replace({[columnId==="date"?"year":columnId]:value})
    table.getColumn(columnId)?.setFilterValue(value === "all" ? undefined : value)
    table.setPageIndex(0)
  }
  function resetFilters() {
    table.setColumnFilters([]);urlFilters.replace({q:null,links:null,year:null})
    table.setPageIndex(0)
  }
  function refresh() {
    setDownloadError(null)
    setDeletion(readDeletion(owner))
    setRevision((value) => value + 1)
  }
  function createDocument(opener: HTMLElement) {
    setDownloadError(null)
    setSelection({
      view: "data",
      opener,
      ownerKey: currentOwnerKey,
      at: performance.now(),
    })
  }
  function saved(message: string, deletedId?: string) {
    if (!selection || selection.ownerKey !== currentOwnerKey) return
    if (deletedId) forget(deletedId)
    toast.add({ title: message, type: "success", priority: "low", timeout: 5000 })
    refresh()
  }

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6 p-4 md:p-8">
      {deleteSelection && ownerKey(deleteSelection.owner) === currentOwnerKey && <DocumentDelete
        key={deleteSelection.document.id}
        document={deleteSelection.document}
        owner={deleteSelection.owner}
        disabled={false}
        dirty={false}
        initiallyOpen
        onGuard={updateDeleteGuard}
        onClosed={() => setDeleteSelection(null)}
        finalFocus={() => deleteSelection.opener.isConnected ? deleteSelection.opener : createButton.current}
        onDeleted={() => {
          forget(deleteSelection.document.id)
          toast.add({ title: "Beleg gelöscht", type: "success", timeout: 5000 })
          setRevision((value) => value + 1)
        }}
      />}
      <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 flex-col gap-2">
          <h1 className="text-2xl font-semibold tracking-tight">Belege</h1>
          <p className="text-sm text-muted-foreground">
            Lade Rechnungen und Quittungen hoch und verknüpfe sie mit Umsätzen oder Buchungen.
          </p>
        </div>
        <Button
          ref={createButton}
          id="create-document"
          className="w-fit shrink-0"
          disabled={!!deletion}
          title={deletion ? "Prüfe zuerst den offenen Löschauftrag" : undefined}
          onClick={(event) => createDocument(event.currentTarget)}
        >
          <UploadIcon data-icon="inline-start" />
          Beleg hochladen
        </Button>
      </header>
      {deletion && <Alert variant="destructive"><AlertTitle>Löschung noch nicht bestätigt</AlertTitle><AlertDescription><p className="break-all">Beleg {deletion.document.number}, {deletion.document.filename}</p><p>Die Löschung kann schon ausgeführt sein. Prüfe den Status, statt erneut zu löschen.</p><Button variant="outline" className="h-auto min-h-8 w-fit whitespace-normal" onClick={(event) => openDocument(deletion!.document.id, "data", event.currentTarget)}>Löschstatus prüfen</Button></AlertDescription></Alert>}
      <section aria-label="Belegübersicht" className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
          <InputGroup className="min-w-0 sm:max-w-sm sm:flex-1">
            <InputGroupInput
              aria-label="Belege durchsuchen"
              placeholder="Nummer, Gegenpartei oder Datei"
              value={query}
              onChange={(event) => {
                table.getColumn("number")?.setFilterValue(event.target.value)
                urlFilters.replace({q:event.target.value})
                table.setPageIndex(0)
              }}
            />
            <InputGroupAddon>
              <SearchIcon />
            </InputGroupAddon>
          </InputGroup>
          <div className="flex flex-wrap items-center gap-2">
            <ToggleGroup
              aria-label="Verknüpfungsstatus"
              variant="outline"
              spacing={0}
              data-horizontal=""
              value={[links]}
              onValueChange={(value: string[]) => { if (value[0]) filter("links", value[0]) }}
            >
              {linkOptions.map((option) => (
                <ToggleGroupItem key={option.value} value={option.value} className="text-muted-foreground aria-pressed:text-foreground">
                  {option.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <Select
              items={years}
              value={year}
              onValueChange={(value) => filter("date", value ?? "all")}
            >
              <SelectTrigger aria-label="Belegjahr">
                <SelectValue />
              </SelectTrigger>
              <SelectContent alignItemWithTrigger={false}>
                <SelectGroup>
                  {years.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            {hasFilters && (
              <Button variant="ghost" size="icon" aria-label="Filter zurücksetzen" onClick={resetFilters}>
                <XIcon />
              </Button>
            )}
            <RefreshButton label="Belege aktualisieren" refreshing={loading} onClick={refresh} />
          </div>
        </div>
        {downloadError && (
          <Alert variant="destructive">
            <AlertTitle>Original nicht heruntergeladen</AlertTitle>
            <AlertDescription>{downloadError}</AlertDescription>
          </Alert>
        )}
        {downloadingId && (
          <p role="status" className="text-sm text-muted-foreground">Original wird heruntergeladen …</p>
        )}
        {error ? (
          <Alert variant="destructive">
            <AlertTitle>Belege nicht geladen</AlertTitle>
            <AlertDescription>
              {error}
              <Button variant="outline" className="w-fit" onClick={refresh}>
                Erneut versuchen
              </Button>
            </AlertDescription>
          </Alert>
        ) : loading && !documents.length ? (
          <div
            role="status"
            aria-label="Belege werden geladen"
            className="flex flex-col gap-3 rounded-xl border p-4"
          >
            <Skeleton className="h-8 w-full" />
            {Array.from({ length: 5 }, (_, index) => (
              <Skeleton key={index} className="h-14 w-full" />
            ))}
          </div>
        ) : !filteredCount ? (
          <Empty className="min-h-72 rounded-xl border bg-background">
            <EmptyHeader>
              <EmptyMedia variant="icon"><FileTextIcon /></EmptyMedia>
              <EmptyTitle>{hasFilters ? "Keine passenden Belege" : "Noch keine Belege"}</EmptyTitle>
              <EmptyDescription>
                {hasFilters
                  ? "Ändere die Suche oder setze die Filter zurück."
                  : "Lade deine erste Rechnung oder Quittung hoch, als PDF oder Foto."}
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              {hasFilters ? (
                <Button variant="outline" onClick={resetFilters}>Filter zurücksetzen</Button>
              ) : (
                <Button
                  disabled={!!deletion}
                  onClick={(event) => createDocument(createButton.current ?? event.currentTarget)}
                >
                  <UploadIcon data-icon="inline-start" />
                  Beleg hochladen
                </Button>
              )}
            </EmptyContent>
          </Empty>
        ) : (
          <>
            <div className="min-w-0 rounded-xl border bg-background">
              <Table aria-label="Belegliste" aria-busy={loading} className="table-fixed">
                <TableHeader>
                  {table.getHeaderGroups().map((headerGroup) => (
                    <TableRow key={headerGroup.id}>
                      {headerGroup.headers.map((header) => (
                        <TableHead
                          key={header.id}
                          scope="col"
                          className={header.column.columnDef.meta?.headerClassName}
                          aria-sort={
                            header.column.getIsSorted() === "asc"
                              ? "ascending"
                              : header.column.getIsSorted() === "desc"
                                ? "descending"
                                : undefined
                          }
                        >
                          {header.isPlaceholder ? null : <table.FlexRender header={header} />}
                        </TableHead>
                      ))}
                    </TableRow>
                  ))}
                </TableHeader>
                <TableBody {...peek}>
                  {rows.map((row) => (
                    <TableRow
                      key={row.id}
                      data-document-id={row.id}
                      className="cursor-pointer"
                      onClick={(event) => {
                        const target = event.target
                        if (!(target instanceof Element)) return
                        const control = target.closest(
                          'button, a, input, select, textarea, label, summary, [role], [tabindex], [contenteditable]:not([contenteditable="false"]), [data-no-row-open]',
                        )
                        if (
                          event.defaultPrevented ||
                          event.button !== 0 ||
                          event.metaKey || event.ctrlKey || event.altKey || event.shiftKey ||
                          !event.currentTarget.contains(target) ||
                          (control && event.currentTarget.contains(control)) ||
                          window.getSelection()?.toString()
                        ) return
                        // Ignore only row-descendant controls, not ancestor roles.
                        const opener = event.currentTarget.querySelector<HTMLButtonElement>("[data-document-open]")
                        if (opener) openDocument(row.original.id, "data", opener)
                      }}
                    >
                      {row.getAllCells().map((cell) => (
                        <TableCell key={cell.id} className={cell.column.columnDef.meta?.cellClassName}>
                          <table.FlexRender cell={cell} />
                        </TableCell>
                      ))}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <p role="status" className="text-sm text-muted-foreground">
                {loading ? "Wird aktualisiert. " : ""}
                {pageIndex * pageSize + 1}–{Math.min(currentPage * pageSize, filteredCount)} von {filteredCount} Belegen
              </p>
              <Pagination aria-label="Belegseiten" className="mx-0 w-auto justify-start">
                <PaginationContent>
                  <PaginationItem>
                    <Button
                      variant="outline"
                      size="icon"
                      disabled={!table.getCanPreviousPage()}
                      aria-label="Vorherige Belegseite"
                      onClick={() => table.previousPage()}
                    >
                      <ChevronLeftIcon />
                    </Button>
                  </PaginationItem>
                  <PaginationItem>
                    <span className="px-3 text-sm tabular-nums">Seite {currentPage} von {pageCount}</span>
                  </PaginationItem>
                  <PaginationItem>
                    <Button
                      variant="outline"
                      size="icon"
                      disabled={!table.getCanNextPage()}
                      aria-label="Nächste Belegseite"
                      onClick={() => table.nextPage()}
                    >
                      <ChevronRightIcon />
                    </Button>
                  </PaginationItem>
                </PaginationContent>
              </Pagination>
            </div>
          </>
        )}
      </section>

      {selection && selection.ownerKey === currentOwnerKey && (
        <OverlaySuspense>
          <DocumentDrawer
            key={selection.at}
            documentId={selection.id}
            userId={userId}
            initialView={selection.view}
            opener={selection.opener}
            onClosed={() => { setSelection(null); setBooking(nextBooking.current); nextBooking.current = null; refresh() }}
            onSaved={saved}
            onBook={(receipt, { userId: user, tenantId, sessionId }) => { if (sessionId) nextBooking.current = { receipt, owner: { userId: user, tenantId, sessionId }, opener: selection.opener } }}
          />
        </OverlaySuspense>
      )}
      {booking && ownerKey(booking.owner) === currentOwnerKey && (
        <OverlaySuspense>
          <BookingCreateDrawer
            owner={booking.owner}
            receipt={booking.receipt}
            opener={booking.opener}
            onClosed={() => setBooking(null)}
            onSaved={({ hint }) => {
              setBooking(null)
              toast.add({ title: "Als Entwurf gebucht", description: hint ?? "Die Buchung wird festgeschrieben, wenn du ihren Monat sperrst.", type: "success", timeout: 8000 })
              refresh()
            }}
          />
        </OverlaySuspense>
      )}
    </div>
  )
}
