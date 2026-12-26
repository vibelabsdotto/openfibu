"use client"

import { useEffect, useRef, useState, type ReactNode } from "react"
import { ArrowRightIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@/components/ui/item"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { bookingText } from "@/lib/booking-labels"
import { bookkeepingError, bookkeepingRequest, type BookkeepingOwner } from "@/lib/bookkeeping-api"
import { formatExact, type RoundingDifference, type WholeCentsPreview } from "@/lib/cents"
import { formatDate, formatMinor, formatMonth } from "@/lib/format"
import { BookkeepingDrawer, ResourceState } from "./bookkeeping-shared"
import { useBookkeepingResource } from "./use-bookkeeping-resource"

type Props = { owner: BookkeepingOwner; opener: HTMLElement; onClosed: () => void; onSaved: () => void }

/** One write per click. A changed preview is read again before the next try. */
function useCentsWrite(owner: BookkeepingOwner, reload: () => void) {
  const action = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => () => action.current?.abort(), [])
  function write(path: string, body: object, saved: () => void) {
    if (action.current) return
    const controller = new AbortController(); action.current = controller
    setBusy(true); setError(null)
    void bookkeepingRequest<unknown>(owner, path, AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]), "POST", body)
      .then(() => { setDone(true); saved() })
      .catch((cause) => { if (!controller.signal.aborted) { setError(bookkeepingError(cause)); reload() } })
      .finally(() => { action.current = null; if (!controller.signal.aborted) setBusy(false) })
  }
  return { busy, done, error, write }
}
function Change({ title, meta, before, after }: { title: string; meta: string; before: ReactNode; after: ReactNode }) {
  return <Item variant="outline" size="sm" className="items-start">
    <ItemContent className="min-w-0 basis-40"><ItemTitle className="line-clamp-none break-words">{title}</ItemTitle><ItemDescription className="line-clamp-none break-words">{meta}</ItemDescription></ItemContent>
    <span className="flex flex-wrap items-center gap-x-2 text-sm tabular-nums"><span className="text-muted-foreground">{before}</span><ArrowRightIcon aria-hidden className="size-3.5 text-muted-foreground" /><span className="font-medium">{after}</span></span>
  </Item>
}

