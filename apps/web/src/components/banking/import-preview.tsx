"use client"

import { useEffect, useRef, useState } from "react"
import { cn } from "cn"
import { RefreshCwIcon } from "lucide-react"
import { BankingRowMenu } from "./banking-row-menu"
import { RemovalAction, RemovalRecovery, useRemovalPending } from "@/components/removal/removal-workflow"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader,
  AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Drawer, DrawerContent, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item"
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import {
  BankingApiError, bankingError, bankingRequest, currentBankingOwner,
  type BankingOwner, type ImportDetail, type RetainedImportItem as ImportItem,
} from "@/lib/banking-api"
import { maskCardNumbers } from "@/lib/banking-display"
import { formatDate } from "@/lib/format"
import { toast } from "@/components/ui/toast"

export const importStatusLabels: Record<ImportItem["status"], string> = {
  new: "Neu",
  duplicate: "Duplikat",
  review: "Prüfen",
  unsupported: "Nicht unterstützt",
  imported: "Erfasst",
  removed: "Zurückgenommen",
}

export type ImportFilters = {
  query: string
  status: ImportItem["status"] | "all"
  accountId: string
}

export type ImportCommit = {
  version: number
  transaction_ids: string[]
  reviewed_ids: string[]
}

/**
 * Keep the decimal source intact, beyond JS safe integers and with up to four
 * fractional places, but in the app's money style: "-1500.00" → "−1.500,00 €".
 */
export function formatImportAmount(amountEur: string, currency: string) {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(amountEur.trim())
  const unit = currency === "EUR" ? "€" : currency
  if (!match) return `${amountEur} ${unit}`
  const [, sign, whole, fraction = ""] = match
  const digits = whole.replace(/^0+(?=\d)/, "").replace(/\B(?=(\d{3})+(?!\d))/g, ".")
  const cents = fraction.replace(/0+$/, "").padEnd(2, "0")
  const zero = /^0+$/.test(whole) && /^0*$/.test(fraction)
  return `${sign && !zero ? "−" : ""}${digits},${cents} ${unit}`
}
export function formatReviewReason(reason: string) {
  const labels: Record<string, string> = {
    bank_reference_reused: "Die Bankreferenz wurde mehrfach verwendet. Prüfe, ob dies ein zusätzlicher Umsatz ist.",
    bank_reference_changed: "Die Bankreferenz unterscheidet sich vom ähnlichen vorhandenen Umsatz.",
    existing_booking_overlap: "Ein vorhandener Umsatz hat dasselbe Datum und denselben Betrag. Prüfe, ob es derselbe ist.",
    not_booked: "Die Bank hat den Umsatz noch nicht gebucht.",
    currency_not_supported: "Die Währung wird nicht unterstützt. Nur EUR ist importierbar.",
    bank_transaction_removed: "Dieser Umsatz wurde zurückgenommen. Ein erneuter Import erzeugt kein Duplikat.",
  }
  return labels[reason] ?? "Prüfe, ob dieser Umsatz schon erfasst ist."
}

export function formatBankDate(value: string | null) {
  return formatDate(value)
}

/** Do not silently drop stale, foreign or ineligible IDs from a commit. */
export function buildImportCommit(
  detail: ImportDetail,
  selectedIds: readonly string[],
  reviewedIds: readonly string[],
): ImportCommit {
  if (detail.archived || detail.status !== "preview") throw new Error("Dieser Import ist nicht mehr zur Übernahme offen.")
  if (!Number.isInteger(detail.version) || detail.version < 1) throw new Error("Die Vorschauversion ist ungültig. Bitte neu laden.")
  const selected = new Set(selectedIds)
  const reviewed = new Set(reviewedIds)
  if (!selected.size) throw new Error("Wähle mindestens einen Umsatz aus.")
  if (selected.size !== selectedIds.length || reviewed.size !== reviewedIds.length) {
    throw new Error("Die Auswahl enthält doppelte IDs. Bitte neu auswählen.")
  }
  const rows = new Map(detail.items.map((item) => [item.id, item]))
  if (rows.size !== detail.items.length) throw new Error("Die Vorschau enthält doppelte IDs. Bitte neu laden.")
  for (const id of selected) {
    const row = rows.get(id)
    if (!row || !["new", "review"].includes(row.status) || row.currency !== "EUR" || row.booking_id) {
      throw new Error("Die Auswahl enthält einen nicht importierbaren Umsatz. Bitte neu laden.")
    }
    if (row.status === "review" && !reviewed.has(id)) {
      throw new Error("Bestätige jeden ausgewählten Prüffall ausdrücklich als geprüft.")
    }
  }
  for (const id of reviewed) {
    if (!selected.has(id) || rows.get(id)?.status !== "review") {
      throw new Error("Eine Prüfbestätigung gehört nicht zur ausgewählten Prüfzeile.")
    }
  }
  // Only persisted identity and version cross this boundary. Never send amounts.
  return { version: detail.version, transaction_ids: [...selected], reviewed_ids: [...reviewed] }
}

