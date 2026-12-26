"use client"

import { useState } from "react"
import Link from "@/lib/navigation"
import { CheckIcon, CircleAlertIcon, LockIcon, LockOpenIcon } from "lucide-react"
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import type { BookkeepingOwner } from "@/lib/bookkeeping-api"
import { EMPTY, formatDate, formatDateTime, formatMinor, formatMonth } from "@/lib/format"
import { pendingLock, type LockPreview } from "@/lib/period-lock"
import { berlinMonth, parsePeriodOverview, PERIOD_RE, type PeriodOverview } from "@/lib/periods"
import { filingSubmittedAt, lastSubmitted, type Filing } from "@/lib/ustva"
import { useFilings } from "@/components/taxes/use-filings"
import { ResourceState } from "./bookkeeping-shared"
import { useMonthTax } from "./month-figures"
import { PeriodLockDialog } from "./period-lock-dialog"
import { PeriodUnlockDrawer } from "./period-unlock-drawer"
import { lockPreviewPath, periodOverviewPath } from "@/lib/queries"
import { useBookkeepingResource } from "./use-bookkeeping-resource"

const bookings = (row: PeriodOverview) => row.draft_count + row.posted_count + row.reversed_count
const drafts = (count: number) => count === 1 ? "1 Entwurf" : `${count} Entwürfe`
const emptyMonth = (period: string): PeriodOverview => ({ period, locked: false, locked_at: null, locked_by: null, note: "", draft_count: 0, posted_count: 0, reversed_count: 0, foreign_count: 0, draft_amount: 0, total_amount: 0, history: [], vat_todo: null })

function StateBadge({ locked }: { locked: boolean }) {
  return <Badge variant={locked ? "secondary" : "outline"}>{locked ? <LockIcon data-icon="inline-start" /> : <LockOpenIcon data-icon="inline-start" />}{locked ? "Gesperrt" : "Offen"}</Badge>
}

// Reporting state of the UStVA period containing this month (quarter first, then month).
function reported(filings: Filing[] | null, month: string) {
  if (!filings) return null
  const quarter = `${month.slice(0, 4)}-Q${Math.ceil(Number(month.slice(5, 7)) / 3)}`
  for (const period of [quarter, month]) {
    const at = filingSubmittedAt(lastSubmitted(filings, period))
    if (at) return { period, at }
  }
  return null
}

