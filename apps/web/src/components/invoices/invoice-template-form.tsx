"use client"

import { useEffect, useMemo, useState } from "react"
import { PlusIcon, Trash2Icon } from "lucide-react"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import {
  Drawer,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer"
import {
  Field,
  FieldDescription,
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
  InputGroupText,
} from "@/components/ui/input-group"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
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
import { ContactPicker } from "./invoice-fields"

type PeriodChoice = "0" | "-1" | "1" | "custom" | "explicit"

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
  customOffset: boolean
}

function blankRow(): ItemRow {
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
    customOffset: false,
  }
}

/** "100.0000" → "100", "12.5000" → "12.5": gleicher Wert, lesbarer im Feld. */
function trimDecimal(value: string): string {
  return /^-?\d+\.\d+$/.test(value) ? value.replace(/\.?0+$/, "") : value
}

function rowsFromTemplate(template: InvoiceTemplate): ItemRow[] {
  return template.items.map((item) => {
    const offset =
      item.service_period?.kind === "month"
        ? String(item.service_period.offset)
        : "0"
    return {
      key: crypto.randomUUID(),
      description: item.description ?? "",
      name: item.name ?? "",
      quantity:
        item.quantity === null || item.quantity === undefined
          ? ""
          : String(item.quantity),
      unit: item.unit ?? "Stk",
      price: trimDecimal(item.net_price_eur ?? minorInput(item.net_price).replace(",", ".")),
      taxRate:
        item.tax_rate === null || item.tax_rate === undefined
          ? "19"
          : String(item.tax_rate),
      exemption: item.tax_exemption_reason ?? "",
      periodKind:
        item.service_period?.kind === "explicit" ? "explicit" : "month",
      offset,
      customOffset: !["0", "-1", "1"].includes(offset),
    }
  })
}

function periodChoice(row: ItemRow): PeriodChoice {
  if (row.periodKind === "explicit") return "explicit"
  if (row.customOffset) return "custom"
  return row.offset === "-1" || row.offset === "1" ? row.offset : "0"
}

const periodOptions: { value: PeriodChoice; label: string }[] = [
  { value: "0", label: "Abrechnungsmonat" },
  { value: "-1", label: "Vormonat" },
  { value: "1", label: "Folgemonat" },
  { value: "custom", label: "Anderer Monat" },
  { value: "explicit", label: "Beim Entwurf angeben" },
]

const taxOptions = [
  { value: "19", label: "19 %" },
  { value: "7", label: "7 %" },
  { value: "0", label: "0 %, steuerfrei" },
]

type ServerField = { path: string; message: string }

