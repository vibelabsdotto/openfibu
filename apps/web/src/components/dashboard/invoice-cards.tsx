"use client"

import Link from "next/link"
import { ChevronDownIcon } from "lucide-react"
import { cn } from "cn"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@/components/ui/item"
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart"
import { Pie, PieChart } from "recharts"
import { NoData, ResourceContent } from "./dashboard-parts"
import { money, shortDate, sumMoney } from "./dashboard-format"
import {
  issuedStatuses,
  openStatuses,
  type InvoiceSummary,
} from "./invoice-summary"
import type { DashboardResource } from "./use-dashboard-resource"

export type InvoiceCardProps = {
  resource: DashboardResource<InvoiceSummary[]>
  retry: () => void
  today: string
}

export function OutstandingInvoices({
  resource,
  retry,
  today,
}: InvoiceCardProps) {
  const hasOpen = !!resource.data?.some(
    (invoice) => openStatuses.has(invoice.status) && invoice.remaining > 0,
  )
  return (
    <Collapsible
      render={
        <Card
          id="outstanding"
          className="min-w-0 [--card-spacing:--spacing(6)]"
        />
      }
    >
      <CardHeader>
        <CardTitle>
          <h2>Ausstehende Rechnungen</h2>
        </CardTitle>
        <CardDescription>Offene Beträge über alle Rechnungsjahre</CardDescription>
      </CardHeader>
      <CardContent className="flex-1">
        <ResourceContent resource={resource} retry={retry}>
          {(invoices) => {
            const open = invoices.filter(
              (invoice) =>
                openStatuses.has(invoice.status) && invoice.remaining > 0,
            )
            const overdue = (invoice: InvoiceSummary) =>
              !!invoice.due_date && invoice.due_date < today
            const groups = [
              {
                label: "Überfällig",
                invoices: open.filter(overdue),
                overdue: true,
              },
              {
                label: "Offen",
                invoices: open.filter(
                  (invoice) => !overdue(invoice) && invoice.paid_sum <= 0,
                ),
                overdue: false,
              },
              {
                label: "Teilbezahlt",
                invoices: open.filter(
                  (invoice) => !overdue(invoice) && invoice.paid_sum > 0,
                ),
                overdue: false,
              },
            ]
            const requests = sumMoney(
              open
                .filter((invoice) => invoice.monthly_service)
                .map((invoice) => invoice.payment_request_remaining),
            )
            return (
              <div className="flex flex-col gap-5">
                <div>
                  <p className="text-sm text-muted-foreground">
                    Ausstehender Betrag
                  </p>
                  <p className="mt-1 text-3xl font-semibold tracking-tight tabular-nums">
                    {money(sumMoney(open.map((invoice) => invoice.remaining)))}
                  </p>
                </div>
                <dl className="flex flex-col gap-4">
                  {groups.map((group) => (
                    <div key={group.label} className="flex items-center gap-2">
                      <Badge
                        variant={
                          group.overdue && group.invoices.length
                            ? "destructive"
                            : "secondary"
                        }
                      >
                        {group.invoices.length}
                      </Badge>
                      <dt className="text-sm">{group.label}</dt>
                      <dd className="ml-auto font-medium tabular-nums">
                        {money(
                          sumMoney(
                            group.invoices.map((invoice) => invoice.remaining),
                          ),
                        )}
                      </dd>
                    </div>
                  ))}
                </dl>
                {requests > 0 && (
                  <p className="text-xs text-muted-foreground">
                    Davon {money(requests)} Zahlungsanforderungen für noch nicht
                    erbrachte Monatsleistungen, also noch keine Forderungen.
                  </p>
                )}
                {open.length === 0 && (
                  <p className="text-sm text-muted-foreground">
                    Keine offenen Rechnungen.
                  </p>
                )}
                <CollapsibleContent>
                  <ItemGroup className="border-t pt-4">
                    {[...open]
                      .sort((a, b) =>
                        (a.due_date || "9999").localeCompare(
                          b.due_date || "9999",
                        ),
                      )
                      .map((invoice) => (
                        <Item
                          key={invoice.id}
                          size="xs"
                          className="-mx-2.5 w-auto"
                          render={
                            <Link
                              href={`/invoices?tab=invoices&invoice_id=${encodeURIComponent(invoice.id)}`}
                              aria-label={`Rechnung ${invoice.number} öffnen`}
                            />
                          }
                        >
                          <ItemContent className="min-w-0">
                            <ItemTitle>{invoice.number}</ItemTitle>
                            <ItemDescription className="truncate">
                              {invoice.buyer_name || "Ohne Kontakt"},{" "}
                              {!invoice.due_date
                                ? "ohne Fälligkeit"
                                : overdue(invoice)
                                  ? `überfällig seit ${shortDate(invoice.due_date)}`
                                  : `fällig am ${shortDate(invoice.due_date)}`}
                            </ItemDescription>
                          </ItemContent>
                          <ItemActions className="tabular-nums">
                            {money(invoice.remaining)}
                          </ItemActions>
                        </Item>
                      ))}
                  </ItemGroup>
                </CollapsibleContent>
              </div>
            )
          }}
        </ResourceContent>
      </CardContent>
      <CardFooter className="flex-wrap justify-between gap-2">
        <CollapsibleTrigger
          disabled={!hasOpen}
          render={<Button variant="ghost" size="sm" className="group/trigger" />}
        >
          <span className="group-data-[panel-open]/trigger:hidden">Offene Rechnungen anzeigen</span>
          <span className="hidden group-data-[panel-open]/trigger:inline">Liste ausblenden</span>
          <ChevronDownIcon
            data-icon="inline-end"
            className="transition-transform group-data-[panel-open]/trigger:rotate-180"
          />
        </CollapsibleTrigger>
        <Link
          href="/invoices"
          className={cn(buttonVariants({ variant: "link", size: "sm" }))}
        >
          Alle Rechnungen
        </Link>
      </CardFooter>
    </Collapsible>
  )
}

