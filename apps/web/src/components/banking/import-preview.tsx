"use client"

import { useEffect, useRef, useState } from "react"
import { confirmedRead } from "@/lib/session-check"
import { cn } from "cn"
import { RefreshCwIcon } from "lucide-react"
import { RemovalAction, RemovalRecovery, useRemovalPending } from "@/components/removal/removal-workflow"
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
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import {
  BankingApiError,
  bankingError,
  bankingRequest,
  currentBankingOwner,
  type BankingOwner,
  type ImportDetail,
  type RetainedImportItem as ImportItem,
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
  accountId: string
  direction?: string
  from?: string
  to?: string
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
    existing_booking_overlap:
      "Ein vorhandener Umsatz hat dasselbe Datum und denselben Betrag. Prüfe, ob es derselbe ist.",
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
  if (detail.archived || detail.status !== "preview")
    throw new Error("Dieser Import ist nicht mehr zur Übernahme offen.")
  if (!Number.isInteger(detail.version) || detail.version < 1)
    throw new Error("Die Vorschauversion ist ungültig. Bitte neu laden.")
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
  if (detail.id !== importId || detail.status !== "committed" || !ids.length || !Array.isArray(detail.items))
    return false
  const rows = new Map(detail.items.map((item) => [item.id, item]))
  if (rows.size !== detail.items.length || new Set(ids).size !== ids.length) return false
  return ids.every((id) => {
    const row = rows.get(id)
    return row?.status === "imported" && typeof row.booking_id === "string" && row.booking_id.trim().length > 0
  })
}

