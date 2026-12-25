"use client"
import { RemovalDeleteAction, useRemovalPending } from "@/components/removal/removal-workflow"

import { useState, type ReactNode } from "react"
import Link from "@/lib/navigation"
import { ArrowRightIcon, ChevronDownIcon, CircleAlertIcon, CopyIcon, LockIcon } from "lucide-react"
import { cn } from "cn"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Item, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from "@/components/ui/item"
import { Separator } from "@/components/ui/separator"
import { toast } from "@/components/ui/toast"
import { BookingSphere } from "@/components/nonprofit/sphere-field"
import { bookkeepingIssue, lifecycleLabels, originLabels, ownerKey, validJournal, type BookkeepingAccount, type BookkeepingOwner, type BookkeepingSource, type JournalDetail } from "@/lib/bookkeeping-api"
import { bookingText, postingKindLabel } from "@/lib/booking-labels"
import { journalEntryPath } from "@/lib/queries"
import { formatDate, formatDateTime, formatMinor, formatMonth } from "@/lib/format"
import { berlinMonth, monthsPath, parsePeriod } from "@/lib/periods"
import { BookkeepingDrawer, ResourceState } from "./bookkeeping-shared"
import { SourceLinks } from "./bookkeeping-sources"
import { BookingReverseDrawer } from "./booking-reverse-drawer"
import { bookingRole, invoiceLinked, taxFromInvoice } from "./booking-role"
import { useBookkeepingResource } from "./use-bookkeeping-resource"
import { TaxCatalogState, TaxDetails } from "@/components/taxes/tax-details"
import { useTaxCaseCatalog } from "@/components/taxes/use-tax-case-catalog"

