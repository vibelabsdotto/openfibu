"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { BellRingIcon, MailIcon, PencilIcon, PlusIcon, RefreshCwIcon, Trash2Icon } from "lucide-react"
import { ReminderSendDialog } from "./reminder-send-dialog"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@/components/ui/combobox"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@/components/ui/item"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { invoiceRequest } from "@/lib/invoice-api"
import {
  buyerName,
  formatDate,
  formatMoney,
  openAmount,
  openStatuses,
  statusLabels,
  type Invoice,
} from "@/lib/invoices"
import { removalBlockReason } from "@/lib/removal-api"
import {
  assertDuePreview,
  assertReminder,
  assertReminderList,
  reminderError,
  reminderLevelLabel,
  reminderLevels,
  reminderRequest,
  type DuePreviewItem,
  type Reminder,
  type ReminderLevel,
} from "@/lib/reminders"
import { InvoiceDeleteMenuItem, InvoiceRowMenu } from "./invoice-row-menu"

type FormState = {
  editingId: string | null
  invoiceId: string
  level: ReminderLevel
  sentAt: string
  initialSentAt: string
  notes: string
  error: string | null
  invoiceMissing: boolean
  busy: boolean
}

const emptyForm: FormState = {
  editingId: null,
  invoiceId: "",
  level: 1,
  sentAt: "",
  initialSentAt: "",
  notes: "",
  error: null,
  invoiceMissing: false,
  busy: false,
}

/** Rechnungsangaben für Liste, Auswahl und Kopfzeile. */
type InvoiceInfo = {
  id: string
  number: string
  customer: string | null
  remaining: number | null
  dueDate: string | null
  status: Invoice["status"] | null
}

type Candidate = InvoiceInfo & { label: string; overdue: boolean | null }

function formatSentAt(value: string): string {
  const time = Date.parse(value)
  if (!Number.isFinite(time)) return value
  return new Intl.DateTimeFormat("de-DE", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(time))
}

function formatSentDay(value: string): string {
  const time = Date.parse(value)
  if (!Number.isFinite(time)) return value
  return new Intl.DateTimeFormat("de-DE", { dateStyle: "medium" }).format(new Date(time))
}

