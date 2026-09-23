"use client"

import { Fragment, useState } from "react"
import { ChevronDownIcon, ChevronRightIcon, ListCollapseIcon, ListTreeIcon } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableFooter } from "@/components/ui/table"
import { formatMoney } from "@/lib/invoices"
import { groupAmount, taxGroups, type UstvaReport } from "@/lib/ustva"
import { TaxRowActions } from "./tax-row-actions"

export function UstvaTable({ report }: { report: UstvaReport }) {
  const [expanded, setExpanded] = useState<string[]>([])
  const allOpen = expanded.length === taxGroups.length
  return (
    <div className="min-w-0 overflow-hidden rounded-xl border bg-background">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b p-4">
        <h3 className="text-sm font-medium">Umsatzsteuer im Überblick</h3>
        <Button variant="ghost" size="sm" onClick={() => setExpanded(allOpen ? [] : taxGroups.map((group) => group.id))}>
          {allOpen ? <ListCollapseIcon data-icon="inline-start" /> : <ListTreeIcon data-icon="inline-start" />}
          {allOpen ? "Alle einklappen" : "Alle aufklappen"}
        </Button>
      </div>
      <Table className="min-w-175" aria-label={`Umsatzsteuervoranmeldung ${report.period}`}>
        <TableHeader>
          <TableRow>
            <TableHead className="w-[48%] pl-4">Beschreibung</TableHead>
            <TableHead className="text-center">Position</TableHead>
            <TableHead className="text-right">Bemessungsgrundlage</TableHead>
            <TableHead className="text-center">Position</TableHead>
            <TableHead className="pr-4 text-right">Steuerbetrag</TableHead>
            <TableHead className="w-12"><span className="sr-only">Aktionen</span></TableHead>
          </TableRow>
        </TableHeader>
        {taxGroups.map((group) => {
          const open = expanded.includes(group.id)
          const basis = groupAmount(report, group, "basis")
          const tax = groupAmount(report, group, "tax")
          return (
            <Fragment key={group.id}>
              <TableBody>
              <TableRow>
                <TableCell className="whitespace-normal py-3 pl-3">
                  <Button variant="ghost" className="h-auto w-full justify-start whitespace-normal py-2 text-left" aria-expanded={open} aria-controls={`ustva-${group.id}-details`}
                    onClick={() => setExpanded((current) => open ? current.filter((id) => id !== group.id) : [...current, group.id])}>
                    {open ? <ChevronDownIcon data-icon="inline-start" /> : <ChevronRightIcon data-icon="inline-start" />}
                    {group.label}
                  </Button>
                </TableCell>
                {group.lines.length ? <>
                  <TableCell />
                  <TableCell className="text-right tabular-nums">{basis === null ? "–" : formatMoney(basis)}</TableCell>
                  <TableCell />
                  <TableCell className="pr-4 text-right tabular-nums">{tax === null ? "–" : formatMoney(tax)}</TableCell>
                </> : <TableCell colSpan={4} className="pr-4 text-right"><Badge variant="outline">Nicht unterstützt</Badge></TableCell>}
                <TableCell><TaxRowActions label={group.label} /></TableCell>
              </TableRow>
              </TableBody>
              <TableBody id={`ustva-${group.id}-details`} hidden={!open}>
                      {group.lines.map((line) => <TableRow key={line.label}>
                        <TableCell className="w-[48%] whitespace-normal py-4 pr-4 pl-12">{line.label}</TableCell>
                        <TableCell className="w-[8%] text-center text-muted-foreground">{line.basisCode ?? "–"}</TableCell>
                        <TableCell className="w-[19%] text-right tabular-nums">{line.basis ? formatMoney(report[line.basis]) : "–"}</TableCell>
                        <TableCell className="w-[8%] text-center text-muted-foreground">{line.taxCode ?? "–"}</TableCell>
                        <TableCell className="w-[17%] pr-4 text-right tabular-nums">{line.tax ? formatMoney(report[line.tax]) : "–"}</TableCell>
                        <TableCell><TaxRowActions label={line.label} /></TableCell>
                      </TableRow>)}
                      {group.unsupported && <TableRow><TableCell colSpan={6} className="whitespace-normal px-6 py-4 text-muted-foreground">{group.unsupported}</TableCell></TableRow>}
              </TableBody>
            </Fragment>
          )
        })}
        <TableFooter>
          <TableRow>
            <TableCell colSpan={3} className="py-5 pl-6 whitespace-normal">
              {report.kz83_balance < 0 ? "Verbleibender Überschuss" : "Verbleibende Umsatzsteuer-Vorauszahlung"}
              <span className="mt-1 block text-xs font-normal text-muted-foreground">{report.blocking_issues.length ? "Unvollständige Rechenvorschau, Hinweise prüfen" : "Rechenvorschau, keine abgegebene Meldung"}</span>
            </TableCell>
            <TableCell className="text-center">83</TableCell>
            <TableCell className="pr-4 text-right tabular-nums">{formatMoney(report.kz83_balance)}</TableCell>
            <TableCell><TaxRowActions label="Verbleibende Umsatzsteuer" /></TableCell>
          </TableRow>
        </TableFooter>
      </Table>
      <p className="border-t px-4 py-3 text-xs leading-relaxed text-muted-foreground">
        Summen enthalten nur die unterstützten Positionen. Beträge sind Rechenwerte in EUR, keine fertig gerundeten ELSTER-Eingaben. Ein Strich bezeichnet eine nicht belegte Spalte, nicht einen berechneten Nullbetrag.
        {report.draft_booking_count > 0 && <> Aktive Entwürfe sind in den Summen enthalten: festgeschrieben {formatMoney(report.locked_totals.kz83_balance)}, Entwurf {formatMoney(report.draft_totals.kz83_balance)} (Zahllast, Kz 83).</>}
      </p>
    </div>
  )
}
