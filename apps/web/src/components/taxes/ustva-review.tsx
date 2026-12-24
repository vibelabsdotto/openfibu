"use client"

import { useState } from "react"
import Link from "@/lib/navigation"
import { cn } from "cn"
import { ChevronRightIcon, FileSearchIcon, XIcon } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Drawer, DrawerContent, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Item, ItemActions, ItemContent, ItemGroup, ItemTitle } from "@/components/ui/item"
import { Separator } from "@/components/ui/separator"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import type { BookkeepingOwner } from "@/lib/bookkeeping-api"
import { bookingText } from "@/lib/booking-labels"
import { formatDate, formatMinor } from "@/lib/format"
import { kz83, taxIssueLabel, ustvaNotes, type Filing, type FilingState, type UstvaOfficialForm, type UstvaReport, type UstvaSource } from "@/lib/ustva"
import { TaxCaseSummary, TaxCatalogState, TaxDetails } from "./tax-details"
import { useTaxCaseCatalog } from "./use-tax-case-catalog"
import { UstvaFiling } from "./ustva-filing"

// Form values arrive as decimal strings ("261.44"); show them the way ELSTER expects them.
const formValue = (value: string) => value.replace(".", ",")

/** Belegnummer oder Buchungstext statt technischer Kennung. */
function sourceTitle(report: UstvaReport, id: string) {
  const label = report.source_labels?.[id]
  const text = bookingText(label?.notes)
  return { title: label?.document_number || text || "Buchung ohne Text", text: label?.document_number ? text : "", account: label?.account ?? null }
}

