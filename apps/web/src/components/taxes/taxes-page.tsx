"use client"

import { useState } from "react"
import Link from "next/link"
import { AlertCircleIcon, FileTextIcon, InfoIcon, RefreshCwIcon } from "lucide-react"
import { cn } from "cn"
import { ClosingsSection } from "@/components/bookkeeping/closings-section"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardAction, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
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
const quarters = ["Jan – Mär", "Apr – Jun", "Jul – Sep", "Okt – Dez"]
const toggleItem = "px-3 text-muted-foreground aria-pressed:text-foreground"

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
  const openReview = (opener: HTMLElement) => setReview({ key: reviewKey, opener })
  const refund = !!report && report.kz83_balance < 0
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6 p-4 md:p-8">
      <header className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">Steuern</h1>
        <p className="text-sm text-muted-foreground">Umsatzsteuer und Gewinn prüfen, den Jahresabschluss vorbereiten und Daten für die Betriebsprüfung exportieren.</p>
      </header>
      <Tabs defaultValue="ustva" className="min-w-0 gap-6">
        <div className="min-w-0 border-b pb-1">
          <TabsList variant="line" className="h-auto! max-w-full flex-wrap justify-start px-0" aria-label="Steuerbereiche">
            <TabsTrigger value="ustva" className="h-auto flex-none">Umsatzsteuer</TabsTrigger>
            <TabsTrigger value="euer" className="h-auto flex-none">EÜR</TabsTrigger>
            <TabsTrigger value="closings" className="h-auto flex-none">Abschluss</TabsTrigger>
            <TabsTrigger value="z3" className="h-auto flex-none">Z3-Export</TabsTrigger>
          </TabsList>
        </div>
        <TabsContent value="ustva" className="flex min-w-0 flex-col gap-5">
          <h2 className="sr-only">Umsatzsteuervoranmeldung</h2>
          <Tabs value={period} onValueChange={(value) => { const next = periods.find((item) => item.value === value); if (next) { setReview(null); setMonth(next.month) } }} className="min-w-0 gap-5">
            <div className="flex min-w-0 flex-col gap-3">
              <FieldGroup className="flex-row flex-wrap gap-x-6 gap-y-3">
                <Field className="w-auto">
                  <FieldLabel id="tax-frequency-label">Meldezeitraum</FieldLabel>
                  <ToggleGroup aria-labelledby="tax-frequency-label" variant="outline" value={[frequency]} onValueChange={(value) => { const next = value[0]; if (next === "month" || next === "quarter") { setReview(null); setFrequency(next) } }}>
                    {frequencies.map((option) => <ToggleGroupItem key={option.value} value={option.value} className={toggleItem}>{option.label}</ToggleGroupItem>)}
                  </ToggleGroup>
                </Field>
                <Field className="w-auto">
                  <FieldLabel id="tax-method-label">Besteuerungsart</FieldLabel>
                  <ToggleGroup aria-labelledby="tax-method-label" variant="outline" value={[method]} onValueChange={(value) => { const next = value[0]; if (next === "soll" || next === "ist") { setReview(null); setMethod(next) } }}>
                    {methods.map((option) => <ToggleGroupItem key={option.value} value={option.value} className={toggleItem}>{option.label}</ToggleGroupItem>)}
                  </ToggleGroup>
                </Field>
              </FieldGroup>
              <TabsList aria-label="Zeitraum 2026" className="h-auto! w-full max-w-full flex-wrap justify-start gap-1 sm:w-fit">
                {periods.map((item) => <TabsTrigger key={item.value} value={item.value} className="h-8 flex-none px-3">{item.label}</TabsTrigger>)}
              </TabsList>
              <FieldDescription>Verfügbar sind Monate und Quartale 2026. Die Auswahl gilt nur für diese Vorschau und ändert keine Unternehmenseinstellungen.</FieldDescription>
            </div>
            <TabsContent value={period} className="flex min-w-0 flex-col gap-5">
              <Card>
                <CardHeader>
                  <CardDescription className="col-start-1">{refund ? "Überschuss" : "Zahllast"} {label}</CardDescription>
                  <CardTitle className="col-start-1 text-2xl font-semibold tabular-nums" aria-live="polite">
                    {report ? formatMoney(report.kz83_balance) : resource.loading ? <Skeleton className="h-8 w-32" /> : "Nicht verfügbar"}
                  </CardTitle>
                  {report && <div className="col-span-full flex flex-wrap gap-2 pt-1">
                    {report.blocking_issues.length > 0 ? <Badge variant="destructive">{report.blocking_issues.length} {report.blocking_issues.length === 1 ? "Prüfhinweis" : "Prüfhinweise"}</Badge> : <Badge variant="secondary">Vorschau</Badge>}
                  </div>}
                  <CardAction className="flex gap-2 pt-2 col-start-1 row-span-1 row-start-auto justify-self-start @md/card-header:col-start-2 @md/card-header:row-span-2 @md/card-header:row-start-1 @md/card-header:justify-self-end @md/card-header:pt-0">
                    <Tooltip>
                      <TooltipTrigger render={<Button variant="outline" size="icon" aria-label="Neu berechnen" disabled={resource.loading} onClick={() => { setReview(null); setRevision((value) => value + 1) }} />}><RefreshCwIcon /></TooltipTrigger>
                      <TooltipContent>Neu berechnen</TooltipContent>
                    </Tooltip>
                    <Button id="review-ustva" className="h-auto min-h-9 max-w-full whitespace-normal" disabled={!report} onClick={(event) => openReview(event.currentTarget)}><FileTextIcon data-icon="inline-start" />Formular und Quellen</Button>
                  </CardAction>
                </CardHeader>
              </Card>
              {resource.error ? <Alert variant="destructive"><AlertCircleIcon /><AlertTitle>Berechnung nicht verfügbar</AlertTitle><AlertDescription>{resource.error}<Button variant="outline" className="mt-2 w-fit" onClick={() => setRevision((value) => value + 1)}>Erneut versuchen</Button></AlertDescription></Alert>
                : !report ? <div role="status" aria-label="Umsatzsteuer wird berechnet" className="flex flex-col gap-3 rounded-xl border p-4"><Skeleton className="h-10 w-full" />{Array.from({ length: 8 }, (_, index) => <Skeleton key={index} className="h-12 w-full" />)}</div>
                  : <>
                    {report.blocking_issues.length > 0 && <Alert variant="destructive"><AlertCircleIcon /><AlertTitle>{report.blocking_issues.length} {report.blocking_issues.length === 1 ? "offener Prüfhinweis" : "offene Prüfhinweise"}</AlertTitle><AlertDescription>Die Berechnung ist unvollständig. Unter „Formular und Quellen“ siehst du die betroffenen Vorgänge und was fehlt.<Button variant="outline" className="mt-2 w-fit" onClick={(event) => openReview(event.currentTarget)}>Prüfhinweise ansehen</Button></AlertDescription></Alert>}
                    {report.draft_booking_count > 0 && <Alert role="note"><InfoIcon /><AlertTitle>{report.draft_booking_count} {report.draft_booking_count === 1 ? "Entwurf ist" : "Entwürfe sind"} eingerechnet</AlertTitle><AlertDescription>
                      <p>Aus Entwürfen: {formatMoney(report.draft_totals.kz83_balance)}. Aus festgeschriebenen Buchungen: {formatMoney(report.locked_totals.kz83_balance)}. Festgeschrieben werden Entwürfe erst, wenn du die Periode in der Buchhaltung sperrst.</p>
                      <Link href="/bookkeeping" className={cn(buttonVariants({ variant: "outline" }), "mt-2 w-fit text-foreground no-underline!")}>Zur Buchhaltung</Link>
                    </AlertDescription></Alert>}
                    {report.source_rows.length === 0 && !report.monthly_services?.sources.length && <p role="status" className="text-sm text-muted-foreground">In diesem Zeitraum gibt es keine Buchungen, auch keine Entwürfe. Alle unterstützten Positionen stehen auf 0,00 €.</p>}
                    <UstvaTable report={report} label={label} />
                    <Alert role="note"><InfoIcon /><AlertTitle>Vorschau, keine Abgabe</AlertTitle><AlertDescription>Berechnet aus festgeschriebenen Buchungen und Entwürfen. Die Voranmeldung gibst du selbst in ELSTER ab, eine Übermittlung aus OpenFibu gibt es noch nicht.</AlertDescription></Alert>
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
