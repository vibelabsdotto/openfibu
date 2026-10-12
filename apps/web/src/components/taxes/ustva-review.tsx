"use client"

import { useState } from "react"
import { FileSearchIcon, XIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Drawer, DrawerContent, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Separator } from "@/components/ui/separator"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { formatDate, formatMoney } from "@/lib/invoices"
import { taxIssueLabel, type UstvaOfficialForm, type UstvaReport, type UstvaSource } from "@/lib/ustva"
import { TaxCatalogState, TaxDetails } from "./tax-details"
import { useTaxCaseCatalog } from "./use-tax-case-catalog"
import { TaxRowActions } from "./tax-row-actions"

function SourceClassification({ source, blocked }: { source: UstvaSource; blocked: boolean }) {
  const classification = source.capital_classification
  return (
    <div className="mt-1 flex flex-col gap-1 text-xs text-muted-foreground">
      {classification ? <>
        <span className={blocked || !classification.valid ? "text-destructive" : undefined}>
          {classification.valid && !blocked
            ? "Wirksame Einordnung: nicht umsatzsteuerbare Kapitalentstehung. Nicht in den Kennziffern enthalten."
            : "Kapitalentscheidung nicht wirksam bestätigt. Prüfhinweise beachten."}
        </span>
        <span className="break-all">Entscheidung {classification.decision.id} vom {formatDate(classification.decision.created_at.slice(0, 10))}</span>
        <span className="whitespace-pre-wrap break-words">Begründung: {classification.decision.reason}</span>
      </> : null}
    </div>
  )
}

function OfficialForm({ form }: { form: UstvaOfficialForm }) {
  const rows = [...form.fields, ...form.computed].sort((a, b) => a.line - b.line || (a.kz ? 0 : 1) - (b.kz ? 0 : 1))
  return (
    <section className="flex min-w-0 flex-col gap-3" aria-label="Amtliche Formularwerte">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-medium">Formularwerte {form.form}</h3>
        <Badge variant={form.blocked ? "destructive" : "outline"}>{form.blocked ? "Nicht verwendbar" : "Vorschau"}</Badge>
        {form.contains_drafts && <Badge variant="outline">Mit Entwürfen</Badge>}
      </div>
      <p className="text-sm text-muted-foreground">Bemessungsgrundlagen in vollen Euro ohne Cent, Steuer und Vorsteuer mit Cent. Die Steuer zu Kz 81, 86, 89 und 93 rechnet das Formular aus der vollen-Euro-Grundlage, §13b-Steuer und Vorsteuer stammen centgenau aus dem Journal. Abweichung von Kz 83 zur Rechenvorschau: {form.kz83_difference_to_journal.value} EUR.</p>
      <div className="min-w-0 rounded-lg border">
        <Table aria-label="Formularwerte der Umsatzsteuervoranmeldung">
          <TableHeader><TableRow><TableHead>Zeile</TableHead><TableHead>Kz</TableHead><TableHead>Angabe</TableHead><TableHead className="text-right">Formularwert</TableHead></TableRow></TableHeader>
          <TableBody>{rows.map((row) => <TableRow key={`${row.line}:${row.kz ?? row.kind}`}>
            <TableCell className="tabular-nums">{row.line}</TableCell>
            <TableCell className="tabular-nums">{row.kz ?? "–"}</TableCell>
            <TableCell className="whitespace-normal">{row.label}{row.kz === null && <span className="block text-xs text-muted-foreground">Vom Formular berechnet, keine eigene Eingabe</span>}</TableCell>
            <TableCell className="text-right font-mono tabular-nums">{row.value}</TableCell>
          </TableRow>)}</TableBody>
        </Table>
      </div>
      <ul className="flex list-disc flex-col gap-1 pl-5 text-xs text-muted-foreground">{form.notes.map((note, index) => <li key={index}>{note}</li>)}</ul>
    </section>
  )
}

