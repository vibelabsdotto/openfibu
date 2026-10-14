"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { useSearchParams } from "next/navigation"
import { useTable } from "@tanstack/react-table"
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  FileTextIcon,
  PlusIcon,
  RefreshCwIcon,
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
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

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
import { useInvoiceOwner, type InvoiceOwner } from "@/lib/invoice-api"
import { RemovalRecovery } from "@/components/removal/removal-workflow"
import { InvoiceDrawer } from "./invoice-drawer"
import { QuoteEditor } from "./quote-editor"
import { TemplatesTab } from "./templates-tab"
import { RemindersTab } from "./reminders-tab"
import {
  invoiceTableColumns,
  invoiceTableFeatures,
} from "./invoice-table-columns"
import { type Invoice } from "@/lib/invoices"

const pageSize = 25
const statusOptions = [
  { value: "all", label: "Alle Status" },
  { value: "open", label: "Offen" },
  { value: "draft", label: "Entwürfe" },
  { value: "overdue", label: "Überfällig" },
  { value: "partial", label: "Teilbezahlt" },
  { value: "paid", label: "Bezahlt" },
  { value: "final", label: "Ausgestellt" },
  { value: "sent", label: "Versandt" },
  { value: "cancelled", label: "Storniert" },
]
const invoiceTabs = [
  { value: "invoices", label: "Rechnungen" },
  { value: "quotes", label: "Angebote" },
  { value: "templates", label: "Vorlagen" },
  { value: "reminders", label: "Mahnungen" },
] as const
type InvoiceTab = (typeof invoiceTabs)[number]["value"]
export function InvoicesPage({
  userId,
  today,
}: {
  userId: string
  today: string
}) {
  const { owner, loading } = useInvoiceOwner(userId)
  if (!owner) return <div className="p-4 md:p-8">{loading
    ? <div role="status" aria-label="Wird geladen" className="mx-auto flex max-w-7xl flex-col gap-6"><Skeleton className="h-8 w-48" /><Skeleton className="h-9 w-80" /><Skeleton className="h-96 w-full" /></div>
    : <Alert variant="destructive"><AlertTitle>Sitzung nicht bestätigt</AlertTitle><AlertDescription>Lade die Seite neu. Hilft das nicht, melde dich erneut an.</AlertDescription></Alert>}</div>
  return <OwnerInvoicesPage key={`${owner.userId}:${owner.tenantId}:${owner.sessionId}`} userId={userId} today={today} owner={owner} />
}
function validInvoiceTab(value: string | null): InvoiceTab | null {
  return value === "invoices" ||
    value === "quotes" ||
    value === "templates" ||
    value === "reminders"
    ? value
    : null
}
function OwnerInvoicesPage({ userId, today, owner }: { userId: string; today: string; owner: InvoiceOwner }) {
  const [headerActions, setHeaderActions] = useState<HTMLDivElement | null>(null)
  const [listFocus, setListFocus] = useState<HTMLHeadingElement | null>(null)
  const [revision, setRevision] = useState(0)
  const searchParams = useSearchParams()
  // Native Links aus Dashboard und Rechnungs-Drawer laden
  // /invoices neu, daher werden Tab und Vorbelegung einmalig initialisiert.
  const [tab, setTab] = useState<InvoiceTab>(() => validInvoiceTab(searchParams.get("tab")) ?? "invoices")
  const [quoteCreate, setQuoteCreate] = useState(false)
  const [reminderPrefill] = useState<{ invoiceId: string; nonce: number } | null>(() => {
    const invoiceId = searchParams.get("invoice_id")
    const nonce = Number(searchParams.get("nonce") ?? "")
    if (searchParams.get("tab") !== "reminders" || !invoiceId) return null
    return { invoiceId, nonce: Number.isSafeInteger(nonce) ? nonce : 0 }
  })
  const archived = false
  const documentType = tab === "quotes" ? "quote" : "invoice"
  const noun = documentType === "quote" ? "Angebote" : "Rechnungen"
  const listKey = `${documentType}:${archived}`
  const resource = useInvoiceList(`/v1/invoices?type=${documentType}${archived ? "&archived=true" : ""}`, revision, owner)
  const statuses = documentType === "quote" ? [
    { value: "all", label: "Alle Status" }, { value: "draft", label: "Entwürfe" },
    { value: "sent", label: "Versandt" }, { value: "accepted", label: "Angenommen" },
    { value: "declined", label: "Abgelehnt" }, { value: "expired", label: "Abgelaufen" },
  ] : statusOptions
  const [selection, setSelection] = useState<{
    id?: string
    opener?: HTMLElement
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
    setSelection({ id, opener })
  }, [setSelection])
  const removed = useCallback((id: string) => {
    setRevision((value) => value + 1)
    setConfirmed((value) => ({ ...value, data: value.data.filter((row) => row.id !== id) }))
  }, [])
  const columns = useMemo(
    () => invoiceTableColumns(today, openInvoice, documentType, owner, removed),
    [today, openInvoice, documentType, owner, removed],
  )
  const table = useTable({
    features: invoiceTableFeatures,
    data: invoices,
    columns,
    getRowId: (invoice) => invoice.id,
    initialState: {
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
  }
  function resetFilters() {
    table.resetColumnFilters()
    table.setPageIndex(0)
  }
  function saved(invoice?: Invoice) {
    toast.add({
      title: invoice?.status === "draft" && invoice.document_type === "invoice" ? "Entwurf gespeichert" : "Gespeichert",
      type: "success",
      priority: "low",
      timeout: 5000,
    })
    setRevision((value) => value + 1)
  }
  function finalFocus() { return document.getElementById("invoice-list-focus") }
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6 p-4 md:p-8">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 flex-col gap-2">
          <h1 ref={setListFocus} id="invoice-list-focus" tabIndex={-1} className="text-2xl font-semibold tracking-tight">Rechnungen</h1>
        </div>
        <div ref={setHeaderActions} className="flex min-w-0 flex-wrap gap-2">
          {(tab === "invoices" || tab === "quotes") && <Tooltip>
            <TooltipTrigger render={<Button
              variant="outline"
              size="icon"
              aria-label="Neu laden"
              disabled={resource.loading}
              onClick={() => setRevision((value) => value + 1)}
            />}>
              <RefreshCwIcon />
            </TooltipTrigger>
            <TooltipContent>Neu laden</TooltipContent>
          </Tooltip>}
          {!archived && tab === "invoices" && <Button
            id="create-invoice"
            className="w-fit shrink-0"
            onClick={(event) => setSelection({ opener: event.currentTarget })}
          >
            <PlusIcon data-icon="inline-start" />
            Rechnung erstellen
          </Button>}
          {!archived && tab === "quotes" && <Button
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
      <Tabs value={tab} onValueChange={(value) => { setTab(value); setRevision((current) => current + 1); resetFilters() }} className="min-w-0 gap-6">
        <div className="min-w-0 overflow-x-auto border-b pb-1">
          <TabsList
            variant="line"
            className="w-max justify-start gap-4 px-0"
            aria-label="Rechnungsbereiche"
          >
            {invoiceTabs.map((item) => (
              <TabsTrigger key={item.value} value={item.value}>
                {item.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        {(tab === "invoices" || tab === "quotes") && <TabsContent value={tab} className="flex min-w-0 flex-col gap-4">
          {archived && <Alert><AlertTitle>Archiv</AlertTitle><AlertDescription>Entfernte {noun} bleiben schreibgeschützt zugänglich. Vorhandene Originale und Anhänge bleiben erhalten.</AlertDescription></Alert>}
          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
            <InputGroup className="min-w-0 sm:max-w-sm sm:flex-1">
              <InputGroupInput
                aria-label={`${noun} durchsuchen`}
                placeholder="Nummer oder Kunde suchen"
                value={query}
                onChange={(event) => {
                  table.getColumn("number")?.setFilterValue(event.target.value)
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
                  onClick={resetFilters}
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
                    : archived ? `Keine ${noun} im Archiv` : `Noch keine ${noun}`}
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
                <Button variant="outline" onClick={resetFilters}>
                  Filter zurücksetzen
                </Button>
              ) : !archived && documentType === "invoice" ? (
                <Button
                  onClick={(event) =>
                    setSelection({ opener: event.currentTarget })
                  }
                >
                  <PlusIcon data-icon="inline-start" />
                  Rechnung erstellen
                </Button>
              ) : !archived ? (
                <Button onClick={() => setQuoteCreate(true)}>
                  <PlusIcon data-icon="inline-start" />
                  Angebot erstellen
                </Button>
              ) : null}
              </EmptyContent>
            </Empty>
          ) : (
            <>
              <div className="min-w-0 overflow-hidden rounded-xl border bg-background">
                <Table
                  aria-label={`${archived ? "Archivierte " : ""}${noun}`}
                  aria-busy={resource.loading}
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
                  <TableBody>
                    {rows.map((row) => (
                      <TableRow
                        key={row.id}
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
                  {resource.loading ? "Wird aktualisiert. " : ""}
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
          <TemplatesTab
            headerActions={headerActions}
            key={`${owner.userId}:${owner.tenantId}:${owner.sessionId}`}
            today={today}
            owner={owner}
          />
        </TabsContent>}
        {tab === "reminders" && <TabsContent value="reminders" className="min-w-0">
          <RemindersTab prefill={reminderPrefill} headerActions={headerActions} />
        </TabsContent>}
      </Tabs>
      {selection && listFocus && (
        <InvoiceDrawer
          key={`${owner.userId}:${owner.tenantId}:${owner.sessionId}:${selection.id ?? "new"}`}
          invoiceId={selection.id}
          userId={userId}
          today={today}
          opener={selection.opener ?? listFocus}
          onClosed={() => setSelection(null)}
          onSaved={saved}
          onRemoved={removed}
          finalFocus={finalFocus}
        />
      )}
      <Drawer
        open={quoteCreate}
        swipeDirection="right"
        onOpenChange={(next) => {
          if (!next) setQuoteCreate(false)
        }}
      >
        <DrawerContent
          className="h-dvh w-full max-w-full sm:w-[min(40rem,calc(100vw-3rem))] motion-reduce:transition-none"
          finalFocus={() => document.getElementById("create-quote") ?? document.getElementById("invoice-list-focus")}
        >
          <DrawerHeader className="p-4 sm:p-6">
            <DrawerTitle className="text-lg">Angebot erstellen</DrawerTitle>
            <DrawerDescription className="sr-only">Kunde, Positionen und Gültigkeit erfassen</DrawerDescription>
          </DrawerHeader>
          <Separator />
          {(
            <QuoteEditor
              today={today}
              onSaved={() => {
                setQuoteCreate(false)
                toast.add({ title: "Angebot gespeichert", type: "success", priority: "low", timeout: 5000 })
                setRevision((value) => value + 1)
              }}
              onCancel={() => setQuoteCreate(false)}
            />
          )}
        </DrawerContent>
      </Drawer>
    </div>
  )
}
