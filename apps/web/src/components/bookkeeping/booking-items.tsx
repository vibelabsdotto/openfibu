"use client"

import { CircleAlertIcon, InfoIcon } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Item, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from "@/components/ui/item"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { TaxCaseSummary } from "@/components/taxes/tax-details"
import { bookkeepingIssue, type BookkeepingAccount, type BookkeepingOwner, type JournalRow, type RelatedIssue } from "@/lib/bookkeeping-api"
import { bookingText } from "@/lib/booking-labels"
import { exactMoney } from "@/lib/cents"
import { formatDate, formatMinor } from "@/lib/format"
import type { TaxCaseCatalog } from "@/lib/tax-model"
import { bookingRole } from "./booking-role"
import { RelatedLink } from "./related-hints"

type Issue = { id: string; code: string; message?: string; related?: RelatedIssue["related"] }
export const bookingName = (item: Pick<JournalRow, "document_number" | "booking_date"> | undefined, fallback: string) => item ? `${item.document_number || "Ohne Belegnummer"} vom ${formatDate(item.booking_date)}` : fallback
/** Date, then document number, then ID: a stable order for previews. */
export const sortBookings = (items: JournalRow[]) => [...items].sort((a, b) => a.booking_date.localeCompare(b.booking_date) || (a.document_number || "").localeCompare(b.document_number || "", "de", { numeric: true }) || a.id.localeCompare(b.id))

function Account({ account }: { account: BookkeepingAccount | null }) {
  return account ? <span className="flex flex-col"><span className="tabular-nums">{account.number}</span><span className="text-xs text-muted-foreground">{account.name}</span></span> : <span className="text-muted-foreground">Nicht angegeben</span>
}

/** Compact, read-only list of the exact entries a period lock will write, sorted by date. */
export function BookingItemsTable({ items, issues = [], catalog, label, onOpen }: { items: JournalRow[]; issues?: Issue[]; catalog?: TaxCaseCatalog | null; label: string; onOpen?: (id: string, opener: HTMLElement) => void }) {
  const flagged = new Set(issues.map((issue) => issue.id))
  return <div className="min-w-0 shrink-0 overflow-x-auto rounded-xl border">
    <Table aria-label={label}>
      <TableHeader><TableRow><TableHead>Beleg</TableHead><TableHead className="hidden sm:table-cell">Datum</TableHead><TableHead className="hidden sm:table-cell">Soll</TableHead><TableHead className="hidden sm:table-cell">Haben</TableHead><TableHead className="text-right">Betrag</TableHead></TableRow></TableHeader>
      <TableBody>{sortBookings(items).map((item) => {
        const role = bookingRole(item)
        return <TableRow key={item.id} className="[&>td]:align-top">
          <TableCell className="whitespace-normal">
            <div className="flex min-w-0 max-w-72 flex-col items-start gap-1">
              <span className="flex flex-wrap items-center gap-1.5 font-medium">{onOpen ? <Button variant="link" className="h-auto max-w-full justify-start whitespace-normal p-0 text-left" onClick={(event) => onOpen(item.id, event.currentTarget)}>{item.document_number || "Ohne Belegnummer"}</Button> : item.document_number || "Ohne Belegnummer"}{flagged.has(item.id) && <Badge variant="outline">Hinweis</Badge>}</span>
              <span className="line-clamp-2 text-xs text-muted-foreground">{bookingText(item.notes) || "Ohne Buchungstext"}</span>
              <span className="text-xs text-muted-foreground tabular-nums sm:hidden">{formatDate(item.booking_date)}</span>
              {item.tax_date && item.tax_date !== item.booking_date && <span className="text-xs text-muted-foreground tabular-nums">Steuerdatum {formatDate(item.tax_date)}</span>}
              {catalog !== undefined && (role ? <span className="text-xs text-muted-foreground">{role}</span> : <TaxCaseSummary value={item} catalog={catalog} />)}
            </div>
          </TableCell>
          <TableCell className="hidden tabular-nums sm:table-cell">{formatDate(item.booking_date)}</TableCell>
          <TableCell className="hidden whitespace-normal sm:table-cell"><Account account={item.debit_account} /></TableCell>
          <TableCell className="hidden whitespace-normal sm:table-cell"><Account account={item.credit_account} /></TableCell>
          <TableCell className="text-right"><span className="flex flex-col items-end tabular-nums">{exactMoney(item.amount, item.currency)}{item.tax_amount !== 0 && <span className="text-xs text-muted-foreground">Steuer {formatMinor(item.tax_amount, item.currency)}</span>}</span></TableCell>
        </TableRow>
      })}</TableBody>
    </Table>
  </div>
}

/** Blocking issues first, then warnings; each names the entry instead of its raw ID. */
export function BookingIssues({ blocking, warnings, items, fallback, owner, onSaved }: { blocking: Issue[]; warnings: Issue[]; items: JournalRow[]; fallback: string; owner: BookkeepingOwner; onSaved?: () => void }) {
  if (!blocking.length && !warnings.length) return null
  const entry = (issue: Issue, index: number, block: boolean) => {
    const item = items.find((candidate) => candidate.id === issue.id)
    return <Item key={`${block ? "b" : "w"}:${issue.id}:${issue.code}:${index}`} variant="outline" size="sm" className={block ? "border-destructive/40" : undefined}>
      <ItemMedia variant="icon" className={block ? "text-destructive" : "text-muted-foreground"}>{block ? <CircleAlertIcon /> : <InfoIcon />}</ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="line-clamp-none">{bookingName(item, fallback)}</ItemTitle>
        <ItemDescription className="line-clamp-none">{bookkeepingIssue(issue.code, issue.message)}</ItemDescription>
        {issue.related && <RelatedLink owner={owner} related={issue.related} onSaved={onSaved} />}
      </ItemContent>
    </Item>
  }
  return <div className="flex min-w-0 shrink-0 flex-col gap-3">
    {blocking.length > 0 && <section className="flex flex-col gap-2" aria-label="Blocker"><h3 className="text-sm font-medium text-destructive">{blocking.length === 1 ? "1 Blocker muss vorher geklärt werden" : `${blocking.length} Blocker müssen vorher geklärt werden`}</h3><ItemGroup className="gap-2">{blocking.map((issue, index) => entry(issue, index, true))}</ItemGroup></section>}
    {warnings.length > 0 && <section className="flex flex-col gap-2" aria-label="Hinweise"><h3 className="text-sm font-medium">{warnings.length === 1 ? "1 Hinweis" : `${warnings.length} Hinweise`}</h3><ItemGroup className="gap-2">{warnings.map((issue, index) => entry(issue, index, false))}</ItemGroup></section>}
  </div>
}
