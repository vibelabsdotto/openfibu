"use client"

import { useRef, useState } from "react"
import { CheckCircle2Icon } from "lucide-react"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer"
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item"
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
import { Switch } from "@/components/ui/switch"
import { formatDate, formatMinor, formatMonth } from "@/lib/format"
import { clearlyRejected, type InvoiceOwner } from "@/lib/invoice-api"
import type { Invoice, InvoiceContact } from "@/lib/invoices"
import {
  createTemplateDraft,
  templateError,
  TemplateApiError,
  templateTermsForm,
  templateTermsPayload,
  type InvoiceTemplate,
  type TemplatePaymentPayload,
  type TemplateTermsForm,
} from "@/lib/invoice-templates"
import { cn } from "@/lib/utils"
import { PaymentFields } from "./invoice-fields"

function resolveMonthPeriod(month: string, offset: number): {
  service_period_start: string
  service_period_end: string
} {
  const [year, mon] = month.split("-").map(Number)
  const start = new Date(Date.UTC(year, mon - 1 + offset, 1))
  const end = new Date(
    Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0),
  )
  return {
    service_period_start: start.toISOString().slice(0, 10),
    service_period_end: end.toISOString().slice(0, 10),
  }
}

function templateTerms(template: InvoiceTemplate): string {
  const terms = template.payment_terms
  if (!terms) return "In der Vorlage ist kein Zahlungsziel hinterlegt."
  if (terms.kind === "relative")
    return `Aus der Vorlage: ${terms.days} Tage ab Rechnungsdatum.${terms.text ? ` ${terms.text}` : ""}`
  return `Aus der Vorlage: ${terms.text}`
}

const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/

/** Abrechnungsmonate von zwei Jahren zurück bis ein Jahr voraus, neueste zuerst. */
function monthOptions(today: string, selected: string): { value: string; label: string }[] {
  const [year, mon] = today.slice(0, 7).split("-").map(Number)
  const values = new Set<string>()
  for (let offset = 12; offset >= -24; offset--) {
    const date = new Date(Date.UTC(year, mon - 1 + offset, 1))
    values.add(date.toISOString().slice(0, 7))
  }
  if (monthPattern.test(selected)) values.add(selected)
  return [...values]
    .sort((a, b) => b.localeCompare(a))
    .map((value) => ({ value, label: formatMonth(value) }))
}
const datePattern = /^\d{4}-\d{2}-\d{2}$/