/** Puts every open draft on whole cents in one step. */
export function WholeCentsDrawer({ owner, opener, onClosed, onSaved }: Props) {
  const [revision, setRevision] = useState(0)
  const reload = () => setRevision((value) => value + 1)
  const resource = useBookkeepingResource<WholeCentsPreview>(owner, "/v1/bookings/whole-cents", revision)
  const { busy, done, error, write } = useCentsWrite(owner, reload)
  const data = resource.data
  const count = data ? data.count === 1 ? "1 Entwurf" : `${data.count} Entwürfe` : ""
  return <BookkeepingDrawer title="Entwürfe auf ganze Cent stellen" description="Bisherige und neue Beträge prüfen." opener={opener} onClosed={onClosed} busy={busy} closed={done}
    footer={<Button disabled={busy || done || resource.loading || !data?.count} onClick={() => { if (data) write("/v1/bookings/whole-cents", { expected_fingerprint: data.fingerprint }, () => { toast.add({ title: `${count} auf ganze Cent gestellt`, type: "success" }); onSaved() }) }}>{busy && <Spinner data-icon="inline-start" />}{count ? `${count} umstellen` : "Umstellen"}</Button>}>
    <p className="text-sm text-muted-foreground">Gebucht wird in ganzen Cent. Diese Entwürfe haben mehr Nachkommastellen. Hier siehst du vorher, was aus ihnen wird. Die Summe je Umsatz und Beleg bleibt gleich.</p>
    {error && <Alert variant="destructive"><AlertTitle>Nicht umgestellt</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
    <ResourceState loading={resource.loading} error={resource.error} empty={!!data && !data.count && !data.not_adjustable.length} onRetry={reload} emptyTitle="Alle Entwürfe stehen auf ganzen Cent" emptyDescription="Hier ist nichts zu tun.">
      {data && <>
        {data.count > 0 && <>
          <p className="text-sm">Summe vorher <span className="font-medium tabular-nums">{formatExact(data.total_before)}</span>, nachher <span className="font-medium tabular-nums">{formatExact(data.total_after)}</span></p>
          <ItemGroup className="gap-2" aria-label="Neue Beträge">{data.items.map((row) => <Change key={row.id} title={bookingText(row.notes) || row.document_number || "Ohne Buchungstext"}
            meta={`${formatDate(row.booking_date)}${row.debit_account_number || row.credit_account_number ? `, Soll ${row.debit_account_number ?? "fehlt"}, Haben ${row.credit_account_number ?? "fehlt"}` : ""}`}
            before={<>{formatExact(row.amount)}{row.tax_amount !== 0 && `, Steuer ${formatExact(row.tax_amount)}`}</>}
            after={row.removed ? "entfällt, weniger als ein halber Cent" : <>{formatMinor(row.new_amount)}{row.new_tax_amount !== 0 && `, Steuer ${formatMinor(row.new_tax_amount)}`}</>} />)}</ItemGroup>
        </>}
        {data.remaining.length > 0 && <Alert role="note"><AlertTitle>Danach bleibt ein Rest</AlertTitle><AlertDescription><ul className="flex flex-col gap-1">{data.remaining.map((row, index) => <li key={index} className="tabular-nums">{row.account_number ? `Konto ${row.account_number}, Beleg ${row.document_number || "ohne Nummer"}` : "Umsatz"}: {formatMinor(row.amount)}</li>)}</ul><p>Buche ihn als Rundungsdifferenz.</p></AlertDescription></Alert>}
        {data.not_adjustable.length > 0 && <Alert role="note"><AlertTitle>Hier nicht änderbar</AlertTitle><AlertDescription><p>Diese Buchungen hat OpenFibu aus einem anderen Vorgang erzeugt. Korrigiere sie dort.</p><ul className="flex flex-col gap-1">{data.not_adjustable.map((row) => <li key={row.id}>{formatDate(row.booking_date)}, {bookingText(row.notes) || row.document_number}: <span className="tabular-nums">{formatExact(row.amount)}</span></li>)}</ul></AlertDescription></Alert>}
      </>}
    </ResourceState>
  </BookkeepingDrawer>
}

/** Books posted remainders below one cent in an open month. Posted bookings stay as they are. */
export function RoundingDifferenceDrawer({ owner, period, opener, onClosed, onSaved }: Props & { period: string }) {
  const [revision, setRevision] = useState(0)
  const reload = () => setRevision((value) => value + 1)
  const resource = useBookkeepingResource<RoundingDifference>(owner, `/v1/bookings/rounding-difference?period=${period}`, revision)
  const { busy, done, error, write } = useCentsWrite(owner, reload)
  const data = resource.data
  return <BookkeepingDrawer title="Rundungsdifferenz buchen" description="Reste je Konto prüfen und buchen." opener={opener} onClosed={onClosed} busy={busy} closed={done}
    footer={<Button disabled={busy || done || resource.loading || !data?.items.length || data.blocking_issues.length > 0} onClick={() => { if (data) write("/v1/bookings/rounding-difference", { period, expected_fingerprint: data.fingerprint }, () => { toast.add({ title: "Rundungsdifferenz als Entwurf gebucht", type: "success" }); onSaved() }) }}>{busy && <Spinner data-icon="inline-start" />}Als Entwurf buchen</Button>}>
    <p className="text-sm text-muted-foreground">Frühere Buchungen enthielten Bruchteile eines Cents. Sie sind festgeschrieben und bleiben unverändert. Eine kleine Buchung im {formatMonth(period)} gleicht die Reste aus.</p>
    {error && <Alert variant="destructive"><AlertTitle>Nicht gebucht</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
    <ResourceState loading={resource.loading} error={resource.error} empty={!!data && !data.items.length} onRetry={reload} emptyTitle="Alle Konten stehen auf ganzen Cent" emptyDescription="Hier ist nichts zu tun.">
      {data && <>
        {data.blocking_issues.map((issue) => <Alert key={issue.code} variant="destructive"><AlertTitle>So noch nicht möglich</AlertTitle><AlertDescription>{issue.message}</AlertDescription></Alert>)}
        <p className="text-sm">Gebucht wird am {formatDate(data.date)} gegen Konto {data.account_number}{data.account_name ? ` ${data.account_name}` : ""}, mit einem gemeinsamen Eigenbeleg.</p>
        <ItemGroup className="gap-2" aria-label="Reste je Konto">{data.items.map((row) => <Change key={row.account_id} title={`${row.account_number} ${row.account_name}`} meta={`Differenz ${formatExact(row.difference)}`} before={formatExact(row.balance)} after={formatMinor(row.balance + row.difference)} />)}</ItemGroup>
      </>}
    </ResourceState>
  </BookkeepingDrawer>
}
