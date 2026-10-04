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
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { removalBlockReason } from "@/lib/removal-api"
import { InvoiceRowMenu, InvoiceDeleteMenuItem } from "./invoice-row-menu"
import {
  Drawer,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer"
import { Separator } from "@/components/ui/separator"
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Field, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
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
import { formatDate, formatMoney } from "@/lib/invoices"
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

type FormState = {
  editingId: string | null
  invoiceId: string
  level: ReminderLevel
  sentAt: string
  notes: string
  error: string | null
  busy: boolean
}

const emptyForm: FormState = {
  editingId: null,
  invoiceId: "",
  level: 1,
  sentAt: "",
  notes: "",
  error: null,
  busy: false,
}

function formatSentAt(value: string): string {
  const time = Date.parse(value)
  if (!Number.isFinite(time)) return value
  return new Intl.DateTimeFormat("de-DE", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(time))
}

function toDateInput(value: string): string {
  const time = Date.parse(value)
  if (!Number.isFinite(time)) return ""
  return new Date(time).toISOString().slice(0, 10)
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
  const [dialog, setDialog] = useState<FormState | null>(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const opener = useRef<HTMLElement | null>(null)
  const [sendTarget, setSendTarget] = useState<Reminder | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Reminder | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const consumedPrefill = useRef<number | null>(null)

  const reload = useCallback(() => { setLoading(true); setRevision((value) => value + 1) }, [])

  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])
    void (async () => {
      const [list, preview] = await Promise.all([
        reminderRequest<unknown>("/v1/reminders", { signal }),
        reminderRequest<unknown>("/v1/reminders?due_within_days=7", { signal }),
      ])
      if (controller.signal.aborted) return
      const dueItems = assertDuePreview(preview)
      setReminders(assertReminderList(list))
      setDue(dueItems)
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

  // Vorbelegung aus dem Rechnungs-Drawer („Mahnung anlegen"): Dialog öffnen,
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

  const invoiceNumbers = useMemo(() => {
    const map = new Map<string, string>()
    for (const item of due) map.set(item.invoice_id, item.number)
    for (const reminder of reminders)
      if (reminder.invoice_number) map.set(reminder.invoice_id, reminder.invoice_number)
    return map
  }, [due, reminders])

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
  const selectedRow = rows.find((row) => row.invoiceId === dialog?.invoiceId)
  const createBlocked = !!selectedRow?.due && (!selectedRow.due.suggested_level || !!selectedRow.due.reminder_blocked_reason)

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
    setDialog({
      editingId: reminder.id,
      invoiceId: reminder.invoice_id,
      level: reminder.level,
      sentAt: toDateInput(reminder.sent_at),
      notes: reminder.notes,
      error: null,
      busy: false,
    })
  }

  async function submitDialog() {
    if (!dialog || !drawerOpen || dialog.busy || (!dialog.editingId && createBlocked) || selectedRow?.history.find((reminder) => reminder.id === dialog.editingId)?.archived) return
    const invoiceId = dialog.invoiceId.trim()
    if (!invoiceId) {
      setDialog({ ...dialog, error: "Bitte den Rechnungsbezug angeben (Rechnungs-ID)." })
      return
    }
    if (![1, 2, 3].includes(dialog.level)) {
      setDialog({
        ...dialog,
        error:
          "Die Mahnstufe ist ungültig. Zulässig sind Stufe 1 (Zahlungserinnerung), Stufe 2 (Mahnung) und Stufe 3 (letzte Mahnung).",
      })
      return
    }
    setDialog({ ...dialog, busy: true, error: null })
    try {
      if (dialog.editingId) {
        const saved = await reminderRequest<unknown>(
          `/v1/reminders/${encodeURIComponent(dialog.editingId)}`,
          {
            method: "PUT",
            body: {
              level: dialog.level,
              ...(dialog.sentAt ? { sent_at: dialog.sentAt } : {}),
              notes: dialog.notes,
            },
          },
        )
        const confirmed = assertReminder(saved)
        setReminders((rows) => rows.map((row) => (row.id === confirmed.id ? confirmed : row)))
        toast.add({ title: "Mahnung gespeichert", type: "success", timeout: 5000 })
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
        toast.add({ title: "Mahnung angelegt", type: "success", timeout: 5000 })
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
          <AlertDescription className="flex flex-wrap items-center gap-3">
            {loadError}
            <Button variant="outline" onClick={reload}>
              Erneut versuchen
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {loading ? (
        <div className="flex flex-col gap-3" role="status" aria-label="Mahnungen werden geladen">
          <Skeleton className="h-10 w-1/3" />
          <Skeleton className="h-48 w-full" />
        </div>
      ) : !loadError && (rows.length === 0 ? (
        <Empty className="min-h-72 rounded-xl border bg-background">
          <EmptyHeader>
            <EmptyMedia variant="icon"><BellRingIcon /></EmptyMedia>
            <EmptyTitle>Keine Mahnungen oder fälligen Rechnungen</EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="min-w-0 overflow-x-auto rounded-xl border bg-background">
          <Table aria-label="Mahnungen" className="table-fixed">
            <TableHeader>
              <TableRow>
                <TableHead>Rechnung</TableHead>
                <TableHead className="hidden sm:table-cell">Fällig am</TableHead>
                <TableHead className="hidden md:table-cell">Status</TableHead>
                <TableHead className="w-24 text-right sm:w-32">Offen</TableHead>
                <TableHead className="hidden lg:table-cell">Mahnstand</TableHead>
                <TableHead className="w-12"><span className="sr-only">Aktion</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => {
                const latest = row.history[0]
                const candidate = row.due
                const open = () => latest ? openEdit(latest) : openCreate({ invoiceId: row.invoiceId, level: candidate?.suggested_level ?? null })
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
                      <Button data-reminder-open variant="link" className="h-auto justify-start p-0 text-left whitespace-normal [overflow-wrap:anywhere]" onClick={(event) => { opener.current = event.currentTarget; open() }}>
                        {invoiceNumbers.get(row.invoiceId) ?? row.invoiceId}
                      </Button>
                      <span className="mt-1 block text-xs text-muted-foreground md:hidden">{candidate ? candidate.overdue ? "Überfällig" : "Bald fällig" : "Nicht in Vorschau"}</span>
                      <span className="mt-1 block text-xs text-muted-foreground lg:hidden">{latest ? `${reminderLevelLabel(latest.level)} erfasst` : "Noch keine Mahnung"}</span>
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">{candidate ? formatDate(candidate.due_date) : "—"}</TableCell>
                    <TableCell className="hidden md:table-cell">
                      <Badge variant={candidate?.overdue ? "destructive" : "secondary"}>{candidate ? candidate.overdue ? "Überfällig" : "Bald fällig" : "Nicht in Vorschau"}</Badge>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{candidate ? formatMoney(candidate.remaining) : "—"}</TableCell>
                    <TableCell className="hidden whitespace-normal lg:table-cell">
                      {latest ? <><span>{reminderLevelLabel(latest.level)} erfasst</span><span className="block text-xs text-muted-foreground">{row.history.length} erfasst · {formatSentAt(latest.sent_at)}</span></> : "Noch keine Mahnung"}
                    </TableCell>
                    <TableCell>
                      <InvoiceRowMenu label={`Aktionen für Mahnungen zu Rechnung ${invoiceNumbers.get(row.invoiceId) ?? row.invoiceId}`} overlayOpen={drawerOpen || !!deleteTarget || !!sendTarget}>
                        {(menuOpener) => <>
                          {latest && <DropdownMenuItem onClick={() => { opener.current = menuOpener(); setSendTarget(latest) }}><MailIcon />E-Mail versenden / Versandstand</DropdownMenuItem>}
                          {latest && <DropdownMenuItem onClick={() => { opener.current = menuOpener(); openEdit(latest) }}>
                            <PencilIcon />Mahnverlauf ansehen / bearbeiten
                          </DropdownMenuItem>}
                          <DropdownMenuItem disabled={!candidate?.suggested_level || !!candidate.reminder_blocked_reason} onClick={() => {
                            opener.current = menuOpener()
                            openCreate({ invoiceId: row.invoiceId, level: candidate?.suggested_level ?? null })
                          }}><PlusIcon />{latest ? "Nächste Mahnung anlegen" : "Mahnung anlegen"}</DropdownMenuItem>
                          {!latest && <InvoiceDeleteMenuItem reason="Zu dieser Rechnung ist noch keine Mahnung erfasst. Die Fälligkeitsvorschau ist kein löschbarer Datensatz." onClick={() => {}} />}
                          {row.history.map((reminder) => <InvoiceDeleteMenuItem key={reminder.id}
                            label={row.history.length > 1 ? `${reminderLevelLabel(reminder.level)} löschen` : "Löschen"}
                            reason={reminder.archived || reminder.can_delete === false || reminder.delete_block_reason ? removalBlockReason(reminder) : null}
                            onClick={() => { opener.current = menuOpener(); setDeleteError(null); setDeleteTarget(reminder) }}
                          />)}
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
        <DrawerContent aria-describedby={undefined} finalFocus={() => opener.current?.isConnected ? opener.current : document.getElementById("invoice-list-focus")} className="h-dvh w-full max-w-full sm:w-[min(54rem,calc(100vw-3rem))] motion-reduce:transition-none">
          <DrawerHeader className="gap-2 p-4 sm:p-6">
            <DrawerTitle>
              {dialog?.editingId ? "Mahnung bearbeiten" : "Mahnung anlegen"}
            </DrawerTitle>
            {dialog?.invoiceId && <span className="text-sm text-muted-foreground [overflow-wrap:anywhere]">Rechnung {invoiceNumbers.get(dialog.invoiceId) ?? dialog.invoiceId}</span>}
          </DrawerHeader>
          <Separator />
          <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4 sm:p-6">
          {selectedRow?.due && <dl className="grid grid-cols-2 gap-4 text-sm">
            <div><dt className="text-muted-foreground">Status</dt><dd>{selectedRow.due.overdue ? "Überfällig" : "Bald fällig"}</dd></div>
            <div><dt className="text-muted-foreground">Offen</dt><dd>{formatMoney(selectedRow.due.remaining)}</dd></div>
            <div><dt className="text-muted-foreground">Fällig am</dt><dd>{formatDate(selectedRow.due.due_date)}</dd></div>
          </dl>}
          {(selectedRow?.due?.reminder_blocked_reason || selectedRow?.due?.delivery_notice) && <Alert>
            <AlertTitle>{selectedRow.due.reminder_blocked_reason ? "Mahnung gesperrt" : "Übermittlung"}</AlertTitle>
            <AlertDescription>{selectedRow.due.reminder_blocked_reason ? "Formal unvollständige Rechnung: Ergänzung und Übermittlung vor dem Mahnverlauf klären." : selectedRow.due.delivery_notice}</AlertDescription>
          </Alert>}
          {!!selectedRow?.history.length && <section aria-label="Mahnverlauf" className="flex flex-col gap-3">
            <h3 className="font-medium">Mahnverlauf</h3>
            {selectedRow.history.map((reminder) => <div key={reminder.id} className="flex flex-wrap items-start justify-between gap-3 rounded-lg border p-3">
              <div className="flex min-w-0 flex-col gap-1">
                <span>{reminderLevelLabel(reminder.level)} erfasst{reminder.archived ? " · Archiviert" : ""}</span>
                <span className="text-sm text-muted-foreground">Mahndatum: {formatSentAt(reminder.sent_at)}</span>
                {reminder.notes && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{reminder.notes}</p>}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" aria-label={`${reminderLevelLabel(reminder.level)} per E-Mail versenden oder Versandstand prüfen`} disabled={dialog?.busy} onClick={() => { setSendTarget(reminder); setDrawerOpen(false) }}><MailIcon data-icon="inline-start" />E-Mail</Button>
                <Button variant="outline" size="icon" aria-label={`${reminderLevelLabel(reminder.level)} bearbeiten`} disabled={dialog?.busy || reminder.archived || reminder.delete_block_reason === "reminder_send_history"} onClick={() => openEdit(reminder)}><PencilIcon /></Button>
                <Button variant="outline" size="icon" aria-label={`${reminderLevelLabel(reminder.level)} löschen`} disabled={dialog?.busy || reminder.archived || reminder.can_delete === false} onClick={() => { setDeleteError(null); setDeleteTarget(reminder); setDrawerOpen(false) }}><Trash2Icon /></Button>
              </div>
            </div>)}
          </section>}
          {dialog?.error && (
            <Alert variant="destructive">
              <AlertTitle>Mahnung nicht gespeichert</AlertTitle>
              <AlertDescription>{dialog.error}</AlertDescription>
            </Alert>
          )}
          {dialog && (
            <div className="flex flex-col gap-4">
              <Field>
                <FieldLabel htmlFor="reminder-invoice-id">Rechnungsbezug (Rechnungs-ID)</FieldLabel>
                <Input
                  id="reminder-invoice-id"
                  value={dialog.invoiceId}
                  disabled={dialog.editingId !== null || dialog.busy}
                  placeholder="Rechnungs-ID"
                  onChange={(event) => setDialog({ ...dialog, invoiceId: event.target.value })}
                />
                {dialog.editingId === null && !dialog.invoiceId.trim() && (
                  <FieldError>Bitte den Rechnungsbezug angeben.</FieldError>
                )}
              </Field>
              <Field>
                <FieldLabel htmlFor="reminder-level">Mahnstufe</FieldLabel>
                <Select
                  items={reminderLevels.map((entry) => ({ value: String(entry.value), label: entry.label }))}
                  value={String(dialog.level)}
                  disabled={dialog.busy}
                  onValueChange={(value) =>
                    setDialog({ ...dialog, level: Number(value) as ReminderLevel })
                  }
                >
                  <SelectTrigger id="reminder-level">
                    <SelectValue placeholder="Mahnstufe wählen" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                    {reminderLevels.map((entry) => (
                      <SelectItem key={entry.value} value={String(entry.value)}>
                        {entry.label}
                      </SelectItem>
                    ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel htmlFor="reminder-sent-at">
                  Mahndatum <span className="text-muted-foreground">(optional)</span>
                </FieldLabel>
                <Input
                  id="reminder-sent-at"
                  type="date"
                  value={dialog.sentAt}
                  disabled={dialog.busy}
                  onChange={(event) => setDialog({ ...dialog, sentAt: event.target.value })}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="reminder-notes">
                  Notizen <span className="text-muted-foreground">(optional)</span>
                </FieldLabel>
                <Textarea
                  id="reminder-notes"
                  value={dialog.notes}
                  disabled={dialog.busy}
                  placeholder="Interne Notiz zur Mahnung …"
                  onChange={(event) => setDialog({ ...dialog, notes: event.target.value })}
                />
              </Field>
            </div>
          )}
          </div>
          <Separator />
          <DrawerFooter className="flex-row flex-wrap justify-end p-4 sm:p-6">
            <Button variant="outline" disabled={dialog?.busy} onClick={() => setDrawerOpen(false)}>
              Schließen
            </Button>
            <Button disabled={!drawerOpen || dialog?.busy || (!dialog?.editingId && createBlocked) || !!selectedRow?.history.find((reminder) => reminder.id === dialog?.editingId)?.archived} onClick={submitDialog}>
              {dialog?.busy && <Spinner data-icon="inline-start" />}
              {dialog?.editingId ? "Änderungen speichern" : "Mahnung anlegen"}
            </Button>
          </DrawerFooter>
        </DrawerContent>
      </Drawer>

      {sendTarget && dialog === null && <ReminderSendDialog reminder={sendTarget} onClose={() => setSendTarget(null)} onSent={reload} finalFocus={() => opener.current?.isConnected ? opener.current : document.getElementById("invoice-list-focus")} />}

      <AlertDialog
        open={deleteTarget !== null && dialog === null}
        onOpenChange={(next) => {
          if (!next && !deleteBusy) setDeleteTarget(null)
        }}
      >
        <AlertDialogContent finalFocus={() => opener.current?.isConnected ? opener.current : document.getElementById("invoice-list-focus")}>
          <AlertDialogHeader>
            <AlertDialogTitle>Mahnung endgültig löschen?</AlertDialogTitle>
            <AlertDialogDescription>
              Die {deleteTarget ? reminderLevelLabel(deleteTarget.level) : "Mahnung"} zu Rechnung{" "}
              {deleteTarget?.invoice_number ?? deleteTarget?.invoice_id} wird physisch gelöscht.
              Die Rechnung selbst bleibt unverändert.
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
              {deleteBusy && <Spinner data-icon="inline-start" />}
              Endgültig löschen
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