export function UstvaReview({ report, label, opener, onClosed, userId }: {
  report: UstvaReport; label: string; opener: HTMLElement; onClosed: () => void; userId: string
}) {
  const [open, setOpen] = useState(true)
  const [catalogRevision, setCatalogRevision] = useState(0)
  const catalog = useTaxCaseCatalog(userId, undefined, catalogRevision)
  const monthly = report.monthly_services
  const warnings = report.warn.filter((warning) => !report.blocking_issues.some((issue) => issue.reason === warning))
  return (
    <Drawer open={open} swipeDirection="right" onOpenChange={setOpen} onOpenChangeComplete={(next) => { if (!next) onClosed() }}>
      <DrawerContent className="h-dvh w-full max-w-full sm:w-[min(54rem,calc(100vw-3rem))] motion-reduce:transition-none"
        finalFocus={() => opener.isConnected ? opener : document.getElementById("review-ustva")}>
        <DrawerHeader className="gap-2 p-4 sm:p-6">
          <div className="flex items-start justify-between gap-4">
            <div className="flex min-w-0 flex-col gap-2">
              <DrawerTitle>Umsatzsteuervoranmeldung prüfen</DrawerTitle>
              <DrawerDescription>{label} · {report.method === "soll" ? "Sollversteuerung" : "Istversteuerung"}</DrawerDescription>
            </div>
            <Button variant="ghost" size="icon" aria-label="Steuerprüfung schließen" onClick={() => setOpen(false)}><XIcon /></Button>
          </div>
        </DrawerHeader>
        <Separator />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-6 overflow-y-auto p-4 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex flex-col gap-1">
              <p className="text-sm text-muted-foreground">Zahllast laut Rechenvorschau</p>
              <p className="text-2xl font-semibold tabular-nums">{formatMoney(report.kz83_balance)}</p>
              {report.kz83_balance < 0 && <p className="text-sm text-muted-foreground">Negativer Betrag = Überschuss</p>}
            </div>
            <Badge variant={report.blocking_issues.length ? "destructive" : "secondary"}>
              {report.blocking_issues.length ? `${report.blocking_issues.length} Prüfhinweise` : "Rechenvorschau"}
            </Badge>
            {report.draft_booking_count > 0 && <Badge variant="outline">Entwürfe enthalten: {report.draft_booking_count}</Badge>}
          </div>
          <Alert>
            <AlertTitle>Keine Übermittlung an das Finanzamt</AlertTitle>
            <AlertDescription>Die Berechnung ist weder eine abgegebene Meldung noch eine steuerliche Freigabe. Nicht unterstützte Positionen und die endgültigen ELSTER-Eingaben müssen gesondert geprüft werden.</AlertDescription>
          </Alert>
          {report.blocking_issues.length > 0 && <section className="flex flex-col gap-3" aria-label="Offene Prüfhinweise">
            <h3 className="font-medium">Vor Verwendung klären</h3>
            {report.blocking_issues.map((issue, index) => <Alert key={`${issue.id}:${issue.reason}:${index}`} variant="destructive">
              <AlertTitle>{taxIssueLabel(issue.reason)}</AlertTitle>
              <AlertDescription>
                <span className="break-all">Vorgang {issue.id}</span>
                <span className="break-all text-xs">{issue.reason}</span>
              </AlertDescription>
            </Alert>)}
          </section>}
          {report.official_form && <OfficialForm form={report.official_form} />}
          {warnings.length > 0 && <section className="flex flex-col gap-2" aria-label="Berechnungshinweise">
            <h3 className="font-medium">Hinweise zur Berechnung</h3>
            <ul className="flex list-disc flex-col gap-2 pl-5 text-sm text-muted-foreground">{warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
          </section>}
          <TaxCatalogState resource={catalog} onRetry={() => setCatalogRevision((value) => value + 1)} />
          <section className="flex min-w-0 flex-col gap-3" aria-label="Ursprungsbuchungen">
            <h3 className="font-medium">Ursprungsbuchungen <span className="text-muted-foreground">{report.source_rows.length}</span></h3>
            <p className="text-sm text-muted-foreground">Alle Journalquellen des Berechnungsstands, auch ausgeschlossene und ungeklärte Zeilen. Buchungsbeträge sind nicht automatisch Bemessungsgrundlagen. Im steuerlichen Prüfumfang sind {report.booking_count} Buchungen{monthly ? " sowie die separat berechneten Monatsleistungen" : ""}.</p>
            {report.source_rows.length ? <div className="min-w-0 rounded-lg border">
              <Table className="min-w-145" aria-label="Journalquellen der Steuerberechnung">
                <TableHeader><TableRow><TableHead>Steuerdatum</TableHead><TableHead>Vorgang</TableHead><TableHead className="text-right">Buchungsbetrag</TableHead><TableHead className="text-right">Steuer</TableHead><TableHead className="w-12"><span className="sr-only">Aktionen</span></TableHead></TableRow></TableHeader>
                <TableBody>{report.source_rows.map((source) => <TableRow key={source.id}>
                  <TableCell>{formatDate(source.tax_date || source.booking_date)}</TableCell>
                  <TableCell className="whitespace-normal"><span className="block text-xs" title={source.id}>{source.id}</span>{source.status === "draft" && <Badge variant="outline" className="mt-1">Entwurf</Badge>}<TaxDetails value={source} catalog={catalog.data} /><SourceClassification source={source} blocked={report.blocking_issues.some((issue) => issue.id === source.id)} /></TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(source.amount, source.currency ?? "EUR")}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(source.tax_amount, source.currency ?? "EUR")}</TableCell>
                  <TableCell><TaxRowActions label={`Journalquelle ${source.id}`} source /></TableCell>
                </TableRow>)}</TableBody>
              </Table>
            </div> : <Empty className="border"><EmptyHeader><EmptyMedia variant="icon"><FileSearchIcon /></EmptyMedia><EmptyTitle>Keine Journalquellen im Zeitraum</EmptyTitle><EmptyDescription>Ungebuchte Bankumsätze werden nicht als Steuerbuchungen gerechnet. Entwürfe sind in den Summen enthalten und als solche gekennzeichnet.</EmptyDescription></EmptyHeader></Empty>}
          </section>
          {monthly && <section className="flex flex-col gap-3" aria-label="Monatsleistungen">
            <h3 className="font-medium">Monatsleistungen</h3>
            <p className="text-sm text-muted-foreground">Separater Anteil an Kennziffer 81: {formatMoney(monthly.kz81_basis_19)} Bemessungsgrundlage und {formatMoney(monthly.kz81_tax_19)} Steuer. Bereits in der Gesamtsumme enthalten.</p>
            <ul className="flex flex-col gap-2">{monthly.sources.map((source) => <li key={source.invoice.id} className="text-sm">{source.invoice.number}<span className="block break-all text-xs text-muted-foreground">{source.invoice.id}</span></li>)}</ul>
          </section>}
          <section className="flex flex-col gap-2" aria-label="Berechnungsstand">
            <h3 className="font-medium">Berechnungsstand</h3>
            <p className="break-all text-xs text-muted-foreground">{report.mapping_version}</p>
            <p className="break-all font-mono text-xs text-muted-foreground">{report.snapshot_hash}</p>
            <p className="text-xs text-muted-foreground">Der Fingerabdruck identifiziert die zugrunde liegenden Daten. Er ersetzt keine archivierte Abgabeakte.</p>
          </section>
        </div>
        <Separator />
        <DrawerFooter className="p-4 sm:flex-row sm:justify-end sm:px-6">
          <Button variant="outline" onClick={() => setOpen(false)}>Zurück zur Übersicht</Button>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  )
}
