"use client"

import { useEffect, useMemo, useState } from "react"
import { PlusIcon, SaveIcon, Trash2Icon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { DrawerFooter } from "@/components/ui/drawer"
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group"
import { Spinner } from "@/components/ui/spinner"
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
import { ContactPicker } from "./invoice-fields"
import {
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
          tax_rate: Number.isFinite(Number(item.tax_rate ?? 19)) ? String(Number(item.tax_rate ?? 19)) : String(item.tax_rate),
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
      setFormError("Korrigiere die markierten Felder und speichere erneut.")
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

  function errorFor(key: string) {
    const message = rowErrors[key]
    return message ? <FieldError>{message}</FieldError> : null
  }
  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4 sm:p-6">
        <FieldGroup className="@container/quote">
          {contactsError ? (
            <Alert variant="destructive">
              <AlertTitle>Kontakte nicht geladen</AlertTitle>
              <AlertDescription>{contactsError} Schließ das Fenster und öffne es erneut.</AlertDescription>
            </Alert>
          ) : contacts == null ? (
            <div role="status" aria-label="Kontakte werden geladen">
              <Skeleton className="h-14 w-full" />
            </div>
          ) : (
            <ContactPicker
              path="contact_id"
              label="Kunde, optional"
              contacts={contacts}
              value={contactId ?? ""}
              onValue={(value) => setContactId(value || null)}
              issues={[]}
              disabled={saving}
            />
          )}
          <div className="grid gap-4 @md/quote:grid-cols-2">
            <Field data-invalid={!!rowErrors.issue_date || undefined}>
              <FieldLabel htmlFor="quote-issue-date">Angebotsdatum</FieldLabel>
              <Input
                id="quote-issue-date"
                type="date"
                value={issueDate}
                max="9999-12-31"
                disabled={saving}
                onChange={(event) => setIssueDate(event.target.value)}
                aria-invalid={!!rowErrors.issue_date}
              />
              {errorFor("issue_date")}
            </Field>
            <Field data-invalid={!!rowErrors.valid_until || undefined}>
              <FieldLabel htmlFor="quote-valid-until">Gültig bis, optional</FieldLabel>
              <Input
                id="quote-valid-until"
                type="date"
                value={validUntil}
                max="9999-12-31"
                disabled={saving}
                onChange={(event) => setValidUntil(event.target.value)}
                aria-invalid={!!rowErrors.valid_until}
              />
              {errorFor("valid_until")}
            </Field>
          </div>
        </FieldGroup>
        <FieldSet className="@container/quote-items min-w-0 gap-3">
          <FieldLegend>Positionen</FieldLegend>
          <FieldGroup className="gap-0">
            {rows.map((row, index) => (
              <div key={row.key} className="flex min-w-0 flex-col gap-3 border-t py-4">
                <div className="flex items-start gap-2">
                  <Field className="min-w-0 flex-1" data-invalid={!!rowErrors[`${row.key}:description`] || undefined}>
                    <FieldLabel htmlFor={`quote-item-desc-${row.key}`}>Leistung {index + 1}</FieldLabel>
                    <Input
                      id={`quote-item-desc-${row.key}`}
                      value={row.description}
                      maxLength={2000}
                      placeholder="Was bietest du an?"
                      disabled={saving}
                      onChange={(event) =>
                        patchRow(row.key, { description: event.target.value })
                      }
                      aria-invalid={!!rowErrors[`${row.key}:description`]}
                    />
                    {errorFor(`${row.key}:description`)}
                  </Field>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="mt-7"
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
                <div className="grid grid-cols-2 gap-3 @lg/quote-items:grid-cols-4">
                  <Field data-invalid={!!rowErrors[`${row.key}:quantity`] || undefined}>
                    <FieldLabel htmlFor={`quote-item-qty-${row.key}`}>Menge</FieldLabel>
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
                    {errorFor(`${row.key}:quantity`)}
                  </Field>
                  <Field data-invalid={!!rowErrors[`${row.key}:unit`] || undefined}>
                    <FieldLabel htmlFor={`quote-item-unit-${row.key}`}>Einheit</FieldLabel>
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
                    {errorFor(`${row.key}:unit`)}
                  </Field>
                  <Field data-invalid={!!rowErrors[`${row.key}:net_price_eur`] || undefined}>
                    <FieldLabel htmlFor={`quote-item-price-${row.key}`}>Preis netto</FieldLabel>
                    <InputGroup>
                      <InputGroupInput
                        id={`quote-item-price-${row.key}`}
                        inputMode="decimal"
                        value={row.net_price_eur}
                        placeholder="0,00"
                        disabled={saving}
                        onChange={(event) =>
                          patchRow(row.key, { net_price_eur: event.target.value })
                        }
                        aria-invalid={!!rowErrors[`${row.key}:net_price_eur`]}
                      />
                      <InputGroupAddon align="inline-end">€</InputGroupAddon>
                    </InputGroup>
                    {errorFor(`${row.key}:net_price_eur`)}
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={`quote-item-tax-${row.key}`}>USt.</FieldLabel>
                    <Select
                      items={taxRateOptions}
                      value={row.tax_rate}
                      disabled={saving}
                      onValueChange={(value) =>
                        value != null && patchRow(row.key, { tax_rate: value })
                      }
                    >
                      <SelectTrigger id={`quote-item-tax-${row.key}`} className="w-full">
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
                  </Field>
                </div>
              </div>
            ))}
          </FieldGroup>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-fit"
            disabled={saving || rows.length >= 200}
            onClick={() => setRows((current) => [...current, newRow()])}
          >
            <PlusIcon data-icon="inline-start" />
            Position hinzufügen
          </Button>
        </FieldSet>
        <dl className="ml-auto grid w-full max-w-xs grid-cols-2 gap-2 text-sm tabular-nums">
          <dt className="text-muted-foreground">Netto</dt>
          <dd className="text-right">{totals.valid ? formatMoney(totals.net) : "–"}</dd>
          <dt className="text-muted-foreground">Umsatzsteuer</dt>
          <dd className="text-right">{totals.valid ? formatMoney(totals.tax) : "–"}</dd>
          <dt className="font-medium">Gesamtbetrag</dt>
          <dd className="text-right font-semibold">
            {totals.valid ? formatMoney(totals.gross) : "–"}
          </dd>
        </dl>
        <Field>
          <FieldLabel htmlFor="quote-notes">Notiz, optional</FieldLabel>
          <Textarea
            id="quote-notes"
            value={notes}
            rows={3}
            maxLength={4000}
            disabled={saving}
            onChange={(event) => setNotes(event.target.value)}
          />
        </Field>
        {formError && (
          <Alert variant="destructive">
            <AlertTitle>Angebot nicht gespeichert</AlertTitle>
            <AlertDescription>{formError}</AlertDescription>
          </Alert>
        )}
      </div>
      <Separator />
      <DrawerFooter className="flex-row flex-wrap justify-end gap-2 p-4 sm:px-6">
        <Button type="button" variant="outline" disabled={saving} onClick={onCancel}>
          Abbrechen
        </Button>
        <Button type="submit" disabled={saving}>
          {saving ? <Spinner data-icon="inline-start" /> : <SaveIcon data-icon="inline-start" />}
          Angebot speichern
        </Button>
      </DrawerFooter>
    </form>
  )
}
