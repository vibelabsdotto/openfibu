"use client"

import { useState } from "react"
import {
  ArrowDownLeftIcon,
  ArrowUpRightIcon,
  LandmarkIcon,
  WalletIcon,
} from "lucide-react"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { NoData, ResourceContent } from "./dashboard-parts"
import { money, shortDate, sumMoney } from "./dashboard-format"
import { useDashboardResource } from "./use-dashboard-resource"

type Props = { today: string; revision: number; retry: () => void }
type BankAccount = {
  id: string
  name: string
  iban: string
  bank_name: string
  skr_account: string
  is_cash: boolean
}
type TrialBalance = {
  accounts: { number: string; balance: number }[]
  skipped_foreign: number
}
type Stats = { bookings: number; openBookings: number }
type Booking = {
  id: string
  booking_date: string
  notes: string
  document_number: string
  amount: number
  currency: string
  status: "linked" | "open" | "ok"
  // Additive bank-only fields. Older API responses may omit them.
  allocation_status?: "unassigned" | "partial" | "complete" | null
  journal_status?: "unposted" | "partial" | "posted" | null
}

function bankMovementStatus(booking: Booking) {
  const allocation = booking.allocation_status === "complete" ? "Betrag vollständig zugeordnet"
    : booking.allocation_status === "partial" ? "Betrag teilweise zugeordnet"
    : booking.allocation_status === "unassigned" ? "Betrag nicht zugeordnet"
    : booking.status === "linked" ? "Betrag zugeordnet" : "Zuordnung offen"
  // Legacy linked only describes allocation, never journal posting.
  const journal = booking.journal_status === "posted" ? "Im Journal gebucht"
    : booking.journal_status === "partial" ? "Teilweise im Journal gebucht"
    : booking.journal_status === "unposted" ? "Nicht im Journal gebucht"
    : "Journalstatus unbekannt"
  return `${allocation} · ${journal}`
}

export function BankOverview({ today, revision, retry }: Props) {
  const accounts = useDashboardResource<BankAccount[]>(
    "/v1/bank-accounts",
    revision,
  )
  const balances = useDashboardResource<TrialBalance>(
    `/v1/reports/trial-balance?as-of=${today}`,
    revision,
  )
  return (
    <Card className="min-w-0 [--card-spacing:--spacing(6)]">
      <CardHeader>
        <CardTitle>
          <h2>Bank & Kasse</h2>
        </CardTitle>
        <CardDescription>Buchsalden zum {shortDate(today)}</CardDescription>
      </CardHeader>
      <CardContent className="flex-1">
        <ResourceContent resource={accounts} retry={retry}>
          {(data) => {
            if (!data.length)
              return (
                <NoData title="Noch keine Konten">
                  Hinterlegte Bank- und Kassenkonten erscheinen hier.
                </NoData>
              )
            return (
              <ResourceContent resource={balances} retry={retry}>
                {(report) => {
                  const balanceMap = new Map(
                    report.accounts.map((account) => [
                      account.number,
                      account.balance,
                    ]),
                  )
                  const complete = data.every(
                    (account) =>
                      account.skr_account &&
                      balanceMap.has(account.skr_account),
                  )
                  const unique = [
                    ...new Set(data.map((account) => account.skr_account)),
                  ]
                  return (
                    <div className="flex flex-col gap-6">
                      <div>
                        <p className="text-sm text-muted-foreground">
                          Gesamter Buchsaldo · EUR
                        </p>
                        {complete ? (
                          <p className="mt-1 text-3xl font-semibold tracking-tight tabular-nums">
                            {money(
                              sumMoney(
                                unique.map((account) =>
                                  balanceMap.get(account)!,
                                ),
                              ),
                            )}
                          </p>
                        ) : (
                          <p className="mt-1 text-xl font-medium">
                            Nicht ermittelbar
                          </p>
                        )}
                      </div>
                      <ul className="flex flex-col gap-5">
                        {data.map((account) => {
                          const Icon = account.is_cash
                            ? WalletIcon
                            : LandmarkIcon
                          const balance = balanceMap.get(account.skr_account)
                          return (
                            <li
                              key={account.id}
                              className="flex items-center gap-3"
                            >
                              <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted">
                                <Icon className="size-4" />
                              </div>
                              <div className="min-w-0 flex-1">
                                <p className="truncate font-medium">
                                  {account.name}
                                </p>
                                <p className="truncate text-xs text-muted-foreground">
                                  {account.skr_account
                                    ? `Konto ${account.skr_account}`
                                    : "Kein Buchungskonto zugeordnet"}
                                  {account.iban
                                    ? ` · •••• ${account.iban.slice(-4)}`
                                    : ""}
                                </p>
                              </div>
                              <span className="text-sm tabular-nums">
                                {balance === undefined
                                  ? "Unbekannt"
                                  : money(balance)}
                              </span>
                            </li>
                          )
                        })}
                      </ul>
                      {report.skipped_foreign > 0 && (
                        <p className="text-xs text-muted-foreground">
                          {report.skipped_foreign} Fremdwährungsbuchungen sind
                          nicht enthalten.
                        </p>
                      )}
                    </div>
                  )
                }}
              </ResourceContent>
            )
          }}
        </ResourceContent>
      </CardContent>
      <CardFooter>
        <p className="text-xs text-muted-foreground">
          Journalwerte, keine live abgerufenen Bankkontostände.
        </p>
      </CardFooter>
    </Card>
  )
}

