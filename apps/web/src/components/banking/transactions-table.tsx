import {useListFilters} from "@/lib/navigation"
import { preload, useResourceQuery } from "@/lib/resources"
import { allTransactions, bankAccountsQuery, suggestionQuery, transactionQuery, transactionsPath, transactionsQuery, type TransactionSort } from "@/lib/queries"
import { usePeek } from "@/lib/use-peek"
import { useQueryClient } from "@tanstack/react-query"


import { useCallback, useEffect, useState } from "react"
import { cn } from "cn"
import { RefreshButton } from "@/components/refresh-button"
import { ArrowDownIcon, ArrowUpIcon, ArrowUpDownIcon, ChevronLeftIcon, ChevronRightIcon, FileCheckIcon, FileUpIcon, ListFilterIcon, PaperclipIcon, SearchIcon, XIcon } from "lucide-react"
import { shortReceiptNumber } from "@/lib/booking-labels"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { Pagination, PaginationContent, PaginationItem } from "@/components/ui/pagination"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  allocationLabels, bankRemovalDescription, transactionReceipts,
} from "@/lib/bank-transactions"
import { bankingHasDocuments, bankingJournalLabels, bankingStatus, counterpartyLabel, maskCardNumbers } from "@/lib/banking-display"
import { formatDate } from "@/lib/format"
import { formatMoney } from "@/lib/invoices"
import { BookkeepingSelect } from "@/components/bookkeeping/bookkeeping-shared"
import { bookkeepingError, type BookkeepingOwner } from "@/lib/bookkeeping-api"

import { Checkbox } from "@/components/ui/checkbox"
import { BULK_MAX, bulkSelectable } from "@/lib/bulk-kontierung"
import { OverlaySuspense } from "@/components/overlay-suspense"
import { onDemand } from "@/lib/on-demand"
import { BankingRowMenu } from "./banking-row-menu"
import { hasPendingInvoiceAssignment } from "./invoice-assign-form"
import { hasPendingBankCommand } from "./transaction-commands"

const BulkKontierungDrawer = onDemand(() => import("./bulk-kontierung-drawer").then((module) => module.BulkKontierungDrawer))
const initialFilters = allTransactions

function formatAmount(row: { amount: number; currency: string }) {
  return formatMoney(row.amount, row.currency)
}

/** Signierter Betrag mit Richtung: Abfluss negativ, Zufluss positiv. */
function amountClass(amount: number) {
  return amount < 0 ? "text-destructive" : undefined
}

