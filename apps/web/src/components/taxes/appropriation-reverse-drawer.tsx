"use client"

import { useEffect, useRef, useState } from "react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"
import { BookkeepingDrawer } from "@/components/bookkeeping/bookkeeping-shared"
import type { AppropriationRecord } from "@/lib/appropriations"
import { bookkeepingError, bookkeepingRequest, type BookkeepingOwner } from "@/lib/bookkeeping-api"
import { formatDate } from "@/lib/format"
import { berlinToday } from "@/lib/periods"
import { PlannedBookings } from "./appropriation-shared"

export function AppropriationReverseDrawer({ owner, record, opener, onClosed, onDone }: { owner: BookkeepingOwner; record: AppropriationRecord; opener: HTMLElement; onClosed: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("")
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const action = useRef<AbortController | null>(null)
  useEffect(() => () => action.current?.abort(), [])
  const posted = record.bookings.some((booking) => booking.status !== "draft")
  async function submit() {
    if (action.current) return
    const controller = new AbortController(); action.current = controller
    const signal = () => AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])
    setBusy(true); setError(null)
    try {
      const path = `/v1/appropriations/${record.id}`
      const result = await bookkeepingRequest<AppropriationRecord>(owner, `${path}/reverse`, signal(), "POST", { reason: reason.trim() })
        .catch(async (cause: unknown) => {
          const stored = await bookkeepingRequest<AppropriationRecord>(owner, path, signal())
          if (stored.status !== "reversed") throw cause
          return stored
        })
      if (result.status !== "reversed") throw new Error("unconfirmed")
      setDone(true); onDone()
      toast.add({ title: "Ergebnisverwendung storniert", description: posted ? "Die Gegenbuchungen stehen als Entwurf im Journal." : "Die Entwürfe sind gelöscht.", type: "success" })
    } catch (cause) { if (!controller.signal.aborted) setError(bookkeepingError(cause)) }
    finally { action.current = null; if (!controller.signal.aborted) setBusy(false) }
  }
  return <BookkeepingDrawer size="sm" title={`Ergebnisverwendung ${record.fiscal_year} stornieren`} description="Storno begründen und bestätigen." opener={opener} onClosed={onClosed} busy={busy} dirty={!!reason.trim() && !done} closed={done}
    footer={<Button variant="destructive" disabled={busy || done || reason.trim().length < 10} onClick={() => void submit()}>{busy && <Spinner data-icon="inline-start" />}Stornieren</Button>}>
    {error && <Alert variant="destructive"><AlertTitle>Storno nicht bestätigt</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
    <p className="text-sm text-muted-foreground">{posted ? `Festgeschriebene Buchungen bekommen eine Gegenbuchung am ${formatDate(berlinToday())}. Entwürfe werden gelöscht.` : "Die Buchungen sind noch Entwürfe und werden gelöscht."} Danach kannst du neu buchen.</p>
    <PlannedBookings bookings={record.bookings} />
    <Field><FieldLabel htmlFor="appropriation-reverse-reason">Begründung</FieldLabel><Textarea id="appropriation-reverse-reason" maxLength={2000} required value={reason} disabled={busy || done} onChange={(event) => setReason(event.target.value)} /><FieldDescription>Mindestens 10 Zeichen.</FieldDescription></Field>
  </BookkeepingDrawer>
}
