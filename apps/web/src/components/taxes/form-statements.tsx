"use client"

import { Fragment, useState, type ReactNode } from "react"
import { AlertCircleIcon, InfoIcon, PrinterIcon } from "lucide-react"
import { RefreshButton } from "@/components/refresh-button"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useBookkeepingResource } from "@/components/bookkeeping/use-bookkeeping-resource"
import { reportPath, type AccountShare, type IncomeLine, type SizeClass, type StatementLine, type Statements } from "@/lib/appropriations"
import { bookkeepingIssue, type BookkeepingOwner } from "@/lib/bookkeeping-api"
import { formatDate, formatMinor } from "@/lib/format"
import { cn } from "@/lib/utils"
import { DraftSwitch, ReportHeading } from "./report-year"
import { profitMethodText, type ActiveForm } from "./use-company-form"

const sizes: Record<SizeClass, string> = { micro: "Kleinst", small: "Klein", medium: "Mittelgroß", large: "Groß" }

/** Balance sheet and income statement in the order of the legal form.
 * `general` shows the years before the first state of the company. */
export function FormStatementsView({ owner, company, initialYear, general }: { owner: BookkeepingOwner; company: ActiveForm; initialYear: number; general: (year: number, retry: () => void) => ReactNode }) {
  const [year, setYear] = useState(company.state.fiscal_year?.year ?? initialYear)
  const [drafts, setDrafts] = useState(false)
  const [full, setFull] = useState(false)
  const [revision, setRevision] = useState(0)
  const path = reportPath("/v1/reports/statements", year, { include_drafts: String(drafts), layout: full ? "full" : "statutory" })
  const report = useBookkeepingResource<Statements>(owner, path, revision)
  const beforeProfile = report.error === bookkeepingIssue("profile_missing_for_year")
  const data = report.data
  const size = data?.size_class
  const shortened = size?.applied === "micro" || size?.applied === "small"
  const loss = (data?.figures.result ?? 0) < 0
  const retry = () => setRevision((value) => value + 1)
  return <section className="flex min-w-0 flex-col gap-5" aria-labelledby="balance-title" data-print-area>
    <ReportHeading id="balance-title" title="Bilanz und GuV" year={year} range={data?.fiscal_year} onYear={setYear} badge="Vorläufig">
      <Button variant="outline" size="icon" aria-label="Drucken" disabled={!data && !beforeProfile} onClick={() => window.print()}><PrinterIcon /></Button>
      <RefreshButton label="Neu berechnen" hint="Neu berechnen" refreshing={report.refreshing} onClick={retry} />
    </ReportHeading>
    {beforeProfile ? <Fragment key={revision}>
      <p className="text-sm text-muted-foreground">Für {year} ist keine Unternehmensform festgelegt. Du siehst die allgemeine Gliederung.</p>
      {general(year, retry)}
    </Fragment> : <>
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">{profitMethodText(company)}{size?.applied && ` Größe: ${sizes[size.applied]}${size.source === "computed" ? ", berechnet aus Bilanzsumme und Umsatz" : ""}.`}</p>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3 print:hidden">
        <DraftSwitch id="statements-drafts" checked={drafts} onChange={setDrafts} />
        {(shortened || full) && <ToggleGroup aria-label="Umfang" variant="outline" size="sm" value={[full ? "full" : "statutory"]} onValueChange={(next) => { if (next[0]) setFull(next[0] === "full") }}>
          <ToggleGroupItem value="statutory" className="px-3 text-muted-foreground aria-pressed:text-foreground">Verkürzt</ToggleGroupItem>
          <ToggleGroupItem value="full" className="px-3 text-muted-foreground aria-pressed:text-foreground">Vollständig</ToggleGroupItem>
        </ToggleGroup>}
      </div>
    </div>
    {report.loading ? <div role="status" aria-label="Bilanz und GuV werden geladen" className="grid gap-5 lg:grid-cols-2"><Skeleton className="h-64 w-full" /><Skeleton className="h-64 w-full" /></div>
      : !data ? <Alert variant="destructive"><AlertCircleIcon /><AlertTitle>Bilanz und GuV nicht verfügbar</AlertTitle><AlertDescription>{report.error}<Button variant="outline" className="mt-2 w-fit" onClick={retry}>Erneut versuchen</Button></AlertDescription></Alert>
        : <>
          <p className="text-sm"><span className="font-medium">{drafts ? "Basis: festgeschrieben und Entwürfe." : "Basis: nur festgeschrieben."}</span>
            {data.draft_issues > 0 && <span className="text-muted-foreground"> {data.draft_issues === 1 ? "Ein unfertiger Entwurf ist" : `${data.draft_issues} unfertige Entwürfe sind`} nicht enthalten.</span>}
            {data.skipped_foreign > 0 && <span className="text-muted-foreground"> {data.skipped_foreign === 1 ? "Eine Buchung in Fremdwährung ohne EUR-Betrag ist" : `${data.skipped_foreign} Buchungen in Fremdwährung ohne EUR-Betrag sind`} nicht enthalten.</span>}
          </p>
          {data.issues.length > 0 && <Alert role="note"><InfoIcon /><AlertTitle>Noch zu klären</AlertTitle><AlertDescription><ul className="flex flex-col gap-1">
            {data.issues.map((issue) => <li key={issue.code}>{issue.message}{issue.accounts.length > 0 && <span className="tabular-nums"> Konto {issue.accounts.map((account) => account.number).join(", ")}</span>}</li>)}
          </ul></AlertDescription></Alert>}
          <div className="grid min-w-0 items-start gap-5 lg:grid-cols-2">
            <Card className="min-w-0 gap-0 pb-0">
              <CardHeader className="border-b">
                <CardTitle><h3>Gewinn- und Verlustrechnung</h3></CardTitle>
                <CardDescription>{formatDate(data.fiscal_year.from)} bis {formatDate(data.fiscal_year.to)}</CardDescription>
                <CardAction className="text-right">
                  <p className="text-xs text-muted-foreground">{loss ? "Jahresfehlbetrag" : "Jahresüberschuss"}</p>
                  <p className="text-lg font-semibold tabular-nums">{formatMinor(data.figures.result)}</p>
                </CardAction>
              </CardHeader>
              <CardContent className="px-0"><IncomeTable data={data} /></CardContent>
            </Card>
            <Card className="min-w-0 gap-0 pb-0">
              <CardHeader className="border-b">
                <CardTitle><h3>Bilanz</h3></CardTitle>
                <CardDescription>Zum {formatDate(data.fiscal_year.to)}</CardDescription>
                <CardAction className="text-right">
                  <p className="text-xs text-muted-foreground">Bilanzsumme</p>
                  <p className="text-lg font-semibold tabular-nums">{formatMinor(data.totals.assets)}</p>
                </CardAction>
              </CardHeader>
              <CardContent className="px-0">
                <Table aria-label={`Bilanz zum ${formatDate(data.fiscal_year.to)}`}>
                  <Head />
                  <Side label="Aktiva" lines={data.assets} total={data.totals.assets} />
                  <Side label="Passiva" lines={data.liabilities} total={data.totals.liabilities} />
                </Table>
              </CardContent>
            </Card>
          </div>
        </>}
    </>}
  </section>
}