function MonthRow({ owner, row, revision, filings, onOpen }: { owner: BookkeepingOwner; row: PeriodOverview; revision: number; filings: Filing[] | null; onOpen: (period: string, opener: HTMLElement) => void }) {
  const hasBookings = bookings(row) > 0
  const filing = reported(filings, row.period)
  const todo = row.vat_todo
  const { tax, loading } = useMonthTax(owner, hasBookings ? row.period : null, revision)
  const preview = useBookkeepingResource<LockPreview>(owner, !row.locked && row.draft_count > 0 ? lockPreviewPath(row.period) : null, revision)
  const blockers = Array.isArray(preview.data?.blocking_issues) ? preview.data.blocking_issues.length : null
  const latest = row.history[0]
  const remark = latest?.reason ? `${latest.action === "unlock" ? "Entsperrt" : "Gesperrt"}: ${latest.reason}` : row.note
  return <TableRow data-month={row.period} className="cursor-pointer [&>td]:align-top" onClick={(event) => {
    const target = event.target
    if (!(target instanceof Element) || target.closest("button, a") || window.getSelection()?.toString()) return
    const opener = event.currentTarget.querySelector<HTMLButtonElement>("[data-month-open]")
    if (opener) onOpen(row.period, opener)
  }}>
    <TableCell className="whitespace-normal">
      <div className="flex min-w-0 max-w-80 flex-col items-start gap-1">
        <Button data-month-open variant="link" className="h-auto p-0 text-left font-medium" onClick={(event) => onOpen(row.period, event.currentTarget)}>{formatMonth(row.period)}</Button>
        <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground sm:hidden"><StateBadge locked={row.locked} />{row.draft_count > 0 && drafts(row.draft_count)}</span>
        {row.locked && row.locked_at && <span className="text-xs text-muted-foreground tabular-nums">Gesperrt am {formatDateTime(row.locked_at)}</span>}
        {remark && <span className="line-clamp-2 text-xs text-muted-foreground">{remark}</span>}
        {filing && <Link href={`/reports?tab=ustva&period=${filing.period}`} className="inline-flex items-center gap-1 text-xs text-muted-foreground underline-offset-4 hover:underline"><CheckIcon aria-hidden className="size-3" />UStVA gemeldet am {formatDate(filing.at)}</Link>}
        {todo?.step === "lock_months" && !row.locked && <button type="button" title={todo.hint} className="inline-flex items-center gap-1 text-left text-xs text-destructive underline-offset-4 hover:underline" onClick={(event) => onOpen(row.period, event.currentTarget)}><CircleAlertIcon aria-hidden className="size-3 shrink-0" />UStVA übermittelt, Monat noch offen</button>}
        {todo?.step === "record_submission" && <Link href={`/reports?tab=ustva&period=${todo.period}`} title={todo.hint} className="inline-flex items-center gap-1 text-xs text-destructive underline-offset-4 hover:underline"><CircleAlertIcon aria-hidden className="size-3 shrink-0" />UStVA noch nicht als übermittelt erfasst</Link>}
      </div>
    </TableCell>
    <TableCell className="hidden sm:table-cell"><StateBadge locked={row.locked} /></TableCell>
    <TableCell className="hidden text-right tabular-nums sm:table-cell">{row.draft_count || EMPTY}</TableCell>
    <TableCell className="hidden text-right tabular-nums md:table-cell">{row.posted_count + row.reversed_count || EMPTY}</TableCell>
    <TableCell className="hidden text-right tabular-nums md:table-cell">{hasBookings ? formatMinor(row.total_amount) : EMPTY}</TableCell>
    <TableCell className="text-right tabular-nums">{!hasBookings ? EMPTY : tax ? <span className="flex flex-col items-end">{formatMinor(tax.due)}{tax.draftCount > 0 && <span className="text-xs text-muted-foreground">davon {formatMinor(tax.draftDue)} aus Entwürfen</span>}</span> : loading ? <span className="flex flex-col items-end"><Skeleton className="my-0.5 h-4 w-20" />{row.draft_count > 0 && <Skeleton className="my-0.5 h-3 w-48" />}</span> : EMPTY}</TableCell>
    <TableCell className="hidden text-right md:table-cell">{row.locked || row.draft_count === 0 ? EMPTY : blockers === null ? preview.loading ? <Skeleton className="ml-auto h-4 w-8" /> : EMPTY : blockers > 0 ? <Badge variant="destructive">{blockers}</Badge> : <span className="text-muted-foreground">Keine</span>}</TableCell>
  </TableRow>
}

