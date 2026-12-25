"use client"

import { useState } from "react"
import Link from "@/lib/navigation"
import { Suspense } from "react"
import { onDemand } from "@/lib/on-demand"
const FinancialChart = onDemand(() => import("./financial-chart").then((module) => module.default))
import {
  Card,
  CardAction,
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
import { formatMinor } from "@/lib/format"
import { financialPath } from "@/lib/queries"
import { useDashboardResource } from "./use-dashboard-resource"
import { ResourceContent } from "./dashboard-parts"
import { draftsLabel, MONTHS_HREF, niceAxis } from "./dashboard-format"

type FinancialReport = {
  year: number
  report_scope: "journal-pnl-eur" | "journal-pnl-preview-eur" | "bank-cashflow-eur"
  includes_drafts: boolean
  draft_count: number
  draft_issues: { booking_id: string; reason: string }[]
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
    financialPath(year),
    revision,
  )

  return (
    <Card className="min-w-0 [--card-spacing:--spacing(6)]">
      <CardHeader>
        <CardTitle>
          <h2>Finanzverlauf</h2>
        </CardTitle>
        <CardDescription>Erträge und Aufwendungen aus dem Journal, netto</CardDescription>
        <CardAction>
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
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        <ResourceContent resource={resource} retry={retry}>
          {(data) => {
            // Never mislabel a response from an older API as the draft basis.
            if (data.report_scope !== "journal-pnl-preview-eur" || !data.includes_drafts)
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
            // Explicit round ticks; Recharts' auto domain ends on values like 1.350 €.
            const axis = niceAxis(
              empty
                ? [1000]
                : chartData.flatMap((month) => [month.income, month.expense]),
            )
            const excludedDraftCount = new Set(
              data.draft_issues.map((issue) => issue.booking_id),
            ).size
            return (
              <div className="flex flex-col gap-6">
                <dl className="grid grid-cols-1 gap-x-6 gap-y-5 min-[380px]:grid-cols-2 sm:grid-cols-[1fr_auto_auto]">
                  <div className="min-[380px]:col-span-2 sm:col-span-1">
                    <dt className="text-sm text-muted-foreground">Vorläufiges Ergebnis {year}</dt>
                    <dd className="mt-1 text-3xl font-semibold tracking-tight tabular-nums">
                      {formatMinor(data.totals.balance)}
                    </dd>
                    {data.draft_count > 0 && (
                      <dd className="mt-1 text-xs">
                        <Link href={MONTHS_HREF} className="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
                          inkl. {draftsLabel(data.draft_count)}
                        </Link>
                      </dd>
                    )}
                  </div>
                  <div>
                    <dt className="flex items-center gap-2 text-sm text-muted-foreground">
                      <span className="size-2 rounded-full bg-chart-4" />
                      Erträge
                    </dt>
                    <dd className="mt-1 text-xl font-medium tabular-nums">
                      {formatMinor(data.totals.income)}
                    </dd>
                  </div>
                  <div>
                    <dt className="flex items-center gap-2 text-sm text-muted-foreground">
                      <span className="size-2 rounded-full bg-chart-1" />
                      Aufwendungen
                    </dt>
                    <dd className="mt-1 text-xl font-medium tabular-nums">
                      {formatMinor(-data.totals.expense)}
                    </dd>
                  </div>
                </dl>
                {!empty && <Suspense fallback={<div className="h-64 animate-pulse bg-muted"/>}>
                  <FinancialChart chartData={chartData} axis={axis} year={year} />
                </Suspense>}
                {empty && (
                  <p className="text-sm text-muted-foreground">
                    Für {year} gibt es noch keine Erträge oder Aufwendungen.
                  </p>
                )}
                {(data.skipped_foreign > 0 ||
                  data.blocking_issues.length > 0 ||
                  excludedDraftCount > 0) && (
                  <Alert>
                    <AlertDescription>
                      {data.skipped_foreign > 0 &&
                        `${data.skipped_foreign} Buchungen in Fremdwährung sind nicht enthalten. `}
                      {excludedDraftCount > 0 &&
                        `${draftsLabel(excludedDraftCount)} ließen sich nicht berechnen und fehlen. Prüfe sie im Journal. `}
                      {data.blocking_issues.length > 0 &&
                        `${data.blocking_issues.length} offene Prüfhinweise zu Monatsleistungen.`}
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