const Head = () => <TableHeader><TableRow><TableHead className="pl-4">Posten</TableHead><TableHead className="pr-4 text-right">Betrag</TableHead></TableRow></TableHeader>

const numbers = (accounts: AccountShare[]) => accounts.filter((account) => account.amount !== 0).map((account) => account.number).join(", ")
function Line({ number, label, amount, accounts, depth = 2, strong }: { number: string; label: string; amount: number; accounts?: AccountShare[]; depth?: number; strong?: boolean }) {
  const used = accounts ? numbers(accounts) : ""
  return <TableRow>
    <TableCell className={cn("max-w-0 whitespace-normal pr-2", depth === 1 ? "pl-4 font-medium" : depth === 2 ? "pl-6" : "pl-9", strong && "font-medium")}>
      <span className="break-words hyphens-auto">{number && `${number} `}{label}</span>
      {used && <span className="block text-xs break-words text-muted-foreground tabular-nums">{used}</span>}
    </TableCell>
    <TableCell className={cn("w-32 pr-4 text-right align-top tabular-nums", (depth === 1 || strong) && "font-medium")}>{formatMinor(amount)}</TableCell>
  </TableRow>
}

/** § 265 Abs. 8 HGB: lines without an amount are left out. */
function Side({ label, lines, total }: { label: string; lines: StatementLine[]; total: number }) {
  const shown = lines.filter((line) => line.amount !== 0 || line.memos.some((memo) => memo.amount !== 0))
  return <TableBody>
    <TableRow className="hover:bg-transparent"><TableCell colSpan={2} className="bg-muted/50 px-4 font-medium">{label}</TableCell></TableRow>
    {shown.length ? shown.map((line) => <Fragment key={line.key}>
      <Line number={line.number} label={line.label} amount={line.amount} accounts={line.accounts} depth={line.depth} />
      {line.memos.filter((memo) => memo.amount !== 0).map((memo) => <TableRow key={memo.label} className="text-muted-foreground">
        <TableCell className="max-w-0 whitespace-normal pr-2 pl-9 break-words">{memo.label}</TableCell><TableCell className="pr-4 text-right tabular-nums">{formatMinor(memo.amount)}</TableCell>
      </TableRow>)}
    </Fragment>) : <TableRow><TableCell colSpan={2} className="px-4 text-muted-foreground">Keine</TableCell></TableRow>}
    <TableRow className="hover:bg-transparent"><TableCell className="px-4 text-muted-foreground">Summe {label}</TableCell><TableCell className="pr-4 text-right font-medium tabular-nums">{formatMinor(total)}</TableCell></TableRow>
  </TableBody>
}

