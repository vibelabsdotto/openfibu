"use client"

import { useState } from "react"
import { cn } from "cn"
import { ChevronDownIcon } from "lucide-react"
import Link from "@/lib/navigation"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { buttonVariants } from "@/components/ui/button"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { toast } from "@/components/ui/toast"
import { ResourceContent } from "@/components/dashboard/dashboard-parts"
import { useDashboardResource } from "@/components/dashboard/use-dashboard-resource"
import { setDeadlineDone, type Deadline, type DeadlineList } from "@/lib/company-tax"
import { formatDate, formatMonth } from "@/lib/format"

const day = 86_400_000
/** "heute", "in 5 Tagen", "seit 3 Tagen". */
function distance(date: string, today: string) {
  const days = Math.round((Date.parse(date) - Date.parse(today)) / day)
  if (days === 0) return "heute"
  if (days === 1) return "morgen"
  if (days === -1) return "seit gestern"
  return days > 0 ? `in ${days} Tagen` : `seit ${-days} Tagen`
}

function DeadlineRow({ deadline, today }: { deadline: Deadline; today: string }) {
  const [saving, setSaving] = useState(false)
  const id = `deadline-${deadline.key}-${deadline.period}`
  const filed = deadline.done?.source === "filing"
  async function toggle(done: boolean) {
    setSaving(true)
    try {
      await setDeadlineDone(deadline, done)
    } catch (error) {
      toast.add({ title: error instanceof Error ? error.message : "Der Termin konnte nicht gespeichert werden.", type: "error" })
    } finally {
      setSaving(false)
    }
  }
  return (
    <li className="flex items-start gap-3 py-3">
      <Checkbox
        id={id}
        className="mt-0.5"
        checked={!!deadline.done}
        disabled={saving || filed}
        onCheckedChange={(checked) => void toggle(checked)}
      />
      <Collapsible className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
          <label htmlFor={id} className={cn("min-w-0 text-sm font-medium hyphens-auto", deadline.done && "text-muted-foreground line-through")}>
            {deadline.title} {deadline.period_label}
          </label>
          <span className="flex items-baseline gap-2 text-sm tabular-nums">
            {deadline.due_date ? formatDate(deadline.due_date) : "Kein festes Datum"}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {filed ? <span>Gemeldet am {formatDate(deadline.done!.at)}</span>
            : deadline.done ? <span>Erledigt am {formatDate(deadline.done.at)}</span>
              : deadline.due_date && (deadline.overdue || deadline.due_date >= today) && <span className={cn(deadline.overdue && "font-medium text-destructive")}>{deadline.overdue ? "Überfällig" : "Fällig"} {distance(deadline.due_date, today)}</span>}
          {!deadline.done && deadline.condition && <span>{deadline.condition}</span>}
          <CollapsibleTrigger className="group inline-flex items-center gap-1 rounded-sm underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50">
            Warum?<ChevronDownIcon aria-hidden className="size-3 transition-transform group-data-panel-open:rotate-180" />
          </CollapsibleTrigger>
        </div>
        <CollapsibleContent className="pt-1.5 text-xs text-muted-foreground">
          <p>{deadline.basis}</p>
          {deadline.done && deadline.condition && <p>{deadline.condition}</p>}
          {deadline.note && <p>{deadline.note}</p>}
          {deadline.shifted_because && deadline.statutory_date && <p>Eigentlich {formatDate(deadline.statutory_date)}. {deadline.shifted_because}</p>}
        </CollapsibleContent>
      </Collapsible>
    </li>
  )
}

const byDate = (a: Deadline, b: Deadline) => (a.due_date ?? "9999").localeCompare(b.due_date ?? "9999")

