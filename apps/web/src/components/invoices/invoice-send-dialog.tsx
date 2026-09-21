"use client"

import { useState } from "react"

import { toast } from "@/components/ui/toast"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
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
} from "@/lib/invoice-api"
import type { Invoice } from "@/lib/invoices"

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
        if (error.status === 422)
          return "Die Rechnung ist unvollständig. Bitte Pflichtangaben im Entwurf prüfen."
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
}: {
  invoice: Invoice
  open: boolean
  onOpenChange: (open: boolean) => void
  onSent: (invoice: Invoice) => void
}) {
  const isQuote = invoice.document_type === "quote"
  const label = isQuote ? "Angebot" : "Rechnung"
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

  async function send() {
    if (busy || issue) return
    setBusy(true)
    setError(null)
    try {
      const body: Record<string, unknown> = { idempotency_key: idempotencyKey }
      if (toList.length) body.to = toList[0]
      if (ccList.length) body.cc = ccList
      if (bccList.length) body.bcc = bccList
      await invoiceRequest<{ ok: boolean }>(
        `/v1/invoices/${encodeURIComponent(invoice.id)}/send`,
        { method: "POST", body },
      )
      toast.add({
        title: `${label} versendet`,
        description: toList.length ? toList[0] : buyerEmail,
        type: "success",
        timeout: 5000,
      })
      onOpenChange(false)
      onSent({
        ...invoice,
        status: invoice.status === "final" || invoice.status === "draft" ? "sent" : invoice.status,
      })
    } catch (cause) {
      setError(sendErrorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{label} versenden</DialogTitle>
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
          <div className="flex flex-col gap-2">
            <Label htmlFor="invoice-send-to">Empfänger</Label>
            <Input
              id="invoice-send-to"
              type="email"
              autoComplete="email"
              spellCheck={false}
              placeholder={buyerEmail || "name@example.de"}
              value={to}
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
              onChange={(event) => setBcc(event.target.value)}
            />
            <p className="text-sm text-muted-foreground">
              CC und BCC zusammen höchstens {COPY_LIMIT} Adressen.
            </p>
          </div>
          {issue && (
            <Alert variant="destructive">
              <AlertTitle>Eingabe unvollständig</AlertTitle>
              <AlertDescription>{issue}</AlertDescription>
            </Alert>
          )}
          {error && (
            <Alert variant="destructive">
              <AlertTitle>Nicht versendet</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => onOpenChange(false)}
            >
              Abbrechen
            </Button>
            <Button type="submit" disabled={busy || !!issue}>
              {busy ? (
                <Spinner data-icon="inline-start" />
              ) : null}
              {busy ? "Wird versendet …" : "Versenden"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}