/** Zahlungsziel als Tage ab Rechnungsdatum oder als eigener Text. */
export function PaymentTermsFields({
  idPrefix,
  kind,
  days,
  text,
  onKind,
  onDays,
  onText,
  daysError,
  textError,
  disabled,
}: {
  idPrefix: string
  kind: "relative" | "custom"
  days: string
  text: string
  onKind: (kind: "relative" | "custom") => void
  onDays: (days: string) => void
  onText: (text: string) => void
  daysError?: string
  textError?: string
  disabled?: boolean
}) {
  return (
    <FieldGroup className="gap-3">
      <ToggleGroup
        aria-label="Art des Zahlungsziels"
        variant="outline"
        size="sm"
        value={[kind]}
        disabled={disabled}
        onValueChange={(value) => {
          const next = value[0]
          if (next === "relative" || next === "custom") onKind(next)
        }}
      >
        <ToggleGroupItem value="relative" className="text-muted-foreground aria-pressed:text-foreground">Tage ab Rechnungsdatum</ToggleGroupItem>
        <ToggleGroupItem value="custom" className="text-muted-foreground aria-pressed:text-foreground">Eigener Text</ToggleGroupItem>
      </ToggleGroup>
      {kind === "relative" ? (
        <Field data-invalid={!!daysError}>
          <FieldLabel htmlFor={`${idPrefix}-days`} className="sr-only">
            Zahlungsziel in Tagen
          </FieldLabel>
          <InputGroup className="max-w-48">
            <InputGroupInput
              id={`${idPrefix}-days`}
              inputMode="numeric"
              value={days}
              disabled={disabled}
              placeholder="14"
              aria-invalid={!!daysError}
              onChange={(event) => onDays(event.target.value)}
            />
            <InputGroupAddon align="inline-end">
              <InputGroupText>Tage</InputGroupText>
            </InputGroupAddon>
          </InputGroup>
          <FieldError>{daysError}</FieldError>
        </Field>
      ) : (
        <Field data-invalid={!!textError}>
          <FieldLabel htmlFor={`${idPrefix}-text`} className="sr-only">
            Zahlungsvereinbarung
          </FieldLabel>
          <Input
            id={`${idPrefix}-text`}
            value={text}
            maxLength={2000}
            disabled={disabled}
            placeholder="z. B. Zahlbar innerhalb von 14 Tagen ohne Abzug"
            aria-invalid={!!textError}
            onChange={(event) => onText(event.target.value)}
          />
          <FieldError>{textError}</FieldError>
        </Field>
      )}
    </FieldGroup>
  )
}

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
  const [confirmDiscard, setConfirmDiscard] = useState(false)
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
    editing && editing.items.length ? rowsFromTemplate(editing) : [blankRow()],
  )
  const [busy, setBusy] = useState(false)
  const [summary, setSummary] = useState<string | null>(null)
  const [serverFields, setServerFields] = useState<ServerField[]>([])
  const [clientErrors, setClientErrors] = useState<Record<string, string>>({})

  const snapshot = JSON.stringify(
    [name, contactId, notes, payKind, days, payText, items],
    (key, value) => (key === "key" ? undefined : value),
  )
  const [initialSnapshot] = useState(snapshot)
  const dirty = snapshot !== initialSnapshot && !savedTemplate

  useEffect(() => {
    if (!dirty && !busy) return
    const guard = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener("beforeunload", guard)
    return () => window.removeEventListener("beforeunload", guard)
  }, [dirty, busy])

  function requestClose() {
    if (busy) return
    if (dirty) setConfirmDiscard(true)
    else setOpen(false)
  }

  function fieldMessage(path: string): string | undefined {
    return (
      clientErrors[path] ??
      serverFields.find((field) => field.path === path)?.message
    )
  }

  const contactIssues = useMemo(() => {
    const message = clientErrors.contact_id ?? serverFields.find((field) => field.path === "contact_id")?.message
    return message ? [{ path: "contact_id", message }] : []
  }, [clientErrors, serverFields])

  function clearErrors(...paths: string[]) {
    setClientErrors((current) => {
      if (!paths.some((path) => path in current)) return current
      const next = { ...current }
      for (const path of paths) delete next[path]
      return next
    })
    setServerFields((current) =>
      current.some((field) => paths.includes(field.path))
        ? current.filter((field) => !paths.includes(field.path))
        : current,
    )
  }

  const itemErrorPath: Partial<Record<keyof ItemRow, string>> = {
    description: "description",
    name: "description",
    quantity: "quantity",
    unit: "unit",
    price: "net_price",
    taxRate: "tax_exemption_reason",
    exemption: "tax_exemption_reason",
    periodKind: "service_period",
    offset: "service_period",
    customOffset: "service_period",
  }

  function patchItem(key: string, patch: Partial<ItemRow>) {
    const index = items.findIndex((row) => row.key === key)
    const paths = (Object.keys(patch) as (keyof ItemRow)[])
      .map((field) => itemErrorPath[field])
      .filter((path): path is string => !!path)
      .map((path) => `items.${index}.${path}`)
    if (paths.length) clearErrors(...paths)
    setItems((rows) => rows.map((row) => (row.key === key ? { ...row, ...patch } : row)))
  }

  function removeItem(key: string) {
    setItems((rows) => rows.filter((item) => item.key !== key))
    // Positionsfehler hängen am Index und passen nach dem Entfernen nicht mehr.
    setClientErrors((current) => Object.fromEntries(Object.entries(current).filter(([path]) => !path.startsWith("items."))))
    setServerFields((current) => current.filter((field) => !field.path.startsWith("items.")))
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (busy || !open || savedTemplate) return
    const errors: Record<string, string> = {}
    if (!name.trim()) errors.name = "Gib der Vorlage einen Namen."
    if (!contactId) errors.contact_id = "Wähle einen Kunden."
    if (items.length === 0) errors.items = "Erfasse mindestens eine Position."
    let payment: TemplatePaymentPayload | null = null
    if (payKind === "relative") {
      const parsed = Number(days)
      if (days.trim() === "" || !Number.isInteger(parsed) || parsed < 0 || parsed > 3650)
        errors["payment_terms.days"] = "Gib ganze Tage zwischen 0 und 3650 an."
      else payment = { kind: "relative", anchor: "issue_date", days: parsed }
    } else {
      if (!payText.trim())
        errors["payment_terms.text"] = "Beschreibe die Zahlungsvereinbarung."
      else payment = { kind: "custom", text: payText.trim() }
    }
    const payloadItems: TemplateItemPayload[] = []
    items.forEach((row, index) => {
      const base = `items.${index}`
      if (!row.description.trim() && !row.name.trim())
        errors[`${base}.description`] = "Beschreibe die Leistung."
      if (!row.quantity.trim()) errors[`${base}.quantity`] = "Menge fehlt."
      if (!row.unit.trim()) errors[`${base}.unit`] = "Einheit fehlt."
      if (!row.price.trim()) errors[`${base}.net_price`] = "Nettopreis fehlt."
      if (row.taxRate === "0" && !row.exemption.trim())
        errors[`${base}.tax_exemption_reason`] = "Bei 0 % ist ein Befreiungsgrund nötig."
      let offset = 0
      if (row.periodKind === "month") {
        offset = Number(row.offset)
        if (row.offset.trim() === "" || !Number.isInteger(offset) || Math.abs(offset) > 120)
          errors[`${base}.service_period`] = "Gib einen Versatz zwischen -120 und 120 Monaten an."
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
        if (next) return
        details.cancel()
        requestClose()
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
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-6 overflow-y-auto p-4 sm:p-6">
          {summary && (
            <Alert variant="destructive">
              <AlertTitle>{editing ? "Änderungen nicht gespeichert" : "Vorlage nicht angelegt"}</AlertTitle>
              <AlertDescription>
                <p>{summary}</p>
                {unmapped.length > 0 && (
                  <ul className="mt-2 flex list-disc flex-col gap-1 pl-5">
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
          <form id="invoice-template-form" onSubmit={submit} className="flex min-w-0 flex-col gap-8">
            <FieldGroup className="gap-5">
              <div className="grid min-w-0 gap-5 sm:grid-cols-2">
                <Field data-invalid={!!fieldMessage("name")} className="min-w-0">
                  <FieldLabel htmlFor="template-name">Name der Vorlage</FieldLabel>
                  <Input
                    id="template-name"
                    value={name}
                    maxLength={200}
                    disabled={busy}
                    onChange={(event) => { setName(event.target.value); clearErrors("name") }}
                    placeholder="z. B. Monatsbetreuung Basis"
                    aria-invalid={!!fieldMessage("name")}
                  />
                  <FieldError>{fieldMessage("name")}</FieldError>
                </Field>
                <ContactPicker
                  path="contact_id"
                  label="Kunde"
                  contacts={customers}
                  value={contactId}
                  onValue={(value) => { setContactId(value); clearErrors("contact_id") }}
                  issues={contactIssues}
                  disabled={busy}
                />
              </div>
              <Field data-invalid={!!fieldMessage("notes")}>
                <FieldLabel htmlFor="template-notes">Notiz</FieldLabel>
                <Textarea
                  id="template-notes"
                  value={notes}
                  maxLength={10000}
                  disabled={busy}
                  rows={2}
                  onChange={(event) => { setNotes(event.target.value); clearErrors("notes") }}
                  aria-invalid={!!fieldMessage("notes")}
                />
                <FieldDescription>
                  [MONAT JAHR] wird im Entwurf durch den Abrechnungsmonat ersetzt.
                </FieldDescription>
                <FieldError>{fieldMessage("notes")}</FieldError>
              </Field>
            </FieldGroup>

            <FieldSet className="min-w-0 gap-3">
              <FieldLegend>Zahlungsziel</FieldLegend>
              <PaymentTermsFields
                idPrefix="template-pay"
                kind={payKind}
                days={days}
                text={payText}
                onKind={(kind) => { setPayKind(kind); clearErrors("payment_terms.days", "payment_terms.text") }}
                onDays={(value) => { setDays(value); clearErrors("payment_terms.days") }}
                onText={(value) => { setPayText(value); clearErrors("payment_terms.text") }}
                daysError={fieldMessage("payment_terms.days")}
                textError={fieldMessage("payment_terms.text")}
                disabled={busy}
              />
            </FieldSet>

            <FieldSet className="min-w-0 gap-4">
              <FieldLegend>Positionen</FieldLegend>
              <FieldError>{fieldMessage("items")}</FieldError>
              {items.map((row, index) => {
                const base = `items.${index}`
                const choice = periodChoice(row)
                return (
                  <FieldSet key={row.key} className="min-w-0 gap-4 rounded-xl border p-4">
                    <div className="flex items-center justify-between gap-2">
                      <FieldLegend variant="label" className="mb-0">Position {index + 1}</FieldLegend>
                      {items.length > 1 && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          disabled={busy}
                          aria-label={`Position ${index + 1} entfernen`}
                          onClick={() => removeItem(row.key)}
                        >
                          <Trash2Icon />
                        </Button>
                      )}
                    </div>
                    <Field data-invalid={!!fieldMessage(`${base}.description`)}>
                      <FieldLabel htmlFor={`item-desc-${row.key}`}>Leistung</FieldLabel>
                      <Input
                        id={`item-desc-${row.key}`}
                        value={row.description}
                        maxLength={2000}
                        disabled={busy}
                        onChange={(event) => patchItem(row.key, { description: event.target.value })}
                        placeholder="z. B. Monatsbetreuung [MONAT JAHR]"
                        aria-invalid={!!fieldMessage(`${base}.description`)}
                      />
                      <FieldError>{fieldMessage(`${base}.description`)}</FieldError>
                    </Field>
                    <Field>
                      <FieldLabel htmlFor={`item-name-${row.key}`}>Kurzname</FieldLabel>
                      <Input
                        id={`item-name-${row.key}`}
                        value={row.name}
                        maxLength={300}
                        disabled={busy}
                        onChange={(event) => patchItem(row.key, { name: event.target.value })}
                      />
                    </Field>
                    <div className="grid min-w-0 grid-cols-2 gap-4 sm:grid-cols-4">
                      <Field data-invalid={!!fieldMessage(`${base}.quantity`)} className="min-w-0">
                        <FieldLabel htmlFor={`item-qty-${row.key}`}>Menge</FieldLabel>
                        <Input
                          id={`item-qty-${row.key}`}
                          inputMode="decimal"
                          value={row.quantity}
                          disabled={busy}
                          onChange={(event) => patchItem(row.key, { quantity: event.target.value })}
                          aria-invalid={!!fieldMessage(`${base}.quantity`)}
                        />
                        <FieldError>{fieldMessage(`${base}.quantity`)}</FieldError>
                      </Field>
                      <Field data-invalid={!!fieldMessage(`${base}.unit`)} className="min-w-0">
                        <FieldLabel htmlFor={`item-unit-${row.key}`}>Einheit</FieldLabel>
                        <Input
                          id={`item-unit-${row.key}`}
                          value={row.unit}
                          maxLength={32}
                          disabled={busy}
                          onChange={(event) => patchItem(row.key, { unit: event.target.value })}
                          aria-invalid={!!fieldMessage(`${base}.unit`)}
                        />
                        <FieldError>{fieldMessage(`${base}.unit`)}</FieldError>
                      </Field>
                      <Field data-invalid={!!fieldMessage(`${base}.net_price`)} className="min-w-0">
                        <FieldLabel htmlFor={`item-price-${row.key}`}>Nettopreis</FieldLabel>
                        <InputGroup>
                          <InputGroupInput
                            id={`item-price-${row.key}`}
                            inputMode="decimal"
                            value={row.price}
                            disabled={busy}
                            onChange={(event) => patchItem(row.key, { price: event.target.value })}
                            placeholder="0,00"
                            aria-invalid={!!fieldMessage(`${base}.net_price`)}
                          />
                          <InputGroupAddon align="inline-end">
                            <InputGroupText>€</InputGroupText>
                          </InputGroupAddon>
                        </InputGroup>
                        <FieldError>{fieldMessage(`${base}.net_price`)}</FieldError>
                      </Field>
                      <Field className="min-w-0">
                        <FieldLabel htmlFor={`item-tax-${row.key}`}>USt.</FieldLabel>
                        <Select
                          items={taxOptions}
                          value={row.taxRate}
                          disabled={busy}
                          onValueChange={(value) => patchItem(row.key, { taxRate: value ?? "19" })}
                        >
                          <SelectTrigger id={`item-tax-${row.key}`} className="w-full min-w-0">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent alignItemWithTrigger={false}>
                            <SelectGroup>
                              {taxOptions.map((option) => (
                                <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                              ))}
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                      </Field>
                    </div>
                    {row.taxRate === "0" && (
                      <Field data-invalid={!!fieldMessage(`${base}.tax_exemption_reason`)}>
                        <FieldLabel htmlFor={`item-exempt-${row.key}`}>Grund der Steuerbefreiung</FieldLabel>
                        <Input
                          id={`item-exempt-${row.key}`}
                          value={row.exemption}
                          maxLength={2000}
                          disabled={busy}
                          onChange={(event) => patchItem(row.key, { exemption: event.target.value })}
                          placeholder="z. B. Kleinunternehmer nach § 19 UStG"
                          aria-invalid={!!fieldMessage(`${base}.tax_exemption_reason`)}
                        />
                        <FieldError>{fieldMessage(`${base}.tax_exemption_reason`)}</FieldError>
                      </Field>
                    )}
                    <div className="grid min-w-0 gap-4 sm:grid-cols-2">
                      <Field data-invalid={!!fieldMessage(`${base}.service_period`)} className="min-w-0">
                        <FieldLabel htmlFor={`item-period-${row.key}`}>Leistungszeitraum</FieldLabel>
                        <Select
                          items={periodOptions}
                          value={choice}
                          disabled={busy}
                          onValueChange={(value) => {
                            if (value === "explicit") patchItem(row.key, { periodKind: "explicit", customOffset: false })
                            else if (value === "custom") patchItem(row.key, { periodKind: "month", customOffset: true })
                            else if (value) patchItem(row.key, { periodKind: "month", customOffset: false, offset: value })
                          }}
                        >
                          <SelectTrigger id={`item-period-${row.key}`} className="w-full min-w-0">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent alignItemWithTrigger={false}>
                            <SelectGroup>
                              {periodOptions.map((option) => (
                                <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                              ))}
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                        {choice === "explicit" && (
                          <FieldDescription>Von und bis fragt der Entwurf ab.</FieldDescription>
                        )}
                        {choice !== "custom" && <FieldError>{fieldMessage(`${base}.service_period`)}</FieldError>}
                      </Field>
                      {choice === "custom" && (
                        <Field data-invalid={!!fieldMessage(`${base}.service_period`)} className="min-w-0">
                          <FieldLabel htmlFor={`item-offset-${row.key}`}>Monate ab Abrechnungsmonat</FieldLabel>
                          <Input
                            id={`item-offset-${row.key}`}
                            inputMode="numeric"
                            value={row.offset}
                            disabled={busy}
                            onChange={(event) => patchItem(row.key, { offset: event.target.value })}
                            aria-invalid={!!fieldMessage(`${base}.service_period`)}
                          />
                          <FieldDescription>-2 ist der vorletzte Monat, 2 der übernächste.</FieldDescription>
                          <FieldError>{fieldMessage(`${base}.service_period`)}</FieldError>
                        </Field>
                      )}
                    </div>
                  </FieldSet>
                )
              })}
              <Button
                type="button"
                variant="outline"
                className="w-fit"
                disabled={busy}
                onClick={() => { setItems((rows) => [...rows, blankRow()]); clearErrors("items") }}
              >
                <PlusIcon data-icon="inline-start" />
                Position hinzufügen
              </Button>
            </FieldSet>
          </form>
        </div>
        <Separator />
        <DrawerFooter className="flex-row flex-wrap justify-end gap-2 p-4 sm:p-6">
          <Button variant="outline" onClick={requestClose} disabled={busy}>
            Abbrechen
          </Button>
          <Button form="invoice-template-form" type="submit" disabled={busy || !open}>
            {busy && <Spinner data-icon="inline-start" aria-hidden />}
            {editing ? "Änderungen speichern" : "Vorlage anlegen"}
          </Button>
        </DrawerFooter>
        <AlertDialog open={confirmDiscard} onOpenChange={(next) => { if (!next) setConfirmDiscard(false) }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Änderungen verwerfen?</AlertDialogTitle>
              <AlertDialogDescription>
                {editing ? "Deine Änderungen an der Vorlage gehen verloren." : "Die neue Vorlage wird nicht angelegt."}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Weiter bearbeiten</AlertDialogCancel>
              <Button
                variant="destructive"
                onClick={() => {
                  setConfirmDiscard(false)
                  setOpen(false)
                }}
              >
                Verwerfen
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DrawerContent>
    </Drawer>
  )
}
