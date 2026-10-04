"use client"

import { useState } from "react"
import { AlertCircleIcon, InfoIcon, RefreshCwIcon, ScanTextIcon } from "lucide-react"
import { ClosingsSection } from "@/components/bookkeeping/closings-section"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { formatMoney } from "@/lib/invoices"
import type { TaxMethod } from "@/lib/ustva"
import { useUstva } from "./use-ustva"
import { UstvaReview } from "./ustva-review"
import { UstvaTable } from "./ustva-table"
import { EuerSection } from "./euer-section"
import { Z3ExportSection } from "./z3-export-section"

const frequencies = [{ value: "quarter", label: "Vierteljährlich" }, { value: "month", label: "Monatlich" }]
const methods = [{ value: "soll", label: "Sollversteuerung" }, { value: "ist", label: "Istversteuerung" }]
const months = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"]
const quarters = ["Jan – Mär", "Apr – Jun", "Jul – Sept", "Okt – Dez"]
const years = [{ value: "2026", label: "2026" }]

export function TaxesPage({ userId, initialMonth, initialYear }: { userId: string; initialMonth: number; initialYear: number }) {
  const [frequency, setFrequency] = useState("quarter")
  const [month, setMonth] = useState(initialMonth)
  const [method, setMethod] = useState<TaxMethod>("soll")
  const [revision, setRevision] = useState(0)
  const [review, setReview] = useState<{ key: string; opener: HTMLElement } | null>(null)
  const quarter = Math.ceil(month / 3)
  const period = frequency === "quarter" ? `2026-Q${quarter}` : `2026-${String(month).padStart(2, "0")}`
  const label = `${frequency === "quarter" ? quarters[quarter - 1] : months[month - 1]} 2026`
  const resource = useUstva(userId, period, method, revision)
  const report = resource.data
  const reviewKey = `${resource.identity}:${period}:${method}:${revision}:${report?.snapshot_hash ?? ""}`
  const periods = (frequency === "quarter" ? quarters : months).map((label, index) => ({
    label, value: frequency === "quarter" ? `2026-Q${index + 1}` : `2026-${String(index + 1).padStart(2, "0")}`,
    month: frequency === "quarter" ? index * 3 + 1 : index + 1,
  }))
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6 p-4 md:p-8">
      <header className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">Steuern</h1>
        <p className="text-sm text-muted-foreground">Steuerberechnungen prüfen, Abschluss vorbereiten und Fachdaten exportieren.</p>
      </header>
      <Tabs defaultValue="ustva" className="min-w-0 gap-6">
        <div className="min-w-0 border-b pb-1">
          <TabsList variant="line" className="h-auto! max-w-full flex-wrap justify-start px-0" aria-label="Steuerbereiche">
            <TabsTrigger value="ustva" className="h-auto flex-none whitespace-normal text-left">Umsatzsteuervoranmeldung</TabsTrigger>
            <TabsTrigger value="euer" className="h-auto flex-none whitespace-normal text-left">EÜR</TabsTrigger>
            <TabsTrigger value="closings" className="h-auto flex-none whitespace-normal text-left">Abschluss</TabsTrigger>
            <TabsTrigger value="z3" className="h-auto flex-none whitespace-normal text-left">Z3-Export</TabsTrigger>
          </TabsList>
        </div>
        <TabsContent value="ustva" className="flex min-w-0 flex-col gap-5">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex min-w-0 flex-col gap-2">
              <h2 className="text-lg font-semibold">Umsatzsteuervoranmeldung</h2>
              <div className="flex flex-wrap items-center gap-2" aria-live="polite">
                <span className="text-sm text-muted-foreground">{label} · Zahllast</span>
                {report ? <span className="text-sm font-medium tabular-nums">{formatMoney(report.kz83_balance)}</span> : <span className="text-sm text-muted-foreground">{resource.loading ? "Wird berechnet …" : "Nicht verfügbar"}</span>}
                {report && <Badge variant={report.blocking_issues.length ? "destructive" : "secondary"}>{report.blocking_issues.length ? "Prüfung erforderlich" : "Vorschau"}</Badge>}
                {report && report.draft_booking_count > 0 && <Badge variant="outline">Entwürfe enthalten</Badge>}
              </div>
            </div>
            <div className="flex max-w-full flex-wrap gap-2">
              <Button variant="outline" size="icon" aria-label="Steuerberechnung aktualisieren" title="Aktualisieren" disabled={resource.loading} onClick={() => { setReview(null); setRevision((value) => value + 1) }}><RefreshCwIcon /></Button>
              <Button id="review-ustva" className="max-w-full whitespace-normal" disabled={!report} onClick={(event) => setReview({ key: reviewKey, opener: event.currentTarget })}><ScanTextIcon data-icon="inline-start" />Überprüfen</Button>
            </div>
          </div>
          <Alert>
            <InfoIcon />
            <AlertTitle>Umsatzsteuer vorbereiten</AlertTitle>
            <AlertDescription>Rechenvorschau aus deinen festgeschriebenen Buchungen und aktiven Entwürfen. Eine Übermittlung an ELSTER ist noch nicht verfügbar.</AlertDescription>
          </Alert>
          <Tabs value={period} onValueChange={(value) => { const next = periods.find((item) => item.value === value); if (next) { setReview(null); setMonth(next.month) } }} className="min-w-0 gap-5">
          <div className="flex min-w-0 flex-col gap-4 rounded-xl border bg-background p-4">
            <FieldGroup className="grid grid-cols-1 gap-4 sm:grid-cols-[11rem_7rem_12rem]">
              <Field><FieldLabel htmlFor="tax-frequency">Zeitraum</FieldLabel>
                <Select items={frequencies} value={frequency} onValueChange={(value) => { if (value === "month" || value === "quarter") { setReview(null); setFrequency(value) } }}>
                  <SelectTrigger id="tax-frequency"><SelectValue /></SelectTrigger><SelectContent><SelectGroup>{frequencies.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectGroup></SelectContent>
                </Select>
              </Field>
              <Field><FieldLabel htmlFor="tax-year">Jahr</FieldLabel>
                <Select items={years} value="2026"><SelectTrigger id="tax-year" aria-describedby="tax-scope"><SelectValue /></SelectTrigger><SelectContent><SelectGroup><SelectItem value="2026">2026</SelectItem></SelectGroup></SelectContent></Select>
              </Field>
              <Field><FieldLabel htmlFor="tax-method">Besteuerungsart</FieldLabel>
                <Select items={methods} value={method} onValueChange={(value) => { if (value === "soll" || value === "ist") { setReview(null); setMethod(value) } }}>
                  <SelectTrigger id="tax-method" aria-describedby="tax-scope"><SelectValue /></SelectTrigger><SelectContent><SelectGroup>{methods.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectGroup></SelectContent>
                </Select>
              </Field>
            </FieldGroup>
              <TabsList aria-label="Meldezeitraum" className="h-auto! w-full flex-wrap justify-start gap-1">
                {periods.map((item) => <TabsTrigger key={item.value} value={item.value} className="h-auto min-w-20 flex-none flex-col items-start gap-0.5 px-3 py-2"><span>{item.label}</span><span className="text-xs font-normal">2026</span></TabsTrigger>)}
              </TabsList>

            <p id="tax-scope" className="text-xs leading-relaxed text-muted-foreground">Unterstützt werden Monate und Quartale 2026. Besteuerungsart und Zeitraum gelten nur für diese Vorschau und ändern keine Unternehmenseinstellungen.</p>
          </div>
          <TabsContent value={period} className="flex min-w-0 flex-col gap-5">
          {resource.error ? <Alert variant="destructive"><AlertCircleIcon /><AlertTitle>Berechnung nicht verfügbar</AlertTitle><AlertDescription>{resource.error}<Button variant="outline" className="mt-2 w-fit" onClick={() => setRevision((value) => value + 1)}>Erneut versuchen</Button></AlertDescription></Alert>
            : !report ? <div role="status" aria-label="Umsatzsteuer wird berechnet" className="flex flex-col gap-3 rounded-xl border p-4"><Skeleton className="h-10 w-full" />{Array.from({ length: 8 }, (_, index) => <Skeleton key={index} className="h-14 w-full" />)}</div>
              : <>
                {report.blocking_issues.length > 0 && <Alert variant="destructive"><AlertCircleIcon /><AlertTitle>{report.blocking_issues.length} offene Prüfhinweise</AlertTitle><AlertDescription>Die Berechnung ist unvollständig. Unter „Überprüfen“ findest du die betroffenen Vorgänge und fehlenden Angaben.</AlertDescription></Alert>}
                {report.source_rows.length === 0 && !report.monthly_services?.sources.length && <p role="status" className="text-sm text-muted-foreground">Keine Buchungen in diesem Zeitraum, Entwürfe eingeschlossen. Die unterstützten Positionen stehen auf 0,00 €.</p>}
                {report.draft_booking_count > 0 && <p role="status" className="text-sm text-muted-foreground">Davon {report.draft_booking_count} {report.draft_booking_count === 1 ? "Entwurf" : "Entwürfe"} (Entwurfs-Anteil an der Zahllast: {formatMoney(report.draft_totals.kz83_balance)}; festgeschrieben: {formatMoney(report.locked_totals.kz83_balance)}). Erst der Perioden-Lock schreibt Entwürfe fest.</p>}
                <UstvaTable report={report} />
              </>}
          </TabsContent>
          </Tabs>
        </TabsContent>
        <TabsContent value="euer" className="min-w-0">
          <EuerSection userId={userId} initialYear={initialYear} />
        </TabsContent>
        <TabsContent value="closings" className="min-w-0">
          <ClosingsSection />
        </TabsContent>
        <TabsContent value="z3" className="min-w-0">
          <Z3ExportSection userId={userId} />
        </TabsContent>
      </Tabs>
      {report && review?.key === reviewKey && <UstvaReview key={reviewKey} userId={userId} report={report} label={label} opener={review.opener} onClosed={() => setReview(null)} />}
    </div>
  )
}