export function InvoiceTemplateDraftDialog({
  owner,
  template,
  sellers,
  today,
  finalFocus,
  onClose,
}: {
  owner: InvoiceOwner
  template: InvoiceTemplate
  sellers: InvoiceContact[]
  today: string
  finalFocus?: () => HTMLElement | null | false
  onClose: () => void
}) {
  const [open, setOpen] = useState(true)
  const explicitIndexes = template.items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => item.service_period?.kind === "explicit")
    .map(({ index }) => index)
  const [month, setMonth] = useState(today.slice(0, 7))
  const [sellerId, setSellerId] = useState(
    sellers.length === 1 && sellers[0] ? sellers[0].id : "",
  )
  const [issueDate, setIssueDate] = useState(today)
  const [deliveryDate, setDeliveryDate] = useState("")
  const [overridePay, setOverridePay] = useState(false)
  // Override starts from the template's own terms; sent only while the switch is on.
  const [terms, setTerms] = useState<TemplateTermsForm>(() => templateTermsForm(template.payment_terms))
  const [periods, setPeriods] = useState<Record<number, { start: string; end: string }>>({})
  const [busy, setBusy] = useState(false)
  // One key per opened dialog. Renewed only after a clear rejection.
  const [createKey, setCreateKey] = useState(() => crypto.randomUUID())
  // Body of a create whose answer got lost. Inputs stay locked and the retry
  // resends exactly this body, so the API returns the same draft.
  const [pending, setPending] = useState<Parameters<typeof createTemplateDraft>[1] | null>(null)
  const locked = busy || !!pending
  const sending = useRef(false)
  const [summary, setSummary] = useState<string | null>(null)
  const [details, setDetails] = useState<{ path: string; message: string }[]>([])
  const [created, setCreated] = useState<Invoice | null>(null)
  const [clientErrors, setClientErrors] = useState<Record<string, string>>({})

  function fieldMessage(path: string): string | undefined {
    return (
      clientErrors[path] ??
      details.find((field) => field.path === path)?.message
    )
  }

  // Payment-term messages for the shared editor (client checks first, then API fields).
  const payIssues = [
    ...Object.entries(clientErrors).filter(([path]) => path.startsWith("payment_terms")).map(([path, message]) => ({ path, message })),
    ...details.filter((field) => field.path.startsWith("payment_terms") && !(field.path in clientErrors)),
  ]

  function clearErrors(...paths: string[]) {
    setClientErrors((current) => {
      if (!paths.some((path) => path in current)) return current
      const next = { ...current }
      for (const path of paths) delete next[path]
      return next
    })
    setDetails((current) =>
      current.some((field) => paths.includes(field.path))
        ? current.filter((field) => !paths.includes(field.path))
        : current,
    )
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (busy || created || !open) return
    if (pending) {
      await send(pending)
      return
    }
    const errors: Record<string, string> = {}
    if (!monthPattern.test(month)) errors.month = "Wähle den Abrechnungsmonat."
    if (!sellerId) errors.seller_contact_id = "Wähle die ausstellende Firma."
    if (!datePattern.test(issueDate)) errors.issue_date = "Gib ein Rechnungsdatum an."
    if (deliveryDate && !datePattern.test(deliveryDate))
      errors.delivery_date = "Gib ein gültiges Lieferdatum an oder lass das Feld leer."
    let payment: TemplatePaymentPayload | undefined
    if (overridePay) {
      const checked = templateTermsPayload(terms)
      Object.assign(errors, checked.errors)
      payment = checked.payment ?? undefined
    }
    const servicePeriods: { service_period_start: string; service_period_end: string }[] | undefined =
      explicitIndexes.length > 0
        ? template.items.map((item, index) => {
            if (item.service_period?.kind === "explicit") {
              const period = periods[index] ?? { start: "", end: "" }
              if (!datePattern.test(period.start) || !datePattern.test(period.end))
                errors[`service_periods.${index}`] = "Gib Beginn und Ende an."
              else if (period.start > period.end)
                errors[`service_periods.${index}`] = "Das Ende liegt vor dem Beginn."
              return { service_period_start: period.start, service_period_end: period.end }
            }
            if (item.service_period?.kind === "month")
              return resolveMonthPeriod(month, item.service_period.offset)
            return { service_period_start: issueDate, service_period_end: issueDate }
          })
        : undefined
    setClientErrors(errors)
    if (Object.keys(errors).length > 0) {
      setSummary("Bitte prüfe die markierten Angaben.")
      return
    }
    await send({
      idempotency_key: createKey,
      expected_version: template.version,
      month,
      seller_contact_id: sellerId,
      issue_date: issueDate,
      ...(deliveryDate ? { delivery_date: deliveryDate } : {}),
      ...(payment ? { payment_terms: payment } : {}),
      ...(servicePeriods ? { service_periods: servicePeriods } : {}),
    })
  }

  async function send(body: Parameters<typeof createTemplateDraft>[1]) {
    if (sending.current) return
    sending.current = true
    setBusy(true)
    setSummary(null)
    setDetails([])
    try {
      const draft = await createTemplateDraft(template.id, body, owner)
      setPending(null)
      setCreated(draft)
    } catch (cause) {
      if (clearlyRejected(cause)) {
        // Nothing was written: the next attempt gets a new key for its content.
        setPending(null)
        setCreateKey(crypto.randomUUID())
        if (cause instanceof TemplateApiError) setDetails(cause.fields)
        setSummary(templateError(cause))
      } else {
        setPending(body)
        setSummary("Erneut versuchen legt keinen zweiten Entwurf an.")
      }
    } finally {
      sending.current = false
      setBusy(false)
    }
  }

  const sellerItems = sellers.map((contact) => ({ value: contact.id, label: contact.display_name }))
  const monthItems = monthOptions(today, month)

  return (
    <Drawer
      open={open}
      swipeDirection="right"
      onOpenChange={(next, details) => {
        if (!next && busy) details.cancel()
        else setOpen(next)
      }}
      onOpenChangeComplete={(next) => { if (!next) onClose() }}
    >
      <DrawerContent finalFocus={finalFocus} className="h-dvh w-full max-w-full sm:w-[min(40rem,calc(100vw-3rem))] motion-reduce:transition-none">
        <DrawerHeader className="gap-1 p-4 sm:p-6">
          <DrawerTitle>{created ? "Rechnungsentwurf erstellt" : "Rechnungsentwurf erstellen"}</DrawerTitle>
          <DrawerDescription className="[overflow-wrap:anywhere]">
            Aus Vorlage „{template.name}“
          </DrawerDescription>
        </DrawerHeader>
        <Separator />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-6 overflow-y-auto p-4 sm:p-6">
        {created ? (
          <Item variant="outline">
            <ItemMedia variant="icon">
              <CheckCircle2Icon />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>Entwurf für {formatMonth(month)}</ItemTitle>
              <ItemDescription className="line-clamp-none">
                Rechnungsdatum {formatDate(created.issue_date ?? issueDate)}, {created.items.length}{" "}
                {created.items.length === 1 ? "Position" : "Positionen"}, {formatMinor(created.net_total)} netto,{" "}
                {formatMinor(created.gross_total)} brutto.
              </ItemDescription>
            </ItemContent>
          </Item>
        ) : (
          <>
            {summary && (
              <Alert variant={pending ? "default" : "destructive"}>
                <AlertTitle>{pending ? "Ergebnis unklar" : "Entwurf nicht erstellt"}</AlertTitle>
                <AlertDescription>
                  <p>{summary}</p>
                  {details.length > 0 && (
                    <ul className="mt-2 flex list-disc flex-col gap-1 pl-5">
                      {details.map((field) => (
                        <li key={`${field.path}:${field.message}`}>
                          {field.path}: {field.message}
                        </li>
                      ))}
                    </ul>
                  )}
                </AlertDescription>
              </Alert>
            )}
            <form id="template-draft-form" onSubmit={submit} className="flex min-w-0 flex-col gap-8">
              <FieldGroup className="gap-5">
                <div className="grid min-w-0 gap-5 sm:grid-cols-2">
                  <Field data-invalid={!!fieldMessage("month")} className="min-w-0">
                    <FieldLabel htmlFor="draft-month">Abrechnungsmonat</FieldLabel>
                    <Select
                      items={monthItems}
                      value={month || null}
                      disabled={locked}
                      onValueChange={(value) => { setMonth(value ?? ""); clearErrors("month") }}
                    >
                      <SelectTrigger id="draft-month" className="w-full min-w-0" aria-invalid={!!fieldMessage("month")}>
                        <SelectValue placeholder="Monat wählen" />
                      </SelectTrigger>
                      <SelectContent alignItemWithTrigger={false}>
                        <SelectGroup>
                          {monthItems.map((item) => (
                            <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                    <FieldDescription>Bestimmt den Leistungszeitraum und ersetzt [MONAT JAHR].</FieldDescription>
                    <FieldError>{fieldMessage("month")}</FieldError>
                  </Field>
                  <Field data-invalid={!!fieldMessage("issue_date")} className="min-w-0">
                    <FieldLabel htmlFor="draft-issue-date">Rechnungsdatum</FieldLabel>
                    <Input
                      id="draft-issue-date"
                      type="date"
                      value={issueDate}
                      disabled={locked}
                      onChange={(event) => { setIssueDate(event.target.value); clearErrors("issue_date") }}
                      aria-invalid={!!fieldMessage("issue_date")}
                    />
                    <FieldError>{fieldMessage("issue_date")}</FieldError>
                  </Field>
                </div>
                <div className="grid min-w-0 gap-5 sm:grid-cols-2">
                  <Field data-invalid={!!fieldMessage("seller_contact_id")} className="min-w-0">
                    <FieldLabel htmlFor="draft-seller">Aussteller</FieldLabel>
                    <Select
                      items={sellerItems}
                      value={sellerId || null}
                      disabled={locked}
                      onValueChange={(value) => { setSellerId(value ?? ""); clearErrors("seller_contact_id") }}
                    >
                      <SelectTrigger id="draft-seller" className="w-full min-w-0" aria-invalid={!!fieldMessage("seller_contact_id")}>
                        <SelectValue placeholder="Eigene Firma wählen" />
                      </SelectTrigger>
                      <SelectContent alignItemWithTrigger={false}>
                        <SelectGroup>
                          {sellerItems.map((item) => (
                            <SelectItem key={item.value} value={item.value}>
                              <span className="whitespace-normal break-words">{item.label}</span>
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                    <FieldError>{fieldMessage("seller_contact_id")}</FieldError>
                  </Field>
                  <Field data-invalid={!!fieldMessage("delivery_date")} className="min-w-0">
                    <FieldLabel htmlFor="draft-delivery">Lieferdatum</FieldLabel>
                    <Input
                      id="draft-delivery"
                      type="date"
                      value={deliveryDate}
                      disabled={locked}
                      onChange={(event) => { setDeliveryDate(event.target.value); clearErrors("delivery_date") }}
                      aria-invalid={!!fieldMessage("delivery_date")}
                    />
                    <FieldError>{fieldMessage("delivery_date")}</FieldError>
                  </Field>
                </div>
              </FieldGroup>
              {explicitIndexes.length > 0 && (
                <FieldSet className="min-w-0 gap-5">
                  <FieldLegend>Leistungszeitraum je Position</FieldLegend>
                  {explicitIndexes.map((index) => {
                    const item = template.items[index]
                    const period = periods[index] ?? { start: "", end: "" }
                    const error = fieldMessage(`service_periods.${index}`)
                    return (
                      <FieldSet key={index} className="min-w-0 gap-3">
                        <FieldLegend variant="label" className="mb-3 [overflow-wrap:anywhere]">
                          Position {index + 1}: {(item?.description || item?.name || "–").slice(0, 80)}
                        </FieldLegend>
                        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                          <Field data-invalid={!!error} className="min-w-0">
                            <FieldLabel htmlFor={`period-start-${index}`}>Von</FieldLabel>
                            <Input
                              id={`period-start-${index}`}
                              type="date"
                              value={period.start}
                              disabled={locked}
                              onChange={(event) => {
                                const start = event.target.value
                                setPeriods((current) => ({
                                  ...current,
                                  [index]: { start, end: current[index]?.end ?? "" },
                                }))
                                clearErrors(`service_periods.${index}`)
                              }}
                              aria-invalid={!!error}
                            />
                          </Field>
                          <Field data-invalid={!!error} className="min-w-0">
                            <FieldLabel htmlFor={`period-end-${index}`}>Bis</FieldLabel>
                            <Input
                              id={`period-end-${index}`}
                              type="date"
                              value={period.end}
                              min={period.start || undefined}
                              disabled={locked}
                              onChange={(event) => {
                                const end = event.target.value
                                setPeriods((current) => ({
                                  ...current,
                                  [index]: { start: current[index]?.start ?? "", end },
                                }))
                                clearErrors(`service_periods.${index}`)
                              }}
                              aria-invalid={!!error}
                            />
                          </Field>
                        </div>
                        <FieldError>{error}</FieldError>
                      </FieldSet>
                    )
                  })}
                </FieldSet>
              )}
              <FieldSet className="min-w-0 gap-4">
                <FieldLegend className="sr-only">Zahlungsziel</FieldLegend>
                <Field orientation="horizontal">
                  <FieldContent>
                    <FieldLabel htmlFor="draft-override-pay">Abweichendes Zahlungsziel</FieldLabel>
                    <FieldDescription className="[overflow-wrap:anywhere]">{templateTerms(template)}</FieldDescription>
                  </FieldContent>
                  <Switch
                    id="draft-override-pay"
                    checked={overridePay}
                    disabled={locked}
                    onCheckedChange={(checked) => setOverridePay(checked)}
                  />
                </Field>
                {overridePay && (
                  <PaymentFields
                    form={{ ...terms, issue_date: issueDate }}
                    onChange={(next) => { setTerms({ terms_kind: next.terms_kind, terms_days: next.terms_days, terms_due: next.terms_due, terms_text: next.terms_text }); clearErrors("payment_terms", "payment_terms.days", "payment_terms.text") }}
                    issues={payIssues}
                    disabled={locked}
                    kinds={["relative", "custom"]}
                    customDueDate={false}
                    allowNone={false}
                  />
                )}
              </FieldSet>
            </form>
          </>
        )}
        </div>
        <Separator />
        <DrawerFooter className="flex-row flex-wrap justify-end gap-2 p-4 sm:p-6">
          <Button variant="outline" onClick={() => setOpen(false)} disabled={busy}>
            {created ? "Schließen" : "Abbrechen"}
          </Button>
          {created ? (
            <a
              className={cn(buttonVariants())}
              href={`/invoices?invoice_id=${encodeURIComponent(created.id)}`}
            >
              Entwurf öffnen
            </a>
          ) : (
            <Button form="template-draft-form" type="submit" disabled={busy || !open}>
              {busy && <Spinner data-icon="inline-start" aria-hidden />}
              {pending ? "Erneut versuchen" : "Entwurf erstellen"}
            </Button>
          )}
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  )
}