/** Card on the overview. Nothing without a company profile. */
export function NextDeadlines({ revision, retry }: { revision: number; retry: () => void }) {
  const resource = useDashboardResource<DeadlineList>("/v1/deadlines", revision)
  if (resource.data && !resource.data.profile) return null
  return (
    <Card className="min-w-0 [--card-spacing:--spacing(6)]">
      <CardHeader><CardTitle><h2>Nächste Termine</h2></CardTitle></CardHeader>
      <CardContent className="flex-1">
        <ResourceContent resource={resource} retry={retry}>
          {(data) => {
            const open = data.deadlines.filter((d) => !d.done && d.due_date && (d.overdue || d.due_date >= data.today)).sort(byDate).slice(0, 5)
            return open.length
              ? <ul className="-my-3 divide-y">{open.map((d) => <DeadlineRow key={`${d.key}:${d.period}`} deadline={d} today={data.today} />)}</ul>
              : <p className="text-sm text-muted-foreground">Keine offenen Termine in den nächsten zwölf Monaten.</p>
          }}
        </ResourceContent>
      </CardContent>
      <CardFooter className="justify-end">
        <Link href="/reports?tab=deadlines" className={cn(buttonVariants({ variant: "link", size: "sm" }))}>Alle Termine</Link>
      </CardFooter>
    </Card>
  )
}

export function MissingProfile({ children }: { children: string }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle><h2>Rechtsform fehlt</h2></CardTitle>
        <CardDescription>{children}</CardDescription>
      </CardHeader>
      <CardFooter><Link href="/settings/company" className={cn(buttonVariants({ variant: "outline" }))}>Rechtsform wählen</Link></CardFooter>
    </Card>
  )
}

export function DeadlinesSection() {
  const [revision, setRevision] = useState(0)
  const [show, setShow] = useState<"open" | "all">("open")
  const [category, setCategory] = useState("all")
  const resource = useDashboardResource<DeadlineList>("/v1/deadlines", revision)
  const retry = () => setRevision((value) => value + 1)
  if (resource.data && !resource.data.profile)
    return <MissingProfile>Welche Termine gelten, hängt von deiner Rechtsform ab.</MissingProfile>
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle><h2>Termine</h2></CardTitle>
        <CardDescription>Ohne Lohnsteuer und Sozialabgaben. Die Termine dafür kennt dein Lohnprogramm.</CardDescription>
        {resource.data?.federal_state_missing && <CardDescription>
          Ohne Bundesland zählen nur bundesweite Feiertage. <Link href="/settings/company" className="underline underline-offset-4">Bundesland eintragen</Link>
        </CardDescription>}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <ResourceContent resource={resource} retry={retry}>
          {(data) => {
            const used = data.categories.filter((c) => data.deadlines.some((d) => d.category === c.key))
            const rows = data.deadlines
              .filter((d) => (show === "all" || !d.done) && (category === "all" || d.category === category))
              .sort(byDate)
            const months = [...new Set(rows.map((d) => d.due_date?.slice(0, 7) ?? ""))]
            return <>
              <div className="flex flex-wrap gap-2">
                <ToggleGroup aria-label="Status" variant="outline" size="sm" value={[show]} onValueChange={(next) => { if (next[0] === "open" || next[0] === "all") setShow(next[0]) }}>
                  <ToggleGroupItem value="open" className="px-3">Offen</ToggleGroupItem>
                  <ToggleGroupItem value="all" className="px-3">Alle</ToggleGroupItem>
                </ToggleGroup>
                {used.length > 1 && <ToggleGroup aria-label="Bereich" variant="outline" size="sm" spacing={1} className="flex-wrap" value={[category]} onValueChange={(next) => setCategory((next[0] as string | undefined) ?? "all")}>
                  {used.map((c) => <ToggleGroupItem key={c.key} value={c.key} className="px-3">{c.label}</ToggleGroupItem>)}
                </ToggleGroup>}
              </div>
              {months.length === 0 && <p className="text-sm text-muted-foreground">Keine offenen Termine.</p>}
              {months.map((month) => <section key={month} aria-label={month ? formatMonth(month) : "Ohne festes Datum"}>
                <h3 className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
                  {month ? formatMonth(month) : "Ohne festes Datum"}
                  {rows.some((d) => d.overdue && (d.due_date?.slice(0, 7) ?? "") === month) && <Badge variant="destructive">Überfällig</Badge>}
                </h3>
                <ul className="divide-y">{rows.filter((d) => (d.due_date?.slice(0, 7) ?? "") === month).map((d) => <DeadlineRow key={`${d.key}:${d.period}`} deadline={d} today={data.today} />)}</ul>
              </section>)}
            </>
          }}
        </ResourceContent>
      </CardContent>
    </Card>
  )
}
