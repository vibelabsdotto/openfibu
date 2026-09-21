"use client"

import { useState } from "react"
import { PlusIcon, Trash2Icon } from "lucide-react"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Drawer,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer"
import { Separator } from "@/components/ui/separator"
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
import { Textarea } from "@/components/ui/textarea"
import type { InvoiceOwner } from "@/lib/invoice-api"
import { minorInput, type InvoiceContact } from "@/lib/invoices"
import {
  createTemplate,
  templateError,
  TemplateApiError,
  updateTemplate,
  type InvoiceTemplate,
  type TemplateItemPayload,
  type TemplatePaymentPayload,
} from "@/lib/invoice-templates"

type ItemRow = {
  key: string
  description: string
  name: string
  quantity: string
  unit: string
  price: string
  taxRate: string
  exemption: string
  periodKind: "month" | "explicit"
  offset: string
}

function rowFromPayload(index: number): ItemRow {
  void index
  return {
    key: crypto.randomUUID(),
    description: "",
    name: "",
    quantity: "1",
    unit: "Stk",
    price: "",
    taxRate: "19",
    exemption: "",
    periodKind: "month",
    offset: "0",
  }
}

function rowsFromTemplate(template: InvoiceTemplate): ItemRow[] {
  return template.items.map((item) => ({
    key: crypto.randomUUID(),
    description: item.description ?? "",
    name: item.name ?? "",
    quantity:
      item.quantity === null || item.quantity === undefined
        ? ""
        : String(item.quantity),
    unit: item.unit ?? "Stk",
    price: item.net_price_eur ?? minorInput(item.net_price).replace(",", "."),
    taxRate:
      item.tax_rate === null || item.tax_rate === undefined
        ? "19"
        : String(item.tax_rate),
    exemption: item.tax_exemption_reason ?? "",
    periodKind:
      item.service_period?.kind === "explicit" ? "explicit" : "month",
    offset:
      item.service_period?.kind === "month"
        ? String(item.service_period.offset)
        : "0",
  }))
}

type ServerField = { path: string; message: string }