export async function readBankingImport(importId: string, userId: string, owner: BankingOwner, signal: AbortSignal) {
  signal.throwIfAborted()
  const result = await confirmedRead(
    bankingRequest<ImportDetail>(`/v1/banking/imports/${encodeURIComponent(importId)}`, { signal }),
    currentBankingOwner(userId, owner, signal),
  )
  signal.throwIfAborted()
  if (result.id !== importId || !Array.isArray(result.items))
    throw new Error("Die Importvorschau konnte nicht eindeutig gelesen werden.")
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
    method: "POST",
    body,
    signal,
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
export async function discardBankingImport(
  detail: ImportDetail,
  userId: string,
  owner: BankingOwner,
  signal: AbortSignal,
) {
  if (detail.archived || detail.status !== "preview") throw new Error("Nur offene Vorschauen lassen sich verwerfen.")
  signal.throwIfAborted()
  await currentBankingOwner(userId, owner, signal)
  signal.throwIfAborted()
  await bankingRequest<unknown>(`/v1/banking/imports/${encodeURIComponent(detail.id)}/discard`, {
    method: "POST",
    body: { version: detail.version },
    signal,
  })
  signal.throwIfAborted()
  const saved = await readBankingImport(detail.id, userId, owner, signal)
  if (saved.status !== "discarded") throw new Error("Der gespeicherte Stand bestätigt das Verwerfen noch nicht.")
  return saved
}

/** One spelling for amounts: "−1.500,00 €" and "-1500.00" both become "-1500,00". */
function amountText(amountEur: string) {
  return formatImportAmount(amountEur, "EUR").replace("−", "-").replace(/[. €]/g, "")
}

/** German ("1.500,00") or plain ("1500.00") input, null when it is no amount. */
function amountQuery(query: string) {
  const text = query.replace("−", "-").replace(/eur|[€\s]/g, "")
  if (/^-?\d+\.\d{1,2}$/.test(text)) return text.replace(".", ",")
  if (!/^-?(\d+|\d{1,3}(\.\d{3})+)(,\d*)?$/.test(text)) return null
  return text.replace(/\./g, "")
}

export function filterImportItems(items: ImportItem[], filters: ImportFilters) {
  const query = filters.query.trim().toLocaleLowerCase("de-DE")
  const amount = amountQuery(query)
  return items.filter(
    (item) =>
      (filters.accountId === "all" || item.bank_account_id === filters.accountId) &&
      (!filters.from || item.booking_date >= filters.from) &&
      (!filters.to || item.booking_date <= filters.to) &&
      (!filters.direction ||
        filters.direction === "all" ||
        (item.amount_eur.startsWith("-") ? "out" : "in") === filters.direction) &&
      (!query ||
        [item.account_name, item.counterparty_name, item.counterparty_iban, item.purpose].some((value) =>
          value?.toLocaleLowerCase("de-DE").includes(query),
        ) ||
        (!!amount && amountText(item.amount_eur).includes(amount))),
  )
}

function eligible(row: ImportItem) {
  return (row.status === "new" || row.status === "review") && row.currency === "EUR" && !row.booking_id && !row.archived
}

function sumLabel(value: bigint) {
  return formatImportAmount(`${value / 10000n}.${String(value % 10000n).padStart(4, "0")}`, "EUR")
}

export function ImportPreview({
  userId,
  owner,
  importId,
  filters,
  opener,
  onFiltersChange,
  onClose,
  onCommitted,
  onRestored,
  onDiscarded,
  onOpenTransaction,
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
  const setError = (value: string | null, source: typeof errorSource = null) => {
    setErrorText(value)
    setErrorSource(source)
  }
  const [showPresent, setShowPresent] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const anchor = useRef<string | null>(null)
  /** A reload selects new rows again, but never one that was deselected here. */
  const deselected = useRef(new Set<string>())
  const chosen = new Set(selected)
  const reviewed =
    detail?.items.filter((row) => row.status === "review" && chosen.has(row.id)).map((row) => row.id) ?? []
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
        if (!controller.signal.aborted) {
          setDetail(result)
          if (result.status === "preview" && !result.archived)
            setSelected(
              result.items
                .filter((row) => eligible(row) && row.status === "new" && !deselected.current.has(row.id))
                .map((row) => row.id),
            )
        }
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setErrorText(bankingError(cause))
          setErrorSource(null)
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false)
      })
    return () => {
      controller.abort()
      active.current?.abort()
    }
  }, [importId, userId, owner, revision])

  useEffect(() => {
    const invalidate = () => {
      active.current?.abort()
      setInvalidated(true)
      setSelected([])
      setDetail(null)
      setUncertain(null)
    }
    window.addEventListener("va-banking-invalidated", invalidate)
    return () => {
      window.removeEventListener("va-banking-invalidated", invalidate)
      active.current?.abort()
    }
  }, [])

  function close() {
    active.current?.abort()
    setSelected([])
    onClose()
  }

  function reload() {
    active.current?.abort()
    setBusy(true)
    setError(null)
    setSelected([])
    setCommitRecovery(null)
    setRevision((value) => value + 1)
  }

  function succeeded(result: ImportDetail, count: number) {
    setDetail(result)
    setSelected([])
    setUncertain(null)
    setCommitRecovery(null)
    setError(null)
    onCommitted(result, count)
  }

  async function commit() {
    if (!detail || busy || uncertain || commitRecovery || invalidated) return
    try {
      buildImportCommit(detail, selected, reviewed)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Bitte Auswahl prüfen.")
      return
    }
    const ids = [...selected]
    const controller = new AbortController()
    active.current?.abort()
    active.current = controller
    setBusy(true)
    setError(null)
    setUncertain(ids)
    try {
      const result = await commitBankingImport(detail, ids, reviewed, userId, owner, controller.signal)
      if (!controller.signal.aborted) succeeded(result, ids.length)
    } catch (cause) {
      if (controller.signal.aborted) return
      if (cause instanceof BankingApiError && [409, 410, 422].includes(cause.status)) {
        setUncertain(null)
        // A 409 alone does not prove a stale preview or a concurrent write.
        const canReload =
          cause.status !== 409 ||
          ["preview_stale", "commit_conflict", "transaction_not_importable"].includes(cause.code)
        setCommitRecovery(canReload ? "reload" : "stop")
        setSelected([])
        setError(bankingError(cause))
      } else {
        setError(
          `${bankingError(cause)} Die Übernahme ist nicht bestätigt. Prüfe zuerst den gespeicherten Stand. Es wird nicht automatisch erneut importiert.`,
        )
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
      setDiscardOpen(false)
      toast.add({ title: "Vorschau verworfen", type: "success", timeout: 4000 })
      onDiscarded?.()
    } catch (cause) {
      if (controller.signal.aborted) return
      const known = cause instanceof BankingApiError && [404, 409, 422].includes(cause.status)
      if (known) setError(bankingError(cause), "discard-rejected")
      else
        setError(
          `${bankingError(cause)} Ob die Vorschau verworfen ist, ist nicht bestätigt. Lade die Vorschau neu, um den gespeicherten Stand zu sehen.`,
          "discard-unknown",
        )
      setDiscardOpen(false)
    } finally {
      if (!controller.signal.aborted) {
        setBusy(false)
        setDiscarding(false)
      }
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
        setError(
          "Der gespeicherte Stand bestätigt diese Übernahme nicht vollständig. Ein laufender Schreibvorgang kann noch abschließen. Bitte den Stand erneut prüfen; nicht erneut importieren.",
        )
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
    ...Array.from(new Map(detail?.items.map((row) => [row.bank_account_id, row.account_name]) ?? []).entries()).map(
      ([value, label]) => ({ value, label }),
    ),
  ]
  const selectable =
    !detail?.archived &&
    detail?.status === "preview" &&
    !busy &&
    !uncertain &&
    !commitRecovery &&
    !restoring &&
    errorSource !== "discard-unknown"
  const canCommit = selectable && selected.length > 0
  const fresh = rows.filter((row) => eligible(row) && row.status === "new")
  const review = rows.filter((row) => eligible(row) && row.status === "review")
  const present = rows.filter((row) => row.status === "duplicate" || row.status === "imported")
  const other = rows.filter(
    (row) => !eligible(row) && row.status !== "duplicate" && row.status !== "imported" && row.status !== "removed",
  )
  const comparisonKey = (row: ImportItem) => JSON.stringify([row.bank_account_id, row.booking_date, row.amount_eur, row.currency])
  const comparisons = new Map<string, ImportItem | null>()
  if (review.length) {
    for (const item of detail?.items ?? []) {
      if (item.status !== "duplicate" && item.status !== "imported") continue
      const key = comparisonKey(item)
      comparisons.set(key, comparisons.has(key) ? null : item)
    }
  }
  const hidden = selected.length - rows.filter((row) => chosen.has(row.id)).length
  let income = 0n,
    expense = 0n
  for (const row of detail?.items ?? []) {
    if (!chosen.has(row.id)) continue
    const [whole, fraction = ""] = row.amount_eur.replace(/^-/, "").split(".")
    const amount = BigInt(whole + fraction.padEnd(4, "0"))
    if (row.amount_eur.startsWith("-")) expense += amount
    else income += amount
  }
  function select(items: ImportItem[], checked: boolean) {
    const next = new Set(selected)
    for (const item of items) {
      if (checked) {
        next.add(item.id)
        deselected.current.delete(item.id)
      } else {
        next.delete(item.id)
        deselected.current.add(item.id)
      }
    }
    setSelected([...next])
  }
  function toggle(row: ImportItem, shift: boolean) {
    if (!selectable || !eligible(row)) return
    const start = fresh.findIndex((item) => item.id === anchor.current)
    const end = fresh.indexOf(row)
    select(
      shift && start >= 0 && end >= 0 ? fresh.slice(Math.min(start, end), Math.max(start, end) + 1) : [row],
      !chosen.has(row.id),
    )
    anchor.current = row.status === "new" ? row.id : null
  }
  function renderRow(row: ImportItem) {
    const checked = chosen.has(row.id)
    const active = eligible(row) && !committedOrClosed
    const match = row.status === "review" && comparisons.get(comparisonKey(row))
    const body = (
      <>
        {active && (
          <span
            aria-hidden
            className={cn(
              "grid size-5 shrink-0 place-items-center rounded border",
              checked && "border-primary bg-primary text-primary-foreground",
            )}
          >
            {checked ? "✓" : ""}
          </span>
        )}
        <span className="flex min-w-0 flex-1 flex-col gap-1 [overflow-wrap:anywhere]">
          <span className="flex flex-wrap justify-between gap-x-3 font-medium">
            <span>{row.counterparty_name || "Ohne Gegenpartei"}</span>
            <span className={cn("tabular-nums", row.amount_eur.startsWith("-") && "text-destructive")}>
              {formatImportAmount(row.amount_eur, row.currency)}
            </span>
          </span>
          <span>{maskCardNumbers(row.purpose) || "Kein Verwendungszweck"}</span>
          <span className="text-xs text-muted-foreground">
            {formatBankDate(row.booking_date)} · {row.account_name}
            {row.value_date && row.value_date !== row.booking_date && " · Wert " + formatBankDate(row.value_date)}
            {row.counterparty_iban && " · " + row.counterparty_iban}
          </span>
          {row.review_reason && <span className="text-xs">{formatReviewReason(row.review_reason)}</span>}
          {match && (
            <span className="text-xs text-muted-foreground">
              Gleicher Betrag am selben Tag · {match.counterparty_name} · {maskCardNumbers(match.purpose)}
            </span>
          )}
        </span>
      </>
    )
    const style =
      "flex w-full items-start gap-3 rounded-lg border p-3 text-left text-sm [content-visibility:auto] [contain-intrinsic-size:auto_6rem]"
    return active ? (
      <button
        key={row.id}
        type="button"
        role="checkbox"
        aria-label={`Umsatz auswählen: ${row.counterparty_name || row.purpose || row.id}`}
        aria-checked={checked}
        disabled={!selectable}
        onClick={(event) => toggle(row, event.shiftKey)}
        className={cn(
          style,
          "cursor-pointer select-none hover:bg-muted focus-visible:ring-2 disabled:cursor-default",
          checked && "bg-muted/50",
        )}
      >
        {body}
      </button>
    ) : (
      <div key={row.id} className={style}>
        {body}
        <Badge variant="outline">{importStatusLabels[row.status]}</Badge>
        {row.booking_id && onOpenTransaction && (
          <Button variant="link" disabled={busy} onClick={() => onOpenTransaction(row.booking_id!)}>
            Öffnen
          </Button>
        )}
      </div>
    )
  }
  const committedOrClosed = !!detail && (detail.archived || detail.status !== "preview")
  const canDiscard =
    !!detail &&
    !committedOrClosed &&
    !busy &&
    !uncertain &&
    !commitRecovery &&
    !restoring &&
    errorSource !== "discard-unknown"
  // An open preview without a single importable row has nothing to commit.
  const nothingNew =
    !!detail &&
    !committedOrClosed &&
    !detail.items.some((row) => ["new", "review"].includes(row.status) && row.currency === "EUR" && !row.booking_id)
  const countLabel = (count: number) => (count === 1 ? "1 Umsatz" : `${count} Umsätze`)

  return (
    <Drawer
      open
      swipeDirection="right"
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <DrawerContent
        className="h-dvh w-full max-w-full sm:w-[min(60rem,calc(100vw-3rem))] motion-reduce:transition-none"
        finalFocus={() => {
          const target = typeof opener === "function" ? opener() : opener
          return target?.isConnected ? target : true
        }}
      >
        <DrawerHeader className="gap-1 p-4 sm:p-6">
          <DrawerTitle id="bank-import-detail-title" tabIndex={-1} className="break-words outline-none">
            {detail?.archived
              ? "Zurückgenommener Import"
              : detail?.status === "discarded"
                ? "Verworfene Vorschau"
                : committedOrClosed
                  ? "Bankimport"
                  : "Importvorschau"}
            {detail ? `: ${detail.connection_name}` : ""}
          </DrawerTitle>
          <DrawerDescription>
            {detail && `${formatBankDate(detail.from)} bis ${formatBankDate(detail.to)}. `}
            Der Import ordnet keine Beträge zu, bucht nichts ins Journal und bezahlt keine Rechnung.
          </DrawerDescription>
        </DrawerHeader>
        <Separator />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-4 sm:p-6" aria-busy={busy}>
          {detail?.archived && (
            <Alert role="status">
              <AlertTitle>Zurückgenommen, Original erhalten</AlertTitle>
              <AlertDescription>
                Die Importzeilen bleiben schreibgeschützt gespeichert. Einzelne Umsätze kannst du unten wieder
                aufnehmen, wenn die API das anbietet. Gelöste Entwürfe werden dabei nicht erneut zugeordnet.
              </AlertDescription>
            </Alert>
          )}
          <RemovalRecovery
            resource="banking/bookings"
            owner={owner}
            onRemoved={() => {
              reload()
              onRestored?.()
            }}
            finalFocus={() => document.getElementById("bank-import-detail-title")}
          />
          {detail?.items
            .filter((item) => item.status === "removed" && item.recovery)
            .map((item) => (
              <Item key={item.id} variant="outline" size="sm">
                <ItemContent className="min-w-0">
                  <ItemTitle className="break-words">{item.counterparty_name || "Ohne Gegenpartei"}</ItemTitle>
                  <ItemDescription className="tabular-nums">
                    {formatBankDate(item.booking_date)}, {formatImportAmount(item.amount_eur, item.currency)}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <RemovalAction
                    resource="banking/bookings"
                    owner={owner}
                    record={{ id: item.recovery!.booking_id, recovery: item.recovery }}
                    label="Zurückgenommener Umsatz"
                    description="Der ursprüngliche Umsatz kommt mit derselben ID zurück in die aktive Liste. Originalnachweis und Importidentität bleiben erhalten. Es entsteht kein Duplikat, kein gelöster Entwurf wird erneut zugeordnet und nichts festgeschrieben."
                    disabled={busy || !!uncertain || !!selected.length}
                    onRemoved={() => {
                      reload()
                      onRestored?.()
                    }}
                    finalFocus={() => document.getElementById("bank-import-detail-title")}
                  />
                </ItemActions>
              </Item>
            ))}
          {error && (
            <Alert variant="destructive">
              <AlertTitle>
                {uncertain
                  ? "Übernahme nicht bestätigt"
                  : errorSource === "discard-unknown"
                    ? "Verwerfen nicht bestätigt"
                    : errorSource === "discard-rejected"
                      ? "Vorschau nicht verworfen"
                      : "Import konnte nicht verarbeitet werden"}
              </AlertTitle>
              <AlertDescription>
                <p>{error}</p>
                {commitRecovery !== "stop" && (
                  <Button
                    variant="outline"
                    className="h-auto w-fit whitespace-normal"
                    disabled={busy}
                    onClick={uncertain ? checkSaved : reload}
                  >
                    <RefreshCwIcon data-icon="inline-start" />
                    {uncertain ? "Gespeicherten Stand prüfen" : "Vorschau neu laden"}
                  </Button>
                )}
              </AlertDescription>
            </Alert>
          )}
          {uncertain && !error && (
            <Alert role="status">
              <AlertTitle>Übernahme wird gespeichert und geprüft</AlertTitle>
              <AlertDescription>
                Schließen beendet nur die Anzeige. Eine gesendete Übernahme kann trotzdem abschließen. Prüfe ihren Stand
                später unter Importe.
              </AlertDescription>
            </Alert>
          )}
          {!detail && busy && (
            <div role="status" className="flex flex-col gap-3">
              <span className="sr-only">Importvorschau wird geladen</span>
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-48 w-full" />
            </div>
          )}
          {detail && (
            <>
              {nothingNew && (
                <Alert role="status">
                  <AlertTitle>Nichts Neues</AlertTitle>
                  <AlertDescription>Alle Umsätze sind schon vorhanden oder nicht übernehmbar.</AlertDescription>
                </Alert>
              )}
              {detail.status !== "preview" && (
                <Alert role="status">
                  <AlertTitle>
                    {detail.status === "committed"
                      ? "Import abgeschlossen"
                      : detail.status === "discarded"
                        ? "Vorschau verworfen"
                        : "Import fehlgeschlagen"}
                  </AlertTitle>
                  <AlertDescription>
                    {detail.status === "committed"
                      ? "Die ausgewählten Umsätze sind übernommen. Das bestätigt keine Journalbuchung. Aus diesem Import ist keine weitere Übernahme möglich."
                      : detail.status === "discarded"
                        ? "Aus diesem Abruf wird nichts mehr übernommen. Bankoriginal und Zeilen bleiben gespeichert. Für neue Umsätze startest du einen neuen Abruf."
                        : "Dieser Import kann nicht übernommen werden. Starte bei Bedarf einen neuen Bankabruf."}
                  </AlertDescription>
                </Alert>
              )}
              {!nothingNew && (
                <FieldGroup className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <Field className="col-span-2">
                    <FieldLabel htmlFor="import-search">Suchen</FieldLabel>
                    <Input
                      id="import-search"
                      placeholder="Name, Verwendungszweck, Betrag"
                      value={filters.query}
                      onChange={(event) => onFiltersChange({ ...filters, query: event.target.value })}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="import-from">Von</FieldLabel>
                    <Input
                      type="date"
                      id="import-from"
                      value={filters.from ?? ""}
                      onChange={(event) => onFiltersChange({ ...filters, from: event.target.value })}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="import-to">Bis</FieldLabel>
                    <Input
                      type="date"
                      id="import-to"
                      value={filters.to ?? ""}
                      onChange={(event) => onFiltersChange({ ...filters, to: event.target.value })}
                    />
                  </Field>
                  {accountOptions.length > 2 && (
                    <Field className="col-span-2">
                      <FieldLabel htmlFor="import-account">Konto</FieldLabel>
                      <Select
                        items={accountOptions}
                        value={filters.accountId}
                        onValueChange={(value) => onFiltersChange({ ...filters, accountId: value ?? "all" })}
                      >
                        <SelectTrigger id="import-account">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectGroup>
                            {accountOptions.map((option) => (
                              <SelectItem key={option.value} value={option.value}>
                                {option.label}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                    </Field>
                  )}
                  <div className="col-span-2 flex items-end gap-1">
                    {[
                      ["all", "Beide"],
                      ["in", "Eingang"],
                      ["out", "Ausgang"],
                    ].map(([value, label]) => (
                      <Button
                        key={value}
                        aria-pressed={(filters.direction ?? "all") === value}
                        variant={(filters.direction ?? "all") === value ? "secondary" : "ghost"}
                        onClick={() => onFiltersChange({ ...filters, direction: value })}
                      >
                        {label}
                      </Button>
                    ))}
                  </div>
                </FieldGroup>
              )}
              {!rows.length && !nothingNew && <p>Keine Treffer. Passe die Filter an.</p>}
              {!!fresh.length && (
                <section className="grid gap-2">
                  <div className="flex items-center gap-2">
                    <h3 className="mr-auto font-medium">Neu · {fresh.length}</h3>
                    {!committedOrClosed && (
                      <>
                        <Button disabled={!selectable} variant="outline" onClick={() => select(fresh, true)}>
                          Alle
                        </Button>
                        <Button disabled={!selectable} variant="outline" onClick={() => select(fresh, false)}>
                          Keine
                        </Button>
                      </>
                    )}
                  </div>
                  {fresh.map(renderRow)}
                </section>
              )}
              {!!review.length && (
                <section className="grid gap-2">
                  <h3 className="font-medium">Bitte prüfen · {review.length}</h3>
                  {!committedOrClosed && (
                    <p className="text-sm text-muted-foreground">
                      Mit der Auswahl bestätigst du, dass der Umsatz zusätzlich erfasst werden soll.
                    </p>
                  )}
                  {review.map(renderRow)}
                </section>
              )}
              {!!present.length && (
                <details onToggle={event => setShowPresent(event.currentTarget.open)}>
                  <summary className="cursor-pointer py-2 text-sm text-muted-foreground">
                    {present.length} schon vorhanden
                  </summary>
                  <div className="grid gap-2">{showPresent && present.map(renderRow)}</div>
                </details>
              )}
              {other.map(renderRow)}
            </>
          )}
        </div>
        <Separator />
        <DrawerFooter className="flex-row flex-wrap items-center justify-end gap-2 p-4 sm:px-6">
          {busy && (
            <span role="status" className="mr-auto flex items-center gap-2 text-sm">
              <Spinner />
              {uncertain ? "Übernahme wird geprüft" : discarding ? "Vorschau wird verworfen" : "Bitte warten"}
            </span>
          )}
          {!committedOrClosed && !nothingNew && (
            <div className="mr-auto flex flex-wrap gap-x-4 gap-y-1 text-sm tabular-nums" aria-live="polite">
              <strong>
                {selected.length} ausgewählt{hidden > 0 && ` (${hidden} ausgeblendet)`}
              </strong>
              <span>Eingang {sumLabel(income)}</span>
              <span>Ausgang {sumLabel(expense)}</span>
            </div>
          )}
          <Button variant={nothingNew ? "default" : "outline"} onClick={close}>
            Schließen
          </Button>
          {detail && !committedOrClosed && (
            <AlertDialog
              open={discardOpen}
              onOpenChange={(open, eventDetails) => {
                if (!open && discarding) {
                  eventDetails.cancel()
                  return
                }
                setDiscardOpen(open)
              }}
            >
              <AlertDialogTrigger
                render={<Button variant="ghost" disabled={!canDiscard} className="h-auto min-h-8 whitespace-normal" />}
              >
                Vorschau verwerfen
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Vorschau verwerfen?</AlertDialogTitle>
                  <AlertDialogDescription>
                    {nothingNew
                      ? "Die Vorschau enthält nichts Neues. "
                      : "Die offenen Umsätze daraus werden dann nicht übernommen. "}
                    Bankoriginal und Vorschauzeilen bleiben gespeichert, gelöscht wird nichts. Für neue Umsätze startest
                    du später einen neuen Abruf.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel disabled={discarding}>Abbrechen</AlertDialogCancel>
                  <AlertDialogAction disabled={!canDiscard} className="h-auto whitespace-normal" onClick={discard}>
                    {discarding ? <Spinner aria-hidden /> : null}Vorschau verwerfen
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
          {!committedOrClosed && !nothingNew && (
            <Button disabled={!canCommit} onClick={() => void commit()}>
              {countLabel(selected.length)} übernehmen
            </Button>
          )}
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  )
}
