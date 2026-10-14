"use client"

import { Fragment, useEffect, useState } from "react"
import { cn } from "cn"
import { AlertCircleIcon, ChevronLeftIcon, ChevronRightIcon, InfoIcon, RefreshCwIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ButtonGroup } from "@/components/ui/button-group"
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Field, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { bookkeepingIssue, type BookkeepingOwner } from "@/lib/bookkeeping-api"
import { formatMoney } from "@/lib/invoices"
import { readEuer, taxReportError, type EuerReport } from "@/lib/tax-reports"
import { ReportSession } from "./report-session"

export function EuerSection({ userId, initialYear }: { userId: string; initialYear: number }) {
  return <ReportSession userId={userId}>{(owner) => <EuerView owner={owner} initialYear={initialYear} />}</ReportSession>
}

function EuerView({ owner, initialYear }: { owner: BookkeepingOwner; initialYear: number }) {
  const [year, setYear] = useState(String(initialYear))
  const [revision, setRevision] = useState(0)
  const validYear = /^\d{4}$/.test(year) && Number(year) > 0
  const step = (delta: number) => setYear((value) => /^\d{4}$/.test(value) ? String(Math.min(9999, Math.max(1, Number(value) + delta))).padStart(4, "0") : String(initialYear))
  return <section className="flex min-w-0 flex-col gap-5" aria-labelledby="euer-title">
    <Card className={cn("min-w-0 gap-0 pb-0", !validYear && "[&>[data-slot=card-header]]:border-b-0")}>
      <CardHeader className="border-b">
        <CardTitle id="euer-title" className="col-start-1 hyphens-auto"><h2>Einnahmenüberschussrechnung{validYear ? ` ${year}` : ""}</h2></CardTitle>
        <CardDescription className="col-start-1">Gewinn oder Verlust aus den unterstützten, festgeschriebenen Buchungen. Entwürfe zählen nicht mit.</CardDescription>
        <CardAction className="flex items-start gap-2 pt-2 col-start-1 row-span-1 row-start-auto justify-self-start @md/card-header:col-start-2 @md/card-header:row-span-2 @md/card-header:row-start-1 @md/card-header:justify-self-end @md/card-header:pt-0">
          <Field data-invalid={!validYear} className="w-auto gap-1">
            <FieldLabel htmlFor="euer-year" className="sr-only">Kalenderjahr</FieldLabel>
            <ButtonGroup>
              <Button variant="outline" size="icon" aria-label="Vorjahr" onClick={() => step(-1)}><ChevronLeftIcon /></Button>
              <Input id="euer-year" inputMode="numeric" maxLength={4} className="w-16 text-center tabular-nums" value={year} aria-invalid={!validYear} aria-describedby={validYear ? undefined : "euer-year-error"} onChange={(event) => setYear(event.target.value)} />
              <Button variant="outline" size="icon" aria-label="Folgejahr" onClick={() => step(1)}><ChevronRightIcon /></Button>
            </ButtonGroup>
          </Field>
          <Tooltip>
            <TooltipTrigger render={<Button variant="outline" size="icon" aria-label="Neu berechnen" disabled={!validYear} onClick={() => setRevision((value) => value + 1)} />}><RefreshCwIcon /></TooltipTrigger>
            <TooltipContent>Neu berechnen</TooltipContent>
          </Tooltip>
        </CardAction>
        {!validYear && <FieldError id="euer-year-error" className="col-span-full">Gib ein Jahr mit vier Ziffern ein, zum Beispiel {initialYear}.</FieldError>}
      </CardHeader>
      {validYear && <EuerResult key={`${year}:${revision}`} owner={owner} year={Number(year)} onRetry={() => setRevision((value) => value + 1)} />}
    </Card>
    <Alert role="note"><InfoIcon /><AlertTitle>Arbeitspapier, kein Jahresabschluss</AlertTitle><AlertDescription>Keine Steuererklärung und kein HGB-Jahresabschluss. Eine UG braucht trotz EÜR eine Bilanz mit GuV.</AlertDescription></Alert>
  </section>
}

const accountLabel = (account: string) => /^\d+$/.test(account) ? `Konto ${account}` : account

