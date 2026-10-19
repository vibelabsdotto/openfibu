"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { ChevronDownIcon, DownloadIcon, ExternalLinkIcon } from "lucide-react"
import { authClient } from "@/lib/auth-client"
import { currentInvoiceOwner, InvoiceApiError, invoiceError, type InvoiceOwner } from "@/lib/invoice-api"
import { type Invoice } from "@/lib/invoices"
import { formatDate, formatDateTime } from "@/lib/format"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Drawer, DrawerContent, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
import {
  checkTaxSupplementDraft, clearPendingTaxSupplementCommand, downloadTaxSupplementPdf,
  newTaxSupplementCommand, persistTaxSupplementCommand, previewTaxSupplementDraft,
  readPendingTaxSupplementCommand, readTaxSupplementState, recoverTaxSupplementCommand,
  submitTaxSupplementCommand, taxSupplementFieldIssues,
  type TaxSupplementCheck, type TaxSupplementCommand, type TaxSupplementDraft,
  type TaxSupplementFields, type TaxSupplementFinal, type TaxSupplementPending,
} from "@/lib/tax-supplements"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"
import { InvoiceSelect } from "./invoice-fields"
import type { EditorGuard } from "./invoice-editor"
import { InvoiceOptionalSection } from "./invoice-document-fields"

