"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { DownloadIcon, ExternalLinkIcon } from "lucide-react"
import { authClient } from "@/lib/auth-client"
import { currentInvoiceOwner, InvoiceApiError, invoiceError, type InvoiceOwner } from "@/lib/invoice-api"
import { formatDate, type Invoice } from "@/lib/invoices"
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
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"
import { InvoiceSelect } from "./invoice-fields"
import type { EditorGuard } from "./invoice-editor"

const deliveryLabels = {
  not_sent: "Finalisiert, noch nicht versandt",
  sending: "Versand läuft",
  smtp_accepted: "Vom Versanddienst angenommen",
  failed: "Versand fehlgeschlagen",
  unknown: "Versandstatus unklar",
}
const completionLabels = {
  not_required: "Keine fehlende Pflichtangabe",
  needs_supplement: "Steuerkennung muss noch ergänzt werden",
  needs_transmission: "Ergänzung finalisiert, Übermittlung noch offen",
  transmission_unknown: "Übermittlung der Ergänzung nicht bestätigt",
  provider_accepted: "Ergänzung vom Versanddienst angenommen",
}
function supplementError(cause: unknown): string {
  if (!(cause instanceof InvoiceApiError)) return invoiceError(cause)
  const messages: Record<string, string> = {
    tax_supplement_version_conflict: "Der Entwurf wurde zwischenzeitlich geändert. Aktuellen Stand laden; alte Angaben nicht überschreiben.",
    tax_supplement_draft_finalized: "Dieser Arbeitsstand ist bereits finalisiert und nicht mehr bearbeitbar.",
    tax_supplement_draft_exists: "Es gibt bereits einen Ergänzungsentwurf. Den vorhandenen Arbeitsstand öffnen.",
    tax_supplement_exists: "Ein endgültiger Ergänzungsbeleg besteht bereits. Keine zweite Ergänzung anlegen.",
    tax_supplement_target_exists: "Diese Steuerkennung ist bereits im Original vorhanden und darf nicht ersetzt werden.",
    tax_supplement_unsupported_original: "Dieses Original wird durch den PDF-Ergänzungsweg nicht unterstützt. Es wird keine korrigierte XRechnung erzeugt.",
    tax_supplement_original_corrupt: "Die Integrität des archivierten Originals konnte nicht bestätigt werden. Kein neuer Ergänzungsauftrag möglich.",
    invalid_tax_supplement: "Bitte Art, Nummer und Begründung der Ergänzung prüfen.",
    tax_supplement_number_unconfirmed: "Die tatsächliche Erteilung und Zuordnung der Nummer zum selben Aussteller muss vor der Finalisierung bestätigt sein.",
    idempotency_conflict: "Der gespeicherte Auftragsschlüssel ist mit anderen Angaben belegt. Auftrag nicht ersetzen; im ursprünglichen Konto klären.",
    owner_only: "Nur der Owner darf Ergänzungen bearbeiten, finalisieren oder versenden.",
    tax_supplement_send_blocked: "Ein Versand läuft, ist ungeklärt oder wurde bereits angenommen. Keinen neuen Versand starten.",
    tax_supplement_already_sent: "Der Versanddienst hat diese Ergänzung bereits angenommen. Kein erneuter Versand möglich.",
    missing_recipient: "Bitte einen Empfänger angeben. Im Original ist keine Kontakt-E-Mail hinterlegt.",
    invalid_recipient: "Bitte die E-Mail-Adressen prüfen.",
    recipient_not_allowed: "Dieser Empfänger ist nicht freigegeben. Die bestehende Empfängerpolicy gilt auch für Ergänzungen.",
    email_send_failed: "Der Versanddienst hat den Auftrag abgelehnt. Vor einem bewussten neuen Versuch den konkreten Versandstand prüfen.",
    email_delivery_state_unknown: "Die Providerantwort ist unklar. Nur den vorhandenen Versuch zurücklesen, nicht erneut versenden.",
    pdf_transition_expired: "Die Frist für einen neuen Versand dieses PDF-Wegs ist abgelaufen. Archivierte Downloads bleiben möglich.",
  }
  return messages[cause.code] ?? (cause.status === 409
    ? "Dieser Vorgang ist für den aktuellen Stand gesperrt. Auftrag und gespeicherten Stand prüfen."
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
  return <section aria-label="Steuerergänzung" className="flex min-w-0 flex-col gap-4">
    <div className="flex flex-wrap items-center gap-2">
      <h3 className="text-base font-medium">Steuerergänzung</h3>
      <Badge variant="outline">{completionLabels[completion]}</Badge>
    </div>
    <p className="text-sm text-muted-foreground">Ein separater Beleg ergänzt eine fehlende Steuernummer oder deutsche USt-IdNr. Original, Beträge, Forderung, Zahlungen und Buchungen bleiben unverändert.</p>
    {invoice.pending_tax && completion !== "provider_accepted" && <Alert>
      <AlertTitle>Vervollständigung noch offen</AlertTitle>
      <AlertDescription>Die Rechnung wurde ohne vollständige Verkäufer-Steuerkennung ausgestellt. Nach tatsächlicher Erteilung ergänzen und ausdrücklich übermitteln. Kontrolle bis {formatDate(invoice.pending_tax.completion_due_date)}. Ein gespeicherter Entwurf oder ein Download erledigt diese Aufgabe nicht.</AlertDescription>
    </Alert>}
    {!supported ? <Alert>
      <AlertTitle>Dieses Original wird nicht unterstützt</AlertTitle>
      <AlertDescription>Der Ergänzungsweg unterstützt ausschließlich freigegebene PDF-Originale ohne XML. XRechnung, hybride oder unbekannte Formate werden hier nicht korrigiert. Das archivierte Original bleibt über seinen bisherigen Download verfügbar.</AlertDescription>
    </Alert> : !sameSession || !boundOwner ? <Alert variant="destructive">
      <AlertTitle>Sitzung nicht bestätigt</AlertTitle>
      <AlertDescription>Die Ergänzung ist an Konto, Mandant und Sitzung gebunden. Bitte die Rechnung im ursprünglichen Konto neu öffnen.</AlertDescription>
    </Alert> : <TaxSupplementWorkspace key={JSON.stringify([boundOwner, invoice.id, invoice.number, invoice.issue_date, invoice.pdf_sha256])}
      invoice={invoice} owner={boundOwner} canWrite={user?.role === "owner" && !invoice.archived && ["final", "sent", "partial", "paid", "overdue"].includes(invoice.status)}
      onGuard={onGuard} onSaved={onSaved} />}
  </section>
}

function TaxSupplementWorkspace({ invoice, owner, canWrite, onGuard, onSaved }: {
  invoice: Invoice
  owner: InvoiceOwner & { sessionId: string }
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
  const [previewSeen, setPreviewSeen] = useState(false)
  const [finalizeOpen, setFinalizeOpen] = useState(false)
  const [finalizeConfirmed, setFinalizeConfirmed] = useState(false)
  const [sendTarget, setSendTarget] = useState<TaxSupplementFinal | null>(null)
  const [to, setTo] = useState("")
  const [cc, setCc] = useState("")
  const [bcc, setBcc] = useState("")
  const actionFocus = useRef<HTMLButtonElement | null>(null)
  const fallbackFocus = useRef<HTMLButtonElement | null>(null)
  const cancelFocus = useRef<HTMLButtonElement | null>(null)
  const life = useRef<{ active: boolean; controller: AbortController } | null>(null)
  const dirty = editing && !sameFields(fields, draft ? fieldsFromDraft(draft) : emptyFields)
  const issues = taxSupplementFieldIssues(fields)
  const blocked = busy || !!pending || storageBlocked || !canWrite
  const targetExists = sellerNumberPresent(invoice, fields.kind)
  const reviewed = !!draft && !!review && review.draftId === draft.id && review.version === draft.version && !dirty && review.check.can_finalize && previewSeen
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
    setPreviewSeen(false)
    setFinalizeConfirmed(false)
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
      setError("Der Auftrag ist noch nicht bestätigt. Eine leere Befehlsantwort beweist keinen Fehlschlag. Nur denselben gespeicherten Auftrag ausdrücklich fortsetzen.")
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
        setError("Der konkrete Versand läuft noch oder ist unklar. Der gespeicherte Auftrag bleibt offen. Nur erneut prüfen; keine weitere E-Mail senden.")
        return false
      }
    }
    if (!await clearPendingTaxSupplementCommand(saved, signal))
      throw new Error("Der gespeicherte Auftrag wurde während der Prüfung verändert. Den offenen Auftrag nicht ersetzen.")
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
      setError(`${supplementError(result.rejection)} ${saved.command.operation === "send" ? "Der Versandauftrag wurde vor der Reservierung abgewiesen. Keine E-Mail aus diesem Auftrag versandt. Empfänger und Versandvoraussetzungen vor einer neuen Entscheidung prüfen." : `Der ursprüngliche Auftrag wurde bestätigt abgewiesen, nicht gespeichert. ${keepInputs ? `Deine Eingaben bleiben erhalten. Aktuell gespeichert: ${current.value}; ${current.reason}. Vor einem neuen Speicherauftrag vergleichen.` : "Der aktuelle Ergänzungsstand wurde geladen."}`}`)
      return true
    }
    const failed = saved.command.operation === "send" && result.final?.send_attempts.find((entry) => entry.idempotency_key === saved.command.body.idempotency_key)?.status === "failed"
    if (failed) setError("Der konkrete Versand ist bestätigt fehlgeschlagen. Ein neuer Versuch benötigt eine neue ausdrückliche Versandaktion.")
    else toast.add({ title: saved.command.operation === "finalize" ? "Ergänzung finalisiert" : saved.command.operation === "send" ? "Vom Versanddienst angenommen" : "Ergänzungsentwurf gespeichert",
      description: saved.command.operation === "finalize" ? "Der endgültige Beleg ist archiviert. Es wurde keine E-Mail versandt." : saved.command.operation === "send" ? "Die Annahme ist kein Zustellnachweis." : "Der aktuelle Arbeitsstand kann erneut geöffnet und bearbeitet werden.", type: "success", timeout: 5000 })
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
      if (!confirmed && writeError && active()) setError(`${supplementError(writeError)} Der gespeicherte Auftrag bleibt zur Klärung erhalten.`)
    } catch (cause) {
      if (active()) setError(`${supplementError(writeError ?? cause)} Der Auftrag kann bereits ausgeführt sein. Zuerst exakt zurücklesen; nicht neu anlegen oder versenden.`)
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
  function reload() {
    if (busy || dirty) return
    invalidateReview()
    void action(async (signal, active) => { const result = await readTaxSupplementState(original, owner, signal); if (active()) adopt(result) })
  }
  const savedDrafts = state?.drafts.filter((entry) => entry.status === "draft") ?? []
  return <div className="flex min-w-0 flex-col gap-4">
    {!canWrite && <p className="text-sm text-muted-foreground">Nur lesen. Nur der Owner darf eine aktive Rechnung ergänzen, finalisieren oder versenden.</p>}
    <dl className="grid gap-2 text-sm sm:grid-cols-2">
      <div><dt className="text-muted-foreground">Originalreferenz</dt><dd className="break-words">{original.number}, {formatDate(original.issue_date)}</dd></div>
      <div><dt className="text-muted-foreground">Original-PDF SHA-256</dt><dd className="break-all font-mono text-xs">{original.pdf_sha256}</dd></div>
    </dl>
    {pending && <Alert>
      <AlertTitle>Offener Ergänzungsauftrag</AlertTitle>
      <AlertDescription>
        <p>{pending.command.operation === "send" ? "Ein Versandauftrag ist gespeichert. Zuerst genau diesen Auftrag prüfen. Ohne bestätigten Versuch darf nur derselbe unveränderte Auftrag ausdrücklich fortgesetzt werden, niemals ein neuer Versandauftrag." : "Ein Schreibauftrag wurde gespeichert. Sein Ergebnis muss bestätigt werden, bevor neue Änderungen möglich sind."}</p>
        <p className="break-all font-mono text-xs">{pending.command.operation} · {pending.command.body.idempotency_key}</p>
        <p className="whitespace-pre-wrap break-words">{pending.command.operation === "send" ? `Empfänger: ${pending.command.body.to || buyerEmail}` : pending.command.operation === "finalize" ? `Finalisierung des Entwurfs ${pending.command.draft.id}, Version ${pending.command.body.expected_version}. Kein Versand.` : `${pending.command.body.value}\n${pending.command.body.reason}`}</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={busy} onClick={() => void action((signal, active) => reconcile(pending, signal, active).then(() => undefined))}>Gespeicherten Auftrag prüfen</Button>
          {canWrite && (pending.command.operation !== "send" || state?.finals.some((final) => final.id === pending.command.final?.id && !final.send_attempts.some((attempt) => attempt.idempotency_key === pending.command.body.idempotency_key))) && <Button variant="outline" className="h-auto min-h-8 max-w-full whitespace-normal" disabled={busy} onClick={() => void action(async (signal, active) => {
            const confirmed = await reconcile(pending, signal, active)
            if (confirmed || !active()) return
            await execute(pending.command, signal, active, true)
          })}>{pending.command.operation === "send" ? "Denselben Versandauftrag ausdrücklich fortsetzen" : "Denselben Auftrag ausdrücklich fortsetzen"}</Button>}
        </div>
      </AlertDescription>
    </Alert>}
    {error && <Alert variant="destructive"><AlertTitle>Ergänzungsstand nicht bestätigt</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
    {!state ? <div className="flex flex-col gap-2" role="status" aria-label="Ergänzungen werden geladen"><Skeleton className="h-12 w-full" /></div> : <>
      {state.finals.map((final) => <section key={final.id} className="flex min-w-0 flex-col gap-3" aria-label="Endgültige Steuerergänzung">
        <div className="flex flex-wrap items-center gap-2"><Badge variant={final.delivery_status === "smtp_accepted" ? "secondary" : "outline"}>{deliveryLabels[final.delivery_status]}</Badge><Badge variant="outline">{final.voluntary ? "Freiwillige Ergänzung" : "Fehlende Pflichtangabe ergänzt"}</Badge></div>
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <div><dt className="text-muted-foreground">{final.kind === "tax_number" ? "Steuernummer" : "USt-IdNr."}</dt><dd className="break-all font-medium">{final.value}</dd></div>
          <div><dt className="text-muted-foreground">Ausgestellt</dt><dd>{formatDate(final.issue_date)}</dd></div>
          <div className="sm:col-span-2"><dt className="text-muted-foreground">Begründung</dt><dd className="whitespace-pre-wrap break-words">{final.reason}</dd></div>
          <div><dt className="text-muted-foreground">Erstellt durch</dt><dd className="break-all">{final.created_by}</dd></div>
          <div><dt className="text-muted-foreground">Ergänzungs-PDF SHA-256</dt><dd className="break-all font-mono text-xs">{final.pdf_sha256}</dd></div>
        </dl>
        <p className="text-sm text-muted-foreground">Der endgültige Beleg ist unveränderlich. {final.delivery_status === "smtp_accepted" ? "Provider-Annahme ist kein Zustellnachweis. Kein erneuter Versand in diesem Ablauf." : "Finalisierung allein versendet nichts."}</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={busy} onClick={() => void action(async (signal, active) => {
            const file = await downloadTaxSupplementPdf(original, owner, final, signal)
            if (!active()) return
            const url = URL.createObjectURL(file.blob)
            try { const link = document.createElement("a"); link.href = url; link.download = file.filename; link.click() } finally { URL.revokeObjectURL(url) }
          })}><DownloadIcon data-icon="inline-start" />Ergänzungs-PDF</Button>
          {canWrite && ["not_sent", "failed"].includes(final.delivery_status) && <Button disabled={blocked || dirty} className="h-auto min-h-8 whitespace-normal" onClick={(event) => { actionFocus.current = event.currentTarget; setTo(""); setCc(""); setBcc(""); setSendTarget(final) }}>{final.delivery_status === "failed" ? "Neuen Versand ausdrücklich vorbereiten" : "Original und Ergänzung versenden"}</Button>}
        </div>
        {final.send_attempts.length > 0 && <section className="flex flex-col gap-2 text-sm" aria-label="Versandhistorie der Ergänzung">
          <h4 className="font-medium">Versandhistorie</h4>
          {final.send_attempts.map((attempt) => <div key={attempt.idempotency_key} className="flex flex-col gap-1">
            <p className="break-words">{deliveryLabels[attempt.status]} · {attempt.to}</p>
            {!!attempt.cc.length && <p className="break-words text-muted-foreground">CC: {attempt.cc.join(", ")}</p>}
            {!!attempt.bcc.length && <p className="break-words text-muted-foreground">BCC: {attempt.bcc.join(", ")}</p>}
            <p className="break-words text-muted-foreground">Begonnen {attempt.started_at}{attempt.finished_at ? `, abgeschlossen ${attempt.finished_at}` : ""}</p>
            <p className="break-all font-mono text-xs text-muted-foreground">{attempt.idempotency_key}</p>
          </div>)}
        </section>}
        <Separator />
      </section>)}
      {savedDrafts.map((saved) => <div key={saved.id} className="flex flex-col gap-2 text-sm">
        <div className="flex flex-wrap items-center gap-2"><Badge variant="outline">Entwurf, Version {saved.version}</Badge><Badge variant="outline">{saved.voluntary ? "Freiwillig" : "Pflichtangabe noch offen"}</Badge></div>
        <section aria-label="Aktuell gespeicherter Ergänzungsstand" className="flex min-w-0 flex-col gap-2">
          {editing && <p className="font-medium">Aktuell gespeichert, Version {saved.version}. Mit deinen Eingaben vor dem Speichern vergleichen.</p>}
          <dl className="grid min-w-0 gap-2 sm:grid-cols-2">
            <div><dt className="text-muted-foreground">Art der Steuerkennung</dt><dd>{saved.kind === "tax_number" ? "Steuernummer" : "Deutsche USt-IdNr."}</dd></div>
            <div><dt className="text-muted-foreground">Nummer</dt><dd className="break-all">{saved.value}</dd></div>
            <div className="sm:col-span-2"><dt className="text-muted-foreground">Begründung</dt><dd className="whitespace-pre-wrap break-words">{saved.reason}</dd></div>
            <div className="sm:col-span-2"><dt className="text-muted-foreground">Erteilung und Zuordnung bestätigt</dt><dd>{saved.number_assignment_confirmed ? "Ja" : "Nein"}</dd></div>
          </dl>
          <p className="text-muted-foreground">Nicht ausgestellt, nicht versandt.</p>
        </section>
        {!editing && <Button className="self-start" variant="outline" disabled={busy || !!pending || storageBlocked} onClick={() => { invalidateReview(); setDraft(saved); setFields(fieldsFromDraft(saved)); setEditing(true); setShowIssues(false) }}>{canWrite ? "Ergänzungsentwurf öffnen" : "Entwurf und Vorschau ansehen"}</Button>}
      </div>)}
      {!editing && !state.finals.length && !savedDrafts.length && <>
        <p className="text-sm text-muted-foreground">Noch kein Ergänzungsbeleg oder Arbeitsstand gespeichert.</p>
        {["tax_number", "vat_id"].every((kind) => sellerNumberPresent(invoice, kind as TaxSupplementFields["kind"])) && <p className="text-sm text-muted-foreground">Beide Steuerkennungen sind bereits im Original vorhanden. Dieser Ergänzungsweg ersetzt keine vorhandene Nummer.</p>}
        {canWrite && <Button variant="outline" className="self-start" disabled={blocked || ["tax_number", "vat_id"].every((kind) => sellerNumberPresent(invoice, kind as TaxSupplementFields["kind"]))} onClick={() => { invalidateReview(); setDraft(null); setFields(emptyFields); setEditing(true); setShowIssues(false) }}>Ergänzungsentwurf anlegen</Button>}
      </>}
    </>}
    {editing && <form className="flex min-w-0 flex-col gap-4" onSubmit={(event) => { event.preventDefault(); save() }}>
      <FieldSet disabled={blocked}>
        <FieldLegend>{draft ? `Ergänzungsentwurf, Version ${draft.version}` : "Neuer Ergänzungsentwurf"}</FieldLegend>
        <FieldDescription>Speichern erzeugt noch keinen endgültigen Beleg und versendet nichts. Nummer und Begründung sind Pflicht. Die Erteilung kann im Arbeitsstand noch unbestätigt bleiben.</FieldDescription>
        <FieldGroup>
          <InvoiceSelect id="tax-supplement-kind" label="Art der Steuerkennung" value={fields.kind} disabled={blocked} onValue={(value) => { if (value === "tax_number" || value === "vat_id") change({ kind: value }) }} options={[{ value: "tax_number", label: "Steuernummer", disabled: sellerNumberPresent(invoice, "tax_number") }, { value: "vat_id", label: "Deutsche USt-IdNr.", disabled: sellerNumberPresent(invoice, "vat_id") }]} />
          <Field data-invalid={showIssues && issues.some((issue) => issue.path === "value")}>
            <FieldLabel htmlFor="tax-supplement-value">{fields.kind === "tax_number" ? "Steuernummer" : "USt-IdNr."}</FieldLabel>
            <Input id="tax-supplement-value" value={fields.value} disabled={blocked} autoComplete="off" spellCheck={false} aria-invalid={showIssues && issues.some((issue) => issue.path === "value")} onChange={(event) => change({ value: event.target.value })} />
            <FieldDescription>{fields.kind === "tax_number" ? "2–3/3/4–5 Ziffern oder 13 Ziffern. Keine private Steuer-ID." : "DE gefolgt von neun Ziffern."} Keine Platzhalter. Die Formatprüfung belegt keine amtliche Gültigkeit.</FieldDescription>
            {showIssues && <FieldError errors={issues.filter((issue) => issue.path === "value")} />}
          </Field>
          <Field data-invalid={showIssues && issues.some((issue) => issue.path === "reason")}>
            <FieldLabel htmlFor="tax-supplement-reason">Begründung</FieldLabel>
            <Textarea id="tax-supplement-reason" value={fields.reason} disabled={blocked} rows={3} maxLength={2000} aria-invalid={showIssues && issues.some((issue) => issue.path === "reason")} onChange={(event) => change({ reason: event.target.value })} />
            <FieldDescription>Mindestens zehn Zeichen ohne mitgezählte Rand-Leerzeichen, höchstens 2000 Zeichen. Keine Änderung von Beträgen oder Leistungen.</FieldDescription>
            {showIssues && <FieldError errors={issues.filter((issue) => issue.path === "reason")} />}
          </Field>
          <Field orientation="horizontal">
            <Checkbox id="tax-supplement-assignment" checked={fields.number_assignment_confirmed} disabled={blocked} onCheckedChange={(value) => change({ number_assignment_confirmed: value })} />
            <FieldContent><FieldLabel htmlFor="tax-supplement-assignment">Die Nummer wurde tatsächlich erteilt und gehört demselben Rechnungsaussteller.</FieldLabel><FieldDescription>Für die endgültige Ausstellung erforderlich. Eine beantragte Nummer reicht nicht aus.</FieldDescription></FieldContent>
          </Field>
        </FieldGroup>
      </FieldSet>
      {targetExists && <Alert variant="destructive"><AlertTitle>Zielangabe bereits vorhanden</AlertTitle><AlertDescription>Die gewählte Steuerkennung im Original darf nicht ersetzt werden.</AlertDescription></Alert>}
      {dirty && <p role="status" className="text-sm text-muted-foreground">Ungespeicherte Änderungen. Erst speichern; eine ältere Vorschau oder Prüfung gilt nicht mehr.</p>}
      <div className="flex flex-wrap gap-2">
        {canWrite && <Button type="submit" disabled={blocked || targetExists || (!!draft && !dirty)}>{busy ? <Spinner data-icon="inline-start" /> : null}{draft ? "Entwurf speichern" : "Entwurf anlegen und speichern"}</Button>}
        <Button type="button" variant="outline" className="h-auto min-h-8 max-w-full whitespace-normal" disabled={busy || !!pending || storageBlocked || !draft || dirty} onClick={checkPreview}>Gespeicherten Entwurf prüfen und Vorschau laden</Button>
        <Button type="button" variant="outline" disabled={busy || dirty} onClick={() => { invalidateReview(); setEditing(false) }}>Bearbeitung schließen</Button>
      </div>
      {review && !dirty && <section aria-label="Geprüfte Entwurfsvorschau" className="flex min-w-0 flex-col gap-3">
        <Alert variant={review.check.can_finalize ? "default" : "destructive"}>
          <AlertTitle>{review.check.can_finalize ? "Gespeicherter Entwurf kann finalisiert werden" : "Finalisierung gesperrt"}</AlertTitle>
          <AlertDescription>Version {review.version}. {review.check.voluntary ? "Freiwillige Ergänzung, keine zuvor fehlende Pflichtangabe." : "Die fehlende Pflichtangabe bleibt bis zur endgültigen Ergänzung und Übermittlung offen."}
            {review.check.blocking_issues.length > 0 && <ul className="list-disc pl-4">{review.check.blocking_issues.map((issue, index) => <li key={`${issue.code}:${index}`}>{supplementError(new InvoiceApiError(422, issue.code, []))}</li>)}</ul>}
          </AlertDescription>
        </Alert>
        <p className="text-sm font-medium">Entwurfsvorschau, nicht ausgestellt, nicht archiviert, nicht versandt.</p>
        <a className={buttonVariants({ variant: "outline" })} href={review.url} target="_blank" rel="noopener noreferrer"><ExternalLinkIcon data-icon="inline-start" />Vorschau separat öffnen</a>
        <iframe src={`${review.url}#toolbar=0&navpanes=0&view=FitH`} title={`Steuerergänzung als Entwurf, Version ${review.version}`} referrerPolicy="no-referrer" className="min-h-96 w-full rounded-lg border bg-muted" />
        {canWrite && <Field orientation="horizontal"><Checkbox id="tax-supplement-preview-seen" checked={previewSeen} disabled={busy || !!pending || !review.check.can_finalize} onCheckedChange={setPreviewSeen} /><FieldLabel htmlFor="tax-supplement-preview-seen">Ich habe diese Entwurfsvorschau mit den Originalreferenzen geprüft.</FieldLabel></Field>}
        {canWrite && <Button type="button" className="h-auto min-h-8 max-w-full self-start whitespace-normal" disabled={blocked || !reviewed || !fields.number_assignment_confirmed} onClick={(event) => { actionFocus.current = event.currentTarget; setFinalizeConfirmed(false); setFinalizeOpen(true) }}>Endgültige Ausstellung vorbereiten</Button>}
      </section>}
    </form>}
    <Button ref={fallbackFocus} variant="outline" className="self-start" disabled={busy || dirty} onClick={reload}>Aktuellen Ergänzungsstand laden</Button>
    <AlertDialog open={finalizeOpen} onOpenChange={(next) => { if (!busy) setFinalizeOpen(next) }}>
      <AlertDialogContent initialFocus={cancelFocus} finalFocus={() => actionFocus.current?.isConnected ? actionFocus.current : fallbackFocus.current} className="max-h-[90dvh] overflow-y-auto">
        <AlertDialogHeader><AlertDialogTitle>Steuerergänzung endgültig ausstellen?</AlertDialogTitle><AlertDialogDescription>Dieser Schritt ist unwiderruflich. Der Ergänzungsbeleg wird archiviert und ist danach nicht mehr bearbeitbar. Es wird keine E-Mail versandt. Das Rechnungsoriginal und die Buchhaltung bleiben unverändert.</AlertDialogDescription></AlertDialogHeader>
        <p className="break-words text-sm">Original {original.number} vom {formatDate(original.issue_date)}. Entwurf Version {draft?.version}. {draft?.voluntary ? "Freiwillige Ergänzung." : "Ergänzung einer fehlenden Pflichtangabe."}</p>
        <p className="break-all text-sm">{fields.kind === "tax_number" ? "Steuernummer" : "USt-IdNr."}: {fields.value}</p>
        <Field orientation="horizontal"><Checkbox id="tax-supplement-final-confirm" checked={finalizeConfirmed} disabled={busy || !!pending} onCheckedChange={setFinalizeConfirmed} /><FieldLabel htmlFor="tax-supplement-final-confirm">Diesen geprüften Stand endgültig ausstellen, ohne Versand.</FieldLabel></Field>
        {pending && <p role="status" className="text-sm">Der Auftrag bleibt gespeichert. Im Ergänzungspanel seinen Ausgang prüfen; nicht erneut finalisieren.</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <AlertDialogFooter><AlertDialogCancel ref={cancelFocus} disabled={busy}>Zurück</AlertDialogCancel><AlertDialogAction disabled={blocked || !reviewed || !finalizeConfirmed || !draft || !fields.number_assignment_confirmed || issues.length > 0} className="h-auto min-h-8 whitespace-normal" onClick={() => void action(async (signal, active) => {
          if (!draft || !reviewed || !finalizeConfirmed || !canWrite) return
          const checked = await checkTaxSupplementDraft(original, owner, draft, signal)
          if (!checked.can_finalize || !active()) throw new Error("Die aktuelle Prüfung erlaubt keine Finalisierung. Den gespeicherten Stand erneut prüfen.")
          await execute(newTaxSupplementCommand(original, owner, "finalize", draft), signal, active)
        })}>{busy ? <Spinner data-icon="inline-start" /> : null}Unwiderruflich ausstellen, nicht senden</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <Dialog open={!!sendTarget} onOpenChange={(next) => { if (!next && !busy) setSendTarget(null) }}>
      <DialogContent showCloseButton={false} finalFocus={() => actionFocus.current?.isConnected ? actionFocus.current : fallbackFocus.current} className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader><DialogTitle>Original und Ergänzung versenden</DialogTitle><DialogDescription>Eine ausdrückliche Versandaktion mit den unveränderten archivierten PDF-Dateien. Provider-Annahme bestätigt keine Zustellung. Finalisierung allein versendet nichts.</DialogDescription></DialogHeader>
        <FieldGroup>
          <Field><FieldLabel htmlFor="tax-supplement-send-to">Empfänger</FieldLabel><Input id="tax-supplement-send-to" type="email" value={to} disabled={blocked} placeholder={buyerEmail || "name@example.de"} onChange={(event) => setTo(event.target.value)} /><FieldDescription>{buyerEmail ? `Ohne abweichende Eingabe an ${buyerEmail}.` : "Im Original fehlt eine Kontakt-E-Mail."}</FieldDescription></Field>
          <Field><FieldLabel htmlFor="tax-supplement-send-cc">Kopie, CC</FieldLabel><Input id="tax-supplement-send-cc" value={cc} disabled={blocked} onChange={(event) => setCc(event.target.value)} /></Field>
          <Field><FieldLabel htmlFor="tax-supplement-send-bcc">Verdeckte Kopie, BCC</FieldLabel><Input id="tax-supplement-send-bcc" value={bcc} disabled={blocked} onChange={(event) => setBcc(event.target.value)} /><FieldDescription>Mehrere Adressen mit Komma oder Semikolon trennen. CC und BCC zusammen höchstens zehn.</FieldDescription></Field>
        </FieldGroup>
        {sendIssue && <p role="alert" className="text-sm text-destructive">{sendIssue}</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {pending && <p role="status" className="text-sm">Versandauftrag gespeichert. Dialog schließen und den konkreten Auftrag prüfen. Keine weitere E-Mail senden.</p>}
        <DialogFooter><Button variant="outline" disabled={busy} onClick={() => setSendTarget(null)}>Schließen</Button><Button disabled={blocked || !!sendIssue || !sendTarget} onClick={() => void action(async (signal, active) => {
          if (!sendTarget || !canWrite || sendIssue) return
          await execute(newTaxSupplementCommand(original, owner, "send", sendTarget, { ...(to.trim() ? { to: to.trim() } : {}), cc: ccList, bcc: bccList }), signal, active)
        })}>{busy ? <Spinner data-icon="inline-start" /> : null}Jetzt ausdrücklich versenden</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
}
