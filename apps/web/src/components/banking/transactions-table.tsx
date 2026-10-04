"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { ArrowDownIcon, ArrowUpIcon, ArrowUpDownIcon, ChevronLeftIcon, ChevronRightIcon, ListFilterIcon, RefreshCwIcon, SearchIcon, XIcon } from "lucide-react"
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
import {
  allocationLabels, validBankDetail, validBankList,
  type BankAccountOption, type BankTransactionDetail, type BankTransactionList,
} from "@/lib/bank-transactions"
import { bankingError, transactionsRequest } from "@/lib/banking-api"
import { bankingAllocationLabel, bankingJournalLabels } from "@/lib/banking-display"
import { formatDate, formatMoney } from "@/lib/invoices"
import { BookkeepingSelect } from "@/components/bookkeeping/bookkeeping-shared"
import { bookkeepingError, bookkeepingRequest, type BookkeepingOwner } from "@/lib/bookkeeping-api"

import { BankingRowMenu } from "./banking-row-menu"
import { hasPendingInvoiceAssignment } from "./invoice-assign-form"
import { hasPendingBankCommand } from "./transaction-commands"

const pageSize = 25
const initialFilters = {
  search: "", bankAccount: "all", from: "", to: "",
  allocation: "all", journal: "all", documents: "all", archive: "active",
}

function formatAmount(row: { amount: number; currency: string }) {
  return formatMoney(row.amount, row.currency)
}

/** Signierter Betrag mit Richtung: Abfluss negativ, Zufluss positiv. */
function amountClass(amount: number) {
  return amount < 0 ? "text-destructive" : undefined
}

