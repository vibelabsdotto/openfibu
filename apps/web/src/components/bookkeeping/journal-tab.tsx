import { onDemand } from "@/lib/on-demand"
import {useListFilters,useFilters} from "@/lib/navigation"

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { cn } from "cn"
import { useQueryClient } from "@tanstack/react-query"
import { bookkeepingQuery, journalEntryPath, journalPath, periodOverviewPath } from "@/lib/queries"
import { preload } from "@/lib/resources"
import { usePeek } from "@/lib/use-peek"
import Link from "@/lib/navigation"
import { useTable } from "@tanstack/react-table"
import { ListFilterIcon, LockIcon, LockKeyholeIcon, LockOpenIcon, PlusIcon, SearchIcon, XIcon } from "lucide-react"
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { RemovalRecovery } from "@/components/removal/removal-workflow"
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { RefreshButton } from "@/components/refresh-button"
import { accountText, lifecycleLabels, originLabels, pendingPosting, validJournal, type BookkeepingAccount, type BookkeepingOwner, type JournalList } from "@/lib/bookkeeping-api"
import { BookkeepingPagination, BookkeepingSelect, ResourceState } from "./bookkeeping-shared"
import { JournalTaxCatalogContext, JournalTableContext, journalColumns, journalFeatures, type JournalSort } from "./journal-columns"
import { OverlaySuspense } from "@/components/overlay-suspense"
export const JournalDrawer=onDemand(() => import("./journal-drawer").then((module) => module.JournalDrawer))
export const BookingCreateDrawer=onDemand(() => import("./booking-create-drawer").then((module) => module.BookingCreateDrawer))
const PostingDialog=onDemand(() => import("./posting-dialog").then((module) => module.PostingDialog))
import { isAheadId } from "@/lib/ahead"
import { formatMonth } from "@/lib/format"
import { monthsPath, parsePeriodOverview, type PeriodOverview } from "@/lib/periods"

import { useBookkeepingResource } from "./use-bookkeeping-resource"
import { useTaxCaseCatalog } from "@/components/taxes/use-tax-case-catalog"
import { TaxCatalogState } from "@/components/taxes/tax-details"

const initialFilters = { search: "", lifecycle: "all", year: "all", origin: "all", coa: "all", from: "", to: "" }
const extraFilters = ["from", "to", "origin", "coa"] as const

