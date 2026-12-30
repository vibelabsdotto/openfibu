"use client"

import { useCompanyVat } from "@/lib/use-company-vat"
import { useEffect, useMemo, useRef, useState } from "react"
import { CalendarPlusIcon } from "lucide-react"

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
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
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
import { clearlyRejected, type InvoiceOwner } from "@/lib/invoice-api"
import {
  blankItem,
  SMALL_BUSINESS_REASON,
  minorInput,
  parseMinor,
  type FieldIssue,
  type InvoiceContact,
  type ItemForm,
} from "@/lib/invoices"
import {
  createTemplate,
  templateError,
  TemplateApiError,
  updateTemplate,
  type InvoiceTemplate,
  type TemplateItem,
  type TemplateItemPayload,
  templateTermsForm,
  templateTermsPayload,
  type TemplateTermsForm,
} from "@/lib/invoice-templates"
import {
  ContactPicker,
  fieldErrors,
  InvoiceInput,
  InvoiceItemsFields,
  InvoiceTextarea,
  PaymentFields,
} from "./invoice-fields"

type PeriodChoice = "0" | "-1" | "1" | "custom" | "explicit"

/** Template-only billing period per item; the shared item fields know dates only. */
type PeriodMeta = {
  periodKind: "month" | "explicit"
  offset: string
  customOffset: boolean
}

/** Shared invoice item model plus the template period. New rows from the shared fields lack it. */
type TemplateRow = ItemForm & Partial<PeriodMeta>

const defaultPeriod: PeriodMeta = { periodKind: "month", offset: "0", customOffset: false }

function periodOf(row: TemplateRow): PeriodMeta {
  return {
    periodKind: row.periodKind ?? defaultPeriod.periodKind,
    offset: row.offset ?? defaultPeriod.offset,
    customOffset: row.customOffset ?? defaultPeriod.customOffset,
  }
}

function blankRow(smallBusiness: boolean): TemplateRow {
  return { ...blankItem(), ...(smallBusiness ? { tax_rate: "0" } : {}), ...defaultPeriod }
}

/** "100.0000" → "100", "12.5000" → "12.5": gleicher Wert, lesbarer im Feld. */
function trimDecimal(value: string): string {
  return /^-?\d+\.\d+$/.test(value) ? value.replace(/\.?0+$/, "") : value
}

/** Stored net price as editor text, e.g. 1000000 → "100,00". */
function priceText(item: TemplateItem): string {
  if (item.net_price != null && Number.isSafeInteger(item.net_price))
    return minorInput(item.net_price).replace(/(,\d{2}\d*?)0+$/, "$1")
  return (item.net_price_eur ?? "").replace(".", ",")
}

/** Minor units (SCALE=4) as API euro text, e.g. 199900 → "19.99". */
function euroText(minor: bigint): string {
  const scale = BigInt(10000)
  const fraction = String(minor % scale).padStart(4, "0").replace(/0+$/, "")
  return fraction ? `${minor / scale}.${fraction}` : String(minor / scale)
}

function rowsFromTemplate(template: InvoiceTemplate): TemplateRow[] {
  return template.items.map((item) => {
    const offset =
      item.service_period?.kind === "month"
        ? String(item.service_period.offset)
        : "0"
    return {
      ...blankItem(),
      name: item.name ?? "",
      description: item.description ?? "",
      quantity:
        item.quantity === null || item.quantity === undefined
          ? ""
          : trimDecimal(String(item.quantity)),
      unit: item.unit ?? "Stk",
      price: priceText(item),
      tax_rate:
        item.tax_rate === null || item.tax_rate === undefined
          ? "19"
          : String(Number(item.tax_rate)),
      tax_exemption_reason: item.tax_exemption_reason ?? "",
      periodKind:
        item.service_period?.kind === "explicit" ? "explicit" : "month",
      offset,
      customOffset: !["0", "-1", "1"].includes(offset),
    }
  })
}

