"use client"

import { Fragment, useEffect, useState } from "react"
import Link from "@/lib/navigation"
import { AlertCircleIcon, ChevronLeftIcon, ChevronRightIcon, RefreshCwIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { ButtonGroup } from "@/components/ui/button-group"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import type { BookkeepingOwner } from "@/lib/bookkeeping-api"
import { formatDate, formatMinor } from "@/lib/format"
import { readBalanceReports, taxReportError, type BalanceGroup, type BalanceSheet, type IncomeStatement } from "@/lib/tax-reports"
import { FormStatementsView } from "./form-statements"
import { ReportSession } from "./report-session"
import type { ActiveForm } from "./use-company-form"

const berlinToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date())

/** Laufendes Jahr: Stand heute. Abgelaufene Jahre: Bilanzstichtag 31.12. */
const reportDay = (year: number) => { const today = berlinToday(); return `${year}-12-31` < today ? `${year}-12-31` : today }

export function BalanceSection({ userId, initialYear, company }: { userId: string; initialYear: number; company: ActiveForm | null | undefined }) {
  return <ReportSession userId={userId}>{(owner) => company === undefined ? <div role="status" aria-label="Bilanz und GuV werden geladen"><Skeleton className="h-64 w-full" /></div>
    : company ? <FormStatementsView owner={owner} company={company} initialYear={initialYear} general={(year, retry) => <BalanceResult key={year} owner={owner} year={year} asOf={reportDay(year)} onRetry={retry} />} />
      : <BalanceView owner={owner} initialYear={initialYear} />}</ReportSession>
}

function BalanceView({ owner, initialYear }: { owner: BookkeepingOwner; initialYear: number }) {
  const [year, setYear] = useState(initialYear)
  const [revision, setRevision] = useState(0)
  const today = berlinToday()
  const asOf = reportDay(year)
  return <section className="flex min-w-0 flex-col gap-5" aria-labelledby="balance-title">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="balance-title" className="text-lg font-semibold">Bilanz und GuV {year}</h2>
          <Badge variant="outline">Vorläufig</Badge>
        </div>
        <p className="text-sm text-muted-foreground">Für bilanzierende Unternehmen wie UG und GmbH. Stand {formatDate(asOf)}.</p>
      </div>
      <div className="flex items-center gap-2">
        <ButtonGroup aria-label="Geschäftsjahr">
          <Button variant="outline" size="icon" aria-label="Vorjahr" onClick={() => setYear((value) => value - 1)}><ChevronLeftIcon /></Button>
          <Button variant="outline" className="tabular-nums" tabIndex={-1} aria-live="polite">{year}</Button>
          <Button variant="outline" size="icon" aria-label="Folgejahr" disabled={`${year + 1}-01-01` > today} onClick={() => setYear((value) => value + 1)}><ChevronRightIcon /></Button>
        </ButtonGroup>
        <Tooltip>
          <TooltipTrigger render={<Button variant="outline" size="icon" aria-label="Neu berechnen" onClick={() => setRevision((value) => value + 1)} />}><RefreshCwIcon /></TooltipTrigger>
          <TooltipContent>Neu berechnen</TooltipContent>
        </Tooltip>
      </div>
    </div>
    <BalanceResult key={`${year}:${asOf}:${revision}`} owner={owner} year={year} asOf={asOf} onRetry={() => setRevision((value) => value + 1)} />
  </section>
}

