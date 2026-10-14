"use client"

import { useRef, useState } from "react"

import { toast } from "@/components/ui/toast"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet, FieldTitle } from "@/components/ui/field"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer"
import { Input } from "@/components/ui/input"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Separator } from "@/components/ui/separator"
import { PlusIcon, SendIcon } from "lucide-react"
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
      ? "Gib eine Empfängeradresse ein."
      : null)

  const formatIssue = isDraft && format === "pdf" && (!domesticConfirmed || !consent)
    ? "Für PDF bestätige beide Punkte unter dem Format."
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
        title: finalizeOnly ? "Ausgestellt" : isDraft ? "Ausgestellt und gesendet" : "Gesendet",
        description: saved.pending_tax && saved.tax_completion_status !== "provider_accepted"
          ? `${saved.tax_completion_status === "needs_supplement" ? "Steuerkennung später ergänzen." : "Steuerergänzung noch offen."} ${finalizeOnly ? "Keine E-Mail gesendet." : "Der Versanddienst hat die E-Mail angenommen."}`
          : finalizeOnly ? "Keine E-Mail gesendet." : "Der Versanddienst hat die E-Mail angenommen.",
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

  const formatOptions = [
    { value: "xrechnung", title: "XRechnung", description: "PDF und XML, Standard für E-Rechnungen." },
    { value: "zugferd", title: "ZUGFeRD", description: zugferdIssue ?? "Ein PDF mit eingebettetem XML.", disabled: !!zugferdIssue },
    { value: "pdf", title: "Nur PDF", description: "Nur mit Zustimmung des Empfängers, ohne XML." },
  ] as const
  const locked = busy || uncertain
  return (
    <Drawer
      open={open}
      swipeDirection="right"
      onOpenChange={(next, details) => {
        if (!next && busy) details.cancel()
        else onOpenChange(next)
      }}
    >
      <DrawerContent className="h-dvh w-full max-w-full sm:w-[min(54rem,calc(100vw-3rem))] motion-reduce:transition-none">
        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault()
            void send()
          }}
        >
          <DrawerHeader className="gap-1 p-4 sm:p-6">
            <DrawerTitle className="text-lg">{isDraft ? "Rechnung ausstellen" : resend ? `${label} erneut senden` : `${label} senden`}</DrawerTitle>
            <DrawerDescription>
              {buyerEmail
                ? `Geht an ${buyerEmail}, wenn du keine andere Adresse einträgst.`
                : "Beim Kunden ist keine E-Mail hinterlegt. Trag eine Adresse ein."}
            </DrawerDescription>
          </DrawerHeader>
          <Separator />
          <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4 sm:p-6 *:w-full *:max-w-xl">
            {isDraft ? (
              <FieldSet disabled={locked} className="gap-3">
                <FieldLegend variant="label">Format</FieldLegend>
                <RadioGroup
                  value={format}
                  disabled={locked}
                  onValueChange={(value) => {
                    if (value === "pdf" || value === "xrechnung" || (value === "zugferd" && !zugferdIssue)) {
                      setFormat(value)
                      setForce(false)
                    }
                  }}
                >
                  {formatOptions.map((option) => (
                    <FieldLabel key={option.value} htmlFor={`invoice-send-format-${option.value}`}>
                      <Field orientation="horizontal" data-disabled={"disabled" in option && option.disabled ? true : undefined}>
                        <FieldContent>
                          <FieldTitle>{option.title}</FieldTitle>
                          <FieldDescription>{option.description}</FieldDescription>
                        </FieldContent>
                        <RadioGroupItem
                          id={`invoice-send-format-${option.value}`}
                          value={option.value}
                          disabled={locked || ("disabled" in option && option.disabled)}
                        />
                      </Field>
                    </FieldLabel>
                  ))}
                </RadioGroup>
                {format === "pdf" && <FieldGroup className="gap-3">
                  <Field orientation="horizontal">
                    <Checkbox id="invoice-pdf-domestic" checked={domesticConfirmed} onCheckedChange={setDomesticConfirmed} disabled={locked} />
                    <FieldLabel htmlFor="invoice-pdf-domestic" className="font-normal">Inlandsfall in EUR, Aussteller und Empfänger in Deutschland</FieldLabel>
                  </Field>
                  <Field orientation="horizontal">
                    <Checkbox id="invoice-pdf-consent" checked={consent} onCheckedChange={setConsent} disabled={locked} />
                    <FieldLabel htmlFor="invoice-pdf-consent" className="font-normal">Der Empfänger hat einer PDF-Rechnung zugestimmt</FieldLabel>
                  </Field>
                </FieldGroup>}
                {forceAvailable && <Field orientation="horizontal" data-disabled={!canForce || locked}>
                  <Checkbox id="invoice-force-tax" checked={forceSelected} onCheckedChange={setForce}
                    disabled={!canForce || locked} aria-describedby="invoice-force-tax-description" />
                  <FieldContent>
                    <FieldLabel htmlFor="invoice-force-tax">Ohne Steuerkennung ausstellen</FieldLabel>
                    <FieldDescription id="invoice-force-tax-description">Steuernummer oder USt-IdNr. fehlt. Du musst sie später über eine Steuerergänzung nachreichen. Nur für Owner.</FieldDescription>
                  </FieldContent>
                </Field>}
                <FieldDescription>Das Format lässt sich nach dem Ausstellen nicht mehr ändern.</FieldDescription>
              </FieldSet>
            ) : <p className="text-sm text-muted-foreground">{isQuote || invoice.invoice_format === "pdf" ? "Anhang: das Original-PDF." : invoice.invoice_format === "zugferd" ? "Anhang: das ZUGFeRD-PDF mit eingebettetem XML." : "Anhang: Original-PDF und XRechnung-XML."}</p>}
            {!isDraft && invoice.pending_tax && invoice.tax_completion_status !== "provider_accepted" &&
              <p className="text-sm text-muted-foreground">Die Steuerergänzung ist noch offen.</p>}
            <FieldGroup className="gap-4">
              <Field data-disabled={locked || undefined}>
                <FieldLabel htmlFor="invoice-send-to">An</FieldLabel>
                <Input
                  id="invoice-send-to"
                  type="email"
                  autoComplete="email"
                  spellCheck={false}
                  placeholder={buyerEmail || "name@firma.de"}
                  value={to}
                  disabled={locked}
                  onChange={(event) => setTo(event.target.value)}
                />
              </Field>
              <Collapsible defaultOpen={!!(cc || bcc)}>
                <CollapsibleTrigger render={<Button type="button" variant="ghost" size="sm" className="-ml-2 w-fit" />}>
                  <PlusIcon data-icon="inline-start" />Kopie (CC, BCC)
                </CollapsibleTrigger>
                <CollapsibleContent className="flex flex-col gap-4 pt-3">
                  <Field data-disabled={locked || undefined}>
                    <FieldLabel htmlFor="invoice-send-cc">CC</FieldLabel>
                    <Input
                      id="invoice-send-cc"
                      type="text"
                      spellCheck={false}
                      placeholder="Mehrere mit Komma trennen"
                      value={cc}
                      disabled={locked}
                      onChange={(event) => setCc(event.target.value)}
                    />
                  </Field>
                  <Field data-disabled={locked || undefined}>
                    <FieldLabel htmlFor="invoice-send-bcc">BCC</FieldLabel>
                    <Input
                      id="invoice-send-bcc"
                      type="text"
                      spellCheck={false}
                      placeholder="Für andere Empfänger unsichtbar"
                      value={bcc}
                      disabled={locked}
                      onChange={(event) => setBcc(event.target.value)}
                    />
                    <FieldDescription>CC und BCC zusammen höchstens {COPY_LIMIT} Adressen.</FieldDescription>
                  </Field>
                </CollapsibleContent>
              </Collapsible>
            </FieldGroup>
            {(issue || formatIssue) && (to || cc || bcc || formatIssue) && (
              <Alert role="note">
                <AlertTitle>Noch nicht bereit</AlertTitle>
                <AlertDescription>{formatIssue || issue}</AlertDescription>
              </Alert>
            )}
            {error && (
              <Alert variant="destructive">
                <AlertTitle>{uncertain ? "Ergebnis unklar" : "Nicht ausgeführt"}</AlertTitle>
                <AlertDescription>
                  {error}
                  {fields.length > 0 && <ul className="list-disc pl-4">{fields.map((field, index) => <li key={`${field.path}:${index}`}>{field.message}</li>)}</ul>}
                  {uncertain && <p>Die Rechnung ist eventuell schon ausgestellt. Schließ dieses Fenster und öffne die Rechnung neu, bevor du es nochmal versuchst.</p>}
                </AlertDescription>
              </Alert>
            )}
          </div>
          <Separator />
          <DrawerFooter className="flex-row flex-wrap justify-end gap-2 p-4 sm:px-6">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => onOpenChange(false)}
            >
              {uncertain ? "Schließen" : "Abbrechen"}
            </Button>
            {isDraft && <Button type="button" variant="outline" className="h-auto min-h-8 whitespace-normal" disabled={locked || !!formatIssue} onClick={() => void send(true)}>{forceSelected ? "Ohne Steuerkennung ausstellen" : "Nur ausstellen"}</Button>}
            <Button type="submit" className="h-auto min-h-8 whitespace-normal" disabled={locked || !!issue || !!formatIssue}>
              {busy ? <Spinner data-icon="inline-start" /> : <SendIcon data-icon="inline-start" />}
              {isDraft ? "Ausstellen und senden" : resend ? "Erneut senden" : "Senden"}
            </Button>
          </DrawerFooter>
        </form>
      </DrawerContent>
    </Drawer>
  )
}