export function InvoiceTemplateForm({
  owner,
  customers,
  initial,
  finalFocus,
  onSaved,
  onClose,
}: {
  owner: InvoiceOwner
  customers: InvoiceContact[]
  initial?: InvoiceTemplate | null
  finalFocus?: () => HTMLElement | null | false
  onSaved: (template: InvoiceTemplate) => void
  onClose: () => void
}) {
  const editing = initial ?? null
  const [open, setOpen] = useState(true)
  const [savedTemplate, setSavedTemplate] = useState<InvoiceTemplate | null>(null)
  const [name, setName] = useState(editing?.name ?? "")
  const [contactId, setContactId] = useState(editing?.contact_id ?? "")
  const [notes, setNotes] = useState(editing?.notes ?? "")
  const [payKind, setPayKind] = useState<"relative" | "custom">(
    editing?.payment_terms?.kind === "custom" ? "custom" : "relative",
  )
  const [days, setDays] = useState(
    editing?.payment_terms?.kind === "relative"
      ? String(editing.payment_terms.days)
      : "",
  )
  const [payText, setPayText] = useState(
    editing?.payment_terms?.kind === "custom"
      ? (editing.payment_terms.text ?? "")
      : "",
  )
  const [items, setItems] = useState<ItemRow[]>(() =>
    editing && editing.items.length ? rowsFromTemplate(editing) : [rowFromPayload(0)],
  )
  const [busy, setBusy] = useState(false)
  const [summary, setSummary] = useState<string | null>(null)
  const [serverFields, setServerFields] = useState<ServerField[]>([])
  const [clientErrors, setClientErrors] = useState<Record<string, string>>({})

  function fieldMessage(path: string): string | undefined {
    return (
      clientErrors[path] ??
      serverFields.find((field) => field.path === path)?.message
    )
  }

  function patchItem(key: string, patch: Partial<ItemRow>) {
    setItems((rows) => rows.map((row) => (row.key === key ? { ...row, ...patch } : row)))
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (busy || !open || savedTemplate) return
    const errors: Record<string, string> = {}
    if (!name.trim()) errors.name = "Bitte einen Vorlagennamen angeben."
    if (!contactId) errors.contact_id = "Bitte einen Kunden wählen."
    if (items.length === 0) errors.items = "Bitte mindestens eine Position erfassen."
    let payment: TemplatePaymentPayload | null = null
    if (payKind === "relative") {
      const parsed = Number(days)
      if (days.trim() === "" || !Number.isInteger(parsed) || parsed < 0 || parsed > 3650)
        errors["payment_terms.days"] = "Bitte ganze Tage zwischen 0 und 3650 angeben."
      else payment = { kind: "relative", anchor: "issue_date", days: parsed }
    } else {
      if (!payText.trim())
        errors["payment_terms.text"] = "Bitte die Zahlungsvereinbarung als Text angeben."
      else payment = { kind: "custom", text: payText.trim() }
    }
    const payloadItems: TemplateItemPayload[] = []
    items.forEach((row, index) => {
      const base = `items.${index}`
      if (!row.description.trim() && !row.name.trim())
        errors[`${base}.description`] = "Bitte eine Leistungsbeschreibung angeben."
      if (!row.quantity.trim()) errors[`${base}.quantity`] = "Bitte eine Menge angeben."
      if (!row.unit.trim()) errors[`${base}.unit`] = "Bitte eine Einheit angeben."
      if (!row.price.trim()) errors[`${base}.net_price`] = "Bitte einen Nettopreis angeben."
      if (row.taxRate === "0" && !row.exemption.trim())
        errors[`${base}.tax_exemption_reason`] = "Bei Steuersatz 0 bitte den Befreiungsgrund angeben."
      let offset = 0
      if (row.periodKind === "month") {
        offset = Number(row.offset)
        if (row.offset.trim() === "" || !Number.isInteger(offset) || Math.abs(offset) > 120)
          errors[`${base}.service_period`] = "Bitte einen Monatsversatz zwischen -120 und 120 angeben."
      }
      if (Object.keys(errors).some((key) => key === base || key.startsWith(`${base}.`))) return
      payloadItems.push({
        description: row.description.trim(),
        ...(row.name.trim() ? { name: row.name.trim() } : {}),
        quantity: row.quantity.trim(),
        unit: row.unit.trim(),
        net_price_eur: row.price.trim(),
        tax_rate: row.taxRate,
        ...(row.taxRate === "0" && row.exemption.trim()
          ? { tax_exemption_reason: row.exemption.trim() }
          : {}),
        service_period:
          row.periodKind === "month" ? { kind: "month", offset } : { kind: "explicit" },
      })
    })
    setClientErrors(errors)
    if (Object.keys(errors).length > 0 || !payment) {
      setSummary("Bitte prüfe die markierten Angaben.")
      return
    }
    setBusy(true)
    setSummary(null)
    setServerFields([])
    try {
      const saved = editing
        ? await updateTemplate(
            editing.id,
            {
              expected_version: editing.version,
              name: name.trim(),
              contact_id: contactId,
              notes,
              items: payloadItems,
              payment_terms: payment,
            },
            owner,
          )
        : await createTemplate(
            {
              idempotency_key: crypto.randomUUID(),
              name: name.trim(),
              contact_id: contactId,
              notes,
              items: payloadItems,
              payment_terms: payment,
            },
            owner,
          )
      setSavedTemplate(saved)
      setOpen(false)
    } catch (cause) {
      if (cause instanceof TemplateApiError) {
        setServerFields(cause.fields)
        setSummary(cause.message)
      } else {
        setSummary(templateError(cause))
      }
    } finally {
      setBusy(false)
    }
  }

  const unmapped = serverFields.filter(
    (field) =>
      !(
        field.path === "name" ||
        field.path === "contact_id" ||
        field.path === "notes" ||
        field.path.startsWith("payment_terms") ||
        /^items\.\d+\.(description|quantity|unit|net_price|tax_exemption_reason|service_period)$/.test(field.path)
      ),
  )

  return (
    <Drawer
      open={open}
      swipeDirection="right"
      onOpenChange={(next, details) => {
        if (!next && busy) details.cancel()
        else setOpen(next)
      }}
      onOpenChangeComplete={(next) => {
        if (!next) {
          if (savedTemplate) onSaved(savedTemplate)
          else onClose()
        }
      }}
    >
      <DrawerContent aria-describedby={undefined} finalFocus={finalFocus} className="h-dvh w-full max-w-full sm:w-[min(54rem,calc(100vw-3rem))] motion-reduce:transition-none">
        <DrawerHeader className="gap-2 p-4 sm:p-6">
          <DrawerTitle>{editing ? "Vorlage bearbeiten" : "Vorlage anlegen"}</DrawerTitle>
        </DrawerHeader>
        <Separator />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-4 sm:p-6">
        {summary && (
          <Alert variant="destructive">
            <AlertTitle>{editing ? "Vorlage nicht gespeichert" : "Vorlage nicht angelegt"}</AlertTitle>
            <AlertDescription>
              <p>{summary}</p>
              {unmapped.length > 0 && (
                <ul className="mt-2 list-disc space-y-1 pl-5">
                  {unmapped.map((field) => (
                    <li key={`${field.path}:${field.message}`}>
                      {field.path}: {field.message}
                    </li>
                  ))}
                </ul>
              )}
            </AlertDescription>
          </Alert>
        )}
        <form id="invoice-template-form" onSubmit={submit} className="flex min-w-0 flex-col gap-4">
          <div className="grid min-w-0 gap-4 sm:grid-cols-2">
            <div className="grid gap-2">
              <Label htmlFor="template-name">Name</Label>
              <Input
                id="template-name"
                value={name}
                maxLength={200}
                onChange={(event) => setName(event.target.value)}
                placeholder="z. B. Monatsbetreuung Basis"
                aria-invalid={!!fieldMessage("name")}
              />
              {fieldMessage("name") && <p className="text-sm text-destructive">{fieldMessage("name")}</p>}
            </div>
            <div className="grid gap-2">
              <Label htmlFor="template-contact">Kunde</Label>
              <Select
                items={customers.map((contact) => ({ value: contact.id, label: contact.display_name }))}
                value={contactId || undefined}
                onValueChange={(value) => setContactId(value ?? "")}
              >
                <SelectTrigger id="template-contact" aria-invalid={!!fieldMessage("contact_id")}>
                  <SelectValue placeholder="Kunden wählen …" />
                </SelectTrigger>
                <SelectContent alignItemWithTrigger={false}>
                  <SelectGroup>
                    {customers.map((contact) => (
                      <SelectItem key={contact.id} value={contact.id}>
                        {contact.display_name}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              {fieldMessage("contact_id") && <p className="text-sm text-destructive">{fieldMessage("contact_id")}</p>}
            </div>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="template-notes">Notizen (optional)</Label>
            <Textarea
              id="template-notes"
              value={notes}
              maxLength={10000}
              onChange={(event) => setNotes(event.target.value)}
              placeholder="Interne Notiz zur Vorlage. [MONAT JAHR] wird beim Entwurf durch den gewählten Monat ersetzt."
            />
            {fieldMessage("notes") && <p className="text-sm text-destructive">{fieldMessage("notes")}</p>}
          </div>
          <fieldset className="grid min-w-0 gap-3 rounded-xl border p-4">
            <legend className="px-1 text-sm font-medium">Zahlungsvereinbarung</legend>
            <div className="grid gap-2">
              <Label htmlFor="template-paykind">Art</Label>
              <Select
                items={[
                  { value: "relative", label: "Relativ zum Rechnungsdatum (Tage)" },
                  { value: "custom", label: "Freier Text" },
                ]}
                value={payKind}
                onValueChange={(value) => setPayKind(value === "custom" ? "custom" : "relative")}
              >
                <SelectTrigger id="template-paykind">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent alignItemWithTrigger={false}>
                  <SelectGroup>
                    <SelectItem value="relative">Relativ zum Rechnungsdatum (Tage)</SelectItem>
                    <SelectItem value="custom">Freier Text</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>
            {payKind === "relative" ? (
              <div className="grid gap-2">
                <Label htmlFor="template-days">Zahlungsziel in Tagen</Label>
                <Input
                  id="template-days"
                  inputMode="numeric"
                  value={days}
                  onChange={(event) => setDays(event.target.value)}
                  placeholder="z. B. 14"
                  aria-invalid={!!fieldMessage("payment_terms.days")}
                />
                {fieldMessage("payment_terms.days") && <p className="text-sm text-destructive">{fieldMessage("payment_terms.days")}</p>}
                <p className="text-sm text-muted-foreground">Die Fälligkeit wird erst beim Entwurf aus Rechnungsdatum plus Tagen berechnet.</p>
              </div>
            ) : (
              <div className="grid gap-2">
                <Label htmlFor="template-paytext">Vereinbarungstext</Label>
                <Input
                  id="template-paytext"
                  value={payText}
                  maxLength={2000}
                  onChange={(event) => setPayText(event.target.value)}
                  placeholder="z. B. Zahlbar innerhalb von 14 Tagen ohne Abzug"
                  aria-invalid={!!fieldMessage("payment_terms.text")}
                />
                {fieldMessage("payment_terms.text") && <p className="text-sm text-destructive">{fieldMessage("payment_terms.text")}</p>}
              </div>
            )}
          </fieldset>
          <div className="flex min-w-0 flex-col gap-3">
            <h3 className="text-sm font-medium">Positionen</h3>
            {fieldMessage("items") && <p className="text-sm text-destructive">{fieldMessage("items")}</p>}
            {items.map((row, index) => {
              const base = `items.${index}`
              return (
                <fieldset key={row.key} className="grid min-w-0 gap-3 rounded-xl border p-4">
                  <legend className="px-1 text-sm text-muted-foreground">Position {index + 1}</legend>
                  <div className="grid gap-2">
                    <Label htmlFor={`item-desc-${row.key}`}>Leistungsbeschreibung</Label>
                    <Input
                      id={`item-desc-${row.key}`}
                      value={row.description}
                      maxLength={2000}
                      onChange={(event) => patchItem(row.key, { description: event.target.value })}
                      placeholder="z. B. Monatsbetreuung [MONAT JAHR]"
                      aria-invalid={!!fieldMessage(`${base}.description`)}
                    />
                    {fieldMessage(`${base}.description`) && <p className="text-sm text-destructive">{fieldMessage(`${base}.description`)}</p>}
                  </div>
                  <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                    <div className="grid gap-2">
                      <Label htmlFor={`item-name-${row.key}`}>Kurzname (optional)</Label>
                      <Input
                        id={`item-name-${row.key}`}
                        value={row.name}
                        maxLength={300}
                        onChange={(event) => patchItem(row.key, { name: event.target.value })}
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div className="grid gap-2">
                        <Label htmlFor={`item-qty-${row.key}`}>Menge</Label>
                        <Input
                          id={`item-qty-${row.key}`}
                          inputMode="decimal"
                          value={row.quantity}
                          onChange={(event) => patchItem(row.key, { quantity: event.target.value })}
                          aria-invalid={!!fieldMessage(`${base}.quantity`)}
                        />
                        {fieldMessage(`${base}.quantity`) && <p className="text-sm text-destructive">{fieldMessage(`${base}.quantity`)}</p>}
                      </div>
                      <div className="grid gap-2">
                        <Label htmlFor={`item-unit-${row.key}`}>Einheit</Label>
                        <Input
                          id={`item-unit-${row.key}`}
                          value={row.unit}
                          maxLength={32}
                          onChange={(event) => patchItem(row.key, { unit: event.target.value })}
                          aria-invalid={!!fieldMessage(`${base}.unit`)}
                        />
                        {fieldMessage(`${base}.unit`) && <p className="text-sm text-destructive">{fieldMessage(`${base}.unit`)}</p>}
                      </div>
                    </div>
                  </div>
                  <div className="grid min-w-0 gap-3 sm:grid-cols-3">
                    <div className="grid gap-2">
                      <Label htmlFor={`item-price-${row.key}`}>Nettopreis (EUR)</Label>
                      <Input
                        id={`item-price-${row.key}`}
                        inputMode="decimal"
                        value={row.price}
                        onChange={(event) => patchItem(row.key, { price: event.target.value })}
                        placeholder="z. B. 30,00"
                        aria-invalid={!!fieldMessage(`${base}.net_price`)}
                      />
                      {fieldMessage(`${base}.net_price`) && <p className="text-sm text-destructive">{fieldMessage(`${base}.net_price`)}</p>}
                    </div>
                    <div className="grid gap-2">
                      <Label htmlFor={`item-tax-${row.key}`}>Steuersatz (%)</Label>
                      <Select
                        items={[
                          { value: "19", label: "19 %" },
                          { value: "7", label: "7 %" },
                          { value: "0", label: "0 % (befreit)" },
                        ]}
                        value={row.taxRate}
                        onValueChange={(value) => patchItem(row.key, { taxRate: value ?? "19" })}
                      >
                        <SelectTrigger id={`item-tax-${row.key}`}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent alignItemWithTrigger={false}>
                          <SelectGroup>
                            <SelectItem value="19">19 %</SelectItem>
                            <SelectItem value="7">7 %</SelectItem>
                            <SelectItem value="0">0 % (befreit)</SelectItem>
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="grid gap-2">
                      <Label htmlFor={`item-period-${row.key}`}>Leistungszeitraum</Label>
                      <Select
                        items={[
                          { value: "month", label: "Kalendermonat" },
                          { value: "explicit", label: "Je Entwurf angeben" },
                        ]}
                        value={row.periodKind}
                        onValueChange={(value) => patchItem(row.key, { periodKind: value === "explicit" ? "explicit" : "month" })}
                      >
                        <SelectTrigger id={`item-period-${row.key}`}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent alignItemWithTrigger={false}>
                          <SelectGroup>
                            <SelectItem value="month">Kalendermonat</SelectItem>
                            <SelectItem value="explicit">Je Entwurf angeben</SelectItem>
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                  {row.taxRate === "0" && (
                    <div className="grid gap-2">
                      <Label htmlFor={`item-exempt-${row.key}`}>Befreiungsgrund</Label>
                      <Input
                        id={`item-exempt-${row.key}`}
                        value={row.exemption}
                        maxLength={2000}
                        onChange={(event) => patchItem(row.key, { exemption: event.target.value })}
                        placeholder="z. B. Kleinunternehmer nach § 19 UStG"
                        aria-invalid={!!fieldMessage(`${base}.tax_exemption_reason`)}
                      />
                      {fieldMessage(`${base}.tax_exemption_reason`) && <p className="text-sm text-destructive">{fieldMessage(`${base}.tax_exemption_reason`)}</p>}
                    </div>
                  )}
                  {row.periodKind === "month" && (
                    <div className="grid gap-2">
                      <Label htmlFor={`item-offset-${row.key}`}>Monatsversatz zum gewählten Monat</Label>
                      <Input
                        id={`item-offset-${row.key}`}
                        inputMode="numeric"
                        value={row.offset}
                        onChange={(event) => patchItem(row.key, { offset: event.target.value })}
                        placeholder="0 = gewählter Monat, -1 = Vormonat"
                        aria-invalid={!!fieldMessage(`${base}.service_period`)}
                      />
                      {fieldMessage(`${base}.service_period`) && <p className="text-sm text-destructive">{fieldMessage(`${base}.service_period`)}</p>}
                    </div>
                  )}
                  {items.length > 1 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="w-fit text-destructive"
                      onClick={() => setItems((rows) => rows.filter((item) => item.key !== row.key))}
                    >
                      <Trash2Icon data-icon="inline-start" />
                      Position entfernen
                    </Button>
                  )}
                </fieldset>
              )
            })}
            <Button
              type="button"
              variant="outline"
              className="w-fit"
              onClick={() => setItems((rows) => [...rows, rowFromPayload(rows.length)])}
            >
              <PlusIcon data-icon="inline-start" />
              Position hinzufügen
            </Button>
          </div>
        </form>
        </div>
        <Separator />
        <DrawerFooter className="p-4 sm:flex-row sm:justify-end sm:p-6">
          <Button variant="outline" className="h-auto min-h-8 whitespace-normal" onClick={() => setOpen(false)} disabled={busy}>
            Abbrechen
          </Button>
          <Button form="invoice-template-form" type="submit" className="h-auto min-h-8 whitespace-normal" disabled={busy || !open}>
            {busy ? "Wird gespeichert …" : editing ? "Änderungen speichern" : "Vorlage anlegen"}
          </Button>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  )
}
