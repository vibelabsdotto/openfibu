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
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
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
import { useDashboardResource } from "./use-dashboard-resource"
import { ResourceContent } from "./dashboard-parts"
import { money } from "./dashboard-format"

type FinancialReport = {
  year: number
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

const chartConfig = {
  income: { label: "Erträge", color: "var(--chart-4)" },
  expense: { label: "Aufwendungen", color: "var(--chart-1)" },
} satisfies ChartConfig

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
  const years = Array.from({ length: 6 }, (_, index) => ({
    label: String(currentYear - index),
    value: String(currentYear - index),
  }))
  const resource = useDashboardResource<FinancialReport>(
    `/v1/dashboard?year=${year}`,
    revision,
  )

  return (
    <Card className="min-w-0 [--card-spacing:--spacing(6)]">
      <CardHeader className="max-sm:flex max-sm:flex-col max-sm:gap-2">
        <CardTitle>
          <h2>Gewinn und Verlust</h2>
        </CardTitle>
        <CardDescription>
          Gebuchte Erträge und Aufwendungen, netto
        </CardDescription>
        <CardAction>
          <Select
            items={years}
            value={year}
            onValueChange={(value) => {
              if (value) setYear(value)
            }}
          >
            <SelectTrigger aria-label="Jahr für Gewinn und Verlust">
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
        </CardAction>
      </CardHeader>
      <CardContent>
        <ResourceContent resource={resource} retry={retry}>
          {(data) => {
            const chartData = data.monthly.map((month) => ({
              ...month,
              income: month.income / 10000,
              expense: -month.expense / 10000,
            }))
            const empty = data.monthly.every(
              (month) => month.income === 0 && month.expense === 0,
            )
            return (
              <div className="flex flex-col gap-6">
                <dl className="grid grid-cols-1 gap-x-6 gap-y-5 min-[380px]:grid-cols-2 sm:grid-cols-[1fr_auto_auto]">
                  <div className="min-[380px]:col-span-2 sm:col-span-1">
                    <dt className="text-sm text-muted-foreground">
                      Vorläufiges Ergebnis
                    </dt>
                    <dd className="mt-1 text-3xl font-semibold tracking-tight tabular-nums">
                      {money(data.totals.balance)}
                    </dd>
                  </div>
                  <div>
                    <dt className="flex items-center gap-2 text-sm text-muted-foreground">
                      <span className="size-2 rounded-full bg-chart-4" />
                      Erträge
                    </dt>
                    <dd className="mt-1 text-xl font-medium tabular-nums">
                      {money(data.totals.income)}
                    </dd>
                  </div>
                  <div>
                    <dt className="flex items-center gap-2 text-sm text-muted-foreground">
                      <span className="size-2 rounded-full bg-chart-1" />
                      Aufwendungen
                    </dt>
                    <dd className="mt-1 text-xl font-medium tabular-nums">
                      {money(-data.totals.expense)}
                    </dd>
                  </div>
                </dl>
                <ChartContainer
                  config={chartConfig}
                  className="h-64 w-full"
                  aria-label={`Monatsverlauf ${year}, Erträge und Aufwendungen in Euro`}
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
                                {name === "income" ? "Erträge" : "Aufwendungen"}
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
                    Für {year} liegen noch keine erfolgswirksamen EUR-Buchungen
                    vor.
                  </p>
                )}
                {(data.skipped_foreign > 0 ||
                  data.blocking_issues.length > 0) && (
                  <Alert>
                    <AlertDescription>
                      {data.skipped_foreign > 0 &&
                        `${data.skipped_foreign} Fremdwährungsbuchungen sind nicht enthalten. `}
                      {data.blocking_issues.length > 0 &&
                        `${data.blocking_issues.length} offene Prüfhinweise zu Monatsleistungen. Das Ergebnis ist noch nicht abschließend prüfbar.`}
                    </AlertDescription>
                  </Alert>
                )}
              </div>
            )
          }}
        </ResourceContent>
      </CardContent>
      <CardFooter>
        <p className="text-xs text-muted-foreground">
          Journalbasiert · EUR · Kein Kontostand oder freigegebener
          Jahresabschluss
        </p>
      </CardFooter>
    </Card>
  )
}
