"use client"

import { useCallback, useMemo, useRef, useState } from "react"
import { useTable } from "@tanstack/react-table"
import { ListFilterIcon, LockKeyholeIcon, RefreshCwIcon, SearchIcon, XIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { RemovalRecovery } from "@/components/removal/removal-workflow"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { accountText, lifecycleLabels, originLabels, pendingPosting, validJournal, type BookkeepingAccount, type BookkeepingOwner, type JournalList } from "@/lib/bookkeeping-api"
import { BookkeepingPagination, BookkeepingSelect, ResourceState } from "./bookkeeping-shared"
import { JournalTaxCatalogContext, JournalTableContext, journalColumns, journalFeatures, type JournalSort } from "./journal-columns"
import { JournalDrawer } from "./journal-drawer"
import { PeriodLockControl } from "./period-lock-control"
import { PostingDialog } from "./posting-dialog"
import { ClosingsSection } from "./closings-section"
import { useBookkeepingResource } from "./use-bookkeeping-resource"
import { useTaxCaseCatalog } from "@/components/taxes/use-tax-case-catalog"
import { TaxCatalogState } from "@/components/taxes/tax-details"

const initialFilters = { search: "", lifecycle: "all", year: "all", origin: "all", currency: "all", coa: "all", from: "", to: "", archive: "active" }
export function JournalTab({ owner }: { owner: BookkeepingOwner }) {
  const [filters, setFilters] = useState(initialFilters)
  const [expanded, setExpanded] = useState(false)
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 25 })
  const [sort, setSort] = useState<JournalSort>("booking_date")
  const [direction, setDirection] = useState<"asc" | "desc">("desc")
  const [selected, setSelected] = useState<string[]>([])
  const [revision, setRevision] = useState(0)
  const [selection, setSelection] = useState<{ id: string; opener: HTMLElement } | null>(null)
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
  const pageIds = rows.filter((row) => !row.archived && row.lifecycle === "draft").map((row) => row.id)
  const open = useCallback((id: string, opener: HTMLElement) => setSelection({ id, opener }), [])
  const post = useCallback((ids: string[], opener: HTMLElement) => setPosting({ ids, opener }), [])
  const refresh = useCallback(() => { setSelected([]); setRevision((value) => value + 1) }, [])
  const columns = useMemo(() => journalColumns({ onOpen: open, onPost: post, owner, onRemoved: refresh }), [open, post, owner, refresh])
  const controls = { selected, pageIds, toggle: (id: string, checked: boolean) => setSelected((value) => checked ? [...new Set([...value, id])] : value.filter((item) => item !== id)), selectPage: (checked: boolean) => setSelected(checked ? pageIds : []), sort, direction,
    onSort: (next: JournalSort) => { setDirection(sort === next && direction === "asc" ? "desc" : "asc"); setSort(next); setSelected([]); setPagination((value) => ({ ...value, pageIndex: 0 })) },
  }
  const table = useTable({ features: journalFeatures, columns, data: rows, getRowId: (row) => row.id, manualPagination: true, autoResetPageIndex: false, rowCount: valid ? data.total : 0, state: { pagination }, onPaginationChange: setPagination })
  function filter(field: keyof typeof filters, value: string) {
    setSelected([]); setPagination((current) => ({ ...current, pageIndex: 0 }))
    setFilters((current) => ({ ...current, [field]: value, ...(field === "year" ? { from: "", to: "" } : field === "from" || field === "to" ? { year: "all" } : {}) }))
  }
  function reset() { setFilters(initialFilters); setSelected([]); setPagination((value) => ({ ...value, pageIndex: 0 })) }

  function closeOverlay() { setPending(hasPending()); if (changed.current) { changed.current = false; refresh() } }
  const years = [{ value: "all", label: "Alle Jahre" }, ...[...new Set([...(valid ? data.years : []), ...(filters.year === "all" ? [] : [Number(filters.year)])])].sort((a, b) => b - a).map((year) => ({ value: String(year), label: String(year) }))]
  return <div className="flex min-w-0 flex-col gap-4">
    <RemovalRecovery resource="bookings" owner={owner} onRemoved={refresh} finalFocus={() => document.getElementById("bookkeeping-title")} />
    <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">

      <InputGroup className="min-w-0 sm:max-w-sm sm:flex-1"><InputGroupInput aria-label="Buchungen durchsuchen" placeholder="Beleg, Buchungstext, Kontakt oder Konto …" value={filters.search} onChange={(event) => filter("search", event.target.value)} /><InputGroupAddon><SearchIcon /></InputGroupAddon></InputGroup>
      <div className="flex min-w-0 flex-wrap items-center gap-2"><BookkeepingSelect label="Buchungsstatus" value={filters.lifecycle} options={[{ value: "all", label: "Alle Status" }, ...Object.entries(lifecycleLabels).map(([value, label]) => ({ value, label }))]} onChange={(value) => filter("lifecycle", value)} /><BookkeepingSelect label="Buchungsjahr" value={filters.year} options={years} onChange={(value) => filter("year", value)} /><Button variant="outline" aria-expanded={expanded} aria-controls="journal-filters" onClick={() => setExpanded((value) => !value)}><ListFilterIcon data-icon="inline-start" />Filter</Button><Button variant="outline" size="icon" aria-label="Buchungen aktualisieren" disabled={resource.loading} onClick={refresh}><RefreshCwIcon /></Button>{JSON.stringify(filters) !== JSON.stringify(initialFilters) && <Button variant="ghost" size="icon" aria-label="Buchungsfilter zurücksetzen" onClick={reset}><XIcon /></Button>}</div>
      <PeriodLockControl />
      {(!archived || pending) && <Button className="h-auto min-h-8 w-fit max-w-full whitespace-normal sm:ml-auto" disabled={!selected.length && !pending} onClick={(event) => post(selected, event.currentTarget)}><LockKeyholeIcon data-icon="inline-start" />{pending ? "Offenen Auftrag prüfen" : selected.length ? `${selected.length} festschreiben` : "Festschreiben"}</Button>}
    </div>
    {expanded && <FieldGroup id="journal-filters" className="grid gap-3 rounded-xl border p-4 sm:grid-cols-2 lg:grid-cols-3">
      <Field><FieldLabel htmlFor="journal-from">Von</FieldLabel><Input id="journal-from" type="date" value={filters.from} onChange={(event) => filter("from", event.target.value)} /></Field><Field><FieldLabel htmlFor="journal-to">Bis</FieldLabel><Input id="journal-to" type="date" value={filters.to} aria-invalid={invalidDates} onChange={(event) => filter("to", event.target.value)} /></Field>
      <Field><FieldLabel>Herkunft</FieldLabel><BookkeepingSelect label="Herkunft" value={filters.origin} options={[{ value: "all", label: "Alle Ursprünge" }, ...Object.entries(originLabels).map(([value, label]) => ({ value, label }))]} onChange={(value) => filter("origin", value)} /></Field>
      <Field><FieldLabel>Konto auf Soll- oder Habenseite</FieldLabel><BookkeepingSelect label="Journal-Konto" value={filters.coa} disabled={accounts.loading || !!accounts.error} options={[{ value: "all", label: accounts.loading ? "Konten werden geladen" : "Alle Konten" }, ...(Array.isArray(accounts.data) ? accounts.data.map((account) => ({ value: account.id, label: accountText(account) })) : [])]} onChange={(value) => filter("coa", value)} />{accounts.error && <p role="alert" className="text-xs text-destructive">{accounts.error}</p>}</Field>
      <Field><FieldLabel>Währung</FieldLabel><BookkeepingSelect label="Buchungswährung" value={filters.currency} options={[{ value: "all", label: "Alle Währungen" }, ...["EUR", "USD", "GBP", "CHF"].map((value) => ({ value, label: value }))]} onChange={(value) => filter("currency", value)} /></Field>
    </FieldGroup>}
    <TaxCatalogState resource={catalog} onRetry={refresh} />
    {archived && <Alert><AlertTitle>Archivierte Buchungsentwürfe</AlertTitle><AlertDescription>Aus der aktiven Liste entfernte Entwürfe sind hier nur lesbar. Originalbelege und Historie bleiben erhalten. Festgeschriebene und stornierte Buchungen werden nicht über diese Aktion entfernt.</AlertDescription></Alert>}
    {pending && <Alert><AlertTitle>Festschreibung noch zu prüfen</AlertTitle><AlertDescription>Ein Auftrag dieser Sitzung ist noch offen. Vor einer neuen Festschreibung den gespeicherten Stand prüfen.</AlertDescription></Alert>}
    <ResourceState loading={resource.loading} error={invalidDates ? "Das Enddatum muss am oder nach dem Startdatum liegen." : resource.error ?? (!resource.loading && !archiveMatches ? "Die Journalliste konnte nicht bestätigt werden." : null)} empty={valid && !rows.length} onRetry={refresh} emptyTitle="Keine Buchungen in dieser Auswahl" emptyDescription="Suche oder Filter ändern. Hier erscheinen tatsächliche Journalbuchungen, keine unzugeordneten Bankbewegungen.">
      <JournalTaxCatalogContext.Provider value={catalog.data}><JournalTableContext.Provider value={controls}><div className="min-w-0 overflow-hidden rounded-xl border bg-background"><Table className="min-w-[1080px]" aria-label="Buchungsjournal"><TableHeader>{table.getHeaderGroups().map((group) => <TableRow key={group.id}>{group.headers.map((header) => <TableHead key={header.id} scope="col" className={header.column.columnDef.meta?.className} aria-sort={header.column.id === sort ? direction === "asc" ? "ascending" : "descending" : undefined}><table.FlexRender header={header} /></TableHead>)}</TableRow>)}</TableHeader><TableBody>{table.getRowModel().rows.map((row) => <TableRow key={row.id} data-booking-id={row.id} data-state={selected.includes(row.id) ? "selected" : undefined} className="cursor-pointer" onClick={(event) => {
        const target = event.target
        if (!(target instanceof Element)) return
        const control = target.closest('button, a, input, select, textarea, label, summary, [role], [tabindex], [contenteditable]:not([contenteditable="false"])')
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || !event.currentTarget.contains(target) || (control && event.currentTarget.contains(control)) || window.getSelection()?.toString()) return
        const opener = event.currentTarget.querySelector<HTMLButtonElement>("[data-journal-open]")
        if (opener) open(row.id, opener)
      }}>{row.getAllCells().map((cell) => <TableCell key={cell.id} className={cell.column.columnDef.meta?.className}><table.FlexRender cell={cell} /></TableCell>)}</TableRow>)}</TableBody></Table></div></JournalTableContext.Provider></JournalTaxCatalogContext.Provider>
    </ResourceState>
    {valid && <BookkeepingPagination page={data.page} total={data.total} pageSize={data.page_size} label="Buchungen" disabled={resource.loading} onPage={(page) => { setSelected([]); table.setPageIndex(page - 1) }} />}
    <ClosingsSection />
    {selection && <JournalDrawer owner={owner} bookingId={selection.id} opener={selection.opener} onClosed={() => { setSelection(null); closeOverlay() }} onSaved={() => { changed.current = true }} />}
    {posting && <PostingDialog owner={owner} ids={posting.ids} opener={posting.opener} onClosed={() => { setPosting(null); closeOverlay() }} onSaved={() => { changed.current = true }} />}
  </div>
}
