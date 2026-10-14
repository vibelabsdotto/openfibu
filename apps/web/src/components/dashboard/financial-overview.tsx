"use client"

import { useState } from "react"
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
  XAxis,
  YAxis,
} from "recharts"
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useDashboardResource } from "./use-dashboard-resource"
import { ResourceContent } from "./dashboard-parts"
import { money } from "./dashboard-format"

type FinancialReport = {
  year: number
  report_scope: "journal-pnl-eur" | "journal-pnl-preview-eur" | "bank-cashflow-eur"
  includes_drafts: boolean
  draft_count: number
  draft_issues: { booking_id: string; reason: string }[]
  transaction_count?: number
  skipped_foreign: number
  blocking_issues: { reason?: string }[]
  monthly: {
    year_month: string
    label: string
    income: number
    expense: number
  }[]
  totals: { income: number; expense: number; balance: number }
}

const views = [
  { label: "Zahlungen", value: "bank" },
  { label: "Gewinn und Verlust", value: "journal" },
] as const

export function FinancialOverview({
  currentYear,
  revision,
  retry,
}: {
  currentYear: number
  revision: number
  retry: () => void
}) {
  const [year, setYear] = useState(String(currentYear))
  const [basis, setBasis] = useState<"bank" | "journal">("bank")
  const bank = basis === "bank"
  const incomeLabel = bank ? "Einzahlungen" : "Erträge"
  const expenseLabel = bank ? "Auszahlungen" : "Aufwendungen"
  const chartConfig = {
    income: { label: incomeLabel, color: "var(--chart-4)" },
    expense: { label: expenseLabel, color: "var(--chart-1)" },
  } satisfies ChartConfig
  const years = Array.from({ length: 6 }, (_, index) => ({
    label: String(currentYear - index),
    value: String(currentYear - index),
  }))
  const resource = useDashboardResource<FinancialReport>(
    `/v1/dashboard?year=${year}&basis=${basis}&include_drafts=${!bank}`,
    revision,
  )

  return (
    <Card className="min-w-0 [--card-spacing:--spacing(6)]">
      <CardHeader>
        <CardTitle>
          <h2>Finanzverlauf</h2>
        </CardTitle>
        <CardDescription>
          {bank
            ? "Bankbewegungen in EUR, brutto nach Buchungsdatum. Einlagen und Umbuchungen zählen mit, das ist also kein Gewinn."
            : "Erträge und Aufwendungen aus dem Journal, netto und inklusive aktiver Buchungsentwürfe. Kein Jahresabschluss."}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        <div className="flex flex-wrap items-center gap-2">
          <ToggleGroup
            aria-label="Finanzansicht"
            variant="outline"
            value={[basis]}
            onValueChange={(value) => {
              const next = value[0]
              if (next === "bank" || next === "journal") setBasis(next)
            }}
          >
            {views.map((item) => (
              <ToggleGroupItem
                key={item.value}
                value={item.value}
                className="text-muted-foreground aria-pressed:text-foreground"
              >
                {item.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <Select
            items={years}
            value={year}
            onValueChange={(value) => {
              if (value) setYear(value)
            }}
          >
            <SelectTrigger aria-label="Jahr für Finanzverlauf">
              <SelectValue />
            </SelectTrigger>
            <SelectContent alignItemWithTrigger={false}>
              <SelectGroup>
                {years.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>
        <ResourceContent resource={resource} retry={retry}>
          {(data) => {
            // Never mislabel a response from an older API as another basis.
            if (
              data.report_scope !==
                (bank ? "bank-cashflow-eur" : "journal-pnl-preview-eur") ||
              (!bank && !data.includes_drafts)
            )
              return (
                <Alert variant="destructive">
                  <AlertDescription>
                    Der Server kennt diese Ansicht noch nicht. Lade die Seite
                    nach dem nächsten Update neu.
                  </AlertDescription>
                </Alert>
              )
            const chartData = data.monthly.map((month) => ({
              ...month,
              income: month.income / 10000,
              expense: -month.expense / 10000,
            }))
            const empty = data.monthly.every(
              (month) => month.income === 0 && month.expense === 0,
            )
            const excludedDraftCount = new Set(
              data.draft_issues.map((issue) => issue.booking_id),
            ).size
            return (
              <div className="flex flex-col gap-6">
                <dl className="grid grid-cols-1 gap-x-6 gap-y-5 min-[380px]:grid-cols-2 sm:grid-cols-[1fr_auto_auto]">
                  <div className="min-[380px]:col-span-2 sm:col-span-1">
                    <dt className="text-sm text-muted-foreground">
                      {bank ? "Zahlungssaldo im Zeitraum" : "Vorläufiges Ergebnis"}
                    </dt>
                    <dd className="mt-1 text-3xl font-semibold tracking-tight tabular-nums">
                      {money(data.totals.balance)}
                    </dd>
                    {!bank && (
                      <dd className="mt-1 text-xs text-muted-foreground">
                        Enthält {data.draft_count === 1 ? "1 nicht festgeschriebenen Buchungsentwurf" : `${data.draft_count} nicht festgeschriebene Buchungsentwürfe`}
                      </dd>
                    )}
                  </div>
                  <div>
                    <dt className="flex items-center gap-2 text-sm text-muted-foreground">
                      <span className="size-2 rounded-full bg-chart-4" />
                      {incomeLabel}
                    </dt>
                    <dd className="mt-1 text-xl font-medium tabular-nums">
                      {money(data.totals.income)}
                    </dd>
                  </div>
                  <div>
                    <dt className="flex items-center gap-2 text-sm text-muted-foreground">
                      <span className="size-2 rounded-full bg-chart-1" />
                      {expenseLabel}
                    </dt>
                    <dd className="mt-1 text-xl font-medium tabular-nums">
                      {money(-data.totals.expense)}
                    </dd>
                  </div>
                </dl>
                <ChartContainer
                  config={chartConfig}
                  className="h-64 w-full"
                  aria-label={`Monatsverlauf ${year}, ${incomeLabel} und ${expenseLabel} in Euro`}
                >
                  <AreaChart
                    accessibilityLayer
                    data={chartData}
                    margin={{ top: 12, left: 0, right: 12, bottom: 0 }}
                  >
                    <CartesianGrid vertical={false} />
                    <XAxis
                      dataKey="label"
                      tickLine={false}
                      axisLine={false}
                      tickMargin={10}
                      minTickGap={24}
                    />
                    <YAxis
                      tickLine={false}
                      axisLine={false}
                      width={62}
                      tickFormatter={(value) =>
                        new Intl.NumberFormat("de-DE", {
                          notation: "compact",
                          style: "currency",
                          currency: "EUR",
                          maximumFractionDigits: 0,
                        }).format(value)
                      }
                      domain={empty ? [0, 1000] : ["auto", "auto"]}
                    />
                    <ReferenceLine y={0} stroke="var(--border)" />
                    <ChartTooltip
                      content={
                        <ChartTooltipContent
                          formatter={(value, name) => (
                            <div className="flex min-w-44 items-center justify-between gap-4">
                              <span className="text-muted-foreground">
                                {name === "income" ? incomeLabel : expenseLabel}
                              </span>
                              <span className="font-medium tabular-nums">
                                {money(Math.round(Number(value) * 10000))}
                              </span>
                            </div>
                          )}
                        />
                      }
                    />
                    <Area
                      type="linear"
                      dataKey="expense"
                      stroke="var(--color-expense)"
                      fill="var(--color-expense)"
                      fillOpacity={0.18}
                      strokeWidth={2}
                      isAnimationActive={false}
                    />
                    <Area
                      type="linear"
                      dataKey="income"
                      stroke="var(--color-income)"
                      fill="var(--color-income)"
                      fillOpacity={0.08}
                      strokeWidth={2}
                      isAnimationActive={false}
                    />
                  </AreaChart>
                </ChartContainer>
                {empty && (
                  <p className="text-sm text-muted-foreground">
                    {bank
                      ? `Für ${year} liegen keine EUR-Bankbewegungen mit Zahlungsbetrag vor.`
                      : `Für ${year} ergeben die berücksichtigten EUR-Buchungen keine Erträge oder Aufwendungen.`}
                  </p>
                )}
                {(data.skipped_foreign > 0 ||
                  data.blocking_issues.length > 0 ||
                  excludedDraftCount > 0) && (
                  <Alert>
                    <AlertDescription>
                      {data.skipped_foreign > 0 &&
                        `${data.skipped_foreign} ${bank ? "Bankbewegungen in Fremdwährung" : "Fremdwährungsbuchungen"} sind nicht enthalten. `}
                      {excludedDraftCount > 0 &&
                        `${excludedDraftCount} Buchungsentwürfe ließen sich nicht vollständig berechnen und fehlen. Prüfe sie im Journal. `}
                      {data.blocking_issues.length > 0 &&
                        `${data.blocking_issues.length} offene Prüfhinweise zu Monatsleistungen, das Ergebnis ist deshalb noch nicht abschließend.`}
                    </AlertDescription>
                  </Alert>
                )}
              </div>
            )
          }}
        </ResourceContent>
      </CardContent>
    </Card>
  )
}
