import { onDemand, useQuietWork } from "@/lib/on-demand"
import { Suspense } from "react"
import { OverlaySuspense } from "@/components/overlay-suspense"

import { useCallback, useEffect, useMemo, useState } from "react"
import { useSearchParams,useFilters } from "@/lib/navigation"
import { useTable } from "@tanstack/react-table"
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  FileTextIcon,
  PlusIcon,
  SearchIcon,
  XIcon,
} from "lucide-react"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer"
import { Separator } from "@/components/ui/separator"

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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { toast } from "@/components/ui/toast"
import { useInvoiceList } from "./use-invoice-list"
import { invoiceError, invoiceRequest, type InvoiceOwner } from "@/lib/invoice-api"
import { RemovalRecovery } from "@/components/removal/removal-workflow"
const InvoiceDrawer = onDemand(() => import("./invoice-drawer").then((module) => module.InvoiceDrawer))
const QuoteEditor = onDemand(() => import("./quote-editor").then((module) => module.QuoteEditor))
const TemplatesTab = onDemand(() => import("./templates-tab").then((module) => module.TemplatesTab))
const RemindersTab = onDemand(() => import("./reminders-tab").then((module) => module.RemindersTab))
import { TaxSupplementBulk } from "./tax-supplement-bulk"
import {
  invoiceStatusFilters,
  invoiceTableColumns,
  invoiceTableFeatures,
  type CopyInvoice,
} from "./invoice-table-columns"
import { type Invoice } from "@/lib/invoices"
import { useQueryClient } from "@tanstack/react-query"
import { dueRemindersQuery, remindersQuery, templatesQuery } from "@/lib/invoice-queries"
import { isAheadId } from "@/lib/ahead"
import { contactsQuery, invoiceList, invoiceQuery, invoicesPath } from "@/lib/queries"
import { preload } from "@/lib/resources"
import { usePeek } from "@/lib/use-peek"
import { copyFailure, copyOnce, type PendingCopies } from "@/lib/invoice-duplicate"

