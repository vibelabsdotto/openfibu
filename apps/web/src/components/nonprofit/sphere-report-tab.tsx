import { Fragment, useState } from "react"
import { TriangleAlertIcon } from "lucide-react"
import { ResourceState } from "@/components/bookkeeping/bookkeeping-shared"
import { useBookkeepingResource } from "@/components/bookkeeping/use-bookkeeping-resource"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import type { BookkeepingOwner } from "@/lib/bookkeeping-api"
import { formatAmount, formatDate } from "@/lib/format"
import type { Limit, SphereBlock, SphereReport } from "@/lib/nonprofit"
import { DownloadLink } from "./parts"

const amountCell = "text-right tabular-nums"
export function SphereReportTab({ owner, year, onAssign }: { owner: BookkeepingOwner; year: number; onAssign: () => void }) {
  const [revision, setRevision] = useState(0)
  const resource = useBookkeepingResource<SphereReport>(owner, `/v1/spheres/report?year=${year}`, revision)
  const report = resource.data
  return <ResourceState loading={resource.loading} error={resource.error} empty={false} onRetry={() => setRevision((value) => value + 1)} emptyTitle="" emptyDescription="">
    {report && <div className="flex min-w-0 flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          <Badge variant="outline">{formatDate(report.from)} bis {formatDate(report.to)}</Badge>
          <Badge variant="outline">{report.draft_count ? `inkl. ${report.draft_count} ${report.draft_count === 1 ? "Entwurf" : "Entwürfe"}` : "nur festgeschrieben"}</Badge>
        </div>
        <div className="flex flex-wrap gap-2">
          <DownloadLink href={`/v1/spheres/report?year=${year}&format=csv`}>CSV</DownloadLink>
          <DownloadLink href={`/v1/spheres/report?year=${year}&format=pdf`}>{report.limits ? "Kassenbericht" : report.members ? "Rechenschaftsbericht" : "Jahresrechnung"} (PDF)</DownloadLink>
        </div>
      </div>
      {report.unassigned.count > 0 && <Alert role="note"><TriangleAlertIcon /><AlertTitle>{report.unassigned.count} {report.unassigned.count === 1 ? "Buchung" : "Buchungen"} ohne Bereich</AlertTitle>
        <AlertDescription>Sie fehlen in den Bereichen.<Button variant="outline" className="mt-2 w-fit" onClick={onAssign}>Jetzt zuordnen</Button></AlertDescription></Alert>}
      {report.unsupported_count > 0 && <Alert role="note"><TriangleAlertIcon /><AlertTitle>{report.unsupported_count} Buchungen fehlen im Bericht</AlertTitle><AlertDescription>Rechnungen mit Monatsleistungen werden hier noch nicht mitgezählt.</AlertDescription></Alert>}
      {report.limits && <div className="grid min-w-0 gap-5 lg:grid-cols-2">
        <LimitCard title="Wirtschaftlicher Geschäftsbetrieb" limit={report.limits.business_income} below="Keine Körperschaft- und Gewerbesteuer." above="Der Gewinn ist steuerpflichtig." />
        <LimitCard title="Alle Einnahmen" limit={report.limits.total_income} below="Keine Pflicht, Geld zeitnah auszugeben." above="Geld muss zeitnah für den Zweck ausgegeben werden." />
      </div>}
      <Card className="min-w-0 gap-0 pb-0">
        <CardHeader className="border-b"><CardTitle><h2>Einnahmen und Ausgaben {report.year}</h2></CardTitle><CardDescription>{report.method === "cash" ? "Nach Zahlung" : "Nach Rechnung"}, einschließlich Umsatzsteuer</CardDescription></CardHeader>
        <CardContent className="px-0">
          <Table aria-label={`Einnahmen und Ausgaben je Bereich ${report.year}`}>
            <TableHeader><TableRow><TableHead className="pl-4">Bereich</TableHead><TableHead className={amountCell}>{report.year}</TableHead><TableHead className={`pr-4 ${amountCell}`}>{report.year - 1}</TableHead></TableRow></TableHeader>
            <TableBody>
              {report.spheres.map((sphere) => <BlockRows key={sphere.key} label={sphere.label} block={sphere} />)}
              {(report.unassigned.count > 0 || Object.values(report.unassigned.previous).some(Boolean)) && <BlockRows label="Ohne Bereich" block={report.unassigned} />}
            </TableBody>
            <TableFooter><TableRow><TableCell className="pl-4">Überschuss gesamt</TableCell><TableCell className={amountCell}>{formatAmount(report.total.surplus)}</TableCell><TableCell className={`pr-4 ${amountCell}`}>{formatAmount(report.total.previous.surplus)}</TableCell></TableRow></TableFooter>
          </Table>
        </CardContent>
      </Card>
      <Card className="min-w-0 gap-0 pb-0">
        <CardHeader className="border-b"><CardTitle><h2>Vermögen am {formatDate(report.assets.as_of)}</h2></CardTitle>{report.assets.missing_count > 0 && <CardDescription>{report.assets.missing_count === 1 ? "1 Entwurf fehlt" : `${report.assets.missing_count} Entwürfe fehlen`} hier, weil Angaben offen oder nicht unterstützt sind.</CardDescription>}</CardHeader>
        <CardContent className="px-0">
          <Table aria-label="Vermögensübersicht">
            <TableBody>{report.assets.groups.filter((group) => group.rows.length > 0).map((group) => <Fragment key={group.key}>
              <TableRow className="bg-muted/50 hover:bg-muted/50"><TableCell className="pl-4 font-medium">{group.label}</TableCell><TableCell className={`pr-4 font-medium ${amountCell}`}>{formatAmount(group.key === "liabilities" ? 0 - group.total : group.total)}</TableCell></TableRow>
              {group.rows.map((row) => <TableRow key={row.account}><TableCell className="pl-8 whitespace-normal text-muted-foreground">{row.account} {row.name}</TableCell><TableCell className={`pr-4 text-muted-foreground ${amountCell}`}>{formatAmount(group.key === "liabilities" ? 0 - row.amount : row.amount)}</TableCell></TableRow>)}
            </Fragment>)}</TableBody>
            <TableFooter>
              <TableRow><TableCell className="pl-4">Reinvermögen</TableCell><TableCell className={`pr-4 ${amountCell}`}>{formatAmount(report.assets.net)}</TableCell></TableRow>
              {report.assets.reserves !== 0 && <TableRow><TableCell className="pl-4 font-normal">davon in Rücklagen</TableCell><TableCell className={`pr-4 font-normal ${amountCell}`}>{formatAmount(report.assets.reserves)}</TableCell></TableRow>}
            </TableFooter>
          </Table>
        </CardContent>
      </Card>
    </div>}
  </ResourceState>
}
function BlockRows({ label, block }: { label: string; block: SphereBlock }) {
  const groups = [
    { key: "income", label: "Einnahmen", lines: block.lines.income, amount: block.income, previous: block.previous.income },
    { key: "expense", label: "Ausgaben", lines: block.lines.expense, amount: block.expense, previous: block.previous.expense },
    { key: "investment", label: "Anschaffungen", lines: block.lines.investment, amount: block.investment, previous: block.previous.investment },
  ].filter((group) => group.lines.length > 0)
  return <>
    <TableRow className="bg-muted/50 hover:bg-muted/50"><TableCell className="pl-4 font-medium whitespace-normal">{label}</TableCell><TableCell className={`font-medium ${amountCell}`}>{formatAmount(block.surplus)}</TableCell><TableCell className={`pr-4 font-medium ${amountCell}`}>{formatAmount(block.previous.surplus)}</TableCell></TableRow>
    {groups.map((group) => <Fragment key={group.key}>
      <TableRow><TableCell className="pl-6">{group.label}</TableCell><TableCell className={amountCell}>{formatAmount(group.amount)}</TableCell><TableCell className={`pr-4 ${amountCell}`}>{formatAmount(group.previous)}</TableCell></TableRow>
      {group.lines.map((line) => <TableRow key={line.account} className="text-muted-foreground"><TableCell className="w-full max-w-0 pl-8 break-words whitespace-normal">{line.account} {line.name}</TableCell><TableCell className={amountCell}>{formatAmount(line.amount)}</TableCell><TableCell className={`pr-4 ${amountCell}`}>{formatAmount(line.previous)}</TableCell></TableRow>)}
    </Fragment>)}
  </>
}
function LimitCard({ title, limit, below, above }: { title: string; limit: Limit; below: string; above: string }) {
  const percent = Math.min(100, Math.max(0, limit.amount / limit.limit * 100))
  return <Card>
    <CardHeader>
      <CardDescription>{title}</CardDescription>
      <CardTitle className="text-2xl font-semibold tabular-nums">{formatAmount(limit.amount)}</CardTitle>
      <CardAction><Badge variant={limit.exceeded ? "destructive" : "secondary"}>{limit.exceeded ? "Grenze überschritten" : `Noch ${formatAmount(limit.remaining)}`}</Badge></CardAction>
    </CardHeader>
    <CardContent className="flex flex-col gap-2 text-sm text-muted-foreground">
      <div role="meter" aria-label={`${title}, Anteil an der Grenze`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)} className="h-2 overflow-hidden rounded-full bg-muted"><div className={limit.exceeded ? "h-full bg-destructive" : "h-full bg-primary"} style={{ width: `${percent}%` }} /></div>
      <p>Grenze {formatAmount(limit.limit)} im Jahr ({limit.basis}). {limit.exceeded ? above : below}</p>
    </CardContent>
  </Card>
}
