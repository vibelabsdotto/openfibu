"use client"

import { useState, type FormEvent } from "react"
import Link from "@/lib/navigation"
import { ChevronDownIcon, InfoIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { ResourceContent } from "@/components/dashboard/dashboard-parts"
import { useDashboardResource } from "@/components/dashboard/use-dashboard-resource"
import type { TaxForecast } from "@/lib/company-tax"
import { parseDocumentAmount } from "@/lib/documents"
import { formatAmount } from "@/lib/format"
import { MissingProfile } from "./deadlines"
import { LimitsCard } from "./limits"

type Figures = { expected_profit: string; corporate_loss_carryforward: string; trade_loss_carryforward: string; not_deductible: string }
const empty: Figures = { expected_profit: "", corporate_loss_carryforward: "", trade_loss_carryforward: "", not_deductible: "" }
const names = Object.keys(empty) as (keyof Figures)[]

/** EUR for the query; "" stays empty, null is not an amount. */
function decimal(value: string, negative: boolean): string | null {
  const cents = parseDocumentAmount(value)
  if (cents === null) return ""
  if (cents === undefined || (cents < 0 && !negative)) return null
  return (cents / 100).toFixed(2)
}

function Row({ label, amount, strong, hint }: { label: string; amount: number | null; strong?: boolean; hint?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2 text-sm">
      <dt className={strong ? "font-medium" : undefined}>{label}{hint && <span className="block text-xs text-muted-foreground">{hint}</span>}</dt>
      <dd className={strong ? "font-medium tabular-nums" : "tabular-nums"}>{amount === null ? "offen" : formatAmount(amount)}</dd>
    </div>
  )
}

function Result({ data }: { data: TaxForecast }) {
  const f = data.forecast!
  const corporate = data.income_tax === "corporate"
  return (
    <div className="flex flex-col gap-5">
      {!f.reason && <div>
        <p className="text-sm text-muted-foreground">Zum Zurücklegen</p>
        <p className="mt-1 text-3xl font-semibold tracking-tight tabular-nums" aria-live="polite">{f.set_aside === null ? "Noch offen" : formatAmount(f.set_aside)}</p>
        {f.booked !== 0 && <p className="mt-1 text-xs text-muted-foreground">{formatAmount(f.booked)} sind schon gebucht und abgezogen.</p>}
      </div>}
      {f.missing.length > 0 && <Alert role="note"><InfoIcon /><AlertTitle>Noch zu klären</AlertTitle><AlertDescription>
        <ul className="flex flex-col gap-1">{f.missing.map((m) => <li key={m.code}>{m.message}{m.amount !== undefined && ` (${formatAmount(m.amount)})`}</li>)}</ul>
        {data.trade_tax_applies && data.trade_tax_rate === null && <Link href="/settings/company" className="underline underline-offset-4">Hebesatz eintragen</Link>}
      </AlertDescription></Alert>}
      <dl className="divide-y">
        <Row label={data.by_income ? "Einkünfte" : "Ergebnis vor Steuern"} amount={f.profit} />
        {!f.reason && <>
          {corporate && <Row label="Körperschaftsteuer" amount={f.corporate_tax} hint={f.steps?.corporate ? `${String(f.steps.corporate.rate).replace(".", ",")} Prozent, § 23 KStG` : undefined} />}
          {corporate && <Row label="Solidaritätszuschlag" amount={f.solidarity} />}
          {data.trade_tax_applies && <Row label="Gewerbesteuer" amount={f.trade_tax} hint={[data.municipality, f.steps?.trade.rate ? `Hebesatz ${f.steps.trade.rate} Prozent` : ""].filter(Boolean).join(", ") || undefined} />}
          <Row label="Steuern zusammen" amount={f.total} strong />
        </>}
      </dl>
      {f.reason && <p className="text-sm">{f.reason}</p>}
      {f.partners.length > 0 && <section aria-labelledby="forecast-partners">
        <h3 id="forecast-partners" className="text-sm font-medium">Anteil am Ergebnis</h3>
        <p className="text-sm text-muted-foreground">Verteilt nach dem Stand am Jahresende.</p>
        <dl className="divide-y">{f.partners.map((p) => <Row key={p.id} label={p.name} amount={p.amount} />)}</dl>
      </section>}
      {(data.income_tax === "owner" || data.income_tax === "partners") && <p className="text-sm text-muted-foreground">
        Dazu kommt die Einkommensteuer {data.income_tax === "owner" ? "auf deinen Gewinn" : "jeder Person auf ihren Anteil"}. Sie hängt von allen Einkünften ab und ist hier nicht enthalten.
      </p>}
      {!f.reason && f.steps && <Collapsible>
        <CollapsibleTrigger className="group inline-flex items-center gap-1 rounded-sm text-sm text-muted-foreground underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50">
          So ist gerechnet<ChevronDownIcon aria-hidden className="size-4 transition-transform group-data-panel-open:rotate-180" />
        </CollapsibleTrigger>
        <CollapsibleContent className="pt-2">
          <dl className="divide-y">
            {f.steps.bridge.map((step) => <Row key={step.key} label={step.label} amount={step.amount} hint={step.basis} />)}
            {f.steps.corporate && f.steps.corporate.allowance > 0 && <Row label="Freibetrag Körperschaftsteuer" amount={-f.steps.corporate.allowance} hint="§ 24 KStG" />}
            {f.steps.corporate && <Row label="Zu versteuern, Körperschaftsteuer" amount={f.steps.corporate.taxable_income} strong />}
            {data.trade_tax_applies && f.steps.trade.add_back !== 0 && <Row label="Hinzurechnung Gewerbesteuer" amount={f.steps.trade.add_back} hint="§ 8 GewStG" />}
            {data.trade_tax_applies && f.steps.trade.allowance > 0 && <Row label="Freibetrag Gewerbesteuer" amount={-f.steps.trade.allowance} hint="§ 11 Abs. 1 GewStG" />}
            {data.trade_tax_applies && <Row label="Zu versteuern, Gewerbesteuer" amount={f.steps.trade.taxable_income} strong />}
          </dl>
          <ul className="mt-3 flex list-disc flex-col gap-1 pl-4 text-xs text-muted-foreground">{f.assumptions.map((text) => <li key={text}>{text}</li>)}</ul>
        </CollapsibleContent>
      </Collapsible>}
    </div>
  )
}

export function ForecastSection({ initialYear }: { initialYear: number }) {
  const [year, setYear] = useState(initialYear)
  const [figures, setFigures] = useState(empty)
  const [applied, setApplied] = useState(empty)
  const [invalid, setInvalid] = useState<(keyof Figures)[]>([])
  const [revision, setRevision] = useState(0)
  const query = new URLSearchParams({ year: String(year) })
  for (const name of names) if (applied[name]) query.set(name, applied[name])
  const resource = useDashboardResource<TaxForecast>(`/v1/company-tax/forecast?${query}`, revision)
  const retry = () => setRevision((value) => value + 1)
  if (resource.data && !resource.data.profile)
    return <MissingProfile>Welche Steuern anfallen, hängt von deiner Rechtsform ab.</MissingProfile>
  const corporate = resource.data?.income_tax === "corporate"
  const trade = !!resource.data?.trade_tax_applies

  function submit(event: FormEvent) {
    event.preventDefault()
    const next = { ...empty }
    const wrong: (keyof Figures)[] = []
    for (const name of names) {
      const value = decimal(figures[name], name === "expected_profit")
      if (value === null) wrong.push(name)
      else next[name] = value
    }
    setInvalid(wrong)
    if (wrong.length === 0) setApplied(next)
  }
  const field = (name: keyof Figures, label: string, description?: string) => (
    <Field data-invalid={invalid.includes(name)}>
      <FieldLabel htmlFor={`forecast-${name}`}>{label}</FieldLabel>
      <Input id={`forecast-${name}`} inputMode="decimal" placeholder="0,00" value={figures[name]} aria-invalid={invalid.includes(name)} onChange={(event) => setFigures((all) => ({ ...all, [name]: event.target.value }))} />
      {description && <FieldDescription>{description}</FieldDescription>}
      {invalid.includes(name) && <FieldError>Gib einen Betrag ein, zum Beispiel 1.500,00.</FieldError>}
    </Field>
  )
  return (
    <div className="grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <Card className="min-w-0">
        <CardHeader>
          <CardTitle><h2>Steuervorschau {year}</h2></CardTitle>
          <CardDescription>Schätzung aus deinen Buchungen, Entwürfe zählen mit.</CardDescription>
          <ToggleGroup aria-label="Jahr" variant="outline" size="sm" className="mt-2" value={[String(year)]} onValueChange={(next) => { if (next[0]) setYear(Number(next[0])) }}>
            {[initialYear - 1, initialYear, initialYear + 1].map((item) => <ToggleGroupItem key={item} value={String(item)} className="px-3">{item}</ToggleGroupItem>)}
          </ToggleGroup>
        </CardHeader>
        <CardContent>
          <ResourceContent resource={resource} retry={retry}>
            {(data) => data.forecast ? <Result data={data} /> : <p className="text-sm text-muted-foreground">Für {data.year} gibt es noch keine Angaben zum Unternehmen.</p>}
          </ResourceContent>
        </CardContent>
      </Card>
      <div className="flex min-w-0 flex-col gap-5">
        {resource.data?.forecast && <Card className="min-w-0">
          <CardHeader>
            <CardTitle><h2>Genauer rechnen</h2></CardTitle>
            <CardDescription>Nur für diese Ansicht. Leer heißt: wie gebucht.</CardDescription>
          </CardHeader>
          <CardContent>
            <form className="flex flex-col gap-4" onSubmit={submit}>
              {field("expected_profit", resource.data.by_income ? "Ergebnis des Betriebs im ganzen Jahr" : "Ergebnis im ganzen Jahr", "Vor Steuern, bei Verlust mit Minus.")}
              {corporate && field("corporate_loss_carryforward", "Verlustvortrag Körperschaftsteuer")}
              {trade && field("trade_loss_carryforward", "Verlustvortrag Gewerbesteuer")}
              {(corporate || trade) && field("not_deductible", "Nicht abziehbare Ausgaben", "Nur was noch nicht auf eigenen Konten steht.")}
              <Button type="submit" className="self-start">Berechnen</Button>
            </form>
          </CardContent>
        </Card>}
        <LimitsCard revision={revision} retry={retry} />
      </div>
    </div>
  )
}
