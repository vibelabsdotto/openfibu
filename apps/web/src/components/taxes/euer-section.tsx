"use client"

import { Fragment, useEffect, useState } from "react"
import Link from "@/lib/navigation"
import { cn } from "cn"
import { AlertCircleIcon, ChevronLeftIcon, ChevronRightIcon, InfoIcon, RefreshCwIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ButtonGroup } from "@/components/ui/button-group"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Field, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { bookkeepingIssue, type BookkeepingOwner } from "@/lib/bookkeeping-api"
import { formatDate, formatMinor } from "@/lib/format"
import { readEuer, taxReportError, type EuerForm, type EuerReport } from "@/lib/tax-reports"
import { ReportSession } from "./report-session"
import { profitMethodText, type ActiveForm } from "@/lib/company-form"

export function EuerSection({ userId, initialYear, company }: { userId: string; initialYear: number; company?: ActiveForm | null }) {
  return <ReportSession userId={userId}>{(owner) => <EuerView owner={owner} initialYear={initialYear} company={company} />}</ReportSession>
}

function EuerView({ owner, initialYear, company }: { owner: BookkeepingOwner; initialYear: number; company?: ActiveForm | null }) {
  const [year, setYear] = useState(String(initialYear))
  const [revision, setRevision] = useState(0)
  const validYear = /^\d{4}$/.test(year) && Number(year) > 0
  const step = (delta: number) => setYear((value) => /^\d{4}$/.test(value) ? String(Math.min(9999, Math.max(1, Number(value) + delta))).padStart(4, "0") : String(initialYear))
  return <section className="flex min-w-0 flex-col gap-5" aria-labelledby="euer-title">
    <Card className={cn("min-w-0 gap-0 pb-0", !validYear && "[&>[data-slot=card-header]]:border-b-0")}>
      <CardHeader className="border-b">
        <CardTitle id="euer-title" className="col-start-1 flex flex-wrap items-center gap-2 hyphens-auto"><h2>Einnahmenüberschussrechnung{validYear ? ` ${year}` : ""}</h2><Badge variant="outline">Für Einnahmen-Überschuss-Rechner</Badge></CardTitle>
        <CardDescription className="col-start-1">Basis: nur festgeschrieben, nach Zahlungseingang und -ausgang. {company ? profitMethodText(company) : "Kapitalgesellschaften wie UG und GmbH bilanzieren, für sie gilt Bilanz und GuV."}</CardDescription>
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
  </section>
}

const accountLabel = (account: string) => /^\d+$/.test(account) ? `Konto ${account}` : account

