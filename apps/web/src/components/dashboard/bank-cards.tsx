"use client"

import { useState } from "react"
import Link from "next/link"
import { cn } from "cn"
import {
  ArrowDownLeftIcon,
  ArrowUpRightIcon,
  LandmarkIcon,
  WalletIcon,
} from "lucide-react"
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { buttonVariants } from "@/components/ui/button"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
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
  const journal = booking.journal_status === "posted" ? "im Journal gebucht"
    : booking.journal_status === "partial" ? "teilweise im Journal gebucht"
    : booking.journal_status === "unposted" ? "nicht im Journal gebucht"
    : "Journalstatus unbekannt"
  return `${allocation}, ${journal}`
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
          <h2>Bank und Kasse</h2>
        </CardTitle>
        <CardDescription>
          Buchsalden aus dem Journal zum {shortDate(today)}, keine
          abgerufenen Kontostände
        </CardDescription>
      </CardHeader>
      <CardContent className="flex-1">
        <ResourceContent resource={accounts} retry={retry}>
          {(data) => {
            if (!data.length)
              return (
                <NoData title="Noch keine Konten">
                  Verbinde unter Einstellungen eine Bank, dann stehen hier
                  deine Konten mit Buchsaldo.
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
                    <div className="flex flex-col gap-5">
                      <div>
                        <p className="text-sm text-muted-foreground">
                          Buchsaldo gesamt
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
                          <>
                            <p className="mt-1 text-xl font-medium">
                              Nicht ermittelbar
                            </p>
                            <p className="mt-1 text-xs text-muted-foreground">
                              Mindestens einem Konto fehlt ein Buchungskonto
                              mit Saldo.
                            </p>
                          </>
                        )}
                      </div>
                      <ItemGroup>
                        {data.map((account) => {
                          const Icon = account.is_cash
                            ? WalletIcon
                            : LandmarkIcon
                          const balance = balanceMap.get(account.skr_account)
                          return (
                            <Item
                              key={account.id}
                              size="xs"
                              className="-mx-2.5 w-auto"
                              role="listitem"
                            >
                              <ItemMedia variant="icon">
                                <Icon />
                              </ItemMedia>
                              <ItemContent className="min-w-0">
                                <ItemTitle className="w-full">
                                  <span className="truncate">{account.name}</span>
                                </ItemTitle>
                                <ItemDescription className="truncate text-xs">
                                  {account.skr_account
                                    ? `Konto ${account.skr_account}`
                                    : "Kein Buchungskonto zugeordnet"}
                                  {account.iban
                                    ? `, IBAN endet auf ${account.iban.slice(-4)}`
                                    : ""}
                                </ItemDescription>
                              </ItemContent>
                              <ItemActions className="tabular-nums">
                                {balance === undefined ? (
                                  <span className="text-muted-foreground">
                                    Unbekannt
                                  </span>
                                ) : (
                                  money(balance)
                                )}
                              </ItemActions>
                            </Item>
                          )
                        })}
                      </ItemGroup>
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
    </Card>
  )
}

export function BookkeepingOverview({ revision, retry }: Props) {
  const resource = useDashboardResource<Stats>("/v1/stats", revision)
  return (
    <Card className="min-w-0 [--card-spacing:--spacing(6)]">
      <CardHeader>
        <CardTitle>
          <h2>Offene Bankbewegungen</h2>
        </CardTitle>
        <CardDescription>
          Bankbewegungen ohne festgeschriebene Buchung. Teilweise gebuchte
          zählen nicht mit.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex-1">
        <ResourceContent resource={resource} retry={retry}>
          {(data) => (
            <div className="flex flex-col gap-6">
              <p className="text-4xl font-semibold tracking-tight tabular-nums">
                {data.openBookings}
              </p>
              <dl className="flex items-center justify-between gap-4">
                <dt className="text-sm text-muted-foreground">
                  Buchungszeilen insgesamt, inklusive Splits und Gegenbuchungen
                </dt>
                <dd>
                  <Badge variant="secondary">{data.bookings}</Badge>
                </dd>
              </dl>
            </div>
          )}
        </ResourceContent>
      </CardContent>
      <CardFooter className="justify-end">
        <Link
          href="/transactions"
          className={cn(buttonVariants({ variant: "link", size: "sm" }))}
        >
          Zahlungen zuordnen
        </Link>
      </CardFooter>
    </Card>
  )
}

const directions = [
  { value: "all", label: "Alle" },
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
      <CardHeader>
        <CardTitle>
          <h2>Letzte Bankbewegungen</h2>
        </CardTitle>
        <CardDescription>Die fünf neuesten nach Buchungsdatum</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col gap-4">
        <ToggleGroup
          aria-label="Bankbewegungen filtern"
          variant="outline"
          size="sm"
          value={[direction]}
          onValueChange={(value) => {
            if (value[0]) setDirection(value[0])
          }}
        >
          {directions.map((item) => (
            <ToggleGroupItem
              key={item.value}
              value={item.value}
              className="text-muted-foreground aria-pressed:text-foreground"
            >
              {item.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <ResourceContent resource={resource} retry={retry}>
          {(data) =>
            data.length ? (
              <ItemGroup>
                {data.slice(0, 5).map((booking) => {
                  const Icon =
                    booking.amount < 0 ? ArrowUpRightIcon : ArrowDownLeftIcon
                  return (
                    <Item
                      key={booking.id}
                      size="xs"
                      className="-mx-2.5 w-auto flex-nowrap items-start"
                      role="listitem"
                    >
                      <ItemMedia variant="icon">
                        <Icon aria-label={booking.amount < 0 ? "Ausgang" : "Eingang"} />
                      </ItemMedia>
                      <ItemContent className="min-w-0">
                        <ItemTitle className="w-full font-normal">
                          <span className="truncate" title={booking.notes}>
                            {booking.notes ||
                              booking.document_number ||
                              "Bankbewegung"}
                          </span>
                        </ItemTitle>
                        <ItemDescription className="text-xs">
                          {shortDate(booking.booking_date)},{" "}
                          {bankMovementStatus(booking)}
                        </ItemDescription>
                      </ItemContent>
                      <ItemActions className="shrink-0 font-medium tabular-nums">
                        {booking.currency === "EUR"
                          ? money(booking.amount)
                          : `${(booking.amount / 10000).toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${booking.currency}`}
                      </ItemActions>
                    </Item>
                  )
                })}
              </ItemGroup>
            ) : direction === "all" ? (
              <NoData title="Noch keine Bankbewegungen">
                Importiere Umsätze deiner Bank, dann stehen hier die neuesten.
              </NoData>
            ) : (
              <NoData title="Keine passenden Bewegungen">
                Für diesen Filter gibt es noch keine Bankbewegungen.
              </NoData>
            )
          }
        </ResourceContent>
      </CardContent>
      <CardFooter className="justify-end">
        <Link
          href="/transactions"
          className={cn(buttonVariants({ variant: "link", size: "sm" }))}
        >
          Alle Umsätze
        </Link>
      </CardFooter>
    </Card>
  )
}
