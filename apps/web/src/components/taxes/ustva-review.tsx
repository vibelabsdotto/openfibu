"use client"

import { useState } from "react"
import Link from "next/link"
import { ChevronRightIcon, FileSearchIcon, InfoIcon, XIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Drawer, DrawerContent, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@/components/ui/item"
import { Separator } from "@/components/ui/separator"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { formatDate, formatMoney } from "@/lib/invoices"
import { taxIssueLabel, type UstvaOfficialForm, type UstvaReport, type UstvaSource } from "@/lib/ustva"
import { TaxCaseSummary, TaxCatalogState, TaxDetails } from "./tax-details"
import { useTaxCaseCatalog } from "./use-tax-case-catalog"
import { TaxRowActions } from "./tax-row-actions"

// Form values arrive as decimal strings ("261.44"); show them the way ELSTER expects them.
const formValue = (value: string) => value.replace(".", ",")
const shortId = (id: string) => id.length > 13 ? `${id.slice(0, 8)}…` : id

function SourceClassification({ source, blocked }: { source: UstvaSource; blocked: boolean }) {
  const classification = source.capital_classification
  if (!classification) return null
  return (
    <div className="flex flex-col gap-1 text-xs text-muted-foreground">
      <span className={blocked || !classification.valid ? "text-destructive" : undefined}>
        {classification.valid && !blocked
          ? "Wirksame Einordnung: nicht umsatzsteuerbare Kapitalentstehung. Nicht in den Kennzahlen enthalten."
          : "Kapitalentscheidung nicht wirksam bestätigt. Prüfhinweise beachten."}
      </span>
      <span className="break-all">Entscheidung {classification.decision.id} vom {formatDate(classification.decision.created_at.slice(0, 10))}</span>
      <span className="whitespace-pre-wrap break-words">Begründung: {classification.decision.reason}</span>
    </div>
  )
}

function Hint({ title, children }: { title: string; children: React.ReactNode }) {
  return <Collapsible className="flex flex-col gap-2">
    <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="group w-fit -ml-2" />}>
      <ChevronRightIcon data-icon="inline-start" className="transition-transform group-data-panel-open:rotate-90" />{title}
    </CollapsibleTrigger>
    <CollapsibleContent>{children}</CollapsibleContent>
  </Collapsible>
}