export type RankedValue = { id: string; name: string; amount: number }
const fills = [
  "var(--chart-5)",
  "var(--chart-4)",
  "var(--chart-3)",
  "var(--chart-2)",
  "var(--chart-1)",
]

export function Ranking({ rows }: { rows: RankedValue[] }) {
  const data = rows.map((row, index) => ({ ...row, fill: fills[index] }))
  return (
    <div className="flex flex-col items-center gap-5 sm:flex-row">
      <ChartContainer
        config={{ amount: { label: "Nettowert" } }}
        className="size-40 shrink-0"
        aria-label="Verteilung der fünf größten Nettowerte"
      >
        <PieChart accessibilityLayer>
          <ChartTooltip
            content={
              <ChartTooltipContent
                hideLabel
                formatter={(value, _name, item) => (
                  <div className="flex max-w-64 items-center gap-3">
                    <span className="truncate">
                      {String(item.payload.name)}
                    </span>
                    <span className="font-medium tabular-nums">
                      {money(Number(value))}
                    </span>
                  </div>
                )}
              />
            }
          />
          <Pie
            data={data}
            dataKey="amount"
            nameKey="name"
            innerRadius={50}
            outerRadius={72}
            paddingAngle={2}
            stroke="var(--card)"
            isAnimationActive={false}
          />
        </PieChart>
      </ChartContainer>
      <ol className="flex w-full min-w-0 flex-col gap-4">
        {rows.map((row, index) => (
          <li key={row.id} className="flex min-w-0 items-start gap-2">
            <span
              aria-hidden="true"
              className="mt-1.5 size-2 shrink-0 rounded-full"
              style={{ backgroundColor: fills[index] }}
            />
            <div className="min-w-0 flex-1">
              <p className="truncate" title={row.name}>
                {row.name}
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                {money(row.amount)}
              </p>
            </div>
          </li>
        ))}
      </ol>
    </div>
  )
}

