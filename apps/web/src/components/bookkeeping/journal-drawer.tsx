"use client"
import { RemovalDeleteAction, useRemovalPending } from "@/components/removal/removal-workflow"

import { useState, type ReactNode } from "react"
import { ArrowRightIcon, ChevronDownIcon, CircleAlertIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Item, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from "@/components/ui/item"
import { Separator } from "@/components/ui/separator"
import { bookkeepingIssue, lifecycleLabels, originLabels, validJournal, type BookkeepingAccount, type BookkeepingOwner, type BookkeepingSource, type JournalDetail } from "@/lib/bookkeeping-api"
import { formatDate, formatMoney } from "@/lib/invoices"
import { BookkeepingDrawer, ResourceState } from "./bookkeeping-shared"
import { SourceLinks } from "./bookkeeping-sources"
import { useBookkeepingResource } from "./use-bookkeeping-resource"
import { TaxCatalogState, TaxDetails } from "@/components/taxes/tax-details"
import { useTaxCaseCatalog } from "@/components/taxes/use-tax-case-catalog"

import { ownerKey } from "@/lib/bookkeeping-api"

const historyLabels: Record<string, string> = {
  created: "Erfasst", create: "Erfasst", "booking.create": "Erfasst", updated: "Entwurf geändert", update: "Entwurf geändert", "booking.update": "Entwurf geändert",
  posted: "Festgeschrieben", post: "Festgeschrieben", reversed: "Storniert", reversal: "Storno", import: "Importiert", "import-enrichment": "Import ergänzt", "document-linked": "Beleg verknüpft",
  "booking.db.insert": "Datenbankeintrag angelegt", "booking.db.update": "Datenbankeintrag geändert", "booking_document.db.insert": "Belegverknüpfung gespeichert",
}
function timestamp(value: string | null) {
  if (!value) return "Nicht vorhanden"
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? "Nicht bestätigt" : new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Berlin" }).format(date)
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
type Props = { owner: BookkeepingOwner; bookingId: string; opener: HTMLElement; onClosed: () => void; onSaved: () => void }
export function JournalDrawer(props: Props) {
  return <JournalDrawerContent key={`${ownerKey(props.owner)}:${props.bookingId}`} {...props} />
}
function JournalDrawerContent({ owner, bookingId, opener, onClosed, onSaved }: Props) {
  const [revision, setRevision] = useState(0)
  const [removed, setRemoved] = useState(false)
  const resource = useBookkeepingResource<JournalDetail>(owner, `/v1/bookings/journal/${encodeURIComponent(bookingId)}`, revision)
  const catalog = useTaxCaseCatalog(owner.userId, owner, revision)
  const row = resource.data
  const archived = removed || !!row?.archived
  const removalPending = useRemovalPending("bookings", owner)
  const valid = validJournal(row) && row.id === bookingId && Array.isArray(row.history) && Array.isArray(row.issues)
  const sources: BookkeepingSource[] = valid ? [...row.sources,
    ...(row.reversal_of ? [{ kind: "booking" as const, id: row.reversal_of, label: "Ursprungsbuchung des Stornos" }] : []),
    ...(row.reversed_by ? [{ kind: "booking" as const, id: row.reversed_by, label: "Zugehörige Stornobuchung" }] : []),
  ] : []
  return <BookkeepingDrawer title={valid ? row.document_number || "Buchung ohne Belegnummer" : "Buchung"} description="Buchungssatz, Originalnachweise und gespeicherte Historie." opener={opener} onClosed={onClosed}
    closed={removed}
    finalFocus={removed ? () => document.getElementById("bookkeeping-title") ?? document.getElementById("transactions-title") : undefined}
    footer={valid && !archived && row.lifecycle === "draft" ? <>
      {row.can_delete && <div className="mr-auto"><RemovalDeleteAction resource="bookings" owner={owner} record={row} label={row.document_number || "Buchungsentwurf"} disabled={removalPending} onDeleted={() => { setRemoved(true); onSaved() }} /></div>}
    </> : undefined}>
    <ResourceState loading={resource.loading} error={resource.error ?? (!resource.loading && !valid ? "Diese Buchung ließ sich nicht vollständig laden. Lade sie neu oder öffne sie erneut aus der Liste." : null)} empty={false} onRetry={() => setRevision((value) => value + 1)} emptyTitle="Buchung nicht gefunden" emptyDescription="Die Buchung ist in diesem Mandanten nicht verfügbar.">
      {valid && <>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-2">
            <div className="flex flex-wrap gap-2"><Badge variant={row.lifecycle === "draft" ? "outline" : "secondary"}>{lifecycleLabels[row.lifecycle]}</Badge><Badge variant="outline">{originLabels[row.origin] ?? "Sonstige"}</Badge>{archived && <Badge variant="outline">Archiviert</Badge>}</div>
            <p className="whitespace-pre-wrap break-words text-sm">{row.notes || <span className="text-muted-foreground">Kein Buchungstext</span>}</p>
          </div>
          <p className="text-2xl font-semibold tabular-nums">{formatMoney(row.amount, row.currency)}</p>
        </div>
        <Item variant="outline" className="flex-nowrap items-start" aria-label="Buchungssatz">
          <Account side="Soll" account={row.debit_account} />
          <ItemMedia className="self-center text-muted-foreground"><ArrowRightIcon aria-hidden /></ItemMedia>
          <Account side="Haben" account={row.credit_account} />
        </Item>
        {row.lifecycle === "draft" && !archived && <p className="text-sm text-muted-foreground">Entwurf. Spätestens beim Sperren des Monats wird er festgeschrieben.</p>}
        <dl className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-3">
          <Fact label="Buchungsdatum"><span className="tabular-nums">{formatDate(row.booking_date)}</span></Fact>
          <Fact label="Steuerdatum">{row.tax_date ? <span className="tabular-nums">{formatDate(row.tax_date)}</span> : <span className="text-muted-foreground">Wie Buchungsdatum</span>}</Fact>
          <Fact label="Steuerbetrag"><span className="tabular-nums">{formatMoney(row.tax_amount, row.currency)}</span></Fact>
          <Fact label="Kontakt">{row.contact?.name || <span className="text-muted-foreground">Keiner</span>}</Fact>
          <Fact label="Erfasst"><span className="tabular-nums">{timestamp(row.created_at)}</span></Fact>
          {row.posted_at && <Fact label="Festgeschrieben"><span className="tabular-nums">{timestamp(row.posted_at)}</span></Fact>}
        </dl>
        {row.capital_classification_id && <Alert><AlertTitle>Gesonderte Kapital-Klassifikation</AlertTitle><AlertDescription>Wirksam: {row.effective_tax_category ?? "Nicht übermittelt"}. Die ursprüngliche Journal-Kategorie bleibt unverändert.<span className="break-all text-xs">Entscheidung {row.capital_classification_id}</span></AlertDescription></Alert>}
        {row.issues.length > 0 && <section className="flex flex-col gap-2" aria-label="Prüfhinweise"><h3 className="text-sm font-medium">{row.issues.length === 1 ? "1 Prüfhinweis" : `${row.issues.length} Prüfhinweise`}</h3><ItemGroup className="gap-2">{row.issues.map((issue, index) => <Item key={`${issue.code}:${index}`} variant="outline" size="sm"><ItemMedia variant="icon" className="text-muted-foreground"><CircleAlertIcon /></ItemMedia><ItemContent className="min-w-0"><ItemDescription className="line-clamp-none text-foreground">{bookkeepingIssue(issue.code)}</ItemDescription><span className="break-all text-xs text-muted-foreground">Prüfcode {issue.code}</span></ItemContent></Item>)}</ItemGroup></section>}
        <Separator /><TaxCatalogState resource={catalog} onRetry={() => setRevision((value) => value + 1)} /><TaxDetails value={row} catalog={catalog.data} />
        <Separator /><section className="flex min-w-0 flex-col gap-3"><h3 className="font-medium">Ursprung und Belege</h3><SourceLinks owner={owner} sources={sources} documents={row.documents} onSaved={onSaved} />{!sources.length && !row.documents.length && <p className="text-sm text-muted-foreground">Kein Ursprung und kein Beleg verknüpft.</p>}</section>
        <Separator />
        <Collapsible className="flex flex-col gap-3">
          <CollapsibleTrigger render={<Button variant="ghost" className="-mx-2.5 w-fit" />}>Verlauf und technische Angaben<span className="text-muted-foreground tabular-nums">{row.history.length}</span><ChevronDownIcon data-icon="inline-end" /></CollapsibleTrigger>
          <CollapsibleContent className="flex flex-col gap-4">
            {row.history.length ? <ol className="flex flex-col gap-3 border-l pl-4">{row.history.map((event) => <li key={event.id} className="flex flex-col gap-0.5 text-sm">
              <p><span className="font-medium">{historyLabels[event.action] ?? event.action}</span> <span className="text-muted-foreground tabular-nums">{timestamp(event.created_at)}</span></p>
              <p className="break-words text-xs text-muted-foreground">von {event.actor || "unbekannt"}</p>
              {event.reason && event.reason !== "database write" && <p className="whitespace-pre-wrap break-words">{event.reason}</p>}
            </li>)}</ol> : <p className="text-sm text-muted-foreground">Keine gesonderten Ereignisse gespeichert.</p>}
            <dl className="grid gap-2 text-xs text-muted-foreground sm:grid-cols-2"><div><dt>Buchungsart</dt><dd className="break-words text-foreground">{row.posting_kind}</dd></div><div><dt>Buchungsreferenz</dt><dd className="break-all text-foreground">{row.id}</dd></div></dl>
          </CollapsibleContent>
        </Collapsible>
      </>}
    </ResourceState>
  </BookkeepingDrawer>
}