/** Kalendertag in lokaler Zeit, passend zur Anzeige des Mahndatums. */
function toDateInput(value: string): string {
  const time = Date.parse(value)
  if (!Number.isFinite(time)) return ""
  const date = new Date(time)
  const pad = (part: number) => String(part).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function sendLocked(reminder: Reminder): boolean {
  return reminder.delete_block_reason === "reminder_send_history"
}

function isInvoiceList(value: unknown): value is Invoice[] {
  return Array.isArray(value) && value.every((row) =>
    !!row && typeof (row as Invoice).id === "string" && typeof (row as Invoice).status === "string")
}

export function RemindersTab({
  prefill,
  headerActions,
}: {
  prefill: { invoiceId: string; nonce: number } | null
  headerActions: HTMLDivElement | null
}) {
  const [revision, setRevision] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reminders, setReminders] = useState<Reminder[]>([])
  const [due, setDue] = useState<DuePreviewItem[]>([])
  const [invoices, setInvoices] = useState<Invoice[]>([])
  const [dialog, setDialog] = useState<FormState | null>(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const opener = useRef<HTMLElement | null>(null)
  const [sendTarget, setSendTarget] = useState<Reminder | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Reminder | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const consumedPrefill = useRef<number | null>(null)

  const reload = useCallback(() => { setLoading(true); setRevision((value) => value + 1) }, [])
  const finalFocus = useCallback(
    () => opener.current?.isConnected ? opener.current : document.getElementById("invoice-list-focus"),
    [],
  )

  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])
    void (async () => {
      const [list, preview, invoiceList] = await Promise.all([
        reminderRequest<unknown>("/v1/reminders", { signal }),
        reminderRequest<unknown>("/v1/reminders?due_within_days=7", { signal }),
        // Nur für Kundenname und Auswahl; Mahnungen bleiben auch ohne diese Liste nutzbar.
        invoiceRequest<unknown>("/v1/invoices?type=invoice", { signal }).catch(() => null),
      ])
      if (controller.signal.aborted) return
      const dueItems = assertDuePreview(preview)
      setReminders(assertReminderList(list))
      setDue(dueItems)
      setInvoices(isInvoiceList(invoiceList) ? invoiceList : [])
      setLoadError(null)
      setLoading(false)
    })().catch((cause: unknown) => {
      if (!controller.signal.aborted) {
        setLoadError(reminderError(cause))
        setLoading(false)
      }
    })
    return () => controller.abort()
  }, [revision])

  // Vorbelegung aus dem Rechnungs-Drawer („Mahnung anlegen"): Drawer öffnen,
  // sobald die Fälligkeitsvorschau geladen ist.
  useEffect(() => {
    if (!prefill || loading || consumedPrefill.current === prefill.nonce) return
    consumedPrefill.current = prefill.nonce
    setDrawerOpen(true)
    const match = due.find((item) => item.invoice_id === prefill.invoiceId)
    setDialog({
      ...emptyForm,
      invoiceId: prefill.invoiceId,
      level: match?.suggested_level ?? 1,
    })
  }, [prefill, loading, due])

  const infos = useMemo(() => {
    const map = new Map<string, InvoiceInfo>()
    for (const invoice of invoices) {
      map.set(invoice.id, {
        id: invoice.id,
        number: invoice.number ?? "Ohne Nummer",
        customer: buyerName(invoice),
        remaining: openAmount(invoice),
        dueDate: invoice.due_date,
        status: invoice.status,
      })
    }
    for (const reminder of reminders) {
      if (reminder.invoice_number && !map.has(reminder.invoice_id))
        map.set(reminder.invoice_id, { id: reminder.invoice_id, number: reminder.invoice_number, customer: null, remaining: null, dueDate: null, status: null })
    }
    for (const item of due) {
      const known = map.get(item.invoice_id)
      map.set(item.invoice_id, {
        id: item.invoice_id,
        number: item.number,
        customer: known?.customer ?? null,
        remaining: item.remaining,
        dueDate: item.due_date,
        status: known?.status ?? null,
      })
    }
    return map
  }, [invoices, reminders, due])

  function invoiceNumber(invoiceId: string): string {
    return infos.get(invoiceId)?.number ?? "Rechnung"
  }

  const rows = useMemo(() => {
    const grouped = new Map<string, { invoiceId: string; due?: DuePreviewItem; history: Reminder[] }>()
    for (const item of due) grouped.set(item.invoice_id, { invoiceId: item.invoice_id, due: item, history: [] })
    for (const reminder of reminders) {
      const row = grouped.get(reminder.invoice_id) ?? { invoiceId: reminder.invoice_id, history: [] }
      row.history.push(reminder)
      grouped.set(reminder.invoice_id, row)
    }
    for (const row of grouped.values()) row.history.sort((a, b) => b.sent_at.localeCompare(a.sent_at) || b.level - a.level || a.id.localeCompare(b.id))
    return [...grouped.values()]
  }, [due, reminders])

  // Auswahl beim Anlegen: Fälligkeitsvorschau, Rechnungen mit Mahnverlauf und
  // offene Rechnungen. Gesendet wird weiterhin nur die invoice_id.
  const chosenInvoiceId = dialog?.invoiceId ?? ""
  const candidates = useMemo(() => {
    const ids = new Set<string>(rows.map((row) => row.invoiceId))
    for (const invoice of invoices)
      if (!invoice.archived && openStatuses.includes(invoice.status) && (openAmount(invoice) ?? 0) > 0) ids.add(invoice.id)
    if (chosenInvoiceId) ids.add(chosenInvoiceId)
    const dueById = new Map(due.map((item) => [item.invoice_id, item]))
    const list: Candidate[] = [...ids].map((id) => {
      const info = infos.get(id) ?? { id, number: "Rechnung", customer: null, remaining: null, dueDate: null, status: null }
      return {
        ...info,
        overdue: dueById.get(id)?.overdue ?? null,
        label: [info.number, info.customer].filter(Boolean).join(" "),
      }
    })
    const rank = (item: Candidate) => item.overdue === true ? 0 : item.overdue === false ? 1 : 2
    return list.sort((a, b) => rank(a) - rank(b) || b.number.localeCompare(a.number, "de", { numeric: true }))
  }, [rows, invoices, infos, due, chosenInvoiceId])

  const selectedRow = rows.find((row) => row.invoiceId === dialog?.invoiceId)
  const selectedInfo = dialog?.invoiceId ? infos.get(dialog.invoiceId) : undefined
  const selectedCandidate = candidates.find((item) => item.id === dialog?.invoiceId) ?? null
  const editingReminder = selectedRow?.history.find((reminder) => reminder.id === dialog?.editingId)
  const createBlocked = !!selectedRow?.due && (!selectedRow.due.suggested_level || !!selectedRow.due.reminder_blocked_reason)
  const editLocked = !!editingReminder && (!!editingReminder.archived || sendLocked(editingReminder))
  const saveDisabled = !drawerOpen || !dialog || dialog.busy || (!dialog.editingId && createBlocked) || editLocked

  function openCreate(prefill?: { invoiceId: string; level: ReminderLevel | null }) {
    setDrawerOpen(true)
    setDialog({
      ...emptyForm,
      invoiceId: prefill?.invoiceId ?? "",
      level: prefill?.level ?? 1,
    })
  }

  function openEdit(reminder: Reminder) {
    setDrawerOpen(true)
    const sentAt = toDateInput(reminder.sent_at)
    setDialog({
      ...emptyForm,
      editingId: reminder.id,
      invoiceId: reminder.invoice_id,
      level: reminder.level,
      sentAt,
      initialSentAt: sentAt,
      notes: reminder.notes,
    })
  }

  async function submitDialog() {
    if (!dialog || saveDisabled) return
    const invoiceId = dialog.invoiceId.trim()
    if (!invoiceId) {
      setDialog({ ...dialog, invoiceMissing: true, error: null })
      return
    }
    if (![1, 2, 3].includes(dialog.level)) {
      setDialog({ ...dialog, error: "Wähle eine Mahnstufe." })
      return
    }
    setDialog({ ...dialog, busy: true, error: null, invoiceMissing: false })
    // Ein unverändertes Datum nicht erneut senden: Der Server speichert sonst
    // Mitternacht statt der ursprünglichen Uhrzeit.
    const sentAtChanged = dialog.sentAt !== dialog.initialSentAt
    try {
      if (dialog.editingId) {
        const saved = await reminderRequest<unknown>(
          `/v1/reminders/${encodeURIComponent(dialog.editingId)}`,
          {
            method: "PUT",
            body: {
              level: dialog.level,
              ...(dialog.sentAt && sentAtChanged ? { sent_at: dialog.sentAt } : {}),
              notes: dialog.notes,
            },
          },
        )
        const confirmed = assertReminder(saved)
        setReminders((rows) => rows.map((row) => (row.id === confirmed.id ? confirmed : row)))
        toast.add({ title: "Änderungen gespeichert", description: `${reminderLevelLabel(confirmed.level)} zu Rechnung ${invoiceNumber(confirmed.invoice_id)}`, type: "success", timeout: 5000 })
      } else {
        const saved = await reminderRequest<unknown>("/v1/reminders", {
          method: "POST",
          body: {
            invoice_id: invoiceId,
            level: dialog.level,
            ...(dialog.sentAt ? { sent_at: dialog.sentAt } : {}),
            notes: dialog.notes,
          },
        })
        const confirmed = assertReminder(saved)
        setReminders((rows) => [confirmed, ...rows])
        toast.add({ title: "Mahnung angelegt", description: `${reminderLevelLabel(confirmed.level)} zu Rechnung ${invoiceNumber(confirmed.invoice_id)}`, type: "success", timeout: 5000 })
      }
      setDrawerOpen(false)
      reload()
    } catch (cause) {
      setDialog({ ...dialog, busy: false, error: reminderError(cause) })
    }
  }

  async function confirmDelete() {
    if (!deleteTarget || deleteBusy) return
    setDeleteBusy(true)
    setDeleteError(null)
    try {
      await reminderRequest<unknown>(`/v1/reminders/${encodeURIComponent(deleteTarget.id)}`, {
        method: "DELETE",
      })
      // Löschung durch Zurücklesen derselben ID bestätigen: 404 belegt die Entfernung.
      try {
        await reminderRequest<unknown>(`/v1/reminders/${encodeURIComponent(deleteTarget.id)}`)
        throw new Error(
          "Die Mahnung ist nach dem Löschen noch vorhanden. Bitte die Übersicht neu laden, statt erneut zu löschen.",
        )
      } catch (readback: unknown) {
        if (!(readback instanceof Error) || !/nicht mehr verfügbar/.test(readback.message)) throw readback
      }
      setReminders((rows) => rows.filter((row) => row.id !== deleteTarget.id))
      setDeleteTarget(null)
      toast.add({ title: "Mahnung gelöscht", type: "success", timeout: 5000 })
      reload()
    } catch (cause) {
      setDeleteError(reminderError(cause))
    } finally {
      setDeleteBusy(false)
    }
  }

  const overlayOpen = drawerOpen || !!deleteTarget || !!sendTarget
  const headerSummary = selectedInfo
    ? [
        `Rechnung ${selectedInfo.number}`,
        selectedInfo.customer,
      ].filter(Boolean).join(", ")
    : null

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {headerActions && createPortal(
        <>
          <Button variant="outline" size="icon" aria-label="Aktualisieren" onClick={reload} disabled={loading}>
            <RefreshCwIcon />
          </Button>
          <Button onClick={(event) => { opener.current = event.currentTarget; openCreate() }} disabled={loading}>
            <PlusIcon data-icon="inline-start" />
            Mahnung anlegen
          </Button>
        </>,
        headerActions,
      )}

      {loadError && (
        <Alert variant="destructive">
          <AlertTitle>Mahnungen nicht geladen</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-3">
            {loadError}
            <Button variant="outline" onClick={reload}>
              Erneut laden
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {loading ? (
        <div className="flex flex-col gap-3 rounded-xl border bg-background p-4" role="status" aria-label="Mahnungen werden geladen">
          <Skeleton className="h-8 w-full" />
          {Array.from({ length: 4 }, (_, index) => <Skeleton key={index} className="h-12 w-full" />)}
        </div>
      ) : !loadError && (rows.length === 0 ? (
        <Empty className="min-h-72 rounded-xl border bg-background">
          <EmptyHeader>
            <EmptyMedia variant="icon"><BellRingIcon /></EmptyMedia>
            <EmptyTitle>Nichts zu mahnen</EmptyTitle>
            <EmptyDescription>
              Hier erscheinen Rechnungen, die überfällig sind oder in den nächsten sieben Tagen fällig werden.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button variant="outline" onClick={(event) => { opener.current = event.currentTarget; openCreate() }}>
              <PlusIcon data-icon="inline-start" />
              Mahnung anlegen
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <div className="min-w-0 overflow-x-auto rounded-xl border bg-background">
          <Table aria-label="Mahnungen" className="table-fixed">
            <TableHeader>
              <TableRow>
                <TableHead>Rechnung</TableHead>
                <TableHead className="hidden md:table-cell">Kunde</TableHead>
                <TableHead className="hidden sm:table-cell">Fällig am</TableHead>
                <TableHead className="w-28 text-right sm:w-32">Offen</TableHead>
                <TableHead className="hidden lg:table-cell">Mahnstand</TableHead>
                <TableHead className="w-12"><span className="sr-only">Aktionen</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => {
                const latest = row.history[0]
                const candidate = row.due
                const info = infos.get(row.invoiceId)
                const number = info?.number ?? "Rechnung"
                const remaining = candidate ? candidate.remaining : info?.remaining ?? null
                const dueDate = candidate ? candidate.due_date : info?.dueDate ?? null
                const canCreate = !!candidate?.suggested_level && !candidate.reminder_blocked_reason
                const open = () => latest ? openEdit(latest) : openCreate({ invoiceId: row.invoiceId, level: candidate?.suggested_level ?? null })
                const statusBadge = candidate
                  ? <Badge variant={candidate.overdue ? "destructive" : "secondary"}>{candidate.overdue ? "Überfällig" : "Bald fällig"}</Badge>
                  : info?.status
                    ? <Badge variant="outline">{statusLabels[info.status]}</Badge>
                    : null
                const reminderState = latest
                  ? row.history.length > 1
                    ? `${row.history.length} Mahnungen, zuletzt am ${formatSentDay(latest.sent_at)}`
                    : `am ${formatSentDay(latest.sent_at)}`
                  : null
                return (
                  <TableRow key={row.invoiceId} className="cursor-pointer" onClick={(event) => {
                    const target = event.target
                    if (!(target instanceof Element) || !event.currentTarget.contains(target)) return
                    const control = target.closest('button, a, input, select, textarea, [role], [tabindex]')
                    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || (control && event.currentTarget.contains(control)) || window.getSelection()?.toString()) return
                    opener.current = event.currentTarget.querySelector<HTMLButtonElement>('[data-reminder-open]')
                    open()
                  }}>
                    <TableCell className="whitespace-normal">
                      <Button
                        data-reminder-open
                        variant="link"
                        aria-label={`Mahnungen zu Rechnung ${number} öffnen`}
                        className="h-auto justify-start p-0 text-left font-medium whitespace-normal text-foreground [overflow-wrap:anywhere]"
                        onClick={(event) => { opener.current = event.currentTarget; open() }}
                      >
                        {number}
                      </Button>
                      {info?.customer && (
                        <span className="mt-1 block text-xs text-muted-foreground [overflow-wrap:anywhere] md:hidden">{info.customer}</span>
                      )}
                      {statusBadge && <div className="mt-1.5 sm:hidden">{statusBadge}</div>}
                      <span className="mt-1 block text-xs text-muted-foreground lg:hidden">
                        {latest ? `${reminderLevelLabel(latest.level)} ${reminderState}` : "Noch keine Mahnung"}
                      </span>
                    </TableCell>
                    <TableCell className="hidden whitespace-normal [overflow-wrap:anywhere] md:table-cell">
                      {info?.customer ?? <span className="text-muted-foreground">–</span>}
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="tabular-nums">{dueDate ? formatDate(dueDate) : "–"}</span>
                        {statusBadge}
                      </div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{remaining === null ? "–" : formatMoney(remaining)}</TableCell>
                    <TableCell className="hidden whitespace-normal lg:table-cell">
                      {latest ? (
                        <div className="flex flex-col gap-0.5">
                          <span>{reminderLevelLabel(latest.level)}</span>
                          <span className="text-xs text-muted-foreground">{reminderState}</span>
                        </div>
                      ) : (
                        <span className="text-muted-foreground">Noch keine</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <InvoiceRowMenu label={`Aktionen für Mahnungen zu Rechnung ${number}`} overlayOpen={overlayOpen}>
                        {(menuOpener) => <>
                          <DropdownMenuItem disabled={!canCreate} onClick={() => {
                            opener.current = menuOpener()
                            openCreate({ invoiceId: row.invoiceId, level: candidate?.suggested_level ?? null })
                          }}><PlusIcon />{latest ? "Nächste Mahnung anlegen" : "Mahnung anlegen"}</DropdownMenuItem>
                          {latest && <DropdownMenuItem onClick={() => { opener.current = menuOpener(); setSendTarget(latest) }}>
                            <MailIcon />{reminderLevelLabel(latest.level)} per E-Mail
                          </DropdownMenuItem>}
                          {latest && <DropdownMenuItem onClick={() => { opener.current = menuOpener(); openEdit(latest) }}>
                            <PencilIcon />{row.history.length > 1 ? "Mahnverlauf öffnen" : `${reminderLevelLabel(latest.level)} bearbeiten`}
                          </DropdownMenuItem>}
                          {latest && <InvoiceDeleteMenuItem
                            label={`${reminderLevelLabel(latest.level)} löschen`}
                            reason={latest.archived || latest.can_delete === false || latest.delete_block_reason ? removalBlockReason(latest) : null}
                            onClick={() => { opener.current = menuOpener(); setDeleteError(null); setDeleteTarget(latest) }}
                          />}
                        </>}
                      </InvoiceRowMenu>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
      ))}

      <Drawer
        open={drawerOpen}
        swipeDirection="right"
        onOpenChange={(next, details) => {
          if (!next && dialog?.busy) details.cancel()
          else if (!next) setDrawerOpen(false)
        }}
        onOpenChangeComplete={(next) => { if (!next) setDialog(null) }}
      >
        <DrawerContent finalFocus={finalFocus} className="h-dvh w-full max-w-full sm:w-[min(40rem,calc(100vw-3rem))] motion-reduce:transition-none">
          <DrawerHeader className="gap-1 p-4 sm:p-6">
            <DrawerTitle>
              {dialog?.editingId ? `${reminderLevelLabel(editingReminder?.level ?? dialog.level)} bearbeiten` : "Mahnung anlegen"}
            </DrawerTitle>
            <DrawerDescription className={dialog?.editingId && headerSummary ? "[overflow-wrap:anywhere]" : "sr-only"}>
              {dialog?.editingId && headerSummary ? headerSummary : "Wähle eine offene Rechnung und die Mahnstufe."}
            </DrawerDescription>
          </DrawerHeader>
          <Separator />
          <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4 sm:p-6">
            {dialog?.error && (
              <Alert variant="destructive">
                <AlertTitle>{dialog.editingId ? "Änderungen nicht gespeichert" : "Mahnung nicht angelegt"}</AlertTitle>
                <AlertDescription>{dialog.error}</AlertDescription>
              </Alert>
            )}
            {dialog && !dialog.editingId && (
              <Field data-invalid={dialog.invoiceMissing}>
                <FieldLabel htmlFor="reminder-invoice">Rechnung</FieldLabel>
                <Combobox<Candidate>
                  items={candidates}
                  value={selectedCandidate}
                  disabled={dialog.busy}
                  itemToStringLabel={(item) => item.label}
                  itemToStringValue={(item) => item.id}
                  isItemEqualToValue={(a, b) => a.id === b.id}
                  onValueChange={(item) => {
                    const match = item ? due.find((entry) => entry.invoice_id === item.id) : undefined
                    setDialog({
                      ...dialog,
                      invoiceId: item?.id ?? "",
                      level: match?.suggested_level ?? 1,
                      invoiceMissing: false,
                      error: null,
                    })
                  }}
                >
                  <ComboboxInput
                    id="reminder-invoice"
                    placeholder="Nummer oder Kunde suchen …"
                    className="w-full min-w-0"
                    showClear={!!dialog.invoiceId}
                    disabled={dialog.busy}
                    aria-invalid={dialog.invoiceMissing}
                  />
                  <ComboboxContent>
                    <ComboboxEmpty>Keine offene Rechnung gefunden.</ComboboxEmpty>
                    <ComboboxList>
                      {(item: Candidate) => (
                        <ComboboxItem key={item.id} value={item}>
                          <span className="flex min-w-0 flex-1 flex-col">
                            <span className="font-medium">{item.number}</span>
                            {item.customer && <span className="truncate text-xs text-muted-foreground">{item.customer}</span>}
                          </span>
                          <span className="flex shrink-0 flex-col items-end gap-0.5 text-xs">
                            {item.remaining !== null && <span className="tabular-nums">{formatMoney(item.remaining)}</span>}
                            {item.overdue && <span className="text-destructive">Überfällig</span>}
                          </span>
                        </ComboboxItem>
                      )}
                    </ComboboxList>
                  </ComboboxContent>
                </Combobox>
                {dialog.invoiceMissing && <FieldError>Wähle die Rechnung, die du mahnen willst.</FieldError>}
              </Field>
            )}
            {selectedInfo && (selectedRow?.due || selectedInfo.remaining !== null) && (
              <Item variant="muted">
                <ItemContent>
                  <ItemTitle>{selectedInfo.remaining === null ? "Offener Betrag unbekannt" : `${formatMoney(selectedRow?.due?.remaining ?? selectedInfo.remaining)} offen`}</ItemTitle>
                  <ItemDescription>
                    {(selectedRow?.due?.due_date ?? selectedInfo.dueDate) ? `Fällig am ${formatDate(selectedRow?.due?.due_date ?? selectedInfo.dueDate)}` : "Ohne Fälligkeitsdatum"}
                  </ItemDescription>
                </ItemContent>
                {selectedRow?.due ? (
                  <ItemActions>
                    <Badge variant={selectedRow.due.overdue ? "destructive" : "secondary"}>{selectedRow.due.overdue ? "Überfällig" : "Bald fällig"}</Badge>
                  </ItemActions>
                ) : selectedInfo.status && (
                  <ItemActions>
                    <Badge variant="outline">{statusLabels[selectedInfo.status]}</Badge>
                  </ItemActions>
                )}
              </Item>
            )}
            {selectedRow?.due?.reminder_blocked_reason ? (
              <Alert variant="destructive">
                <AlertTitle>Mahnung gesperrt</AlertTitle>
                <AlertDescription>
                  Die Rechnung ist formal unvollständig. Ergänze und übermittle sie, bevor du mahnst.
                </AlertDescription>
              </Alert>
            ) : selectedRow?.due?.delivery_notice && (
              <Alert role="note">
                <AlertTitle>Hinweis zur Übermittlung</AlertTitle>
                <AlertDescription>{selectedRow.due.delivery_notice}</AlertDescription>
              </Alert>
            )}
            {editingReminder && editLocked && (
              <Alert role="note">
                <AlertTitle>{editingReminder.archived ? "Archiviert" : "Bereits per E-Mail versendet"}</AlertTitle>
                <AlertDescription>Diese Mahnung lässt sich nicht mehr ändern.</AlertDescription>
              </Alert>
            )}
            {dialog && (
              <FieldGroup className="gap-5">
                <div className="grid min-w-0 gap-5 sm:grid-cols-2">
                  <Field className="min-w-0">
                    <FieldLabel htmlFor="reminder-level">Mahnstufe</FieldLabel>
                    <Select
                      items={reminderLevels.map((entry) => ({ value: String(entry.value), label: `${entry.label} (${entry.short})` }))}
                      value={String(dialog.level)}
                      disabled={dialog.busy || editLocked}
                      onValueChange={(value) =>
                        setDialog({ ...dialog, level: Number(value) as ReminderLevel })
                      }
                    >
                      <SelectTrigger id="reminder-level" className="w-full min-w-0">
                        <SelectValue placeholder="Mahnstufe wählen" />
                      </SelectTrigger>
                      <SelectContent alignItemWithTrigger={false}>
                        <SelectGroup>
                          {reminderLevels.map((entry) => (
                            <SelectItem key={entry.value} value={String(entry.value)}>
                              {entry.label}
                              <span className="text-muted-foreground">{entry.short}</span>
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </Field>
                  <Field className="min-w-0">
                    <FieldLabel htmlFor="reminder-sent-at">Mahndatum</FieldLabel>
                    <Input
                      id="reminder-sent-at"
                      type="date"
                      value={dialog.sentAt}
                      disabled={dialog.busy || editLocked}
                      onChange={(event) => setDialog({ ...dialog, sentAt: event.target.value })}
                    />
                    {!dialog.editingId && <FieldDescription>Leer lassen für heute.</FieldDescription>}
                  </Field>
                </div>
                <Field>
                  <FieldLabel htmlFor="reminder-notes">Notiz</FieldLabel>
                  <Textarea
                    id="reminder-notes"
                    value={dialog.notes}
                    rows={3}
                    disabled={dialog.busy || editLocked}
                    onChange={(event) => setDialog({ ...dialog, notes: event.target.value })}
                  />
                  <FieldDescription>Nur intern. Geht nicht mit der E-Mail raus.</FieldDescription>
                </Field>
              </FieldGroup>
            )}
            {!!selectedRow?.history.length && (
              <section aria-labelledby="reminder-history-title" className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 id="reminder-history-title" className="text-sm font-medium">Mahnverlauf</h3>
                  {dialog?.editingId && selectedRow.due?.suggested_level && !createBlocked && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={dialog.busy}
                      onClick={() => openCreate({ invoiceId: selectedRow.invoiceId, level: selectedRow.due?.suggested_level ?? null })}
                    >
                      <PlusIcon data-icon="inline-start" />
                      Nächste Mahnung anlegen
                    </Button>
                  )}
                </div>
                <ItemGroup className="gap-2">
                  {selectedRow.history.map((reminder) => {
                    const label = reminderLevelLabel(reminder.level)
                    const current = reminder.id === dialog?.editingId
                    const locked = !!reminder.archived || sendLocked(reminder)
                    return (
                      <Item key={reminder.id} role="listitem" variant="outline" size="sm" className={current ? "border-ring/60" : undefined}>
                        <ItemContent className="min-w-0">
                          <ItemTitle className="flex-wrap">
                            {label}
                            {current && <Badge variant="secondary">Geöffnet</Badge>}
                            {reminder.archived && <Badge variant="outline">Archiviert</Badge>}
                          </ItemTitle>
                          <ItemDescription>am {formatSentAt(reminder.sent_at)}</ItemDescription>
                          {reminder.notes && (
                            <ItemDescription className="line-clamp-3 whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">{reminder.notes}</ItemDescription>
                          )}
                        </ItemContent>
                        <ItemActions>
                          <Button
                            variant="outline"
                            size="sm"
                            aria-label={`${label} per E-Mail versenden oder Versandstand prüfen`}
                            disabled={dialog?.busy}
                            onClick={() => { setSendTarget(reminder); setDrawerOpen(false) }}
                          >
                            <MailIcon data-icon="inline-start" />E-Mail
                          </Button>
                          {!current && (
                            <Tooltip>
                              <TooltipTrigger
                                render={
                                  <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    aria-label={`${label} bearbeiten`}
                                    disabled={dialog?.busy || locked}
                                    onClick={() => openEdit(reminder)}
                                  />
                                }
                              >
                                <PencilIcon />
                              </TooltipTrigger>
                              <TooltipContent>Bearbeiten</TooltipContent>
                            </Tooltip>
                          )}
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  aria-label={`${label} löschen`}
                                  disabled={dialog?.busy || locked || reminder.can_delete === false}
                                  onClick={() => { setDeleteError(null); setDeleteTarget(reminder); setDrawerOpen(false) }}
                                />
                              }
                            >
                              <Trash2Icon />
                            </TooltipTrigger>
                            <TooltipContent>Löschen</TooltipContent>
                          </Tooltip>
                        </ItemActions>
                      </Item>
                    )
                  })}
                </ItemGroup>
              </section>
            )}
          </div>
          <Separator />
          <DrawerFooter className="flex-row flex-wrap justify-end gap-2 p-4 sm:p-6">
            <Button variant="outline" disabled={dialog?.busy} onClick={() => setDrawerOpen(false)}>
              {dialog?.editingId ? "Schließen" : "Abbrechen"}
            </Button>
            {!editLocked && (
              <Button disabled={saveDisabled} onClick={submitDialog}>
                {dialog?.busy && <Spinner data-icon="inline-start" aria-hidden />}
                {dialog?.editingId ? "Änderungen speichern" : "Mahnung anlegen"}
              </Button>
            )}
          </DrawerFooter>
        </DrawerContent>
      </Drawer>

      {sendTarget && dialog === null && <ReminderSendDialog reminder={sendTarget} onClose={() => setSendTarget(null)} onSent={reload} finalFocus={finalFocus} />}

      <AlertDialog
        open={deleteTarget !== null && dialog === null}
        onOpenChange={(next, details) => {
          if (next) return
          if (deleteBusy) details.cancel()
          else setDeleteTarget(null)
        }}
      >
        <AlertDialogContent finalFocus={finalFocus}>
          <AlertDialogHeader>
            <AlertDialogTitle>{deleteTarget ? reminderLevelLabel(deleteTarget.level) : "Mahnung"} löschen?</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget
                ? `Die ${reminderLevelLabel(deleteTarget.level)} vom ${formatSentDay(deleteTarget.sent_at)} zu Rechnung ${deleteTarget.invoice_number ?? invoiceNumber(deleteTarget.invoice_id)} wird endgültig gelöscht. Die Rechnung bleibt unverändert.`
                : "Die Mahnung wird endgültig gelöscht."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteError && (
            <Alert variant="destructive">
              <AlertTitle>Mahnung nicht gelöscht</AlertTitle>
              <AlertDescription>{deleteError}</AlertDescription>
            </Alert>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleteBusy}>Abbrechen</AlertDialogCancel>
            <Button variant="destructive" disabled={deleteBusy} onClick={confirmDelete}>
              {deleteBusy && <Spinner data-icon="inline-start" aria-hidden />}
              Mahnung löschen
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