function rankedInvoices(invoices: InvoiceSummary[], year: string) {
  return invoices.filter(
    (invoice) =>
      issuedStatuses.has(invoice.status) &&
      !invoice.monthly_service &&
      invoice.issue_date?.startsWith(`${year}-`),
  )
}

export function CustomerRanking({ resource, retry, today }: InvoiceCardProps) {
  const year = today.slice(0, 4)
  return (
    <Card className="min-w-0 [--card-spacing:--spacing(6)]">
      <CardHeader>
        <CardTitle>
          <h2>Top 5 Kunden</h2>
        </CardTitle>
        <CardDescription>
          Netto nach Rechnungsdatum {year}, ohne Entwürfe, Stornos und
          Monatsleistungen
        </CardDescription>
      </CardHeader>
      <CardContent className="flex-1">
        <ResourceContent resource={resource} retry={retry}>
          {(invoices) => {
            const groups = new Map<string, RankedValue>()
            for (const invoice of rankedInvoices(invoices, year)) {
              if (!invoice.contact_id) continue
              const entry = groups.get(invoice.contact_id) || {
                id: invoice.contact_id,
                name: invoice.buyer_name || "Ohne Namen",
                amount: 0,
              }
              entry.amount = sumMoney([entry.amount, invoice.net_total])
              groups.set(entry.id, entry)
            }
            const rows = [...groups.values()]
              .filter((row) => row.amount > 0)
              .sort(
                (a, b) => b.amount - a.amount || a.name.localeCompare(b.name),
              )
              .slice(0, 5)
            return rows.length ? (
              <Ranking rows={rows} />
            ) : (
              <NoData title="Noch keine Kunden abgerechnet">
                Sobald du {year} Rechnungen an Kontakte finalisierst, stehen
                hier die fünf größten.
              </NoData>
            )
          }}
        </ResourceContent>
      </CardContent>
    </Card>
  )
}

export function ProductRanking({ resource, retry, today }: InvoiceCardProps) {
  const year = today.slice(0, 4)
  return (
    <Card className="min-w-0 [--card-spacing:--spacing(6)]">
      <CardHeader>
        <CardTitle>
          <h2>Top 5 Artikel</h2>
        </CardTitle>
        <CardDescription>
          Netto nach Rechnungsdatum {year}, nur Positionen mit Artikel, ohne
          Monatsleistungen
        </CardDescription>
      </CardHeader>
      <CardContent className="flex-1">
        <ResourceContent resource={resource} retry={retry}>
          {(invoices) => {
            const groups = new Map<string, RankedValue>()
            for (const invoice of rankedInvoices(invoices, year)) {
              for (const item of invoice.items) {
                if (!item.article_id) continue
                const entry = groups.get(item.article_id) || {
                  id: item.article_id,
                  name: item.description,
                  amount: 0,
                }
                entry.amount = sumMoney([entry.amount, item.line_net])
                groups.set(entry.id, entry)
              }
            }
            const rows = [...groups.values()]
              .filter((row) => row.amount > 0)
              .sort(
                (a, b) => b.amount - a.amount || a.name.localeCompare(b.name),
              )
              .slice(0, 5)
            return rows.length ? (
              <ol className="flex flex-col gap-5">
                {rows.map((row, index) => (
                  <li key={row.id} className="flex items-center gap-3">
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {index + 1}
                    </span>
                    <span className="min-w-0 flex-1 truncate" title={row.name}>
                      {row.name}
                    </span>
                    <span className="font-medium tabular-nums">
                      {money(row.amount)}
                    </span>
                  </li>
                ))}
              </ol>
            ) : (
              <NoData title="Noch keine Artikel abgerechnet">
                Verwende Artikel in deinen Rechnungspositionen, dann stehen
                hier die fünf mit dem höchsten Nettowert.
              </NoData>
            )
          }}
        </ResourceContent>
      </CardContent>
    </Card>
  )
}
