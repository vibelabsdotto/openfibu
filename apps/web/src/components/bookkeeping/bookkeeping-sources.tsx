"use client"

import { useMemo, useState } from "react"
import { FileTextIcon, LinkIcon, PlusIcon } from "lucide-react"
import { InvoiceDrawer } from "@/components/invoices/invoice-drawer"
import { TransactionDrawer } from "@/components/banking/transaction-drawer"
import { DocumentPreview } from "@/components/documents/document-preview"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { type BookkeepingDocumentRef, type BookkeepingOwner, type BookkeepingSource } from "@/lib/bookkeeping-api"
import { type DocumentRecord } from "@/lib/documents"
import { formatDate } from "@/lib/invoices"
import { AssetCreateDrawer } from "./asset-create-drawer"
import { AssetDrawer } from "./asset-drawer"
import { BookkeepingDrawer, BookkeepingDrawerActions, ResourceState } from "./bookkeeping-shared"
import { JournalDrawer } from "./journal-drawer"
import { useBookkeepingResource } from "./use-bookkeeping-resource"

const sourceLabels = { invoice: "Rechnung", booking: "Buchung", bank: "Umsatz", asset: "Anlage", document: "Beleg", import: "Importnachweis" }
/** Bank import evidence carries a technical number; name it by kind and date. */
const documentLabel = (doc: BookkeepingDocumentRef) => doc.number?.startsWith("BANK-") ? `Bankimport-Nachweis${doc.date ? ` vom ${formatDate(doc.date)}` : ""}` : doc.number || doc.filename || "Originalbeleg"
export function SourceLinks({ owner, sources, documents, onSaved = () => {} }: { owner: BookkeepingOwner; sources: BookkeepingSource[]; documents: BookkeepingDocumentRef[]; onSaved?: () => void }) {
  const [selection, setSelection] = useState<{ source: BookkeepingSource; opener: HTMLElement } | null>(null)
  const refs = new Map<string, BookkeepingSource>()
  for (const source of sources) refs.set(`${source.kind}:${source.id}`, source)
  for (const doc of documents) refs.set(`document:${doc.id}`, { kind: "document", id: doc.id, label: documentLabel(doc) })
  return <div className="flex min-w-0 flex-col items-start gap-1.5">
    {[...refs.values()].map((source) => <Button key={`${source.kind}:${source.id}`} variant="link" className="h-auto max-w-full justify-start whitespace-normal p-0 text-left" onClick={(event) => setSelection({ source, opener: event.currentTarget })}>{source.kind === "document" ? <FileTextIcon data-icon="inline-start" /> : <LinkIcon data-icon="inline-start" />}<span className="min-w-0 break-words">{source.label && source.label !== sourceLabels[source.kind] ? `${sourceLabels[source.kind]}: ${source.label}` : `${sourceLabels[source.kind]} öffnen`}</span></Button>)}
    {selection && <SourceDrawer owner={owner} source={selection.source} documents={documents} opener={selection.opener} onClosed={() => setSelection(null)} onSaved={onSaved} />}
  </div>
}
function SourceDrawer({ owner, source, documents, opener, onClosed, onSaved }: { owner: BookkeepingOwner; source: BookkeepingSource; documents: BookkeepingDocumentRef[]; opener: HTMLElement; onClosed: () => void; onSaved: () => void }) {
  if (source.kind === "bank") return <TransactionDrawer owner={owner} bankId={source.id} opener={opener} onClosed={onClosed} onChanged={onSaved} />
  if (source.kind === "asset") return <AssetDrawer owner={owner} assetId={source.id} opener={opener} onClosed={onClosed} onSaved={onSaved} />
  if (source.kind === "invoice") return <InvoiceDrawer invoiceId={source.id} userId={owner.userId} today={new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date())} opener={opener} onClosed={onClosed} onSaved={onSaved} onRemoved={onSaved} finalFocus={() => opener.isConnected ? opener : document.getElementById("bookkeeping-title") ?? document.getElementById("transactions-title")} />
  if (source.kind === "document") return <BookkeepingDocumentDrawer owner={owner} documentId={source.id} opener={opener} onClosed={onClosed} onSaved={onSaved} />
  if (source.kind === "import") return <BookkeepingDrawer title="Importnachweis" description="Gespeicherte Ursprungsreferenz dieser Journalbuchung." opener={opener} onClosed={onClosed}><p className="break-words">{source.label}</p><SourceLinks owner={owner} sources={[]} documents={documents} onSaved={onSaved} /></BookkeepingDrawer>
  return <BookingSourceDrawer owner={owner} bookingId={source.id} opener={opener} onClosed={onClosed} onSaved={onSaved} />
}
type BookingSource = { id: string; type: string }
function BookingSourceDrawer({ owner, bookingId, opener, onClosed, onSaved }: { owner: BookkeepingOwner; bookingId: string; opener: HTMLElement; onClosed: () => void; onSaved: () => void }) {
  const [revision, setRevision] = useState(0)
  const resource = useBookkeepingResource<BookingSource>(owner, `/v1/bookings/${encodeURIComponent(bookingId)}`, revision)
  const booking = resource.data
  if (booking?.id === bookingId && booking.type === "entry") return <JournalDrawer owner={owner} bookingId={bookingId} opener={opener} onClosed={onClosed} onSaved={onSaved} />
  if (booking?.id === bookingId && booking.type === "bank") return <TransactionDrawer owner={owner} bankId={bookingId} opener={opener} onClosed={onClosed} onChanged={onSaved} />
  return <BookkeepingDrawer title="Buchungsquelle" description="Gespeicherten Ursprung prüfen." opener={opener} onClosed={onClosed}>
    <ResourceState loading={resource.loading} error={resource.error ?? "Die konkrete Buchungsquelle konnte nicht bestätigt werden."} empty={false} onRetry={() => setRevision((value) => value + 1)} emptyTitle="Quelle nicht verfügbar" emptyDescription="Bitte den Ursprung prüfen.">{null}</ResourceState>
  </BookkeepingDrawer>
}
export function BookkeepingDocumentDrawer({ owner, documentId, opener, onClosed, onSaved }: { owner: BookkeepingOwner; documentId: string; opener: HTMLElement; onClosed: () => void; onSaved: () => void }) {
  const [revision, setRevision] = useState(0)
  const [create, setCreate] = useState<HTMLElement | null>(null)
  const resource = useBookkeepingResource<DocumentRecord & { archived?: boolean }>(owner, `/v1/documents/${encodeURIComponent(documentId)}`, revision)
  const doc = resource.data
  const valid = doc?.id === documentId && Array.isArray(doc.links)
  const documentOwner = useMemo(() => ({ userId: owner.userId, tenantId: owner.tenantId }), [owner.userId, owner.tenantId])
  return <BookkeepingDrawer title={doc?.number || "Originalbeleg"} description="Originaldatei mit gespeicherter Prüfsumme und konkreten Verknüpfungen." opener={opener} onClosed={onClosed}>
    <ResourceState loading={resource.loading} error={resource.error ?? (!valid ? "Der Originalbeleg konnte nicht bestätigt werden." : null)} empty={false} onRetry={() => setRevision((value) => value + 1)} emptyTitle="Beleg nicht verfügbar" emptyDescription="Bitte Ursprung prüfen.">
      {valid && <><div className="flex flex-wrap items-center gap-2">{doc.archived && <Badge variant="outline">Archiviert</Badge>}<Badge variant="outline">{formatDate(doc.date)}</Badge><span className="text-sm">{doc.info}</span></div><DocumentPreview documentId={doc.id} file={null} owner={documentOwner} renderDownload={(action) => <BookkeepingDrawerActions>{action}</BookkeepingDrawerActions>} /><Separator /><SourceLinks owner={owner} sources={doc.links.map((link) => ({ kind: link.type, id: link.id, label: link.number || link.label }))} documents={[]} onSaved={onSaved} />{!doc.archived && <BookkeepingDrawerActions><Button variant="outline" className="h-auto min-h-8 max-w-full whitespace-normal" onClick={(event) => setCreate(event.currentTarget)}><PlusIcon data-icon="inline-start" />Als Anlage erfassen</Button></BookkeepingDrawerActions>}</>}
    </ResourceState>
    {!doc?.archived && create && <AssetCreateDrawer owner={owner} documentId={documentId} opener={create} onClosed={() => setCreate(null)} onSaved={onSaved} />}
  </BookkeepingDrawer>
}
