"use client"

import { Fragment, useState } from "react"
import { ChevronDownIcon, ChevronRightIcon, ListCollapseIcon, ListTreeIcon } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableFooter } from "@/components/ui/table"
import { formatMoney } from "@/lib/invoices"
import { groupAmount, taxGroups, type UstvaReport } from "@/lib/ustva"

function Amount({ value, code }: { value: string; code?: string }) {
  return <span className="flex flex-col items-end gap-0.5">
    <span className="tabular-nums">{value}</span>
    {code && <span className="text-xs text-muted-foreground tabular-nums">Kz {code}</span>}
  </span>
}

export function UstvaTable({ report, label }: { report: UstvaReport; label: string }) {
  const [expanded, setExpanded] = useState<string[]>([])
  const allOpen = expanded.length === taxGroups.length
  return (
    <Card className="min-w-0 gap-0 pb-0">
      <CardHeader className="border-b">
        <CardTitle className="min-w-0 hyphens-auto">Umsatzsteuervoranmeldung {label}</CardTitle>
        <CardDescription>Aufklappen zeigt die einzelnen Kennzahlen (Kz).</CardDescription>
        <CardAction>
          <Button variant="ghost" size="sm" aria-label={allOpen ? "Alle zuklappen" : "Alle aufklappen"} className="max-sm:[&>span]:sr-only" onClick={() => setExpanded(allOpen ? [] : taxGroups.map((group) => group.id))}>
            {allOpen ? <ListCollapseIcon data-icon="inline-start" /> : <ListTreeIcon data-icon="inline-start" />}
            <span>{allOpen ? "Alle zuklappen" : "Alle aufklappen"}</span>
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="px-0">
        <Table aria-label={`Umsatzsteuervoranmeldung ${report.period}`}>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-4">Position</TableHead>
              <TableHead className="text-right whitespace-normal">Bemessungs&shy;grundlage</TableHead>
              <TableHead className="pr-4 text-right max-sm:pr-3">Steuer</TableHead>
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
                    <TableCell className="whitespace-normal py-2 pl-2 max-sm:pr-0">
                      <Button variant="ghost" className="h-auto min-h-9 w-full justify-start whitespace-normal py-2 text-left hyphens-auto" aria-expanded={open} aria-controls={`ustva-${group.id}-details`}
                        onClick={() => setExpanded((current) => open ? current.filter((id) => id !== group.id) : [...current, group.id])}>
                        {open ? <ChevronDownIcon data-icon="inline-start" /> : <ChevronRightIcon data-icon="inline-start" />}
                        {group.label}
                      </Button>
                    </TableCell>
                    {group.lines.length ? <>
                      <TableCell className="text-right tabular-nums">{basis === null ? "–" : formatMoney(basis)}</TableCell>
                      <TableCell className="pr-4 text-right max-sm:pr-3 tabular-nums">{tax === null ? "–" : formatMoney(tax)}</TableCell>
                    </> : <TableCell colSpan={2} className="pr-4 text-right max-sm:pr-3"><Badge variant="outline">Nicht unterstützt</Badge></TableCell>}
                  </TableRow>
                </TableBody>
                <TableBody id={`ustva-${group.id}-details`} hidden={!open} className="bg-muted/30">
                  {group.lines.map((line) => <TableRow key={line.label}>
                    <TableCell className="whitespace-normal py-3 pr-4 pl-11 text-muted-foreground hyphens-auto">{line.label}</TableCell>
                    <TableCell className="text-right">{line.basis ? <Amount value={formatMoney(report[line.basis])} code={line.basisCode} /> : "–"}</TableCell>
                    <TableCell className="pr-4 text-right max-sm:pr-3">{line.tax ? <Amount value={formatMoney(report[line.tax])} code={line.taxCode} /> : "–"}</TableCell>
                  </TableRow>)}
                  {group.unsupported && <TableRow><TableCell colSpan={3} className="whitespace-normal py-3 pr-4 pl-11 text-xs text-muted-foreground">{group.unsupported}</TableCell></TableRow>}
                </TableBody>
              </Fragment>
            )
          })}
          <TableFooter>
            <TableRow>
              <TableCell colSpan={2} className="py-4 pl-4 whitespace-normal">
                {report.kz83_balance < 0 ? "Verbleibender Überschuss" : "Verbleibende Umsatzsteuer-Vorauszahlung"}
                {report.blocking_issues.length > 0 && <span className="mt-1 block text-xs font-normal text-destructive">Unvollständig, Prüfhinweise klären</span>}
              </TableCell>
              <TableCell className="pr-4 text-right max-sm:pr-3"><Amount value={formatMoney(report.kz83_balance)} code="83" /></TableCell>
            </TableRow>
          </TableFooter>
        </Table>
      </CardContent>
      <CardFooter className="flex-col items-start gap-1 text-xs text-muted-foreground">
        <p>Summen enthalten nur unterstützte Positionen. Die Beträge sind Rechenwerte in EUR, noch nicht auf die ELSTER-Formularwerte gerundet. Ein Strich heißt: keine Angabe in dieser Spalte, nicht 0,00 €.</p>
        <p>Die Positionen sind berechnet und lassen sich nicht einzeln ändern oder löschen. Korrigiere dafür die Ursprungsbuchung in der Buchhaltung.</p>
      </CardFooter>
    </Card>
  )
}