export function BookkeepingOverview({ revision, retry }: Props) {
  const resource = useDashboardResource<Stats>("/v1/stats", revision)
  return (
    <Card className="min-w-0 [--card-spacing:--spacing(6)]">
      <CardHeader>
        <CardTitle>
          <h2>Buchhaltung im Blick</h2>
        </CardTitle>
        <CardDescription>Bankbewegungen und Journalstand</CardDescription>
      </CardHeader>
      <CardContent className="flex-1">
        <ResourceContent resource={resource} retry={retry}>
          {(data) => (
            <div className="flex flex-col gap-6">
              <div>
                <p className="text-4xl font-semibold tracking-tight tabular-nums">
                  {data.openBookings}
                </p>
                <p className="mt-2 text-sm text-muted-foreground">
                  Bankbewegungen ohne festgeschriebene Buchung
                </p>
              </div>
              <dl className="flex items-center justify-between gap-4">
                <dt className="text-sm text-muted-foreground">
                  Erfasste Buchungszeilen
                </dt>
                <dd>
                  <Badge variant="secondary">{data.bookings}</Badge>
                </dd>
              </dl>
              <p className="text-sm text-muted-foreground">
                Bereits teilweise im Journal gebuchte Bankbewegungen zählen hier nicht als offen.
                Buchungszeilen umfassen auch Splits und Gegenbuchungen.
              </p>
            </div>
          )}
        </ResourceContent>
      </CardContent>
      <CardFooter>
        <p className="text-xs text-muted-foreground">
          Kein Buchhaltungs-Score oder Vollständigkeitsnachweis.
        </p>
      </CardFooter>
    </Card>
  )
}

const directions = [
  { value: "all", label: "Alle Bewegungen" },
  { value: "in", label: "Eingänge" },
  { value: "out", label: "Ausgänge" },
]

export function RecentMovements({ revision, retry }: Props) {
  const [direction, setDirection] = useState("all")
  const query =
    direction === "in"
      ? "&min=0.0001"
      : direction === "out"
        ? "&max=-0.0001"
        : ""
  const resource = useDashboardResource<Booking[]>(
    `/v1/bookings?type=bank${query}`,
    revision,
  )
  return (
    <Card className="min-w-0 [--card-spacing:--spacing(6)]">
      <CardHeader className="max-sm:flex max-sm:flex-col max-sm:gap-2">
        <CardTitle>
          <h2>Letzte Bankbewegungen</h2>
        </CardTitle>
        <CardDescription>Nach Buchungsdatum, neueste zuerst</CardDescription>
        <CardAction>
          <Select
            items={directions}
            value={direction}
            onValueChange={(value) => {
              if (value) setDirection(value)
            }}
          >
            <SelectTrigger size="sm" aria-label="Bankbewegungen filtern">
              <SelectValue />
            </SelectTrigger>
            <SelectContent alignItemWithTrigger={false}>
              <SelectGroup>
                {directions.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </CardAction>
      </CardHeader>
      <CardContent className="flex-1">
        <ResourceContent resource={resource} retry={retry}>
          {(data) =>
            data.length ? (
              <ul className="flex flex-col gap-5">
                {data.slice(0, 5).map((booking) => {
                  const Icon =
                    booking.amount < 0 ? ArrowUpRightIcon : ArrowDownLeftIcon
                  return (
                    <li key={booking.id} className="flex items-start gap-3">
                      <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted">
                        <Icon className="size-4" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm" title={booking.notes}>
                          {booking.notes ||
                            booking.document_number ||
                            "Bankbewegung"}
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {shortDate(booking.booking_date)} ·{" "}
                          {bankMovementStatus(booking)}
                        </p>
                      </div>
                      <p className="shrink-0 text-sm font-medium tabular-nums">
                        {booking.currency === "EUR"
                          ? money(booking.amount)
                          : `${(booking.amount / 10000).toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${booking.currency}`}
                      </p>
                    </li>
                  )
                })}
              </ul>
            ) : (
              <NoData title="Noch keine Bankbewegungen">
                {direction === "all"
                  ? "Erfasste Bankbewegungen erscheinen hier."
                  : "Für diesen Filter liegen keine Bankbewegungen vor."}
              </NoData>
            )
          }
        </ResourceContent>
      </CardContent>
      <CardFooter>
        <p className="text-xs text-muted-foreground">
          Die fünf neuesten passenden Bewegungen, kein Änderungsprotokoll.
        </p>
      </CardFooter>
    </Card>
  )
}