/** Official lines with everything that still needs a decision. */
function OfficialLines({ report, form }: { report: EuerReport; form: EuerForm }) {
  const groups = [
    { key: "income", label: "Betriebseinnahmen", sum: form.income },
    { key: "expense", label: "Betriebsausgaben", sum: form.expenses },
  ]
  return <div className="flex min-w-0 flex-col gap-4 border-t pt-4">
    <div className="px-4">
      <h3 className="font-medium">Zeilen der Anlage EÜR {form.year}</h3>
      <p className="text-sm text-muted-foreground">Zum Abtippen in ELSTER. Zeilen aus: <a href={form.source.url} target="_blank" rel="noreferrer" className="underline underline-offset-4">{form.source.title}</a></p>
    </div>
    {(form.open.length > 0 || form.notes.length > 0) && <div className="px-4"><Alert role="note"><InfoIcon /><AlertTitle>Noch zu klären</AlertTitle><AlertDescription>
      {form.notes.map((note) => <p key={note}>{note}</p>)}
      {form.open.length > 0 && <><p>Diese Konten passen nicht eindeutig in eine Zeile und fehlen in den Summen:</p>
        <ul className="flex w-full flex-col gap-1">{form.open.map((line) => <li key={line.account} className="flex justify-between gap-4"><span className="min-w-0 break-words">{accountLabel(line.account)}, {line.name}</span><span className="tabular-nums">{formatMinor(line.amount)}</span></li>)}</ul></>}
    </AlertDescription></Alert></div>}
    <Table aria-label={`Zeilen der Anlage EÜR ${form.year}`}>
      <TableHeader><TableRow><TableHead className="w-16 pl-4">Zeile</TableHead><TableHead>Bezeichnung</TableHead><TableHead className="pr-4 text-right">Betrag</TableHead></TableRow></TableHeader>
      <TableBody>{groups.map((group) => <Fragment key={group.key}>
        <TableRow className="hover:bg-transparent"><TableCell colSpan={2} className="bg-muted/50 px-4 font-medium">{group.label}</TableCell><TableCell className="bg-muted/50 pr-4 text-right font-medium tabular-nums">{formatMinor(group.sum)}</TableCell></TableRow>
        {form.lines.filter((line) => line.section === group.key).map((line) => <TableRow key={line.line}>
          <TableCell className="pl-4 align-top tabular-nums">{line.line}</TableCell>
          <TableCell className="max-w-0 whitespace-normal"><span className="break-words hyphens-auto">{line.title}</span><span className="mt-0.5 block text-xs text-muted-foreground">Kennzahl {line.code}{line.not_deductible !== 0 && `, nicht abziehbar ${formatMinor(line.not_deductible)}`}</span></TableCell>
          <TableCell className="pr-4 text-right align-top tabular-nums">{formatMinor(line.amount)}</TableCell>
        </TableRow>)}
      </Fragment>)}</TableBody>
      <TableFooter><TableRow><TableCell colSpan={2} className="whitespace-normal pl-4">{form.result < 0 ? "Verlust" : "Gewinn"} nach diesen Zeilen</TableCell><TableCell className="pr-4 text-right tabular-nums">{formatMinor(form.result)}</TableCell></TableRow></TableFooter>
    </Table>
    {!!report.partners?.length && <div className="px-4 pb-4">
      <h3 className="font-medium">Anteile am Ergebnis</h3>
      <p className="text-sm text-muted-foreground">Verteilt nach dem Stand am Jahresende.</p>
      <dl className="divide-y">{report.partners.map((partner) => <div key={partner.id} className="flex justify-between gap-4 py-2 text-sm"><dt className="min-w-0 break-words">{partner.name}</dt><dd className="tabular-nums">{formatMinor(partner.amount)}</dd></div>)}</dl>
    </div>}
  </div>
}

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
      {(issues > 0 || report.skipped_foreign > 0 || empty || !!report.ten_day_rule?.length) && <div className="flex flex-col gap-3 px-4 pt-4">
        {issues > 0 && <Alert variant="destructive"><AlertCircleIcon /><AlertTitle>Berechnung unvollständig</AlertTitle><AlertDescription><p>Diese Vorgänge brauchen eine Prüfung. Bis dahin sind die Beträge kein vollständiges Ergebnis.</p><ul className="flex max-h-64 w-full flex-col gap-3 overflow-auto">{report.blocking_issues.map((issue, index) => <li key={`${issue.id}:${issue.reason}:${index}`} className="flex flex-wrap items-center gap-x-2 break-words"><span>{bookkeepingIssue(issue.reason)}</span><Link href={`/bookkeeping?booking=${encodeURIComponent(issue.id)}`} className="text-xs underline underline-offset-4">Buchung öffnen</Link></li>)}</ul></AlertDescription></Alert>}
        {report.skipped_foreign > 0 && <Alert role="note"><InfoIcon /><AlertTitle>{report.skipped_foreign} {report.skipped_foreign === 1 ? "Vorgang" : "Vorgänge"} in Fremdwährung</AlertTitle><AlertDescription>Die Vorschau rechnet nur in EUR und rechnet Währungen nicht automatisch um. Prüfe diese Vorgänge gesondert.</AlertDescription></Alert>}
        {!!report.ten_day_rule?.length && <Alert role="note"><InfoIcon /><AlertTitle>Umsatzsteuer rund um den Jahreswechsel</AlertTitle><AlertDescription><ul className="flex w-full flex-col gap-2">{report.ten_day_rule.map((note) => <li key={note.booking_id}><Link href={`/bookkeeping?booking=${encodeURIComponent(note.booking_id)}`} className="underline underline-offset-4">{formatDate(note.date)}, {formatMinor(note.amount)}</Link>: {note.message}</li>)}</ul></AlertDescription></Alert>}
        {empty && <Empty className="border"><EmptyHeader><EmptyTitle>Keine Positionen für {report.year}</EmptyTitle><EmptyDescription>{issues ? "Kläre zuerst die offenen Prüfhinweise. Fehlende Positionen heißen nicht, dass es keine Vorgänge gibt." : "Noch keine festgeschriebenen Zahlungen. Entwürfe zählen, sobald ihr Monat gesperrt ist."}</EmptyDescription></EmptyHeader></Empty>}
      </div>}
      <Table aria-label={`EÜR ${report.year}`}>
        <TableHeader><TableRow><TableHead className="pl-4">Position</TableHead><TableHead className="pr-4 text-right">Betrag</TableHead></TableRow></TableHeader>
        <TableBody>{groups.map((group) => <Fragment key={group.key}>
          <TableRow className="hover:bg-transparent"><TableCell colSpan={2} className="bg-muted/50 px-4 font-medium">{group.label}</TableCell></TableRow>
          {group.lines.length ? group.lines.map((line) => <TableRow key={line.account}><TableCell className="max-w-0 whitespace-normal px-4"><span className="break-words">{line.name}</span><span className="mt-0.5 block break-all text-xs text-muted-foreground">{accountLabel(line.account)}</span></TableCell><TableCell className="pr-4 text-right tabular-nums">{formatMinor(line.amount)}</TableCell></TableRow>)
            : <TableRow><TableCell colSpan={2} className="whitespace-normal px-4 text-muted-foreground">Keine Positionen</TableCell></TableRow>}
        </Fragment>)}</TableBody>
        <TableFooter>
          <TableRow><TableCell className="whitespace-normal pl-4 font-normal">Summe Betriebseinnahmen</TableCell><TableCell className="pr-4 text-right font-normal tabular-nums">{formatMinor(report.totals.einnahmen)}</TableCell></TableRow>
          <TableRow><TableCell className="whitespace-normal pl-4 font-normal">Summe Betriebsausgaben</TableCell><TableCell className="pr-4 text-right font-normal tabular-nums">{formatMinor(report.totals.ausgaben)}</TableCell></TableRow>
          <TableRow><TableCell className="whitespace-normal pl-4">{empty ? "Ergebnis" : issues ? "Ergebnis, unvollständig" : report.totals.ergebnis < 0 ? "Verlust" : "Gewinn"}</TableCell><TableCell className="pr-4 text-right tabular-nums">{empty ? <span className="text-sm font-normal text-muted-foreground">Noch keine festgeschriebenen Zahlungen</span> : formatMinor(report.totals.ergebnis)}</TableCell></TableRow>
        </TableFooter>
      </Table>
      {report.form && !empty && <OfficialLines report={report} form={report.form} />}
    </CardContent>
  </>
}
