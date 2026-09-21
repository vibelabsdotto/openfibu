"use client"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { BookkeepingRowMenu } from "./bookkeeping-row-menu"
import { SourceLinks } from "./bookkeeping-sources"
import { type BookkeepingOwner } from "@/lib/bookkeeping-api"
import { type AssetScheduleRow } from "@/lib/bookkeeping-assets"
import { formatMoney } from "@/lib/invoices"

export function AssetSchedule({ owner, schedule, preview = false, reviewed = true, disabled = false, onPost }: {
  owner: BookkeepingOwner; schedule: AssetScheduleRow[]; preview?: boolean;
  reviewed?: boolean; disabled?: boolean; onPost?: (row: AssetScheduleRow, opener: HTMLElement) => void;
}) {
  if (!schedule.length) return (
    <Empty className="rounded-xl border">
      <EmptyHeader><EmptyTitle>Kein bestätigter Abschreibungsplan</EmptyTitle>
        <EmptyDescription>Für diese Anlage ist zuerst die fachliche Grundlage zu prüfen.</EmptyDescription>
      </EmptyHeader>
    </Empty>
  )
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        {preview ? "Schreibfreie Servervorschau. Diese Beträge sind nicht gebucht." : reviewed ? "Planbuchwerte setzen die planmäßige AfA voraus. Tatsächliche Jahresbuchwerte stehen im Anlagenverzeichnis." : "Historisch gespeicherte Beträge. Ohne gesicherte Planbasis ist keine weitere AfA möglich."}
      </p>
      <div className="min-w-0 overflow-hidden rounded-xl border">
        <Table aria-label={preview ? "Abschreibungsvorschau" : "Abschreibungsplan"} className="min-w-[680px]">
          <TableHeader><TableRow>
            <TableHead scope="col">Jahr</TableHead>
            <TableHead scope="col" className="text-right">{reviewed ? "AfA geplant" : "AfA historisch"}</TableHead>
            {!preview && <TableHead scope="col" className="text-right">AfA gebucht</TableHead>}
            <TableHead scope="col" className="text-right">{reviewed ? "Planwert Jahresanfang" : "Wert Jahresanfang"}</TableHead>
            <TableHead scope="col" className="text-right">{reviewed ? "Planwert Jahresende" : "Wert Jahresende"}</TableHead>
            {!preview && <TableHead scope="col">Buchung</TableHead>}
            <TableHead scope="col"><span className="sr-only">Aktionen</span></TableHead>
          </TableRow></TableHeader>
          <TableBody>{schedule.map((row) => {
            const priorMissing = schedule.some((prior) => prior.year < row.year && prior.amount > 0 && !prior.posted)
            return <TableRow key={row.year}>
              <TableCell>{row.year}</TableCell>
              <TableCell className="text-right tabular-nums">{formatMoney(row.amount)}</TableCell>
              {!preview && <TableCell className="text-right tabular-nums">{row.posted ? formatMoney(row.amount) : row.pending ? "Entwurf · nicht festgeschrieben" : row.posted === false ? "Noch nicht gebucht" : "Nicht bestätigt"}</TableCell>}
              <TableCell className="text-right tabular-nums">{formatMoney(row.book_value_start)}</TableCell>
              <TableCell className="text-right tabular-nums">{formatMoney(row.book_value_end)}</TableCell>
              {!preview && <TableCell>
                {(row.posted || row.pending) && row.booking_id ? <SourceLinks owner={owner} sources={[{ kind: "booking", id: row.booking_id, label: `${row.pending ? "AfA-Entwurf" : "AfA"} ${row.year} öffnen` }]} documents={[]} /> : row.posted || row.pending || row.booking_id || row.journal_draft_version || row.journal_group_id ? <Badge variant="outline">Journalbezug prüfen</Badge> : onPost && row.amount > 0 && reviewed ? <Button variant="outline" size="sm" className="h-auto min-h-8 whitespace-normal" disabled={disabled || priorMissing} title={priorMissing ? "Zuerst fehlende Vorjahres-AfA buchen" : undefined} onClick={(event) => onPost(row, event.currentTarget)}>AfA {row.year} vorbereiten</Button> : <Badge variant="outline">Keine Buchungsaktion</Badge>}
              </TableCell>}
              <TableCell><BookkeepingRowMenu label={`AfA ${row.year}`} blockedReason={preview
                ? "Die schreibfreie Abschreibungsvorschau enthält berechnete Werte, keine gespeicherten Datensätze. Einzelne Vorschauzeilen können nicht gelöscht werden."
                : row.pending ? "Dieser erzeugte AfA-Entwurf ist geschützt und wird erst beim Sperren der Periode festgeschrieben. Eine weitere AfA für dieses Jahr ist gesperrt."
                : row.posted ? "Gebuchte AfA gehört zur unveränderlichen Journalhistorie. Sie kann nicht aus dem Abschreibungsplan gelöscht werden."
                : reviewed ? "Diese Planzeile wird aus den Anlagendaten berechnet. Es gibt keinen Löschweg für einzelne Planjahre."
                : "Historische AfA-Werte bleiben als Nachweis erhalten. Für einzelne historische Planzeilen ist kein Löschweg verfügbar."} /></TableCell>
            </TableRow>
          })}</TableBody>
        </Table>
      </div>
    </div>
  )
}