function BalanceResult({ owner, year, asOf, onRetry }: { owner: BookkeepingOwner; year: number; asOf: string; onRetry: () => void }) {
  const [result, setResult] = useState<{ sheet?: BalanceSheet; income?: IncomeStatement; drafts?: number | null; error?: string } | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20000)])
    readBalanceReports(owner, year, asOf, signal)
      .then((data) => { if (!controller.signal.aborted) setResult(data) })
      .catch((cause: unknown) => { if (!controller.signal.aborted) setResult({ error: taxReportError(cause) }) })
    return () => controller.abort()
  }, [owner, year, asOf])
  if (!result) return <div role="status" aria-label="Bilanz und GuV werden geladen" className="grid gap-5 lg:grid-cols-2"><Skeleton className="h-64 w-full" /><Skeleton className="h-64 w-full" /></div>
  if (!result.sheet || !result.income) return <Alert variant="destructive"><AlertCircleIcon /><AlertTitle>Bilanz und GuV nicht verfügbar</AlertTitle><AlertDescription>{result.error}<Button variant="outline" className="mt-2 w-fit" onClick={onRetry}>Erneut versuchen</Button></AlertDescription></Alert>
  const { sheet, income, drafts } = result
  const difference = sheet.aktiva.total - sheet.passiva.total
  const foreign = Math.max(sheet.skipped_foreign, income.skipped_foreign)
  return <>
    <div className="flex flex-col gap-2">
      <p className="text-sm">
        <span className="font-medium">Basis: nur festgeschrieben.</span>{" "}
        <span className="text-muted-foreground">{drafts ? `${drafts} ${drafts === 1 ? "Entwurf" : "Entwürfe"} aus ${year} ${drafts === 1 ? "ist" : "sind"} nicht enthalten. Sie zählen, sobald ihr Monat gesperrt ist.` : drafts === 0 ? "Es gibt keine offenen Entwürfe." : ""}</span>
        {!!drafts && <Link href="/bookkeeping?tab=months" className={`${buttonVariants({ variant: "link" })} h-auto px-1`}>Zur Monatsübersicht</Link>}
      </p>
      {foreign > 0 && <p className="text-sm text-muted-foreground">{foreign} {foreign === 1 ? "Buchung" : "Buchungen"} in Fremdwährung ohne EUR-Betrag sind nicht enthalten.</p>}
    </div>
    <div className="grid min-w-0 items-start gap-5 lg:grid-cols-2">
      <Card className="min-w-0 gap-0 pb-0">
        <CardHeader className="border-b">
          <CardTitle><h3>Gewinn- und Verlustrechnung</h3></CardTitle>
          <CardDescription>{formatDate(income.from)} bis {formatDate(income.to)}</CardDescription>
          <CardAction className="text-right">
            <p className="text-xs text-muted-foreground">{income.ergebnis < 0 ? "Jahresfehlbetrag" : "Jahresüberschuss"}</p>
            <p className="text-lg font-semibold tabular-nums">{formatMinor(income.ergebnis)}</p>
          </CardAction>
        </CardHeader>
        <CardContent className="px-0">
          {income.erloese.lines.length === 0 && income.aufwendungen.lines.length === 0
            ? <p className="px-4 py-6 text-sm text-muted-foreground">Noch keine festgeschriebenen Erlöse oder Aufwendungen in {year}.</p>
            : <Table aria-label={`GuV ${year}`}>
              <TableHeader><TableRow><TableHead className="pl-4">Konto</TableHead><TableHead className="pr-4 text-right">Betrag</TableHead></TableRow></TableHeader>
              {[{ key: "erloese", label: "Erlöse", part: income.erloese }, { key: "aufwand", label: "Aufwendungen", part: income.aufwendungen }].map((group) => <TableBody key={group.key}>
                <TableRow className="hover:bg-transparent"><TableCell colSpan={2} className="bg-muted/50 px-4 font-medium">{group.label}</TableCell></TableRow>
                {group.part.lines.length ? group.part.lines.map((line) => <TableRow key={line.account}>
                  <TableCell className="max-w-0 whitespace-normal px-4"><span className="break-words">{line.name}</span><span className="block text-xs text-muted-foreground tabular-nums">{line.account}</span></TableCell>
                  <TableCell className="pr-4 text-right tabular-nums">{formatMinor(line.amount)}</TableCell>
                </TableRow>) : <TableRow><TableCell colSpan={2} className="px-4 text-muted-foreground">Keine</TableCell></TableRow>}
                <TableRow className="hover:bg-transparent"><TableCell className="px-4 text-muted-foreground">Summe {group.label}</TableCell><TableCell className="pr-4 text-right tabular-nums">{formatMinor(group.part.total)}</TableCell></TableRow>
              </TableBody>)}
              <TableFooter><TableRow><TableCell className="pl-4">{income.ergebnis < 0 ? "Jahresfehlbetrag" : "Jahresüberschuss"}</TableCell><TableCell className="pr-4 text-right tabular-nums">{formatMinor(income.ergebnis)}</TableCell></TableRow></TableFooter>
            </Table>}
        </CardContent>
      </Card>
      <Card className="min-w-0 gap-0 pb-0">
        <CardHeader className="border-b">
          <CardTitle><h3>Bilanz</h3></CardTitle>
          <CardDescription>Zum {formatDate(sheet.as_of)}</CardDescription>
          <CardAction className="text-right">
            <p className="text-xs text-muted-foreground">Bilanzsumme</p>
            <p className="text-lg font-semibold tabular-nums">{formatMinor(sheet.aktiva.total)}</p>
          </CardAction>
        </CardHeader>
        <CardContent className="px-0">
          <Table aria-label={`Bilanz zum ${formatDate(sheet.as_of)}`}>
            <TableHeader><TableRow><TableHead className="pl-4">Posten</TableHead><TableHead className="pr-4 text-right">Betrag</TableHead></TableRow></TableHeader>
            <BalanceSide label="Aktiva" groups={sheet.aktiva.groups} total={sheet.aktiva.total} />
            <BalanceSide label="Passiva" groups={sheet.passiva.groups} total={sheet.passiva.total} />
          </Table>
          {difference !== 0 && <p className="border-t px-4 py-3 text-sm text-destructive">Aktiva und Passiva weichen um {formatMinor(difference)} voneinander ab. Prüfe die Buchungen auf fehlende Gegenkonten.</p>}
        </CardContent>
      </Card>
    </div>
  </>
}

function BalanceSide({ label, groups, total }: { label: string; groups: BalanceGroup[]; total: number }) {
  const shown = groups.filter((group) => group.total !== 0 || group.key === "jahresergebnis")
  return <TableBody>
    <TableRow className="hover:bg-transparent"><TableCell colSpan={2} className="bg-muted/50 px-4 font-medium">{label}</TableCell></TableRow>
    {shown.length ? shown.map((group) => <Fragment key={group.key}>
      <TableRow>
        <TableCell className="max-w-0 whitespace-normal px-4"><span className="break-words">{group.label}</span>
          {group.accounts.length > 0 && <span className="block text-xs break-words text-muted-foreground tabular-nums">{group.accounts.filter((account) => account.number).map((account) => account.number).join(", ")}</span>}
        </TableCell>
        <TableCell className="pr-4 text-right tabular-nums">{formatMinor(group.total)}</TableCell>
      </TableRow>
    </Fragment>) : <TableRow><TableCell colSpan={2} className="px-4 text-muted-foreground">Keine</TableCell></TableRow>}
    <TableRow className="hover:bg-transparent"><TableCell className="px-4 text-muted-foreground">Summe {label}</TableCell><TableCell className="pr-4 text-right font-medium tabular-nums">{formatMinor(total)}</TableCell></TableRow>
  </TableBody>
}