/** Guided month close: the only way to finalize bookings is locking their month. */
export function MonthsTab({ owner, month, onMonth }: { owner: BookkeepingOwner; month: string | null; onMonth: (period: string | null) => void }) {
  const [revision, setRevision] = useState(0)
  const [opener, setOpener] = useState<HTMLElement | null>(null)
  const resource = useBookkeepingResource<unknown>(owner, periodOverviewPath, revision)
  const reports = useFilings(owner.userId, revision)
  let rows: PeriodOverview[] | null = null
  let parseError: string | null = null
  try { rows = resource.data ? parsePeriodOverview(resource.data) : null } catch (cause) { parseError = cause instanceof Error ? cause.message : "Die Monatsübersicht konnte nicht bestätigt werden." }
  let recovery: string | null = null
  try { recovery = pendingLock(owner)?.period ?? null } catch { recovery = null }
  const current = berlinMonth()
  const visible = (rows ?? []).filter((row) => row.period <= current || bookings(row) > 0)
  const next = [...visible].filter((row) => !row.locked && row.period < current && bookings(row) > 0).sort((a, b) => a.period.localeCompare(b.period))[0]
  const selected = month && PERIOD_RE.test(month) && rows ? rows.find((row) => row.period === month) ?? emptyMonth(month) : null
  // The panel is chosen when a month opens: locking refreshes the overview while
  // the lock dialog still reads its result back.
  const [panel, setPanel] = useState<{ period: string; unlock: boolean } | null>(null)
  if (selected && panel?.period !== selected.period) setPanel({ period: selected.period, unlock: selected.locked && recovery !== selected.period })
  if (!month && panel) setPanel(null)
  function open(period: string, element: HTMLElement) { setOpener(element); onMonth(period) }
  function closed() { setOpener(null); onMonth(null); setRevision((value) => value + 1) }
  const fallback = () => opener ?? document.getElementById("bookkeeping-title") ?? document.body
  return <div className="flex min-w-0 flex-col gap-4">
    <p className="max-w-3xl text-sm text-muted-foreground">Buchungen werden festgeschrieben, wenn du ihren Monat sperrst. Prüfe dafür je Monat Entwürfe, Summen und Umsatzsteuer.</p>
    {recovery && <Alert><LockIcon /><AlertTitle>Sperre {formatMonth(recovery)} noch offen</AlertTitle><AlertDescription>Ein Sperrauftrag dieser Sitzung ist noch nicht bestätigt.</AlertDescription><AlertAction><Button size="sm" onClick={(event) => open(recovery, event.currentTarget)}>Prüfen</Button></AlertAction></Alert>}
    {!recovery && next && <Alert><LockOpenIcon /><AlertTitle>Nächster Schritt: {formatMonth(next.period)} sperren</AlertTitle><AlertDescription>{next.draft_count > 0 ? `${drafts(next.draft_count)} warten. Beim Sperren werden sie festgeschrieben.` : "Der Monat ist vorbei und noch offen."}</AlertDescription><AlertAction><Button size="sm" onClick={(event) => open(next.period, event.currentTarget)}>Prüfen und sperren</Button></AlertAction></Alert>}
    <ResourceState loading={resource.loading} error={resource.error ?? parseError} empty={!!rows && !visible.length} onRetry={() => setRevision((value) => value + 1)} emptyTitle="Noch keine Buchungsmonate" emptyDescription="Monate erscheinen hier, sobald es Buchungen gibt.">
      <div className="min-w-0 overflow-x-auto rounded-xl border bg-background">
        <Table aria-label="Monate">
          <TableHeader><TableRow><TableHead>Monat</TableHead><TableHead className="hidden sm:table-cell">Zustand</TableHead><TableHead className="hidden text-right sm:table-cell">Entwürfe</TableHead><TableHead className="hidden text-right md:table-cell">Festgeschrieben</TableHead><TableHead className="hidden text-right md:table-cell">Summe</TableHead><TableHead className="text-right">USt-Zahllast</TableHead><TableHead className="hidden text-right md:table-cell">Blocker</TableHead></TableRow></TableHeader>
          <TableBody>{visible.map((row) => <MonthRow key={row.period} owner={owner} row={row} revision={revision} filings={reports.filings} onOpen={open} />)}</TableBody>
        </Table>
      </div>
      <p className="text-xs text-muted-foreground">Summe ist das Buchungsvolumen nach Buchungsdatum: alle Beträge ohne Vorzeichen, Stornos zählen mit. Die Zahllast stammt aus der Vorschau der Voranmeldung und rechnet Entwürfe mit ein.</p>
    </ResourceState>
    {selected && panel?.period === selected.period && (panel.unlock
      ? <PeriodUnlockDrawer key={selected.period} owner={owner} period={selected.period} history={selected.history} note={selected.note} opener={fallback()} onClosed={closed} onSaved={() => {}} />
      : <PeriodLockDialog key={selected.period} owner={owner} period={selected.period} history={selected.history} opener={fallback()} onClosed={closed} onSaved={() => {}} />)}
  </div>
}
