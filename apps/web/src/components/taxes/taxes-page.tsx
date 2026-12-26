import {useFilters} from "@/lib/navigation"

import { useState } from "react"
import Link from "@/lib/navigation"
import { AlertCircleIcon, CheckIcon, FileTextIcon, InfoIcon } from "lucide-react"
import { cn } from "cn"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardAction, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Field, FieldLabel } from "@/components/ui/field"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { RefreshButton } from "@/components/refresh-button"
import { formatDate, formatMinor, formatMonth } from "@/lib/format"
import { filingState, filingSubmittedAt, kz83, periodMonths, type TaxMethod } from "@/lib/ustva"
import { periodEnd, vatMethodLabels, vatPeriodLabels } from "@/lib/company-tax"
import { reportsOf, useCompanyForm } from "@/lib/company-form"
import { useCompanyProfile } from "@/lib/company-setup"
import { returnStart } from "@/lib/tax-queries"
import { AppropriationSection } from "./appropriation-section"
import { BalanceSection } from "./balance-section"
import { CapitalAccountsSection } from "./capital-accounts-section"
import { DeadlinesSection } from "./deadlines"
import { ForecastSection } from "./forecast-section"
import { PeriodHints, VatStatus } from "./vat-status"
import { EuerSection } from "./euer-section"
import { useFilings } from "./use-filings"
import { useUstva, useUstvaYears } from "./use-ustva"
import { FilingBadge } from "./ustva-filing"
import { UstvaReview } from "./ustva-review"
import { UstvaTable } from "./ustva-table"
import { Z3ExportSection } from "./z3-export-section"

export const reportTabs = ["ustva", "deadlines", "forecast", "balance", "euer", "capital", "appropriation", "z3"] as const
export type ReportTab = typeof reportTabs[number]
const tabLabels: Record<ReportTab, string> = {
  ustva: "Umsatzsteuer", deadlines: "Termine", forecast: "Vorschau", balance: "Bilanz und GuV", euer: "EÜR",
  capital: "Kapitalkonten", appropriation: "Ergebnis verwenden", z3: "Z3-Export",
}
const months = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"]
const quarters = ["Jan – Mär", "Apr – Jun", "Jul – Sep", "Okt – Dez"]
const toggleItem = "px-3 text-muted-foreground aria-pressed:text-foreground"

function periodLabel(period: string) {
  const quarter = /^\d{4}-Q([1-4])$/.exec(period)
  return `${quarter ? quarters[Number(quarter[1]) - 1] : months[Number(period.slice(5, 7)) - 1]} ${period.slice(0, 4)}`
}