const pageSize = 25
const quoteStatusFilters = [
  { value: "all", label: "Alle" }, { value: "draft", label: "Entwürfe" },
  { value: "sent", label: "Versendet" }, { value: "accepted", label: "Angenommen" },
  { value: "declined", label: "Abgelehnt" }, { value: "expired", label: "Abgelaufen" },
]
/** ?status= deep links (route contract: /invoices?status=overdue|draft|open|paid|cancelled). */
function urlStatus(value: string | null) {
  return invoiceStatusFilters.some((option) => option.value === value && value !== "all") ? value : null
}
const invoiceTabs = [
  { value: "invoices", label: "Rechnungen" },
  { value: "quotes", label: "Angebote" },
  { value: "templates", label: "Vorlagen" },
  { value: "reminders", label: "Überfällig" },
] as const
type InvoiceTab = (typeof invoiceTabs)[number]["value"]
function validInvoiceTab(value: string | null): InvoiceTab | null {
  return value === "invoices" ||
    value === "quotes" ||
    value === "templates" ||
    value === "reminders"
    ? value
    : null
}
export function InvoicesPage({ userId, today, owner }: { userId: string; today: string; owner: InvoiceOwner }) {
  const [headerActions, setHeaderActions] = useState<HTMLDivElement | null>(null)
  const [listFocus, setListFocus] = useState<HTMLHeadingElement | null>(null)
  const [revision, setRevision] = useState(0)
  const searchParams = useSearchParams()
  const urlFilters=useFilters()
  const [tab, setTab] = useState<InvoiceTab>(() => validInvoiceTab(searchParams.get("tab")) ?? "invoices")
  const [quoteCreate, setQuoteCreate] = useState(false)
  const [reminderPrefill] = useState<{ invoiceId: string; nonce: number } | null>(() => {
    const invoiceId = searchParams.get("invoice_id")
    const nonce = Number(searchParams.get("nonce") ?? "")
    if (searchParams.get("tab") !== "reminders" || !invoiceId) return null
    return { invoiceId, nonce: Number.isSafeInteger(nonce) ? nonce : 0 }
  })
  const documentType = tab === "quotes" ? "quote" : "invoice"
  const noun = documentType === "quote" ? "Angebote" : "Rechnungen"
  const listKey = documentType
  const resource = useInvoiceList(`/v1/invoices?type=${documentType}`, revision, owner)
  const statuses = documentType === "quote" ? quoteStatusFilters : [...invoiceStatusFilters]
  const [initialStatus] = useState(() => tab === "invoices" ? urlStatus(searchParams.get("status")) : null)
  const [selection, setSelection] = useState<{
    id?: string
    opener?: HTMLElement
    /** Every opening is its own drawer: an earlier one may still be saving. */
    at?: number
  } | null>(() => {
    const invoiceId = searchParams.get("invoice_id")
    const initialTab = validInvoiceTab(searchParams.get("tab")) ?? "invoices"
    return initialTab === "invoices" && invoiceId ? { id: invoiceId } : null
  })
  // This endpoint always returns the full array. Keep confirmed rows mounted
  // during same-user refreshes so the Drawer's opener survives a save/reorder.
  const [confirmed, setConfirmed] = useState<{
    userId: string
    listKey: string
    data: Invoice[]
  }>({ userId, listKey, data: [] })
  const invalidResponse =
    !resource.loading && !resource.error && !Array.isArray(resource.data)
  if (
    confirmed.userId !== userId || confirmed.listKey !== listKey ||
    ((resource.error || invalidResponse) && confirmed.data.length > 0)
  ) {
    setConfirmed({ userId, listKey, data: [] })
  } else if (Array.isArray(resource.data) && resource.data !== confirmed.data) {
    setConfirmed({ userId, listKey, data: resource.data })
  }
  const invoices = confirmed.data
  const openInvoice = useCallback((id: string, opener: HTMLElement) => {
    if (!isAheadId(id)) setSelection({ id, opener, at: performance.now() })
  }, [setSelection])
  const removed = useCallback((id: string) => {
    setRevision((value) => value + 1)
    setConfirmed((value) => ({ ...value, data: value.data.filter((row) => row.id !== id) }))
  }, [])
  // One key and body per copy action until its outcome is clear; one copy at a time.
  // Plain mutable holder (not a ref): the column factory receives the callback during render.
  const [copies] = useState(() => ({ pending: new Map() as PendingCopies, running: new Set<string>() }))
  const copyInvoice = useCallback<CopyInvoice>((source, mode, opener) => {
    if (copies.running.size || isAheadId(source.id)) return
    copies.running.add(source.id)
    let sent = false
    // List rows may be summaries; copy from the full, current invoice.
    invoiceRequest<Invoice>(`/v1/invoices/${encodeURIComponent(source.id)}`)
      .then((full) => { sent = true; return copyOnce(copies.pending, full, today, mode, owner) })
      .then((draft) => {
        toast.add({ title: mode === "next" ? "Nächste Rechnung angelegt" : "Entwurf angelegt", description: "Prüfe die Angaben und stelle sie dann aus.", type: "success", timeout: 5000 })
        setRevision((value) => value + 1)
        setSelection({ id: draft.id, opener, at: performance.now() })
      })
      .catch((cause) => toast.add({
        ...(sent ? copyFailure(cause, "draft") : { title: "Kein Entwurf angelegt", description: invoiceError(cause) }),
        type: "error", timeout: 10000,
      }))
      .finally(() => { copies.running.clear() })
  }, [today, owner, setSelection, setRevision, copies])
  const columns = useMemo(
    () => invoiceTableColumns(today, openInvoice, documentType, owner, removed, copyInvoice),
    [today, openInvoice, documentType, owner, removed, copyInvoice],
  )
  const table = useTable({
    features: invoiceTableFeatures,
    data: invoices,
    columns,
    getRowId: (invoice) => invoice.id,
    initialState: {
      columnFilters: [...urlFilters.columns({number:"q",issue_date:"year"}), ...initialStatus?[{id:"status",value:initialStatus}]:[]],
      sorting: [{ id: "issue_date", desc: true }],
      pagination: { pageIndex: 0, pageSize },
    },
    // Filter/sort controls explicitly return to page one. Refreshes keep the
    // current page and stable row IDs instead of throwing away the opener.
    autoResetPageIndex: false,
    enableMultiSort: false,
    enableSortingRemoval: false,
  })
  const query = (table.getColumn("number")?.getFilterValue() as string) ?? ""
  const status =
    (table.getColumn("status")?.getFilterValue() as string) ?? "all"
  const year =
    (table.getColumn("issue_date")?.getFilterValue() as string) ?? "all"
  const years = useMemo(
    () => [
      { value: "all", label: "Alle Jahre" },
      ...[
        ...new Set(
          invoices
            .map((invoice) => invoice.issue_date?.slice(0, 4))
            .filter(Boolean),
        ),
      ]
        .sort()
        .reverse()
        .map((value) => ({ value, label: value })),
    ],
    [invoices],
  )
  const pageCount = Math.max(1, table.getPageCount())
  const pageIndex = table.state.pagination.pageIndex
  const currentPage = pageIndex + 1
  const filteredCount = table.getFilteredRowModel().rows.length
  const rows = table.getRowModel().rows
  useEffect(() => {
    // A refreshed list can shrink while the user is on its last page.
    if (pageIndex >= pageCount) table.setPageIndex(pageCount - 1)
  }, [table, pageIndex, pageCount])
  const hasFilters = !!query || status !== "all" || year !== "all"
  function filter(columnId: string, value: string) {
    table
      .getColumn(columnId)
      ?.setFilterValue(value === "all" ? undefined : value)
    table.setPageIndex(0)
    urlFilters.replace({[columnId==="issue_date"?"year":columnId]:value})
  }
  function resetFilters(nextTab?:InvoiceTab) {
    table.setColumnFilters([])
    table.setPageIndex(0)
    urlFilters.replace({status:null,year:null,q:null,...nextTab?{tab:nextTab==="invoices"?null:nextTab,invoice_id:null,nonce:null}:{}})
  }
  function saved(invoice?: Invoice) {
    // Follow-up actions (Stornieren, Kopieren, Status, Steuerergänzung) show
    // their own toast; only plain edits get the generic confirmation here.
    if (invoice?.status === "draft" && invoice.document_type === "invoice" && (!selection?.id || invoice.id === selection.id))
      toast.add({ title: "Entwurf gespeichert", type: "success", priority: "low", timeout: 5000 })
    else if (invoice?.document_type === "quote" && invoice.status === "draft")
      toast.add({ title: "Gespeichert", type: "success", priority: "low", timeout: 5000 })
    setRevision((value) => value + 1)
  }
  const client = useQueryClient()
  useQuietWork([InvoiceDrawer.preload, TemplatesTab.preload, RemindersTab.preload, QuoteEditor.preload,
    () => preload(client, contactsQuery(owner), invoiceList(invoicesPath("quote"), owner))])
  const peek = usePeek("[data-invoice-id]", (row) => {
    void InvoiceDrawer.preload()
    if (!isAheadId(row.dataset.invoiceId!)) preload(client, invoiceQuery(owner, row.dataset.invoiceId!), remindersQuery(owner, row.dataset.invoiceId!))
  })
  const ahead: Record<string, () => void> = {
    quotes: () => preload(client, invoiceList(invoicesPath("quote"), owner)),
    templates: () => { void TemplatesTab.preload(); preload(client, templatesQuery(owner), contactsQuery(owner)) },
    reminders: () => { void RemindersTab.preload(); preload(client, dueRemindersQuery(owner), remindersQuery(owner)) },
  }
  const peekTab = usePeek("[data-tab]", (element) => ahead[element.dataset.tab!]?.())
  function finalFocus() { return document.getElementById("invoice-list-focus") }
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6 p-4 md:p-8">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 flex-col gap-2">
          <h1 ref={setListFocus} id="invoice-list-focus" tabIndex={-1} className="text-2xl font-semibold tracking-tight">Rechnungen</h1>
        </div>
        <div ref={setHeaderActions} className="flex min-w-0 flex-wrap gap-2">
          {tab === "invoices" && <Button
            id="create-invoice"
            className="w-fit shrink-0"
            onClick={(event) => setSelection({ opener: event.currentTarget, at: performance.now() })}
          >
            <PlusIcon data-icon="inline-start" />
            Rechnung erstellen
          </Button>}
          {tab === "quotes" && <Button
            id="create-quote"
            className="w-fit shrink-0"
            onClick={() => setQuoteCreate(true)}
          >
            <PlusIcon data-icon="inline-start" />
            Angebot erstellen
          </Button>}
        </div>
      </header>
      <RemovalRecovery resource="invoices" owner={owner} onRemoved={removed} finalFocus={finalFocus} />
      <TaxSupplementBulk onChanged={() => setRevision((current) => current + 1)} />
      <Tabs value={tab} onValueChange={(value) => { setTab(value); resetFilters(value) }} className="min-w-0 gap-6">
        <div className="min-w-0 overflow-x-auto border-b pb-1">
          <TabsList
            variant="line"
            className="w-max justify-start gap-4 px-0"
            aria-label="Rechnungsbereiche"
            {...peekTab}
          >
            {invoiceTabs.map((item) => (
              <TabsTrigger key={item.value} value={item.value} data-tab={item.value}>
                {item.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        {(tab === "invoices" || tab === "quotes") && <TabsContent value={tab} className="flex min-w-0 flex-col gap-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
            <InputGroup className="min-w-0 sm:max-w-sm sm:flex-1">
              <InputGroupInput
                aria-label={`${noun} durchsuchen`}
                placeholder="Nummer oder Kunde suchen"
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

              <Select
                items={statuses}
                value={status}
                onValueChange={(value) => filter("status", value ?? "all")}
              >
                <SelectTrigger aria-label={documentType === "quote" ? "Angebotsstatus" : "Rechnungsstatus"}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent alignItemWithTrigger={false}>
                  <SelectGroup>
                    {statuses.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              <Select
                items={years}
                value={year}
                onValueChange={(value) => filter("issue_date", value ?? "all")}
              >
                <SelectTrigger aria-label={documentType === "quote" ? "Angebotsjahr" : "Rechnungsjahr"}>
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
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Filter zurücksetzen"
                  onClick={()=>resetFilters()}
                >
                  <XIcon />
                </Button>
              )}

            </div>
          </div>
          {resource.error || invalidResponse ? (
            <Alert variant="destructive">
              <AlertTitle>{noun} nicht geladen</AlertTitle>
              <AlertDescription>
                {resource.error ??
                  "Die Liste kam unvollständig an. Lade sie neu."}
                <Button
                  variant="outline"
                  className="w-fit"
                  onClick={() => setRevision((value) => value + 1)}
                >
                  Erneut versuchen
                </Button>
              </AlertDescription>
            </Alert>
          ) : resource.loading && !invoices.length ? (
            <div
              role="status"
              aria-label={`${noun} werden geladen`}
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
                <EmptyMedia variant="icon">
                  <FileTextIcon />
                </EmptyMedia>
                <EmptyTitle>
                  {hasFilters
                    ? `Keine passenden ${noun}`
                    : `Noch keine ${noun}`}
                </EmptyTitle>
                <EmptyDescription>
                  {hasFilters
                    ? "Ändere die Suche oder setz die Filter zurück."
                    : documentType === "quote"
                      ? "Schreib dein erstes Angebot. Angenommene Angebote wandelst du mit einem Klick in eine Rechnung um."
                      : "Erstell deine erste Rechnung. Speichern kannst du jederzeit, ausstellen, wenn alles stimmt."}
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
              {hasFilters ? (
                <Button variant="outline" onClick={()=>resetFilters()}>
                  Filter zurücksetzen
                </Button>
              ) : documentType === "invoice" ? (
                <Button
                  onClick={(event) =>
                    setSelection({ opener: event.currentTarget })
                  }
                >
                  <PlusIcon data-icon="inline-start" />
                  Rechnung erstellen
                </Button>
              ) : (
                <Button onClick={() => setQuoteCreate(true)}>
                  <PlusIcon data-icon="inline-start" />
                  Angebot erstellen
                </Button>
              )}
              </EmptyContent>
            </Empty>
          ) : (
            <>
              <div className="min-w-0 overflow-hidden rounded-xl border bg-background">
                <Table
                  aria-label={noun}
                  aria-busy={resource.refreshing}
                  className="table-fixed"
                >
                  <TableHeader>
                    {table.getHeaderGroups().map((headerGroup) => (
                      <TableRow key={headerGroup.id}>
                        {headerGroup.headers.map((header) => (
                          <TableHead
                            key={header.id}
                            scope="col"
                            className={
                              header.column.columnDef.meta?.headerClassName
                            }
                            aria-sort={
                              header.column.getIsSorted() === "asc"
                                ? "ascending"
                                : header.column.getIsSorted() === "desc"
                                  ? "descending"
                                  : undefined
                            }
                          >
                            {header.isPlaceholder ? null : (
                              <table.FlexRender header={header} />
                            )}
                          </TableHead>
                        ))}
                      </TableRow>
                    ))}
                  </TableHeader>
                  <TableBody {...peek}>
                    {rows.map((row) => (
                      <TableRow
                        key={row.id}
                        data-invoice-id={row.id}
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
                            event.metaKey ||
                            event.ctrlKey ||
                            event.altKey ||
                            event.shiftKey ||
                            !event.currentTarget.contains(target) ||
                            (control &&
                              event.currentTarget.contains(control)) ||
                            window.getSelection()?.toString()
                          )
                            return
                          // Keep native table semantics. Keyboard users open the
                          // same Drawer with the primary button's Enter/Space.
                          const opener =
                            event.currentTarget.querySelector<HTMLButtonElement>(
                              "[data-invoice-open]",
                            )
                          if (opener) openInvoice(row.original.id, opener)
                        }}
                      >
                        {row.getAllCells().map((cell) => (
                          <TableCell
                            key={cell.id}
                            className={
                              cell.column.columnDef.meta?.cellClassName
                            }
                          >
                            <table.FlexRender cell={cell} />
                          </TableCell>
                        ))}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <p role="status" className="text-sm text-muted-foreground tabular-nums">
                  {resource.refreshing ? "Wird aktualisiert. " : ""}
                  {pageCount > 1
                    ? `${pageIndex * pageSize + 1} bis ${Math.min(currentPage * pageSize, filteredCount)} von ${filteredCount} ${noun}`
                    : `${filteredCount} ${filteredCount === 1 ? (documentType === "quote" ? "Angebot" : "Rechnung") : noun}`}
                </p>
                {pageCount > 1 && <Pagination
                  aria-label={`${noun}: Seiten`}
                  className="mx-0 w-auto justify-start"
                >
                  <PaginationContent>
                    <PaginationItem>
                      <Button
                        variant="outline"
                        size="icon"
                        disabled={!table.getCanPreviousPage()}
                        aria-label="Vorherige Seite"
                        onClick={() => table.previousPage()}
                      >
                        <ChevronLeftIcon />
                      </Button>
                    </PaginationItem>
                    <PaginationItem>
                      <span className="px-3 text-sm tabular-nums">
                        Seite {currentPage} von {pageCount}
                      </span>
                    </PaginationItem>
                    <PaginationItem>
                      <Button
                        variant="outline"
                        size="icon"
                        disabled={!table.getCanNextPage()}
                        aria-label="Nächste Seite"
                        onClick={() => table.nextPage()}
                      >
                        <ChevronRightIcon />
                      </Button>
                    </PaginationItem>
                  </PaginationContent>
                </Pagination>}
              </div>
            </>
          )}
        </TabsContent>}
        {tab === "templates" && <TabsContent value="templates" className="min-w-0">
          <Suspense fallback={<Skeleton className="h-56" />}>
            <TemplatesTab
              headerActions={headerActions}
              key={`${owner.userId}:${owner.tenantId}:${owner.sessionId}`}
              today={today}
              owner={owner}
            />
          </Suspense>
        </TabsContent>}
        {tab === "reminders" && <TabsContent value="reminders" className="min-w-0">
          <Suspense fallback={<Skeleton className="h-56" />}><RemindersTab prefill={reminderPrefill} /></Suspense>
        </TabsContent>}
      </Tabs>
      {selection && listFocus && (
        <OverlaySuspense>
          <InvoiceDrawer
            key={`${owner.userId}:${owner.tenantId}:${owner.sessionId}:${selection.id ?? "new"}:${selection.at ?? 0}`}
            invoiceId={selection.id}
            userId={userId}
            today={today}
            opener={selection.opener ?? listFocus}
            onClosed={() => setSelection(null)}
            onSaved={saved}
            onRemoved={removed}
            finalFocus={finalFocus}
          />
        </OverlaySuspense>
      )}
      <Drawer
        open={quoteCreate}
        swipeDirection="right"
        onOpenChange={(next) => {
          if (!next) setQuoteCreate(false)
        }}
      >
        <DrawerContent
          className="h-dvh w-full max-w-full sm:w-[min(54rem,calc(100vw-3rem))] motion-reduce:transition-none"
          finalFocus={() => document.getElementById("create-quote") ?? document.getElementById("invoice-list-focus")}
        >
          <DrawerHeader className="p-4 sm:p-6">
            <DrawerTitle className="text-lg">Angebot erstellen</DrawerTitle>
            <DrawerDescription className="sr-only">Kunde, Positionen und Gültigkeit erfassen</DrawerDescription>
          </DrawerHeader>
          <Separator />
          <Suspense fallback={<Skeleton className="m-4 h-56" />}>
            <QuoteEditor
              today={today}
              onSaved={() => {
                setQuoteCreate(false)
                toast.add({ title: "Angebot gespeichert", type: "success", priority: "low", timeout: 5000 })
                setRevision((value) => value + 1)
              }}
              onCancel={() => setQuoteCreate(false)}
            />
          </Suspense>
        </DrawerContent>
      </Drawer>
    </div>
  )
}
