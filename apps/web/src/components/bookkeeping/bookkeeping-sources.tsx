"use client"

import { useMemo, useState } from "react"
import { FileTextIcon, LinkIcon, PlusIcon } from "lucide-react"
import { InvoiceDrawer } from "@/components/invoices/invoice-drawer"
import { DocumentPreview } from "@/components/documents/document-preview"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { type BookkeepingDocumentRef, type BookkeepingOwner, type BookkeepingSource } from "@/lib/bookkeeping-api"
import { type DocumentRecord } from "@/lib/documents"
import { formatDate, formatMoney } from "@/lib/invoices"
import { AssetCreateDrawer } from "./asset-create-drawer"
import { AssetDrawer } from "./asset-drawer"
import { BookkeepingDrawer, ResourceState } from "./bookkeeping-shared"
import { JournalDrawer } from "./journal-drawer"
import { useBookkeepingResource } from "./use-bookkeeping-resource"
import { validTaxFields, type TaxFields } from "@/lib/tax-model"
import { TaxCatalogState, TaxDetails } from "@/components/taxes/tax-details"
import { useTaxCaseCatalog } from "@/components/taxes/use-tax-case-catalog"

const sourceLabels = { invoice: "Rechnung", booking: "Buchung", bank: "Bankbewegung", asset: "Anlage", document: "Beleg", import: "Importnachweis" }
export function SourceLinks({ owner, sources, documents, onSaved = () => {} }: { owner: BookkeepingOwner; sources: BookkeepingSource[]; documents: BookkeepingDocumentRef[]; onSaved?: () => void }) {
  const [selection, setSelection] = useState<{ source: BookkeepingSource; opener: HTMLElement } | null>(null)
  const refs = new Map<string, BookkeepingSource>()
  for (const source of sources) refs.set(`${source.kind}:${source.id}`, source)
  for (const doc of documents) refs.set(`document:${doc.id}`, { kind: "document", id: doc.id, label: doc.number || doc.filename || "Originalbeleg" })
  return <div className="flex min-w-0 flex-col items-start gap-1.5">
    {[...refs.values()].map((source) => <Button key={`${source.kind}:${source.id}`} variant="link" className="h-auto max-w-full justify-start whitespace-normal p-0 text-left" onClick={(event) => setSelection({ source, opener: event.currentTarget })}>{source.kind === "document" ? <FileTextIcon data-icon="inline-start" /> : <LinkIcon data-icon="inline-start" />}<span className="min-w-0 break-words">{sourceLabels[source.kind]}: {source.label}</span></Button>)}
    {selection && <SourceDrawer owner={owner} source={selection.source} documents={documents} opener={selection.opener} onClosed={() => setSelection(null)} onSaved={onSaved} />}
  </div>
}
function SourceDrawer({ owner, source, documents, opener, onClosed, onSaved }: { owner: BookkeepingOwner; source: BookkeepingSource; documents: BookkeepingDocumentRef[]; opener: HTMLElement; onClosed: () => void; onSaved: () => void }) {
  if (source.kind === "asset") return <AssetDrawer owner={owner} assetId={source.id} opener={opener} onClosed={onClosed} onSaved={onSaved} />
  if (source.kind === "invoice") return <InvoiceDrawer invoiceId={source.id} userId={owner.userId} opener={opener} onClosed={onClosed} onSaved={onSaved} />
  if (source.kind === "document") return <BookkeepingDocumentDrawer owner={owner} documentId={source.id} opener={opener} onClosed={onClosed} onSaved={onSaved} />
  if (source.kind === "import") return <BookkeepingDrawer title="Importnachweis" description="Gespeicherte Ursprungsreferenz dieser Journalbuchung." opener={opener} onClosed={onClosed}><p className="break-words">{source.label}</p><p className="break-all text-xs text-muted-foreground">Importreferenz: {source.id}</p><Alert><AlertTitle>Historischer Import</AlertTitle><AlertDescription>Diese Referenz stammt aus dem gespeicherten Importereignis. Es gibt keine separate bearbeitbare Importakte. Die Buchungshistorie und vorhandene Originalnachweise bleiben im Journal erreichbar.</AlertDescription></Alert><SourceLinks owner={owner} sources={[]} documents={documents} onSaved={onSaved} /></BookkeepingDrawer>
  return <BookingSourceDrawer owner={owner} bookingId={source.id} opener={opener} onClosed={onClosed} onSaved={onSaved} />
}
type BookingSource = TaxFields & { id: string; type: string; booking_date: string; notes: string; amount: number; currency: string; document_number: string; allocation_status: string | null; journal_status: string | null; foreign_iban: string; documents: BookkeepingDocumentRef[]; entries: { id: string; document_number: string; notes: string }[] }
function BookingSourceDrawer({ owner, bookingId, opener, onClosed, onSaved }: { owner: BookkeepingOwner; bookingId: string; opener: HTMLElement; onClosed: () => void; onSaved: () => void }) {
  const [revision, setRevision] = useState(0)
  const resource = useBookkeepingResource<BookingSource>(owner, `/v1/bookings/${encodeURIComponent(bookingId)}`, revision)
  const catalog = useTaxCaseCatalog(owner.userId, owner, revision)
  const booking = resource.data
  if (booking?.id === bookingId && booking.type === "entry") return <JournalDrawer owner={owner} bookingId={bookingId} opener={opener} onClosed={onClosed} onSaved={onSaved} />
  return <BookkeepingDrawer title="Bankbewegung" description="Erfasste Quelle, keine zusätzliche Journalbuchung." opener={opener} onClosed={onClosed}>
    <ResourceState loading={resource.loading} error={resource.error ?? (booking?.id !== bookingId || !validTaxFields(booking) ? "Die konkrete Bankquelle samt Steuerangaben konnte nicht bestätigt werden." : null)} empty={false} onRetry={() => setRevision((value) => value + 1)} emptyTitle="Quelle nicht verfügbar" emptyDescription="Bitte den Ursprung prüfen.">
      {booking?.id === bookingId && validTaxFields(booking) && <><dl className="grid gap-4 text-sm sm:grid-cols-2"><div><dt className="text-muted-foreground">Datum</dt><dd>{formatDate(booking.booking_date)}</dd></div><div><dt className="text-muted-foreground">Betrag</dt><dd>{formatMoney(booking.amount, booking.currency)}</dd></div><div><dt className="text-muted-foreground">Zuordnung</dt><dd>{{ unassigned: "Nicht zugeordnet", partial: "Teilweise zugeordnet", complete: "Vollständig zugeordnet" }[booking.allocation_status ?? ""] ?? "Nicht bestätigt"}</dd></div><div><dt className="text-muted-foreground">Journal</dt><dd>{{ unposted: "Nicht festgeschrieben", partial: "Teilweise festgeschrieben", posted: "Festgeschrieben" }[booking.journal_status ?? ""] ?? "Nicht bestätigt"}</dd></div></dl><p className="whitespace-pre-wrap break-words">{booking.notes}</p><p className="break-words text-sm text-muted-foreground">{booking.foreign_iban}</p><TaxCatalogState resource={catalog} onRetry={() => setRevision((value) => value + 1)} /><TaxDetails value={booking} catalog={catalog.data} /><SourceLinks owner={owner} sources={(booking.entries ?? []).map((entry) => ({ kind: "booking", id: entry.id, label: entry.document_number || entry.notes || "Zugeordnete Buchung" }))} documents={booking.documents ?? []} onSaved={onSaved} /></>}
    </ResourceState>
  </BookkeepingDrawer>
}
export function BookkeepingDocumentDrawer({ owner, documentId, opener, onClosed, onSaved }: { owner: BookkeepingOwner; documentId: string; opener: HTMLElement; onClosed: () => void; onSaved: () => void }) {
  const [revision, setRevision] = useState(0)
  const [create, setCreate] = useState<HTMLElement | null>(null)
  const resource = useBookkeepingResource<DocumentRecord>(owner, `/v1/documents/${encodeURIComponent(documentId)}`, revision)
  const doc = resource.data
  const valid = doc?.id === documentId && Array.isArray(doc.links)
  const documentOwner = useMemo(() => ({ userId: owner.userId, tenantId: owner.tenantId }), [owner.userId, owner.tenantId])
  return <BookkeepingDrawer title={doc?.number || "Originalbeleg"} description="Originaldatei mit gespeicherter Prüfsumme und konkreten Verknüpfungen." opener={opener} onClosed={onClosed}>
    <ResourceState loading={resource.loading} error={resource.error ?? (!valid ? "Der Originalbeleg konnte nicht bestätigt werden." : null)} empty={false} onRetry={() => setRevision((value) => value + 1)} emptyTitle="Beleg nicht verfügbar" emptyDescription="Bitte Ursprung prüfen.">
      {valid && <><div className="flex flex-wrap items-center gap-2"><Badge variant="outline">{formatDate(doc.date)}</Badge><span className="text-sm">{doc.info}</span></div><DocumentPreview documentId={doc.id} file={null} owner={documentOwner} /><Separator /><SourceLinks owner={owner} sources={doc.links.map((link) => ({ kind: link.type, id: link.id, label: link.number || link.label }))} documents={[]} onSaved={onSaved} /><Button variant="outline" className="h-auto min-h-8 w-fit max-w-full whitespace-normal" onClick={(event) => setCreate(event.currentTarget)}><PlusIcon data-icon="inline-start" />Als Anlage erfassen</Button><p className="text-xs text-muted-foreground">Nur mit einer passenden, bereits festgeschriebenen Anschaffung. Ein Beleg allein erzeugt keine Anschaffungsbuchung.</p></>}
    </ResourceState>
    {create && <AssetCreateDrawer owner={owner} documentId={documentId} opener={create} onClosed={() => setCreate(null)} onSaved={onSaved} />}
  </BookkeepingDrawer>
}
