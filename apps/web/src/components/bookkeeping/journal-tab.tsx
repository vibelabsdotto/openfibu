"use client"

import { useCallback, useMemo, useRef, useState } from "react"
import { useTable } from "@tanstack/react-table"
import { ListFilterIcon, LockKeyholeIcon, RefreshCwIcon, SearchIcon, XIcon } from "lucide-react"
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { RemovalRecovery } from "@/components/removal/removal-workflow"
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { accountText, lifecycleLabels, originLabels, pendingPosting, validJournal, type BookkeepingAccount, type BookkeepingOwner, type JournalList } from "@/lib/bookkeeping-api"
import { BookkeepingPagination, BookkeepingSelect, ResourceState } from "./bookkeeping-shared"
import { JournalTaxCatalogContext, JournalTableContext, journalColumns, journalFeatures, type JournalSort } from "./journal-columns"
import { JournalDrawer } from "./journal-drawer"
import { PeriodLockControl } from "./period-lock-control"
import { PostingDialog } from "./posting-dialog"

import { useBookkeepingResource } from "./use-bookkeeping-resource"
import { useTaxCaseCatalog } from "@/components/taxes/use-tax-case-catalog"
import { TaxCatalogState } from "@/components/taxes/tax-details"

const initialFilters = { search: "", lifecycle: "all", year: "all", origin: "all", currency: "all", coa: "all", from: "", to: "", archive: "active" }
const extraFilters = ["from", "to", "origin", "currency", "coa"] as const
export function JournalTab({ owner, initialBooking = null }: { owner: BookkeepingOwner; initialBooking?: string | null }) {
  const [filters, setFilters] = useState(initialFilters)
  const [expanded, setExpanded] = useState(false)
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 25 })
  const [sort, setSort] = useState<JournalSort>("booking_date")
  const [direction, setDirection] = useState<"asc" | "desc">("desc")
  const [revision, setRevision] = useState(0)
  // A linked booking has no row opener; a detached element sends focus back to the page title on close.
  const [selection, setSelection] = useState<{ id: string; opener: HTMLElement } | null>(() => initialBooking ? { id: initialBooking, opener: document.createElement("span") } : null)
  const [posting, setPosting] = useState<{ ids: string[]; opener: HTMLElement } | null>(null)
  const hasPending = () => { try { return !!pendingPosting(owner) } catch { return true } }
  const [pending, setPending] = useState(hasPending)
  const changed = useRef(false)
  const query = new URLSearchParams({ page: String(pagination.pageIndex + 1), limit: String(pagination.pageSize), sort, direction })
  const archived = filters.archive === "archived"
  query.set("archived", String(archived))
  for (const field of ["search", "lifecycle", "origin", "currency", "coa"] as const) if (filters[field] && filters[field] !== "all") query.set(field, filters[field])
  if (filters.year !== "all") { query.set("from", `${filters.year}-01-01`); query.set("to", `${filters.year}-12-31`) }
  if (filters.from) query.set("from", filters.from)
  if (filters.to) query.set("to", filters.to)
  const invalidDates = !!filters.from && !!filters.to && filters.from > filters.to
  const resource = useBookkeepingResource<JournalList>(owner, invalidDates ? null : `/v1/bookings/journal?${query}`, revision)
  const accounts = useBookkeepingResource<BookkeepingAccount[]>(owner, expanded ? "/v1/skr?framework=04" : null)
  const catalog = useTaxCaseCatalog(owner.userId, owner, revision)
  const data = resource.data
  const valid = !!data && Array.isArray(data.items) && data.items.every(validJournal) && Number.isSafeInteger(data.total) && data.total >= data.items.length && data.page === pagination.pageIndex + 1 && data.page_size === pagination.pageSize && Array.isArray(data.years) && new Set(data.items.map((row) => row.id)).size === data.items.length
  const archiveMatches = valid && data.items.every((row) => !!row.archived === archived)
  const rows = archiveMatches ? data.items : []
  const open = useCallback((id: string, opener: HTMLElement) => setSelection({ id, opener }), [])
  const refresh = useCallback(() => { setRevision((value) => value + 1) }, [])
  const columns = useMemo(() => journalColumns({ onOpen: open, owner, onRemoved: refresh }), [open, owner, refresh])
  const controls = { sort, direction,
    onSort: (next: JournalSort) => { setDirection(sort === next && direction === "asc" ? "desc" : "asc"); setSort(next); setPagination((value) => ({ ...value, pageIndex: 0 })) },
  }
  const table = useTable({ features: journalFeatures, columns, data: rows, getRowId: (row) => row.id, manualPagination: true, autoResetPageIndex: false, rowCount: valid ? data.total : 0, state: { pagination }, onPaginationChange: setPagination })
  function filter(field: keyof typeof filters, value: string) {
    setPagination((current) => ({ ...current, pageIndex: 0 }))
    setFilters((current) => ({ ...current, [field]: value, ...(field === "year" ? { from: "", to: "" } : field === "from" || field === "to" ? { year: "all" } : {}) }))
  }
  function reset() { setFilters(initialFilters); setPagination((value) => ({ ...value, pageIndex: 0 })) }
  const filtered = JSON.stringify(filters) !== JSON.stringify(initialFilters)
  const extraCount = extraFilters.filter((field) => filters[field] !== initialFilters[field]).length

  function closeOverlay() { setPending(hasPending()); if (changed.current) { changed.current = false; refresh() } }
  function closeDrawer() {
    setSelection(null); closeOverlay()
    // Drop a consumed deep link so a reload does not reopen the drawer.
    const url = new URL(window.location.href)
    if (url.searchParams.has("booking")) { url.searchParams.delete("booking"); window.history.replaceState(window.history.state, "", url) }
  }
  const years = [{ value: "all", label: "Alle Jahre" }, ...[...new Set([...(valid ? data.years : []), ...(filters.year === "all" ? [] : [Number(filters.year)])])].sort((a, b) => b - a).map((year) => ({ value: String(year), label: String(year) }))]
  return <div className="flex min-w-0 flex-col gap-4">
    <RemovalRecovery resource="bookings" owner={owner} onRemoved={refresh} finalFocus={() => document.getElementById("bookkeeping-title")} />
    {pending && <Alert><LockKeyholeIcon /><AlertTitle>Festschreibung noch offen</AlertTitle><AlertDescription>Ein Festschreibungsauftrag dieser Sitzung ist noch nicht bestätigt. Prüfe ihn, bevor du die Periode sperrst.</AlertDescription><AlertAction><Button size="sm" onClick={(event) => setPosting({ ids: [], opener: event.currentTarget })}>Auftrag prüfen</Button></AlertAction></Alert>}
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <InputGroup className="w-full min-w-0 sm:w-56"><InputGroupInput aria-label="Buchungen durchsuchen" placeholder="Beleg, Text, Kontakt, Konto" value={filters.search} onChange={(event) => filter("search", event.target.value)} /><InputGroupAddon><SearchIcon /></InputGroupAddon></InputGroup>
      <BookkeepingSelect label="Buchungsstatus" value={filters.lifecycle} options={[{ value: "all", label: "Alle Status" }, ...Object.entries(lifecycleLabels).map(([value, label]) => ({ value, label }))]} onChange={(value) => filter("lifecycle", value)} />
      <BookkeepingSelect label="Buchungsjahr" value={filters.year} options={years} onChange={(value) => filter("year", value)} />
      <Button variant="outline" aria-expanded={expanded} aria-controls="journal-filters" onClick={() => setExpanded((value) => !value)}><ListFilterIcon data-icon="inline-start" />Filter{extraCount > 0 && <Badge variant="secondary" className="tabular-nums">{extraCount}</Badge>}</Button>
      {filtered && <Button variant="ghost" onClick={reset}><XIcon data-icon="inline-start" />Zurücksetzen</Button>}
      <Tooltip><TooltipTrigger render={<Button variant="ghost" size="icon" aria-label="Buchungen neu laden" disabled={resource.loading} onClick={refresh} />}><RefreshCwIcon /></TooltipTrigger><TooltipContent>Neu laden</TooltipContent></Tooltip>
      <div className="ml-auto min-w-0"><PeriodLockControl owner={owner} onSaved={refresh} /></div>
    </div>
    {expanded && <FieldGroup id="journal-filters" className="grid gap-3 rounded-xl border bg-background p-4 sm:grid-cols-2 lg:grid-cols-5">
      <Field data-invalid={invalidDates || undefined}><FieldLabel htmlFor="journal-from">Von</FieldLabel><Input id="journal-from" type="date" value={filters.from} onChange={(event) => filter("from", event.target.value)} /></Field>
      <Field data-invalid={invalidDates || undefined}><FieldLabel htmlFor="journal-to">Bis</FieldLabel><Input id="journal-to" type="date" value={filters.to} aria-invalid={invalidDates} onChange={(event) => filter("to", event.target.value)} />{invalidDates && <FieldError>Liegt vor dem Startdatum.</FieldError>}</Field>
      <Field><FieldLabel>Herkunft</FieldLabel><BookkeepingSelect label="Herkunft" value={filters.origin} options={[{ value: "all", label: "Alle" }, ...Object.entries(originLabels).map(([value, label]) => ({ value, label }))]} onChange={(value) => filter("origin", value)} /></Field>
      <Field><FieldLabel>Konto (Soll oder Haben)</FieldLabel><BookkeepingSelect label="Konto" value={filters.coa} disabled={accounts.loading || !!accounts.error} options={[{ value: "all", label: accounts.loading ? "Konten werden geladen …" : "Alle Konten" }, ...(Array.isArray(accounts.data) ? accounts.data.map((account) => ({ value: account.id, label: accountText(account) })) : [])]} onChange={(value) => filter("coa", value)} />{accounts.error && <FieldError>{accounts.error}</FieldError>}</Field>
      <Field><FieldLabel>Währung</FieldLabel><BookkeepingSelect label="Buchungswährung" value={filters.currency} options={[{ value: "all", label: "Alle" }, ...["EUR", "USD", "GBP", "CHF"].map((value) => ({ value, label: value }))]} onChange={(value) => filter("currency", value)} /></Field>
    </FieldGroup>}
    <TaxCatalogState resource={catalog} onRetry={refresh} />
    {archived && <Alert><AlertTitle>Archivierte Buchungsentwürfe</AlertTitle><AlertDescription>Nur lesbar. Originalbelege und Historie bleiben erhalten. Festgeschriebene und stornierte Buchungen lassen sich nicht archivieren.</AlertDescription></Alert>}
    <ResourceState loading={resource.loading} error={invalidDates ? "Das Enddatum liegt vor dem Startdatum. Passe den Zeitraum an." : resource.error ?? (!resource.loading && !archiveMatches ? "Die Buchungsliste ist unvollständig angekommen. Lade sie neu." : null)} empty={valid && !rows.length} onRetry={refresh}
      emptyTitle={filtered ? "Keine Buchungen für diese Filter" : "Noch keine Buchungen"}
      emptyDescription={filtered ? "Ändere Suche oder Filter. Bankumsätze erscheinen hier erst, wenn sie gebucht sind." : "Buchungen entstehen, wenn du Rechnungen stellst oder Bankumsätze und Belege buchst."}
      emptyAction={filtered ? <Button variant="outline" onClick={reset}>Filter zurücksetzen</Button> : undefined}>
      <JournalTaxCatalogContext.Provider value={catalog.data}><JournalTableContext.Provider value={controls}><div className="min-w-0 overflow-hidden rounded-xl border bg-background"><Table className="md:min-w-[1080px]" aria-label="Buchungsjournal"><TableHeader>{table.getHeaderGroups().map((group) => <TableRow key={group.id}>{group.headers.map((header) => <TableHead key={header.id} scope="col" className={header.column.columnDef.meta?.className} aria-sort={header.column.id === sort ? direction === "asc" ? "ascending" : "descending" : undefined}><table.FlexRender header={header} /></TableHead>)}</TableRow>)}</TableHeader><TableBody>{table.getRowModel().rows.map((row) => <TableRow key={row.id} data-booking-id={row.id} className="cursor-pointer [&>td]:align-top" onClick={(event) => {
        const target = event.target
        if (!(target instanceof Element)) return
        const control = target.closest('button, a, input, select, textarea, label, summary, [role], [tabindex], [contenteditable]:not([contenteditable="false"])')
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || !event.currentTarget.contains(target) || (control && event.currentTarget.contains(control)) || window.getSelection()?.toString()) return
        const opener = event.currentTarget.querySelector<HTMLButtonElement>("[data-journal-open]")
        if (opener) open(row.id, opener)
      }}>{row.getAllCells().map((cell) => <TableCell key={cell.id} className={cell.column.columnDef.meta?.className}><table.FlexRender cell={cell} /></TableCell>)}</TableRow>)}</TableBody></Table></div></JournalTableContext.Provider></JournalTaxCatalogContext.Provider>
    </ResourceState>
    {valid && <BookkeepingPagination page={data.page} total={data.total} pageSize={data.page_size} label="Buchungen" disabled={resource.loading} onPage={(page) => { table.setPageIndex(page - 1) }} />}

    {selection && <JournalDrawer owner={owner} bookingId={selection.id} opener={selection.opener} onClosed={closeDrawer} onSaved={() => { changed.current = true }} />}
    {posting && <PostingDialog owner={owner} ids={posting.ids} opener={posting.opener} onClosed={() => { setPosting(null); closeOverlay() }} onSaved={() => { changed.current = true }} />}
  </div>
}
