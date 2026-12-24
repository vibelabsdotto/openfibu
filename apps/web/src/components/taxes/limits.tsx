"use client"

import { cn } from "cn"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { ResourceContent } from "@/components/dashboard/dashboard-parts"
import { useDashboardResource } from "@/components/dashboard/use-dashboard-resource"
import type { CompanyLimits, LimitItem, LimitLevel, SmallBusinessState } from "@/lib/company-tax"

const euro = new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR", maximumFractionDigits: 0 })
const number = new Intl.NumberFormat("de-DE")
const show = (value: number, unit: "EUR" | "people") => unit === "EUR" ? euro.format(value) : number.format(value)

function Meter({ label, current, limit, unit = "EUR", over = false }: { label: string; current: number | null; limit: number; unit?: "EUR" | "people"; over?: boolean }) {
  const share = current === null ? 0 : Math.min(1, Math.max(0, current / limit))
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap justify-between gap-x-4 text-sm">
        <span className="text-muted-foreground">{label}</span>
        <span className="tabular-nums">{current === null ? "nicht erfasst, Grenze" : `${show(current, unit)} von`} {show(limit, unit)}{unit === "people" && " Beschäftigten"}</span>
      </div>
      {current !== null && <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={limit} aria-valuenow={Math.max(0, Math.min(current, limit))} className="h-1.5 overflow-hidden rounded-full bg-muted">
        <div className={cn("h-full rounded-full", over && current > limit ? "bg-destructive" : "bg-foreground")} style={{ width: `${share * 100}%` }} />
      </div>}
    </div>
  )
}

export function LevelBadge({ level }: { level: LimitLevel }) {
  if (level === "ok") return null
  return <Badge variant={level === "over" ? "destructive" : "secondary"}>{level === "over" ? "Überschritten" : "Bald erreicht"}</Badge>
}

export function SmallBusinessNumbers({ state }: { state: SmallBusinessState }) {
  return (
    <div className="flex flex-col gap-4">
      <Meter label={`Umsatz ${state.year}`} current={state.turnover} limit={state.next_year_limit} over={state.level === "over"} />
      {state.current_limit !== state.next_year_limit && <Meter label={`Grenze für ${state.year}`} current={state.turnover} limit={state.current_limit} over={state.level === "over"} />}
      {state.previous_turnover !== null && <Meter label={`Umsatz ${state.year - 1}`} current={state.previous_turnover} limit={state.next_year_limit} over={state.level === "over"} />}
      <p className="text-sm">{state.message}</p>
    </div>
  )
}

function Limit({ item }: { item: LimitItem }) {
  return (
    <li className="flex flex-col gap-2.5 py-4 first:pt-0 last:pb-0">
      <h3 className="flex flex-wrap items-center gap-2 text-sm font-medium">{item.title}<LevelBadge level={item.level} /></h3>
      {item.measures.map((measure) => <Meter key={measure.label} {...measure} over={item.level === "over"} />)}
      <p className="text-sm text-muted-foreground">{item.message} <span className="text-xs">({item.basis})</span></p>
    </li>
  )
}

const order = { over: 0, near: 1, ok: 2 }

/** Only what applies to this company; nothing without a profile. */
export function LimitsCard({ revision, retry }: { revision: number; retry: () => void }) {
  const resource = useDashboardResource<CompanyLimits>("/v1/company-tax/limits", revision)
  if (resource.data && !resource.data.limits?.length) return null
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle><h2>Grenzen</h2></CardTitle>
        <CardDescription>Was sich ändert, wenn dein Unternehmen wächst.</CardDescription>
      </CardHeader>
      <CardContent>
        <ResourceContent resource={resource} retry={retry}>
          {(data) => <ul className="divide-y">{[...(data.limits ?? [])].sort((a, b) => order[a.level] - order[b.level]).map((item) => <Limit key={item.key} item={item} />)}</ul>}
        </ResourceContent>
      </CardContent>
    </Card>
  )
}