// Events of this booking only. Unknown or purely technical codes are not shown.
const historyLabels: Record<string, string> = {
  "booking.create": "Erfasst", create: "Erfasst", created: "Erfasst", "booking.db.insert": "Erfasst",
  "booking.update": "Entwurf geändert", update: "Entwurf geändert", updated: "Entwurf geändert",
  "booking.post": "Festgeschrieben", post: "Festgeschrieben", posted: "Festgeschrieben",
  "period.lock.committed": "Festgeschrieben mit der Monatssperre",
  "booking.reversal.draft": "Storno angelegt", reversal: "Storno angelegt", reversed: "Storniert",
  "booking.delete": "Gelöscht",
  "booking_document.db.insert": "Beleg verknüpft", "document-linked": "Beleg verknüpft", "booking_document.db.delete": "Belegverknüpfung entfernt",
  import: "Importiert", "import-enrichment": "Import ergänzt",
  "invoice-revenue": "Aus Rechnung erzeugt", "invoice-vat": "Aus Rechnung erzeugt", "invoice-payment": "Aus Zahlungseingang erzeugt",
}
type HistoryEvent = JournalDetail["history"][number]
function visibleHistory(events: HistoryEvent[]) {
  const shown: Array<HistoryEvent & { label: string }> = []
  for (const event of events) {
    const label = historyLabels[event.action]
    if (!label) continue
    const last = shown.at(-1)
    // A domain event and its database shadow describe the same step; keep the more specific label.
    if (last && String(last.created_at).slice(0, 16) === String(event.created_at).slice(0, 16) && (last.label.startsWith(label) || label.startsWith(last.label))) { if (label.length > last.label.length) last.label = label; continue }
    shown.push({ ...event, label })
  }
  return shown
}
function Account({ side, account }: { side: string; account: BookkeepingAccount | null }) {
  return <ItemContent className="min-w-0 basis-0">
    <ItemDescription>{side}</ItemDescription>
    <ItemTitle className="line-clamp-none break-words">{account ? <><span className="tabular-nums">{account.number}</span> {account.name}</> : "Nicht angegeben"}</ItemTitle>
  </ItemContent>
}
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <div className="min-w-0"><dt className="text-muted-foreground">{label}</dt><dd className="break-words">{children}</dd></div>
}
const inlineLink = "font-medium text-foreground underline underline-offset-4"
type Props = { owner: BookkeepingOwner; bookingId: string; opener: HTMLElement; onClosed: () => void; onSaved: () => void }
export function JournalDrawer(props: Props) {
  return <JournalDrawerContent key={`${ownerKey(props.owner)}:${props.bookingId}`} {...props} />
}
function JournalDrawerContent({ owner, bookingId, opener, onClosed, onSaved }: Props) {
  const [revision, setRevision] = useState(0)
  const [removed, setRemoved] = useState(false)
  const [reverse, setReverse] = useState<{ opener: HTMLElement; row: JournalDetail } | null>(null)
  const resource = useBookkeepingResource<JournalDetail>(owner, journalEntryPath(bookingId), revision)
  const periods = useBookkeepingResource<unknown[]>(owner, "/v1/periods", revision)
  const catalog = useTaxCaseCatalog(owner.userId, owner, revision)
  const row = resource.data
  const archived = removed || !!row?.archived
  const removalPending = useRemovalPending("bookings", owner)
  const valid = validJournal(row) && row.id === bookingId && Array.isArray(row.history) && Array.isArray(row.issues)
  let locked: Set<string> | null = null
  try { if (Array.isArray(periods.data)) locked = new Set(periods.data.map(parsePeriod).filter((period) => period.locked).map((period) => period.period)) } catch { locked = null }
  const month = valid ? row.booking_date.slice(0, 7) : ""
  const today = berlinMonth()
  const monthLocked = !!locked?.has(month)
  const canReverse = valid && !archived && row.lifecycle === "posted" && !row.reversed_by && !row.reversal_draft_id
  const linkedInvoice = valid && invoiceLinked(row)
  const sources: BookkeepingSource[] = valid ? [...row.sources,
    ...(row.reversal_of ? [{ kind: "booking" as const, id: row.reversal_of, label: "Ursprungsbuchung des Stornos" }] : []),
    ...(row.reversed_by ? [{ kind: "booking" as const, id: row.reversed_by, label: "Zugehörige Stornobuchung" }] : []),
    ...(!row.reversed_by && row.reversal_draft_id ? [{ kind: "booking" as const, id: row.reversal_draft_id, label: "Gegenbuchung (Entwurf)" }] : []),
  ] : []
  const history = valid ? visibleHistory(row.history) : []
  const role = valid ? bookingRole(row) : null
  const kind = valid ? postingKindLabel(row.posting_kind) : ""
  function copyReference() {
    if (!valid) return
    void navigator.clipboard.writeText(row.id).then(() => toast.add({ title: "Referenz kopiert", type: "success" })).catch(() => toast.add({ title: "Kopieren nicht möglich", type: "error" }))
  }
  return <BookkeepingDrawer title={valid ? row.document_number || "Buchung ohne Belegnummer" : "Buchung"} description="Buchungssatz, Originalnachweise und gespeicherte Historie." opener={opener} onClosed={onClosed}
    closed={removed}
    finalFocus={removed ? () => document.getElementById("bookkeeping-title") ?? document.getElementById("transactions-title") : undefined}
    footer={valid && !archived ? <>
      {row.lifecycle === "draft" && row.can_delete && <div className="mr-auto"><RemovalDeleteAction resource="bookings" owner={owner} record={row} label={row.document_number || "Buchungsentwurf"} disabled={removalPending} onDeleted={() => { setRemoved(true); onSaved() }} /></div>}
      {canReverse && !linkedInvoice && locked && !locked.has(today) && <Button variant="outline" className="mr-auto" onClick={(event) => setReverse({ opener: event.currentTarget, row })}>Stornieren</Button>}
    </> : undefined}>
    <ResourceState loading={resource.loading} error={resource.error ?? (!resource.loading && !valid ? "Diese Buchung ließ sich nicht vollständig laden. Lade sie neu oder öffne sie erneut aus der Liste." : null)} empty={false} onRetry={() => setRevision((value) => value + 1)} emptyTitle="Buchung nicht gefunden" emptyDescription="Die Buchung ist nicht verfügbar.">
      {valid && <>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-2">
            <div className="flex flex-wrap gap-2"><Badge variant={row.lifecycle === "draft" ? "outline" : "secondary"}>{lifecycleLabels[row.lifecycle]}</Badge>{monthLocked && <Badge variant="outline"><LockIcon data-icon="inline-start" />{formatMonth(month)} gesperrt</Badge>}<Badge variant="outline">{originLabels[row.origin] ?? "Sonstige"}</Badge>{archived && <Badge variant="outline">Archiviert</Badge>}</div>
            <p className="whitespace-pre-wrap break-words text-sm">{bookingText(row.notes) || <span className="text-muted-foreground">Kein Buchungstext</span>}</p>
          </div>
          <p className="text-2xl font-semibold tabular-nums">{formatMinor(row.amount, row.currency)}</p>
        </div>
        <Item variant="outline" className="flex-nowrap items-start" aria-label="Buchungssatz">
          <Account side="Soll" account={row.debit_account} />
          <ItemMedia className="self-center text-muted-foreground"><ArrowRightIcon aria-hidden /></ItemMedia>
          <Account side="Haben" account={row.credit_account} />
        </Item>
        {row.lifecycle === "draft" && !archived && <p className="text-sm text-muted-foreground">Entwurf. Wird festgeschrieben, wenn du {formatMonth(month)} sperrst.{locked && !monthLocked && <> <Link href={monthsPath(month)} className={inlineLink}>{formatMonth(month)} sperren</Link></>}</p>}
        {canReverse && linkedInvoice && <Alert role="note"><AlertTitle>Storno über die Rechnung</AlertTitle><AlertDescription>Diese Buchung gehört zu einer Rechnung. Öffne die Rechnung und wähle dort „Rechnung stornieren“.{row.sources.some((source) => source.kind === "invoice") && <SourceLinks owner={owner} sources={row.sources.filter((source) => source.kind === "invoice")} documents={[]} onSaved={onSaved} />}</AlertDescription></Alert>}
        {canReverse && !linkedInvoice && locked?.has(today) && <Alert role="note"><LockIcon /><AlertTitle>{formatMonth(today)} ist gesperrt</AlertTitle><AlertDescription>Die Gegenbuchung eines Stornos bekommt das heutige Datum. Entsperre zuerst {formatMonth(today)}, dann kannst du stornieren.<Link href={monthsPath(today)} className={cn(buttonVariants({ variant: "outline", size: "sm" }), "w-fit")}>{formatMonth(today)} entsperren</Link></AlertDescription></Alert>}
        {canReverse && !linkedInvoice && !locked && !periods.loading && <Alert role="note"><CircleAlertIcon /><AlertTitle>Monatsstatus nicht geladen</AlertTitle><AlertDescription><p>Ohne den Status von {formatMonth(today)} lässt sich nicht prüfen, ob ein Storno möglich ist.</p><Button variant="outline" size="sm" className="mt-1 w-fit" onClick={() => setRevision((value) => value + 1)}>Erneut laden</Button></AlertDescription></Alert>}
        {row.reversed_by && <p className="text-sm text-muted-foreground">Storniert. Die Gegenbuchung findest du unter „Ursprung und Belege“.</p>}
        {!row.reversed_by && row.reversal_draft_id && <p className="text-sm text-muted-foreground">Storno angelegt. Die Gegenbuchung ist ein Entwurf und wird festgeschrieben, wenn du ihren Monat sperrst. Du findest sie unter „Ursprung und Belege“.</p>}
        <dl className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-3">
          <Fact label="Buchungsdatum"><span className="tabular-nums">{formatDate(row.booking_date)}</span></Fact>
          <Fact label="Steuerdatum">{row.tax_date ? <span className="tabular-nums">{formatDate(row.tax_date)}</span> : <span className="text-muted-foreground">Wie Buchungsdatum</span>}</Fact>
          {row.posting_kind !== "invoice-vat" && row.posting_kind !== "manual-tax" && <Fact label={taxFromInvoice(row.posting_kind) ? "davon USt laut Rechnung" : "Steuerbetrag"}><span className="tabular-nums">{formatMinor(row.tax_amount, row.currency)}</span></Fact>}
          <Fact label="Kontakt">{row.contact?.name || <span className="text-muted-foreground">Keiner</span>}</Fact>
          {kind && <Fact label="Buchungsart">{role ?? kind}</Fact>}
          <Fact label="Erfasst"><span className="tabular-nums">{formatDateTime(row.created_at)}</span></Fact>
          {row.posted_at && <Fact label="Festgeschrieben"><span className="tabular-nums">{formatDateTime(row.posted_at)}</span></Fact>}
        </dl>
        <BookingSphere owner={owner} bookingId={row.id} />
        {row.rationale?.trim() && <section className="flex min-w-0 flex-col gap-1 text-sm" aria-label="Herleitung"><h3 className="font-medium">Herleitung</h3><p className="whitespace-pre-wrap break-words text-muted-foreground">{row.rationale}</p></section>}
        {row.capital_classification_id && <Alert role="note"><AlertTitle>Gesonderte Kapital-Klassifikation</AlertTitle><AlertDescription>Für diese Buchung gilt eine eigene Kapital-Einordnung. Die ursprüngliche Buchung bleibt unverändert.</AlertDescription></Alert>}
        {row.issues.length > 0 && <section className="flex flex-col gap-2" aria-label="Prüfhinweise"><h3 className="text-sm font-medium">{row.issues.length === 1 ? "1 Prüfhinweis" : `${row.issues.length} Prüfhinweise`}</h3><ItemGroup className="gap-2">{row.issues.map((issue, index) => <Item key={`${issue.code}:${index}`} variant="outline" size="sm"><ItemMedia variant="icon" className="text-muted-foreground"><CircleAlertIcon /></ItemMedia><ItemContent className="min-w-0"><ItemDescription className="line-clamp-none text-foreground">{bookkeepingIssue(issue.code)}</ItemDescription></ItemContent></Item>)}</ItemGroup></section>}
        <Separator />{role ? <section className="flex flex-col gap-1 text-sm"><h3 className="font-medium">Steuerangaben</h3><p className="text-muted-foreground">{role}. Kein eigener Steuerfall, die Steuer folgt der Rechnung.</p></section> : <><TaxCatalogState resource={catalog} onRetry={() => setRevision((value) => value + 1)} /><TaxDetails value={row} catalog={catalog.data} /></>}
        <Separator /><section className="flex min-w-0 flex-col gap-3"><h3 className="font-medium">Ursprung und Belege</h3><SourceLinks owner={owner} sources={sources} documents={row.documents} onSaved={onSaved} />{!sources.length && !row.documents.length && <p className="text-sm text-muted-foreground">Kein Ursprung und kein Beleg verknüpft.</p>}</section>
        <Separator />
        <Collapsible className="flex flex-col gap-3">
          <CollapsibleTrigger render={<Button variant="ghost" className="-mx-2.5 w-fit" />}>Verlauf<span className="text-muted-foreground tabular-nums">{history.length}</span><ChevronDownIcon data-icon="inline-end" /></CollapsibleTrigger>
          <CollapsibleContent className="flex flex-col gap-4">
            {history.length ? <ol className="flex flex-col gap-3 border-l pl-4">{history.map((event) => <li key={event.id} className="flex flex-col gap-0.5 text-sm">
              <p><span className="font-medium">{event.label}</span> <span className="text-muted-foreground tabular-nums">{formatDateTime(event.created_at)}</span></p>
              <p className="break-words text-xs text-muted-foreground">von {event.actor || "unbekannt"}</p>
              {event.reason && event.reason !== "database write" && !historyLabels[event.reason] && <p className="whitespace-pre-wrap break-words">{event.reason}</p>}
            </li>)}</ol> : <p className="text-sm text-muted-foreground">Keine gesonderten Ereignisse gespeichert.</p>}
            <Button variant="outline" size="sm" className="w-fit" onClick={copyReference}><CopyIcon data-icon="inline-start" />Referenz kopieren</Button>
          </CollapsibleContent>
        </Collapsible>
      </>}
    </ResourceState>
    {reverse && <BookingReverseDrawer owner={owner} row={reverse.row} opener={reverse.opener} onClosed={() => setReverse(null)} onDone={() => { onSaved(); setRevision((value) => value + 1) }} />}
  </BookkeepingDrawer>
}
