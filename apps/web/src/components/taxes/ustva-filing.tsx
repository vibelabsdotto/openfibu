"use client"

import { useRef, useState } from "react"
import Link from "@/lib/navigation"
import { cn } from "cn"
import { AlertCircleIcon, CheckIcon, DownloadIcon, FileCheckIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"
import { BookkeepingApiError, bookkeepingRequest, type BookkeepingOwner } from "@/lib/bookkeeping-api"
import { createDocument } from "@/lib/document-api"
import { formatDate, formatMinor, formatMonth } from "@/lib/format"
import {
  downloadElsterXml, ElsterExportFailure, filingError, kz83, latestFilings, parseFiling, periodMonths,
  type Filing, type FilingState, type UstvaReport,
} from "@/lib/ustva"

const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date())

function draftMonth(source: UstvaReport["source_rows"][number]) {
  return (source.tax_date || source.booking_date || "").slice(0, 7)
}

export function FilingBadge({ state }: { state: FilingState }) {
  if (state.kind === "none") return <Badge variant="outline">Nicht gemeldet</Badge>
  return <>
    <Badge variant="secondary"><CheckIcon data-icon="inline-start" />Gemeldet am {formatDate(state.at)}</Badge>
    {state.correction && <Badge variant="destructive">Berichtigung nötig</Badge>}
  </>
}

