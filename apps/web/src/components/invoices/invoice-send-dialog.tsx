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
import Link from "@/lib/navigation"
import { isGermany, sellerDataGaps, todayIso, type Invoice, type InvoiceFormat } from "@/lib/invoices"
import { useSession } from "@/lib/use-session"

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

const MISSING_TAX_HINT = "Im Firmenprofil fehlt die Steuernummer oder USt-IdNr. Ergänze sie oder stelle die Rechnung als PDF ohne Steuernummer aus (nur Inhaber)."

const PDF_LIMIT_DATE = "2026-12-31"
const SMALL_INVOICE_GROSS = 2500000 // 250 € in SCALE=4 minor units

/**
 * Inlandsfall aus den Daten: Aussteller und Empfänger in Deutschland, EUR,
 * Umsatzsteuer im Inland. "unknown" heißt, ein Land fehlt noch.
 */
function domesticCase(invoice: Invoice): { state: "yes" | "no" | "unknown"; reason?: string } {
  const settings = invoice.document_settings
  if ((settings?.currency ?? "EUR") !== "EUR") return { state: "no", reason: "Die Rechnung ist nicht in EUR." }
  if (!["domestic", "small_business"].includes(settings?.tax_regime ?? "domestic")) return { state: "no", reason: "Die Rechnung weist keine deutsche Umsatzsteuer aus." }
  const countries = [invoice.seller_snapshot?.country, ...(domesticSupply(invoice) ? [] : [invoice.buyer_snapshot?.country])]
  if (countries.some((country) => typeof country === "string" && country.trim() && !isGermany(country)))
    return { state: "no", reason: "Aussteller oder Empfänger sitzt nicht in Deutschland." }
  if (!countries.every(isGermany)) return { state: "unknown", reason: "Beim Aussteller oder Empfänger fehlt das Land." }
  return { state: "yes" }
}

/** Kleinunternehmer mit bestätigtem Leistungsort Deutschland. */
const domesticSupply = (invoice: Invoice) =>
  invoice.document_settings?.tax_regime === "small_business" && invoice.document_settings.place_of_supply === "domestic"

const paymentLimitLabels: Partial<Record<string, string>> = {
  credit_card: "Kreditkarte",
  paypal: "Online-Zahlung",
  netting: "Verrechnung",
  cheque: "Scheck",
}

const buyerText = (invoice: Invoice, ...keys: string[]) => {
  for (const key of keys) {
    const value = invoice.buyer_snapshot?.[key]
    if (typeof value === "string" && value.trim()) return value.trim()
  }
  return ""
}

/**
 * Echte Grenzen von ZUGFeRD und XRechnung (gleiche Regeln wie die API).
 * Titel, Rabatte, Texte, Skonto, Ansprechperson, Kostenstelle des Kunden, Referenz,
 * Englisch und Adresszusatz bilden beide Formate ab.
 */
