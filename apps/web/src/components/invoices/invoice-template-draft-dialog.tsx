"use client"

import { useState } from "react"
import Link from "next/link"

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
import { Separator } from "@/components/ui/separator"
import { cn } from "@/lib/utils"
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
import type { InvoiceOwner } from "@/lib/invoice-api"
import type { Invoice, InvoiceContact } from "@/lib/invoices"
import {
  createTemplateDraft,
  formatMinorEur,
  formatTemplateMonth,
  templateError,
  TemplateApiError,
  type InvoiceTemplate,
  type TemplatePaymentPayload,
} from "@/lib/invoice-templates"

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

const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/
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
  const [payKind, setPayKind] = useState<"relative" | "custom">("relative")
  const [days, setDays] = useState("")
  const [payText, setPayText] = useState("")
  const [periods, setPeriods] = useState<Record<number, { start: string; end: string }>>({})
  const [busy, setBusy] = useState(false)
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

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (busy || created || !open) return
    const errors: Record<string, string> = {}
    if (!monthPattern.test(month)) errors.month = "Bitte einen Monat im Format JJJJ-MM angeben."
    if (!sellerId) errors.seller_contact_id = "Bitte die eigene Firma (Aussteller) wählen."
    if (!datePattern.test(issueDate)) errors.issue_date = "Bitte ein Rechnungsdatum im Format JJJJ-MM-TT angeben."
    if (deliveryDate && !datePattern.test(deliveryDate))
      errors.delivery_date = "Bitte ein Lieferdatum im Format JJJJ-MM-TT angeben oder leer lassen."
    let payment: TemplatePaymentPayload | undefined
    if (overridePay) {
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
    }
    const servicePeriods: { service_period_start: string; service_period_end: string }[] | undefined =
      explicitIndexes.length > 0
        ? template.items.map((item, index) => {
            if (item.service_period?.kind === "explicit") {
              const period = periods[index] ?? { start: "", end: "" }
              if (!datePattern.test(period.start) || !datePattern.test(period.end))
                errors[`service_periods.${index}`] =
                  `Bitte für Position ${index + 1} einen vollständigen Zeitraum (von/bis) angeben.`
              else if (period.start > period.end)
                errors[`service_periods.${index}`] =
                  `Der Zeitraum der Position ${index + 1} endet vor seinem Beginn.`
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
    setBusy(true)
    setSummary(null)
    setDetails([])
    try {
      const draft = await createTemplateDraft(
        template.id,
        {
          idempotency_key: crypto.randomUUID(),
          expected_version: template.version,
          month,
          seller_contact_id: sellerId,
          issue_date: issueDate,
          ...(deliveryDate ? { delivery_date: deliveryDate } : {}),
          ...(payment ? { payment_terms: payment } : {}),
          ...(servicePeriods ? { service_periods: servicePeriods } : {}),
        },
        owner,
      )
      setCreated(draft)
    } catch (cause) {
      if (cause instanceof TemplateApiError) {
        setDetails(cause.fields)
        setSummary(cause.message)
      } else {
        setSummary(templateError(cause))
      }
    } finally {
      setBusy(false)
    }
  }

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
      <DrawerContent finalFocus={finalFocus} className="h-dvh w-full max-w-full sm:w-[min(54rem,calc(100vw-3rem))] motion-reduce:transition-none">
        <DrawerHeader className="gap-2 p-4 sm:p-6">
          <DrawerTitle>Entwurf aus Vorlage</DrawerTitle>
          <DrawerDescription className="[overflow-wrap:anywhere]">
            {template.name}
          </DrawerDescription>
        </DrawerHeader>
        <Separator />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-4 sm:p-6">
        {created ? (
          <div className="flex min-w-0 flex-col gap-4">
            <Alert>
              <AlertTitle>Entwurf angelegt</AlertTitle>
              <AlertDescription>
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
                  <dt className="text-muted-foreground">Monat</dt>
                  <dd>{formatTemplateMonth(month)}</dd>
                  <dt className="text-muted-foreground">Rechnungsdatum</dt>
                  <dd>{created.issue_date ?? issueDate}</dd>
                  <dt className="text-muted-foreground">Positionen</dt>
                  <dd>{created.items.length}</dd>
                  <dt className="text-muted-foreground">Netto</dt>
                  <dd>{formatMinorEur(created.net_total)}</dd>
                  <dt className="text-muted-foreground">Brutto</dt>
                  <dd>{formatMinorEur(created.gross_total)}</dd>
                </dl>
              </AlertDescription>
            </Alert>

          </div>
        ) : (
          <>
            {summary && (
              <Alert variant="destructive">
                <AlertTitle>Entwurf nicht angelegt</AlertTitle>
                <AlertDescription>
                  <p>{summary}</p>
                  {details.length > 0 && (
                    <ul className="mt-2 list-disc space-y-1 pl-5">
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
            <form id="template-draft-form" onSubmit={submit} className="flex min-w-0 flex-col gap-4">
              <div className="grid min-w-0 gap-4 sm:grid-cols-2">
                <div className="grid gap-2">
                  <Label htmlFor="draft-month">Abzurechnender Monat</Label>
                  <Input
                    id="draft-month"
                    value={month}
                    maxLength={7}
                    onChange={(event) => setMonth(event.target.value)}
                    placeholder="JJJJ-MM"
                    aria-invalid={!!fieldMessage("month")}
                  />
                  {fieldMessage("month") ? (
                    <p className="text-sm text-destructive">{fieldMessage("month")}</p>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      Monatspositionen werden aus diesem Monat aufgelöst.
                    </p>
                  )}
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="draft-issue-date">Rechnungsdatum</Label>
                  <Input
                    id="draft-issue-date"
                    type="date"
                    value={issueDate}
                    onChange={(event) => setIssueDate(event.target.value)}
                    aria-invalid={!!fieldMessage("issue_date")}
                  />
                  {fieldMessage("issue_date") && <p className="text-sm text-destructive">{fieldMessage("issue_date")}</p>}
                </div>
              </div>
              <div className="grid min-w-0 gap-4 sm:grid-cols-2">
                <div className="grid gap-2">
                  <Label htmlFor="draft-seller">Eigene Firma (Aussteller)</Label>
                  <Select
                    items={sellers.map((contact) => ({ value: contact.id, label: contact.display_name }))}
                    value={sellerId || undefined}
                    onValueChange={(value) => setSellerId(value ?? "")}
                  >
                    <SelectTrigger id="draft-seller" aria-invalid={!!fieldMessage("seller_contact_id")}>
                      <SelectValue placeholder="Aussteller wählen …" />
                    </SelectTrigger>
                    <SelectContent alignItemWithTrigger={false}>
                      <SelectGroup>
                        {sellers.map((contact) => (
                          <SelectItem key={contact.id} value={contact.id}>
                            {contact.display_name}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                  {fieldMessage("seller_contact_id") && <p className="text-sm text-destructive">{fieldMessage("seller_contact_id")}</p>}
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="draft-delivery">Lieferdatum (optional)</Label>
                  <Input
                    id="draft-delivery"
                    type="date"
                    value={deliveryDate}
                    onChange={(event) => setDeliveryDate(event.target.value)}
                    aria-invalid={!!fieldMessage("delivery_date")}
                  />
                  {fieldMessage("delivery_date") && <p className="text-sm text-destructive">{fieldMessage("delivery_date")}</p>}
                </div>
              </div>
              {explicitIndexes.length > 0 && (
                <fieldset className="grid min-w-0 gap-3 rounded-xl border p-4">
                  <legend className="px-1 text-sm font-medium">Leistungszeiträume je Position</legend>
                  {explicitIndexes.map((index) => {
                    const item = template.items[index]
                    const period = periods[index] ?? { start: "", end: "" }
                    return (
                      <div key={index} className="grid min-w-0 gap-3 sm:grid-cols-2">
                        <p className="text-sm text-muted-foreground sm:col-span-2">
                          Position {index + 1}: {(item?.description || item?.name || "–").slice(0, 80)}
                        </p>
                        <div className="grid gap-2">
                          <Label htmlFor={`period-start-${index}`}>Von</Label>
                          <Input
                            id={`period-start-${index}`}
                            type="date"
                            value={period.start}
                            onChange={(event) =>
                              setPeriods((current) => ({
                                ...current,
                                [index]: { start: event.target.value, end: current[index]?.end ?? "" },
                              }))
                            }
                            aria-invalid={!!fieldMessage(`service_periods.${index}`)}
                          />
                        </div>
                        <div className="grid gap-2">
                          <Label htmlFor={`period-end-${index}`}>Bis</Label>
                          <Input
                            id={`period-end-${index}`}
                            type="date"
                            value={period.end}
                            onChange={(event) =>
                              setPeriods((current) => ({
                                ...current,
                                [index]: { start: current[index]?.start ?? "", end: event.target.value },
                              }))
                            }
                            aria-invalid={!!fieldMessage(`service_periods.${index}`)}
                          />
                        </div>
                        {fieldMessage(`service_periods.${index}`) && (
                          <p className="text-sm text-destructive sm:col-span-2">{fieldMessage(`service_periods.${index}`)}</p>
                        )}
                      </div>
                    )
                  })}
                </fieldset>
              )}
              <fieldset className="grid min-w-0 gap-3 rounded-xl border p-4">
                <legend className="px-1 text-sm font-medium">Zahlungsvereinbarung</legend>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={overridePay}
                    onChange={(event) => setOverridePay(event.target.checked)}
                  />
                  Für diesen Entwurf von der Vorlage abweichen
                </label>
                {overridePay ? (
                  <>
                    <div className="grid gap-2">
                      <Label htmlFor="draft-paykind">Art</Label>
                      <Select
                        items={[
                          { value: "relative", label: "Relativ zum Rechnungsdatum (Tage)" },
                          { value: "custom", label: "Freier Text" },
                        ]}
                        value={payKind}
                        onValueChange={(value) => setPayKind(value === "custom" ? "custom" : "relative")}
                      >
                        <SelectTrigger id="draft-paykind">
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
                        <Label htmlFor="draft-days">Zahlungsziel in Tagen</Label>
                        <Input
                          id="draft-days"
                          inputMode="numeric"
                          value={days}
                          onChange={(event) => setDays(event.target.value)}
                          placeholder="z. B. 14"
                          aria-invalid={!!fieldMessage("payment_terms.days")}
                        />
                        {fieldMessage("payment_terms.days") && <p className="text-sm text-destructive">{fieldMessage("payment_terms.days")}</p>}
                      </div>
                    ) : (
                      <div className="grid gap-2">
                        <Label htmlFor="draft-paytext">Vereinbarungstext</Label>
                        <Input
                          id="draft-paytext"
                          value={payText}
                          maxLength={2000}
                          onChange={(event) => setPayText(event.target.value)}
                          aria-invalid={!!fieldMessage("payment_terms.text")}
                        />
                        {fieldMessage("payment_terms.text") && <p className="text-sm text-destructive">{fieldMessage("payment_terms.text")}</p>}
                      </div>
                    )}
                  </>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    Die Zahlungsvereinbarung der Vorlage wird übernommen.
                  </p>
                )}
              </fieldset>
            </form>

          </>
        )}
        </div>
        <Separator />
        <DrawerFooter className="p-4 sm:flex-row sm:justify-end sm:p-6">
          <Button variant="outline" className="h-auto min-h-8 whitespace-normal" onClick={() => setOpen(false)} disabled={busy}>
            {created ? "Schließen" : "Abbrechen"}
          </Button>
          {created ? (
            <Link className={cn(buttonVariants(), "h-auto min-h-8 whitespace-normal")} href="/invoices">
              Zu den Rechnungen
            </Link>
          ) : (
            <Button form="template-draft-form" type="submit" className="h-auto min-h-8 whitespace-normal" disabled={busy || !open}>
              {busy ? "Entwurf wird angelegt …" : "Entwurf anlegen"}
            </Button>
          )}
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  )
}