export function TransactionsTable({ today, owner, onOpenDetail, revision: externalRevision = 0 }: {
  today: string
  owner?: BookkeepingOwner
  onOpenDetail: (id: string, opener: HTMLElement) => void
  revision?: number
}) {
  const [filters, setFilters] = useState(initialFilters)
  const [page, setPage] = useState(1)
  const [sorting, setSorting] = useState<{ column: "booking_date" | "amount"; direction: "asc" | "desc" }>({ column: "booking_date", direction: "desc" })
  const [expanded, setExpanded] = useState(false)
  const [revision, setRevision] = useState(0)
  const [accounts, setAccounts] = useState<BankAccountOption[] | null>(null)
  const [result, setResult] = useState<{ key: object; data: BankTransactionList | null; error: string | null } | null>(null)
  const key = useMemo(
    () => ({ filters, page, sorting, revision, externalRevision, owner }),
    [filters, page, sorting, revision, externalRevision, owner],
  )
  const invalidDates = !!filters.from && !!filters.to && filters.from > filters.to
  const query = useMemo(() => {
    const params = new URLSearchParams({ page: String(page), limit: String(pageSize) })
    params.set("sort", sorting.column)
    params.set("direction", sorting.direction)
    params.set("archived", String(filters.archive === "archived"))
    if (filters.search) params.set("search", filters.search)
    if (filters.bankAccount !== "all") params.set("bank_account", filters.bankAccount)
    if (filters.from) params.set("from", filters.from)
    if (filters.to) params.set("to", filters.to)
    if (filters.allocation !== "all") params.set("allocation", filters.allocation)
    if (filters.journal !== "all") params.set("journal", filters.journal)
    if (filters.documents !== "all") params.set("documents", filters.documents)
    return `/v1/bookings/bank-transactions?${params}`
  }, [filters, page, sorting])

  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])
    void (owner ? bookkeepingRequest<unknown>(owner, "/v1/bank-accounts", signal) : transactionsRequest<unknown>("/v1/bank-accounts", { signal })).then((value) => {
      if (!controller.signal.aborted && Array.isArray(value)) setAccounts(value as BankAccountOption[])
    }).catch(() => { /* Die Kontenauswahl ist optional; die Liste bleibt nutzbar. */ })
    return () => controller.abort()
  }, [revision, owner])

  useEffect(() => {
    if (invalidDates) return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])
    // Der Aufruf steht in der Kette, damit auch ein synchroner Guard-Fehler
    // den Ladezustand nicht dauerhaft blockiert.
    void Promise.resolve()
      .then(() => owner ? bookkeepingRequest<unknown>(owner, query, signal) : transactionsRequest<unknown>(query, { signal }))
      .then((value) => {
        if (controller.signal.aborted) return
        if (!validBankList(value) || value.items.some((row) => !!row.archived !== (filters.archive === "archived"))) throw new Error("Die Umsatzliste konnte nicht bestätigt werden.")
        setResult({ key, data: value, error: null })
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setResult({ key, data: null, error: owner ? bookkeepingError(cause) : bankingError(cause) })
      })
    return () => controller.abort()
  }, [query, key, revision, invalidDates, externalRevision, filters.archive, owner])

  const current = result?.key === key ? result : null
  const loading = !invalidDates && !current
  const data = current?.data ?? null
  const rows = data?.items ?? []
  const pages = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : 1
  const hasFilters = Object.values(filters).some((value, index) => value !== Object.values(initialFilters)[index])

  function filter(next: Partial<typeof filters>) {
    setFilters((value) => ({ ...value, ...next }))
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

  return <div className="flex min-w-0 flex-col gap-4">
    <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
      <InputGroup className="min-w-0 sm:max-w-sm sm:flex-1">
        <InputGroupInput aria-label="Umsätze durchsuchen" placeholder="Gegenpartei, Zweck, Beleg …" value={filters.search} onChange={(event) => filter({ search: event.target.value })} />
        <InputGroupAddon><SearchIcon /></InputGroupAddon>
      </InputGroup>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <BookkeepingSelect label="Umsätze sortieren" value={`${sorting.column}:${sorting.direction}`} options={[
          { value: "booking_date:desc", label: "Datum: neueste zuerst" },
          { value: "booking_date:asc", label: "Datum: älteste zuerst" },
          { value: "amount:desc", label: "Betrag: absteigend" },
          { value: "amount:asc", label: "Betrag: aufsteigend" },
        ]} onChange={(value) => {
          const [column, direction] = value.split(":")
          if ((column === "booking_date" || column === "amount") && (direction === "asc" || direction === "desc")) {
            setSorting({ column, direction }); setPage(1)
          }
        }} />
        <BookkeepingSelect label="Umsatzansicht" value={filters.archive} options={[{ value: "active", label: "Aktive Umsätze" }, { value: "archived", label: "Zurückgezogene Umsätze" }]} onChange={(value) => filter({ archive: value })} />
        <BookkeepingSelect label="Bankkonto" value={filters.bankAccount} disabled={!accounts} options={[{ value: "all", label: accounts ? "Alle Konten" : "Konten werden geladen" }, ...(accounts ?? []).map((account) => ({ value: account.id, label: account.name || account.skr_account || account.id }))]} onChange={(value) => filter({ bankAccount: value })} />
        <Button variant="outline" aria-expanded={expanded} aria-controls="transaction-filters" onClick={() => setExpanded((value) => !value)}><ListFilterIcon data-icon="inline-start" />Filter</Button>
        <Button variant="outline" size="icon" aria-label="Umsätze aktualisieren" disabled={loading} onClick={() => setRevision((value) => value + 1)}><RefreshCwIcon /></Button>
        {hasFilters && <Button variant="ghost" size="icon" aria-label="Umsatzfilter zurücksetzen" onClick={reset}><XIcon /></Button>}
      </div>
    </div>
    {filters.archive === "archived" && <Alert><AlertTitle>Zurückgezogene Kontobewegungen</AlertTitle><AlertDescription>Nur lesbar. Bankimport-Nachweise bleiben erhalten. Beim Zurückziehen getrennte Buchungsentwürfe wurden nicht gelöscht und sind im Buchungsjournal erreichbar.</AlertDescription></Alert>}
    {expanded && <FieldGroup id="transaction-filters" className="grid gap-3 rounded-xl border p-4 sm:grid-cols-2 lg:grid-cols-3">
      <Field><FieldLabel htmlFor="transaction-from">Von</FieldLabel><Input id="transaction-from" type="date" value={filters.from} max={today} onChange={(event) => filter({ from: event.target.value })} /></Field>
      <Field><FieldLabel htmlFor="transaction-to">Bis</FieldLabel><Input id="transaction-to" type="date" value={filters.to} max={today} aria-invalid={invalidDates} onChange={(event) => filter({ to: event.target.value })} /></Field>
      <Field><FieldLabel>Journalzuordnung, ohne Steuerreservierung</FieldLabel><BookkeepingSelect label="Zuordnungsstatus" value={filters.allocation} options={[{ value: "all", label: "Alle Zuordnungen" }, ...Object.entries(allocationLabels).map(([value, label]) => ({ value, label }))]} onChange={(value) => filter({ allocation: value })} /></Field>
      <Field><FieldLabel>Journal und Nachweise</FieldLabel><BookkeepingSelect label="Journalstatus" value={filters.journal} options={[{ value: "all", label: "Alle Journalstatus" }, ...Object.entries(bankingJournalLabels).map(([value, label]) => ({ value, label }))]} onChange={(value) => filter({ journal: value })} /></Field>
      <Field><FieldLabel>Beleg am Umsatz, ohne Bankimport-Nachweise</FieldLabel><BookkeepingSelect label="Belegstatus" value={filters.documents} options={[{ value: "all", label: "Beleg egal" }, { value: "present", label: "Beleg vorhanden" }, { value: "missing", label: "Kein Beleg" }]} onChange={(value) => filter({ documents: value })} /></Field>
    </FieldGroup>}
    {current?.error ? (
      <Alert variant="destructive"><AlertTitle>Umsätze nicht bestätigt</AlertTitle><AlertDescription>{current.error}<Button variant="outline" className="w-fit" onClick={() => setRevision((value) => value + 1)}>Erneut laden</Button></AlertDescription></Alert>
    ) : invalidDates ? (
      <Alert variant="destructive"><AlertTitle>Zeitraum ungültig</AlertTitle><AlertDescription>Das Enddatum muss am oder nach dem Startdatum liegen.</AlertDescription></Alert>
    ) : loading && !data ? (
      <div role="status" aria-label="Umsätze werden geladen" className="flex flex-col gap-3 rounded-xl border p-4"><Skeleton className="h-8 w-2/3" /><Skeleton className="h-16 w-full" /><Skeleton className="h-16 w-full" /></div>
    ) : !rows.length ? (
      <Empty className="min-h-64 rounded-xl border bg-background"><EmptyHeader><EmptyMedia variant="icon"><SearchIcon /></EmptyMedia><EmptyTitle>{page > 1 ? "Keine Umsätze auf dieser Seite" : hasFilters ? "Keine Umsätze in dieser Auswahl" : "Noch keine Umsätze erfasst"}</EmptyTitle><EmptyDescription>{page > 1 ? "Die Liste hat sich geändert. Gehe zur ersten Seite zurück." : hasFilters ? "Suche oder Filter anpassen." : "Rufe Umsätze über die Importhistorie von deiner Bank ab. Vorschauen erzeugen noch keine erfassten Kontobewegungen."}</EmptyDescription></EmptyHeader>{page > 1 && <Button variant="outline" onClick={() => setPage(1)}>Erste Seite</Button>}</Empty>
    ) : (
      <div className="min-w-0 rounded-xl border bg-background">
          <Table className="table-fixed lg:min-w-[880px] xl:min-w-[1120px]" aria-label="Erfasste Umsätze" aria-busy={loading}>
            <TableHeader><TableRow>
              <TableHead className="pl-4">Umsatz</TableHead>
              <TableHead className="hidden w-28 xl:table-cell" aria-sort={sorting.column === "booking_date" ? sorting.direction === "asc" ? "ascending" : "descending" : undefined}>{sortHeader("booking_date", "Datum")}</TableHead>
              <TableHead className="w-32 pr-3 text-right" aria-sort={sorting.column === "amount" ? sorting.direction === "asc" ? "ascending" : "descending" : undefined}>{sortHeader("amount", "Betrag")}</TableHead>
              <TableHead className="hidden w-36 lg:table-cell">Konto</TableHead>
              <TableHead className="hidden w-40 md:table-cell">Belege</TableHead>
              <TableHead className="hidden w-36 lg:table-cell">Zuordnung</TableHead>
              <TableHead className="hidden w-36 xl:table-cell">Journal</TableHead>
              <TableHead className="w-12"><span className="sr-only">Aktionen</span></TableHead>
            </TableRow></TableHeader>
            <TableBody>{rows.map((row) => {
              const receipts = row.documents.filter((doc) => doc.kind !== "bank_source")
              return <TableRow key={row.id} data-transaction-id={row.id} className="cursor-pointer" onClick={(event) => {
              const target = event.target
              if (!(target instanceof Element)) return
              const control = target.closest('button, a, input, select, textarea, label, summary, [role], [tabindex], [contenteditable]:not([contenteditable="false"]), [data-no-row-open]')
              if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || !event.currentTarget.contains(target) || (control && event.currentTarget.contains(control)) || window.getSelection()?.toString()) return
              const opener = event.currentTarget.querySelector<HTMLButtonElement>("[data-transaction-open]")
              if (opener) onOpenDetail(row.id, opener)
            }}>
              <TableCell className="min-w-0 whitespace-normal py-4 pl-4">
                <div className="flex min-w-0 flex-col items-start gap-1.5">
                <Button variant="link" id={`transaction-open-${row.id}`} data-transaction-open className="h-auto max-w-full justify-start whitespace-normal p-0 text-left [overflow-wrap:anywhere]" aria-label={`${row.counterparty_name || "Kontobewegung"}, ${formatDate(row.booking_date)}, Details anzeigen`} onClick={(event) => onOpenDetail(row.id, event.currentTarget)}>{row.counterparty_name || "Ohne Gegenpartei"}</Button>
                {row.archived && <Badge variant="outline">Archiviert</Badge>}
                <span className="line-clamp-2 max-w-full text-xs text-muted-foreground [overflow-wrap:anywhere]" title={row.purpose || row.notes}>{row.purpose || row.notes || "Ohne Verwendungszweck"}</span>
                <span className="text-xs text-muted-foreground xl:hidden">{formatDate(row.booking_date)}</span>
                <span className="max-w-full truncate text-xs text-muted-foreground lg:hidden">{row.bank_account?.name || "Konto nicht zugeordnet"}</span>
                <div className="flex max-w-full flex-wrap gap-1 xl:hidden"><Badge variant="outline" className="h-auto max-w-full whitespace-normal lg:hidden">{bankingAllocationLabel(row)}</Badge><Badge variant="outline" className="h-auto max-w-full whitespace-normal">{bankingJournalLabels[row.journal_status]}</Badge></div>
                </div>
              </TableCell>
              <TableCell className="hidden xl:table-cell">{formatDate(row.booking_date)}</TableCell>
              <TableCell className={`whitespace-normal break-words pr-4 text-right tabular-nums ${amountClass(row.amount) ?? ""}`}>{formatAmount(row)}</TableCell>
              <TableCell className="hidden whitespace-normal break-words lg:table-cell">{row.bank_account?.name || "Nicht zugeordnet"}</TableCell>
              <TableCell className="hidden min-w-0 md:table-cell">{receipts[0] ? <Button variant="link" className="h-auto max-w-full justify-start gap-1 p-0 text-left" aria-label="Verknüpfte Belege anzeigen" onClick={(event) => onOpenDetail(row.id, event.currentTarget)}><span className="truncate">{receipts[0].number || receipts[0].filename}</span>{receipts.length > 1 && <span className="shrink-0" aria-hidden="true">…</span>}</Button> : <span className="text-xs text-muted-foreground">Kein Beleg</span>}</TableCell>
              <TableCell className="hidden whitespace-normal lg:table-cell"><Badge className="h-auto max-w-full whitespace-normal" variant={row.allocation_status === "complete" ? "secondary" : "outline"}>{bankingAllocationLabel(row)}</Badge></TableCell>
              <TableCell className="hidden whitespace-normal xl:table-cell"><Badge className="h-auto max-w-full whitespace-normal" variant={row.journal_status === "posted" ? "secondary" : "outline"}>{bankingJournalLabels[row.journal_status]}</Badge></TableCell>
              <TableCell>{owner ? <BankingRowMenu label={`${row.counterparty_name || "Kontobewegung"}, ${formatDate(row.booking_date)}`} onOpen={(opener) => onOpenDetail(row.id, opener)} removal={{
                resource: "bookings", owner, record: row, label: "Kontobewegung",
                description: "Die zulässige Kontobewegung wird aus dem aktiven Bestand entfernt. Der tatsächliche Geldfluss wird dadurch nicht rückgängig gemacht. Originalbelege und Nachweishistorie bleiben erhalten. Untergeordnete Vorgänge und geschützte Verwendungen sperren die Entfernung; Buchungen werden nicht mitgelöscht. Die API prüft die Freigabe erneut.",
                disabled: hasPendingInvoiceAssignment(owner, row.id) || hasPendingBankCommand("entry-assignment", owner, row.id) || hasPendingBankCommand("kontierung", owner, row.id),
                onRemoved: () => setRevision((value) => value + 1),
                finalFocus: () => document.getElementById("transactions-title") ?? document.getElementById("bookkeeping-title"),
              }} /> : <BankingRowMenu label="Kontobewegung" onOpen={(opener) => onOpenDetail(row.id, opener)} blockedReason="Die aktive Sitzung und der Mandant müssen vor einer Entfernung bestätigt werden." />}</TableCell>
            </TableRow>})}</TableBody>
          </Table>
      </div>
    )}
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
export function useTransactionDetail(bankId: string | null, owner: BookkeepingOwner) {
  const [result, setResult] = useState<{ key: object; data: BankTransactionDetail | null; error: string | null } | null>(null)
  const [revision, setRevision] = useState(0)
  const key = useMemo(() => ({ bankId, revision, owner }), [bankId, revision, owner])
  useEffect(() => {
    if (!bankId) return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])
    void bookkeepingRequest<unknown>(owner, `/v1/bookings/bank-transactions/${encodeURIComponent(bankId)}`, signal).then((value) => {
      if (controller.signal.aborted) return
      if (!validBankDetail(value, bankId)) throw new Error("Die Kontobewegung konnte nicht bestätigt werden.")
      setResult({ key, data: value, error: null })
    }).catch((cause) => {
      if (!controller.signal.aborted) setResult({ key, data: null, error: bookkeepingError(cause) })
    })
    return () => controller.abort()
  }, [bankId, key, revision, owner])
  const current = result?.key === key ? result : null
  return { data: current?.data ?? null, error: current?.error ?? null, loading: !!bankId && !current, refresh: useCallback(() => setRevision((value) => value + 1), []) }
}