export function TaxesPage({ userId, initialYear, initialTab, initialPeriod, today }: { userId: string; initialYear: number; initialTab: ReportTab; initialPeriod: string | null; today: string }) {
  const urlFilters=useFilters()
  const [chosenTab, setTab] = useState<ReportTab>(initialTab)
  const [chosenPeriod, setPeriod] = useState(initialPeriod)
  const [chosenMethod, setMethod] = useState<TaxMethod | null>(null)
  const [compare, setComparing] = useState<boolean | null>(null)
  const [showReturn, setShowReturn] = useState(false)
  const [revision, setRevision] = useState(0)
  const company = useCompanyForm(userId)
  const companyRead = useCompanyProfile(userId)
  const reports = reportsOf(company ?? null)
  const shows: Record<ReportTab, boolean> = { ...reports, ustva: reports.vat, z3: true }
  const tabs = reportTabs.filter((item) => shows[item])
  // A link to a report the company does not have opens the one it has instead.
  const tab = shows[chosenTab] ? chosenTab : chosenTab === "balance" && shows.euer ? "euer" : chosenTab === "euer" && shows.balance ? "balance" : tabs[0]
  const profiles = company?.state.profiles ?? []
  const { profile, base, period } = returnStart(profiles, today, chosenPeriod)
  const method = chosenMethod ?? base.method
  const [filingsRevision, setFilingsRevision] = useState(0)
  const [review, setReview] = useState<{ key: string; opener: HTMLElement } | null>(null)
  const frequency = period.includes("Q") ? "quarter" : "month"
  const comparison = method !== base.method || frequency !== base.frequency
  const comparing = compare ?? comparison
  const noReturn = !!profile && (profile.vat_status !== "regular" || profile.vat_period === "yearly")
  // A small business has no numbers to switch through, unless it once charged VAT.
  const onlyStatus = noReturn && !showReturn
  const label = periodLabel(period)
  const year = period.slice(0, 4)
  const years = useUstvaYears(year)
  const resource = useUstva(userId, period, method, revision, company !== undefined && tab === "ustva" && !onlyStatus)
  const filings = useFilings(userId, filingsRevision)
  const report = resource.data
  const reviewKey = `${resource.identity}:${period}:${method}:${revision}:${report?.snapshot_hash ?? ""}`
  const periods = frequency === "quarter"
    ? quarters.map((item, index) => ({ label: item, value: `${year}-Q${index + 1}` }))
    : months.map((item, index) => ({ label: item, value: `${year}-${String(index + 1).padStart(2, "0")}` }))
  const submittedPeriods = new Set((filings.filings ?? []).filter((filing) => filing.method === method && filingSubmittedAt(filing)).map((filing) => filing.period))
  const state = report ? filingState(filings.filings, report) : { kind: "none" as const }
  const value = report ? kz83(report) : null
  // Submitting and locking belong together: say what is missing of the two.
  const openMonths = filings.locked ? periodMonths(period).filter((month) => !filings.locked!.has(month)) : []
  const done = submittedPeriods.has(period)
  const missing = comparison || !filings.locked || !filings.filings || periodEnd(period) >= today ? null
    : done && openMonths.length ? "lock" : !done && !openMonths.length && !noReturn ? "record" : null

  function navigate(nextTab: ReportTab, nextPeriod = period) {
    urlFilters.replace({tab:nextTab,period:nextTab==="ustva"?nextPeriod:null})
  }
  function choosePeriod(next: string) {
    setReview(null)
    setPeriod(next)
    navigate("ustva", next)
  }
  function chooseFrequency(next: "quarter" | "month") {
    const month = frequency === "quarter" ? (Number(period.slice(6)) - 1) * 3 + 1 : Number(period.slice(5, 7))
    choosePeriod(next === "quarter" ? `${year}-Q${Math.ceil(month / 3)}` : `${year}-${String(month).padStart(2, "0")}`)
  }
  function chooseYear(next: string) {
    choosePeriod(`${next}${period.slice(4)}`)
  }
  function stopComparing() {
    setComparing(false)
    setMethod(null)
    if (frequency !== base.frequency) chooseFrequency(base.frequency)
  }
  const openReview = (opener: HTMLElement) => setReview({ key: reviewKey, opener })
  function recalculate() {
    setReview(null)
    setRevision((current) => current + 1)
    setFilingsRevision((current) => current + 1)
  }

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6 p-4 md:p-8">
      <header className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">Steuern</h1>
        <p className="text-sm text-muted-foreground">{shows.ustva ? `Umsatzsteuer melden, ${shows.balance ? "Bilanz und GuV" : "Einnahmen und Ausgaben"} prüfen und Daten für die Betriebsprüfung exportieren.` : "Termine im Blick behalten und Daten für die Betriebsprüfung exportieren."}</p>
      </header>
      {companyRead.isError && !companyRead.data ? <Alert variant="destructive"><AlertCircleIcon /><AlertTitle>Angaben zum Unternehmen nicht geladen</AlertTitle><AlertDescription>Ohne sie steht nicht fest, welche Regeln gelten.<Button variant="outline" className="mt-2 w-fit" onClick={() => void companyRead.refetch()}>Erneut versuchen</Button></AlertDescription></Alert>
      : company === undefined ? <div role="status" aria-label="Steuern werden geladen" className="flex flex-col gap-6"><Skeleton className="h-8 w-full max-w-md" /><Skeleton className="h-64 w-full" /></div>
      : <Tabs value={tab} onValueChange={(next) => { if (reportTabs.includes(next as ReportTab)) { setTab(next as ReportTab); navigate(next as ReportTab) } }} className="min-w-0 gap-6">
        <div className="min-w-0 border-b pb-1">
          <TabsList variant="line" className="h-auto! max-w-full flex-wrap justify-start px-0" aria-label="Steuerbereiche">
            {tabs.map((item) => <TabsTrigger key={item} value={item} className="h-auto flex-none">{tabLabels[item]}</TabsTrigger>)}
          </TabsList>
        </div>
        <TabsContent value="ustva" className="flex min-w-0 flex-col gap-5">
          <h2 className="sr-only">Umsatzsteuervoranmeldung</h2>
          {noReturn && <VatStatus date={periodEnd(period)} showing={showReturn} onToggle={() => setShowReturn((value) => !value)} revision={revision} retry={recalculate} />}
          {(!onlyStatus || profiles.some((item) => item.vat_status === "regular")) && <>
          {!onlyStatus && <PeriodHints revision={revision} />}
          {!onlyStatus && <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">{profile ? <>{vatMethodLabels[base.method]}, {vatPeriodLabels[profile.vat_period]}{profile.valid_from > periodEnd(period) && `, hinterlegt ab ${formatDate(profile.valid_from)}`}. <Link href="/settings/company" className="underline underline-offset-4">Ändern</Link></> : "Annahme: Sollversteuerung, vierteljährlich. Nicht gespeichert."}</p>
            <Button variant="ghost" size="sm" aria-expanded={comparing} onClick={() => comparing ? stopComparing() : setComparing(true)}>{comparing ? "Vergleich beenden" : "Anders rechnen"}</Button>
          </div>}
          {comparing && !onlyStatus && <div className="flex flex-col gap-3 rounded-lg border border-dashed p-3">
            <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
              <Field className="w-auto">
                <FieldLabel id="tax-frequency-label">Meldezeitraum</FieldLabel>
                <ToggleGroup aria-labelledby="tax-frequency-label" variant="outline" value={[frequency]} onValueChange={(next) => { if (next[0] === "month" || next[0] === "quarter") chooseFrequency(next[0]) }}>
                  <ToggleGroupItem value="quarter" className={toggleItem}>Vierteljährlich</ToggleGroupItem>
                  <ToggleGroupItem value="month" className={toggleItem}>Monatlich</ToggleGroupItem>
                </ToggleGroup>
              </Field>
              <Field className="w-auto">
                <FieldLabel id="tax-method-label">Besteuerungsart</FieldLabel>
                <ToggleGroup aria-labelledby="tax-method-label" variant="outline" value={[method]} onValueChange={(next) => { if (next[0] === "soll" || next[0] === "ist") { setReview(null); setMethod(next[0]) } }}>
                  <ToggleGroupItem value="soll" className={toggleItem}>Sollversteuerung</ToggleGroupItem>
                  <ToggleGroupItem value="ist" className={toggleItem}>Istversteuerung</ToggleGroupItem>
                </ToggleGroup>
              </Field>
            </div>
            <p className="text-xs text-muted-foreground">Nur zum Vergleich. Abgeben kannst du {profile ? "so, wie es bei deinem Unternehmen hinterlegt ist" : "mit der Annahme"}.</p>
          </div>}
          <Tabs value={period} onValueChange={(next) => { if (periods.some((item) => item.value === next)) choosePeriod(next as string) }} className="min-w-0 gap-5">
            {years.length > 1 && <ToggleGroup aria-label="Jahr" variant="outline" value={[year]} onValueChange={(next) => { if (next[0] && years.includes(next[0])) chooseYear(next[0]) }}>
              {years.map((item) => <ToggleGroupItem key={item} value={item} className={toggleItem}>{item}</ToggleGroupItem>)}
            </ToggleGroup>}
            <TabsList aria-label={`Zeitraum ${year}`} className="h-auto! w-full max-w-full flex-wrap justify-start gap-1 sm:w-fit">
              {periods.map((item) => <TabsTrigger key={item.value} value={item.value} className="h-8 flex-none px-3">
                {item.label}{submittedPeriods.has(item.value) && <><CheckIcon aria-hidden className="text-muted-foreground" /><span className="sr-only">, gemeldet</span></>}
              </TabsTrigger>)}
            </TabsList>
            {!onlyStatus && <TabsContent value={period} className="flex min-w-0 flex-col gap-5">
              <Card>
                <CardHeader>
                  <CardDescription className="col-start-1">{value && value.value < 0 ? "Überschuss" : "Zahllast"} {label} (Kz 83)</CardDescription>
                  <CardTitle className="col-start-1 text-2xl font-semibold tabular-nums" aria-live="polite">
                    {value ? formatMinor(value.value) : resource.loading ? <Skeleton className="h-8 w-32" /> : "Nicht verfügbar"}
                  </CardTitle>
                  {value?.rounded && <p className="col-start-1 text-xs text-muted-foreground">Ungerundet aus dem Journal: {formatMinor(value.journal)}. Unterschied durch Rundung der Bemessungsgrundlagen auf volle Euro.</p>}
                  {report && <div className="col-span-full flex flex-wrap gap-2 pt-1">
                    {comparison ? <Badge variant="outline" className="border-dashed">Vergleich: {method === "soll" ? "Soll" : "Ist"}, {frequency === "quarter" ? "vierteljährlich" : "monatlich"}</Badge> : <FilingBadge state={state} />}
                    <Badge variant="outline">{report.draft_booking_count > 0 ? `inkl. ${report.draft_booking_count} ${report.draft_booking_count === 1 ? "Entwurf" : "Entwürfe"}` : "nur festgeschrieben"}</Badge>
                    {report.blocking_issues.length > 0 && <Badge variant="destructive">{report.blocking_issues.length} {report.blocking_issues.length === 1 ? "Prüfhinweis" : "Prüfhinweise"}</Badge>}
                  </div>}
                  <CardAction className="flex gap-2 pt-2 col-start-1 row-span-1 row-start-auto justify-self-start @md/card-header:col-start-2 @md/card-header:row-span-3 @md/card-header:row-start-1 @md/card-header:justify-self-end @md/card-header:pt-0">
                    <RefreshButton label="Neu berechnen" hint="Neu berechnen" refreshing={resource.refreshing} onClick={recalculate} />
                    <Button id="review-ustva" className="h-auto min-h-9 max-w-full whitespace-normal" disabled={!report} onClick={(event) => openReview(event.currentTarget)}><FileTextIcon data-icon="inline-start" />{comparison ? "Formular und Quellen" : "Abgabe und Formular"}</Button>
                  </CardAction>
                </CardHeader>
              </Card>
              {missing === "lock" && <Alert><AlertCircleIcon /><AlertTitle>Übermittelt, aber noch nicht gesperrt</AlertTitle><AlertDescription>
                <p>Sperre {openMonths.length === 1 ? "den Monat" : "die Monate"}, damit die gemeldeten Zahlen gleich bleiben.</p>
                <div className="flex flex-wrap gap-2 pt-1">{openMonths.map((month) => <Link key={month} href={`/bookkeeping?tab=months&month=${month}`} className={cn(buttonVariants({ variant: "outline", size: "sm" }), "text-foreground no-underline!")}>{formatMonth(month)}</Link>)}</div>
              </AlertDescription></Alert>}
              {missing === "record" && <Alert><AlertCircleIcon /><AlertTitle>Gesperrt, aber keine Übermittlung erfasst</AlertTitle><AlertDescription>
                <p>Alle Monate sind gesperrt. Übermittle die Voranmeldung und erfasse danach das Protokoll.</p>
                <Button variant="outline" size="sm" className="mt-1 w-fit" disabled={!report} onClick={(event) => openReview(event.currentTarget)}>Abgabe und Formular</Button>
              </AlertDescription></Alert>}
              {resource.error ? <Alert variant="destructive"><AlertCircleIcon /><AlertTitle>Berechnung nicht verfügbar</AlertTitle><AlertDescription>{resource.error}<Button variant="outline" className="mt-2 w-fit" onClick={() => setRevision((current) => current + 1)}>Erneut versuchen</Button></AlertDescription></Alert>
                : !report ? <div role="status" aria-label="Umsatzsteuer wird berechnet" className="flex flex-col gap-3 rounded-xl border p-4"><Skeleton className="h-10 w-full" />{Array.from({ length: 8 }, (_, index) => <Skeleton key={index} className="h-12 w-full" />)}</div>
                  : <>
                    {report.blocking_issues.length > 0 && <Alert variant="destructive"><AlertCircleIcon /><AlertTitle>{report.blocking_issues.length} {report.blocking_issues.length === 1 ? "offener Prüfhinweis" : "offene Prüfhinweise"}</AlertTitle><AlertDescription>Die Berechnung ist unvollständig.<Button variant="outline" className="mt-2 w-fit" onClick={(event) => openReview(event.currentTarget)}>Prüfhinweise ansehen</Button></AlertDescription></Alert>}
                    {report.draft_booking_count > 0 && <Alert role="note"><InfoIcon /><AlertTitle>{report.draft_booking_count} {report.draft_booking_count === 1 ? "Entwurf ist" : "Entwürfe sind"} eingerechnet</AlertTitle><AlertDescription>
                      <p>Aus Entwürfen: {formatMinor(report.draft_totals.kz83_balance)}. Aus festgeschriebenen Buchungen: {formatMinor(report.locked_totals.kz83_balance)}. Entwürfe werden festgeschrieben, wenn du ihren Monat sperrst.</p>
                      <Link href="/bookkeeping?tab=months" className={cn(buttonVariants({ variant: "outline" }), "mt-2 w-fit text-foreground no-underline!")}>Zur Monatsübersicht</Link>
                    </AlertDescription></Alert>}
                    {report.source_rows.length === 0 && !report.monthly_services?.sources.length && <p role="status" className="text-sm text-muted-foreground">In diesem Zeitraum gibt es keine Buchungen. Alle Positionen stehen auf 0,00 €.</p>}
                    <UstvaTable report={report} label={label} />
                  </>}
            </TabsContent>}
          </Tabs>
          </>}
        </TabsContent>
        <TabsContent value="deadlines" className="min-w-0"><DeadlinesSection /></TabsContent>
        <TabsContent value="forecast" className="min-w-0"><ForecastSection initialYear={initialYear} /></TabsContent>
        <TabsContent value="balance" className="min-w-0"><BalanceSection userId={userId} initialYear={initialYear} company={company} /></TabsContent>
        <TabsContent value="euer" className="min-w-0"><EuerSection userId={userId} initialYear={initialYear} company={company} /></TabsContent>
        {company && <>
          <TabsContent value="capital" className="min-w-0"><CapitalAccountsSection userId={userId} initialYear={initialYear} company={company} /></TabsContent>
          <TabsContent value="appropriation" className="min-w-0"><AppropriationSection userId={userId} initialYear={initialYear} company={company} /></TabsContent>
        </>}
        <TabsContent value="z3" className="min-w-0"><Z3ExportSection userId={userId} /></TabsContent>
      </Tabs>}
      {report && review?.key === reviewKey && <UstvaReview key={reviewKey} userId={userId} report={report} label={label} opener={review.opener} onClosed={() => setReview(null)}
        owner={filings.owner} filings={filings.filings} locked={filings.locked} state={state} comparison={comparison} onRecorded={() => setFilingsRevision((current) => current + 1)}
        onStale={() => { recalculate(); requestAnimationFrame(() => document.getElementById("review-ustva")?.focus()) }} />}
    </div>
  )
}
