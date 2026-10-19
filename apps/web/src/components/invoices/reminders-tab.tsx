"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { BellRingIcon, ExternalLinkIcon, MailIcon, SendIcon, StampIcon } from "lucide-react"
import { ReminderDrawer } from "./reminder-send-dialog"
import { InvoiceSendDialog } from "./invoice-send-dialog"
import { Spinner } from "@/components/ui/spinner"
import { authClient } from "@/lib/auth-client"
import { currentInvoiceOwner, invoiceError, invoiceRequest, type InvoiceOwner } from "@/lib/invoice-api"
import type { Invoice } from "@/lib/invoices"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { EMPTY, formatDate, formatMinor } from "@/lib/format"
import {
  assertDuePreview,
  assertReminderList,
  reminderError,
  reminderLevelLabel,
  reminderRequest,
  reminderState,
  remindActionLabel,
  type DuePreviewItem,
  type Reminder,
} from "@/lib/reminders"
import { InvoiceRowMenu } from "./invoice-row-menu"

function berlinToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date())
}

function daysSince(date: string | null, today: string): number | null {
  if (!date) return null
  const diff = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86400000)
  return Number.isFinite(diff) ? diff : null
}

/** Älteste Fälligkeit zuerst, dann Nummer absteigend. */
function compareDue(a: DuePreviewItem, b: DuePreviewItem): number {
  if (a.due_date !== b.due_date) {
    if (!a.due_date) return 1
    if (!b.due_date) return -1
    return a.due_date < b.due_date ? -1 : 1
  }
  return b.number.localeCompare(a.number, "de", { numeric: true })
}

type Target = { invoiceId: string; mode: "send" | "mark" }

/**
 * Tab „Überfällig“: überfällige Rechnungen mit vorgeschlagener Stufe und
 * „Erinnern“ bzw. „Mahnen“. Der Mahnverlauf steht im Drawer und im
 * Rechnungs-Drawer.
 */
