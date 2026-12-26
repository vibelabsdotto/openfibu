import { useState } from "react"
import { ResourceState } from "@/components/bookkeeping/bookkeeping-shared"
import { useBookkeepingResource } from "@/components/bookkeeping/use-bookkeeping-resource"
import { YearPicker } from "@/components/nonprofit/parts"
import { buttonVariants } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import type { BookkeepingOwner } from "@/lib/bookkeeping-api"
import { formatAmount, formatDate } from "@/lib/format"
import Link, { useFilters } from "@/lib/navigation"
import type { PublicBusiness } from "@/lib/nonprofit"

export function PublicBusinessPage({ owner, initialYear }: { owner: BookkeepingOwner; initialYear: number }) {
  const filters = useFilters()
  const [year, setYear] = useState(initialYear)
  const [revision, setRevision] = useState(0)
  const resource = useBookkeepingResource<PublicBusiness>(owner, `/v1/public-business?year=${year}`, revision)
  const data = resource.data
  return <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-4 md:p-8">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h1 id="bookkeeping-title" tabIndex={-1} className="text-2xl font-semibold tracking-tight outline-none">Betrieb</h1>
      <YearPicker year={year} onYear={(next) => { setYear(next); filters.replace({ year: String(next) }) }} />
    </header>
    <ResourceState loading={resource.loading} error={resource.error} empty={false} onRetry={() => setRevision((value) => value + 1)} emptyTitle="" emptyDescription="">
      {data && <Card>
        <CardHeader><CardDescription>{data.result < 0 ? "Verlust" : "Gewinn"} {formatDate(data.from)} bis {formatDate(data.to)}</CardDescription><CardTitle className="text-2xl font-semibold tabular-nums">{formatAmount(data.result)}</CardTitle></CardHeader>
        <CardContent className="flex flex-col gap-4">
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2 text-sm">
            <dt className="text-muted-foreground">Einnahmen</dt><dd className="text-right tabular-nums">{formatAmount(data.income)}</dd>
            <dt className="text-muted-foreground">Ausgaben</dt><dd className="text-right tabular-nums">{formatAmount(data.expenses)}</dd>
            <dt className="text-muted-foreground">Freibetrag, höchstens {formatAmount(data.allowance)}</dt><dd className="text-right tabular-nums">{formatAmount(0 - data.allowance_used)}</dd>
            <dt className="font-medium">Bleibt nach Freibetrag</dt><dd className="text-right font-medium tabular-nums">{formatAmount(data.remaining)}</dd>
          </dl>
          <p className="text-sm text-muted-foreground">{data.vat_note}</p>
          <Link href={`/reports?tab=${data.profit_method === "balance" ? "balance" : "euer"}`} className={buttonVariants({ variant: "outline", className: "w-fit" })}>{data.profit_method === "balance" ? "Zur Bilanz" : "Zur EÜR"}</Link>
        </CardContent>
      </Card>}
    </ResourceState>
  </div>
}