function MonthHeader({ period, info, colSpan }: { period: string; info: PeriodOverview | undefined; colSpan: number }) {
  return <TableRow className="bg-muted/40 hover:bg-muted/40"><TableCell colSpan={colSpan} className="py-2"><div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
    <span className="font-medium">{formatMonth(period)}</span>
    {info && <Badge variant={info.locked ? "secondary" : "outline"}>{info.locked ? <LockIcon data-icon="inline-start" /> : <LockOpenIcon data-icon="inline-start" />}{info.locked ? "Gesperrt" : "Offen"}</Badge>}
    {info && !info.locked && info.draft_count > 0 && <span className="text-sm text-muted-foreground tabular-nums">{info.draft_count === 1 ? "1 Entwurf" : `${info.draft_count} Entwürfe`}</span>}
    <Link href={monthsPath(period)} className="text-sm font-medium underline underline-offset-4">{info?.locked ? "Monat ansehen" : "Monat prüfen und sperren"}</Link>
  </div></TableCell></TableRow>
}
export function JournalTab({ owner, initialBooking = null }: { owner: BookkeepingOwner; initialBooking?: string | null }) {
  const [filters, setFilters] = useListFilters(initialFilters)
  const urlFilters=useFilters()
  const [expanded, setExpanded] = useState(false)
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 25 })
  const [sort, setSort] = useState<JournalSort>("booking_date")
  const [direction, setDirection] = useState<"asc" | "desc">("desc")
  const [revision, setRevision] = useState(0)
  // A linked booking has no row opener; a detached element sends focus back to the page title on close.
  const [selection, setSelection] = useState<{ id: string; opener: HTMLElement } | null>(() => initialBooking ? { id: initialBooking, opener: document.createElement("span") } : null)
  const [posting, setPosting] = useState<{ ids: string[]; opener: HTMLElement } | null>(null)
  const [creating, setCreating] = useState<HTMLElement | null>(null)
  const hasPending = () => { try { return !!pendingPosting(owner) } catch { return true } }
  const [pending, setPending] = useState(hasPending)
  const changed = useRef(false)
  const path = (page: number) => journalPath({ page, limit: pagination.pageSize, sort, direction, filters })
  const invalidDates = !!filters.from && !!filters.to && filters.from > filters.to
  const resource = useBookkeepingResource<JournalList>(owner, invalidDates ? null : path(pagination.pageIndex + 1), revision, { keep: true })
  const accounts = useBookkeepingResource<BookkeepingAccount[]>(owner, expanded ? "/v1/skr?framework=04" : null)
  const catalog = useTaxCaseCatalog(owner.userId, owner, revision)
  const overview = useBookkeepingResource<unknown>(owner, periodOverviewPath, revision)
  const months = useMemo(() => { try { return overview.data ? new Map(parsePeriodOverview(overview.data).map((row) => [row.period, row])) : null } catch { return null } }, [overview.data])
  const data = resource.data
  const valid = !!data && Array.isArray(data.items) && data.items.every(validJournal) && Number.isSafeInteger(data.total) && data.total >= data.items.length && (resource.previous || (data.page === pagination.pageIndex + 1 && data.page_size === pagination.pageSize)) && Array.isArray(data.years) && new Set(data.items.map((row) => row.id)).size === data.items.length
  const archiveMatches = valid && data.items.every((row) => !row.archived)
  const rows = archiveMatches ? data.items : []
  const client = useQueryClient()
  const nextPage = valid && !resource.previous && data.page * data.page_size < data.total ? path(data.page + 1) : null
  useEffect(() => {
    if (nextPage) preload(client, bookkeepingQuery(owner, nextPage))
  }, [client, owner, nextPage])
  const peek = usePeek("[data-booking-id]", (row) => {
    if (!isAheadId(row.dataset.bookingId!)) preload(client, bookkeepingQuery(owner, journalEntryPath(row.dataset.bookingId!)))
  })
  const open = useCallback((id: string, opener: HTMLElement) => { if (!isAheadId(id)) setSelection({ id, opener }) }, [])
  const refresh = useCallback(() => { setRevision((value) => value + 1) }, [])
  const columns = useMemo(() => journalColumns({ onOpen: open, owner, onRemoved: refresh }), [open, owner, refresh])
  const controls = { sort, direction,
    onSort: (next: JournalSort) => { setDirection(sort === next && direction === "asc" ? "desc" : "asc"); setSort(next); setPagination((value) => ({ ...value, pageIndex: 0 })) },
  }
  const table = useTable({ features: journalFeatures, columns, data: rows, getRowId: (row) => row.id, manualPagination: true, autoResetPageIndex: false, rowCount: valid ? data.total : 0, state: { pagination }, onPaginationChange: setPagination })
  function filter(field: keyof typeof filters, value: string) {
    setPagination((current) => ({ ...current, pageIndex: 0 }))
    setFilters({ [field]: value, ...(field === "year" ? { from: "", to: "" } : field === "from" || field === "to" ? { year: "all" } : {}) })
  }
  function reset() { setFilters(initialFilters); setPagination((value) => ({ ...value, pageIndex: 0 })) }
  const filtered = JSON.stringify(filters) !== JSON.stringify(initialFilters)
  const extraCount = extraFilters.filter((field) => filters[field] !== initialFilters[field]).length

  function closeOverlay() { setPending(hasPending()); if (changed.current) { changed.current = false; refresh() } }
  function closeDrawer() {
    setSelection(null); closeOverlay()
    // Drop a consumed deep link so a reload does not reopen the drawer.
    const url = new URL(window.location.href)
    if (url.searchParams.has("booking")) urlFilters.replace({booking:null})
  }
  const years = [{ value: "all", label: "Alle Jahre" }, ...[...new Set([...(valid ? data.years : []), ...(filters.year === "all" ? [] : [Number(filters.year)])])].sort((a, b) => b - a).map((year) => ({ value: String(year), label: String(year) }))]
  return <div className="flex min-w-0 flex-col gap-4">
    <RemovalRecovery resource="bookings" owner={owner} onRemoved={refresh} finalFocus={() => document.getElementById("bookkeeping-title")} />
    {pending && <Alert><LockKeyholeIcon /><AlertTitle>Alter Festschreibungsauftrag offen</AlertTitle><AlertDescription>Ein Festschreibungsauftrag dieser Sitzung ist noch nicht bestätigt. Prüfe ihn, bevor du einen Monat sperrst.</AlertDescription><AlertAction><Button size="sm" onClick={(event) => setPosting({ ids: [], opener: event.currentTarget })}>Auftrag prüfen</Button></AlertAction></Alert>}
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <InputGroup className="w-full min-w-0 sm:w-56"><InputGroupInput aria-label="Buchungen durchsuchen" placeholder="Beleg, Text, Kontakt, Konto" value={filters.search} onChange={(event) => filter("search", event.target.value)} /><InputGroupAddon><SearchIcon /></InputGroupAddon></InputGroup>
      <BookkeepingSelect label="Buchungsstatus" value={filters.lifecycle} options={[{ value: "all", label: "Alle Status" }, ...Object.entries(lifecycleLabels).map(([value, label]) => ({ value, label }))]} onChange={(value) => filter("lifecycle", value)} />
      <BookkeepingSelect label="Buchungsjahr" value={filters.year} options={years} onChange={(value) => filter("year", value)} />
      <Button variant="outline" aria-expanded={expanded} aria-controls="journal-filters" onClick={() => setExpanded((value) => !value)}><ListFilterIcon data-icon="inline-start" />Filter{extraCount > 0 && <Badge variant="secondary" className="tabular-nums">{extraCount}</Badge>}</Button>
      {filtered && <Button variant="ghost" onClick={reset}><XIcon data-icon="inline-start" />Zurücksetzen</Button>}
      <RefreshButton variant="ghost" label="Buchungen neu laden" refreshing={resource.refreshing} onClick={refresh} />
      <Button className="sm:ml-auto" onClick={(event) => setCreating(event.currentTarget)}><PlusIcon data-icon="inline-start" />Buchung anlegen</Button>
    </div>
    {expanded && <FieldGroup id="journal-filters" className="grid gap-3 rounded-xl border bg-background p-4 sm:grid-cols-2 lg:grid-cols-4">
      <Field data-invalid={invalidDates || undefined}><FieldLabel htmlFor="journal-from">Von</FieldLabel><Input id="journal-from" type="date" value={filters.from} onChange={(event) => filter("from", event.target.value)} /></Field>
      <Field data-invalid={invalidDates || undefined}><FieldLabel htmlFor="journal-to">Bis</FieldLabel><Input id="journal-to" type="date" value={filters.to} aria-invalid={invalidDates} onChange={(event) => filter("to", event.target.value)} />{invalidDates && <FieldError>Liegt vor dem Startdatum.</FieldError>}</Field>
      <Field><FieldLabel>Herkunft</FieldLabel><BookkeepingSelect label="Herkunft" value={filters.origin} options={[{ value: "all", label: "Alle" }, ...Object.entries(originLabels).map(([value, label]) => ({ value, label }))]} onChange={(value) => filter("origin", value)} /></Field>
      <Field><FieldLabel>Konto (Soll oder Haben)</FieldLabel><BookkeepingSelect label="Konto" value={filters.coa} disabled={accounts.loading || !!accounts.error} options={[{ value: "all", label: accounts.loading ? "Konten werden geladen …" : "Alle Konten" }, ...(Array.isArray(accounts.data) ? accounts.data.map((account) => ({ value: account.id, label: accountText(account) })) : [])]} onChange={(value) => filter("coa", value)} />{accounts.error && <FieldError>{accounts.error}</FieldError>}</Field>
    </FieldGroup>}
    <TaxCatalogState resource={catalog} onRetry={refresh} />
    <ResourceState loading={resource.loading} error={invalidDates ? "Das Enddatum liegt vor dem Startdatum. Passe den Zeitraum an." : resource.error ?? (!resource.loading && !archiveMatches ? "Die Buchungsliste ist unvollständig angekommen. Lade sie neu." : null)} empty={valid && !rows.length} onRetry={refresh}
      emptyTitle={filtered ? "Keine Buchungen für diese Filter" : "Noch keine Buchungen"}
      emptyDescription={filtered ? "Ändere Suche oder Filter. Umsätze erscheinen hier erst, wenn sie kontiert sind, auch als Entwurf." : "Buchungen entstehen, wenn du Rechnungen stellst oder Umsätze und Belege buchst. Du kannst sie auch selbst anlegen."}
      emptyAction={filtered ? <Button variant="outline" onClick={reset}>Filter zurücksetzen</Button> : <Button variant="outline" onClick={(event) => setCreating(event.currentTarget)}><PlusIcon data-icon="inline-start" />Buchung anlegen</Button>}>
      <JournalTaxCatalogContext.Provider value={catalog.data}><JournalTableContext.Provider value={controls}><div className="min-w-0 overflow-x-auto rounded-xl border bg-background"><Table aria-label="Buchungsjournal" aria-busy={resource.refreshing} className={cn(resource.previous && "opacity-60")}><TableHeader>{table.getHeaderGroups().map((group) => <TableRow key={group.id}>{group.headers.map((header) => <TableHead key={header.id} scope="col" className={header.column.columnDef.meta?.className} aria-sort={header.column.id === sort ? direction === "asc" ? "ascending" : "descending" : undefined}><table.FlexRender header={header} /></TableHead>)}</TableRow>)}</TableHeader><TableBody {...peek}>{table.getRowModel().rows.map((row, index, all) => { const period = row.original.booking_date.slice(0, 7); const head = sort === "booking_date" && (index === 0 || all[index - 1].original.booking_date.slice(0, 7) !== period); return <Fragment key={row.id}>{head && <MonthHeader period={period} info={months?.get(period)} colSpan={columns.length} />}<TableRow data-booking-id={row.id} className="cursor-pointer [&>td]:align-top" onClick={(event) => {
        const target = event.target
        if (!(target instanceof Element)) return
        const control = target.closest('button, a, input, select, textarea, label, summary, [role], [tabindex], [contenteditable]:not([contenteditable="false"])')
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || !event.currentTarget.contains(target) || (control && event.currentTarget.contains(control)) || window.getSelection()?.toString()) return
        const opener = event.currentTarget.querySelector<HTMLButtonElement>("[data-journal-open]")
        if (opener) open(row.id, opener)
      }}>{row.getAllCells().map((cell) => <TableCell key={cell.id} className={cell.column.columnDef.meta?.className}><table.FlexRender cell={cell} /></TableCell>)}</TableRow></Fragment> })}</TableBody></Table></div></JournalTableContext.Provider></JournalTaxCatalogContext.Provider>
    </ResourceState>
    {valid && <BookkeepingPagination page={data.page} total={data.total} pageSize={data.page_size} label="Buchungen" disabled={resource.loading} onPage={(page) => { table.setPageIndex(page - 1) }} />}

    {creating && <OverlaySuspense><BookingCreateDrawer owner={owner} opener={creating} onClosed={() => setCreating(null)} onSaved={({ id }) => { setCreating(null); setSelection((open) => open ?? { id, opener: creating }); refresh() }} /></OverlaySuspense>}
    {selection && <OverlaySuspense><JournalDrawer owner={owner} bookingId={selection.id} opener={selection.opener} onClosed={closeDrawer} onSaved={() => { changed.current = true }} /></OverlaySuspense>}
    {posting && <OverlaySuspense><PostingDialog owner={owner} ids={posting.ids} opener={posting.opener} onClosed={() => { setPosting(null); closeOverlay() }} onSaved={() => { changed.current = true }} /></OverlaySuspense>}
  </div>
}
