"use client"

import { useEffect, useMemo, useState } from "react"
import { PlusIcon, Trash2Icon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { Textarea } from "@/components/ui/textarea"
import { loadContacts } from "@/lib/invoice-api"
import {
  buyerName,
  formatMoney,
  isIsoDate,
  type InvoiceContact,
} from "@/lib/invoices"
import {
  createQuote,
  quoteError,
  updateQuote,
  type Quote,
  type QuoteInput,
  type QuoteItemInput,
} from "@/lib/quotes"

type ItemRow = QuoteItemInput & { key: string }

const taxRateOptions = [
  { value: "19", label: "19 %" },
  { value: "7", label: "7 %" },
  { value: "0", label: "0 %" },
]

function newRow(): ItemRow {
  return {
    key: crypto.randomUUID(),
    description: "",
    quantity: "1",
    unit: "Stk",
    net_price_eur: "",
    tax_rate: "19",
  }
}

function displayQuantity(value: string | number | null): string {
  const raw = String(value ?? "1")
  if (!raw.includes(".")) return raw
  return raw.replace(/0+$/, "").replace(/\.$/, "") || "0"
}

function displayPrice(minor: number | null): string {
  if (minor == null || !Number.isSafeInteger(minor) || minor < 0) return ""
  const whole = BigInt(minor) / BigInt(10000)
  const fraction = String(BigInt(minor) % BigInt(10000)).padStart(4, "0")
  return `${whole},${fraction.replace(/0+$/, "") || "0"}`
}

/** EUR-Eingabe („19,99“, „19.99“, „1.234,56“) → Minor Units, sonst null. */
function parseEurToMinor(raw: string): number | null {
  const text = raw.trim()
  if (!text) return null
  let normalized = text
  if (normalized.includes(",")) {
    if (!/^\+?(\d{1,3}(\.\d{3})*|\d+)(,\d{1,4})?$/.test(normalized)) return null
    normalized = normalized.replace(/\./g, "").replace(",", ".")
  } else if (!/^\+?\d+(\.\d{1,4})?$/.test(normalized)) {
    return null
  }
  const value = Number(normalized)
  if (!Number.isFinite(value) || value < 0 || value > 99999999) return null
  return Math.round(value * 10000)
}

/** Mengeneingabe („1“, „2,5“) → Zehntausendstel, sonst null. */
function parseQuantity(raw: string): number | null {
  const text = raw.trim().replace(",", ".")
  if (!/^\+?(\d+(\.\d{1,4})?|\.\d{1,4})$/.test(text)) return null
  const value = Number(text)
  if (!Number.isFinite(value) || value <= 0 || value > 99999999) return null
  return Math.round(value * 10000)
}

/** Eingabe („19,99“, „1.234,56“, „19.99“) in API-Form („19.99“) bringen. */
function toApiPrice(raw: string): string {
  const text = raw.trim()
  if (text.includes(",")) return text.replace(/\./g, "").replace(",", ".")
  return text
}

export function QuoteEditor({
  initial,
  today,
  onSaved,
  onCancel,
}: {
  initial?: Quote
  today: string
  onSaved: (quote: Quote) => void
  onCancel: () => void
}) {
  const [contacts, setContacts] = useState<InvoiceContact[] | null>(null)
  const [contactsError, setContactsError] = useState<string | null>(null)
  const [contactId, setContactId] = useState<string | null>(
    initial?.contact_id ?? null,
  )
  const [issueDate, setIssueDate] = useState(initial?.issue_date ?? today)
  const [validUntil, setValidUntil] = useState(initial?.valid_until ?? "")
  const [notes, setNotes] = useState(initial?.notes ?? "")
  const [rows, setRows] = useState<ItemRow[]>(() =>
    initial && initial.items.length
      ? initial.items.map((item) => ({
          key: crypto.randomUUID(),
          description: item.description,
          quantity: displayQuantity(item.quantity),
          unit: item.unit || "Stk",
          net_price_eur: displayPrice(item.net_price),
          tax_rate: String(item.tax_rate ?? "19"),
        }))
      : [newRow()],
  )
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 15000)
    loadContacts(controller.signal)
      .then((loaded) => {
        setContacts(loaded)
        setContactsError(null)
      })
      .catch((error: unknown) => {
        setContactsError(
          error instanceof Error
            ? error.message
            : "Die Kontaktliste konnte nicht geladen werden.",
        )
      })
      .finally(() => clearTimeout(timeout))
    return () => {
      controller.abort()
      clearTimeout(timeout)
    }
  }, [])

  const totals = useMemo(() => {
    let net = 0
    let tax = 0
    let valid = true
    for (const row of rows) {
      const price = parseEurToMinor(row.net_price_eur)
      const quantity = parseQuantity(row.quantity)
      const rate = Number(row.tax_rate)
      if (price == null || quantity == null || ![0, 7, 19].includes(rate)) {
        valid = false
        continue
      }
      const lineNet = Math.floor((price * quantity + 5000) / 10000)
      net += lineNet
      tax += Math.floor((lineNet * rate + 50) / 100)
    }
    return { net, tax, gross: net + tax, valid }
  }, [rows])

  function patchRow(key: string, patch: Partial<ItemRow>) {
    setRows((current) =>
      current.map((row) => (row.key === key ? { ...row, ...patch } : row)),
    )
  }

  async function save() {
    if (saving) return
    const errors: Record<string, string> = {}
    rows.forEach((row, index) => {
      if (!row.description.trim())
        errors[`${row.key}:description`] = `Position ${index + 1} braucht eine Beschreibung.`
      const quantity = parseQuantity(row.quantity)
      if (quantity == null)
        errors[`${row.key}:quantity`] =
          "Menge als positive Zahl mit höchstens vier Nachkommastellen angeben."
      if (parseEurToMinor(row.net_price_eur) == null)
        errors[`${row.key}:net_price_eur`] =
          "Nettopreis als Eurobetrag angeben, z. B. 19,99."
      if (!row.unit.trim() || row.unit.trim().length > 32)
        errors[`${row.key}:unit`] = "Einheit mit höchstens 32 Zeichen angeben."
    })
    if (issueDate && !isIsoDate(issueDate))
      errors.issue_date = "Angebotsdatum als gültiges Datum angeben."
    if (validUntil && !isIsoDate(validUntil))
      errors.valid_until = "Gültigkeitsdatum als gültiges Datum angeben."
    setRowErrors(errors)
    if (Object.keys(errors).length > 0) {
      setFormError("Bitte prüfe die markierten Angaben.")
      return
    }
    const input: QuoteInput = {
      contact_id: contactId,
      issue_date: issueDate || null,
      valid_until: validUntil || null,
      notes,
      items: rows.map((row) => ({
        description: row.description.trim(),
        quantity: row.quantity.trim(),
        unit: row.unit.trim() || "Stk",
        net_price_eur: toApiPrice(row.net_price_eur),
        tax_rate: row.tax_rate,
      })),
    }
    setSaving(true)
    setFormError(null)
    try {
      const saved = initial
        ? await updateQuote(initial.id, input)
        : await createQuote(input)
      onSaved(saved)
    } catch (error) {
      setFormError(quoteError(error))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-4 sm:p-6">
      {initial && (
        <p className="text-sm text-muted-foreground">
          {buyerName(initial)} · Status: {initial.status}
        </p>
      )}
      {contactsError ? (
        <Alert variant="destructive">
          <AlertTitle>Kunden nicht geladen</AlertTitle>
          <AlertDescription>{contactsError}</AlertDescription>
        </Alert>
      ) : contacts == null ? (
        <div role="status" aria-label="Kunden werden geladen">
          <Skeleton className="h-11 w-full" />
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <Label htmlFor="quote-contact">Kunde</Label>
          <Select
            items={[
              { value: "none", label: "Kein Kunde (freier Verkauf)" },
              ...contacts.map((contact) => ({
                value: contact.id,
                label: contact.display_name,
              })),
            ]}
            value={contactId ?? "none"}
            onValueChange={(value) =>
              setContactId(value == null || value === "none" ? null : value)
            }
          >
            <SelectTrigger id="quote-contact" aria-label="Kunde">
              <SelectValue />
            </SelectTrigger>
            <SelectContent alignItemWithTrigger={false}>
              <SelectGroup>
                <SelectItem value="none">
                  Kein Kunde (freier Verkauf)
                </SelectItem>
                {contacts.map((contact) => (
                  <SelectItem key={contact.id} value={contact.id}>
                    {contact.display_name}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-2">
          <Label htmlFor="quote-issue-date">Angebotsdatum</Label>
          <Input
            id="quote-issue-date"
            type="date"
            value={issueDate}
            max="9999-12-31"
            onChange={(event) => setIssueDate(event.target.value)}
            aria-invalid={!!rowErrors.issue_date}
          />
          {rowErrors.issue_date && (
            <p className="text-sm text-destructive">{rowErrors.issue_date}</p>
          )}
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="quote-valid-until">Gültig bis (optional)</Label>
          <Input
            id="quote-valid-until"
            type="date"
            value={validUntil}
            max="9999-12-31"
            onChange={(event) => setValidUntil(event.target.value)}
            aria-invalid={!!rowErrors.valid_until}
          />
          {rowErrors.valid_until && (
            <p className="text-sm text-destructive">{rowErrors.valid_until}</p>
          )}
        </div>
      </div>
      <section aria-label="Positionen" className="flex flex-col gap-4">
        <h3 className="text-sm font-medium">Positionen</h3>
        {rows.map((row, index) => (
          <div
            key={row.key}
            className="flex flex-col gap-3 rounded-xl border p-3"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium">Position {index + 1}</span>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`Position ${index + 1} entfernen`}
                disabled={rows.length <= 1 || saving}
                onClick={() =>
                  setRows((current) =>
                    current.filter((item) => item.key !== row.key),
                  )
                }
              >
                <Trash2Icon />
              </Button>
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor={`quote-item-desc-${row.key}`}>Beschreibung</Label>
              <Input
                id={`quote-item-desc-${row.key}`}
                value={row.description}
                maxLength={2000}
                placeholder="Erbrachte Leistung beschreiben …"
                disabled={saving}
                onChange={(event) =>
                  patchRow(row.key, { description: event.target.value })
                }
                aria-invalid={!!rowErrors[`${row.key}:description`]}
              />
              {rowErrors[`${row.key}:description`] && (
                <p className="text-sm text-destructive">
                  {rowErrors[`${row.key}:description`]}
                </p>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="flex flex-col gap-2">
                <Label htmlFor={`quote-item-qty-${row.key}`}>Menge</Label>
                <Input
                  id={`quote-item-qty-${row.key}`}
                  inputMode="decimal"
                  value={row.quantity}
                  disabled={saving}
                  onChange={(event) =>
                    patchRow(row.key, { quantity: event.target.value })
                  }
                  aria-invalid={!!rowErrors[`${row.key}:quantity`]}
                />
                {rowErrors[`${row.key}:quantity`] && (
                  <p className="text-sm text-destructive">
                    {rowErrors[`${row.key}:quantity`]}
                  </p>
                )}
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor={`quote-item-unit-${row.key}`}>Einheit</Label>
                <Input
                  id={`quote-item-unit-${row.key}`}
                  value={row.unit}
                  maxLength={32}
                  disabled={saving}
                  onChange={(event) =>
                    patchRow(row.key, { unit: event.target.value })
                  }
                  aria-invalid={!!rowErrors[`${row.key}:unit`]}
                />
                {rowErrors[`${row.key}:unit`] && (
                  <p className="text-sm text-destructive">
                    {rowErrors[`${row.key}:unit`]}
                  </p>
                )}
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor={`quote-item-price-${row.key}`}>
                  Netto je Einheit (€)
                </Label>
                <Input
                  id={`quote-item-price-${row.key}`}
                  inputMode="decimal"
                  value={row.net_price_eur}
                  placeholder="19,99"
                  disabled={saving}
                  onChange={(event) =>
                    patchRow(row.key, { net_price_eur: event.target.value })
                  }
                  aria-invalid={!!rowErrors[`${row.key}:net_price_eur`]}
                />
                {rowErrors[`${row.key}:net_price_eur`] && (
                  <p className="text-sm text-destructive">
                    {rowErrors[`${row.key}:net_price_eur`]}
                  </p>
                )}
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor={`quote-item-tax-${row.key}`}>USt-Satz</Label>
                <Select
                  items={taxRateOptions}
                  value={row.tax_rate}
                  onValueChange={(value) =>
                    value != null && patchRow(row.key, { tax_rate: value })
                  }
                >
                  <SelectTrigger id={`quote-item-tax-${row.key}`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent alignItemWithTrigger={false}>
                    <SelectGroup>
                      {taxRateOptions.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>
        ))}
        <Button
          variant="outline"
          className="w-fit"
          disabled={saving || rows.length >= 200}
          onClick={() => setRows((current) => [...current, newRow()])}
        >
          <PlusIcon data-icon="inline-start" />
          Position hinzufügen
        </Button>
      </section>
      <dl className="ml-auto grid w-full max-w-xs grid-cols-2 gap-2 text-sm tabular-nums">
        <dt>Netto</dt>
        <dd className="text-right">{formatMoney(totals.net)}</dd>
        <dt>Umsatzsteuer</dt>
        <dd className="text-right">{formatMoney(totals.tax)}</dd>
        <dt className="font-medium">Gesamtbetrag</dt>
        <dd className="text-right font-semibold">
          {formatMoney(totals.gross)}
        </dd>
      </dl>
      {!totals.valid && (
        <p className="text-sm text-muted-foreground">
          Die Vorschau ist unvollständig, bis alle Positionen gültige Mengen
          und Preise enthalten.
        </p>
      )}
      <div className="flex flex-col gap-2">
        <Label htmlFor="quote-notes">Notizen (optional)</Label>
        <Textarea
          id="quote-notes"
          value={notes}
          rows={3}
          maxLength={4000}
          placeholder="Interne oder Kundennotizen …"
          disabled={saving}
          onChange={(event) => setNotes(event.target.value)}
        />
      </div>
      {formError && (
        <Alert variant="destructive">
          <AlertTitle>Angebot nicht gespeichert</AlertTitle>
          <AlertDescription>{formError}</AlertDescription>
        </Alert>
      )}
      <Separator />
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" disabled={saving} onClick={onCancel}>
          Abbrechen
        </Button>
        <Button disabled={saving} onClick={save}>
          {saving ? "Wird gespeichert …" : "Angebot speichern"}
        </Button>
      </div>
    </div>
  )
}
