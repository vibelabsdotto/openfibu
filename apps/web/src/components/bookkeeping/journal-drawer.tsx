"use client"
import { RemovalDeleteAction, useRemovalPending } from "@/components/removal/removal-workflow"

import { useMemo, useRef, useState } from "react"
import { LockKeyholeIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { accountText, bookkeepingIssue, lifecycleLabels, originLabels, validJournal, type BookkeepingOwner, type BookkeepingSource, type JournalDetail } from "@/lib/bookkeeping-api"
import { formatDate, formatMoney } from "@/lib/invoices"
import { BookkeepingDrawer, ResourceState } from "./bookkeeping-shared"
import { SourceLinks } from "./bookkeeping-sources"
import { PostingDialog } from "./posting-dialog"
import { useBookkeepingResource } from "./use-bookkeeping-resource"
import { TaxCatalogState, TaxDetails } from "@/components/taxes/tax-details"
import { useTaxCaseCatalog } from "@/components/taxes/use-tax-case-catalog"

import { ownerKey } from "@/lib/bookkeeping-api"

const historyLabels: Record<string, string> = { created: "Erfasst", create: "Erfasst", updated: "Entwurf geändert", update: "Entwurf geändert", posted: "Festgeschrieben", post: "Festgeschrieben", reversed: "Storniert", reversal: "Storno", import: "Importiert", "import-enrichment": "Import ergänzt", "document-linked": "Beleg verknüpft" }
function timestamp(value: string | null) {
  if (!value) return "Nicht vorhanden"
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? "Nicht bestätigt" : new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Berlin" }).format(date)
}
type Props = { owner: BookkeepingOwner; bookingId: string; opener: HTMLElement; onClosed: () => void; onSaved: () => void }
export function JournalDrawer(props: Props) {
  return <JournalDrawerContent key={`${ownerKey(props.owner)}:${props.bookingId}`} {...props} />
}
function JournalDrawerContent({ owner, bookingId, opener, onClosed, onSaved }: Props) {
  const [revision, setRevision] = useState(0)
  const [removed, setRemoved] = useState(false)
  const [posting, setPosting] = useState<HTMLElement | null>(null)
  const changed = useRef(false)
  const ids = useMemo(() => [bookingId], [bookingId])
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
  return <BookkeepingDrawer title={valid ? row.document_number || "Buchung ohne Belegnummer" : "Buchungsdetails"} description="Buchungssatz, Originalnachweise und gespeicherte Historie." opener={opener} onClosed={onClosed}
    closed={removed}
    finalFocus={removed ? () => document.getElementById("bookkeeping-title") ?? document.getElementById("transactions-title") : undefined}
    footer={valid && !archived && row.lifecycle === "draft" ? <>
      {row.can_delete && <div className="mr-auto"><RemovalDeleteAction resource="bookings" owner={owner} record={row} label={row.document_number || "Buchungsentwurf"} disabled={removalPending || !!posting} onDeleted={() => { setRemoved(true); onSaved() }} /></div>}
      <Button disabled={removalPending} onClick={(event) => setPosting(event.currentTarget)}><LockKeyholeIcon data-icon="inline-start" />Festschreiben</Button>
    </> : undefined}>
    <ResourceState loading={resource.loading} error={resource.error ?? (!resource.loading && !valid ? "Die konkrete Journalbuchung konnte nicht bestätigt werden." : null)} empty={false} onRetry={() => setRevision((value) => value + 1)} emptyTitle="Buchung nicht gefunden" emptyDescription="Die Buchung ist in diesem Mandanten nicht verfügbar.">
      {valid && <>
        {archived && <Badge variant="outline" className="self-start">Archiviert</Badge>}
        <div className="flex flex-wrap items-center justify-between gap-3"><div className="flex flex-wrap gap-2"><Badge variant={row.lifecycle === "draft" ? "outline" : "secondary"}>{lifecycleLabels[row.lifecycle]}</Badge><Badge variant="outline">{originLabels[row.origin] ?? "Sonstige"}</Badge></div><p className="text-xl font-semibold tabular-nums">{formatMoney(row.amount, row.currency)}</p></div>
        <p className="whitespace-pre-wrap break-words text-sm">{row.notes || "Kein Buchungstext hinterlegt."}</p>
        <dl className="grid gap-4 text-sm sm:grid-cols-2"><div><dt className="text-muted-foreground">Soll</dt><dd className="break-words">{accountText(row.debit_account)}</dd></div><div><dt className="text-muted-foreground">Haben</dt><dd className="break-words">{accountText(row.credit_account)}</dd></div><div><dt className="text-muted-foreground">Buchungsdatum</dt><dd>{formatDate(row.booking_date)}</dd></div><div><dt className="text-muted-foreground">Steuerdatum</dt><dd>{formatDate(row.tax_date)}</dd></div><div><dt className="text-muted-foreground">Steuerbetrag</dt><dd>{formatMoney(row.tax_amount, row.currency)}</dd></div><div><dt className="text-muted-foreground">Kontakt</dt><dd>{row.contact?.name || "Nicht zugeordnet"}</dd></div><div><dt className="text-muted-foreground">Buchungsart</dt><dd className="break-words">{row.posting_kind}</dd></div><div><dt className="text-muted-foreground">Erfasst</dt><dd>{timestamp(row.created_at)}</dd></div><div><dt className="text-muted-foreground">Festgeschrieben</dt><dd>{timestamp(row.posted_at)}</dd></div></dl>
        {row.capital_classification_id && <Alert><AlertTitle>Gesonderte Kapital-Klassifikation</AlertTitle><AlertDescription>Wirksam: {row.effective_tax_category ?? "Nicht übermittelt"}. Die ursprüngliche Journal-Kategorie bleibt unverändert.<span className="break-all text-xs">Entscheidung: {row.capital_classification_id}</span></AlertDescription></Alert>}
        <Separator /><TaxCatalogState resource={catalog} onRetry={() => setRevision((value) => value + 1)} /><TaxDetails value={row} catalog={catalog.data} />
        {row.issues.map((issue, index) => <Alert key={`${issue.code}:${index}`}><AlertTitle>Prüfhinweis</AlertTitle><AlertDescription>{bookkeepingIssue(issue.code)}<span className="mt-1 block text-xs">Prüfcode: {issue.code}</span></AlertDescription></Alert>)}
        <Separator /><section className="flex min-w-0 flex-col gap-3"><h3 className="font-medium">Ursprung und Originale</h3><SourceLinks owner={owner} sources={sources} documents={row.documents} onSaved={onSaved} />{!sources.length && !row.documents.length && <p className="text-sm text-muted-foreground">Keine Ursprungsreferenzen vorhanden.</p>}</section>
        <Separator /><section className="flex flex-col gap-3"><h3 className="font-medium">Historie</h3>{row.history.length ? <ol className="flex flex-col gap-4">{row.history.map((event) => <li key={event.id} className="flex flex-col gap-1 text-sm"><p>{historyLabels[event.action] ?? event.action} · {timestamp(event.created_at)}</p><p className="break-words text-xs text-muted-foreground">Akteur: {event.actor || "Nicht übermittelt"}</p>{event.reason && <p className="whitespace-pre-wrap break-words">{event.reason}</p>}</li>)}</ol> : <p className="text-sm text-muted-foreground">Keine gesonderten Historienereignisse übermittelt.</p>}</section>
        <p className="break-all text-xs text-muted-foreground">Buchungsreferenz: {row.id}</p>
      </>}
    </ResourceState>
    {!archived && posting && <PostingDialog owner={owner} ids={ids} opener={posting} onSaved={() => { changed.current = true; onSaved() }} onClosed={() => { setPosting(null); if (changed.current) { changed.current = false; setRevision((value) => value + 1) } }} />}
  </BookkeepingDrawer>
}
