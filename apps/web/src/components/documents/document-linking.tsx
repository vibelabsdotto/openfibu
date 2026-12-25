"use client"

import { useEffect, useState } from "react"
import Link from "@/lib/navigation"
import { ArrowUpRightIcon, BookOpenIcon, LinkIcon, RefreshCwIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from "@/components/ui/combobox"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@/components/ui/item"
import { Skeleton } from "@/components/ui/skeleton"
import { documentError, listDocumentBookings, type DocumentOwner } from "@/lib/document-api"
import { bookingAmount, bookingLabel, documentDate, documentLinkHref, documentLinkKind, documentLinkTitle, type DocumentBooking, type DocumentRecord } from "@/lib/documents"
import { TaxCatalogState, TaxDetails } from "@/components/taxes/tax-details"
import { useTaxCaseCatalog } from "@/components/taxes/use-tax-case-catalog"

/** `unsaved` blocks booking: the booking takes over the saved details of the receipt. */
export function DocumentLinks({ document, onLink, onBook, unsaved = false }: { document: DocumentRecord; onLink?: () => void; onBook?: () => void; unsaved?: boolean }) {
  return <section aria-label="Bestehende Verknüpfungen" className="flex min-w-0 flex-col gap-3">
    <div className="flex items-center justify-between gap-2">
      <h3 className="text-sm font-medium">Verknüpfungen</h3>
      {onLink && document.links.length > 0 && <Button type="button" variant="ghost" size="sm" onClick={onLink}><LinkIcon data-icon="inline-start" />Weitere verknüpfen</Button>}
    </div>
    {document.links.length ? <ItemGroup className="gap-2">{document.links.map((link) => <Item key={`${link.type}:${link.id}`} variant="outline" size="sm" render={<Link href={documentLinkHref(link)} />}>
      <ItemContent className="min-w-0">
        <ItemTitle className="w-full truncate">{documentLinkTitle(link)}</ItemTitle>
        <ItemDescription className="flex flex-wrap items-center gap-x-2 tabular-nums">
          <span>{documentDate(link.date)}</span>
          {link.number && <span>{link.type === "invoice" ? link.number : `Beleg ${link.number}`}</span>}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <Badge variant="outline">{documentLinkKind(link)}</Badge>
        <ArrowUpRightIcon aria-hidden className="size-4 text-muted-foreground" />
      </ItemActions>
    </Item>)}</ItemGroup>
      : <Empty className="border p-4">
        <EmptyHeader>
          <EmptyTitle>Noch nicht verknüpft</EmptyTitle>
          <EmptyDescription>{onBook ? "Buche den Beleg oder verknüpfe ihn mit einem Umsatz oder einer Buchung, die es schon gibt." : "Verknüpfe den Beleg mit dem passenden Umsatz oder einer Buchung."}</EmptyDescription>
        </EmptyHeader>
        {(onLink || onBook) && <EmptyContent>
          <div className="flex flex-wrap justify-center gap-2">
            {onBook && <Button type="button" disabled={unsaved} onClick={onBook}><BookOpenIcon data-icon="inline-start" />Buchen</Button>}
            {onLink && <Button type="button" variant="outline" onClick={onLink}><LinkIcon data-icon="inline-start" />Verknüpfen</Button>}
          </div>
          {onBook && unsaved && <p className="text-xs text-muted-foreground">Speichere zuerst deine Angaben, dann kannst du buchen.</p>}
        </EmptyContent>}
      </Empty>}
  </section>
}

function BookingOption({ booking }: { booking: DocumentBooking }) {
  return <div className="flex w-full min-w-0 items-start justify-between gap-3 py-1">
    <div className="flex min-w-0 flex-col gap-1">
      <span className="truncate" title={bookingLabel(booking)}>{bookingLabel(booking)}</span>
      <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <Badge variant="outline">{booking.type === "bank" ? "Umsatz" : "Buchung"}</Badge>
        <span className="tabular-nums">{documentDate(booking.booking_date)}</span>
        {booking.document_number && <span>Beleg {booking.document_number}</span>}
      </span>
    </div>
    <span className="shrink-0 text-sm tabular-nums">{bookingAmount(booking)}</span>
  </div>
}

export function DocumentLinking({ document, owner, selected, onSelect, onBook, disabled }: {
  onBook?: () => void; document: DocumentRecord; owner: DocumentOwner; selected: DocumentBooking | null; onSelect: (booking: DocumentBooking | null) => void; disabled: boolean
}) {
  const [resource, setResource] = useState<{ rows?: DocumentBooking[]; error?: string }>({})
  const [revision, setRevision] = useState(0)
  const { userId, tenantId } = owner
  const catalog = useTaxCaseCatalog(userId, owner, revision)
  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60000)])
    void listDocumentBookings({ userId, tenantId }, signal).then((rows) => { if (!controller.signal.aborted) setResource({ rows }) })
      .catch((error) => { if (!controller.signal.aborted) setResource({ error: documentError(error) }) })
    return () => controller.abort()
  }, [userId, tenantId, revision])
  const linked = new Set(document.links.filter((link) => link.type === "booking").map((link) => link.id))
  const available = resource.rows?.filter((row) => !linked.has(row.id)) ?? []
  if (document.kind === "bank_source") return <DocumentLinks document={document} />
  return <div className="flex flex-col gap-6">
    <FieldGroup>
      <Field data-disabled={disabled}>
        <FieldLabel htmlFor="document-booking">Umsatz oder Buchung</FieldLabel>
        <FieldDescription>Suche nach Text, Belegnummer, Datum oder Betrag.</FieldDescription>
        {!resource.rows && !resource.error ? <Skeleton className="h-10 w-full" aria-label="Buchungen werden geladen" /> : resource.error ? <Alert variant="destructive"><AlertTitle>Umsätze und Buchungen nicht geladen</AlertTitle><AlertDescription>{resource.error}<Button type="button" variant="outline" disabled={disabled} onClick={() => { setResource({}); setRevision((value) => value + 1) }}><RefreshCwIcon data-icon="inline-start" />Erneut laden</Button></AlertDescription></Alert>
          : !available.length ? <Empty className="border"><EmptyHeader><EmptyMedia variant="icon"><LinkIcon /></EmptyMedia><EmptyTitle>Nichts zum Verknüpfen</EmptyTitle><EmptyDescription>Es gibt noch keine Umsätze oder Buchungen, oder alle sind schon mit diesem Beleg verknüpft.</EmptyDescription></EmptyHeader>{onBook && <EmptyContent><Button type="button" disabled={disabled} onClick={onBook}><BookOpenIcon data-icon="inline-start" />Beleg buchen</Button></EmptyContent>}</Empty>
            : <Combobox items={available} value={selected} onValueChange={onSelect} disabled={disabled}
              itemToStringValue={(booking) => booking.id} itemToStringLabel={bookingLabel} isItemEqualToValue={(a, b) => a.id === b.id}
              filter={(booking, query) => `${bookingLabel(booking)} ${booking.document_number} ${booking.booking_date} ${documentDate(booking.booking_date)} ${booking.amount_eur} ${bookingAmount(booking)}`.toLocaleLowerCase("de-DE").includes(query.toLocaleLowerCase("de-DE"))}>
              <ComboboxInput id="document-booking" placeholder="Umsatz oder Buchung suchen" disabled={disabled} showClear />
              <ComboboxContent><ComboboxEmpty>Nichts gefunden.</ComboboxEmpty><ComboboxList>{(booking: DocumentBooking) => <ComboboxItem key={booking.id} value={booking}>
                <BookingOption booking={booking} />
              </ComboboxItem>}</ComboboxList></ComboboxContent>
            </Combobox>}
      </Field>
    </FieldGroup>
    {selected && <Item variant="muted">
      <ItemContent className="min-w-0">
        <ItemTitle className="break-words">{bookingLabel(selected)}</ItemTitle>
        <ItemDescription>Verknüpfen ändert weder Betrag noch Zahlungsstand.</ItemDescription>
      </ItemContent>
      <ItemActions className="flex-col items-end gap-1"><span className="text-sm tabular-nums">{bookingAmount(selected)}</span><span className="text-xs text-muted-foreground tabular-nums">{documentDate(selected.booking_date)}</span></ItemActions>
    </Item>}
    {selected && <><TaxCatalogState resource={catalog} /><TaxDetails value={selected} catalog={catalog.data} /></>}
    {document.links.length > 0 && <DocumentLinks document={document} />}
  </div>
}