export function RemindersTab({
  prefill,
}: {
  prefill: { invoiceId: string; nonce: number } | null
}) {
  const [revision, setRevision] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [today] = useState(berlinToday)
  const [due, setDue] = useState<DuePreviewItem[]>([])
  const [reminders, setReminders] = useState<Reminder[]>([])
  const [target, setTarget] = useState<Target | null>(() => prefill ? { invoiceId: prefill.invoiceId, mode: "send" } : null)
  const [sendTarget, setSendTarget] = useState<{ invoice: Invoice; owner: InvoiceOwner; open: boolean; seq: number } | null>(null)
  const [sendLoading, setSendLoading] = useState<string | null>(null)
  const [sendError, setSendError] = useState<string | null>(null)
  const session = authClient.useSession()
  const sessionUserId = (session.data?.user as { id?: string } | undefined)?.id
  const opener = useRef<HTMLElement | null>(null)
  // Each opening is a new send dialog with its own idempotency key.
  const sendSeq = useRef(0)

  const reload = useCallback(() => { setLoading(true); setRevision((value) => value + 1) }, [])
  const finalFocus = useCallback(
    () => opener.current?.isConnected ? opener.current : document.getElementById("invoice-list-focus"),
    [],
  )

  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])
    Promise.all([
      reminderRequest<unknown>("/v1/reminders?due_within_days=0", { signal }),
      reminderRequest<unknown>("/v1/reminders", { signal }),
    ])
      .then(([preview, list]) => {
        if (controller.signal.aborted) return
        setDue(assertDuePreview(preview))
        setReminders(assertReminderList(list))
        setLoadError(null)
        setLoading(false)
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return
        setLoadError(reminderError(cause))
        setLoading(false)
      })
    return () => controller.abort()
  }, [revision])

  const rows = useMemo(() => due.filter((item) => item.overdue).sort(compareDue), [due])
  const latestByInvoice = useMemo(() => {
    const map = new Map<string, Reminder>()
    for (const reminder of reminders) {
      const known = map.get(reminder.invoice_id)
      if (!known || (reminder.sent_at ?? "9") > (known.sent_at ?? "9")) map.set(reminder.invoice_id, reminder)
    }
    return map
  }, [reminders])

  function open(invoiceId: string, mode: Target["mode"], from: HTMLElement | null) {
    opener.current = from
    setTarget({ invoiceId, mode })
  }

  /** Never sent: open the regular invoice send dialog, same as „Senden“ in the invoice drawer. */
  async function openSend(invoiceId: string, from: HTMLElement | null) {
    if (sendLoading) return
    opener.current = from
    setSendError(null)
    if (!sessionUserId) {
      setSendError("Die Anmeldung konnte nicht geprüft werden. Bitte erneut anmelden.")
      return
    }
    setSendLoading(invoiceId)
    try {
      const owner = await currentInvoiceOwner(sessionUserId)
      const invoice = await invoiceRequest<Invoice>(`/v1/invoices/${encodeURIComponent(invoiceId)}`)
      await currentInvoiceOwner(sessionUserId, owner)
      if (invoice.id !== invoiceId || invoice.document_type !== "invoice" || !Array.isArray(invoice.items))
        throw new Error("Die Rechnungsdaten konnten nicht bestätigt werden.")
      setSendTarget({ invoice, owner, open: true, seq: ++sendSeq.current })
    } catch (cause) {
      setSendError(invoiceError(cause))
    } finally {
      setSendLoading(null)
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {sendError && (
        <Alert variant="destructive">
          <AlertTitle>Rechnung nicht geöffnet</AlertTitle>
          <AlertDescription>{sendError}</AlertDescription>
        </Alert>
      )}
      {loadError && (
        <Alert variant="destructive">
          <AlertTitle>Überfällige Rechnungen nicht geladen</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-3">
            {loadError}
            <Button variant="outline" onClick={reload}>Erneut versuchen</Button>
          </AlertDescription>
        </Alert>
      )}

      {loading ? (
        <div className="flex flex-col gap-3 rounded-xl border bg-background p-4" role="status" aria-label="Überfällige Rechnungen werden geladen">
          <Skeleton className="h-8 w-full" />
          {Array.from({ length: 3 }, (_, index) => <Skeleton key={index} className="h-12 w-full" />)}
        </div>
      ) : !loadError && (rows.length === 0 ? (
        <Empty className="min-h-72 rounded-xl border bg-background">
          <EmptyHeader>
            <EmptyMedia variant="icon"><BellRingIcon /></EmptyMedia>
            <EmptyTitle>Nichts überfällig</EmptyTitle>
            <EmptyDescription>Hier erscheinen offene Rechnungen, deren Fälligkeit vorbei ist.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="min-w-0 overflow-hidden rounded-xl border bg-background">
          <Table aria-label="Überfällige Rechnungen" className="table-fixed">
            <TableHeader>
              <TableRow>
                <TableHead>Rechnung</TableHead>
                <TableHead className="hidden md:table-cell">Kunde</TableHead>
                <TableHead className="hidden sm:table-cell">Fällig seit</TableHead>
                <TableHead className="w-24 text-right sm:w-28">Offen</TableHead>
                <TableHead className="hidden lg:table-cell">Zuletzt gemahnt</TableHead>
                <TableHead className="w-32 sm:w-40"><span className="sr-only">Aktionen</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => {
                const latest = latestByInvoice.get(row.invoice_id)
                const latestState = latest ? reminderState(latest) : null
                const pending = latestState === "unknown" || latestState === "sending"
                const notSent = !row.sent
                const blocked = !notSent && (!!row.reminder_blocked_reason || !row.suggested_level)
                const days = daysSince(row.due_date, today)
                const last = latest && latest.sent_at
                  ? `${reminderLevelLabel(latest.level)} am ${formatDate(latest.sent_at)}`
                  : null
                const action = notSent ? "Rechnung senden" : pending ? "Versand prüfen" : remindActionLabel(row.suggested_level)
                return (
                  <TableRow key={row.invoice_id}>
                    <TableCell className="whitespace-normal">
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="font-medium [overflow-wrap:anywhere]">{row.number}</span>
                        {notSent && <Badge variant="outline" className="h-auto max-w-full whitespace-normal">Noch nicht versendet</Badge>}
                      </span>
                      {row.buyer_name && <span className="mt-1 block text-xs text-muted-foreground [overflow-wrap:anywhere] md:hidden">{row.buyer_name}</span>}
                      <span className="mt-1 block text-xs text-muted-foreground sm:hidden">
                        Fällig seit {formatDate(row.due_date)}
                      </span>
                      {!notSent && <span className="mt-1 block text-xs text-muted-foreground lg:hidden">{last ?? "Noch nicht gemahnt"}</span>}
                    </TableCell>
                    <TableCell className="hidden whitespace-normal [overflow-wrap:anywhere] md:table-cell">
                      {row.buyer_name ?? <span className="text-muted-foreground">{EMPTY}</span>}
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">
                      <div className="flex flex-col gap-0.5">
                        <span className="tabular-nums">{formatDate(row.due_date)}</span>
                        {days !== null && <span className="text-xs text-muted-foreground">{days === 1 ? "seit 1 Tag" : `seit ${days} Tagen`}</span>}
                      </div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{formatMinor(row.remaining)}</TableCell>
                    <TableCell className="hidden whitespace-normal lg:table-cell">
                      {notSent
                        ? <span className="text-muted-foreground">Erst die Rechnung senden</span>
                        : pending ? <Badge variant="secondary">Versand unklar</Badge> : last ?? <span className="text-muted-foreground">Noch nicht</span>}
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center justify-end gap-1">
                        {notSent ? (
                          <Button
                            size="sm"
                            aria-busy={sendLoading === row.invoice_id}
                            aria-label={`${action}: Rechnung ${row.number}`}
                            onClick={(event) => void openSend(row.invoice_id, event.currentTarget)}
                          >
                            {sendLoading === row.invoice_id ? <Spinner data-icon="inline-start" aria-hidden /> : <SendIcon data-icon="inline-start" />}
                            <span className="sm:hidden">Senden</span>
                            <span className="hidden sm:inline">{action}</span>
                          </Button>
                        ) : blocked ? (
                          <Badge variant="outline" className="whitespace-normal">Erst Steuerergänzung</Badge>
                        ) : (
                          <Button
                            size="sm"
                            variant={pending ? "outline" : "default"}
                            aria-label={`${action}: Rechnung ${row.number}`}
                            onClick={(event) => open(row.invoice_id, "send", event.currentTarget)}
                          >
                            <MailIcon data-icon="inline-start" />{action}
                          </Button>
                        )}
                        <InvoiceRowMenu label={`Weitere Aktionen für Rechnung ${row.number}`} overlayOpen={!!target || !!sendTarget?.open}>
                          {(menuOpener) => <>
                            {!blocked && !notSent && <DropdownMenuItem onClick={() => open(row.invoice_id, "mark", menuOpener())}>
                              <StampIcon />Als gemahnt markieren
                            </DropdownMenuItem>}
                            <DropdownMenuItem render={<a href={`/invoices?invoice_id=${encodeURIComponent(row.invoice_id)}`} />}>
                              <ExternalLinkIcon />Rechnung öffnen
                            </DropdownMenuItem>
                          </>}
                        </InvoiceRowMenu>
                      </div>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
      ))}

      {target && (
        <ReminderDrawer
          key={`${target.invoiceId}:${target.mode}`}
          invoiceId={target.invoiceId}
          initialMode={target.mode}
          finalFocus={finalFocus}
          onClose={() => setTarget(null)}
          onDone={reload}
        />
      )}
      {/* Stays mounted after closing so the drawer can animate out and return focus. */}
      {sendTarget && (
        <InvoiceSendDialog
          key={sendTarget.seq}
          invoice={sendTarget.invoice}
          owner={sendTarget.owner}
          open={sendTarget.open}
          onOpenChange={(next) => setSendTarget((current) => current && { ...current, open: next })}
          onSent={reload}
        />
      )}
    </div>
  )
}