function IncomeTable({ data }: { data: Statements }) {
  const last = data.income.at(-1)
  const shown = data.income.filter((line) => line.amount !== 0 && line !== last)
  // "5. a)" carries the heading of its group, "b)" belongs to it.
  const headingOf = (line: IncomeLine) => {
    const group = /^(\d+)[ab]$/.exec(line.key)?.[1]
    return group ? `${group}. ${data.income.find((item) => item.key === `${group}a`)?.heading ?? ""}` : ""
  }
  if (shown.length === 0 && data.result_use.length === 0)
    return <p className="px-4 py-6 text-sm text-muted-foreground">Noch keine Erträge oder Aufwendungen in diesem Geschäftsjahr.</p>
  return <Table aria-label={`GuV ${data.fiscal_year.year}`}>
    <Head />
    <TableBody>
      {shown.map((line, index) => {
        const heading = headingOf(line)
        return <Fragment key={line.key}>
          {heading && heading !== (index ? headingOf(shown[index - 1]) : "") && <TableRow className="hover:bg-transparent"><TableCell colSpan={2} className="pl-6 whitespace-normal">{heading}</TableCell></TableRow>}
          <Line number={heading ? line.number.split(" ").at(-1)! : line.number} label={line.label} amount={line.sign * line.amount} accounts={line.accounts} depth={heading ? 3 : 2} />
        </Fragment>
      })}
      {last && <Line number={last.number} label={last.label} amount={last.sign * last.amount} strong />}
    </TableBody>
    {data.result_use.length > 0 && <TableBody>
      <TableRow className="hover:bg-transparent"><TableCell colSpan={2} className="bg-muted/50 px-4 font-medium">Ergebnisverwendung</TableCell></TableRow>
      {data.result_use.map((line, index) => <Line key={line.key} number="" label={line.label} amount={line.amount} strong={index === data.result_use.length - 1} />)}
    </TableBody>}
  </Table>
}