function periodChoice(period: PeriodMeta): PeriodChoice {
  if (period.periodKind === "explicit") return "explicit"
  if (period.customOffset) return "custom"
  return period.offset === "-1" || period.offset === "1" ? period.offset : "0"
}

const periodOptions: { value: PeriodChoice; label: string }[] = [
  { value: "0", label: "Abrechnungsmonat" },
  { value: "-1", label: "Vormonat" },
  { value: "1", label: "Folgemonat" },
  { value: "custom", label: "Anderer Monat" },
  { value: "explicit", label: "Beim Entwurf angeben" },
]

/** Which error paths an edit of an item field resolves. */
const itemErrorPaths: Partial<Record<keyof TemplateRow, string[]>> = {
  name: ["name", "description"],
  description: ["description", "name"],
  quantity: ["quantity"],
  unit: ["unit"],
  price: ["net_price"],
  price_error: ["net_price"],
  tax_rate: ["tax_rate", "tax_exemption_reason"],
  tax_exemption_reason: ["tax_exemption_reason"],
  service_period_start: ["service_period_start", "service_period"],
  service_period_end: ["service_period_start", "service_period"],
  discount: ["discount"],
  periodKind: ["service_period"],
  offset: ["service_period"],
  customOffset: ["service_period"],
}

const mappedItemPath =
  /^items\.\d+\.(name|description|quantity|unit|net_price|tax_rate|tax_exemption_reason|service_period|service_period_start|discount)$/

type ServerField = { path: string; message: string }

export function InvoiceTemplateForm(props: Omit<Parameters<typeof TemplateForm>[0], "smallBusiness">) {
  const { loading, smallBusiness } = useCompanyVat()
  return !props.initial && loading ? null : <TemplateForm {...props} smallBusiness={smallBusiness} />
}