function EuerResult({ owner, year, onRetry }: { owner: BookkeepingOwner; year: number; onRetry: () => void }) {
  const [result, setResult] = useState<{ report?: EuerReport; error?: string } | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 20000)
    let active = true
    readEuer(owner, year, controller.signal).then((report) => {
      if (active) setResult({ report })
    }).catch((error: unknown) => {
      if (active) setResult({ error: taxReportError(error) })
    }).finally(() => clearTimeout(timeout))
    return () => { active = false; clearTimeout(timeout); controller.abort() }
  }, [owner, year])
  if (!result) return <CardContent role="status" aria-label={`EÜR ${year} wird geladen`} className="flex flex-col gap-3 py-4"><Skeleton className="h-10 w-full" /><Skeleton className="h-48 w-full" /></CardContent>
  if (!result.report) return <CardContent className="py-4"><Alert variant="destructive"><AlertCircleIcon /><AlertTitle>EÜR nicht verfügbar</AlertTitle><AlertDescription>{result.error}<Button variant="outline" className="mt-2 w-fit" onClick={onRetry}>Erneut versuchen</Button></AlertDescription></Alert></CardContent>
  const report = result.report
  const groups = [
    { key: "einnahmen", label: "Betriebseinnahmen", lines: report.einnahmen },
    { key: "ausgaben", label: "Betriebsausgaben", lines: report.ausgaben },
    { key: "sonstige", label: "Sonstige Positionen", lines: report.sonstige },
  ]
  const empty = groups.every((group) => group.lines.length === 0)
  const issues = report.blocking_issues.length
  return <>
    <CardContent className="flex min-w-0 flex-col gap-4 px-0" aria-live="polite">
      {(issues > 0 || report.skipped_foreign > 0 || empty) && <div className="flex flex-col gap-3 px-4 pt-4">
        {issues > 0 && <Alert variant="destructive"><AlertCircleIcon /><AlertTitle>Berechnung unvollständig</AlertTitle><AlertDescription><p>Diese Vorgänge brauchen eine Prüfung. Bis dahin sind die Beträge kein vollständiges Ergebnis.</p><ul className="flex max-h-64 w-full flex-col gap-3 overflow-auto">{report.blocking_issues.map((issue, index) => <li key={`${issue.id}:${issue.reason}:${index}`} className="break-words"><span>{bookkeepingIssue(issue.reason)}</span><span className="block break-all font-mono text-xs">Vorgang {issue.id}</span><span className="block break-all font-mono text-xs">{issue.reason}</span></li>)}</ul></AlertDescription></Alert>}
        {report.skipped_foreign > 0 && <Alert role="note"><InfoIcon /><AlertTitle>{report.skipped_foreign} {report.skipped_foreign === 1 ? "Vorgang" : "Vorgänge"} in Fremdwährung</AlertTitle><AlertDescription>Die Vorschau rechnet nur in EUR und rechnet Währungen nicht automatisch um. Prüfe diese Vorgänge gesondert.</AlertDescription></Alert>}
        {empty && <Empty className="border"><EmptyHeader><EmptyTitle>Keine Positionen für {report.year}</EmptyTitle><EmptyDescription>{issues ? "Kläre zuerst die offenen Prüfhinweise. Fehlende Positionen heißen nicht, dass es keine Vorgänge gibt." : "Entwürfe zählen erst mit, wenn sie festgeschrieben sind. Die Summen stehen auf 0,00 €."}</EmptyDescription></EmptyHeader></Empty>}
      </div>}
      <Table aria-label={`EÜR ${report.year}`}>
        <TableHeader><TableRow><TableHead className="pl-4">Position</TableHead><TableHead className="pr-4 text-right">Betrag</TableHead></TableRow></TableHeader>
        <TableBody>{groups.map((group) => <Fragment key={group.key}>
          <TableRow className="hover:bg-transparent"><TableCell colSpan={2} className="bg-muted/50 px-4 font-medium">{group.label}</TableCell></TableRow>
          {group.lines.length ? group.lines.map((line) => <TableRow key={line.account}><TableCell className="max-w-0 whitespace-normal px-4"><span className="break-words">{line.name}</span><span className="mt-0.5 block break-all text-xs text-muted-foreground">{accountLabel(line.account)}</span></TableCell><TableCell className="pr-4 text-right tabular-nums">{formatMoney(line.amount)}</TableCell></TableRow>)
            : <TableRow><TableCell colSpan={2} className="whitespace-normal px-4 text-muted-foreground">Keine Positionen</TableCell></TableRow>}
        </Fragment>)}</TableBody>
        <TableFooter>
          <TableRow><TableCell className="whitespace-normal pl-4 font-normal">Summe Betriebseinnahmen</TableCell><TableCell className="pr-4 text-right font-normal tabular-nums">{formatMoney(report.totals.einnahmen)}</TableCell></TableRow>
          <TableRow><TableCell className="whitespace-normal pl-4 font-normal">Summe Betriebsausgaben</TableCell><TableCell className="pr-4 text-right font-normal tabular-nums">{formatMoney(report.totals.ausgaben)}</TableCell></TableRow>
          <TableRow><TableCell className="whitespace-normal pl-4">Ergebnis inklusive sonstiger Positionen<span className="block text-xs font-normal text-muted-foreground">{issues ? "Unvollständige Rechenvorschau" : report.totals.ergebnis < 0 ? "Verlust" : "Gewinn"}</span></TableCell><TableCell className="pr-4 text-right tabular-nums">{formatMoney(report.totals.ergebnis)}</TableCell></TableRow>
        </TableFooter>
      </Table>
    </CardContent>
    <CardFooter className="flex-wrap gap-2 text-xs text-muted-foreground">
      <Badge variant={issues ? "destructive" : "secondary"}>{issues ? "Unvollständige Vorschau" : "Vorschau"}</Badge>
      <span className="min-w-0 break-all">Rechenversion {report.calculator_version}</span>
    </CardFooter>
  </>
}
