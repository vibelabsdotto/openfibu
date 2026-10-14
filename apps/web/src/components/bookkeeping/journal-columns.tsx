"use client"

import { createContext, useContext } from "react"
import { createColumnHelper, rowPaginationFeature, tableFeatures } from "@tanstack/react-table"
import { ArrowDownIcon, ArrowUpIcon } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { BookkeepingRowMenu } from "./bookkeeping-row-menu"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { lifecycleLabels, originLabels, type BookkeepingOwner, type JournalRow } from "@/lib/bookkeeping-api"
import { formatDate, formatMoney } from "@/lib/invoices"
import { TaxCaseSummary } from "@/components/taxes/tax-details"
import type { TaxCaseCatalog } from "@/lib/tax-model"

export const journalFeatures = tableFeatures({ rowPaginationFeature, columnMeta: {} as { className?: string } })
const helper = createColumnHelper<typeof journalFeatures, JournalRow>()
export type JournalSort = "booking_date" | "document_number" | "amount"
type Actions = { onOpen: (id: string, opener: HTMLElement) => void; owner?: BookkeepingOwner; onRemoved?: () => void }
type JournalControls = { sort: JournalSort; direction: "asc" | "desc"; onSort: (sort: JournalSort) => void }
export const JournalTableContext = createContext<JournalControls | null>(null)
export const JournalTaxCatalogContext = createContext<TaxCaseCatalog | null>(null)
function RowTaxCase({ row }: { row: JournalRow }) {
  const catalog = useContext(JournalTaxCatalogContext)
  return <TaxCaseSummary value={row} catalog={catalog} />
}
function useControls() { const value = useContext(JournalTableContext); if (!value) throw new Error("Journal controls missing"); return value }
function SortHeader({ id, label }: { id: JournalSort; label: string }) {
  const { sort, direction, onSort } = useControls()
  return <Button variant="ghost" size="sm" aria-label={`${label} ${sort === id && direction === "asc" ? "absteigend" : "aufsteigend"} sortieren`} onClick={() => onSort(id)}>{label}{sort === id && (direction === "asc" ? <ArrowUpIcon data-icon="inline-end" /> : <ArrowDownIcon data-icon="inline-end" />)}</Button>
}
function RowActions({ row, onOpen, owner, onRemoved }: { row: JournalRow } & Actions) {
  return <BookkeepingRowMenu label={row.document_number || "Buchung"}
    deletion={owner && onRemoved ? { resource: "bookings", owner, record: row, onDeleted: onRemoved } : undefined}
    blockedReason={row.lifecycle !== "draft" ? "Festgeschriebene und stornierte Buchungen bleiben erhalten. Eine Korrektur ist eine neue Buchung, keine Löschung." : undefined}>
    {(opener) => <>
      <DropdownMenuItem onClick={() => { const target = opener(); if (target) onOpen(row.id, target) }}>Buchung ansehen</DropdownMenuItem>
    </>}
  </BookkeepingRowMenu>
}
function AccountCell({ account }: { account: JournalRow["debit_account"] }) {
  if (!account) return <span className="text-muted-foreground">Nicht angegeben</span>
  return <span className="flex max-w-52 flex-col whitespace-normal"><span className="tabular-nums">{account.number}</span><span className="text-xs text-muted-foreground">{account.name}</span></span>
}
const wide = "hidden md:table-cell"
export function journalColumns({ onOpen, owner, onRemoved }: Actions) {
  const sortHeader = (id: JournalSort, label: string) => <SortHeader id={id} label={label} />
  return helper.columns([
    helper.accessor("booking_date", { header: () => sortHeader("booking_date", "Datum"), meta: { className: "hidden tabular-nums sm:table-cell" }, cell: ({ row }) => formatDate(row.original.booking_date) }),
    helper.accessor("document_number", { header: () => sortHeader("document_number", "Beleg"), cell: ({ row }) => <div className="flex max-w-72 min-w-0 flex-col items-start gap-1 sm:min-w-40">
      <span className="flex items-center gap-2 text-xs text-muted-foreground tabular-nums sm:hidden">{formatDate(row.original.booking_date)}<Badge variant={row.original.lifecycle === "draft" ? "outline" : "secondary"}>{lifecycleLabels[row.original.lifecycle]}</Badge></span>
      <Button data-journal-open variant="link" className="h-auto max-w-full justify-start whitespace-normal p-0 text-left" onClick={(event) => onOpen(row.id, event.currentTarget)}>{row.original.document_number || "Ohne Belegnummer"}</Button>
      <span className="line-clamp-2 max-w-full whitespace-normal text-xs text-muted-foreground">{row.original.notes || row.original.posting_kind}</span>
      {row.original.contact && <span className="max-w-full truncate text-xs text-muted-foreground">{row.original.contact.name}</span>}
    </div> }),
    helper.accessor("origin", { header: "Herkunft", meta: { className: wide }, cell: ({ row }) => originLabels[row.original.origin] ?? "Sonstige" }),
    helper.accessor("debit_account", { header: "Soll", meta: { className: wide }, cell: ({ row }) => <AccountCell account={row.original.debit_account} /> }),
    helper.accessor("credit_account", { header: "Haben", meta: { className: wide }, cell: ({ row }) => <AccountCell account={row.original.credit_account} /> }),
    helper.accessor("amount", { header: () => sortHeader("amount", "Betrag"), meta: { className: "text-right tabular-nums" }, cell: ({ row }) => formatMoney(row.original.amount, row.original.currency) }),
    helper.display({ id: "tax_case", header: "Steuerfall", meta: { className: wide }, cell: ({ row }) => <RowTaxCase row={row.original} /> }),
    helper.accessor("lifecycle", { header: "Status", meta: { className: "hidden sm:table-cell" }, cell: ({ row }) => <div className="flex flex-col items-start gap-1.5"><Badge variant={row.original.lifecycle === "draft" ? "outline" : "secondary"}>{lifecycleLabels[row.original.lifecycle]}</Badge>{row.original.archived && <Badge variant="outline">Archiviert</Badge>}</div> }),
    helper.display({ id: "actions", header: () => <span className="sr-only">Aktionen</span>, cell: ({ row }) => <RowActions row={row.original} onOpen={onOpen} owner={owner} onRemoved={onRemoved} /> }),
  ])
}