/** Abgabeablauf im UStVA-Drawer: Monate prüfen, ELSTER-XML, Übermittlung erfassen. */
export function UstvaFiling({ report, label, owner, filings, locked, state, comparison, onRecorded, onStale }: {
  report: UstvaReport
  label: string
  owner: BookkeepingOwner | null
  filings: Filing[] | null
  locked: Set<string> | null
  state: FilingState
  comparison: boolean
  onRecorded: () => void
  /** Datenstand hat sich seit der Berechnung geändert: Bericht neu laden. */
  onStale: () => void
}) {
  const [confirmDrafts, setConfirmDrafts] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState<ElsterExportFailure | null>(null)
  const [companyId, setCompanyId] = useState<string | null>(null)
  const [recording, setRecording] = useState(false)
  const blocked = report.blocking_issues.length > 0 || !!report.official_form?.blocked
  const drafts = report.draft_booking_count
  const submitted = state.kind === "submitted"
  // Berichtigung (Kz 10) nur, wenn sich die gemeldeten Formularwerte geändert haben.
  const correction = state.kind === "submitted" && state.correction
  const months = periodMonths(report.period).map((month) => ({
    month,
    open: !locked?.has(month),
    drafts: report.source_rows.filter((source) => source.status === "draft" && draftMonth(source) === month).length,
  }))
  const openMonths = months.filter((item) => item.open)
  const value = kz83(report)

  async function runExport(allowDrafts: boolean) {
    setExporting(true)
    setExportError(null)
    try {
      const file = await downloadElsterXml({ period: report.period, method: report.method, allowDrafts, corrected: correction, companyId: companyId ?? undefined }, AbortSignal.timeout(30000))
      const url = URL.createObjectURL(file.blob)
      const link = document.createElement("a")
      link.href = url
      link.download = file.filename
      document.body.appendChild(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      setConfirmDrafts(false)
      toast.add({ title: "ELSTER-XML heruntergeladen", description: file.filename, type: "success" })
    } catch (cause) {
      setConfirmDrafts(false)
      setExportError(cause instanceof ElsterExportFailure ? cause : new ElsterExportFailure("request_failed"))
    } finally {
      setExporting(false)
    }
  }

  return (
    <section className="flex min-w-0 flex-col gap-4" aria-labelledby="ustva-filing-title">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id="ustva-filing-title" className="font-medium">Abgabe</h3>
        <FilingBadge state={state} />
      </div>
      {comparison && <p className="text-sm text-muted-foreground">Das ist eine Vergleichsrechnung. Abgeben kannst du nur mit der Annahme Sollversteuerung, vierteljährlich.</p>}
      {state.kind === "submitted" && state.correction && <Alert variant="destructive">
        <AlertCircleIcon />
        <AlertTitle>Die Zahlen haben sich seit der Meldung geändert</AlertTitle>
        <AlertDescription>Gemeldet waren {formatMinor(state.filing.official_form?.fields?.find((field) => field.kz === "83")?.minor ?? state.filing.snapshot.kz83_balance)} (Kz 83). Lade das ELSTER-XML als Berichtigung herunter, übermittle es und erfasse die Berichtigung hier.</AlertDescription>
      </Alert>}
      {!comparison && <ol className="flex flex-col gap-4">
        <li className="flex flex-col gap-2">
          <p className="text-sm font-medium">1. Monate prüfen</p>
          {locked === null ? <p className="text-sm text-muted-foreground">Monatsstatus wird geladen.</p>
            : openMonths.length === 0 ? <p className="text-sm text-muted-foreground">Alle Monate des Zeitraums sind gesperrt. Die Zahlen ändern sich nicht mehr.</p>
              : <div className="flex flex-col gap-2">
                <p className="text-sm text-muted-foreground">{submitted ? "Gemeldet, aber noch offen. Sperre die Monate, damit die gemeldeten Zahlen gleich bleiben." : "Offene Monate können sich noch ändern. Sperre sie, sobald die Zahlen stimmen, spätestens nach der Abgabe."}</p>
                <ul className="flex flex-wrap gap-2">{openMonths.map((item) => <li key={item.month}>
                  <Link href={`/bookkeeping?tab=months&month=${item.month}`} className={cn(buttonVariants({ variant: "outline", size: "sm" }))}>
                    {formatMonth(item.month)}{item.drafts > 0 ? `, ${item.drafts} ${item.drafts === 1 ? "Entwurf" : "Entwürfe"}` : ""}
                  </Link>
                </li>)}</ul>
              </div>}
        </li>
        <li className="flex flex-col gap-2">
          <p className="text-sm font-medium">2. ELSTER-XML herunterladen{correction ? " (Berichtigung)" : ""}</p>
          <p className="text-sm text-muted-foreground">In Mein ELSTER unter Formulare & Leistungen, Datenübernahme, XML-Import hochladen. Kz 83 rechnet ELSTER selbst, sie sollte {formatMinor(value.value)} ergeben.</p>
          {exportError?.code === "own_company_ambiguous" && exportError.candidates.length > 0 && <Field className="max-w-sm">
            <FieldLabel htmlFor="elster-company">Unternehmen für die Meldung</FieldLabel>
            <Select value={companyId} onValueChange={(next) => setCompanyId(typeof next === "string" ? next : null)} items={exportError.candidates.map((item) => ({ value: item.id, label: item.name }))}>
              <SelectTrigger id="elster-company"><SelectValue placeholder="Unternehmen wählen" /></SelectTrigger>
              <SelectContent>{exportError.candidates.map((item) => <SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>)}</SelectContent>
            </Select>
          </Field>}
          {exportError && <p role="alert" className="text-sm text-destructive">{exportError.message}</p>}
          <Button variant="outline" className="w-fit" disabled={blocked || exporting || (exportError?.code === "own_company_ambiguous" && !companyId)}
            onClick={() => drafts > 0 ? setConfirmDrafts(true) : void runExport(false)}>
            {exporting && !confirmDrafts ? <Spinner data-icon="inline-start" /> : <DownloadIcon data-icon="inline-start" />}ELSTER-XML herunterladen
          </Button>
          {blocked && <p className="text-sm text-muted-foreground">Erst die Prüfhinweise klären.</p>}
        </li>
        <li className="flex flex-col gap-2">
          <p className="text-sm font-medium">3. Übermittlung erfassen</p>
          <p className="text-sm text-muted-foreground">{state.kind === "submitted" && !state.correction
            ? `Erfasst am ${formatDate(state.at)} mit Transferticket ${state.filing.events.find((event) => event.type === "submitted")?.reference ?? ""}.`
            : drafts > 0
              ? "Die Abgabeakte speichert nur festgeschriebene Buchungen. Sperre zuerst die Monate mit Entwürfen, dann erfasst du hier die Übermittlung."
              : "Nach dem Absenden in ELSTER: Übertragungsprotokoll als Nachweis hochladen und das Transferticket eintragen."}</p>
          {!(state.kind === "submitted" && !state.correction) && <Button className="w-fit" disabled={blocked || drafts > 0 || !owner || filings === null} onClick={() => setRecording(true)}>
            <FileCheckIcon data-icon="inline-start" />{correction ? "Berichtigung als übermittelt erfassen" : "Als übermittelt erfassen"}
          </Button>}
        </li>
      </ol>}
      <AlertDialog open={confirmDrafts} onOpenChange={(open) => { if (!exporting) setConfirmDrafts(open) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Mit {drafts} {drafts === 1 ? "Entwurf" : "Entwürfen"} exportieren?</AlertDialogTitle>
            <AlertDialogDescription>Entwürfe lassen sich noch ändern oder löschen. Sperre die Monate, bevor du die Übermittlung erfasst. Die Abgabeakte speichert nur festgeschriebene Buchungen.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={exporting}>Abbrechen</AlertDialogCancel>
            <AlertDialogAction disabled={exporting} onClick={() => void runExport(true)}>{exporting && <Spinner data-icon="inline-start" />}Mit Entwürfen herunterladen</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {recording && owner && filings && <RecordSubmission report={report} label={label} owner={owner} filings={filings} correction={correction}
        onClose={() => setRecording(false)} onRecorded={() => { setRecording(false); onRecorded() }} onStale={onStale} />}
    </section>
  )
}

function RecordSubmission({ report, label, owner, filings, correction, onClose, onRecorded, onStale }: {
  report: UstvaReport; label: string; owner: BookkeepingOwner; filings: Filing[]; correction: boolean; onClose: () => void; onRecorded: () => void; onStale: () => void
}) {
  const [open, setOpen] = useState(true)
  const [file, setFile] = useState<File | null>(null)
  const [reference, setReference] = useState("")
  const [note, setNote] = useState(`UStVA ${label} über Mein ELSTER übermittelt${correction ? " (Berichtigung)" : ""}.`)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [touched, setTouched] = useState(false)
  // Nach filing_stale passt der geprüfte Stand nicht mehr zur Akte. Erfassen bleibt gesperrt, bis neu berechnet ist.
  const [stale, setStale] = useState(false)
  // Hochgeladener Nachweis bleibt bei einem Fehlversuch erhalten, damit ein zweiter Versuch nicht doppelt hochlädt.
  const evidence = useRef<{ file: File; id: string } | null>(null)
  // Akte samt Fingerabdruck. Nur eine Akte mit genau dem geprüften Stand darf als übermittelt gelten.
  const prepared = useRef<{ id: string; hash: string } | null>(null)
  const valid = !!file && reference.trim().length > 0 && reference.length <= 200 && note.trim().length > 0 && note.length <= 2000

  async function submit() {
    setTouched(true)
    if (!valid || !file || busy || stale) return
    setBusy(true)
    setError(null)
    const signal = AbortSignal.timeout(60000)
    try {
      if (evidence.current?.file !== file) {
        const doc = await createDocument(file, today(), `Übertragungsprotokoll UStVA ${label}`, owner, signal)
        evidence.current = { file, id: doc.id }
      }
      // Eine vorbereitete Akte mit genau diesem Datenstand wird weiterverwendet, sonst entsteht eine neue Version.
      // Die API prüft den erwarteten Fingerabdruck bei Anlage und Ereignis noch einmal selbst.
      const expected = report.snapshot_hash
      const latest = latestFilings(filings).get(report.period)
      let target = prepared.current?.hash === expected ? prepared.current : null
      if (!target && latest && latest.status === "prepared" && latest.method === report.method && latest.snapshot_hash === expected) target = { id: latest.id, hash: latest.snapshot_hash }
      if (!target) {
        const created = parseFiling(await bookkeepingRequest<unknown>(owner, "/v1/filings", signal, "POST", {
          kind: "ustva", period: report.period, method: report.method, reason: note.trim(), expected_snapshot_hash: expected, ...(latest ? { replaces_id: latest.id } : {}),
        }))
        if (created.period !== report.period || created.method !== report.method) throw new Error("Die angelegte Abgabeakte passt nicht zum Zeitraum.")
        if (created.snapshot_hash !== expected) throw new BookkeepingApiError(409, "filing_stale")
        target = { id: created.id, hash: created.snapshot_hash }
      }
      prepared.current = target
      if (target.hash !== expected) throw new BookkeepingApiError(409, "filing_stale")
      const result = parseFiling(await bookkeepingRequest<unknown>(owner, `/v1/filings/${target.id}/events`, signal, "POST", {
        type: "submitted", document_id: evidence.current.id, reference: reference.trim(), note: note.trim(), expected_snapshot_hash: expected,
      }))
      if (result.id !== target.id || result.snapshot_hash !== expected) throw new Error("Die Übermittlung ist nicht bestätigt. Bitte die Seite neu laden und den Status prüfen.")
      if (result.status !== "submitted" || !result.events.some((event) => event.type === "submitted")) throw new Error("Die Übermittlung ist nicht bestätigt. Bitte die Seite neu laden und den Status prüfen.")
      toast.add({ title: `UStVA ${label} als übermittelt erfasst`, description: `Gemeldet am ${formatDate(today())}`, type: "success" })
      setOpen(false)
      onRecorded()
    } catch (cause) {
      if (cause instanceof BookkeepingApiError && cause.code === "filing_stale") {
        prepared.current = null
        setStale(true)
      }
      setError(cause instanceof BookkeepingApiError ? filingError(cause.code, cause.status)
        : cause instanceof Error && cause.name === "Error" ? cause.message : "Die Verbindung wurde unterbrochen. Bitte erneut versuchen.")
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!busy) setOpen(next) }} onOpenChangeComplete={(next) => { if (!next) onClose() }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{correction ? "Berichtigung" : "UStVA"} {label} als übermittelt erfassen</DialogTitle>
          <DialogDescription>Zahllast {formatMinor(kz83(report).value)}, {report.method === "soll" ? "Sollversteuerung" : "Istversteuerung"}. OpenFibu speichert den Datenstand und deinen Nachweis als Abgabeakte. Die Meldung selbst schickst du in ELSTER ab.</DialogDescription>
        </DialogHeader>
        <FieldGroup>
          <Field data-invalid={touched && !file}>
            <FieldLabel htmlFor="filing-evidence">Übertragungsprotokoll</FieldLabel>
            <Input id="filing-evidence" type="file" accept="application/pdf,image/png,image/jpeg" aria-invalid={touched && !file} onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
            <FieldDescription>PDF aus Mein ELSTER. Es wird als Beleg gespeichert.</FieldDescription>
            {touched && !file && <FieldError>Lade das Übertragungsprotokoll hoch.</FieldError>}
          </Field>
          <Field data-invalid={touched && !reference.trim()}>
            <FieldLabel htmlFor="filing-reference">Transferticket</FieldLabel>
            <Input id="filing-reference" value={reference} maxLength={200} autoComplete="off" aria-invalid={touched && !reference.trim()} onChange={(event) => setReference(event.target.value)} />
            <FieldDescription>Steht im Übertragungsprotokoll.</FieldDescription>
            {touched && !reference.trim() && <FieldError>Trag das Transferticket ein.</FieldError>}
          </Field>
          <Field data-invalid={touched && !note.trim()}>
            <FieldLabel htmlFor="filing-note">Notiz</FieldLabel>
            <Textarea id="filing-note" value={note} maxLength={2000} rows={2} onChange={(event) => setNote(event.target.value)} />
          </Field>
          {error && <Alert variant="destructive"><AlertCircleIcon /><AlertTitle>{stale ? "Zahlen haben sich geändert" : "Nicht erfasst"}</AlertTitle><AlertDescription>
            {error}
            {stale && <Button variant="outline" className="mt-2 w-fit" onClick={() => { setOpen(false); onStale() }}>Neu berechnen</Button>}
          </AlertDescription></Alert>}
        </FieldGroup>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>Abbrechen</Button>
          <Button disabled={busy || stale} onClick={() => void submit()}>{busy && <Spinner data-icon="inline-start" />}Als übermittelt erfassen</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
