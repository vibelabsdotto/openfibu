"use client"

import { useState } from "react"
import { AlertCircleIcon, InfoIcon } from "lucide-react"
import { RefreshButton } from "@/components/refresh-button"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { useBookkeepingResource } from "@/components/bookkeeping/use-bookkeeping-resource"
import { lastClosedYear, reportPath, type AppropriationList, type AppropriationRecord, type Proposal } from "@/lib/appropriations"
import type { BookkeepingOwner } from "@/lib/bookkeeping-api"
import { formatDate, formatMinor } from "@/lib/format"
import Link from "@/lib/navigation"
import { AppropriationDrawer } from "./appropriation-drawer"
import { AppropriationReverseDrawer } from "./appropriation-reverse-drawer"
import { Amounts, Findings, PlannedBookings } from "./appropriation-shared"
import { ReportHeading } from "./report-year"
import { ReportSession } from "./report-session"
import type { ActiveForm } from "@/lib/company-form"

export function AppropriationSection({ userId, company, initialYear }: { userId: string; company: ActiveForm; initialYear: number }) {
  return <ReportSession userId={userId}>{(owner) => <AppropriationView owner={owner} company={company} initialYear={initialYear} />}</ReportSession>
}

const shareBasis = { agreed: "nach vereinbarten Anteilen", contributions: "nach Einlagen", heads: "nach Köpfen", manual: "nach deinen Beträgen" }

function AppropriationView({ owner, company, initialYear }: { owner: BookkeepingOwner; company: ActiveForm; initialYear: number }) {
  const [year, setYear] = useState(() => lastClosedYear(company.state, initialYear))
  const [revision, setRevision] = useState(0)
  const [edit, setEdit] = useState<{ opener: HTMLElement; proposal: Proposal } | null>(null)
  const [reverse, setReverse] = useState<{ opener: HTMLElement; record: AppropriationRecord } | null>(null)
  const list = useBookkeepingResource<AppropriationList>(owner, reportPath("/v1/appropriations", year), revision)
  const data = list.data
  const reload = () => setRevision((value) => value + 1)
  return <section className="flex min-w-0 flex-col gap-5" aria-labelledby="appropriation-title">
    <ReportHeading id="appropriation-title" title="Ergebnis verwenden" year={year} range={data?.fiscal_year} onYear={setYear}>
      <RefreshButton label="Neu berechnen" hint="Neu berechnen" refreshing={list.refreshing} onClick={reload} />
    </ReportHeading>
    {list.loading ? <div role="status" aria-label="Vorschlag wird geladen"><Skeleton className="h-64 w-full" /></div>
      : !data ? <Alert variant="destructive"><AlertCircleIcon /><AlertTitle>Vorschlag nicht verfügbar</AlertTitle><AlertDescription>{list.error}<Button variant="outline" className="mt-2 w-fit" onClick={reload}>Erneut versuchen</Button></AlertDescription></Alert>
        : <>
          <ProposalCard proposal={data.proposal} onEdit={(opener) => setEdit({ opener, proposal: data.proposal })} />
          {data.data.length > 0 && <section className="flex min-w-0 flex-col gap-3" aria-labelledby="appropriation-records"><h3 id="appropriation-records" className="font-medium">Gebucht</h3>
            {data.data.map((record) => <RecordCard key={record.id} record={record} onReverse={(opener) => setReverse({ opener, record })} />)}
          </section>}
        </>}
    {edit && <AppropriationDrawer owner={owner} proposal={edit.proposal} opener={edit.opener} onClosed={() => setEdit(null)} onDone={reload} />}
    {reverse && <AppropriationReverseDrawer owner={owner} record={reverse.record} opener={reverse.opener} onClosed={() => setReverse(null)} onDone={reload} />}
  </section>
}

