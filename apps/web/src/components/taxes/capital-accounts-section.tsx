"use client"

import { useState } from "react"
import { AlertCircleIcon, DownloadIcon, InfoIcon, PrinterIcon } from "lucide-react"
import { RefreshButton } from "@/components/refresh-button"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useBookkeepingResource } from "@/components/bookkeeping/use-bookkeeping-resource"
import { lastClosedYear, reportPath, type CapitalAccounts, type CapitalColumns } from "@/lib/appropriations"
import type { BookkeepingOwner } from "@/lib/bookkeeping-api"
import { formatDate, formatMinor } from "@/lib/format"
import Link from "@/lib/navigation"
import { cn } from "@/lib/utils"
import { DraftSwitch, ReportHeading } from "./report-year"
import { ReportSession } from "./report-session"
import type { ActiveForm } from "./use-company-form"

export function CapitalAccountsSection({ userId, company, initialYear }: { userId: string; company: ActiveForm; initialYear: number }) {
  return <ReportSession userId={userId}>{(owner) => <CapitalAccountsView owner={owner} company={company} initialYear={initialYear} />}</ReportSession>
}

const columns: { key: keyof CapitalColumns; label: string }[] = [
  { key: "opening", label: "Anfang" },
  { key: "contributions", label: "Einlagen" },
  { key: "withdrawals", label: "Entnahmen" },
  { key: "remuneration", label: "Vergütung" },
  { key: "result", label: "Ergebnis" },
  { key: "closing", label: "Ende" },
]

