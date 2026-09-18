"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { BellRingIcon, PencilIcon, PlusIcon, RefreshCwIcon, Trash2Icon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Field, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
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
}: {
  prefill: { invoiceId: string; nonce: number } | null
}) {
  const [revision, setRevision] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reminders, setReminders] = useState<Reminder[]>([])
  const [due, setDue] = useState<DuePreviewItem[]>([])
  const [dialog, setDialog] = useState<FormState | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Reminder | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const consumedPrefill = useRef<number | null>(null)

  const reload = useCallback(() => setRevision((value) => value + 1), [])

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

  function openCreate(prefill?: { invoiceId: string; level: ReminderLevel | null }) {
    setDialog({
      ...emptyForm,
      invoiceId: prefill?.invoiceId ?? "",
      level: prefill?.level ?? 1,
    })
  }

  function openEdit(reminder: Reminder) {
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
    if (!dialog || dialog.busy) return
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
      setDialog(null)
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
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-2xl text-sm text-muted-foreground">
          Zahlungserinnerungen und Mahnungen zu überfälligen und bald fälligen Rechnungen. Die
          Mahnstufe (1–3) und die Fälligkeit sind in beiden Übersichten ersichtlich.
        </p>
        <div className="flex gap-2">
          <Button variant="outline" onClick={reload} disabled={loading}>
            <RefreshCwIcon data-icon="inline-start" />
            Aktualisieren
          </Button>
          <Button onClick={() => openCreate()} disabled={loading}>
            <PlusIcon data-icon="inline-start" />
            Mahnung anlegen
          </Button>
        </div>
      </div>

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
          <Skeleton className="h-48 w-full" />
        </div>
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle>Fälligkeitsvorschau</CardTitle>
              <CardDescription>
                Überfällige sowie in den nächsten 7 Tagen fällige Rechnungen mit offenem Betrag
                und vorgeschlagener Mahnstufe.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {due.length === 0 ? (
                <Empty>
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <BellRingIcon />
                    </EmptyMedia>
                    <EmptyTitle>Keine fälligen Rechnungen</EmptyTitle>
                    <EmptyDescription>
                      Keine überfälligen oder in den nächsten 7 Tagen fälligen Rechnungen mit
                      offenem Betrag.
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Rechnung</TableHead>
                        <TableHead>Fällig am</TableHead>
                        <TableHead className="hidden sm:table-cell">Status</TableHead>
                        <TableHead className="text-right">Offen</TableHead>
                        <TableHead className="hidden md:table-cell">Mahnungen</TableHead>
                        <TableHead>Stufe</TableHead>
                        <TableHead>
                          <span className="sr-only">Aktion</span>
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {due.map((item) => (
                        <TableRow key={item.invoice_id}>
                          <TableCell className="font-medium">{item.number}</TableCell>
                          <TableCell>{formatDate(item.due_date)}</TableCell>
                          <TableCell className="hidden sm:table-cell">
                            <Badge variant={item.overdue ? "destructive" : "secondary"}>
                              {item.overdue ? "Überfällig" : "Bald fällig"}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {formatMoney(item.remaining)}
                          </TableCell>
                          <TableCell className="hidden tabular-nums md:table-cell">
                            {item.reminders_sent}
                          </TableCell>
                          <TableCell>
                            {item.reminder_blocked_reason ? (
                              <span className="text-sm text-muted-foreground">Gesperrt</span>
                            ) : item.suggested_level ? (
                              <Badge variant={item.suggested_level >= 3 ? "destructive" : "secondary"}>
                                {reminderLevelLabel(item.suggested_level)}
                              </Badge>
                            ) : (
                              <span className="text-sm text-muted-foreground">—</span>
                            )}
                            {(item.reminder_blocked_reason || item.delivery_notice) && (
                              <span className="mt-1 block max-w-64 text-xs text-muted-foreground">
                                {item.reminder_blocked_reason
                                  ? "Formal unvollständige Rechnung: Ergänzung und Übermittlung vor dem Mahnverlauf klären."
                                  : item.delivery_notice}
                              </span>
                            )}
                          </TableCell>
                          <TableCell>
                            <Button
                              variant="outline"
                              disabled={!item.suggested_level}
                              title={
                                item.suggested_level
                                  ? `Mahnung zu Rechnung ${item.number} anlegen`
                                  : "Für diese Rechnung ist keine Mahnung freigegeben"
                              }
                              onClick={() =>
                                openCreate({ invoiceId: item.invoice_id, level: item.suggested_level })
                              }
                            >
                              Mahnung anlegen
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Angelegte Mahnungen ({reminders.length})</CardTitle>
              <CardDescription>
                Versandte Zahlungserinnerungen und Mahnungen mit Mahnstufe, Versanddatum und
                Rechnungsbezug.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {reminders.length === 0 ? (
                <Empty>
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <BellRingIcon />
                    </EmptyMedia>
                    <EmptyTitle>Noch keine Mahnungen</EmptyTitle>
                    <EmptyDescription>
                      Lege die erste Mahnung an — bevorzugt aus der Fälligkeitsvorschau oder
                      direkt von einer überfälligen Rechnung.
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Rechnung</TableHead>
                        <TableHead>Mahnstufe</TableHead>
                        <TableHead className="hidden sm:table-cell">Versandt am</TableHead>
                        <TableHead className="hidden lg:table-cell">Notizen</TableHead>
                        <TableHead>
                          <span className="sr-only">Aktionen</span>
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {reminders.map((reminder) => (
                        <TableRow key={reminder.id}>
                          <TableCell className="font-medium">
                            {reminder.invoice_number ?? invoiceNumbers.get(reminder.invoice_id) ?? "—"}
                            <span className="block text-xs font-normal text-muted-foreground [overflow-wrap:anywhere]">
                              {reminder.invoice_id}
                            </span>
                          </TableCell>
                          <TableCell>
                            <Badge
                              variant={
                                reminder.level >= 3
                                  ? "destructive"
                                  : reminder.level === 2
                                    ? "default"
                                    : "secondary"
                              }
                            >
                              {reminderLevelLabel(reminder.level)}
                            </Badge>
                          </TableCell>
                          <TableCell className="hidden sm:table-cell">
                            {formatSentAt(reminder.sent_at)}
                          </TableCell>
                          <TableCell className="hidden max-w-64 truncate lg:table-cell">
                            {reminder.notes || "—"}
                          </TableCell>
                          <TableCell>
                            <div className="flex gap-2">
                              <Button
                                variant="outline"
                                aria-label={`Mahnung ${reminder.invoice_number ?? reminder.invoice_id} bearbeiten`}
                                onClick={() => openEdit(reminder)}
                              >
                                <PencilIcon data-icon="inline-start" />
                                Bearbeiten
                              </Button>
                              <Button
                                variant="outline"
                                aria-label={`Mahnung ${reminder.invoice_number ?? reminder.invoice_id} löschen`}
                                onClick={() => {
                                  setDeleteError(null)
                                  setDeleteTarget(reminder)
                                }}
                              >
                                <Trash2Icon data-icon="inline-start" />
                                Löschen
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>
        </>
      )}

      <Dialog
        open={dialog !== null}
        onOpenChange={(next) => {
          if (!next && !dialog?.busy) setDialog(null)
        }}
      >
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {dialog?.editingId ? "Mahnung bearbeiten" : "Mahnung anlegen"}
            </DialogTitle>
            <DialogDescription>
              {dialog?.editingId
                ? "Mahnstufe, Versanddatum und Notizen dieser Mahnung ändern. Der Rechnungsbezug bleibt unverändert."
                : "Der Rechnungsbezug ist vorbelegt, wenn die Mahnung von einer überfälligen Rechnung oder aus der Fälligkeitsvorschau angelegt wird."}
            </DialogDescription>
          </DialogHeader>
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
                  placeholder="Rechnungs-ID, z. B. aus der Fälligkeitsvorschau"
                  onChange={(event) => setDialog({ ...dialog, invoiceId: event.target.value })}
                />
                {dialog.editingId === null && !dialog.invoiceId.trim() && (
                  <FieldError>Bitte den Rechnungsbezug angeben.</FieldError>
                )}
              </Field>
              <Field>
                <FieldLabel htmlFor="reminder-level">Mahnstufe</FieldLabel>
                <Select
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
                    {reminderLevels.map((entry) => (
                      <SelectItem key={entry.value} value={String(entry.value)}>
                        {entry.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel htmlFor="reminder-sent-at">
                  Versanddatum <span className="text-muted-foreground">(optional)</span>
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
          <DialogFooter>
            <Button variant="outline" disabled={dialog?.busy} onClick={() => setDialog(null)}>
              Abbrechen
            </Button>
            <Button disabled={dialog?.busy} onClick={submitDialog}>
              {dialog?.busy && <Spinner data-icon="inline-start" />}
              {dialog?.editingId ? "Änderungen speichern" : "Mahnung anlegen"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(next) => {
          if (!next && !deleteBusy) setDeleteTarget(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Mahnung endgültig löschen?</AlertDialogTitle>
            <AlertDialogDescription>
              Die {deleteTarget ? reminderLevelLabel(deleteTarget.level) : "Mahnung"} zu Rechnung{" "}
              {deleteTarget?.invoice_number ?? deleteTarget?.invoice_id} wird physisch gelöscht.
              Die Rechnung selbst bleibt unverändert. Nach unklarer Antwort wird dieselbe Mahnung
              zurückgelesen, statt erneut zu löschen.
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
            <AlertDialogAction variant="destructive" disabled={deleteBusy} onClick={confirmDelete}>
              {deleteBusy && <Spinner data-icon="inline-start" />}
              Endgültig löschen
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
