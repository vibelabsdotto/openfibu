"use client"

import { Fragment, useEffect, useState } from "react"
import { AlertCircleIcon, InfoIcon, RefreshCwIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table"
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
  return <section className="flex min-w-0 flex-col gap-5" aria-labelledby="euer-title">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex min-w-0 flex-col gap-2"><h2 id="euer-title" className="break-words text-lg font-semibold">Einnahmenüberschussrechnung</h2><p className="text-sm text-muted-foreground">Jährliche EÜR-Rechenvorschau aus den unterstützten Journalvorgängen.</p></div>
      <Button variant="outline" size="icon" aria-label="EÜR aktualisieren" disabled={!validYear} onClick={() => setRevision((value) => value + 1)}><RefreshCwIcon /></Button>
    </header>
    <Alert><InfoIcon /><AlertTitle>Arbeitspapier, kein Jahresabschluss</AlertTitle><AlertDescription>Diese Vorschau ist keine Steuererklärung und kein HGB-Jahresabschluss. Insbesondere ersetzt eine EÜR nicht die Bilanz und GuV einer UG. Entwürfe werden nicht einbezogen. Die Berechnung oder Jahreswahl ändert keine Unternehmenseinstellungen.</AlertDescription></Alert>
    <FieldGroup className="w-full sm:w-64">
      <Field data-invalid={!validYear}><FieldLabel htmlFor="euer-year">Kalenderjahr</FieldLabel><Input id="euer-year" inputMode="numeric" maxLength={4} value={year} aria-invalid={!validYear} aria-describedby="euer-year-help" onChange={(event) => setYear(event.target.value)} /><FieldDescription id="euer-year-help">{validYear ? "Die API unterstützt vollständige Kalenderjahre." : "Bitte ein gültiges vierstelliges Jahr angeben."}</FieldDescription></Field>
    </FieldGroup>
    {validYear && <EuerResult key={`${year}:${revision}`} owner={owner} year={Number(year)} onRetry={() => setRevision((value) => value + 1)} />}
  </section>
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
  if (!result) return <div role="status" aria-label={`EÜR ${year} wird geladen`} className="flex flex-col gap-3"><Skeleton className="h-16 w-full" /><Skeleton className="h-64 w-full" /></div>
  if (!result.report) return <Alert variant="destructive"><AlertCircleIcon /><AlertTitle>EÜR nicht verfügbar</AlertTitle><AlertDescription>{result.error}<Button variant="outline" className="mt-2 w-fit" onClick={onRetry}>Erneut versuchen</Button></AlertDescription></Alert>
  const report = result.report
  const groups = [
    { key: "einnahmen", label: "Betriebseinnahmen", lines: report.einnahmen },
    { key: "ausgaben", label: "Betriebsausgaben", lines: report.ausgaben },
    { key: "sonstige", label: "Sonstige Positionen", lines: report.sonstige },
  ]
  const empty = groups.every((group) => group.lines.length === 0)
  return <div className="flex min-w-0 flex-col gap-4" aria-live="polite">
    <div className="flex flex-wrap items-center gap-2"><h3 className="font-medium">Kalenderjahr {report.year}</h3><Badge variant={report.blocking_issues.length ? "destructive" : "secondary"}>{report.blocking_issues.length ? "Unvollständige Vorschau" : "Vorschau"}</Badge></div>
    {report.blocking_issues.length > 0 && <Alert variant="destructive"><AlertCircleIcon /><AlertTitle>Berechnung unvollständig</AlertTitle><AlertDescription><p>Die folgenden Vorgänge benötigen eine Prüfung. Die angezeigten Beträge sind kein vollständiges Ergebnis.</p><ul className="flex max-h-64 w-full flex-col gap-3 overflow-auto">{report.blocking_issues.map((issue, index) => <li key={`${issue.id}:${issue.reason}:${index}`} className="break-words"><span>{bookkeepingIssue(issue.reason)}</span><span className="block break-all font-mono text-xs">Vorgang {issue.id} · {issue.reason}</span></li>)}</ul></AlertDescription></Alert>}
    {report.skipped_foreign > 0 && <Alert><InfoIcon /><AlertTitle>Fremdwährungen im Prüfumfang</AlertTitle><AlertDescription>{report.skipped_foreign} Vorgänge in Fremdwährung sind gemeldet. Die Vorschau ist auf EUR begrenzt; keine automatische Währungsumrechnung. Diese Vorgänge gesondert prüfen.</AlertDescription></Alert>}
    {empty && <Empty className="border"><EmptyHeader><EmptyTitle>Keine berechneten Positionen</EmptyTitle><EmptyDescription>{report.blocking_issues.length ? "Offene Prüfhinweise zuerst klären. Fehlende Positionen bedeuten nicht, dass keine Vorgänge vorhanden sind." : "Für dieses Kalenderjahr liefert die API keine EÜR-Positionen. Die Summen stehen auf 0,00 €."}</EmptyDescription></EmptyHeader></Empty>}
    <div className="min-w-0 overflow-hidden rounded-xl border bg-background">
      <Table aria-label={`EÜR ${report.year}`}>
        <TableHeader><TableRow><TableHead className="pl-4">Position</TableHead><TableHead className="pr-4 text-right">Betrag in EUR</TableHead></TableRow></TableHeader>
        <TableBody>{groups.map((group) => <Fragment key={group.key}>
          <TableRow><TableCell colSpan={2} className="bg-muted/50 px-4 font-medium">{group.label}</TableCell></TableRow>
          {group.lines.length ? group.lines.map((line) => <TableRow key={line.account}><TableCell className="max-w-0 whitespace-normal px-4"><span className="break-words">{line.name}</span><span className="mt-1 block break-all text-xs text-muted-foreground">Konto / Position {line.account}</span></TableCell><TableCell className="pr-4 text-right tabular-nums">{formatMoney(line.amount)}</TableCell></TableRow>) : <TableRow><TableCell colSpan={2} className="whitespace-normal px-4 text-muted-foreground">Keine Positionen</TableCell></TableRow>}
        </Fragment>)}</TableBody>
        <TableFooter>
          <TableRow><TableCell className="whitespace-normal pl-4">Summe Betriebseinnahmen</TableCell><TableCell className="pr-4 text-right tabular-nums">{formatMoney(report.totals.einnahmen)}</TableCell></TableRow>
          <TableRow><TableCell className="whitespace-normal pl-4">Summe Betriebsausgaben</TableCell><TableCell className="pr-4 text-right tabular-nums">{formatMoney(report.totals.ausgaben)}</TableCell></TableRow>
          <TableRow><TableCell className="whitespace-normal pl-4">Ergebnis einschließlich sonstiger Positionen{report.blocking_issues.length > 0 && <span className="block text-xs font-normal">Unvollständige Rechenvorschau</span>}</TableCell><TableCell className="pr-4 text-right tabular-nums">{formatMoney(report.totals.ergebnis)}</TableCell></TableRow>
        </TableFooter>
      </Table>
    </div>
    <p className="break-words text-xs text-muted-foreground">Vorzeichen und Beträge werden aus der API übernommen, nicht als GuV neu berechnet. Rechenversion: <span className="break-all">{report.calculator_version}</span></p>
  </div>
}
