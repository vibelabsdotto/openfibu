"use client"

import { createContext, useContext, useRef } from "react"
import { createColumnHelper, rowPaginationFeature, tableFeatures } from "@tanstack/react-table"
import { ArrowDownIcon, ArrowUpIcon, MoreHorizontalIcon } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { accountText, lifecycleLabels, originLabels, type JournalRow } from "@/lib/bookkeeping-api"
import { formatDate, formatMoney } from "@/lib/invoices"
import { TaxCaseSummary } from "@/components/taxes/tax-details"
import type { TaxCaseCatalog } from "@/lib/tax-model"

export const journalFeatures = tableFeatures({ rowPaginationFeature, columnMeta: {} as { className?: string } })
const helper = createColumnHelper<typeof journalFeatures, JournalRow>()
export type JournalSort = "booking_date" | "document_number" | "amount"
type Actions = { onOpen: (id: string, opener: HTMLElement) => void; onPost: (ids: string[], opener: HTMLElement) => void }
type JournalControls = { selected: string[]; pageIds: string[]; toggle: (id: string, checked: boolean) => void; selectPage: (checked: boolean) => void; sort: JournalSort; direction: "asc" | "desc"; onSort: (sort: JournalSort) => void }
export const JournalTableContext = createContext<JournalControls | null>(null)
export const JournalTaxCatalogContext = createContext<TaxCaseCatalog | null>(null)
function RowTaxCase({ row }: { row: JournalRow }) {
  const catalog = useContext(JournalTaxCatalogContext)
  return <TaxCaseSummary value={row} catalog={catalog} />
}
function useControls() { const value = useContext(JournalTableContext); if (!value) throw new Error("Journal controls missing"); return value }
function PageCheckbox() {
  const { pageIds, selected, selectPage } = useControls()
  return <Checkbox aria-label="Alle Entwürfe dieser Seite auswählen" checked={pageIds.length > 0 && pageIds.every((id) => selected.includes(id))} indeterminate={selected.length > 0 && !pageIds.every((id) => selected.includes(id))} disabled={!pageIds.length} onCheckedChange={selectPage} />
}
function RowCheckbox({ row }: { row: JournalRow }) {
  const { selected, toggle } = useControls()
  return <Checkbox aria-label={`${row.document_number || "Buchung"} vom ${formatDate(row.booking_date)} auswählen`} checked={selected.includes(row.id)} disabled={row.lifecycle !== "draft"} onCheckedChange={(checked) => toggle(row.id, checked)} />
}
function SortHeader({ id, label }: { id: JournalSort; label: string }) {
  const { sort, direction, onSort } = useControls()
  return <Button variant="ghost" size="sm" aria-label={`${label} ${sort === id && direction === "asc" ? "absteigend" : "aufsteigend"} sortieren`} onClick={() => onSort(id)}>{label}{sort === id && (direction === "asc" ? <ArrowUpIcon data-icon="inline-end" /> : <ArrowDownIcon data-icon="inline-end" />)}</Button>
}
function RowActions({ row, onOpen, onPost }: { row: JournalRow } & Actions) {
  const trigger = useRef<HTMLButtonElement>(null)
  return <DropdownMenu><DropdownMenuTrigger ref={trigger} render={<Button variant="ghost" size="icon-sm" aria-label={`Aktionen für ${row.document_number || "Buchung"}`} />}><MoreHorizontalIcon /></DropdownMenuTrigger><DropdownMenuContent align="end"><DropdownMenuGroup><DropdownMenuItem onClick={() => { if (trigger.current) onOpen(row.id, trigger.current) }}>Buchung ansehen</DropdownMenuItem>{row.lifecycle === "draft" && <DropdownMenuItem onClick={() => { if (trigger.current) onPost([row.id], trigger.current) }}>Festschreibung prüfen</DropdownMenuItem>}</DropdownMenuGroup></DropdownMenuContent></DropdownMenu>
}
export function journalColumns({ onOpen, onPost }: Actions) {
  const sortHeader = (id: JournalSort, label: string) => <SortHeader id={id} label={label} />
  return helper.columns([
    helper.display({ id: "selection", header: () => <PageCheckbox />, meta: { className: "w-10" }, cell: ({ row }) => <RowCheckbox row={row.original} /> }),
    helper.accessor("booking_date", { header: () => sortHeader("booking_date", "Datum"), cell: ({ row }) => formatDate(row.original.booking_date) }),
    helper.accessor("document_number", { header: () => sortHeader("document_number", "Beleg / Buchung"), cell: ({ row }) => <div className="flex max-w-72 min-w-48 flex-col items-start gap-1.5"><Button data-journal-open variant="link" className="h-auto max-w-full justify-start whitespace-normal p-0 text-left" onClick={(event) => onOpen(row.id, event.currentTarget)}>{row.original.document_number || "Ohne Belegnummer"}</Button><span className="line-clamp-2 max-w-full whitespace-normal text-xs text-muted-foreground">{row.original.notes || row.original.posting_kind}</span>{row.original.contact && <span className="max-w-full truncate text-xs text-muted-foreground">{row.original.contact.name}</span>}</div> }),
    helper.accessor("origin", { header: "Herkunft", cell: ({ row }) => originLabels[row.original.origin] ?? "Sonstige" }),
    helper.accessor("debit_account", { header: "Soll", cell: ({ row }) => <span className="block max-w-52 whitespace-normal">{accountText(row.original.debit_account)}</span> }),
    helper.accessor("credit_account", { header: "Haben", cell: ({ row }) => <span className="block max-w-52 whitespace-normal">{accountText(row.original.credit_account)}</span> }),
    helper.accessor("amount", { header: () => sortHeader("amount", "Betrag"), meta: { className: "text-right tabular-nums" }, cell: ({ row }) => formatMoney(row.original.amount, row.original.currency) }),
    helper.display({ id: "tax_case", header: "Steuerfall", cell: ({ row }) => <RowTaxCase row={row.original} /> }),
    helper.accessor("lifecycle", { header: "Status", cell: ({ row }) => <Badge variant={row.original.lifecycle === "draft" ? "outline" : "secondary"}>{lifecycleLabels[row.original.lifecycle]}</Badge> }),
    helper.display({ id: "actions", header: () => <span className="sr-only">Aktionen</span>, cell: ({ row }) => <RowActions row={row.original} onOpen={onOpen} onPost={onPost} /> }),
  ])
}
