"use client"

import { useEffect, useState } from "react"
import { LinkIcon, RefreshCwIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from "@/components/ui/combobox"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Skeleton } from "@/components/ui/skeleton"
import { documentError, listDocumentBookings, type DocumentOwner } from "@/lib/document-api"
import { bookingAmount, bookingLabel, documentDate, type DocumentBooking, type DocumentRecord } from "@/lib/documents"
import { TaxCatalogState, TaxDetails } from "@/components/taxes/tax-details"
import { useTaxCaseCatalog } from "@/components/taxes/use-tax-case-catalog"

export function DocumentLinks({ document }: { document: DocumentRecord }) {
  return <section aria-label="Bestehende Verknüpfungen" className="flex min-w-0 flex-col gap-3">
    <h3 className="text-sm font-medium">Verknüpfungen</h3>
    {document.links.length ? <ul className="flex flex-col gap-3">{document.links.map((link) => <li key={`${link.type}:${link.id}`} className="flex min-w-0 flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2"><Badge variant="outline">{link.type === "invoice" ? "Anhang" : link.booking_type === "bank" ? "Banktransaktion" : "Buchung"}</Badge><span className="break-all text-sm">{link.number || "Ohne Nummer"}</span><span className="text-xs text-muted-foreground">{documentDate(link.date)}</span></div>
      <p className="break-words text-sm text-muted-foreground">{link.label}</p>
    </li>)}</ul> : <p className="text-sm text-muted-foreground">Noch nicht mit einem Vorgang verknüpft.</p>}
    <p className="text-xs text-muted-foreground">{document.kind === "bank_source" ? "Die Banktransaktion stammt aus dem Import. Diese Zuordnung ist keine Finanzbuchung und keine Zahlungsbestätigung." : "Eine Verknüpfung ist keine Festschreibung und keine Zahlungsbestätigung."}</p>
  </section>
}
export function DocumentLinking({ document, owner, selected, onSelect, disabled }: {
  document: DocumentRecord; owner: DocumentOwner; selected: DocumentBooking | null; onSelect: (booking: DocumentBooking | null) => void; disabled: boolean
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
    <DocumentLinks document={document} />
    <FieldGroup>
      <Field data-disabled={disabled}>
        <FieldLabel htmlFor="document-booking">Buchung oder Banktransaktion auswählen</FieldLabel>
        <FieldDescription>Suche nach Beschreibung, Belegnummer, Datum oder Betrag. Es wird nur der vorhandene Vorgang verknüpft, keine neue Buchung angelegt.</FieldDescription>
        {!resource.rows && !resource.error ? <Skeleton className="h-10 w-full" aria-label="Buchungen werden geladen" /> : resource.error ? <Alert variant="destructive"><AlertTitle>Buchungen nicht geladen</AlertTitle><AlertDescription>{resource.error}<Button type="button" variant="outline" disabled={disabled} onClick={() => { setResource({}); setRevision((value) => value + 1) }}><RefreshCwIcon data-icon="inline-start" />Erneut laden</Button></AlertDescription></Alert>
          : !available.length ? <Empty className="border"><EmptyHeader><EmptyMedia variant="icon"><LinkIcon /></EmptyMedia><EmptyTitle>Keine weiteren Vorgänge verfügbar</EmptyTitle><EmptyDescription>Es gibt noch keine Buchungen oder Kontobewegungen, oder alle vorhandenen Vorgänge sind bereits mit diesem Beleg verknüpft.</EmptyDescription></EmptyHeader></Empty>
            : <Combobox items={available} value={selected} onValueChange={onSelect} disabled={disabled}
              itemToStringValue={(booking) => booking.id} itemToStringLabel={bookingLabel} isItemEqualToValue={(a, b) => a.id === b.id}
              filter={(booking, query) => `${bookingLabel(booking)} ${booking.document_number} ${booking.booking_date} ${documentDate(booking.booking_date)} ${booking.amount_eur} ${bookingAmount(booking)}`.toLocaleLowerCase("de-DE").includes(query.toLocaleLowerCase("de-DE"))}>
              <ComboboxInput id="document-booking" placeholder="Vorgang suchen …" disabled={disabled} showClear />
              <ComboboxContent><ComboboxEmpty>Keine passenden Vorgänge gefunden.</ComboboxEmpty><ComboboxList>{(booking: DocumentBooking) => <ComboboxItem key={booking.id} value={booking}>
                <div className="flex min-w-0 flex-col gap-1 py-1"><span className="break-words">{bookingLabel(booking)}</span><span className="text-xs text-muted-foreground">{documentDate(booking.booking_date)} · {bookingAmount(booking)} · {booking.type === "bank" ? "Banktransaktion" : "Buchung"}{booking.document_number ? ` · ${booking.document_number}` : ""}</span></div>
              </ComboboxItem>}</ComboboxList></ComboboxContent>
            </Combobox>}
      </Field>
    </FieldGroup>
    {selected && <><TaxCatalogState resource={catalog} /><TaxDetails value={selected} catalog={catalog.data} /></>}
    {selected && <Alert><AlertTitle>Ausgewählte Verknüpfung</AlertTitle><AlertDescription><p className="break-words">{document.number} mit {bookingLabel(selected)}</p><p>{documentDate(selected.booking_date)} · {bookingAmount(selected)}</p><p>Erst mit „Verknüpfen“ bestätigen. Der Buchungsbetrag und der Zahlungsstand bleiben unverändert.</p></AlertDescription></Alert>}
  </div>
}
