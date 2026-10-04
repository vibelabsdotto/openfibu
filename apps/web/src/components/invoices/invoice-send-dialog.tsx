"use client"

import { useRef, useState } from "react"

import { toast } from "@/components/ui/toast"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field"
import { InvoiceSelect } from "./invoice-fields"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Spinner } from "@/components/ui/spinner"
import {
  InvoiceApiError,
  invoiceError,
  invoiceRequest,
  currentInvoiceOwner,
  type InvoiceOwner,
} from "@/lib/invoice-api"
import type { Invoice, InvoiceFormat } from "@/lib/invoices"
import { authClient } from "@/lib/auth-client"

/** Gleiche Adresse wie die Server-Policy (apps/api/src/emails/email-policy.ts). */
const EMAIL_RE =
  /^(?=.{1,254}$)[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/

const COPY_LIMIT = 10

function splitAddresses(raw: string): string[] {
  return raw
    .split(/[,;\s]+/)
    .map((value) => value.trim())
    .filter(Boolean)
}

function firstFormatIssue(values: string[]): string | null {
  for (const value of values)
    if (!EMAIL_RE.test(value))
      return `„${value}“ ist keine gültige E-Mail-Adresse.`
  return null
}

function firstDuplicate(values: string[]): string | null {
  const seen = new Set<string>()
  for (const value of values) {
    const lower = value.toLowerCase()
    if (seen.has(lower)) return `„${value}“ ist doppelt eingetragen.`
    seen.add(lower)
  }
  return null
}

const MISSING_TAX_HINT = "Steuernummer oder USt-IdNr. des Ausstellers fehlt. Ergänzen oder als Owner bei PDF ausdrücklich die unvollständige Ausstellung erzwingen. Andere Pflichtangaben bleiben erforderlich."

// Auswahlhilfe für den bestehenden API-Umfang, keine Ausstellungsfreigabe.
function zugferdUnavailable(invoice: Invoice): string | null {
  if (invoice.document_type !== "invoice" || invoice.monthly_service || invoice.pending_tax)
    return "ZUGFeRD ist für Angebote, registrierte Monatsleistungen und Rechnungen mit offener Steuerergänzung nicht verfügbar."
  const settings = invoice.document_settings
  if ((settings?.currency ?? "EUR") !== "EUR" || (settings?.tax_regime ?? "domestic") !== "domestic" ||
    [invoice.seller_snapshot?.country, invoice.buyer_snapshot?.country].some((country) =>
      typeof country !== "string" || !["de", "deutschland", "germany"].includes(country.trim().toLowerCase())) ||
    !invoice.items.length || invoice.items.some((item) => ![7, 19].includes(Number(item.tax_rate))))
    return "ZUGFeRD ist nur für gewöhnliche Inlandsrechnungen in EUR mit Aussteller und Empfänger in Deutschland sowie 7 % oder 19 % Umsatzsteuer verfügbar."
  if (settings?.discount || settings?.cash_discount || settings?.subject || settings?.header_text ||
    settings?.footer_text || settings?.contact_person || settings?.cost_center ||
    (settings?.payment_method ?? "bank_transfer") !== "bank_transfer" || settings?.language === "en" ||
    invoice.recipient?.address_extra || invoice.items.some((item) => item.discount || item.name))
    return "ZUGFeRD unterstützt derzeit keine Rabatte, Skonto, zusätzlichen Dokumenttexte, Positionstitel oder Adresszusätze. Sprache muss Deutsch und Zahlungsart Überweisung sein."
  return null
}

function sendErrorMessage(error: unknown): string {
  if (error instanceof InvoiceApiError) {
    switch (error.code) {
      case "missing_recipient":
        return "Es ist keine Empfängeradresse bekannt. Bitte eine Adresse eingeben oder die E-Mail am Kontakt pflegen."
      case "invalid_recipient":
        return "Eine der Adressen ist nicht gültig."
      case "recipient_not_allowed":
        return "Diese Adresse ist nicht freigegeben. Ohne Freigabe für freie Empfänger sind nur Adressen des Rechnungskontakts zulässig."
      case "copy_limit_exceeded":
        return `Höchstens ${COPY_LIMIT} Kopie-Adressen (CC und BCC zusammen).`
      case "duplicate_recipient":
        return "Eine Adresse kommt doppelt vor."
      case "unsupported_pdf_business_case":
        return "PDF ist für diese Angaben nicht freigegeben. Unterstützt wird der gewöhnliche Inlandsfall in EUR. Bitte Leistungs-, Länder- und Steuerangaben prüfen."
      case "invalid_invoice_format_options":
        return "Bitte Rechnungsformat, Inlandsfall und tatsächliche Zustimmung des Empfängers prüfen."
      case "pdf_transition_expired":
        return "Die zulässige Übergangsfrist für diese PDF-Rechnung ist nicht erfüllt. Bitte Rechnungs- und Leistungsdatum prüfen oder XRechnung wählen."
      case "seller_tax_id_required":
      case "missing_seller_tax_id":
        return MISSING_TAX_HINT
      case "invalid_seller_tax_id":
        return "Steuernummer oder USt-IdNr. des Ausstellers ist ungültig. Bitte korrigieren; Force umgeht keine ungültigen Angaben."
      case "force_requires_pdf":
        return "Force bei fehlender Steuerkennung ist nur für PDF verfügbar. Format, zutreffenden Inlandsfall und tatsächliche Empfängerzustimmung getrennt wählen."
      case "force_combination_unsupported":
        return "Force kann nicht mit dem Antrag auf Steuernummer oder dem Monatsleistungsauftrag kombiniert werden."
      case "force_invoice_only":
        return "Force ist nur beim Ausstellen einer Rechnung verfügbar, nicht für Angebote."
      case "owner_only":
        return "Nur der Owner darf eine Rechnung ohne Verkäufer-Steuerkennung ausstellen oder ihr Original versenden."
      case "invoice_format_not_supported":
        return "Das gewählte Rechnungsformat ist für diesen Vorgang nicht verfügbar. Bitte den gespeicherten Stand und die Formatangaben prüfen."
      case "invoice_locked":
      case "invoice_format_locked":
        return "Das ausgestellte Original kann nicht in ein anderes Format geändert werden. Bitte den gespeicherten Stand neu öffnen."
      case "invoice_original_missing":
      case "invoice_original_corrupt":
        return "Das archivierte Original fehlt oder seine Integrität konnte nicht bestätigt werden. Kein Versand möglich."
      case "future_service_requires_monthly_workflow":
        return "Zukünftige Leistungen benötigen den vorgesehenen Monatsleistungsablauf. Bitte die Leistungsangabe prüfen."
      case "invoice_not_sendable":
        return "Dieses Dokument kann nicht versandt werden."
      case "invoice_send_blocked":
        return "Ein früherer Versand ist noch nicht abgeschlossen. Bitte später erneut prüfen."
      case "idempotency_conflict":
        return "Dieser Auftrag wurde bereits mit anderen Angaben verwendet. Bitte den Dialog neu öffnen."
      case "email_daily_limit":
        return "Tageslimit für E-Mails erreicht. Bitte morgen erneut versuchen."
      case "email_send_failed":
        return "Der Versanddienst hat die E-Mail abgelehnt."
      case "email_delivery_state_unknown":
        return "Der Versanddienst hat nicht rechtzeitig geantwortet. Bitte den Versand später erneut prüfen, bevor du ihn wiederholst."
      default:
        if (error.code === "invoice_required_fields" && error.fields.some((field) =>
          (field.path === "seller_snapshot.tax_number" || field.path === "seller_snapshot.tax_id") &&
          field.code === "required" && field.requirement === "legal")) return MISSING_TAX_HINT
        if (error.status === 422)
          return "Die Rechnung ist unvollständig. Bitte Pflichtangaben im Entwurf prüfen."
        if (error.status === 409) return "Der Vorgang ist für diesen Rechnungsstand gesperrt. Bitte den gespeicherten Stand und die Format- und Steuerangaben prüfen."
        return error.message
    }
  }
  return invoiceError(error)
}

export function InvoiceSendDialog({
  invoice,
  open,
  onOpenChange,
  onSent,
  owner,
}: {
  invoice: Invoice
  open: boolean
  onOpenChange: (open: boolean) => void
  onSent: (invoice: Invoice) => void
  owner: InvoiceOwner
}) {
  const isQuote = invoice.document_type === "quote"
  const label = isQuote ? "Angebot" : "Rechnung"
  const isDraft = invoice.status === "draft" && !isQuote
  const resend = !isDraft && (invoice.pending_tax
    ? !!invoice.delivery_attempt
    : !!invoice.send_attempts?.length)
  const [format, setFormat] = useState<InvoiceFormat>(invoice.invoice_format ?? "xrechnung")
  const zugferdIssue = zugferdUnavailable(invoice)
  const [domesticConfirmed, setDomesticConfirmed] = useState(false)
  const [consent, setConsent] = useState(false)
  const [force, setForce] = useState(false)
  const session = authClient.useSession()
  const user = session.data?.user as { id?: string; tenantId?: string; role?: string; disabled?: boolean } | undefined
  const canForce = !session.error && !user?.disabled && user?.role === "owner" &&
    user.id === owner.userId && user.tenantId === owner.tenantId &&
    (!owner.sessionId || session.data?.session?.id === owner.sessionId)
  const missingSellerTaxId = [invoice.seller_snapshot?.tax_number, invoice.seller_snapshot?.tax_id]
    .every((value) => value == null || (typeof value === "string" && !value.trim()))
  const forceAvailable = isDraft && format === "pdf" && missingSellerTaxId
  const forceSelected = forceAvailable && canForce && force
  const [fields, setFields] = useState<Array<{ path: string; message: string }>>([])
  const [uncertain, setUncertain] = useState(false)
  const lock = useRef(false)
  const buyerEmail =
    typeof invoice.buyer_snapshot?.email === "string"
      ? invoice.buyer_snapshot.email.trim()
      : ""
  // Eine Nonce pro Dialog-Öffnung: Wiederholen innerhalb desselben Dialogs
  // ist damit idempotent, ein neuer Versand bekommt einen neuen Schlüssel.
  const [idempotencyKey] = useState(() => crypto.randomUUID())
  const [to, setTo] = useState("")
  const [cc, setCc] = useState("")
  const [bcc, setBcc] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const toList = to.trim() ? [to.trim()] : []
  const ccList = splitAddresses(cc)
  const bccList = splitAddresses(bcc)
  const all = [...toList, ...ccList, ...bccList]

  const issue =
    firstFormatIssue(toList) ??
    firstFormatIssue(ccList) ??
    firstFormatIssue(bccList) ??
    firstDuplicate(all) ??
    (ccList.length + bccList.length > COPY_LIMIT
      ? `Höchstens ${COPY_LIMIT} Kopie-Adressen (CC und BCC zusammen).`
      : null) ??
    (!toList.length && !buyerEmail
      ? "Weder Kontakt-E-Mail noch Empfänger angegeben."
      : null)

  const formatIssue = isDraft && format === "pdf" && (!domesticConfirmed || !consent)
    ? "Für PDF bitte den zutreffenden Inlandsfall und die tatsächlich vorliegende Empfängerzustimmung bestätigen."
    : isDraft && format === "zugferd" ? zugferdIssue : null

  async function send(finalizeOnly = false) {
    if (lock.current || uncertain || formatIssue || (!finalizeOnly && issue)) return
    lock.current = true
    setBusy(true)
    setError(null)
    setFields([])
    let submitted = false
    try {
      await currentInvoiceOwner(owner.userId, owner)
      const body: Record<string, unknown> = finalizeOnly ? {} : { idempotency_key: idempotencyKey }
      if (isDraft) {
        body.format = format
        if (forceSelected) body.force = true
        if (format === "pdf") {
          body.business_case = "domestic-standard"
          body.recipient_consent = true
        }
      }
      if (!finalizeOnly) {
        if (toList.length) body.to = toList[0]
        if (ccList.length) body.cc = ccList
        if (bccList.length) body.bcc = bccList
      }
      submitted = true
      await invoiceRequest<unknown>(
        `/v1/invoices/${encodeURIComponent(invoice.id)}/${finalizeOnly ? "finalize" : "send"}`,
        { method: "POST", body },
      )
      const saved = await invoiceRequest<Invoice>(`/v1/invoices/${encodeURIComponent(invoice.id)}`)
      await currentInvoiceOwner(owner.userId, owner)
      const expectedFormat = isDraft ? format : invoice.invoice_format
      const sendAttempt = saved.pending_tax ? saved.delivery_attempt : saved.send_attempts?.find((attempt) => attempt.idempotency_key === idempotencyKey)
      const forceExpected = forceSelected && (saved.gross_total ?? 0) > 2500000 &&
        [saved.seller_snapshot?.tax_number, saved.seller_snapshot?.tax_id]
          .every((value) => value == null || (typeof value === "string" && !value.trim()))
      if (saved.id !== invoice.id || !saved.pdf_sha256 || saved.status === "draft" ||
        (!isDraft && (saved.pdf_sha256 !== invoice.pdf_sha256 || (saved.xml_sha256 ?? null) !== (invoice.xml_sha256 ?? null))) ||
        (expectedFormat && saved.invoice_format !== expectedFormat) ||
        (!isQuote && (expectedFormat === "xrechnung" || expectedFormat === "zugferd") && !saved.xml_sha256) ||
        (expectedFormat === "pdf" && (saved.xml_sha256 || saved.pdf_business_case !== "domestic-standard" || saved.pdf_recipient_consent !== true)) ||
        (forceExpected && (saved.pending_tax?.mode !== "owner_force" || saved.pending_tax.override_reason_code !== "missing_seller_tax_id" ||
          !saved.pending_tax.accepted_at || !saved.pending_tax.accepted_by || !saved.pending_tax.completion_due_date || saved.tax_completion_status !== "needs_supplement")) ||
        (!finalizeOnly && (sendAttempt?.idempotency_key !== idempotencyKey || sendAttempt.status !== "provider_accepted" ||
          (saved.pending_tax && saved.delivery_status !== "provider_accepted"))))
        throw new Error("Der gelesene Stand bestätigt diesen Auftrag noch nicht. Bitte den gespeicherten Stand prüfen, nicht erneut senden.")
      toast.add({
        title: finalizeOnly ? "Rechnung finalisiert" : "Vom Versanddienst angenommen",
        description: saved.pending_tax && saved.tax_completion_status !== "provider_accepted"
          ? `${saved.tax_completion_status === "needs_supplement" ? "Steuerkennung muss nachträglich ergänzt werden." : "Steuerergänzung noch offen."} ${finalizeOnly ? "Keine E-Mail versandt." : "Annahme ist kein Zustellnachweis."}`
          : finalizeOnly ? "Original gespeichert. Es wurde keine E-Mail versandt." : "Die Annahme bestätigt noch keine Zustellung.",
        type: "success",
        timeout: 5000,
      })
      onOpenChange(false)
      onSent(saved)
    } catch (cause) {
      setError(sendErrorMessage(cause))
      if (cause instanceof InvoiceApiError) setFields(cause.fields)
      // Never repeat an uncertain write, including finalization before a failed send.
      if (submitted) setUncertain(true)
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(value) => { if (!busy) onOpenChange(value) }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{isDraft ? "Rechnung ausstellen und versenden" : resend ? `${label} erneut versenden` : `${label} versenden`}</DialogTitle>
          <DialogDescription>
            {buyerEmail
              ? `Ohne abweichende Eingabe geht die E-Mail an ${buyerEmail}.`
              : "Es ist keine Kontakt-E-Mail hinterlegt. Bitte einen Empfänger angeben."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            void send()
          }}
        >
          {isDraft ? (
            <FieldSet disabled={busy || uncertain} className="gap-3">
              <FieldLegend>Rechnungsformat</FieldLegend>
              <InvoiceSelect id="invoice-send-format" label="Format beim Ausstellen" value={format}
                onValue={(value) => { if (value === "pdf" || value === "xrechnung" || (value === "zugferd" && !zugferdIssue)) { setFormat(value); setForce(false) } }}
                issues={[]} disabled={busy || uncertain}
                options={[{ value: "pdf", label: "PDF-Rechnung, ohne XRechnung" }, { value: "xrechnung", label: "XRechnung mit PDF und XML" }, { value: "zugferd", label: "ZUGFeRD, PDF mit eingebettetem XML", disabled: !!zugferdIssue }]} />
              <FieldDescription>Das Format wird beim Ausstellen festgelegt. Ein ausgestelltes Original bleibt unverändert.</FieldDescription>
              {zugferdIssue && <FieldDescription>{zugferdIssue}</FieldDescription>}
              {format === "zugferd" && <FieldDescription>ZUGFeRD EN 16931 enthält die Rechnungsdaten als XML im PDF. Versandt wird eine einzige Rechnungsdatei, kein separates Rechnungs-XML. Pflichtangaben und Leistungsdaten werden beim Ausstellen geprüft.</FieldDescription>}
              {format === "pdf" && <FieldGroup className="gap-3">
                <Field orientation="horizontal">
                  <Checkbox id="invoice-pdf-domestic" checked={domesticConfirmed} onCheckedChange={setDomesticConfirmed} disabled={busy || uncertain} />
                  <FieldLabel htmlFor="invoice-pdf-domestic">Gewöhnlicher Inlandsfall in EUR mit Aussteller und Empfänger in Deutschland.</FieldLabel>
                </Field>
                <Field orientation="horizontal">
                  <Checkbox id="invoice-pdf-consent" checked={consent} onCheckedChange={setConsent} disabled={busy || uncertain} />
                  <FieldLabel htmlFor="invoice-pdf-consent">Der Empfänger hat der elektronischen PDF-Rechnung zugestimmt.</FieldLabel>
                </Field>
                <FieldDescription>Nur bestätigen, wenn dies tatsächlich zutrifft. Steuerangaben, Pflichtfelder und die zulässige PDF-Frist werden weiter geprüft. Es wird keine XRechnung erzeugt oder versandt.</FieldDescription>
              </FieldGroup>}
              {forceAvailable && <Field orientation="horizontal" data-disabled={!canForce || busy || uncertain}>
                <Checkbox id="invoice-force-tax" checked={forceSelected} onCheckedChange={setForce}
                  disabled={!canForce || busy || uncertain} aria-describedby="invoice-force-tax-description" />
                <FieldContent>
                  <FieldLabel htmlFor="invoice-force-tax">Unvollständige Rechnung ausstellen erzwingen</FieldLabel>
                  <FieldDescription id="invoice-force-tax-description">Steuernummer oder USt-IdNr. fehlt. Ich möchte trotzdem ausstellen. Die Steuerkennung muss später ergänzt werden; dies bestätigt keine gesetzliche Ausnahme. Nur für Owner.</FieldDescription>
                </FieldContent>
              </Field>}
            </FieldSet>
          ) : <p className="text-sm text-muted-foreground">{isQuote || invoice.invoice_format === "pdf" ? "Versand des unveränderten Original-PDFs, ohne XRechnung." : invoice.invoice_format === "zugferd" ? "Versand des unveränderten ZUGFeRD-Originals als PDF mit eingebettetem XML. Kein separates Rechnungs-XML als E-Mail-Anhang." : "Versand der unveränderten PDF- und XRechnung-Originale."}</p>}
          {!isDraft && invoice.pending_tax && invoice.tax_completion_status !== "provider_accepted" &&
            <p className="text-sm text-muted-foreground">Die Steuerergänzung ist noch offen. Das archivierte Original bleibt unverändert.</p>}
          <div className="flex flex-col gap-2">
            <Label htmlFor="invoice-send-to">Empfänger</Label>
            <Input
              id="invoice-send-to"
              type="email"
              autoComplete="email"
              spellCheck={false}
              placeholder={buyerEmail || "name@example.de"}
              value={to}
              disabled={busy || uncertain}
              onChange={(event) => setTo(event.target.value)}
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="invoice-send-cc">Kopie (CC)</Label>
            <Input
              id="invoice-send-cc"
              type="text"
              spellCheck={false}
              placeholder="Komma-getrennt, sichtbar im E-Mail-Kopf"
              value={cc}
              disabled={busy || uncertain}
              onChange={(event) => setCc(event.target.value)}
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="invoice-send-bcc">Verdeckte Kopie (BCC)</Label>
            <Input
              id="invoice-send-bcc"
              type="text"
              spellCheck={false}
              placeholder="Komma-getrennt, nicht sichtbar"
              value={bcc}
              disabled={busy || uncertain}
              onChange={(event) => setBcc(event.target.value)}
            />
            <p className="text-sm text-muted-foreground">
              CC und BCC zusammen höchstens {COPY_LIMIT} Adressen.
            </p>
          </div>
          {(issue || formatIssue) && (
            <Alert variant="destructive">
              <AlertTitle>Eingabe unvollständig</AlertTitle>
              <AlertDescription>{formatIssue || issue}</AlertDescription>
            </Alert>
          )}
          {error && (
            <Alert variant="destructive">
              <AlertTitle>Auftrag nicht bestätigt</AlertTitle>
              <AlertDescription>
                {error}
                {fields.length > 0 && <ul className="list-disc pl-4">{fields.map((field, index) => <li key={`${field.path}:${index}`}>{field.message}</li>)}</ul>}
                {uncertain && <p>Die Rechnung kann bereits finalisiert sein. Dialog schließen und den aktuellen Rechnungsstand erneut öffnen, bevor ein neuer Auftrag erteilt wird.</p>}
              </AlertDescription>
            </Alert>
          )}
          <DialogFooter className="flex-wrap">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => onOpenChange(false)}
            >
              Abbrechen
            </Button>
            {isDraft && <Button type="button" variant="outline" className="h-auto min-h-8 whitespace-normal" disabled={busy || uncertain || !!formatIssue} onClick={() => void send(true)}>{forceSelected ? "Unvollständig ausstellen" : "Nur finalisieren"}</Button>}
            <Button type="submit" className="h-auto min-h-8 whitespace-normal" disabled={busy || uncertain || !!issue || !!formatIssue}>
              {busy ? (
                <Spinner data-icon="inline-start" />
              ) : null}
              {busy ? "Wird verarbeitet …" : forceSelected ? "Unvollständig ausstellen und versenden" : isDraft ? "Ausstellen und versenden" : resend ? "Erneut versenden" : "Versenden"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}