function SourceClassification({ source, blocked }: { source: UstvaSource; blocked: boolean }) {
  const classification = source.capital_classification
  if (!classification) return null
  return (
    <div className="flex flex-col gap-1 text-xs text-muted-foreground">
      <span className={blocked || !classification.valid ? "text-destructive" : undefined}>
        {classification.valid && !blocked
          ? "Nicht umsatzsteuerbare Kapitalentstehung. Nicht in den Kennzahlen enthalten."
          : "Kapitalentscheidung nicht wirksam bestätigt. Prüfhinweise beachten."}
      </span>
      <span className="whitespace-pre-wrap break-words">Entschieden am {formatDate(classification.decision.created_at)}: {classification.decision.reason}</span>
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

function OfficialForm({ form, notes }: { form: UstvaOfficialForm; notes: string[] }) {
  const rows = [...form.fields, ...form.computed].sort((a, b) => a.line - b.line || (a.kz ? 0 : 1) - (b.kz ? 0 : 1))
  return (
    <section className="flex min-w-0 flex-col gap-3" aria-labelledby="ustva-form-title">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id="ustva-form-title" className="font-medium">Formularwerte {form.form}</h3>
        {form.blocked && <Badge variant="destructive">Nicht verwendbar</Badge>}
      </div>
      <p className="text-sm text-muted-foreground">So trägst du die Werte in ELSTER ein. Zeilen ohne Kz rechnet das Formular selbst.</p>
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
      {notes.length > 0 && <ul className="flex list-disc flex-col gap-1.5 pl-5 text-xs text-muted-foreground">{notes.map((note) => <li key={note}>{note}</li>)}</ul>}
    </section>
  )
}

export function UstvaReview({ report, label, opener, onClosed, userId, owner, filings, locked, state, comparison, onRecorded, onStale }: {
  report: UstvaReport; label: string; opener: HTMLElement; onClosed: () => void; userId: string
  owner: BookkeepingOwner | null; filings: Filing[] | null; locked: Set<string> | null; state: FilingState; comparison: boolean; onRecorded: () => void; onStale: () => void
}) {
  const [open, setOpen] = useState(true)
  const [catalogRevision, setCatalogRevision] = useState(0)
  const catalog = useTaxCaseCatalog(userId, undefined, catalogRevision)
  const monthly = report.monthly_services
  const notes = ustvaNotes(report)
  const issues = report.blocking_issues.length
  const value = kz83(report)
  return (
    <Drawer open={open} swipeDirection="right" onOpenChange={setOpen} onOpenChangeComplete={(next) => { if (!next) onClosed() }}>
      <DrawerContent className="h-dvh w-full max-w-full sm:w-[min(54rem,calc(100vw-3rem))] motion-reduce:transition-none"
        finalFocus={() => opener.isConnected ? opener : document.getElementById("review-ustva")}>
        <DrawerHeader className="flex-row items-start justify-between gap-4 p-4 sm:px-6">
          <div className="flex min-w-0 flex-col gap-1">
            <DrawerTitle>Umsatzsteuervoranmeldung {label}</DrawerTitle>
            <DrawerDescription>{report.method === "soll" ? "Sollversteuerung" : "Istversteuerung"}{comparison ? ", Vergleichsrechnung" : ""}</DrawerDescription>
          </div>
          <Button variant="ghost" size="icon" aria-label="Schließen" onClick={() => setOpen(false)}><XIcon /></Button>
        </DrawerHeader>
        <Separator />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-6 overflow-y-auto p-4 sm:p-6">
          <div className="flex flex-col gap-1">
            <p className="text-sm text-muted-foreground">{value.value < 0 ? "Überschuss" : "Zahllast"} (Kz 83)</p>
            <p className="text-2xl font-semibold tabular-nums">{formatMinor(value.value)}</p>
            {value.rounded && <p className="text-xs text-muted-foreground">Ungerundet aus dem Journal: {formatMinor(value.journal)}. Unterschied durch Rundung der Bemessungsgrundlagen auf volle Euro.</p>}
            <div className="flex flex-wrap gap-2 pt-1">
              {issues > 0 && <Badge variant="destructive">{issues} {issues === 1 ? "Prüfhinweis" : "Prüfhinweise"}</Badge>}
              <Badge variant="outline">{report.draft_booking_count > 0 ? `inkl. ${report.draft_booking_count} ${report.draft_booking_count === 1 ? "Entwurf" : "Entwürfe"}` : "nur festgeschrieben"}</Badge>
            </div>
          </div>
          <UstvaFiling report={report} label={label} owner={owner} filings={filings} locked={locked} state={state} comparison={comparison} onRecorded={onRecorded} onStale={onStale} />
          {issues > 0 && <section className="flex flex-col gap-3" aria-labelledby="ustva-issues-title">
            <h3 id="ustva-issues-title" className="font-medium">Vor der Abgabe klären</h3>
            <ItemGroup className="gap-2">{report.blocking_issues.map((issue, index) => {
              const source = sourceTitle(report, issue.id)
              return <Item key={`${issue.id}:${issue.reason}:${index}`} variant="outline" size="sm" className="border-destructive/40">
                <ItemContent className="min-w-0">
                  <ItemTitle className="line-clamp-none text-destructive">{taxIssueLabel(issue.reason)}</ItemTitle>
                  <span className="text-xs text-muted-foreground">{source.title}</span>
                </ItemContent>
                <ItemActions><Link href={`/bookkeeping?booking=${encodeURIComponent(issue.id)}`} className={cn(buttonVariants({ variant: "outline", size: "sm" }))}>Öffnen</Link></ItemActions>
              </Item>
            })}</ItemGroup>
          </section>}
          {report.official_form ? <OfficialForm form={report.official_form} notes={notes} />
            : notes.length > 0 && <ul className="flex list-disc flex-col gap-1.5 pl-5 text-xs text-muted-foreground">{notes.map((note) => <li key={note}>{note}</li>)}</ul>}
          <TaxCatalogState resource={catalog} onRetry={() => setCatalogRevision((value) => value + 1)} />
          <section className="flex min-w-0 flex-col gap-3" aria-labelledby="ustva-sources-title">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 id="ustva-sources-title" className="font-medium">Quellbuchungen <span className="text-muted-foreground tabular-nums">{report.source_rows.length}</span></h3>
              <Link href="/bookkeeping" className={cn(buttonVariants({ variant: "outline", size: "sm" }))}>Zur Buchhaltung</Link>
            </div>
            {report.source_rows.length > 0 && <p className="text-sm text-muted-foreground">In die Kennzahlen fließen {report.booking_count} dieser {report.source_rows.length} Buchungen ein{monthly ? ", dazu die Monatsleistungen" : ""}.</p>}
            {report.source_rows.length ? <div className="min-w-0 rounded-lg border">
              <Table aria-label="Quellbuchungen der Steuerberechnung">
                <TableHeader><TableRow><TableHead className="hidden w-24 sm:table-cell">Steuerdatum</TableHead><TableHead>Buchung</TableHead><TableHead className="text-right">Betrag</TableHead></TableRow></TableHeader>
                <TableBody>{report.source_rows.map((source) => {
                  const blocked = report.blocking_issues.some((issue) => issue.id === source.id)
                  const title = sourceTitle(report, source.id)
                  return <TableRow key={source.id} className="[&>td]:align-top">
                    <TableCell className="hidden tabular-nums sm:table-cell">{formatDate(source.tax_date || source.booking_date)}</TableCell>
                    <TableCell className="whitespace-normal max-sm:pr-0">
                      <div className="flex min-w-0 flex-col gap-1.5">
                        <span className="text-xs text-muted-foreground tabular-nums sm:hidden">{formatDate(source.tax_date || source.booking_date)}</span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Link href={`/bookkeeping?booking=${encodeURIComponent(source.id)}`} className="font-medium break-words underline-offset-4 hover:underline">{title.title}</Link>
                          {source.status === "draft" && <Badge variant="outline">Entwurf</Badge>}
                          {blocked && <Badge variant="destructive">Prüfhinweis</Badge>}
                        </div>
                        {title.text && <span className="text-xs break-words text-muted-foreground">{title.text}</span>}
                        {title.account && <span className="text-xs break-words text-muted-foreground">{title.account}</span>}
                        <TaxCaseSummary value={source} catalog={catalog.data} />
                        <SourceClassification source={source} blocked={blocked} />
                        <Hint title="Alle Steuerangaben"><TaxDetails value={source} catalog={catalog.data} /></Hint>
                      </div>
                    </TableCell>
                    <TableCell className="text-right">
                      <span className="flex flex-col items-end gap-0.5 tabular-nums">{formatMinor(source.amount, source.currency ?? "EUR")}<span className="text-xs text-muted-foreground">Steuer {formatMinor(source.tax_amount, source.currency ?? "EUR")}</span></span>
                    </TableCell>
                  </TableRow>
                })}</TableBody>
              </Table>
            </div> : <Empty className="border"><EmptyHeader><EmptyMedia variant="icon"><FileSearchIcon /></EmptyMedia><EmptyTitle>Keine Buchungen in diesem Zeitraum</EmptyTitle><EmptyDescription>Offene Umsätze zählen erst, wenn sie kontiert sind, auch als Entwurf.</EmptyDescription></EmptyHeader></Empty>}
          </section>
          {monthly && <section className="flex flex-col gap-3" aria-labelledby="ustva-monthly-title">
            <h3 id="ustva-monthly-title" className="font-medium">Monatsleistungen</h3>
            <p className="text-sm text-muted-foreground">Anteil an Kz 81: {formatMinor(monthly.kz81_basis_19)} Bemessungsgrundlage und {formatMinor(monthly.kz81_tax_19)} Steuer. Schon in der Gesamtsumme enthalten.</p>
            <ul className="flex flex-col gap-1 text-sm">{monthly.sources.map((source) => <li key={source.invoice.id}>Rechnung {source.invoice.number}</li>)}</ul>
          </section>}
        </div>
        <Separator />
        <DrawerFooter className="p-4 sm:flex-row sm:justify-end sm:px-6">
          <Button variant="outline" onClick={() => setOpen(false)}>Schließen</Button>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  )
}
