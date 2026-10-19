"use client"

import { useEffect, useRef, useState } from "react"
import { CheckIcon, CircleAlertIcon, CircleHelpIcon } from "lucide-react"
import { authClient } from "@/lib/auth-client"
import { InvoiceApiError, invoiceError } from "@/lib/invoice-api"
import { formatDate, formatMinor } from "@/lib/format"
import {
  batchFinalizeTaxSupplements, batchSendTaxSupplements, loadOpenTaxSupplements, taxSupplementBatchMessage,
  taxSupplementFieldIssues, type OpenTaxSupplement, type OpenTaxSupplements, type TaxSupplementBatchResult,
  type TaxSupplementKind,
} from "@/lib/tax-supplements"
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Drawer, DrawerContent, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Separator } from "@/components/ui/separator"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"

type Row = { phase: "idle" | "running" | "ok" | "error" | "unclear"; message?: string }
type Step = "issue" | "send"
const ISSUE: OpenTaxSupplement["state"][] = ["needs_supplement", "draft_open"]
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`
const defaultReason = (kind: TaxSupplementKind) =>
  `Die ${kind === "tax_number" ? "Steuernummer" : "USt-IdNr."} wurde erst nach Ausstellung der Rechnung erteilt. Ergänzung nach §\u00a031 Abs.\u00a05 UStDV.`

function messageOf(cause: unknown): string {
  if (cause instanceof InvoiceApiError) return taxSupplementBatchMessage(cause.code)
  return invoiceError(cause)
}

/** Hinweis über der Rechnungsliste und Sammelablauf im Drawer. Lädt eigene Daten, rendert nichts, wenn nichts offen ist. */
export function TaxSupplementBulk({ onChanged }: { onChanged?: () => void }) {
  const session = authClient.useSession()
  const role = (session.data?.user as { role?: string } | undefined)?.role
  const [data, setData] = useState<OpenTaxSupplements | null>(null)
  const [open, setOpen] = useState(false)
  const [mounted, setMounted] = useState(false)
  const opener = useRef<HTMLButtonElement | null>(null)

  function reload() {
    return loadOpenTaxSupplements().then(setData).catch(() => undefined)
  }
  useEffect(() => {
    let active = true
    loadOpenTaxSupplements().then((result) => { if (active) setData(result) }).catch(() => undefined)
    return () => { active = false }
  }, [])

  if (!data || (!data.items.length && !mounted)) return null
  const issue = data.items.filter((item) => ISSUE.includes(item.state))
  const send = data.items.filter((item) => item.state === "needs_transmission")
  const unclear = data.items.filter((item) => item.state === "transmission_unknown")
  const due = issue.map((item) => item.completion_due_date).filter((value): value is string => !!value).sort()[0]
  const canWrite = role === "owner"
  return <>
    {data.items.length > 0 && <Alert>
      <CircleAlertIcon />
      <AlertTitle>{issue.length ? `${plural(issue.length, "Rechnung braucht", "Rechnungen brauchen")} eine Steuerergänzung`
        : send.length ? `${plural(send.length, "Steuerergänzung ist", "Steuerergänzungen sind")} noch nicht versendet`
          : `Versand von ${plural(unclear.length, "Steuerergänzung", "Steuerergänzungen")} unklar`}</AlertTitle>
      <AlertDescription>
        {issue.length ? `Sie gingen ohne Steuernummer raus. Ergänze sie${due ? ` bis ${formatDate(due)}` : ""} und sende die Ergänzung an deine Kunden.`
          : send.length ? "Deine Kunden haben die Ergänzung noch nicht bekommen."
            : "Ob die E-Mail rausging, ist unklar. Prüfe den Versandstand in der Rechnung."}
        {!canWrite && " Nur der Inhaber kann das erledigen."}
      </AlertDescription>
      {canWrite && (issue.length > 0 || send.length > 0) && <AlertAction>
        <Button size="sm" onClick={(event) => { opener.current = event.currentTarget; setMounted(true); setOpen(true) }}>
          {issue.length ? "Ergänzen" : "Senden"}
        </Button>
      </AlertAction>}
    </Alert>}
    {mounted && <BulkDrawer open={open} data={data} opener={opener} onOpenChange={setOpen}
      onClosed={() => { setMounted(false); void reload() }} onChanged={() => { void reload(); onChanged?.() }} />}
  </>
}

function BulkDrawer({ open, data, opener, onOpenChange, onClosed, onChanged }: {
  open: boolean
  data: OpenTaxSupplements
  opener: React.RefObject<HTMLButtonElement | null>
  onOpenChange: (open: boolean) => void
  onClosed: () => void
  onChanged: () => void
}) {
  // The list stays as opened; results come from the confirmed batch responses.
  const [items] = useState(() => data.items.filter((item) => item.state !== "transmission_unknown"))
  const initialKind: TaxSupplementKind = data.profile.tax_number || !data.profile.vat_id ? "tax_number" : "vat_id"
  const [kind, setKind] = useState<TaxSupplementKind>(initialKind)
  const [value, setValue] = useState((initialKind === "tax_number" ? data.profile.tax_number : data.profile.vat_id) ?? "")
  const [reason, setReason] = useState<string | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [showIssues, setShowIssues] = useState(false)
  const [rows, setRows] = useState<Record<string, Row>>({})
  const [issued, setIssued] = useState<Set<string>>(() => new Set(items.filter((item) => !ISSUE.includes(item.state)).map((item) => item.invoice_id)))
  const [recipients, setRecipients] = useState<Record<string, string | null>>(() => Object.fromEntries(items.map((item) => [item.invoice_id, item.recipient])))
  const [sent, setSent] = useState<Set<string>>(() => new Set())
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<Step | null>(null)
  const [discard, setDiscard] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // One key per confirmed content. The server derives the per-invoice keys from it.
  const issueKey = useRef<string>(crypto.randomUUID())
  const sendKey = useRef<string>(crypto.randomUUID())
  // Content the issue key was first used with; changed content needs a new key.
  const issueKeyFields = useRef<string | null>(null)
  // Blocks a second run before the busy state has rendered (double click).
  const running = useRef(false)
  const shownReason = reason ?? defaultReason(kind)
  const fields = { kind, value, reason: shownReason, number_assignment_confirmed: confirmed }
  const issues = taxSupplementFieldIssues(fields)
  const toIssue = items.filter((item) => !issued.has(item.invoice_id))
  const toSend = items.filter((item) => issued.has(item.invoice_id) && !sent.has(item.invoice_id) && recipients[item.invoice_id])
  const started = Object.keys(rows).length > 0
  const dirty = !started && (kind !== initialKind || value !== ((initialKind === "tax_number" ? data.profile.tax_number : data.profile.vat_id) ?? "") || reason !== null || confirmed)
  // Failed rows do not block sending the others; they can be retried with the same key.
  const failedIssue = toIssue.filter((item) => rows[item.invoice_id]?.phase === "error")
  const step: Step | "done" = toIssue.length > failedIssue.length ? "issue" : toSend.length ? "send" : "done"
  // Nothing issued in this list yet: number and reason stay visible and editable.
  const noneIssued = !items.some((item) => ISSUE.includes(item.state) && issued.has(item.invoice_id))
  const issueUnclear = toIssue.some((item) => rows[item.invoice_id]?.phase === "unclear")
  const showFields = step === "issue" || (failedIssue.length > 0 && noneIssued)
  // After an unclear result the retry must send the same content.
  const fieldsLocked = busy || !noneIssued || issueUnclear

  useEffect(() => {
    if (!busy) return
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault() }
    window.addEventListener("beforeunload", guard)
    return () => window.removeEventListener("beforeunload", guard)
  }, [busy])

  function close() {
    if (busy) return
    if (dirty) { setDiscard(true); return }
    onOpenChange(false)
  }
  function changeKind(next: TaxSupplementKind) {
    setKind(next)
    setValue((next === "tax_number" ? data.profile.tax_number : data.profile.vat_id) ?? "")
  }
  function apply(results: TaxSupplementBatchResult[], target: Step) {
    setRows((current) => {
      const next = { ...current }
      for (const result of results) {
        const done = result.outcome === "ok" || result.outcome === "already_done"
        next[result.invoice_id] = done ? { phase: "ok" }
          : { phase: result.outcome === "unclear" ? "unclear" : "error", message: taxSupplementBatchMessage(result.error) }
      }
      return next
    })
    if (target === "issue") setIssued((current) => new Set([...current, ...results.filter((r) => r.outcome === "ok" || r.outcome === "already_done").map((r) => r.invoice_id)]))
    else setSent((current) => new Set([...current, ...results.filter((r) => r.outcome === "ok" || r.outcome === "already_done" || r.outcome === "unclear").map((r) => r.invoice_id)]))
    setRecipients((current) => ({ ...current, ...Object.fromEntries(results.filter((r) => r.to).map((r) => [r.invoice_id, r.to])) }))
  }
  async function run(target: Step) {
    if (busy || running.current) return
    const queue = target === "issue" ? toIssue : toSend
    if (!queue.length) return
    if (target === "issue") {
      const content = JSON.stringify(fields)
      // Only clear rejections so far: nothing was written, so new content gets a new key.
      if (issueKeyFields.current !== null && issueKeyFields.current !== content && noneIssued && !issueUnclear)
        issueKey.current = crypto.randomUUID()
      issueKeyFields.current = content
    }
    running.current = true
    setBusy(true)
    setError(null)
    let changed = false, failed = 0
    // One request per invoice with the same batch key: visible progress, same replay protection.
    for (const item of queue) {
      setRows((current) => ({ ...current, [item.invoice_id]: { phase: "running" } }))
      try {
        const results = target === "issue"
          ? await batchFinalizeTaxSupplements(issueKey.current, [item.invoice_id], { ...fields, number_assignment_confirmed: true })
          : await batchSendTaxSupplements(sendKey.current, [item.invoice_id])
        apply(results, target)
        changed = true
        if (results.some((result) => result.outcome === "error" || result.outcome === "unclear")) failed += 1
      } catch (cause) {
        failed += 1
        const known = cause instanceof InvoiceApiError && cause.status >= 400 && cause.status < 500
        setRows((current) => ({ ...current, [item.invoice_id]: { phase: known ? "error" : "unclear",
          message: known ? messageOf(cause) : `${messageOf(cause)} Versuch es noch einmal, es entsteht kein zweiter Beleg.` } }))
        if (known && (cause.code === "owner_only" || cause.code === "insufficient_scope" || cause.code === "invalid_tax_supplement")) {
          setError(messageOf(cause))
          break
        }
      }
    }
    running.current = false
    setBusy(false)
    setConfirm(null)
    if (changed) onChanged()
    if (!failed) toast.add({ title: target === "issue" ? "Ergänzungen ausgestellt" : "Ergänzungen versendet",
      description: target === "issue" ? "Noch nicht versendet." : undefined, type: "success", timeout: 5000 })
  }

  return <Drawer open={open} swipeDirection="right"
    onOpenChange={(next, details) => { if (!next) { details.cancel(); close() } }}
    onOpenChangeComplete={(next) => { if (!next) onClosed() }}>
    <DrawerContent finalFocus={() => opener.current?.isConnected ? opener.current : document.querySelector<HTMLElement>("h1") ?? document.body}
      className="h-dvh w-full max-w-full sm:w-[min(40rem,calc(100vw-3rem))] motion-reduce:transition-none">
      <DrawerHeader className="p-4 sm:p-6">
        <DrawerTitle className="text-lg">Steuerergänzung</DrawerTitle>
        <DrawerDescription className="sr-only">Ergänzungsbelege für Rechnungen ohne Steuernummer ausstellen und versenden.</DrawerDescription>
      </DrawerHeader>
      <Separator />
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-4 sm:p-6">
        <p className="text-sm text-muted-foreground">Je Rechnung entsteht ein eigener Ergänzungsbeleg. Rechnung und Beträge bleiben unverändert.</p>
        {error && <Alert variant="destructive"><AlertTitle>Nicht ausgeführt</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
        <section aria-label="Rechnungen" className="flex min-w-0 flex-col">
          <h3 className="pb-2 text-sm font-medium">{plural(items.length, "Rechnung", "Rechnungen")}</h3>
          <ul className="flex min-w-0 flex-col divide-y rounded-lg border">
            {items.map((item) => <BulkRow key={item.invoice_id} item={item} row={rows[item.invoice_id]}
              issued={issued.has(item.invoice_id)} sent={sent.has(item.invoice_id)} recipient={recipients[item.invoice_id]} step={step} />)}
          </ul>
        </section>
        {showFields && <FieldSet disabled={fieldsLocked}>
          <FieldLegend>Nummer für alle Ergänzungen</FieldLegend>
          <FieldGroup>
            <RadioGroup value={kind} onValueChange={(next) => { if (next === "tax_number" || next === "vat_id") changeKind(next) }} disabled={fieldsLocked} className="flex flex-wrap gap-4">
              <Field orientation="horizontal" className="w-auto"><RadioGroupItem id="bulk-kind-tax" value="tax_number" /><FieldLabel htmlFor="bulk-kind-tax">Steuernummer</FieldLabel></Field>
              <Field orientation="horizontal" className="w-auto"><RadioGroupItem id="bulk-kind-vat" value="vat_id" /><FieldLabel htmlFor="bulk-kind-vat">USt-IdNr.</FieldLabel></Field>
            </RadioGroup>
            <Field data-invalid={showIssues && issues.some((issue) => issue.path === "value")}>
              <FieldLabel htmlFor="bulk-value">{kind === "tax_number" ? "Steuernummer" : "USt-IdNr."}</FieldLabel>
              <Input id="bulk-value" value={value} autoComplete="off" spellCheck={false} disabled={fieldsLocked}
                aria-invalid={showIssues && issues.some((issue) => issue.path === "value")} onChange={(event) => setValue(event.target.value)} />
              <FieldDescription>{(kind === "tax_number" ? data.profile.tax_number : data.profile.vat_id) ? "Aus dem Firmenprofil." : kind === "tax_number" ? "Steuernummer deines Unternehmens, nicht die private Steuer-ID." : "DE und neun Ziffern."}</FieldDescription>
              {showIssues && <FieldError errors={issues.filter((issue) => issue.path === "value")} />}
            </Field>
            <Field data-invalid={showIssues && issues.some((issue) => issue.path === "reason")}>
              <FieldLabel htmlFor="bulk-reason">Begründung</FieldLabel>
              <Textarea id="bulk-reason" rows={3} maxLength={2000} value={shownReason} disabled={fieldsLocked}
                aria-invalid={showIssues && issues.some((issue) => issue.path === "reason")} onChange={(event) => setReason(event.target.value)} />
              <FieldDescription>Steht auf jedem Ergänzungsbeleg.</FieldDescription>
              {showIssues && <FieldError errors={issues.filter((issue) => issue.path === "reason")} />}
            </Field>
            <Field orientation="horizontal" data-invalid={showIssues && !confirmed}>
              <Checkbox id="bulk-confirmed" checked={confirmed} disabled={fieldsLocked} onCheckedChange={(next) => setConfirmed(next === true)} />
              <FieldContent>
                <FieldLabel htmlFor="bulk-confirmed">Die Nummer ist erteilt und gehört zu meinem Unternehmen.</FieldLabel>
                <FieldDescription>Gilt für alle {plural(items.length, "Rechnung", "Rechnungen")} dieser Liste. Eine beantragte Nummer reicht nicht.</FieldDescription>
              </FieldContent>
            </Field>
          </FieldGroup>
        </FieldSet>}
        {step === "send" && <p className="text-sm text-muted-foreground">Jeder Kunde bekommt seine Rechnung und den Ergänzungsbeleg als PDF an die Adresse aus der Rechnung.</p>}
        {step === "done" && started && !showFields && <p role="status" className="text-sm">Fertig. Offene Punkte stehen oben in der Liste.</p>}
      </div>
      <DrawerFooter className="flex-row flex-wrap justify-end gap-2 border-t p-4 sm:px-6">
        <Button variant="outline" disabled={busy} onClick={close}>{!started ? "Abbrechen" : step === "send" ? "Später senden" : "Schließen"}</Button>
        {step !== "issue" && failedIssue.length > 0 && <Button variant="outline" disabled={busy} className="h-auto min-h-8 whitespace-normal" onClick={() => {
          setShowIssues(true)
          if (issues.length || !confirmed) return
          setConfirm("issue")
        }}>Erneut versuchen</Button>}
        {step === "issue" && <Button disabled={busy} className="h-auto min-h-8 whitespace-normal" onClick={() => {
          setShowIssues(true)
          if (issues.length || !confirmed) return
          setConfirm("issue")
        }}>{busy ? <Spinner data-icon="inline-start" /> : null}{`${plural(toIssue.length, "Ergänzung", "Ergänzungen")} ausstellen`}</Button>}
        {step === "send" && <Button disabled={busy} className="h-auto min-h-8 whitespace-normal" onClick={() => setConfirm("send")}>
          {busy ? <Spinner data-icon="inline-start" /> : null}{`${plural(toSend.length, "Ergänzung", "Ergänzungen")} senden`}</Button>}
      </DrawerFooter>
      <AlertDialog open={confirm !== null} onOpenChange={(next) => { if (!next && !busy) setConfirm(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm === "send" ? `An ${toSend.length} Kunden senden?` : `${plural(toIssue.length, "Ergänzung", "Ergänzungen")} ausstellen?`}</AlertDialogTitle>
            <AlertDialogDescription>{confirm === "send"
              ? "Jede E-Mail enthält die Rechnung und den Ergänzungsbeleg."
              : `${kind === "tax_number" ? "Steuernummer" : "USt-IdNr."} ${value}. Danach lassen sich die Belege nicht mehr ändern. Versendet wird erst im nächsten Schritt.`}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Zurück</AlertDialogCancel>
            <AlertDialogAction disabled={busy} className="h-auto min-h-8 whitespace-normal" onClick={(event) => { event.preventDefault(); if (confirm) void run(confirm) }}>
              {busy ? <Spinner data-icon="inline-start" /> : null}{confirm === "send" ? "Senden" : "Ausstellen"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={discard} onOpenChange={setDiscard}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>Änderungen verwerfen?</AlertDialogTitle>
            <AlertDialogDescription>Es wurde noch nichts ausgestellt.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>Zurück</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => { setDiscard(false); onOpenChange(false) }}>Verwerfen</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </DrawerContent>
  </Drawer>
}

function BulkRow({ item, row, issued, sent, recipient, step }: {
  item: OpenTaxSupplement
  row: Row | undefined
  issued: boolean
  sent: boolean
  recipient: string | null | undefined
  step: Step | "done"
}) {
  const status = row?.phase === "running" ? <span className="flex items-center gap-1.5"><Spinner />{step === "send" ? "Wird gesendet" : "Wird ausgestellt"}</span>
    : row?.phase === "error" ? <span className="flex items-start gap-1.5 text-destructive"><CircleAlertIcon className="mt-0.5 size-4 shrink-0" />{row.message}</span>
      : row?.phase === "unclear" ? <span className="flex items-start gap-1.5"><CircleHelpIcon className="mt-0.5 size-4 shrink-0" />{row.message}</span>
        : sent ? <span className="flex items-center gap-1.5"><CheckIcon className="size-4" />Versendet</span>
          : issued ? <span className="flex items-center gap-1.5"><CheckIcon className="size-4" />Ausgestellt, noch nicht versendet</span>
            : item.state === "draft_open" ? <span className="text-muted-foreground">Entwurf vorhanden</span> : null
  return <li className="flex min-w-0 flex-col gap-1.5 p-3 text-sm">
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-x-3">
      <span className="font-medium">{item.number}</span>
      <span className="text-right tabular-nums">{formatMinor(item.gross_total)}</span>
      <span className="truncate text-muted-foreground">{item.customer ?? "Ohne Namen"}</span>
      <span className="text-right text-muted-foreground">{formatDate(item.issue_date)}</span>
    </div>
    {issued && <p className="break-words text-muted-foreground">{recipient ? `An ${recipient}` : "Keine E-Mail hinterlegt. Aus der Rechnung an eine andere Adresse senden."}</p>}
    {status && <div role="status" aria-live="polite">{status}</div>}
  </li>
}