export function TransactionsTable({ today, owner, onOpenDetail, revision: externalRevision = 0, initialAllocation }: {
  today: string
  owner: BookkeepingOwner
  onOpenDetail: (id: string, opener: HTMLElement, intent?: "document") => void
  revision?: number
  /** Startfilter aus der URL, etwa `/transactions?filter=open`. */
  initialAllocation?: "open"
}) {
  const [filters, setFilters] = useListFilters(initialFilters, initialAllocation ? {allocation:initialAllocation} : {})
  const [page, setPage] = useState(1)
  const [sorting, setSorting] = useState<TransactionSort>({ column: "booking_date", direction: "desc" })
  const [expanded, setExpanded] = useState(false)
  const [revision, setRevision] = useState(0)
  const invalidDates = !!filters.from && !!filters.to && filters.from > filters.to
  const query = transactionsPath(filters, page, sorting)
  const { data: accounts } = useResourceQuery(bankAccountsQuery(owner), bookkeepingError, { revision })
  const current = useResourceQuery(transactionsQuery(owner, query), bookkeepingError, { revision: revision + externalRevision, enabled: !invalidDates, keep: true })
  const { data, loading, previous } = current
  const rows = data?.items ?? []
  const client = useQueryClient()
  const nextPage = data && !previous && data.page * data.page_size < data.total ? transactionsPath(filters, page + 1, sorting) : null
  useEffect(() => {
    if (nextPage) preload(client, transactionsQuery(owner, nextPage))
  }, [client, owner, nextPage])
  const peek = usePeek("[data-transaction-id]", (row) => {
    const id = row.dataset.transactionId!
    preload(client, transactionQuery(owner, id), suggestionQuery(owner, id))
  })
  // The choice survives pages and filters; the bar always says how many it holds.
  const [picked, setPicked] = useState<ReadonlyMap<string, number>>(() => new Map())
  const [bulk, setBulk] = useState<{ ids: string[]; opener: HTMLElement } | null>(null)
  const open = rows.filter(bulkSelectable)
  const pickedHere = open.filter((row) => picked.has(row.id)).length
  function pick(items: typeof rows, on: boolean) {
    const next = new Map(picked)
    for (const row of items) { if (!on) next.delete(row.id); else if (next.size < BULK_MAX) next.set(row.id, row.remainder) }
    setPicked(next)
  }
  const pages = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : 1
  const hasFilters = Object.values(filters).some((value, index) => value !== Object.values(initialFilters)[index])

  function filter(next: Partial<typeof filters>) {
    setFilters(next)
    setPage(1)
  }
  function reset() {
    setFilters(initialFilters)
    setPage(1)
  }

  function sortHeader(column: "booking_date" | "amount", label: string) {
    const active = sorting.column === column
    return <Button variant="ghost" size="sm" className="h-8 max-w-full gap-1 px-1" aria-label={`${label} ${active && sorting.direction === "asc" ? "absteigend" : "aufsteigend"} sortieren`} onClick={() => {
      setSorting({ column, direction: active && sorting.direction === "asc" ? "desc" : "asc" })
      setPage(1)
    }}>{label}{!active ? <ArrowUpDownIcon data-icon="inline-end" /> : sorting.direction === "asc" ? <ArrowUpIcon data-icon="inline-end" /> : <ArrowDownIcon data-icon="inline-end" />}</Button>
  }

  const quick = filters.documents === "missing" && filters.allocation === "all" ? "missing"
    : filters.allocation === "open" && filters.documents === "all" ? "open"
      : filters.documents === "all" && filters.allocation === "all" ? "all" : ""
  const panelFilters = [filters.bankAccount !== "all", !!filters.from, !!filters.to, filters.journal !== "all", filters.archive !== "active",
    quick === "" && filters.documents !== "all", quick === "" && filters.allocation !== "all"].filter(Boolean).length

  return <div className="flex min-w-0 flex-col gap-4">
    <div className="flex flex-col gap-3 lg:flex-row lg:flex-wrap lg:items-center">
      <InputGroup className="min-w-0 lg:max-w-sm lg:flex-1">
        <InputGroupInput aria-label="Umsätze durchsuchen" placeholder="Gegenpartei, Zweck, Beleg" value={filters.search} onChange={(event) => filter({ search: event.target.value })} />
        <InputGroupAddon><SearchIcon /></InputGroupAddon>
      </InputGroup>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <ToggleGroup aria-label="Schnellfilter" variant="outline" spacing={0} data-horizontal="" value={quick ? [quick] : []} onValueChange={(value: string[]) => {
          const next = value[0]
          if (next === "missing") filter({ documents: "missing", allocation: "all" })
          else if (next === "open") filter({ allocation: "open", documents: "all" })
          else if (next === "all") filter({ documents: "all", allocation: "all" })
        }}>
          <ToggleGroupItem value="all" className="text-muted-foreground aria-pressed:text-foreground">Alle</ToggleGroupItem>
          <ToggleGroupItem value="missing" className="text-muted-foreground aria-pressed:text-foreground">Ohne Beleg</ToggleGroupItem>
          <ToggleGroupItem value="open" className="text-muted-foreground aria-pressed:text-foreground">Offen</ToggleGroupItem>
        </ToggleGroup>
        <Button variant="outline" aria-expanded={expanded} aria-controls="transaction-filters" onClick={() => setExpanded((value) => !value)}><ListFilterIcon data-icon="inline-start" />Filter{panelFilters > 0 && <Badge variant="secondary">{panelFilters}</Badge>}</Button>
        <RefreshButton label="Umsätze aktualisieren" refreshing={current.refreshing} onClick={() => setRevision((value) => value + 1)} />
        {hasFilters && <Button variant="ghost" onClick={reset}><XIcon data-icon="inline-start" />Zurücksetzen</Button>}
      </div>
    </div>
    {expanded && <FieldGroup id="transaction-filters" className="grid gap-3 rounded-xl border bg-background p-4 sm:grid-cols-2 lg:grid-cols-4">
      <Field><FieldLabel htmlFor="transaction-from">Von</FieldLabel><Input id="transaction-from" type="date" value={filters.from} max={today} onChange={(event) => filter({ from: event.target.value })} /></Field>
      <Field data-invalid={invalidDates}><FieldLabel htmlFor="transaction-to">Bis</FieldLabel><Input id="transaction-to" type="date" value={filters.to} max={today} aria-invalid={invalidDates} onChange={(event) => filter({ to: event.target.value })} /></Field>
      <Field><FieldLabel>Bankkonto</FieldLabel><BookkeepingSelect label="Bankkonto" value={filters.bankAccount} disabled={!accounts} options={[{ value: "all", label: accounts ? "Alle Konten" : "Konten werden geladen" }, ...(accounts ?? []).map((account) => ({ value: account.id, label: account.name || account.skr_account || account.id }))]} onChange={(value) => filter({ bankAccount: value })} /></Field>
      <Field><FieldLabel>Sortierung</FieldLabel><BookkeepingSelect label="Umsätze sortieren" value={`${sorting.column}:${sorting.direction}`} options={[
        { value: "booking_date:desc", label: "Neueste zuerst" },
        { value: "booking_date:asc", label: "Älteste zuerst" },
        { value: "amount:desc", label: "Betrag absteigend" },
        { value: "amount:asc", label: "Betrag aufsteigend" },
      ]} onChange={(value) => {
        const [column, direction] = value.split(":")
        if ((column === "booking_date" || column === "amount") && (direction === "asc" || direction === "desc")) {
          setSorting({ column, direction }); setPage(1)
        }
      }} /></Field>
      <Field><FieldLabel>Beleg</FieldLabel><BookkeepingSelect label="Belegstatus" value={filters.documents} options={[{ value: "all", label: "Alle" }, { value: "present", label: "Mit Beleg" }, { value: "missing", label: "Ohne Beleg" }]} onChange={(value) => filter({ documents: value })} /></Field>
      <Field><FieldLabel>Zuordnung</FieldLabel><BookkeepingSelect label="Zuordnungsstatus" value={filters.allocation} options={[{ value: "all", label: "Alle" }, { value: "open", label: "Offen" }, ...Object.entries(allocationLabels).map(([value, label]) => ({ value, label }))]} onChange={(value) => filter({ allocation: value })} /></Field>
      <Field><FieldLabel>Festschreibung</FieldLabel><BookkeepingSelect label="Festschreibung" value={filters.journal} options={[{ value: "all", label: "Alle" }, ...Object.entries(bankingJournalLabels).map(([value, label]) => ({ value, label }))]} onChange={(value) => filter({ journal: value })} /></Field>
      <Field><FieldLabel>Bestand</FieldLabel><BookkeepingSelect label="Umsatzansicht" value={filters.archive} options={[{ value: "active", label: "Aktive Umsätze" }, { value: "archived", label: "Zurückgenommene Umsätze" }]} onChange={(value) => filter({ archive: value })} /></Field>
    </FieldGroup>}
    {filters.archive === "archived" && <Alert role="status"><AlertTitle>Zurückgenommene Umsätze</AlertTitle><AlertDescription>Nur lesbar. Bankimport-Nachweise bleiben erhalten. Gelöste Buchungsentwürfe findest du im Journal.</AlertDescription></Alert>}
    {current?.error ? (
      <Alert variant="destructive"><AlertTitle>Umsätze nicht geladen</AlertTitle><AlertDescription>{current.error}<Button variant="outline" className="w-fit" onClick={() => setRevision((value) => value + 1)}>Erneut laden</Button></AlertDescription></Alert>
    ) : invalidDates ? (
      <Alert variant="destructive"><AlertTitle>Zeitraum ungültig</AlertTitle><AlertDescription>Das Enddatum muss am oder nach dem Startdatum liegen.</AlertDescription></Alert>
    ) : loading && !data ? (
      <div role="status" aria-label="Umsätze werden geladen" className="flex flex-col gap-3 rounded-xl border bg-background p-4"><Skeleton className="h-8 w-2/3" /><Skeleton className="h-16 w-full" /><Skeleton className="h-16 w-full" /></div>
    ) : !rows.length ? (
      <Empty className="min-h-64 rounded-xl border bg-background"><EmptyHeader><EmptyMedia variant="icon">{quick === "missing" ? <FileCheckIcon /> : <SearchIcon />}</EmptyMedia><EmptyTitle>{page > 1 ? "Keine Umsätze auf dieser Seite" : quick === "missing" && !filters.search ? "Alle Umsätze haben einen Beleg" : hasFilters ? "Keine Umsätze in dieser Auswahl" : "Noch keine Umsätze"}</EmptyTitle><EmptyDescription>{page > 1 ? "Die Liste hat sich geändert. Gehe zur ersten Seite zurück." : quick === "missing" && !filters.search ? "Hier ist gerade nichts zu tun." : hasFilters ? "Passe Suche oder Filter an." : "Rufe deine Umsätze ab oder lade unter Bankabruf einen Kontoauszug hoch."}</EmptyDescription></EmptyHeader>{page > 1 ? <Button variant="outline" onClick={() => setPage(1)}>Erste Seite</Button> : hasFilters && <Button variant="outline" onClick={reset}>Filter zurücksetzen</Button>}</Empty>
    ) : (
      <div className="min-w-0 overflow-hidden rounded-xl border bg-background">
          <Table aria-label="Erfasste Umsätze" aria-busy={current.refreshing} className={cn("table-fixed", previous && "opacity-60")}>
            <TableHeader><TableRow>
              <TableHead className="w-10 pl-4"><Checkbox aria-label="Alle offenen Umsätze dieser Seite auswählen" disabled={!open.length} checked={open.length > 0 && pickedHere === open.length} indeterminate={pickedHere > 0 && pickedHere < open.length} onCheckedChange={(on) => pick(open, on)} /></TableHead>
              <TableHead>Umsatz</TableHead>
              <TableHead className="hidden w-28 lg:table-cell" aria-sort={sorting.column === "booking_date" ? sorting.direction === "asc" ? "ascending" : "descending" : undefined}>{sortHeader("booking_date", "Datum")}</TableHead>
              <TableHead className="w-28 pr-3 text-right sm:w-32" aria-sort={sorting.column === "amount" ? sorting.direction === "asc" ? "ascending" : "descending" : undefined}>{sortHeader("amount", "Betrag")}</TableHead>
              <TableHead className="hidden w-44 md:table-cell">Beleg</TableHead>
              <TableHead className="hidden w-52 xl:table-cell">Status</TableHead>
              <TableHead className="w-12"><span className="sr-only">Aktionen</span></TableHead>
            </TableRow></TableHeader>
            <TableBody {...peek}>{rows.map((row) => {
              const receipts = transactionReceipts(row)
              const documented = bankingHasDocuments(row)
              const state = bankingStatus(row)
              const name = counterpartyLabel(row)
              const purpose = maskCardNumbers(row.purpose || row.notes)
              const status = <Badge variant={state.done ? "secondary" : "outline"} className="h-auto max-w-full whitespace-normal text-left">{state.label}</Badge>
              return <TableRow key={row.id} data-transaction-id={row.id} className="cursor-pointer" onClick={(event) => {
              const target = event.target
              if (!(target instanceof Element)) return
              const control = target.closest('button, a, input, select, textarea, label, summary, [role], [tabindex], [contenteditable]:not([contenteditable="false"]), [data-no-row-open]')
              if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || !event.currentTarget.contains(target) || (control && event.currentTarget.contains(control)) || window.getSelection()?.toString()) return
              const opener = event.currentTarget.querySelector<HTMLButtonElement>("[data-transaction-open]")
              if (opener) onOpenDetail(row.id, opener)
            }}>
              <TableCell className="py-3 pl-4 align-top" data-no-row-open>{bulkSelectable(row) && <Checkbox className="mt-0.5" aria-label={`${name || "Umsatz"}, ${formatDate(row.booking_date)}, auswählen`} checked={picked.has(row.id)} disabled={!picked.has(row.id) && picked.size >= BULK_MAX} onCheckedChange={(on) => pick([row], on)} />}</TableCell>
              <TableCell className="min-w-0 whitespace-normal py-3">
                <div className="flex min-w-0 flex-col items-start gap-1">
                <Button variant="link" id={`transaction-open-${row.id}`} data-transaction-open className="h-auto max-w-full justify-start whitespace-normal p-0 text-left font-medium [overflow-wrap:anywhere]" aria-label={`${name || "Umsatz"}, ${formatDate(row.booking_date)}, Details anzeigen`} onClick={(event) => onOpenDetail(row.id, event.currentTarget)}>{name || "Ohne Gegenpartei"}</Button>
                <span className="line-clamp-2 max-w-full text-xs text-muted-foreground [overflow-wrap:anywhere]" title={purpose || undefined}>{purpose || "Ohne Verwendungszweck"}</span>
                <span className="flex max-w-full flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  <span className="tabular-nums lg:hidden">{formatDate(row.booking_date)}</span>
                  <span className="min-w-0 truncate">{row.bank_account?.name || "Konto nicht zugeordnet"}</span>
                  {row.archived && <Badge variant="outline">Zurückgenommen</Badge>}
                </span>
                <div className="flex max-w-full flex-col gap-1 pt-1 md:hidden">
                  {receipts[0] ? <span className="flex items-center gap-1 text-xs"><PaperclipIcon className="size-3.5 text-muted-foreground" />Beleg {shortReceiptNumber(receipts[0].number) || receipts[0].filename}</span> : documented ? <span className="text-xs text-muted-foreground">Beleg vorhanden</span> : !row.archived && <Button variant="outline" size="xs" className="w-fit" onClick={(event) => onOpenDetail(row.id, event.currentTarget, "document")}><FileUpIcon data-icon="inline-start" />Beleg zuordnen</Button>}
                </div>
                <div className="pt-1 xl:hidden">{status}</div>
                </div>
              </TableCell>
              <TableCell className="hidden tabular-nums lg:table-cell">{formatDate(row.booking_date)}</TableCell>
              <TableCell className={cn("whitespace-normal break-words pr-4 text-right font-medium tabular-nums", amountClass(row.amount))}>{formatAmount(row)}</TableCell>
              <TableCell className="hidden min-w-0 md:table-cell">{receipts[0] ? <Button variant="link" className="h-auto max-w-full justify-start gap-1 p-0 text-left text-xs" aria-label="Verknüpfte Belege anzeigen" onClick={(event) => onOpenDetail(row.id, event.currentTarget)}><PaperclipIcon data-icon="inline-start" /><span className="truncate">{shortReceiptNumber(receipts[0].number) || receipts[0].filename}</span>{receipts.length > 1 && <Badge variant="secondary">+{receipts.length - 1}</Badge>}</Button>
                : documented ? <span className="text-xs text-muted-foreground">Beleg vorhanden</span>
                : row.archived ? <span className="text-xs text-muted-foreground">Kein Beleg</span>
                  : <Button variant="outline" size="xs" onClick={(event) => onOpenDetail(row.id, event.currentTarget, "document")}><FileUpIcon data-icon="inline-start" />Beleg zuordnen</Button>}</TableCell>
              <TableCell className="hidden whitespace-normal xl:table-cell">{status}</TableCell>
              <TableCell><BankingRowMenu label={`${name || "Umsatz"}, ${formatDate(row.booking_date)}`} onOpen={(opener) => onOpenDetail(row.id, opener)} removal={{
                resource: "bookings", owner, record: row, label: "Umsatz", wording: { action: "Umsatz zurücknehmen", done: "Umsatz zurückgenommen" },
                description: bankRemovalDescription,
                disabled: hasPendingInvoiceAssignment(owner, row.id) || hasPendingBankCommand("entry-assignment", owner, row.id) || hasPendingBankCommand("kontierung", owner, row.id) || hasPendingBankCommand("settlement", owner, row.id),
                onRemoved: () => setRevision((value) => value + 1),
                finalFocus: () => document.getElementById("transactions-title") ?? document.getElementById("bookkeeping-title"),
              }} /></TableCell>
            </TableRow>})}</TableBody>
          </Table>
      </div>
    )}
    {picked.size > 0 && <section aria-label="Auswahl" className="sticky bottom-4 z-10 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border bg-popover p-3 text-popover-foreground shadow-md">
      <p role="status" className="mr-auto text-sm"><span className="font-medium tabular-nums">{picked.size === 1 ? "1 Umsatz" : `${picked.size} Umsätze`}</span> ausgewählt, offen <span className="font-medium tabular-nums">{formatMoney([...picked.values()].reduce((sum, value) => sum + value, 0), "EUR")}</span>{picked.size >= BULK_MAX && ". Mehr gehen nicht auf einmal."}</p>
      <Button variant="ghost" size="sm" onClick={() => setPicked(new Map())}>Auswahl aufheben</Button>
      <Button size="sm" onClick={(event) => setBulk({ ids: [...picked.keys()], opener: event.currentTarget })}>Gemeinsam kontieren</Button>
    </section>}
    {bulk && <OverlaySuspense><BulkKontierungDrawer owner={owner} bankIds={bulk.ids} opener={bulk.opener} onClosed={() => setBulk(null)} onSaved={() => { setPicked(new Map()); setRevision((value) => value + 1) }} /></OverlaySuspense>}
    {data && <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <p role="status" className="text-sm text-muted-foreground">{rows.length ? (data.page - 1) * data.page_size + 1 : 0}–{Math.min(data.page * data.page_size, data.total)} von {data.total} Umsätzen</p>
      <Pagination aria-label="Seiten der Umsatzliste" className="mx-0 w-auto justify-start"><PaginationContent>
        <PaginationItem><Button variant="outline" size="icon" aria-label="Vorherige Seite" disabled={loading || page <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}><ChevronLeftIcon /></Button></PaginationItem>
        <PaginationItem><span className="px-3 text-sm tabular-nums">Seite {data.page} von {pages}</span></PaginationItem>
        <PaginationItem><Button variant="outline" size="icon" aria-label="Nächste Seite" disabled={loading || page >= pages} onClick={() => setPage((value) => value + 1)}><ChevronRightIcon /></Button></PaginationItem>
      </PaginationContent></Pagination>
    </div>}
  </div>
}

/** Wird vom Drawer genutzt, um nach dem Speichern die Liste zu aktualisieren. */
export function useTransactionDetail(bankId: string, owner: BookkeepingOwner) {
  const [revision, setRevision] = useState(0)
  const { data, error, loading, refreshing } = useResourceQuery(transactionQuery(owner, bankId), bookkeepingError, { revision })
  return { data, error, loading, refreshing, refresh: useCallback(() => setRevision((value) => value + 1), []) }
}