const deliveryLabels = {
  not_sent: "Noch nicht versendet",
  sending: "Versand läuft",
  smtp_accepted: "Versendet",
  failed: "Versand fehlgeschlagen",
  unknown: "Versandstatus unklar",
}
const completionLabels = {
  not_required: "Nicht nötig",
  needs_supplement: "Steuernummer fehlt noch",
  needs_transmission: "Ergänzung ausgestellt, noch nicht versendet",
  transmission_unknown: "Versandstatus unklar",
  provider_accepted: "Ergänzung versendet",
}
/** Values for an audit, hidden from the normal view. */
function TechnicalDetails({ rows }: { rows: Array<[string, string | null | undefined]> }) {
  const shown = rows.filter((row): row is [string, string] => !!row[1])
  if (!shown.length) return null
  return <Collapsible className="flex flex-col gap-2 text-sm">
    <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="group self-start px-0 text-muted-foreground" />}>
      Technische Angaben<ChevronDownIcon data-icon="inline-end" className="transition-transform group-data-[panel-open]:rotate-180" />
    </CollapsibleTrigger>
    <CollapsibleContent>
      <dl className="grid gap-2">
        {shown.map(([label, value]) => <div key={label} className="flex min-w-0 flex-col gap-0.5"><dt className="text-muted-foreground">{label}</dt><dd className="break-all font-mono text-xs">{value}</dd></div>)}
      </dl>
    </CollapsibleContent>
  </Collapsible>
}
function supplementError(cause: unknown): string {
  if (!(cause instanceof InvoiceApiError)) return invoiceError(cause)
  const messages: Record<string, string> = {
    tax_supplement_version_conflict: "Der Entwurf wurde inzwischen geändert. Lade die Rechnung neu.",
    tax_supplement_draft_finalized: "Diese Ergänzung ist schon ausgestellt.",
    tax_supplement_draft_exists: "Es gibt schon einen Entwurf. Öffne ihn.",
    tax_supplement_exists: "Zu dieser Rechnung gibt es schon eine ausgestellte Ergänzung.",
    tax_supplement_target_exists: "Diese Nummer steht schon auf der Rechnung und wird nicht ersetzt.",
    tax_supplement_unsupported_original: "Für dieses Rechnungsformat gibt es keine Ergänzung.",
    tax_supplement_original_corrupt: "Das gespeicherte Original ist beschädigt. Eine Ergänzung ist nicht möglich.",
    invalid_tax_supplement: "Bitte Art, Nummer und Begründung prüfen.",
    tax_supplement_number_unconfirmed: "Bestätige vor dem Ausstellen, dass die Nummer erteilt ist und zu deinem Unternehmen gehört.",
    idempotency_conflict: "Dieser Schritt wurde schon mit anderen Angaben gespeichert. Lade die Rechnung neu.",
    owner_only: "Nur der Inhaber darf Ergänzungen bearbeiten, ausstellen oder versenden.",
    tax_supplement_send_blocked: "Die Ergänzung wird gerade versendet oder ist schon versendet.",
    tax_supplement_already_sent: "Die Ergänzung ist schon versendet.",
    missing_recipient: "Bitte einen Empfänger angeben. Beim Kunden ist keine E-Mail hinterlegt.",
    invalid_recipient: "Bitte die E-Mail-Adressen prüfen.",
    recipient_not_allowed: "Diese Empfängeradresse ist nicht freigegeben.",
    email_send_failed: "Der Versand ist fehlgeschlagen. Prüfe die Empfänger und versuche es erneut.",
    email_delivery_state_unknown: "Ob die E-Mail rausging, ist unklar. Prüfe den Versandstand.",
    pdf_transition_expired: "PDF-Rechnungen dieser Art dürfen nicht mehr neu versendet werden. Die Downloads bleiben verfügbar.",
  }
  return messages[cause.code] ?? (cause.status === 409
    ? "Das geht im aktuellen Stand nicht. Lade die Rechnung neu."
    : cause.message)
}
function fieldsFromDraft(draft: TaxSupplementDraft): TaxSupplementFields {
  return { kind: draft.kind, value: draft.value, reason: draft.reason, number_assignment_confirmed: draft.number_assignment_confirmed }
}
function sameFields(left: TaxSupplementFields, right: TaxSupplementFields) {
  return left.kind === right.kind && left.value === right.value && left.reason === right.reason && left.number_assignment_confirmed === right.number_assignment_confirmed
}
function sellerNumberPresent(invoice: Invoice, kind: TaxSupplementFields["kind"]) {
  const value = invoice.seller_snapshot[kind === "tax_number" ? "tax_number" : "tax_id"]
  return value != null && (typeof value !== "string" || !!value.trim())
}
const EMAIL_RE = /^(?=.{1,254}$)[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/
const addresses = (value: string) => value.split(/[,;\s]+/).filter(Boolean)

export function TaxSupplementPanel({ invoice, owner, onGuard, onSaved }: {
  invoice: Invoice
  owner: InvoiceOwner
  onGuard: (guard: EditorGuard) => void
  onSaved: (invoice: Invoice) => void
}) {
  const session = authClient.useSession()
  const user = session.data?.user as { id?: string; tenantId?: string; role?: string; disabled?: boolean } | undefined
  const sessionId = session.data?.session?.id
  const boundOwner = useMemo(() => owner.sessionId
    ? { userId: owner.userId, tenantId: owner.tenantId, sessionId: owner.sessionId } : null,
  [owner.userId, owner.tenantId, owner.sessionId])
  const sameSession = !session.error && !user?.disabled && user?.id === owner.userId && user?.tenantId === owner.tenantId && sessionId === owner.sessionId
  const supported = invoice.invoice_format === "pdf" && !!invoice.pdf_sha256 && !invoice.xml_sha256 &&
    invoice.pdf_business_case === "domestic-standard" && invoice.pdf_recipient_consent === true
  const completion = invoice.tax_completion_status ?? (invoice.pending_tax ? "needs_supplement" : "not_required")
  const required = completion !== "not_required"
  // Shown only when a supplement is needed or already exists; the Workspace
  // decides the second case after loading.
  if (!supported || !sameSession || !boundOwner) {
    if (!required) return null
    return <SupplementSection summary={completionLabels[completion]} open>
      <PendingTaxNote invoice={invoice} completion={completion} />
      {!supported ? <Alert role="note">
        <AlertTitle>Für dieses Format nicht verfügbar</AlertTitle>
        <AlertDescription>Ergänzungen gibt es nur für PDF-Rechnungen ohne XML.</AlertDescription>
      </Alert> : <Alert variant="destructive">
        <AlertTitle>Sitzung nicht bestätigt</AlertTitle>
        <AlertDescription>Öffne die Rechnung im Konto, mit dem du angemeldet bist, erneut.</AlertDescription>
      </Alert>}
    </SupplementSection>
  }
  return <TaxSupplementWorkspace key={JSON.stringify([boundOwner, invoice.id, invoice.number, invoice.issue_date, invoice.pdf_sha256])}
    invoice={invoice} owner={boundOwner} completion={completion} canWrite={user?.role === "owner" && !invoice.archived && ["final", "sent", "partial", "paid", "overdue"].includes(invoice.status)}
    onGuard={onGuard} onSaved={onSaved} />
}

type Completion = keyof typeof completionLabels
function SupplementSection({ summary, open, children }: { summary: string; open: boolean; children: React.ReactNode }) {
  return <>
    <Separator />
    <InvoiceOptionalSection title="Steuerergänzung" summary={summary} forceOpen={open}>
      <section aria-label="Steuerergänzung" tabIndex={-1} className="flex min-w-0 flex-col gap-4 outline-none">{children}</section>
    </InvoiceOptionalSection>
  </>
}
function PendingTaxNote({ invoice, completion }: { invoice: Invoice; completion: Completion }) {
  if (!invoice.pending_tax || completion === "provider_accepted") return null
  return <Alert>
    <AlertTitle>Steuernummer bis {formatDate(invoice.pending_tax.completion_due_date)} ergänzen</AlertTitle>
    <AlertDescription>Die Rechnung ging ohne Steuernummer raus. Ergänze sie hier und sende die Ergänzung an den Kunden.</AlertDescription>
  </Alert>
}

function TaxSupplementWorkspace({ invoice, owner, completion, canWrite, onGuard, onSaved }: {
  invoice: Invoice
  owner: InvoiceOwner & { sessionId: string }
  completion: Completion
  canWrite: boolean
  onGuard: (guard: EditorGuard) => void
  onSaved: (invoice: Invoice) => void
}) {
  // Original references stay fixed for this mounted, session-bound workflow.
  const [original] = useState(invoice)
  const [emptyFields] = useState<TaxSupplementFields>(() => ({
    kind: sellerNumberPresent(invoice, "tax_number") ? "vat_id" : "tax_number",
    value: "", reason: "", number_assignment_confirmed: false,
  }))
  const [state, setState] = useState<{ drafts: TaxSupplementDraft[]; finals: TaxSupplementFinal[] } | null>(null)
  const [draft, setDraft] = useState<TaxSupplementDraft | null>(null)
  const [fields, setFields] = useState(emptyFields)
  const [editing, setEditing] = useState(false)
  const [pending, setPending] = useState<TaxSupplementPending | null>(null)
  const pendingRef = useRef<TaxSupplementPending | null>(null)
  const [storageBlocked, setStorageBlocked] = useState(false)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const [error, setError] = useState<string | null>(null)
  const [showIssues, setShowIssues] = useState(false)
  const [review, setReview] = useState<{ draftId: string; version: number; check: TaxSupplementCheck; url: string } | null>(null)
  const previewUrl = useRef<string | null>(null)
  const [finalizeOpen, setFinalizeOpen] = useState(false)
  const [sendTarget, setSendTarget] = useState<TaxSupplementFinal | null>(null)
  const [to, setTo] = useState("")
  const [cc, setCc] = useState("")
  const [bcc, setBcc] = useState("")
  const actionFocus = useRef<HTMLButtonElement | null>(null)
  const fallbackFocus = useRef<HTMLElement | null>(null)
  const cancelFocus = useRef<HTMLButtonElement | null>(null)
  const life = useRef<{ active: boolean; controller: AbortController } | null>(null)
  const dirty = editing && !sameFields(fields, draft ? fieldsFromDraft(draft) : emptyFields)
  const issues = taxSupplementFieldIssues(fields)
  const blocked = busy || !!pending || storageBlocked || !canWrite
  const targetExists = sellerNumberPresent(invoice, fields.kind)
  // One confirmation (the AlertDialog) after a checked preview of the saved draft.
  const reviewed = !!draft && !!review && review.draftId === draft.id && review.version === draft.version && !dirty && review.check.can_finalize
  const buyerEmail = typeof original.buyer_snapshot.email === "string" ? original.buyer_snapshot.email.trim() : ""
  const ccList = addresses(cc), bccList = addresses(bcc)
  const recipients = [to.trim() || buyerEmail, ...ccList, ...bccList]
  const sendIssue = recipients.some((address) => !EMAIL_RE.test(address)) ? "Bitte gültige E-Mail-Adressen angeben."
    : ccList.length + bccList.length > 10 ? "CC und BCC zusammen dürfen höchstens zehn Adressen enthalten."
      : new Set(recipients.map((address) => address.toLowerCase())).size !== recipients.length ? "Eine E-Mail-Adresse ist doppelt eingetragen." : null

  function invalidateReview() {
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current)
    previewUrl.current = null
    setReview(null)
  }
  function adopt(result: { drafts: TaxSupplementDraft[]; finals: TaxSupplementFinal[] }) {
    setState(result)
    const current = result.drafts.find((entry) => entry.status === "draft") ?? null
    setDraft(current)
    setFields(current ? fieldsFromDraft(current) : emptyFields)
  }
  useEffect(() => {
    const scope = { active: true, controller: new AbortController() }
    life.current = scope
    const signal = AbortSignal.any([scope.controller.signal, AbortSignal.timeout(30000)])
    currentInvoiceOwner(owner.userId, owner).then(() => {
      if (!scope.active) return null
      try {
        const saved = readPendingTaxSupplementCommand(original, owner)
        pendingRef.current = saved
        setPending(saved)
      } catch (cause) {
        setStorageBlocked(true)
        setError(supplementError(cause))
      }
      return readTaxSupplementState(original, owner, signal)
    }).then((result) => {
      if (!scope.active || !result) return
      setState(result)
      const current = result.drafts.find((entry) => entry.status === "draft") ?? null
      setDraft(current)
      setFields(current ? fieldsFromDraft(current) : emptyFields)
    }).catch((cause) => { if (scope.active) setError(supplementError(cause)) })
    return () => {
      scope.active = false
      scope.controller.abort()
      if (previewUrl.current) URL.revokeObjectURL(previewUrl.current)
      previewUrl.current = null
    }
  }, [original, owner, emptyFields])
  useEffect(() => { onGuard({ dirty, locked: busy }) }, [dirty, busy, onGuard])
  useEffect(() => () => onGuard({ dirty: false, locked: false }), [onGuard])

  async function action(work: (signal: AbortSignal, active: () => boolean) => Promise<void>) {
    const scope = life.current
    if (!scope?.active || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError(null)
    const active = () => scope.active && life.current === scope
    try {
      await work(AbortSignal.any([scope.controller.signal, AbortSignal.timeout(45000)]), active)
    } catch (cause) {
      if (active()) setError(supplementError(cause))
    } finally {
      if (active()) { busyRef.current = false; setBusy(false) }
    }
  }
  async function reconcile(saved: TaxSupplementPending, signal: AbortSignal, active: () => boolean, writeError?: unknown) {
    const result = await recoverTaxSupplementCommand(saved.command, signal, writeError)
    if (!active()) return false
    if (!result) {
      setError("Noch nicht bestätigt. Prüfe den Stand gleich noch einmal.")
      return false
    }
    // Refresh all visible read models before releasing the persisted command.
    const refreshed = await readTaxSupplementState(original, owner, signal)
    if (!active()) return false
    invalidateReview()
    adopt(refreshed)
    onSaved(result.invoice)
    if (saved.command.operation === "send" && !result.rejection) {
      const attempt = result.final?.send_attempts.find((entry) => entry.idempotency_key === saved.command.body.idempotency_key)
      if (!attempt || attempt.status === "sending" || attempt.status === "unknown") {
        setError("Ob die E-Mail rausging, ist unklar. Prüfe den Versandstand.")
        return false
      }
    }
    if (!await clearPendingTaxSupplementCommand(saved, signal))
      throw new Error("Der Stand hat sich während der Prüfung geändert. Lade die Rechnung neu.")
    if (!active()) return false
    pendingRef.current = null
    setPending(null)
    setFinalizeOpen(false)
    setSendTarget(null)
    setEditing(false)
    if (result.rejection) {
      const current = refreshed.drafts.find((entry) => entry.id === result.draft?.id)
      const keepInputs = saved.command.operation === "update" && current?.status === "draft"
      if (keepInputs) {
        setDraft(current)
        setFields({ kind: saved.command.body.kind, value: saved.command.body.value,
          reason: saved.command.body.reason, number_assignment_confirmed: saved.command.body.number_assignment_confirmed })
        setEditing(true)
      }
      if (saved.command.operation === "send") {
        const targetId = saved.command.final.id
        const final = refreshed.finals.find((entry) => entry.id === targetId)
        setTo(saved.command.body.to ?? "")
        setCc(saved.command.body.cc?.join(", ") ?? "")
        setBcc(saved.command.body.bcc?.join(", ") ?? "")
        if (final && ["not_sent", "failed"].includes(final.delivery_status)) setSendTarget(final)
      }
      setError(`${supplementError(result.rejection)} ${saved.command.operation === "send" ? "Es wurde keine E-Mail versendet." : `Nicht gespeichert. ${keepInputs ? `Deine Eingaben bleiben erhalten. Gespeichert ist: ${current.value}; ${current.reason}.` : "Der aktuelle Stand ist geladen."}`}`)
      return true
    }
    const failed = saved.command.operation === "send" && result.final?.send_attempts.find((entry) => entry.idempotency_key === saved.command.body.idempotency_key)?.status === "failed"
    if (failed) setError("Der Versand ist fehlgeschlagen. Du kannst ihn erneut starten.")
    else toast.add({ title: saved.command.operation === "finalize" ? "Ergänzung ausgestellt" : saved.command.operation === "send" ? "Ergänzung versendet" : "Entwurf gespeichert",
      description: saved.command.operation === "finalize" ? "Noch nicht versendet." : undefined, type: "success", timeout: 5000 })
    return true
  }
  async function execute(command: TaxSupplementCommand, signal: AbortSignal, active: () => boolean, continuationConfirmed = false) {
    const saved = persistTaxSupplementCommand(command)
    pendingRef.current = saved
    setPending(saved)
    invalidateReview()
    let writeError: unknown
    try { await submitTaxSupplementCommand(command, signal, continuationConfirmed) } catch (cause) { writeError = cause }
    if (!active()) return
    // Readback gets its own timeout even after a lost/aborted write response.
    const scope = life.current
    if (!scope?.active) return
    try {
      const confirmed = await reconcile(saved, AbortSignal.any([scope.controller.signal, AbortSignal.timeout(45000)]), active, writeError)
      if (!confirmed && writeError && active()) setError(`${supplementError(writeError)} Prüfe den Stand, bevor du es erneut versuchst.`)
    } catch (cause) {
      if (active()) setError(`${supplementError(writeError ?? cause)} Der Schritt kann trotzdem ausgeführt sein. Prüfe zuerst den Stand.`)
    }
  }
  function change(next: Partial<TaxSupplementFields>) {
    if (blocked) return
    invalidateReview()
    setFields((current) => ({ ...current, ...next }))
  }
  function save() {
    setShowIssues(true)
    if (blocked || issues.length || targetExists) return
    void action(async (signal, active) => {
      const command = draft ? newTaxSupplementCommand(original, owner, "update", draft, fields)
        : newTaxSupplementCommand(original, owner, "create", undefined, fields)
      await execute(command, signal, active)
    })
  }
  function checkPreview() {
    if (busy || pending || storageBlocked || !draft || dirty) return
    invalidateReview()
    void action(async (signal, active) => {
      const checked = await checkTaxSupplementDraft(original, owner, draft, signal)
      const blob = await previewTaxSupplementDraft(original, owner, draft, signal)
      if (!active()) return
      const url = URL.createObjectURL(blob)
      previewUrl.current = url
      setReview({ draftId: draft.id, version: draft.version, check: checked, url })
    })
  }
  const savedDrafts = state?.drafts.filter((entry) => entry.status === "draft") ?? []
  const latestFinal = state?.finals[state.finals.length - 1]
  const summary = latestFinal
    ? `Ergänzt am ${formatDate(latestFinal.issue_date)}, ${latestFinal.delivery_status === "smtp_accepted" ? "versendet" : deliveryLabels[latestFinal.delivery_status].toLowerCase()}`
    : savedDrafts.length ? "Entwurf gespeichert" : completionLabels[completion]
  // Nothing to show when no supplement is needed and none exists.
  if (completion === "not_required" && !pending && !editing && (!state || (!state.finals.length && !savedDrafts.length))) return null
  return <SupplementSection summary={summary} open={completion !== "not_required" && completion !== "provider_accepted"}>
  <div ref={(node) => { fallbackFocus.current = node }} tabIndex={-1} className="flex min-w-0 flex-col gap-4 outline-none">
    <PendingTaxNote invoice={invoice} completion={completion} />
    {!canWrite && <p className="text-sm text-muted-foreground">Nur der Inhaber kann Ergänzungen anlegen, ausstellen und versenden.</p>}
    {pending && <Alert>
      <AlertTitle>{pending.command.operation === "send" ? "Versandstatus unklar" : "Speichern nicht bestätigt"}</AlertTitle>
      <AlertDescription>
        <p>{pending.command.operation === "send" ? `Ob die E-Mail an ${pending.command.body.to || buyerEmail} rausging, ist unklar. Prüfe den Versandstand.` : "Prüfe, ob der letzte Schritt gespeichert wurde."}</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={busy} onClick={() => void action((signal, active) => reconcile(pending, signal, active).then(() => undefined))}>Prüfen</Button>
          {canWrite && (pending.command.operation !== "send" || state?.finals.some((final) => final.id === pending.command.final?.id && !final.send_attempts.some((attempt) => attempt.idempotency_key === pending.command.body.idempotency_key))) && <Button variant="outline" className="h-auto min-h-8 max-w-full whitespace-normal" disabled={busy} onClick={() => void action(async (signal, active) => {
            const confirmed = await reconcile(pending, signal, active)
            if (confirmed || !active()) return
            await execute(pending.command, signal, active, true)
          })}>{pending.command.operation === "send" ? "Versand fortsetzen" : "Fortsetzen"}</Button>}
        </div>
        <TechnicalDetails rows={[["Schritt", pending.command.operation], ["Wiederholungsschlüssel", pending.command.body.idempotency_key]]} />
      </AlertDescription>
    </Alert>}
    {error && <Alert variant="destructive"><AlertTitle>Nicht bestätigt</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
    {!state ? <div className="flex flex-col gap-2" role="status" aria-label="Ergänzungen werden geladen"><Skeleton className="h-12 w-full" /></div> : <>
      {state.finals.map((final) => final.delivery_status === "smtp_accepted" ? <section key={final.id} className="flex min-w-0 flex-col gap-3" aria-label="Endgültige Steuerergänzung">
        {/* Erledigt: nur Stand und PDF; alles Weitere eingeklappt. */}
        <p className="break-words text-sm">Ergänzt am {formatDate(final.issue_date)}, versendet an {final.send_attempts.at(-1)?.to}.</p>
        <Button variant="outline" className="self-start" disabled={busy} onClick={() => void action(async (signal, active) => {
          const file = await downloadTaxSupplementPdf(original, owner, final, signal)
          if (!active()) return
          const url = URL.createObjectURL(file.blob)
          try { const link = document.createElement("a"); link.href = url; link.download = file.filename; link.click() } finally { URL.revokeObjectURL(url) }
        })}><DownloadIcon data-icon="inline-start" />Ergänzungs-PDF</Button>
        <TechnicalDetails rows={[
          [final.kind === "tax_number" ? "Steuernummer" : "USt-IdNr.", final.value],
          ["Begründung", final.reason],
          ["Art", final.voluntary ? "Freiwillige Ergänzung" : "Pflichtangabe ergänzt"],
          ...final.send_attempts.map((attempt, index): [string, string] => [`Versand ${index + 1}`,
            `${deliveryLabels[attempt.status]} an ${[attempt.to, ...attempt.cc, ...attempt.bcc].join(", ")}, ${formatDateTime(attempt.finished_at ?? attempt.started_at)}`]),
          ["Erstellt von", final.created_by],
          ["Prüfsumme Rechnungs-PDF (SHA-256)", original.pdf_sha256],
          ["Prüfsumme Ergänzungs-PDF (SHA-256)", final.pdf_sha256],
          ...final.send_attempts.map((attempt, index): [string, string] => [`Versand ${index + 1}: Wiederholungsschlüssel`, attempt.idempotency_key]),
        ]} />
      </section> : <section key={final.id} className="flex min-w-0 flex-col gap-3" aria-label="Endgültige Steuerergänzung">
        <div className="flex flex-wrap items-center gap-2"><Badge variant="outline">{deliveryLabels[final.delivery_status]}</Badge><Badge variant="outline">{final.voluntary ? "Freiwillige Ergänzung" : "Pflichtangabe ergänzt"}</Badge></div>
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <div><dt className="text-muted-foreground">{final.kind === "tax_number" ? "Steuernummer" : "USt-IdNr."}</dt><dd className="break-all font-medium">{final.value}</dd></div>
          <div><dt className="text-muted-foreground">Ausgestellt</dt><dd>{formatDate(final.issue_date)}</dd></div>
          <div className="sm:col-span-2"><dt className="text-muted-foreground">Begründung</dt><dd className="whitespace-pre-wrap break-words">{final.reason}</dd></div>
        </dl>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={busy} onClick={() => void action(async (signal, active) => {
            const file = await downloadTaxSupplementPdf(original, owner, final, signal)
            if (!active()) return
            const url = URL.createObjectURL(file.blob)
            try { const link = document.createElement("a"); link.href = url; link.download = file.filename; link.click() } finally { URL.revokeObjectURL(url) }
          })}><DownloadIcon data-icon="inline-start" />Ergänzungs-PDF</Button>
          {canWrite && ["not_sent", "failed"].includes(final.delivery_status) && <Button disabled={blocked || dirty} className="h-auto min-h-8 whitespace-normal" onClick={(event) => { actionFocus.current = event.currentTarget; setTo(""); setCc(""); setBcc(""); setSendTarget(final) }}>{final.delivery_status === "failed" ? "Erneut senden" : "Rechnung und Ergänzung senden"}</Button>}
        </div>
        {final.send_attempts.length > 0 && <section className="flex flex-col gap-2 text-sm" aria-label="Versand der Ergänzung">
          <h4 className="font-medium">Versand</h4>
          {final.send_attempts.map((attempt) => <div key={attempt.idempotency_key} className="flex flex-col gap-1">
            <p className="break-words">{deliveryLabels[attempt.status]} an {attempt.to}, {formatDateTime(attempt.finished_at ?? attempt.started_at)}</p>
            {!!attempt.cc.length && <p className="break-words text-muted-foreground">CC: {attempt.cc.join(", ")}</p>}
            {!!attempt.bcc.length && <p className="break-words text-muted-foreground">BCC: {attempt.bcc.join(", ")}</p>}
          </div>)}
        </section>}
        <TechnicalDetails rows={[
          ["Erstellt von", final.created_by],
          ["Prüfsumme Rechnungs-PDF (SHA-256)", original.pdf_sha256],
          ["Prüfsumme Ergänzungs-PDF (SHA-256)", final.pdf_sha256],
          ...final.send_attempts.map((attempt, index): [string, string] => [`Versand ${index + 1}: Wiederholungsschlüssel`, attempt.idempotency_key]),
        ]} />
        <Separator />
      </section>)}
      {savedDrafts.map((saved) => <div key={saved.id} className="flex flex-col gap-2 text-sm">
        <div className="flex flex-wrap items-center gap-2"><Badge variant="outline">Entwurf</Badge><Badge variant="outline">{saved.voluntary ? "Freiwillig" : "Pflichtangabe noch offen"}</Badge></div>
        <section aria-label="Aktuell gespeicherter Ergänzungsstand" className="flex min-w-0 flex-col gap-2">
          {editing && <p className="font-medium">Gespeicherter Stand</p>}
          <dl className="grid min-w-0 gap-2 sm:grid-cols-2">
            <div><dt className="text-muted-foreground">Art</dt><dd>{saved.kind === "tax_number" ? "Steuernummer" : "Deutsche USt-IdNr."}</dd></div>
            <div><dt className="text-muted-foreground">Nummer</dt><dd className="break-all">{saved.value}</dd></div>
            <div className="sm:col-span-2"><dt className="text-muted-foreground">Begründung</dt><dd className="whitespace-pre-wrap break-words">{saved.reason}</dd></div>
            <div className="sm:col-span-2"><dt className="text-muted-foreground">Erteilung und Zuordnung bestätigt</dt><dd>{saved.number_assignment_confirmed ? "Ja" : "Nein"}</dd></div>
          </dl>
          <p className="text-muted-foreground">Noch nicht ausgestellt.</p>
        </section>
        {!editing && <Button className="self-start" variant="outline" disabled={busy || !!pending || storageBlocked} onClick={() => { invalidateReview(); setDraft(saved); setFields(fieldsFromDraft(saved)); setEditing(true); setShowIssues(false) }}>{canWrite ? "Entwurf öffnen" : "Entwurf ansehen"}</Button>}
      </div>)}
      {!editing && !state.finals.length && !savedDrafts.length && <>
        <p className="text-sm text-muted-foreground">Ein eigener Beleg ergänzt die fehlende Steuernummer oder USt-IdNr. Rechnung und Beträge bleiben unverändert.</p>
        {canWrite && <Button variant="outline" className="self-start" disabled={blocked || ["tax_number", "vat_id"].every((kind) => sellerNumberPresent(invoice, kind as TaxSupplementFields["kind"]))} onClick={() => { invalidateReview(); setDraft(null); setFields(emptyFields); setEditing(true); setShowIssues(false) }}>Ergänzung anlegen</Button>}
      </>}
    </>}
    {editing && <form className="flex min-w-0 flex-col gap-4" onSubmit={(event) => { event.preventDefault(); save() }}>
      <FieldSet disabled={blocked}>
        <FieldLegend>{draft ? "Entwurf der Ergänzung" : "Neue Ergänzung"}</FieldLegend>
        <FieldDescription>Speichern stellt noch nichts aus und versendet nichts.</FieldDescription>
        <FieldGroup>
          <InvoiceSelect id="tax-supplement-kind" label="Art" value={fields.kind} disabled={blocked} onValue={(value) => { if (value === "tax_number" || value === "vat_id") change({ kind: value }) }} options={[{ value: "tax_number", label: "Steuernummer", disabled: sellerNumberPresent(invoice, "tax_number") }, { value: "vat_id", label: "Deutsche USt-IdNr.", disabled: sellerNumberPresent(invoice, "vat_id") }]} />
          <Field data-invalid={showIssues && issues.some((issue) => issue.path === "value")}>
            <FieldLabel htmlFor="tax-supplement-value">{fields.kind === "tax_number" ? "Steuernummer" : "USt-IdNr."}</FieldLabel>
            <Input id="tax-supplement-value" value={fields.value} disabled={blocked} autoComplete="off" spellCheck={false} aria-invalid={showIssues && issues.some((issue) => issue.path === "value")} onChange={(event) => change({ value: event.target.value })} />
            <FieldDescription>{fields.kind === "tax_number" ? "Steuernummer deines Unternehmens, nicht die private Steuer-ID." : "DE und neun Ziffern."}</FieldDescription>
            {showIssues && <FieldError errors={issues.filter((issue) => issue.path === "value")} />}
          </Field>
          <Field data-invalid={showIssues && issues.some((issue) => issue.path === "reason")}>
            <FieldLabel htmlFor="tax-supplement-reason">Begründung</FieldLabel>
            <Textarea id="tax-supplement-reason" value={fields.reason} disabled={blocked} rows={3} maxLength={2000} aria-invalid={showIssues && issues.some((issue) => issue.path === "reason")} onChange={(event) => change({ reason: event.target.value })} />
            <FieldDescription>Mindestens zehn Zeichen.</FieldDescription>
            {showIssues && <FieldError errors={issues.filter((issue) => issue.path === "reason")} />}
          </Field>
          <Field orientation="horizontal">
            <Checkbox id="tax-supplement-assignment" checked={fields.number_assignment_confirmed} disabled={blocked} onCheckedChange={(value) => change({ number_assignment_confirmed: value })} />
            <FieldContent><FieldLabel htmlFor="tax-supplement-assignment">Die Nummer ist erteilt und gehört zu meinem Unternehmen.</FieldLabel><FieldDescription>Nötig zum Ausstellen. Eine beantragte Nummer reicht nicht.</FieldDescription></FieldContent>
          </Field>
        </FieldGroup>
      </FieldSet>
      {targetExists && <Alert variant="destructive"><AlertTitle>Steht schon auf der Rechnung</AlertTitle><AlertDescription>Diese Nummer ist auf der Rechnung vorhanden und wird nicht ersetzt.</AlertDescription></Alert>}
      {dirty && <p role="status" className="text-sm text-muted-foreground">Ungespeicherte Änderungen.</p>}
      <div className="flex flex-wrap gap-2">
        {canWrite && <Button type="submit" disabled={blocked || targetExists || (!!draft && !dirty)}>{busy ? <Spinner data-icon="inline-start" /> : null}Entwurf speichern</Button>}
        <Button type="button" variant="outline" className="h-auto min-h-8 max-w-full whitespace-normal" disabled={busy || !!pending || storageBlocked || !draft || dirty} onClick={checkPreview}>Prüfen und Vorschau zeigen</Button>
        <Button type="button" variant="ghost" disabled={busy || dirty} onClick={() => { invalidateReview(); setEditing(false) }}>Schließen</Button>
      </div>
      {review && !dirty && <section aria-label="Geprüfte Entwurfsvorschau" className="flex min-w-0 flex-col gap-3">
        <Alert variant={review.check.can_finalize ? "default" : "destructive"}>
          <AlertTitle>{review.check.can_finalize ? "Bereit zum Ausstellen" : "Ausstellen nicht möglich"}</AlertTitle>
          <AlertDescription>{review.check.voluntary ? "Freiwillige Ergänzung." : "Die fehlende Angabe gilt erst nach Ausstellen und Versand als ergänzt."}
            {review.check.blocking_issues.length > 0 && <ul className="list-disc pl-4">{review.check.blocking_issues.map((issue, index) => <li key={`${issue.code}:${index}`}>{supplementError(new InvoiceApiError(422, issue.code, []))}</li>)}</ul>}
          </AlertDescription>
        </Alert>
        <p className="text-sm font-medium">Vorschau, noch nicht ausgestellt</p>
        <a className={buttonVariants({ variant: "outline" })} href={review.url} target="_blank" rel="noopener noreferrer"><ExternalLinkIcon data-icon="inline-start" />Vorschau separat öffnen</a>
        <iframe src={`${review.url}#toolbar=0&navpanes=0&view=FitH`} title={`Steuerergänzung als Entwurf, Version ${review.version}`} referrerPolicy="no-referrer" className="min-h-96 w-full rounded-lg border bg-muted" />
        {canWrite && <Button type="button" className="h-auto min-h-8 max-w-full self-start whitespace-normal" disabled={blocked || !reviewed || !fields.number_assignment_confirmed} onClick={(event) => { actionFocus.current = event.currentTarget; setFinalizeOpen(true) }}>Ausstellen</Button>}
      </section>}
    </form>}
    <AlertDialog open={finalizeOpen} onOpenChange={(next) => { if (!busy) setFinalizeOpen(next) }}>
      <AlertDialogContent initialFocus={cancelFocus} finalFocus={() => actionFocus.current?.isConnected ? actionFocus.current : fallbackFocus.current} className="max-h-[90dvh] overflow-y-auto">
        <AlertDialogHeader><AlertDialogTitle>Ergänzung ausstellen?</AlertDialogTitle><AlertDialogDescription>Danach lässt sich der Beleg nicht mehr ändern. Versendet wird er erst im nächsten Schritt. Rechnung und Buchhaltung bleiben unverändert.</AlertDialogDescription></AlertDialogHeader>
        <p className="break-words text-sm">Zur Rechnung {original.number} vom {formatDate(original.issue_date)}</p>
        <p className="break-all text-sm">{fields.kind === "tax_number" ? "Steuernummer" : "USt-IdNr."}: {fields.value}</p>
        {pending && <p role="status" className="text-sm">Noch nicht bestätigt. Prüfe den Stand in der Steuerergänzung.</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <AlertDialogFooter><AlertDialogCancel ref={cancelFocus} disabled={busy}>Zurück</AlertDialogCancel><AlertDialogAction disabled={blocked || !reviewed || !draft || !fields.number_assignment_confirmed || issues.length > 0} className="h-auto min-h-8 whitespace-normal" onClick={() => void action(async (signal, active) => {
          if (!draft || !reviewed || !canWrite) return
          const checked = await checkTaxSupplementDraft(original, owner, draft, signal)
          if (!checked.can_finalize || !active()) throw new Error("Die Prüfung erlaubt das Ausstellen gerade nicht. Prüfe den Entwurf erneut.")
          await execute(newTaxSupplementCommand(original, owner, "finalize", draft), signal, active)
        })}>{busy ? <Spinner data-icon="inline-start" /> : null}Ausstellen</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <Drawer open={!!sendTarget} swipeDirection="right" onOpenChange={(next, details) => { if (!next) { details.cancel(); if (!busy) setSendTarget(null) } }}>
      <DrawerContent finalFocus={() => actionFocus.current?.isConnected ? actionFocus.current : fallbackFocus.current} className="h-dvh w-full max-w-full sm:w-[min(32rem,calc(100vw-3rem))] motion-reduce:transition-none">
        <DrawerHeader className="p-4 sm:p-6"><DrawerTitle className="text-lg">Rechnung und Ergänzung senden</DrawerTitle><DrawerDescription>Beide PDFs gehen unverändert an den Kunden.</DrawerDescription></DrawerHeader>
        <Separator />
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4 sm:p-6">
        <FieldGroup>
          <Field><FieldLabel htmlFor="tax-supplement-send-to">Empfänger</FieldLabel><Input id="tax-supplement-send-to" type="email" value={to} disabled={blocked} placeholder={buyerEmail || "name@example.de"} onChange={(event) => setTo(event.target.value)} /><FieldDescription>{buyerEmail ? `Ohne abweichende Eingabe an ${buyerEmail}.` : "Im Original fehlt eine Kontakt-E-Mail."}</FieldDescription></Field>
          <Field><FieldLabel htmlFor="tax-supplement-send-cc">Kopie, CC</FieldLabel><Input id="tax-supplement-send-cc" value={cc} disabled={blocked} onChange={(event) => setCc(event.target.value)} /></Field>
          <Field><FieldLabel htmlFor="tax-supplement-send-bcc">Verdeckte Kopie, BCC</FieldLabel><Input id="tax-supplement-send-bcc" value={bcc} disabled={blocked} onChange={(event) => setBcc(event.target.value)} /><FieldDescription>Mehrere Adressen mit Komma oder Semikolon trennen. CC und BCC zusammen höchstens zehn.</FieldDescription></Field>
        </FieldGroup>
        {sendIssue && <p role="alert" className="text-sm text-destructive">{sendIssue}</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {pending && <p role="status" className="text-sm">Ob die E-Mail rausging, ist unklar. Schließe und prüfe den Versandstand.</p>}
        </div>
        <DrawerFooter className="flex-row flex-wrap justify-end gap-2 border-t p-4 sm:px-6"><Button variant="outline" disabled={busy} onClick={() => setSendTarget(null)}>Schließen</Button><Button disabled={blocked || !!sendIssue || !sendTarget} onClick={() => void action(async (signal, active) => {
          if (!sendTarget || !canWrite || sendIssue) return
          await execute(newTaxSupplementCommand(original, owner, "send", sendTarget, { ...(to.trim() ? { to: to.trim() } : {}), cc: ccList, bcc: bccList }), signal, active)
        })}>{busy ? <Spinner data-icon="inline-start" /> : null}Senden</Button></DrawerFooter>
      </DrawerContent>
    </Drawer>
  </div>
  </SupplementSection>
}
