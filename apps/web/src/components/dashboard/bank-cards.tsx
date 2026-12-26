"use client"

import Link from "@/lib/navigation"
import { LandmarkIcon, WalletIcon } from "lucide-react"
import { balancesPath } from "@/lib/queries"
import {
  Card,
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
import { formatDate, formatMinor } from "@/lib/format"
import { NoData, ResourceContent } from "./dashboard-parts"
import { decimalToMinor, draftsLabel, MONTHS_HREF, sumMoney } from "./dashboard-format"
import type { DashboardWorklist } from "./dashboard-worklist"
import {
  useDashboardResource,
  type DashboardResource,
} from "./use-dashboard-resource"

type BankAccount = {
  id: string
  name: string
  skr_account: string
  is_cash: boolean
  archived?: boolean
}
type TrialBalance = {
  accounts: { number: string; balance: number }[]
  skipped_foreign: number
  // Only present once the API supports `include_drafts`; older APIs ignore the parameter.
  includes_drafts?: boolean
  draft_count?: number
  draft_issues?: { booking_id: string }[]
  excluded_drafts?: { count: number; amount: number; reasons: { code: string; message: string; count: number }[] }
}
type Connections = {
  items: {
    status: string
    accounts: {
      bank_account_id: string | null
      balance_eur: string | null
      balance_as_of: string | null
    }[]
  }[]
}

type Row = {
  id: string
  name: string
  cash: boolean
  bank: number | null
  asOf: string | null
  book: number | undefined
}

export function BankOverview({
  today,
  revision,
  retry,
  worklist,
}: {
  today: string
  revision: number
  retry: () => void
  worklist: DashboardResource<DashboardWorklist>
}) {
  const accounts = useDashboardResource<BankAccount[]>("/v1/bank-accounts", revision)
  const connections = useDashboardResource<Connections>("/v1/banking/connections", revision)
  const balances = useDashboardResource<TrialBalance>(
    balancesPath(today),
    revision,
  )
  // Never call the posted-only balance "inkl. Entwürfe": trust only the response flag.
  const withDrafts = balances.data?.includes_drafts === true
  const draftCount = balances.data?.draft_count ?? worklist.data?.draft_count ?? 0
  const excludedDrafts = new Set(
    (balances.data?.draft_issues ?? []).map((issue) => issue.booking_id),
  ).size
  // A missing bank connection only hides the bank balance, never the card.
  const bankBalances = new Map<string, { minor: number | null; asOf: string | null }>()
  for (const connection of connections.data?.items ?? [])
    for (const account of connection.accounts)
      if (account.bank_account_id)
        bankBalances.set(account.bank_account_id, {
          minor: decimalToMinor(account.balance_eur),
          asOf: account.balance_as_of,
        })
  const cashRegister = worklist.data?.cash_register ?? true

  return (
    <Card className="min-w-0 [--card-spacing:--spacing(6)]">
      <CardHeader>
        <CardTitle>
          <h2>Bank und Kasse</h2>
        </CardTitle>
        <CardDescription>
          {!balances.data ? (
            "Saldo laut Bank, darunter der Buchsaldo"
          ) : withDrafts && draftCount > 0 ? (
            <>
              Saldo laut Bank, darunter der Buchsaldo inkl.{" "}
              <Link
                href={MONTHS_HREF}
                className="underline-offset-4 hover:text-foreground hover:underline"
              >
                {draftsLabel(draftCount)}
              </Link>
            </>
          ) : (
            "Saldo laut Bank, darunter der Buchsaldo aus festgeschriebenen Buchungen"
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex-1">
        <ResourceContent resource={accounts} retry={retry}>
          {(data) => (
            <ResourceContent resource={balances} retry={retry}>
              {(report) => {
                const book = new Map(report.accounts.map((a) => [a.number, a.balance]))
                const rows: Row[] = data
                  .filter((account) => !account.archived && (cashRegister || !account.is_cash))
                  .map((account) => ({
                    id: account.id,
                    name: account.name,
                    cash: account.is_cash,
                    bank: bankBalances.get(account.id)?.minor ?? null,
                    asOf: bankBalances.get(account.id)?.asOf ?? null,
                    book: account.skr_account ? book.get(account.skr_account) : undefined,
                  }))
                if (!rows.length)
                  return (
                    <NoData title="Noch keine Konten">
                      Verbinde unter Umsätze einen Bankzugang, dann stehen hier
                      deine Kontostände.
                    </NoData>
                  )
                const withBank = rows.filter((row) => row.bank !== null)
                const total = withBank.length
                  ? sumMoney(withBank.map((row) => row.bank!))
                  : null
                return (
                  <div className="flex flex-col gap-5">
                    <div>
                      <p className="text-sm text-muted-foreground">Saldo laut Bank</p>
                      <p className="mt-1 text-3xl font-semibold tracking-tight tabular-nums">
                        {total === null ? "Kein Bankzugang" : formatMinor(total)}
                      </p>
                      {total === null && (
                        <Link
                          href="/transactions?tab=connections"
                          className="mt-1 inline-block text-sm underline-offset-4 hover:underline"
                        >
                          Bankzugang verbinden
                        </Link>
                      )}
                    </div>
                    <ItemGroup role="list">
                      {rows.map((row) => {
                        const Icon = row.cash ? WalletIcon : LandmarkIcon
                        const difference =
                          row.bank !== null && row.book !== undefined
                            ? row.bank - row.book
                            : null
                        return (
                          <Item
                            key={row.id}
                            size="xs"
                            className="-mx-2.5 w-auto flex-nowrap items-start"
                            role="listitem"
                          >
                            <ItemMedia variant="icon">
                              <Icon />
                            </ItemMedia>
                            <ItemContent className="min-w-0">
                              <ItemTitle className="w-full">
                                <span className="truncate">{row.name}</span>
                              </ItemTitle>
                              <ItemDescription className="text-xs">
                                {row.bank !== null
                                  ? `Stand ${formatDate(row.asOf)}, Buchsaldo ${row.book === undefined ? "unbekannt" : formatMinor(row.book)}`
                                  : row.cash
                                    ? "Buchsaldo"
                                    : "Kein Bankzugang, Buchsaldo"}
                              </ItemDescription>
                              {/* Bank ahead of the books: Umsätze still missing a booking.
                                  Books ahead of the bank: bookings the bank does not show (yet). */}
                              {difference !== null && difference > 0 && (
                                <Link
                                  href="/transactions?filter=open"
                                  className="mt-0.5 text-xs font-medium underline-offset-4 hover:underline"
                                >
                                  {formatMinor(difference)}{" "}
                                  {withDrafts
                                    ? "noch nicht zugeordnet"
                                    : "noch nicht festgeschrieben"}
                                </Link>
                              )}
                              {difference !== null && difference < 0 && (
                                <Link
                                  href={withDrafts ? MONTHS_HREF : "/transactions?filter=open"}
                                  className="mt-0.5 text-xs font-medium underline-offset-4 hover:underline"
                                >
                                  Buchsaldo {formatMinor(-difference)} über dem Saldo laut Bank
                                </Link>
                              )}
                            </ItemContent>
                            <ItemActions className="shrink-0 font-medium tabular-nums">
                              {row.bank !== null
                                ? formatMinor(row.bank)
                                : row.book === undefined
                                  ? "–"
                                  : formatMinor(row.book)}
                            </ItemActions>
                          </Item>
                        )
                      })}
                    </ItemGroup>
                    {excludedDrafts > 0 && (
                      <div className="text-xs text-muted-foreground">
                        <p>
                          <Link href={MONTHS_HREF} className="underline-offset-4 hover:text-foreground hover:underline">
                            {draftsLabel(excludedDrafts)}
                          </Link>
                          {excludedDrafts === 1 ? " fehlt" : " fehlen"} im Buchsaldo
                          {report.excluded_drafts ? `, zusammen ${formatMinor(report.excluded_drafts.amount)}:` : "."}
                        </p>
                        <ul className="list-disc pl-4">
                          {report.excluded_drafts?.reasons.map((reason) => (
                            <li key={reason.code}>{reason.count} × {reason.message}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {report.skipped_foreign > 0 && (
                      <p className="text-xs text-muted-foreground">
                        {report.skipped_foreign} Buchungen in Fremdwährung sind
                        im Buchsaldo nicht enthalten.
                      </p>
                    )}
                  </div>
                )
              }}
            </ResourceContent>
          )}
        </ResourceContent>
      </CardContent>
    </Card>
  )
}