export function verifyImportedSelection(detail: ImportDetail, importId: string, ids: readonly string[]) {
  if (detail.id !== importId || detail.status !== "committed" || !ids.length || !Array.isArray(detail.items)) return false
  const rows = new Map(detail.items.map((item) => [item.id, item]))
  if (rows.size !== detail.items.length || new Set(ids).size !== ids.length) return false
  return ids.every((id) => {
    const row = rows.get(id)
    return row?.status === "imported" && typeof row.booking_id === "string" && row.booking_id.trim().length > 0
  })
}

export async function readBankingImport(importId: string, userId: string, owner: BankingOwner, signal: AbortSignal) {
  signal.throwIfAborted()
  await currentBankingOwner(userId, owner, signal)
  signal.throwIfAborted()
  const result = await bankingRequest<ImportDetail>(`/v1/banking/imports/${encodeURIComponent(importId)}`, { signal })
  signal.throwIfAborted()
  await currentBankingOwner(userId, owner, signal)
  signal.throwIfAborted()
  if (result.id !== importId || !Array.isArray(result.items)) throw new Error("Die Importvorschau konnte nicht eindeutig gelesen werden.")
  return result
}

export async function commitBankingImport(
  detail: ImportDetail,
  selectedIds: readonly string[],
  reviewedIds: readonly string[],
  userId: string,
  owner: BankingOwner,
  signal: AbortSignal,
) {
  const body = buildImportCommit(detail, selectedIds, reviewedIds)
  signal.throwIfAborted()
  await currentBankingOwner(userId, owner, signal)
  signal.throwIfAborted()
  await bankingRequest<ImportDetail>(`/v1/banking/imports/${encodeURIComponent(detail.id)}/commit`, {
    method: "POST", body, signal,
  })
  signal.throwIfAborted()
  // A successful POST is not proof. Read the exact saved run with the same owner.
  const saved = await readBankingImport(detail.id, userId, owner, signal)
  if (!verifyImportedSelection(saved, detail.id, body.transaction_ids)) {
    throw new Error("Der gespeicherte Import bestätigt die ausgewählten Umsätze noch nicht.")
  }
  return saved
}

/**
 * Offene Vorschau verwerfen: Fachaktion, kein Löschen. Erfolg gilt erst, wenn
 * die Rücklesung desselben Laufs `discarded` zeigt. Wiederholung ist serverseitig
 * idempotent.
 */
export async function discardBankingImport(detail: ImportDetail, userId: string, owner: BankingOwner, signal: AbortSignal) {
  if (detail.archived || detail.status !== "preview") throw new Error("Nur offene Vorschauen lassen sich verwerfen.")
  signal.throwIfAborted()
  await currentBankingOwner(userId, owner, signal)
  signal.throwIfAborted()
  await bankingRequest<unknown>(`/v1/banking/imports/${encodeURIComponent(detail.id)}/discard`, { method: "POST", body: { version: detail.version }, signal })
  signal.throwIfAborted()
  const saved = await readBankingImport(detail.id, userId, owner, signal)
  if (saved.status !== "discarded") throw new Error("Der gespeicherte Stand bestätigt das Verwerfen noch nicht.")
  return saved
}

