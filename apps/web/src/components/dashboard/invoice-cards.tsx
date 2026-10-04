"use client"

import { useState } from "react"
import { ArrowDownIcon, ChevronDownIcon, ChevronUpIcon } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Separator } from "@/components/ui/separator"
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
  const [expanded, setExpanded] = useState(false)
  return (
    <Card id="outstanding" className="min-w-0 [--card-spacing:--spacing(6)]">
      <CardHeader>
        <CardTitle>
          <h2>Ausstehende Rechnungen</h2>
        </CardTitle>
        <CardDescription>
          Aktueller Stand, unabhängig vom Rechnungsjahr
        </CardDescription>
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
                    erbrachte Monatsleistungen, keine realisierten Forderungen.
                  </p>
                )}
                {open.length === 0 && (
                  <p className="text-sm text-muted-foreground">
                    Es stehen keine Rechnungszahlungen aus.
                  </p>
                )}
                {expanded && (
                  <>
                    <Separator />
                    <ul className="flex flex-col gap-4">
                      {[...open]
                        .sort((a, b) =>
                          (a.due_date || "9999").localeCompare(
                            b.due_date || "9999",
                          ),
                        )
                        .map((invoice) => (
                          <li
                            key={invoice.id}
                            className="flex flex-wrap items-start justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <a
                                href={`/invoices?tab=invoices&invoice_id=${encodeURIComponent(invoice.id)}`}
                                className="font-medium text-primary underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                                aria-label={`Rechnung ${invoice.number} ansehen`}
                              >
                                {invoice.number}
                              </a>
                              <p className="max-w-64 truncate text-xs text-muted-foreground">
                                {invoice.buyer_name || "Ohne Kontakt"}
                              </p>
                              <p className="text-xs text-muted-foreground">
                                {invoice.due_date
                                  ? `Fällig am ${shortDate(invoice.due_date)}`
                                  : "Ohne Fälligkeitsdatum"}
                              </p>
                            </div>
                            <p className="tabular-nums">
                              {money(invoice.remaining)}
                            </p>
                          </li>
                        ))}
                    </ul>
                  </>
                )}
              </div>
            )
          }}
        </ResourceContent>
      </CardContent>
      <CardFooter className="flex-wrap gap-2">
        <Button
          variant="ghost"
          size="sm"
          disabled={
            !resource.data?.some(
              (invoice) =>
                openStatuses.has(invoice.status) && invoice.remaining > 0,
            )
          }
          onClick={() => setExpanded(!expanded)}
          aria-expanded={expanded}
        >
          {expanded ? "Rechnungen ausblenden" : "Rechnungen anzeigen"}
          {expanded ? (
            <ChevronUpIcon data-icon="inline-end" />
          ) : (
            <ChevronDownIcon data-icon="inline-end" />
          )}
        </Button>
        <a
          href="/invoices"
          className="ml-auto text-sm font-medium text-primary underline-offset-4 hover:underline"
        >
          Zu den Rechnungen
        </a>
      </CardFooter>
    </Card>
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
        <CardDescription>Fakturierte Nettowerte · {year}</CardDescription>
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
              <NoData title="Noch keine Kundenstatistik">
                Finalisierte Rechnungen mit Kontakt erscheinen hier.
              </NoData>
            )
          }}
        </ResourceContent>
      </CardContent>
      <CardFooter>
        <p className="text-xs text-muted-foreground">
          Nach Rechnungsdatum, ohne Entwürfe, Stornos und Monatsleistungen. Kein
          Zahlungseingang.
        </p>
      </CardFooter>
    </Card>
  )
}

export function ProductRanking({ resource, retry, today }: InvoiceCardProps) {
  const year = today.slice(0, 4)
  return (
    <Card className="min-w-0 [--card-spacing:--spacing(6)]">
      <CardHeader>
        <CardTitle>
          <h2>Produkte & Dienstleistungen</h2>
        </CardTitle>
        <CardDescription>
          Höchste fakturierte Nettowerte · {year}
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
              <NoData title="Noch keine Produktstatistik">
                Finalisierte Rechnungspositionen mit Artikelzuordnung erscheinen
                hier.
              </NoData>
            )
          }}
        </ResourceContent>
      </CardContent>
      <CardFooter>
        <p className="flex items-start gap-2 text-xs text-muted-foreground">
          <ArrowDownIcon className="size-3.5 shrink-0" />
          Ohne freie Positionen und Monatsleistungen. Kein realisierter Umsatz.
        </p>
      </CardFooter>
    </Card>
  )
}