function ProposalCard({ proposal, onEdit }: { proposal: Proposal; onEdit: (opener: HTMLElement) => void }) {
  const { figures } = proposal
  const loss = figures.result < 0
  const given = proposal.mode === "owner" || proposal.mode === "partners"
  const done = proposal.kind === "distribution" && !proposal.distribution.possible
  const reserves = proposal.reserves.filter((line) => line.add !== 0 || line.release !== 0)
  // An empty follow-up proposal only says that nothing is filled in yet.
  const blockers = proposal.blockers.filter((item) => !["nothing_to_book", "already_appropriated"].includes(item.code))
  return <Card className="min-w-0">
    <CardHeader>
      <CardTitle><h3>{done ? "Alles verteilt" : proposal.kind === "annual" ? "Vorschlag" : "Weitere Verwendung"}</h3></CardTitle>
      {!done && proposal.supported && <CardDescription>{given ? "Das Ergebnis geht auf die Kapitalkonten." : proposal.distribution.possible ? "Rücklage bilden, ausschütten oder vortragen." : "Rücklagen bilden oder auflösen, der Rest wird vorgetragen."}</CardDescription>}
      {!done && proposal.supported && <CardAction><Button onClick={(event) => onEdit(event.currentTarget)}>Prüfen und buchen</Button></CardAction>}
    </CardHeader>
    <CardContent className="flex min-w-0 flex-col gap-5">
      <Amounts rows={[
        [loss ? "Jahresfehlbetrag" : "Jahresüberschuss", figures.result],
        ...(figures.carry ? [[figures.carry < 0 ? "Verlustvortrag" : "Gewinnvortrag", figures.carry] as [string, number]] : []),
        ...(figures.booked ? [["Schon gebucht", -figures.booked] as [string, number]] : []),
        ...(figures.used_after_year_end ? [["Später verwendet", -figures.used_after_year_end] as [string, number]] : []),
        ...reserves.map((line) => [`${line.release ? "Entnahme aus" : "Einstellung in"}: ${line.label}`, line.release || -line.add] as [string, number]),
      ]} total={given ? undefined : [proposal.distribution.possible ? "Frei für Ausschüttung" : "Vortrag", proposal.distribution.possible ? figures.max_distribution : figures.carry_after]} />
      {reserves.some((line) => line.required > 0) && <p className="text-sm text-muted-foreground">Pflichtrücklage nach {reserves.find((line) => line.required > 0)?.basis}.</p>}
      {proposal.partners.length > 0 && <div className="flex flex-col gap-2">
        <h4 className="text-sm font-medium">{loss ? "Verlust" : "Gewinn"} {proposal.share_basis && proposal.partners.length > 1 ? shareBasis[proposal.share_basis] : ""}</h4>
        <Amounts rows={proposal.partners.map((line) => [line.name || "Inhaber", line.total])} />
      </div>}
      <Findings blockers={blockers} warnings={proposal.warnings} />
    </CardContent>
  </Card>
}

function RecordCard({ record, onReverse }: { record: AppropriationRecord; onReverse: (opener: HTMLElement) => void }) {
  const reversed = record.status === "reversed"
  return <Card className="min-w-0">
    <CardHeader>
      <CardTitle className="flex flex-wrap items-center gap-2"><h4>{record.kind === "annual" ? "Mit dem Jahresabschluss" : "Beschluss"}{record.resolved_on ? ` vom ${formatDate(record.resolved_on)}` : ""}</h4>
        <Badge variant={reversed ? "destructive" : record.journal_status === "posted" ? "default" : "secondary"}>{reversed ? "Storniert" : record.journal_status === "posted" ? "Festgeschrieben" : "Entwurf"}</Badge>
      </CardTitle>
      <CardDescription>Gebucht am {formatDate(record.created_at)}{record.payout_on ? `, Auszahlung ${formatDate(record.payout_on)}` : ""}</CardDescription>
      {!reversed && <CardAction><Button variant="outline" onClick={(event) => onReverse(event.currentTarget)}>Stornieren</Button></CardAction>}
    </CardHeader>
    <CardContent className="flex min-w-0 flex-col gap-3">
      {record.stale && !reversed && <Alert role="note"><InfoIcon /><AlertTitle>Das Ergebnis hat sich geändert</AlertTitle><AlertDescription>Gebucht wurde mit {formatMinor(record.result_amount)}. Storniere und buche neu.</AlertDescription></Alert>}
      {!reversed && record.evidence_missing && <p className="text-sm text-muted-foreground">Der Beschluss fehlt noch als Beleg. Ohne ihn lässt sich der Monat nicht sperren. Storniere und buche mit Beleg neu.</p>}
      {!reversed && record.journal_status === "pending" && !record.evidence_missing && <p className="text-sm text-muted-foreground">Wird festgeschrieben, wenn du den <Link href="/bookkeeping?tab=months" className="underline underline-offset-4">Monat</Link> sperrst.</p>}
      {reversed && <p className="text-sm text-muted-foreground">Grund: {record.reversal_reason}</p>}
      {record.bookings.length > 0 && <PlannedBookings bookings={record.bookings} />}
    </CardContent>
  </Card>
}