export function filterImportItems(items: ImportItem[], filters: ImportFilters) {
  const query = filters.query.trim().toLocaleLowerCase("de-DE")
  return items.filter((item) =>
    (filters.status === "all" || item.status === filters.status) &&
    (filters.accountId === "all" || item.bank_account_id === filters.accountId) &&
    (!query || [item.account_name, item.counterparty_name, item.counterparty_iban, item.purpose, item.amount_eur]
      .some((value) => value.toLocaleLowerCase("de-DE").includes(query))),
  )
}

export function ImportPreview({
  userId, owner, importId, filters, opener, onFiltersChange, onClose, onCommitted, onRestored, onDiscarded, onOpenTransaction,
}: {
  userId: string
  owner: BankingOwner
  importId: string
  filters: ImportFilters
  /** Fokusziel beim Schließen; als Funktion erst beim Schließen aufgelöst (Deep-Link ohne Klick). */
  opener?: HTMLElement | (() => HTMLElement | null)
  onFiltersChange: (filters: ImportFilters) => void
  onClose: () => void
  onCommitted: (detail: ImportDetail, count: number) => void
  onRestored?: () => void
  onDiscarded?: () => void
  onOpenTransaction?: (id: string) => void
}) {
  const [detail, setDetail] = useState<ImportDetail | null>(null)
  const restoring = useRemovalPending("banking/bookings", owner)
  const [busy, setBusy] = useState(true)
  const [error, setErrorText] = useState<string | null>(null)
  // Titel der Fehlermeldung folgt der Aktion, die sie ausgelöst hat.
  const [errorSource, setErrorSource] = useState<"discard-rejected" | "discard-unknown" | null>(null)
  const setError = (value: string | null, source: typeof errorSource = null) => { setErrorText(value); setErrorSource(source) }
  const [selected, setSelected] = useState<string[]>([])
  const [reviewed, setReviewed] = useState<string[]>([])
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [discardOpen, setDiscardOpen] = useState(false)
  const [discarding, setDiscarding] = useState(false)
  const [uncertain, setUncertain] = useState<string[] | null>(null)
  const [commitRecovery, setCommitRecovery] = useState<"reload" | "stop" | null>(null)
  const [revision, setRevision] = useState(0)
  const [invalidated, setInvalidated] = useState(false)
  const active = useRef<AbortController | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    active.current = controller
    void readBankingImport(importId, userId, owner, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setDetail(result)
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) { setErrorText(bankingError(cause)); setErrorSource(null) }
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false)
      })
    return () => { controller.abort(); active.current?.abort() }
  }, [importId, userId, owner, revision])

  useEffect(() => {
    const invalidate = () => {
      active.current?.abort()
      setInvalidated(true)
      setSelected([])
      setReviewed([])
      setDetail(null)
      setConfirmOpen(false)
      setUncertain(null)
    }
    window.addEventListener("va-banking-invalidated", invalidate)
    return () => { window.removeEventListener("va-banking-invalidated", invalidate); active.current?.abort() }
  }, [])

  function close() {
    active.current?.abort()
    setSelected([])
    setReviewed([])
    setConfirmOpen(false)
    onClose()
  }

  function reload() {
    active.current?.abort()
    setBusy(true)
    setError(null)
    setSelected([])
    setReviewed([])
    setCommitRecovery(null)
    setRevision((value) => value + 1)
  }

  function toggleItem(id: string, checked: boolean) {
    setSelected((ids) => checked ? [...ids.filter((value) => value !== id), id] : ids.filter((value) => value !== id))
    // Removing a row always revokes its separate review consent.
    setReviewed((ids) => ids.filter((value) => value !== id))
  }

  function succeeded(result: ImportDetail, count: number) {
    setDetail(result)
    setSelected([])
    setReviewed([])
    setUncertain(null)
    setCommitRecovery(null)
    setError(null)
    onCommitted(result, count)
  }

  async function commit() {
    if (!detail || busy || uncertain || commitRecovery || invalidated) return
    try { buildImportCommit(detail, selected, reviewed) } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Bitte Auswahl prüfen.")
      setConfirmOpen(false)
      return
    }
    const ids = [...selected]
    const controller = new AbortController()
    active.current?.abort()
    active.current = controller
    setBusy(true)
    setError(null)
    setConfirmOpen(false)
    setUncertain(ids)
    try {
      const result = await commitBankingImport(detail, ids, reviewed, userId, owner, controller.signal)
      if (!controller.signal.aborted) succeeded(result, ids.length)
    } catch (cause) {
      if (controller.signal.aborted) return
      if (cause instanceof BankingApiError && [409, 410, 422].includes(cause.status)) {
        setUncertain(null)
        // A 409 alone does not prove a stale preview or a concurrent write.
        const canReload = cause.status !== 409 || ["preview_stale", "commit_conflict", "transaction_not_importable"].includes(cause.code)
        setCommitRecovery(canReload ? "reload" : "stop")
        setSelected([])
        setReviewed([])
        setError(bankingError(cause))
      } else {
        setError(`${bankingError(cause)} Die Übernahme ist nicht bestätigt. Prüfe zuerst den gespeicherten Stand. Es wird nicht automatisch erneut importiert.`)
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  async function discard() {
    if (!detail || busy || uncertain || invalidated) return
    const controller = new AbortController()
    active.current?.abort()
    active.current = controller
    setBusy(true)
    setDiscarding(true)
    setError(null)
    try {
      const result = await discardBankingImport(detail, userId, owner, controller.signal)
      if (controller.signal.aborted) return
      setDetail(result)
      setSelected([])
      setReviewed([])
      setDiscardOpen(false)
      toast.add({ title: "Vorschau verworfen", type: "success", timeout: 4000 })
      onDiscarded?.()
    } catch (cause) {
      if (controller.signal.aborted) return
      const known = cause instanceof BankingApiError && [404, 409, 422].includes(cause.status)
      if (known) setError(bankingError(cause), "discard-rejected")
      else setError(`${bankingError(cause)} Ob die Vorschau verworfen ist, ist nicht bestätigt. Lade die Vorschau neu, um den gespeicherten Stand zu sehen.`, "discard-unknown")
      setDiscardOpen(false)
    } finally {
      if (!controller.signal.aborted) { setBusy(false); setDiscarding(false) }
    }
  }

  async function checkSaved() {
    if (!uncertain || busy || invalidated) return
    const ids = [...uncertain]
    const controller = new AbortController()
    active.current?.abort()
    active.current = controller
    setBusy(true)
    try {
      const result = await readBankingImport(importId, userId, owner, controller.signal)
      if (controller.signal.aborted) return
      setDetail(result)
      if (verifyImportedSelection(result, importId, ids)) {
        succeeded(result, ids.length)
      } else {
        setError("Der gespeicherte Stand bestätigt diese Übernahme nicht vollständig. Ein laufender Schreibvorgang kann noch abschließen. Bitte den Stand erneut prüfen; nicht erneut importieren.")
      }
    } catch (cause) {
      if (!controller.signal.aborted) setError(`${bankingError(cause)} Die Übernahme bleibt ungeklärt.`)
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  if (invalidated) return null
  const rows = detail ? filterImportItems(detail.items, filters) : []
  const accountOptions = [
    { value: "all", label: "Alle Konten" },
    ...Array.from(new Map(detail?.items.map((row) => [row.bank_account_id, row.account_name]) ?? []).entries())
      .map(([value, label]) => ({ value, label })),
  ]
  const statusOptions = [
    { value: "all", label: "Alle Status" },
    ...Object.entries(importStatusLabels).map(([value, label]) => ({ value, label })),
  ]
  const selectedReviewCount = detail?.items.filter((row) => row.status === "review" && selected.includes(row.id)).length ?? 0
  const missingReview = selectedReviewCount !== reviewed.length
  const selectable = !detail?.archived && detail?.status === "preview" && !busy && !uncertain && !commitRecovery && !restoring
  const canCommit = selectable && selected.length > 0 && !missingReview
  const hiddenSelected = selected.filter((id) => !rows.some((row) => row.id === id)).length

  const committedOrClosed = !!detail && (detail.archived || detail.status !== "preview")
  const canDiscard = !!detail && !committedOrClosed && !busy && !uncertain && !commitRecovery && !restoring && selected.length === 0
  // An open preview without a single importable row has nothing to commit.
  const nothingNew = !!detail && !committedOrClosed && !detail.items.some((row) => ["new", "review"].includes(row.status) && row.currency === "EUR" && !row.booking_id)
  const countLabel = (count: number) => count === 1 ? "1 Umsatz" : `${count} Umsätze`
  const visibleCounts = detail ? Object.entries(importStatusLabels).filter(([status]) => (detail.counts[status as ImportItem["status"]] ?? 0) > 0) : []

  return (
    <Drawer open swipeDirection="right" onOpenChange={(open) => { if (!open) close() }}>
      <DrawerContent className="h-dvh w-full max-w-full sm:w-[min(60rem,calc(100vw-3rem))] motion-reduce:transition-none" finalFocus={() => { const target = typeof opener === "function" ? opener() : opener; return target?.isConnected ? target : true }}>
        <DrawerHeader className="gap-1 p-4 sm:p-6">
          <DrawerTitle id="bank-import-detail-title" tabIndex={-1} className="break-words outline-none">{detail?.archived ? "Zurückgenommener Import" : detail?.status === "discarded" ? "Verworfene Vorschau" : committedOrClosed ? "Bankimport" : "Importvorschau"}{detail ? `: ${detail.connection_name}` : ""}</DrawerTitle>
          <DrawerDescription>
            {detail && `${formatBankDate(detail.from)} bis ${formatBankDate(detail.to)}. `}
            Übernommen werden nur ausgewählte Umsätze. Der Import ordnet keine Beträge zu, bucht nichts ins Journal und markiert keine Rechnung als bezahlt.
          </DrawerDescription>
        </DrawerHeader>
        <Separator />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-4 sm:p-6" aria-busy={busy}>
          {detail?.archived && <Alert role="status"><AlertTitle>Zurückgenommen, Original erhalten</AlertTitle><AlertDescription>Die Importzeilen bleiben schreibgeschützt gespeichert. Einzelne Umsätze kannst du unten wieder aufnehmen, wenn die API das anbietet. Gelöste Entwürfe werden dabei nicht erneut zugeordnet.</AlertDescription></Alert>}
          <RemovalRecovery resource="banking/bookings" owner={owner} onRemoved={() => { reload(); onRestored?.() }} finalFocus={() => document.getElementById("bank-import-detail-title")} />
          {detail?.items.filter((item) => item.status === "removed" && item.recovery).map((item) => <Item key={item.id} variant="outline" size="sm"><ItemContent className="min-w-0"><ItemTitle className="break-words">{item.counterparty_name || "Ohne Gegenpartei"}</ItemTitle><ItemDescription className="tabular-nums">{formatBankDate(item.booking_date)}, {formatImportAmount(item.amount_eur, item.currency)}</ItemDescription></ItemContent><ItemActions><RemovalAction resource="banking/bookings" owner={owner} record={{ id: item.recovery!.booking_id, recovery: item.recovery }} label="Zurückgenommener Umsatz" description="Der ursprüngliche Umsatz kommt mit derselben ID zurück in die aktive Liste. Originalnachweis und Importidentität bleiben erhalten. Es entsteht kein Duplikat, kein gelöster Entwurf wird erneut zugeordnet und nichts festgeschrieben." disabled={busy || !!uncertain || !!selected.length} onRemoved={() => { reload(); onRestored?.() }} finalFocus={() => document.getElementById("bank-import-detail-title")} /></ItemActions></Item>)}
          {error && (
            <Alert variant="destructive">
              <AlertTitle>{uncertain ? "Übernahme nicht bestätigt" : errorSource === "discard-unknown" ? "Verwerfen nicht bestätigt" : errorSource === "discard-rejected" ? "Vorschau nicht verworfen" : "Import konnte nicht verarbeitet werden"}</AlertTitle>
              <AlertDescription>
                <p>{error}</p>
                {commitRecovery !== "stop" && <Button variant="outline" className="h-auto w-fit whitespace-normal" disabled={busy} onClick={uncertain ? checkSaved : reload}>
                  <RefreshCwIcon data-icon="inline-start" />
                  {uncertain ? "Gespeicherten Stand prüfen" : "Vorschau neu laden"}
                </Button>}
              </AlertDescription>
            </Alert>
          )}
          {uncertain && !error && (
            <Alert role="status">
              <AlertTitle>Übernahme wird gespeichert und geprüft</AlertTitle>
              <AlertDescription>Schließen beendet nur die Anzeige. Eine gesendete Übernahme kann trotzdem abschließen. Prüfe ihren Stand später unter Importe.</AlertDescription>
            </Alert>
          )}
          {!detail && busy && <div role="status" className="flex flex-col gap-3"><span className="sr-only">Importvorschau wird geladen</span><Skeleton className="h-10 w-full" /><Skeleton className="h-48 w-full" /></div>}
          {detail && (
            <>
              {visibleCounts.length > 0 && <div className="flex flex-wrap gap-1.5" aria-label="Umsatzstatus im Import">
                {visibleCounts.map(([status, label]) => (
                  <Badge key={status} variant={status === "review" ? "outline" : "secondary"}>
                    {label} {detail.counts[status as ImportItem["status"]]}
                  </Badge>
                ))}
              </div>}
              {nothingNew && (
                <Alert role="status">
                  <AlertTitle>Nichts Neues</AlertTitle>
                  <AlertDescription>Alle Umsätze aus diesem Abruf sind schon vorhanden oder nicht übernehmbar. Verwirf die Vorschau, dann steht sie nicht mehr offen.</AlertDescription>
                </Alert>
              )}
              {detail.status !== "preview" && (
                <Alert role="status">
                  <AlertTitle>{detail.status === "committed" ? "Import abgeschlossen" : detail.status === "discarded" ? "Vorschau verworfen" : "Import fehlgeschlagen"}</AlertTitle>
                  <AlertDescription>
                    {detail.status === "committed"
                      ? "Die ausgewählten Umsätze sind übernommen. Das bestätigt keine Journalbuchung. Aus diesem Import ist keine weitere Übernahme möglich."
                      : detail.status === "discarded"
                        ? "Aus diesem Abruf wird nichts übernommen. Bankoriginal und Zeilen bleiben gespeichert. Für neue Umsätze startest du einen neuen Abruf."
                        : "Dieser Import kann nicht übernommen werden. Starte bei Bedarf einen neuen Bankabruf."}
                  </AlertDescription>
                </Alert>
              )}
              <FieldGroup className="grid gap-3 sm:grid-cols-3">
                <Field>
                  <FieldLabel htmlFor="import-search">Suchen</FieldLabel>
                  <Input id="import-search" value={filters.query} placeholder="Name, IBAN, Verwendungszweck" onChange={(event) => onFiltersChange({ ...filters, query: event.target.value })} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="import-account">Konto</FieldLabel>
                  <Select items={accountOptions} value={filters.accountId} onValueChange={(value) => { if (value) onFiltersChange({ ...filters, accountId: value }) }}>
                    <SelectTrigger id="import-account" className="w-full min-w-0"><SelectValue /></SelectTrigger>
                    <SelectContent><SelectGroup>{accountOptions.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectGroup></SelectContent>
                  </Select>
                </Field>
                <Field>
                  <FieldLabel htmlFor="import-status">Status</FieldLabel>
                  <Select items={statusOptions} value={filters.status} onValueChange={(value) => { if (value) onFiltersChange({ ...filters, status: value as ImportFilters["status"] }) }}>
                    <SelectTrigger id="import-status" className="w-full"><SelectValue /></SelectTrigger>
                    <SelectContent><SelectGroup>{statusOptions.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectGroup></SelectContent>
                  </Select>
                </Field>
              </FieldGroup>
              <p className="text-sm text-muted-foreground" aria-live="polite">
                {rows.length} von {detail.items.length} angezeigt{!committedOrClosed && !nothingNew && `, ${selected.length} ausgewählt`}.
                {hiddenSelected > 0 && ` ${hiddenSelected} ausgewählte sind durch Filter ausgeblendet.`}
              </p>
              {rows.length ? (
                <div className="min-w-0 overflow-x-auto rounded-lg border">
                <Table className="min-w-[40rem]">
                  <TableCaption className="mb-3">Beträge exakt aus der Bankantwort. Prüffälle brauchen Auswahl und eine eigene Bestätigung.</TableCaption>
                  <TableHeader><TableRow>
                    {!committedOrClosed && !nothingNew && <TableHead className="w-10"><span className="sr-only">Auswahl</span></TableHead>}
                    <TableHead className="w-28">Datum</TableHead>
                    <TableHead>Gegenpartei und Zweck</TableHead>
                    <TableHead className="w-32 text-right">Betrag</TableHead>
                    <TableHead className="w-48">Status</TableHead>
                    <TableHead className="w-12"><span className="sr-only">Aktionen</span></TableHead>
                  </TableRow></TableHeader>
                  <TableBody>{rows.map((row) => {
                    const eligible = ["new", "review"].includes(row.status) && row.currency === "EUR" && !row.booking_id
                    const checked = selected.includes(row.id)
                    return (
                      <TableRow key={row.id} data-state={checked ? "selected" : undefined}>
                        {!committedOrClosed && !nothingNew && <TableCell className="align-top">
                          <Checkbox aria-label={`Umsatz auswählen: ${row.counterparty_name || row.purpose || row.id}`} checked={checked} disabled={!selectable || !eligible} onCheckedChange={(value) => toggleItem(row.id, value)} />
                        </TableCell>}
                        <TableCell className="align-top tabular-nums">{formatBankDate(row.booking_date)}{row.value_date && row.value_date !== row.booking_date && <span className="block text-xs text-muted-foreground">Wert {formatBankDate(row.value_date)}</span>}</TableCell>
                        <TableCell className="min-w-0 whitespace-normal align-top wrap-anywhere">
                          <span className="block font-medium">{row.counterparty_name || "Gegenpartei nicht angegeben"}</span>
                          <p className="line-clamp-3 whitespace-pre-wrap text-xs text-muted-foreground">{maskCardNumbers(row.purpose) || "Kein Verwendungszweck"}</p>
                          <span className="mt-1 block text-xs text-muted-foreground">{row.account_name}{row.counterparty_iban && <span className="block">{row.counterparty_iban}</span>}</span>
                        </TableCell>
                        <TableCell className={cn("text-right align-top font-medium tabular-nums", row.amount_eur.startsWith("-") && "text-destructive")}>{formatImportAmount(row.amount_eur, row.currency)}</TableCell>
                        <TableCell className="whitespace-normal align-top wrap-anywhere">
                          <div className="flex flex-col items-start gap-2">
                            <Badge variant={row.status === "unsupported" ? "outline" : "secondary"}>{importStatusLabels[row.status]}</Badge>
                            {row.review_reason && <p className="text-xs text-muted-foreground">{formatReviewReason(row.review_reason)}</p>}
                            {row.status === "duplicate" && <p className="text-xs text-muted-foreground">Schon vorhanden, wird nicht erneut übernommen.</p>}
                            {row.status === "unsupported" && <p className="text-xs text-muted-foreground">Nur gebuchte EUR-Umsätze sind übernehmbar.</p>}
                            {row.status === "review" && (
                              <Field orientation="horizontal" data-disabled={!selectable || !checked}>
                                <Checkbox id={`review-${row.id}`} checked={reviewed.includes(row.id)} disabled={!selectable || !checked} onCheckedChange={(value) => setReviewed((ids) => value ? [...ids.filter((id) => id !== row.id), row.id] : ids.filter((id) => id !== row.id))} />
                                <FieldLabel htmlFor={`review-${row.id}`}>Geprüft, trotzdem übernehmen</FieldLabel>
                              </Field>
                            )}
                            {row.booking_id && (onOpenTransaction ? <Button variant="link" className="h-auto max-w-full whitespace-normal p-0 text-left text-xs" disabled={busy} onClick={() => onOpenTransaction(row.booking_id!)}>Umsatz öffnen</Button> : <p className="text-xs text-muted-foreground">Als Umsatz erfasst</p>)}
                          </div>
                        </TableCell>
                        <TableCell className="align-top"><BankingRowMenu label={`Importzeile ${row.counterparty_name || row.purpose || row.id}`} onOpen={row.booking_id && onOpenTransaction ? () => onOpenTransaction(row.booking_id!) : undefined} openLabel="Umsatz öffnen" openDisabled={busy} blockedReason={row.booking_id ? "Diese Zeile belegt die Herkunft und bleibt erhalten. Entfernen kannst du den Umsatz selbst oder den ganzen Import." : "Vorschauzeilen sind keine eigenen Umsätze. Wähle die Zeile einfach nicht zur Übernahme aus."} /></TableCell>
                      </TableRow>
                    )
                  })}</TableBody>
                </Table>
                </div>
              ) : (
                <Empty className="border"><EmptyHeader><EmptyTitle>{detail.items.length ? "Keine Treffer" : "Keine Umsätze in diesem Abruf"}</EmptyTitle><EmptyDescription>{detail.items.length ? "Passe Suche oder Filter an. Deine Auswahl bleibt erhalten." : "Für diesen Zeitraum hat die Bank keine übernehmbaren Umsätze geliefert."}</EmptyDescription></EmptyHeader></Empty>
              )}
            </>
          )}
        </div>
        <Separator />
        <DrawerFooter className="flex-row flex-wrap items-center justify-end gap-2 p-4 sm:px-6">
          {busy && <span role="status" className="mr-auto flex items-center gap-2 text-sm"><Spinner />{uncertain ? "Übernahme wird geprüft" : discarding ? "Vorschau wird verworfen" : "Bitte warten"}</span>}
          {!busy && missingReview && <p className="mr-auto text-sm text-muted-foreground">Bestätige die ausgewählten Prüffälle.</p>}
          <Button variant="outline" onClick={close}>Schließen</Button>
          {detail && !committedOrClosed && <AlertDialog open={discardOpen} onOpenChange={(open, eventDetails) => { if (!open && discarding) { eventDetails.cancel(); return } setDiscardOpen(open) }}>
            <AlertDialogTrigger render={<Button variant={nothingNew ? "default" : "outline"} disabled={!canDiscard} className="h-auto min-h-8 whitespace-normal" />}>
              Vorschau verwerfen
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Vorschau verwerfen?</AlertDialogTitle>
                <AlertDialogDescription>
                  {nothingNew ? "Die Vorschau enthält nichts Neues. " : "Aus dieser Vorschau wird dann nichts übernommen. "}
                  Bankoriginal und Vorschauzeilen bleiben gespeichert, gelöscht wird nichts. Für neue Umsätze startest du später einen neuen Abruf.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={discarding}>Abbrechen</AlertDialogCancel>
                <AlertDialogAction disabled={!canDiscard} className="h-auto whitespace-normal" onClick={discard}>{discarding ? <Spinner aria-hidden /> : null}Vorschau verwerfen</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>}
          {!committedOrClosed && !nothingNew && <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
            <AlertDialogTrigger render={<Button disabled={!canCommit} className="h-auto min-h-8 whitespace-normal" />}>
              {countLabel(selected.length)} übernehmen
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{countLabel(selected.length)} übernehmen?</AlertDialogTitle>
                <AlertDialogDescription>
                  {selectedReviewCount > 0 && `Davon ${selectedReviewCount} geprüfte Prüffälle. `}
                  {hiddenSelected > 0 && `${hiddenSelected} ausgewählte Umsätze sind gerade ausgeblendet. `}
                  Es erfolgt keine Zuordnung, keine Journalbuchung und keine Rechnung wird als bezahlt markiert. Nicht ausgewählte Umsätze bleiben unverändert, der Import wird abgeschlossen.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Abbrechen</AlertDialogCancel>
                <AlertDialogAction disabled={!canCommit} className="h-auto whitespace-normal" onClick={commit}>Umsätze übernehmen</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>}
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  )
}