function OfficialForm({ form, warnings }: { form: UstvaOfficialForm; warnings: string[] }) {
  const rows = [...form.fields, ...form.computed].sort((a, b) => a.line - b.line || (a.kz ? 0 : 1) - (b.kz ? 0 : 1))
  return (
    <section className="flex min-w-0 flex-col gap-3" aria-labelledby="ustva-form-title">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id="ustva-form-title" className="font-medium">Formularwerte {form.form}</h3>
        <Badge variant={form.blocked ? "destructive" : "outline"}>{form.blocked ? "Nicht verwendbar" : "Vorschau"}</Badge>
        {form.contains_drafts && <Badge variant="outline">Mit Entwürfen</Badge>}
      </div>
      <p className="text-sm text-muted-foreground">Bemessungsgrundlagen in vollen Euro, Steuer und Vorsteuer mit Cent. Zeilen ohne Kz rechnet das Formular selbst aus. Abweichung von Kz 83 zur Zahllast oben: {formValue(form.kz83_difference_to_journal.value)} €.</p>
      <div className="min-w-0 rounded-lg border">
        <Table aria-label="Formularwerte der Umsatzsteuervoranmeldung">
          <TableHeader><TableRow><TableHead className="w-14">Zeile</TableHead><TableHead className="w-12">Kz</TableHead><TableHead>Angabe</TableHead><TableHead className="text-right">Wert</TableHead></TableRow></TableHeader>
          <TableBody>{rows.map((row) => <TableRow key={`${row.line}:${row.kz ?? row.kind}`} className={row.kz === null ? "text-muted-foreground" : undefined}>
            <TableCell className="tabular-nums">{row.line}</TableCell>
            <TableCell className="tabular-nums">{row.kz ?? "–"}</TableCell>
            <TableCell className="whitespace-normal">{row.label}</TableCell>
            <TableCell className="text-right tabular-nums">{formValue(row.value)}</TableCell>
          </TableRow>)}</TableBody>
        </Table>
      </div>
      {(form.notes.length > 0 || warnings.length > 0) && <Hint title={`Hinweise zur Berechnung (${form.notes.length + warnings.length})`}>
        <ul className="flex list-disc flex-col gap-1.5 pl-5 text-xs text-muted-foreground">{[...form.notes, ...warnings].map((note, index) => <li key={index}>{note}</li>)}</ul>
      </Hint>}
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
  const issues = report.blocking_issues.length
  return (
    <Drawer open={open} swipeDirection="right" onOpenChange={setOpen} onOpenChangeComplete={(next) => { if (!next) onClosed() }}>
      <DrawerContent className="h-dvh w-full max-w-full sm:w-[min(54rem,calc(100vw-3rem))] motion-reduce:transition-none"
        finalFocus={() => opener.isConnected ? opener : document.getElementById("review-ustva")}>
        <DrawerHeader className="flex-row items-start justify-between gap-4 p-4 sm:px-6">
          <div className="flex min-w-0 flex-col gap-1">
            <DrawerTitle>Umsatzsteuervoranmeldung {label}</DrawerTitle>
            <DrawerDescription>{report.method === "soll" ? "Sollversteuerung" : "Istversteuerung"}, Vorschau</DrawerDescription>
          </div>
          <Button variant="ghost" size="icon" aria-label="Schließen" onClick={() => setOpen(false)}><XIcon /></Button>
        </DrawerHeader>
        <Separator />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-6 overflow-y-auto p-4 sm:p-6">
          <div className="flex flex-col gap-2">
            <p className="text-sm text-muted-foreground">{report.kz83_balance < 0 ? "Überschuss" : "Zahllast"} laut Rechenvorschau</p>
            <p className="text-2xl font-semibold tabular-nums">{formatMoney(report.kz83_balance)}</p>
            <div className="flex flex-wrap gap-2">
              <Badge variant={issues ? "destructive" : "secondary"}>{issues ? `${issues} ${issues === 1 ? "Prüfhinweis" : "Prüfhinweise"}` : "Rechenvorschau"}</Badge>
              {report.draft_booking_count > 0 && <Badge variant="outline">{report.draft_booking_count} {report.draft_booking_count === 1 ? "Entwurf" : "Entwürfe"} eingerechnet</Badge>}
            </div>
          </div>
          <Alert role="note">
            <InfoIcon />
            <AlertTitle>Keine Übermittlung an das Finanzamt</AlertTitle>
            <AlertDescription>Die Werte sind weder eine abgegebene Meldung noch eine steuerliche Freigabe. Nicht unterstützte Positionen und die endgültigen ELSTER-Eingaben prüfst du gesondert.</AlertDescription>
          </Alert>
          {issues > 0 && <section className="flex flex-col gap-3" aria-labelledby="ustva-issues-title">
            <h3 id="ustva-issues-title" className="font-medium">Vor der Abgabe klären</h3>
            <ItemGroup className="gap-2">{report.blocking_issues.map((issue, index) => <Item key={`${issue.id}:${issue.reason}:${index}`} variant="outline" size="sm" className="border-destructive/40">
              <ItemContent className="min-w-0">
                <ItemTitle className="line-clamp-none text-destructive">{taxIssueLabel(issue.reason)}</ItemTitle>
                <ItemDescription className="line-clamp-none break-all text-xs">Vorgang {issue.id}<span className="block">{issue.reason}</span></ItemDescription>
              </ItemContent>
            </Item>)}</ItemGroup>
          </section>}
          {report.official_form ? <OfficialForm form={report.official_form} warnings={warnings} />
            : warnings.length > 0 && <Hint title={`Hinweise zur Berechnung (${warnings.length})`}>
              <ul className="flex list-disc flex-col gap-1.5 pl-5 text-xs text-muted-foreground">{warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
            </Hint>}
          <TaxCatalogState resource={catalog} onRetry={() => setCatalogRevision((value) => value + 1)} />
          <section className="flex min-w-0 flex-col gap-3" aria-labelledby="ustva-sources-title">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 id="ustva-sources-title" className="font-medium">Quellbuchungen <span className="text-muted-foreground tabular-nums">{report.source_rows.length}</span></h3>
              <Link href="/bookkeeping" className={buttonVariants({ variant: "outline", size: "sm" })}>Zur Buchhaltung</Link>
            </div>
            <p className="text-sm text-muted-foreground">Alle Buchungen dieses Berechnungsstands, auch ausgeschlossene und ungeklärte. Ein Buchungsbetrag ist nicht automatisch Bemessungsgrundlage. Steuerlich geprüft werden {report.booking_count} {report.booking_count === 1 ? "Buchung" : "Buchungen"}{monthly ? " und die Monatsleistungen" : ""}. Korrigieren kannst du eine Buchung nur in der Buchhaltung.</p>
            {report.source_rows.length ? <div className="min-w-0 rounded-lg border">
              <Table aria-label="Quellbuchungen der Steuerberechnung">
                <TableHeader><TableRow><TableHead className="hidden w-24 sm:table-cell">Steuerdatum</TableHead><TableHead>Buchung</TableHead><TableHead className="text-right">Betrag</TableHead><TableHead className="w-10"><span className="sr-only">Aktionen</span></TableHead></TableRow></TableHeader>
                <TableBody>{report.source_rows.map((source) => {
                  const blocked = report.blocking_issues.some((issue) => issue.id === source.id)
                  return <TableRow key={source.id} className="[&>td]:align-top">
                    <TableCell className="hidden tabular-nums sm:table-cell">{formatDate(source.tax_date || source.booking_date)}</TableCell>
                    <TableCell className="whitespace-normal max-sm:pr-0">
                      <div className="flex min-w-0 flex-col gap-1.5">
                        <span className="text-xs text-muted-foreground tabular-nums sm:hidden">Steuerdatum {formatDate(source.tax_date || source.booking_date)}</span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Link href={`/bookkeeping?booking=${encodeURIComponent(source.id)}`} className="font-medium underline-offset-4 hover:underline" title={`Buchung ${source.id} in der Buchhaltung öffnen`}>{shortId(source.id)}</Link>
                          {source.status === "draft" && <Badge variant="outline">Entwurf</Badge>}
                          {blocked && <Badge variant="destructive">Prüfhinweis</Badge>}
                        </div>
                        <TaxCaseSummary value={source} catalog={catalog.data} />
                        <SourceClassification source={source} blocked={blocked} />
                        <Hint title="Alle Steuerangaben"><TaxDetails value={source} catalog={catalog.data} /></Hint>
                      </div>
                    </TableCell>
                    <TableCell className="text-right">
                      <span className="flex flex-col items-end gap-0.5 tabular-nums">{formatMoney(source.amount, source.currency ?? "EUR")}<span className="text-xs text-muted-foreground">Steuer {formatMoney(source.tax_amount, source.currency ?? "EUR")}</span></span>
                    </TableCell>
                    <TableCell><TaxRowActions label={`Buchung ${source.id}`} source /></TableCell>
                  </TableRow>
                })}</TableBody>
              </Table>
            </div> : <Empty className="border"><EmptyHeader><EmptyMedia variant="icon"><FileSearchIcon /></EmptyMedia><EmptyTitle>Keine Buchungen in diesem Zeitraum</EmptyTitle><EmptyDescription>Ungebuchte Bankumsätze zählen nicht mit. Buche sie in der Buchhaltung, dann erscheinen sie hier, auch als Entwurf.</EmptyDescription></EmptyHeader></Empty>}
          </section>
          {monthly && <section className="flex flex-col gap-3" aria-labelledby="ustva-monthly-title">
            <h3 id="ustva-monthly-title" className="font-medium">Monatsleistungen</h3>
            <p className="text-sm text-muted-foreground">Anteil an Kz 81: {formatMoney(monthly.kz81_basis_19)} Bemessungsgrundlage und {formatMoney(monthly.kz81_tax_19)} Steuer. Schon in der Gesamtsumme enthalten.</p>
            <ul className="flex flex-col gap-1 text-sm">{monthly.sources.map((source) => <li key={source.invoice.id} title={source.invoice.id}>Rechnung {source.invoice.number}</li>)}</ul>
          </section>}
          <section className="flex flex-col gap-1 text-xs text-muted-foreground" aria-labelledby="ustva-state-title">
            <h3 id="ustva-state-title" className="text-sm font-medium text-foreground">Berechnungsstand</h3>
            <p className="break-all">{report.mapping_version}</p>
            <p className="break-all font-mono">{report.snapshot_hash}</p>
            <p>Der Fingerabdruck kennzeichnet die zugrunde liegenden Daten. Er ersetzt keine archivierte Abgabeakte.</p>
          </section>
        </div>
        <Separator />
        <DrawerFooter className="p-4 sm:flex-row sm:justify-end sm:px-6">
          <Button variant="outline" onClick={() => setOpen(false)}>Schließen</Button>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  )
}