function CapitalAccountsView({ owner, company, initialYear }: { owner: BookkeepingOwner; company: ActiveForm; initialYear: number }) {
  const [year, setYear] = useState(() => lastClosedYear(company.state, initialYear))
  const [drafts, setDrafts] = useState(false)
  const [revision, setRevision] = useState(0)
  const report = useBookkeepingResource<CapitalAccounts>(owner, reportPath("/v1/reports/capital-accounts", year, { include_drafts: String(drafts) }), revision)
  const data = report.data
  const rows = (data?.partners ?? []).flatMap((partner) => {
    const key = partner.partner_id ?? "owner"
    const name = partner.name || "Inhaber"
    return [
      { key, name, detail: "Kapital", accounts: partner.accounts, values: partner.capital as CapitalColumns },
      ...(partner.current ? [{ key: `${key}:current`, name, detail: "Verrechnungskonto", accounts: partner.current.accounts, values: partner.current as CapitalColumns }] : []),
    ]
  })
  const shown = columns.filter((column) => column.key !== "remuneration" || rows.some((row) => row.values.remuneration !== 0))
  const amount = (values: CapitalColumns, key: keyof CapitalColumns) => formatMinor(key === "withdrawals" ? -values[key] : values[key])
  return <section className="flex min-w-0 flex-col gap-5" aria-labelledby="capital-title" data-print-area>
    <ReportHeading id="capital-title" title="Kapitalkonten" year={year} range={data?.fiscal_year} onYear={setYear}>
      {data && rows.length > 0 && <a className={cn(buttonVariants({ variant: "outline" }))} download={`kapitalkonten-${year}.csv`} href={reportPath("/v1/reports/capital-accounts", year, { include_drafts: String(drafts), format: "csv" })}><DownloadIcon data-icon="inline-start" />CSV</a>}
      <Button variant="outline" size="icon" aria-label="Drucken" disabled={!data} onClick={() => window.print()}><PrinterIcon /></Button>
      <RefreshButton label="Neu berechnen" hint="Neu berechnen" refreshing={report.refreshing} onClick={() => setRevision((value) => value + 1)} />
    </ReportHeading>
    <DraftSwitch id="capital-drafts" checked={drafts} onChange={setDrafts} />
    {report.loading ? <div role="status" aria-label="Kapitalkonten werden geladen"><Skeleton className="h-64 w-full" /></div>
      : !data ? <Alert variant="destructive"><AlertCircleIcon /><AlertTitle>Kapitalkonten nicht verfügbar</AlertTitle><AlertDescription>{report.error}<Button variant="outline" className="mt-2 w-fit" onClick={() => setRevision((value) => value + 1)}>Erneut versuchen</Button></AlertDescription></Alert>
        : <>
          {data.warnings.length > 0 && <Alert role="note"><InfoIcon /><AlertTitle>Hinweis</AlertTitle><AlertDescription><ul className="flex flex-col gap-1">{data.warnings.map((warning) => <li key={warning.code}>{warning.message}</li>)}</ul></AlertDescription></Alert>}
          <Card className="min-w-0 gap-0 pb-0">
            <CardHeader className="border-b">
              <CardTitle><h3>Entwicklung je Person</h3></CardTitle>
              <CardDescription>{drafts ? "Festgeschriebene Buchungen und Entwürfe" : "Nur festgeschriebene Buchungen"}, {formatDate(data.fiscal_year.from)} bis {formatDate(data.fiscal_year.to)}</CardDescription>
            </CardHeader>
            <CardContent className="px-0">
              {rows.length === 0 ? <p className="px-4 py-6 text-sm text-muted-foreground">Noch keine Personen angelegt. Trage sie unter <Link href="/settings/company" className="underline underline-offset-4">Unternehmen</Link> ein.</p> : <>
                <Table aria-label={`Kapitalkonten ${year}`} className="hidden md:table print:table">
                  <TableHeader><TableRow><TableHead className="pl-4">Person</TableHead>{shown.map((column) => <TableHead key={column.key} className="text-right last:pr-4">{column.label}</TableHead>)}</TableRow></TableHeader>
                  <TableBody>{rows.map((row) => <TableRow key={row.key}>
                    <TableCell className="pl-4 whitespace-normal"><span className="break-words">{row.name}</span><span className="block text-xs text-muted-foreground tabular-nums">{row.detail} {row.accounts.join(", ")}</span></TableCell>
                    {shown.map((column) => <TableCell key={column.key} className="text-right tabular-nums last:pr-4 last:font-medium">{amount(row.values, column.key)}</TableCell>)}
                  </TableRow>)}</TableBody>
                  {data.partners.length > 1 && <TableFooter><TableRow><TableCell className="pl-4">Summe Kapital</TableCell>{shown.map((column) => <TableCell key={column.key} className="text-right tabular-nums last:pr-4">{amount(data.total, column.key)}</TableCell>)}</TableRow></TableFooter>}
                </Table>
                <ul className="divide-y md:hidden print:hidden">{rows.map((row) => <li key={row.key} className="flex flex-col gap-2 px-4 py-3">
                  <div><p className="font-medium break-words">{row.name}</p><p className="text-xs text-muted-foreground tabular-nums">{row.detail} {row.accounts.join(", ")}</p></div>
                  <dl className="grid grid-cols-[1fr_auto] gap-y-1 text-sm">{shown.map((column) => <div key={column.key} className="contents last:font-medium"><dt className="text-muted-foreground">{column.label}</dt><dd className="text-right tabular-nums">{amount(row.values, column.key)}</dd></div>)}</dl>
                </li>)}</ul>
              </>}
            </CardContent>
          </Card>
          {data.undistributed !== 0 && <p className="text-sm">{formatMinor(data.undistributed)} Ergebnis {year} sind noch nicht verteilt.</p>}
          {data.partners.some((partner) => partner.hints.length > 0) && <ul className="flex flex-col gap-1 text-sm text-muted-foreground">{data.partners.flatMap((partner) => partner.hints.map((hint) => <li key={`${partner.partner_id}:${hint.code}`}><span className="text-foreground">{partner.name || "Inhaber"}:</span> {hint.message}</li>))}</ul>}
        </>}
  </section>
}