function TemplateForm({
  smallBusiness,
  owner,
  customers,
  initial,
  finalFocus,
  onSaved,
  onClose,
}: {
  smallBusiness: boolean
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
  // Shared payment editor; the mapping keeps stored template terms unchanged.
  const [terms, setTerms] = useState<TemplateTermsForm>(() => templateTermsForm(editing?.payment_terms))
  const [items, setItems] = useState<TemplateRow[]>(() =>
    editing && editing.items.length ? rowsFromTemplate(editing) : [blankRow(smallBusiness)],
  )
  // Older templates with a rate keep it until someone changes it.
  const noVat = smallBusiness && items.every((item) => item.tax_rate === "0")
  const [busy, setBusy] = useState(false)
  // One key per opened form. Renewed only after a clear rejection.
  const [createKey, setCreateKey] = useState(() => crypto.randomUUID())
  // Body of a create whose answer got lost. Inputs stay locked and the retry
  // resends exactly this body, so the API returns the same template.
  const [pending, setPending] = useState<Parameters<typeof createTemplate>[0] | null>(null)
  const locked = busy || !!pending
  const sending = useRef(false)
  const [summary, setSummary] = useState<string | null>(null)
  const [serverFields, setServerFields] = useState<ServerField[]>([])
  const [clientErrors, setClientErrors] = useState<Record<string, string>>({})

  const snapshot = JSON.stringify(
    [name, contactId, notes, terms, items],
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

  /** Client and server errors in the shape the shared invoice fields read. */
  const issues = useMemo<FieldIssue[]>(
    () => [
      ...Object.entries(clientErrors).map(([path, message]) => ({ path, message })),
      ...serverFields.filter((field) => !(field.path in clientErrors)),
    ],
    [clientErrors, serverFields],
  )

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

  function clearItemErrors() {
    // Positionsfehler hängen am Index und passen nach Hinzufügen oder Entfernen nicht mehr.
    const stale = (path: string) => path === "items" || path.startsWith("items.")
    setClientErrors((current) => Object.fromEntries(Object.entries(current).filter(([path]) => !stale(path))))
    setServerFields((current) => current.filter((field) => !stale(field.path)))
  }

  function changeItems(next: TemplateRow[]) {
    const sameRows =
      next.length === items.length && next.every((row, index) => row.key === items[index].key)
    if (!sameRows) clearItemErrors()
    else {
      const paths: string[] = []
      next.forEach((row, index) => {
        const before = items[index]
        for (const key of Object.keys({ ...before, ...row }) as (keyof TemplateRow)[])
          if (row[key] !== before[key])
            for (const path of itemErrorPaths[key] ?? []) paths.push(`items.${index}.${path}`)
      })
      if (paths.length) clearErrors(...paths)
    }
    setItems(next)
  }

  function patchItem(key: string, patch: Partial<TemplateRow>) {
    changeItems(items.map((row) => (row.key === key ? { ...row, ...patch } : row)))
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (busy || !open || savedTemplate) return
    if (pending) {
      await send(pending)
      return
    }
    const errors: Record<string, string> = {}
    if (!name.trim()) errors.name = "Gib der Vorlage einen Namen."
    if (!contactId) errors.contact_id = "Wähle einen Kunden."
    if (items.length === 0) errors.items = "Erfasse mindestens eine Position."
    const { payment, errors: paymentErrors } = templateTermsPayload(terms)
    Object.assign(errors, paymentErrors)
    const payloadItems: TemplateItemPayload[] = []
    items.forEach((row, index) => {
      const base = `items.${index}`
      const title = (row.name ?? "").trim()
      const exemption = row.tax_exemption_reason.trim() || (noVat ? SMALL_BUSINESS_REASON : "")
      if (!row.description.trim() && !title)
        errors[`${base}.name`] = "Leistung angeben."
      if (!row.quantity.trim()) errors[`${base}.quantity`] = "Menge fehlt."
      let price = ""
      if (row.price_error) errors[`${base}.net_price`] = row.price_error
      else if (!row.price.trim()) errors[`${base}.net_price`] = "Preis netto fehlt."
      else {
        try {
          price = euroText(parseMinor(row.price))
        } catch {
          errors[`${base}.net_price`] = "Preis netto als Eurobetrag angeben, z. B. 19,99."
        }
      }
      if (!["19", "7", "0"].includes(row.tax_rate))
        errors[`${base}.tax_rate`] = "Steuersatz wählen."
      else if (row.tax_rate === "0" && !exemption)
        errors[`${base}.tax_exemption_reason`] = "Bei 0 % ist ein Befreiungsgrund nötig."
      // The template DTO has no item discount; never drop one silently.
      if (row.discount)
        errors[`${base}.discount`] = "Rabatte gehen in Vorlagen noch nicht. Entferne den Rabatt."
      if (row.service_period_start || row.service_period_end)
        errors[`${base}.service_period_start`] =
          "Feste Daten gehen in Vorlagen nicht. Entferne den Zeitraum und wähl ihn im Feld „Leistungszeitraum“ der Position."
      const period = periodOf(row)
      let offset = 0
      if (period.periodKind === "month") {
        offset = Number(period.offset)
        if (period.offset.trim() === "" || !Number.isInteger(offset) || Math.abs(offset) > 120)
          errors[`${base}.service_period`] = "Gib einen Versatz zwischen -120 und 120 Monaten an."
      }
      if (Object.keys(errors).some((key) => key === base || key.startsWith(`${base}.`))) return
      payloadItems.push({
        description: row.description.trim(),
        ...(title ? { name: title } : {}),
        quantity: row.quantity.trim(),
        unit: row.unit.trim() || "Stk",
        net_price_eur: price,
        tax_rate: row.tax_rate,
        ...(row.tax_rate === "0" && exemption ? { tax_exemption_reason: exemption } : {}),
        service_period:
          period.periodKind === "month" ? { kind: "month", offset } : { kind: "explicit" },
      })
    })
    setClientErrors(errors)
    if (Object.keys(errors).length > 0 || !payment) {
      setSummary("Bitte prüfe die markierten Angaben.")
      return
    }
    if (!editing) {
      await send({
        idempotency_key: createKey,
        name: name.trim(),
        contact_id: contactId,
        notes,
        items: payloadItems,
        payment_terms: payment,
      })
      return
    }
    setBusy(true)
    setSummary(null)
    setServerFields([])
    try {
      const saved = await updateTemplate(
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

  async function send(body: Parameters<typeof createTemplate>[0]) {
    if (sending.current) return
    sending.current = true
    setBusy(true)
    setSummary(null)
    setServerFields([])
    try {
      const saved = await createTemplate(body, owner)
      setPending(null)
      setSavedTemplate(saved)
      setOpen(false)
    } catch (cause) {
      if (clearlyRejected(cause)) {
        // Nothing was written: the next attempt gets a new key for its content.
        setPending(null)
        setCreateKey(crypto.randomUUID())
        if (cause instanceof TemplateApiError) setServerFields(cause.fields)
        setSummary(templateError(cause))
      } else {
        setPending(body)
        setSummary("Erneut versuchen legt keine zweite Vorlage an.")
      }
    } finally {
      sending.current = false
      setBusy(false)
    }
  }

  const unmapped = serverFields.filter(
    (field) =>
      !(
        field.path === "name" ||
        field.path === "contact_id" ||
        field.path === "notes" ||
        field.path === "items" ||
        field.path.startsWith("payment_terms") ||
        mappedItemPath.test(field.path)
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
            <Alert variant={pending ? "default" : "destructive"}>
              <AlertTitle>{pending ? "Ergebnis unklar" : editing ? "Änderungen nicht gespeichert" : "Vorlage nicht angelegt"}</AlertTitle>
              <AlertDescription>
                <p>{summary}</p>
                {unmapped.length > 0 && (
                  <ul className="mt-2 flex list-disc flex-col gap-1 pl-5">
                    {unmapped.map((field) => (
                      <li key={`${field.path}:${field.message}`}>{field.message}</li>
                    ))}
                  </ul>
                )}
              </AlertDescription>
            </Alert>
          )}
          <form id="invoice-template-form" onSubmit={submit} className="flex min-w-0 flex-col gap-8">
            <FieldGroup className="@container/template gap-5">
              <div className="grid min-w-0 items-start gap-5 @lg/template:grid-cols-2">
                <InvoiceInput
                  path="name"
                  label="Name der Vorlage"
                  value={name}
                  maxLength={200}
                  disabled={locked}
                  onValue={(value) => { setName(value); clearErrors("name") }}
                  placeholder="z. B. Monatsbetreuung Basis"
                  issues={issues}
                />
                <ContactPicker
                  path="contact_id"
                  label="Kunde"
                  contacts={customers}
                  value={contactId}
                  onValue={(value) => { setContactId(value); clearErrors("contact_id") }}
                  issues={issues}
                  disabled={locked}
                />
              </div>
            </FieldGroup>

            <PaymentFields
              form={terms}
              onChange={(next) => { setTerms(next); clearErrors("payment_terms", "payment_terms.days", "payment_terms.text") }}
              issues={issues}
              disabled={locked}
              showDuePreview={false}
              kinds={["relative", "custom"]}
              customDueDate={false}
              allowNone={false}
            />

            <InvoiceItemsFields
              items={items}
              onChange={(next) => changeItems(next as TemplateRow[])}
              issues={issues}
              disabled={locked}
              hidden={["discount", "service_period"]}
              {...(noVat ? { settings: { tax_regime: "small_business" as const, tax_exemption_reason: SMALL_BUSINESS_REASON } } : {})}
              renderItemExtras={(item, index) => {
                // The shared fields hand back our own rows; look up by key so the period meta is current.
                const row: TemplateRow = items.find((entry) => entry.key === item.key) ?? item
                const period = periodOf(row)
                const choice = periodChoice(period)
                const periodErrors = fieldErrors(issues, `items.${index}.service_period`)
                return (
                  <div className="flex min-w-0 flex-col items-start gap-2">
                    <div className="grid w-full min-w-0 items-start gap-3 @lg/items:grid-cols-[minmax(0,13rem)_minmax(0,10rem)]">
                      <Field data-invalid={periodErrors.length > 0 && choice !== "custom"} className="min-w-0">
                        <FieldLabel htmlFor={`item-period-${row.key}`}>Leistungszeitraum</FieldLabel>
                        <Select
                          items={periodOptions}
                          value={choice}
                          disabled={locked}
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
                        {choice !== "custom" && <FieldError errors={periodErrors} />}
                      </Field>
                      {choice === "custom" && (
                        <Field data-invalid={periodErrors.length > 0} className="min-w-0">
                          <FieldLabel htmlFor={`item-offset-${row.key}`}>Monate ab Abrechnungsmonat</FieldLabel>
                          <Input
                            id={`item-offset-${row.key}`}
                            inputMode="numeric"
                            value={period.offset}
                            disabled={locked}
                            onChange={(event) => patchItem(row.key, { offset: event.target.value })}
                            aria-invalid={periodErrors.length > 0}
                          />
                          <FieldDescription>-2 ist der vorletzte Monat, 2 der übernächste.</FieldDescription>
                          <FieldError errors={periodErrors} />
                        </Field>
                      )}
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      className="-ml-2 w-fit"
                      disabled={locked}
                      aria-label={`Abrechnungsmonat in Leistung ${index + 1} einfügen`}
                      onClick={() => patchItem(row.key, { name: withMonthToken(row.name ?? "") })}
                    >
                      <CalendarPlusIcon data-icon="inline-start" />
                      Monat einfügen
                    </Button>
                  </div>
                )
              }}
            />

            <div className="flex min-w-0 flex-col gap-2">
              <InvoiceTextarea
                path="notes"
                label="Zusatztext"
                highlight
                value={notes}
                maxLength={10000}
                disabled={locked}
                rows={2}
                onValue={(value) => { setNotes(value); clearErrors("notes") }}
                issues={issues}
              />
              <MonthTokenButton disabled={locked} onInsert={() => { setNotes((value) => withMonthToken(value)); clearErrors("notes") }} />
            </div>
          </form>
        </div>
        <Separator />
        <DrawerFooter className="flex-row flex-wrap justify-end gap-2 p-4 sm:p-6">
          <Button variant="outline" onClick={requestClose} disabled={busy}>
            Abbrechen
          </Button>
          <Button form="invoice-template-form" type="submit" disabled={busy || !open}>
            {busy && <Spinner data-icon="inline-start" aria-hidden />}
            {pending ? "Erneut versuchen" : editing ? "Änderungen speichern" : "Vorlage anlegen"}
          </Button>
        </DrawerFooter>
        <AlertDialog open={confirmDiscard} onOpenChange={(next) => { if (!next) setConfirmDiscard(false) }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Änderungen verwerfen?</AlertDialogTitle>
              <AlertDialogDescription>
                {editing ? "Deine Änderungen an der Vorlage gehen verloren." : pending ? "Ob die Vorlage angelegt wurde, ist unklar. Prüfe danach die Vorlagenliste." : "Die neue Vorlage wird nicht angelegt."}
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

const MONTH_TOKEN = "[MONAT JAHR]"

function withMonthToken(value: string) {
  return value.includes(MONTH_TOKEN) ? value : `${value.trimEnd()}${value.trim() ? " " : ""}${MONTH_TOKEN}`
}

/** Inserts the billing-month token into the note; the draft shows e.g. "Oktober 2026" instead. */
function MonthTokenButton({ disabled, onInsert }: { disabled: boolean; onInsert: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="ghost" size="xs" className="-ml-2 w-fit" disabled={disabled} onClick={onInsert}>
        <CalendarPlusIcon data-icon="inline-start" />
        Monat einfügen
      </Button>
      <FieldDescription>Im Entwurf steht dort der Abrechnungsmonat, z. B. Oktober 2026.</FieldDescription>
    </div>
  )
}