function xmlIssue(invoice: Invoice, format: "zugferd" | "xrechnung"): string | null {
  if (format === "zugferd" && (invoice.document_type !== "invoice" || invoice.monthly_service || invoice.pending_tax))
    return "Nicht für Angebote, registrierte Monatsleistungen und Rechnungen mit offener Steuerergänzung."
  const settings = invoice.document_settings
  const smallBusiness = settings?.tax_regime === "small_business"
  const abroadOpen = smallBusiness && !!buyerText(invoice, "country") && !isGermany(invoice.buyer_snapshot?.country) && !domesticSupply(invoice)
  const payment = settings?.payment_method ?? "bank_transfer"
  const countries = [invoice.seller_snapshot?.country, invoice.buyer_snapshot?.country]
  const limits = [
    (settings?.currency ?? "EUR") !== "EUR" ? "Fremdwährung" : null,
    (settings?.tax_regime ?? "domestic") !== "domestic" && !smallBusiness ? "Steuerregelung ohne deutsche Umsatzsteuer" : null,
    !smallBusiness && invoice.items.some((item) => item.tax_rate != null && item.tax_rate !== "" && Number(item.tax_rate) === 0) ? "Steuersatz 0 %" : null,
    paymentLimitLabels[payment] ?? null,
    payment === "direct_debit" ? "Lastschrift (ohne Mandatsreferenz und Gläubiger-ID nur als PDF)" : null,
    format === "zugferd" && !smallBusiness && countries.some((country) => typeof country === "string" && country.trim() && !isGermany(country))
      ? "Aussteller oder Empfänger außerhalb Deutschlands" : null,
  ].filter((entry): entry is string => !!entry)
  if (abroadOpen) return "Der Kunde sitzt im Ausland. Bestätige im Entwurf unter „Weitere Optionen“, dass der Ort der Leistung Deutschland ist."
  const missing = (format === "xrechnung" ? [
    buyerText(invoice, "buyer_reference", "leitweg_id", "leitwegid", "reference") ? null : "Referenz oder Leitweg-ID",
    buyerText(invoice, "email") ? null : "E-Mail-Adresse des Kunden",
  ] : [
    countries.some((country) => typeof country !== "string" || !country.trim()) ? "Land bei Aussteller oder Empfänger" : null,
  ]).filter((entry): entry is string => !!entry)
  return [
    limits.length ? `Nicht möglich mit: ${limits.join(", ")}.` : null,
    missing.length ? `Es fehlt: ${missing.join(", ")}.` : null,
  ].filter(Boolean).join(" ") || null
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
        return "PDF ist für diese Angaben nicht freigegeben. Unterstützt wird der gewöhnliche Inlandsfall in EUR. Bitte Leistungszeit, Länder und Steuersätze prüfen."
      case "invalid_invoice_format_options":
        return "Bitte Format und Zustimmung des Empfängers prüfen."
      case "eu_reverse_charge_requirements":
        return "Für die Reverse-Charge-Rechnung fehlen Angaben: USt-IdNr. von Aussteller und Empfänger, Empfänger in einem anderen EU-Land und 0 % mit Hinweis auf allen Positionen."
      case "eu_reverse_charge_business_case_required":
        return "Diese Rechnung ist als EU-Reverse-Charge erfasst und wird derzeit über API oder CLI mit business_case eu-reverse-charge ausgestellt."
      case "eu_reverse_charge_format_unsupported":
        return "EU-Reverse-Charge-Rechnungen gehen als ZUGFeRD oder PDF, nicht als XRechnung."
      case "eu_reverse_charge_tax_regime_conflict":
        return "Die gespeicherte Steuerregelung passt nicht zu einer EU-Reverse-Charge-Rechnung."
      case "small_business_invoice_requirements":
        return "Als Kleinunternehmer geht die Rechnung nur in EUR und mit 0 % auf allen Positionen. Bei Kunden im Ausland muss der Ort der Leistung Deutschland sein."
      case "small_business_profile_required":
        return "Zum Leistungsdatum ist dein Unternehmen nicht als Kleinunternehmer hinterlegt. Bitte Datum oder Unternehmen prüfen."
      case "small_business_taxed_line":
        return "Laut Unternehmensprofil bist du Kleinunternehmer. Setze die Umsatzsteuer der Positionen auf 0 %."
      case "small_business_abroad_unsupported":
        return "Als Kleinunternehmer gehen Dienstleistungen an Firmen im Ausland noch nicht."
      case "small_business_monthly_services_unsupported":
        return "Monatsleistungen gehen für Kleinunternehmer noch nicht."
      case "pdf_transition_expired":
        return "Seit 1.1.2027 gehen Rechnungen über 250 € brutto nicht mehr als reines PDF. Bitte XRechnung oder ZUGFeRD wählen."
      case "seller_tax_id_required":
      case "missing_seller_tax_id":
        return MISSING_TAX_HINT
      case "invalid_seller_tax_id":
        return "Steuernummer oder USt-IdNr. im Firmenprofil ist ungültig. Bitte im Firmenprofil korrigieren."
      case "invalid_force":
        return "Die Auswahl „Ohne Steuernummer ausstellen“ war ungültig. Bitte den Dialog neu öffnen."
      case "force_requires_pdf":
        return "Ohne Steuernummer geht das Ausstellen nur als PDF."
      case "force_combination_unsupported":
        return "Ohne Steuernummer ausstellen geht nicht zusammen mit einer Monatsleistung."
      case "force_invoice_only":
        return "Ohne Steuernummer ausstellen geht nur bei Rechnungen, nicht bei Angeboten."
      case "owner_only":
        return "Nur der Inhaber darf ohne Steuernummer ausstellen oder dieses Original versenden."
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
      case "unsupported_cross_border_tax_case":
        return "ZUGFeRD geht nur, wenn Aussteller und Empfänger in Deutschland sitzen. Bitte die Länder prüfen oder ein anderes Format wählen."
      case "zugferd_invoice_only":
        return "ZUGFeRD gibt es nur für Rechnungen."
      case "missing_buyer_reference":
        return "Für XRechnung fehlt die Referenz oder Leitweg-ID. Trag sie im Entwurf unter „Weitere Optionen“ ein."
      case "missing_seller_email":
        return "Im Firmenprofil fehlt die E-Mail-Adresse. Sie ist bei E-Rechnungen Pflicht."
      case "missing_seller_phone":
        return "Im Firmenprofil fehlt die Telefonnummer. Sie ist bei E-Rechnungen Pflicht."
      case "missing_seller_address":
        return "Im Firmenprofil fehlt die Anschrift. Ergänze sie im Firmenprofil."
      case "missing_seller_iban":
        return "Im Firmenprofil fehlt die IBAN, auf die dein Kunde überweist. Trag sie unter „Konto auf Rechnungen“ ein oder wähle im Entwurf eine andere Zahlungsart."
      case "bad_seller_iban":
        return "Die IBAN im Firmenprofil ist ungültig. Bitte unter „Konto auf Rechnungen“ korrigieren."
      case "missing_buyer_address":
        return "Beim Kunden fehlt die Anschrift. Bitte im Entwurf ergänzen."
      case "invalid_invoice_email":
        return "Eine E-Mail-Adresse im Firmenprofil oder beim Kunden ist ungültig."
      case "invoice_logo_invalid_reference":
        return "Das Logo im Firmenprofil fehlt oder ist beschädigt. Lade es im Firmenprofil neu hoch oder entferne es."
      case "invoice_not_sendable":
        return "Dieses Dokument kann nicht versendet werden."
      case "invoice_send_blocked":
        return "Ein früherer Versand läuft noch. Bitte später erneut prüfen."
      case "idempotency_conflict":
        return "Dieser Versand wurde schon mit anderen Angaben gestartet. Bitte den Dialog neu öffnen."
      case "email_daily_limit":
        return "Tageslimit für E-Mails erreicht. Bitte morgen erneut versuchen."
      case "email_send_failed":
        return "Der Versanddienst hat die E-Mail abgelehnt."
      case "email_delivery_state_unknown":
        return "Ob die E-Mail rausging, ist unklar. Prüf den Versandstatus der Rechnung, bevor du erneut sendest."
      default:
        if (error.code === "invoice_required_fields" && error.fields.some((field) =>
          (field.path === "seller_snapshot.tax_number" || field.path === "seller_snapshot.tax_id") &&
          field.code === "required" && field.requirement === "legal")) return MISSING_TAX_HINT
        if (error.status === 422)
          return "Die Rechnung ist unvollständig. Bitte Pflichtangaben im Entwurf prüfen."
        if (error.status === 409) return "Der Vorgang ist für diesen Rechnungsstand gesperrt. Bitte den gespeicherten Stand, das Format und die Steuersätze prüfen."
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
  const domestic = domesticCase(invoice)
  // PDF über 250 € brutto nur mit Rechnungsdatum bis 31.12.2026 (API-Regel).
  const pdfExpired = invoice.document_settings?.tax_regime !== "small_business" && (invoice.issue_date ?? todayIso()) > PDF_LIMIT_DATE &&
    (invoice.gross_total ?? 0) > SMALL_INVOICE_GROSS
  const formatIssues: Record<InvoiceFormat, string | null> = {
    zugferd: xmlIssue(invoice, "zugferd"),
    xrechnung: xmlIssue(invoice, "xrechnung"),
    pdf: pdfExpired ? "Über 250 € brutto ab 2027 nicht mehr als reines PDF."
      : domestic.state === "no" ? `Nur bei Inlandsrechnungen. ${domestic.reason}` : null,
  }
  // ZUGFeRD ist immer der Vorschlag, auch wenn ein Entwurf ein anderes Format
  // gespeichert hat (der Dialog sendet das Format ausdrücklich). Nur eine echte
  // Grenze lässt auf die nächste mögliche Option ausweichen.
  const suggested: InvoiceFormat =
    (["zugferd", "xrechnung", "pdf"] as const).find((option) => !formatIssues[option]) ?? "zugferd"
  const [chosenFormat, setFormat] = useState<InvoiceFormat | null>(null)
  const format: InvoiceFormat = isDraft ? (chosenFormat ?? suggested) : (invoice.invoice_format ?? "xrechnung")
  const [domesticConfirmed, setDomesticConfirmed] = useState(false)
  const [consent, setConsent] = useState(false)
  const [force, setForce] = useState(false)
  const session = useSession()
  const user = session.data?.user as { id?: string; tenantId?: string; role?: string; disabled?: boolean } | undefined
  const canForce = !user?.disabled && user?.role === "owner" &&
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

  // A plain PDF needs less; the server checks what applies to it.
  const profileGaps = isDraft && format !== "pdf"
    ? sellerDataGaps(invoice.seller_snapshot ?? {}, invoice.document_settings?.payment_method) : []
  const formatIssue = !isDraft ? null
    : formatIssues[format]
      ?? (profileGaps.length ? `Im Firmenprofil fehlt: ${profileGaps.join(", ")}.` : null)
      ?? (format === "pdf" && domestic.state === "unknown" && !domesticConfirmed ? "Bestätige den Inlandsfall unter dem Format." : null)
      ?? (format === "pdf" && !consent ? "Bestätige die Zustimmung des Empfängers zur PDF-Rechnung." : null)

  async function send(finalizeOnly = false) {
    if (lock.current || uncertain || formatIssue || (!finalizeOnly && issue)) return
    lock.current = true
    setBusy(true)
    setError(null)
    setFields([])
    let submitted = false
    let posted = false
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
      posted = true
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
        throw new Error("Ob die Rechnung ausgestellt und gesendet wurde, ist noch unklar. Öffne sie neu und prüf den Stand, bevor du erneut sendest.")
      toast.add({
        title: finalizeOnly ? "Ausgestellt" : isDraft ? "Ausgestellt und gesendet" : "Gesendet",
        description: saved.pending_tax && saved.tax_completion_status !== "provider_accepted"
          ? `${saved.tax_completion_status === "needs_supplement" ? "Steuernummer später ergänzen." : "Steuerergänzung noch offen."} ${finalizeOnly ? "Keine E-Mail gesendet." : "E-Mail wurde versendet."}`
          : finalizeOnly ? "Keine E-Mail gesendet." : "E-Mail wurde versendet.",
        type: "success",
        timeout: 5000,
      })
      onOpenChange(false)
      onSent(saved)
    } catch (cause) {
      setError(sendErrorMessage(cause))
      if (cause instanceof InvoiceApiError) setFields(cause.fields)
      // Never repeat an uncertain write, including finalization before a failed send.
      // A definite rejection (same status list as the editor) executed nothing.
      const rejected = !posted && cause instanceof InvoiceApiError && [400, 401, 403, 404, 409, 422].includes(cause.status)
      if (submitted && !rejected) setUncertain(true)
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  const formatOptions = [
    { value: "zugferd", title: "ZUGFeRD", description: formatIssues.zugferd ?? "PDF mit eingebetteten Rechnungsdaten. Standard.", disabled: !!formatIssues.zugferd },
    { value: "xrechnung", title: "XRechnung", description: formatIssues.xrechnung ?? "Rechnungsdaten als XML, für Behörden mit Leitweg-ID. Dazu ein PDF zur Ansicht.", disabled: !!formatIssues.xrechnung },
    { value: "pdf", title: "Nur PDF", description: formatIssues.pdf ?? "Ohne eingebettete Rechnungsdaten, nur mit Zustimmung des Empfängers. Über 250 € brutto nur bis 31.12.2026.", disabled: !!formatIssues.pdf },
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
                    const next = value as InvoiceFormat
                    if ((next === "pdf" || next === "xrechnung" || next === "zugferd") && !formatIssues[next]) {
                      setFormat(next)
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
                  {domestic.state === "unknown" && (
                    <Field orientation="horizontal">
                      <Checkbox id="invoice-pdf-domestic" checked={domesticConfirmed} onCheckedChange={setDomesticConfirmed} disabled={locked} />
                      <FieldContent>
                        <FieldLabel htmlFor="invoice-pdf-domestic" className="font-normal">Inlandsrechnung in EUR, Aussteller und Empfänger in Deutschland</FieldLabel>
                        <FieldDescription>{domestic.reason}</FieldDescription>
                      </FieldContent>
                    </Field>
                  )}
                  <Field orientation="horizontal">
                    <Checkbox id="invoice-pdf-consent" checked={consent} onCheckedChange={setConsent} disabled={locked} />
                    <FieldLabel htmlFor="invoice-pdf-consent" className="font-normal">Der Empfänger hat einer PDF-Rechnung zugestimmt</FieldLabel>
                  </Field>
                </FieldGroup>}
                {forceAvailable && <Field orientation="horizontal" data-disabled={!canForce || locked}>
                  <Checkbox id="invoice-force-tax" checked={forceSelected} onCheckedChange={setForce}
                    disabled={!canForce || locked} aria-describedby="invoice-force-tax-description" />
                  <FieldContent>
                    <FieldLabel htmlFor="invoice-force-tax">Ohne Steuernummer ausstellen</FieldLabel>
                    <FieldDescription id="invoice-force-tax-description">Du reichst die Nummer später mit einer Steuerergänzung nach. Nur für Inhaber.</FieldDescription>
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
                <AlertDescription>
                  <p>{formatIssue || issue}</p>
                  {profileGaps.length > 0 && !formatIssues[format] && <Link href="/settings/company" className="underline underline-offset-4">Firmenprofil ergänzen</Link>}
                </AlertDescription>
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
            {isDraft && <Button type="button" variant="outline" className="h-auto min-h-8 whitespace-normal" disabled={locked || !!formatIssue} onClick={() => void send(true)}>{forceSelected ? "Ohne Steuernummer ausstellen" : "Nur ausstellen"}</Button>}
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
