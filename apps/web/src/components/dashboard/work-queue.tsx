"use client"

import Link from "@/lib/navigation"
import {
  BotIcon,
  Building2Icon,
  CalendarCheckIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  CircleIcon,
  FileTextIcon,
  LandmarkIcon,
  ReceiptIcon,
  ArrowLeftRightIcon,
  GaugeIcon,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item"
import { formatDate, formatMinor, formatMonth } from "@/lib/format"
import { ResourceContent } from "./dashboard-parts"
import { vatPeriodLabel, type CompanyLimits, type CompanyVat } from "@/lib/company-tax"
import { draftsLabel, sumMoney } from "./dashboard-format"
import type { DashboardWorklist } from "./dashboard-worklist"
import { openStatuses, type InvoiceSummary } from "./invoice-summary"
import { useDashboardResource, type DashboardResource } from "./use-dashboard-resource"

type Task = {
  id: string
  icon: typeof CircleIcon
  count: number
  title: string
  detail: string
  href: string
  action: string
  urgent?: boolean
}

function buildTasks(
  worklist: DashboardWorklist,
  invoices: InvoiceSummary[] | null,
  today: string,
  limits: CompanyLimits | null,
  vat: CompanyVat | null,
): Task[] {
  const tasks: Task[] = []
  const bank = worklist.bank_transactions
  const open = bank.unassigned + bank.partial
  if (open > 0)
    tasks.push({
      id: "transactions",
      icon: ArrowLeftRightIcon,
      count: open,
      title: open === 1 ? "Umsatz zuordnen" : "Umsätze zuordnen",
      detail: bank.partial
        ? `${open} offen, davon ${bank.partial} teilweise zugeordnet`
        : "Noch keinem Beleg, keiner Rechnung und keinem Konto zugeordnet",
      href: "/transactions?filter=open",
      action: "Zuordnen",
    })
  const currentMonth = today.slice(0, 7)
  for (const month of worklist.draft_months) {
    if (month.locked || month.period >= currentMonth) continue
    tasks.push({
      id: `month-${month.period}`,
      icon: CalendarCheckIcon,
      count: month.drafts,
      title: `${formatMonth(month.period)} abschließen`,
      detail: `${draftsLabel(month.drafts)} prüfen und den Monat sperren`,
      href: `/bookkeeping?tab=months&month=${month.period}`,
      action: "Abschließen",
    })
  }
  const overdue = (invoices ?? []).filter(
    (invoice) =>
      openStatuses.has(invoice.status) &&
      invoice.remaining > 0 &&
      !!invoice.due_date &&
      invoice.due_date < today,
  )
  if (overdue.length)
    tasks.push({
      id: "overdue",
      icon: ReceiptIcon,
      count: overdue.length,
      title: overdue.length === 1 ? "Überfällige Rechnung" : "Überfällige Rechnungen",
      detail: `${formatMinor(sumMoney(overdue.map((invoice) => invoice.remaining)))} offen, Zahlung prüfen oder mahnen`,
      href: "/invoices?status=overdue",
      action: "Ansehen",
      urgent: true,
    })
  const ustva = worklist.ustva
  if (ustva.required && ustva.supported && !ustva.filed && ustva.has_activity)
    tasks.push({
      id: "ustva",
      icon: FileTextIcon,
      count: 1,
      title: `Voranmeldung ${vatPeriodLabel(ustva.period)}`,
      detail:
        ustva.due_date < today
          ? `Fällig seit ${formatDate(ustva.due_date)}, noch nicht als übermittelt erfasst`
          : `Fällig am ${formatDate(ustva.due_date)}`,
      href: `/reports?tab=ustva&period=${ustva.period}`,
      action: "Öffnen",
      urgent: ustva.due_date < today,
    })
  for (const check of vat?.period_checks ?? [])
    if (check.hint)
      tasks.push({
        id: `vat-period-${check.year}`,
        icon: CalendarCheckIcon,
        count: 1,
        title: `Voranmeldung ${check.year} prüfen`,
        detail: check.hint,
        href: "/settings/company",
        action: "Prüfen",
      })
  for (const limit of limits?.limits ?? [])
    if (limit.level !== "ok")
      tasks.push({
        id: `limit-${limit.key}`,
        icon: GaugeIcon,
        count: 1,
        title: `${limit.title}: Grenze ${limit.level === "over" ? "überschritten" : "bald erreicht"}`,
        detail: limit.message,
        href: "/reports?tab=forecast",
        action: "Ansehen",
        urgent: limit.level === "over",
      })
  return tasks
}

export function WorkQueue({
  worklist,
  invoices,
  today,
  revision,
  retry,
}: {
  worklist: DashboardResource<DashboardWorklist>
  invoices: DashboardResource<InvoiceSummary[]>
  today: string
  revision: number
  retry: () => void
}) {
  // Extra hints: without them the list still stands.
  const limits = useDashboardResource<CompanyLimits>("/v1/company-tax/limits", revision)
  const vat = useDashboardResource<CompanyVat>("/v1/company-tax/vat", revision)
  return (
    <Card className="min-w-0 [--card-spacing:--spacing(6)]">
      <CardHeader>
        <CardTitle>
          <h2>Zu erledigen</h2>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <ResourceContent resource={worklist} retry={retry}>
          {(data) => {
            const tasks = buildTasks(data, invoices.data, today, limits.data, vat.data)
            if (!tasks.length)
              return (
                <p className="text-sm text-muted-foreground">
                  Nichts offen. Neue Umsätze, abgelaufene Monate und fällige
                  Rechnungen erscheinen hier.
                </p>
              )
            return (
              <ItemGroup className="-mx-2.5 gap-1">
                {tasks.map((task) => (
                  <Item
                    key={task.id}
                    size="sm"
                    className="flex-nowrap"
                    render={<Link href={task.href} />}
                  >
                    <ItemMedia variant="icon">
                      <task.icon />
                    </ItemMedia>
                    <ItemContent className="min-w-0">
                      <ItemTitle className="w-full">
                        <span className="min-w-0">{task.title}</span>
                        {task.count > 1 && (
                          <Badge variant={task.urgent ? "destructive" : "secondary"} className="tabular-nums">
                            {task.count}
                          </Badge>
                        )}
                      </ItemTitle>
                      <ItemDescription className="text-xs">{task.detail}</ItemDescription>
                    </ItemContent>
                    <ItemActions className="shrink-0 text-sm text-muted-foreground">
                      <span className="hidden sm:inline">{task.action}</span>
                      <ChevronRightIcon className="size-4" />
                    </ItemActions>
                  </Item>
                ))}
              </ItemGroup>
            )
          }}
        </ResourceContent>
      </CardContent>
    </Card>
  )
}

const steps = [
  {
    key: "company_profile",
    icon: Building2Icon,
    title: "Firmenprofil anlegen",
    detail: "Name sowie Steuernummer oder USt-IdNr. für Rechnungen und Voranmeldung",
    href: "/settings/company",
  },
  {
    key: "bank_connection",
    icon: LandmarkIcon,
    title: "Bankzugang verbinden",
    detail: "Danach kommen die Umsätze aller Konten mit einem Klick",
    href: "/transactions?tab=connections",
  },
  {
    key: "bank_transactions",
    icon: ArrowLeftRightIcon,
    title: "Erste Umsätze abrufen",
    detail: "Umsätze der Bank holen und zuordnen",
    href: "/transactions",
  },
  {
    key: "api_token",
    icon: BotIcon,
    title: "Agent verbinden",
    detail: "API-Token erstellen, damit dein Agent über die CLI mitbucht",
    href: "/settings/users",
  },
  {
    key: "invoice",
    icon: ReceiptIcon,
    title: "Erste Rechnung schreiben",
    detail: "Firmenprofil und Kunde fließen automatisch ein",
    href: null,
  },
] as const

/** Derived from real data only. Disappears once every step is done. */
export function SetupChecklist({
  worklist,
  onCreateInvoice,
}: {
  worklist: DashboardWorklist | null
  onCreateInvoice: (opener: HTMLElement) => void
}) {
  if (!worklist) return null
  const done = steps.filter((step) => worklist.setup[step.key]).length
  if (done === steps.length) return null
  return (
    <Card className="min-w-0 [--card-spacing:--spacing(6)]">
      <CardHeader>
        <CardTitle>
          <h2>OpenFibu einrichten</h2>
        </CardTitle>
        <CardDescription>
          {done} von {steps.length} erledigt
        </CardDescription>
        <CardAction>
          <div
            role="progressbar"
            aria-label="Einrichtung"
            aria-valuemin={0}
            aria-valuemax={steps.length}
            aria-valuenow={done}
            className="flex gap-1 pt-1.5"
          >
            {steps.map((step) => (
              <span
                key={step.key}
                className={
                  worklist.setup[step.key]
                    ? "h-1.5 w-5 rounded-full bg-foreground"
                    : "h-1.5 w-5 rounded-full bg-muted"
                }
              />
            ))}
          </div>
        </CardAction>
      </CardHeader>
      <CardContent>
        <ol className="flex flex-col gap-1">
          {steps.map((step) => {
            const complete = worklist.setup[step.key]
            const content = (
              <>
                <ItemMedia variant="icon">
                  {complete ? (
                    <CircleCheckIcon aria-label="Erledigt" />
                  ) : (
                    <step.icon aria-hidden="true" />
                  )}
                </ItemMedia>
                <ItemContent className="min-w-0">
                  <ItemTitle className={complete ? "font-normal text-muted-foreground line-through" : undefined}>
                    {step.title}
                  </ItemTitle>
                  {!complete && (
                    <ItemDescription className="text-xs">{step.detail}</ItemDescription>
                  )}
                </ItemContent>
                {!complete && (
                  <ItemActions>
                    <ChevronRightIcon className="size-4 text-muted-foreground" />
                  </ItemActions>
                )}
              </>
            )
            return (
              <li key={step.key} className="-mx-2.5">
                {complete ? (
                  <Item size="xs" className="flex-nowrap">
                    {content}
                  </Item>
                ) : step.href ? (
                  <Item size="sm" className="flex-nowrap" render={<Link href={step.href} />}>
                    {content}
                  </Item>
                ) : (
                  <Item
                    size="sm"
                    className="w-full flex-nowrap text-left"
                    render={
                      <button
                        type="button"
                        id="dashboard-setup-invoice"
                        onClick={(event) => onCreateInvoice(event.currentTarget)}
                      />
                    }
                  >
                    {content}
                  </Item>
                )}
              </li>
            )
          })}
        </ol>
      </CardContent>
    </Card>
  )
}
