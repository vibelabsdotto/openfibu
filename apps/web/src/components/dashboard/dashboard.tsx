"use client"

import {
  useCallback,
  useMemo,
  useState,
  useSyncExternalStore,
  useTransition,
} from "react"
import { useRouter } from "next/navigation"
import Link from "next/link"
import {
  ArrowRightLeftIcon,
  FilePlus2Icon,
  ReceiptTextIcon,
  RefreshCwIcon,
  SlidersHorizontalIcon,
  UploadIcon,
} from "lucide-react"
import { cn } from "cn"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { toast } from "@/components/ui/toast"
import { InvoiceDrawer } from "@/components/invoices/invoice-drawer"
import { DocumentDrawer } from "@/components/documents/document-drawer"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty"
import { FinancialOverview } from "./financial-overview"
import {
  CustomerRanking,
  OutstandingInvoices,
  ProductRanking,
} from "./invoice-cards"
import { ExpenseRanking, TaxOverview } from "./tax-and-expenses"
import {
  BankOverview,
  BookkeepingOverview,
  RecentMovements,
} from "./bank-cards"
import type { InvoiceSummary } from "./invoice-summary"
import type { DashboardResource } from "./use-dashboard-resource"

const widgets = [
  { id: "financial", label: "Zahlungsflüsse / Gewinn und Verlust" },
  { id: "invoices", label: "Ausstehende Rechnungen" },
  { id: "tax", label: "Umsatzsteuer-Voranmeldung" },
  { id: "bank", label: "Bank & Kasse" },
  { id: "bookkeeping", label: "Buchhaltung im Blick" },
  { id: "customers", label: "Top 5 Kunden" },
  { id: "expenses", label: "Top 5 Aufwandskonten" },
  { id: "products", label: "Produkte & Dienstleistungen" },
  { id: "activity", label: "Letzte Bankbewegungen" },
]
const serverSnapshot = () => "[]"

export function Dashboard({
  userId,
  userName,
  today,
  invoices,
}: {
  userId: string
  userName: string
  today: string
  invoices: DashboardResource<InvoiceSummary[]>
}) {
  const router = useRouter()
  const [revision, setRevision] = useState(0)
  const [refreshing, startTransition] = useTransition()
  const [storageError, setStorageError] = useState(false)
  const [creation, setCreation] = useState<{
    kind: "invoice" | "document"
    opener: HTMLElement
  } | null>(null)
  const storageKey = `va-dashboard-widgets-v1:${userId}`
  const subscribe = useCallback((notify: () => void) => {
    window.addEventListener("storage", notify)
    window.addEventListener("va-dashboard-layout", notify)
    return () => {
      window.removeEventListener("storage", notify)
      window.removeEventListener("va-dashboard-layout", notify)
    }
  }, [])
  const getSnapshot = useCallback(() => {
    try {
      return localStorage.getItem(storageKey) || "[]"
    } catch {
      return "[]"
    }
  }, [storageKey])
  const stored = useSyncExternalStore(subscribe, getSnapshot, serverSnapshot)
  const hidden = useMemo<string[]>(() => {
    try {
      const value: unknown = JSON.parse(stored)
      return Array.isArray(value)
        ? value.filter(
            (id): id is string =>
              typeof id === "string" &&
              widgets.some((widget) => widget.id === id),
          )
        : []
    } catch {
      return []
    }
  }, [stored])

  function setHidden(next: string[]) {
    try {
      localStorage.setItem(storageKey, JSON.stringify(next))
      window.dispatchEvent(new Event("va-dashboard-layout"))
      setStorageError(false)
    } catch {
      setStorageError(true)
    }
  }

  function refresh() {
    setRevision((value) => value + 1)
    startTransition(() => router.refresh())
  }

  function saved(message: string) {
    toast.add({ title: message, type: "success", priority: "low", timeout: 5000 })
    refresh()
  }

  const common = { today, revision, retry: refresh }
  const invoiceProps = {
    today,
    retry: refresh,
    resource: refreshing
      ? { data: null, error: null, loading: true }
      : invoices,
  }
  const visible = (id: string) => !hidden.includes(id)

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6 p-4 md:px-8 md:py-8">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight">Übersicht</h1>
          <p className="mt-1 text-sm break-words text-muted-foreground">
            Willkommen zurück, {userName}.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="icon"
            aria-label="Dashboard aktualisieren"
            title="Aktualisieren"
            disabled={refreshing}
            onClick={refresh}
          >
            <RefreshCwIcon
              className={cn(refreshing && "motion-safe:animate-spin")}
            />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="outline" />}>
              <SlidersHorizontalIcon data-icon="inline-start" />
              Anpassen
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-72">
              <DropdownMenuGroup>
                <DropdownMenuLabel>Übersicht anpassen</DropdownMenuLabel>
                {widgets.map((widget) => (
                  <DropdownMenuCheckboxItem
                    key={widget.id}
                    checked={visible(widget.id)}
                    closeOnClick={false}
                    onCheckedChange={(checked) =>
                      setHidden(
                        checked
                          ? hidden.filter((id) => id !== widget.id)
                          : [...hidden, widget.id],
                      )
                    }
                  >
                    {widget.label}
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem onClick={() => setHidden([])}>
                  Alle einblenden
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => setHidden(widgets.map((widget) => widget.id))}
                >
                  Alle ausblenden
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>
      {storageError && (
        <Alert variant="destructive">
          <AlertDescription>
            Der Browser erlaubt das Speichern der Kachelauswahl nicht.
          </AlertDescription>
        </Alert>
      )}
      <section aria-label="Schnellaktionen" className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Button
          id="dashboard-create-invoice"
          variant="outline"
          onClick={(event) => setCreation({ kind: "invoice", opener: event.currentTarget })}
          className="h-auto min-h-16 flex-col items-start gap-2 p-4"
        >
          <FilePlus2Icon data-icon="inline-start" />
          <span className="text-left whitespace-normal">Rechnung schreiben</span>
        </Button>
        <Button
          id="dashboard-create-document"
          variant="outline"
          onClick={(event) => setCreation({ kind: "document", opener: event.currentTarget })}
          className="h-auto min-h-16 flex-col items-start gap-2 p-4"
        >
          <UploadIcon data-icon="inline-start" />
          <span className="text-left whitespace-normal">Beleg hochladen</span>
        </Button>
        <Link
          href="/transactions"
          className={cn(
            buttonVariants({ variant: "outline" }),
            "h-auto min-h-16 flex-col items-start gap-2 p-4",
          )}
        >
          <ArrowRightLeftIcon data-icon="inline-start" />
          <span className="text-left whitespace-normal">Zahlungen zuordnen</span>
        </Link>
        <Link
          href="/reports"
          className={cn(
            buttonVariants({ variant: "outline" }),
            "h-auto min-h-16 flex-col items-start gap-2 p-4",
          )}
        >
          <ReceiptTextIcon data-icon="inline-start" />
          <span className="text-left whitespace-normal">UStVA ansehen</span>
        </Link>
      </section>
      {visible("financial") && (
        <FinancialOverview
          currentYear={Number(today.slice(0, 4))}
          revision={revision}
          retry={refresh}
        />
      )}
      <div className="grid min-w-0 gap-5 lg:grid-cols-2">
        {visible("invoices") && <OutstandingInvoices {...invoiceProps} />}
        {visible("tax") && <TaxOverview {...common} />}
        {visible("bank") && <BankOverview {...common} />}
        {visible("bookkeeping") && <BookkeepingOverview {...common} />}
        {visible("customers") && <CustomerRanking {...invoiceProps} />}
        {visible("expenses") && <ExpenseRanking {...common} />}
        {visible("products") && <ProductRanking {...invoiceProps} />}
        {visible("activity") && <RecentMovements {...common} />}
      </div>
      {widgets.every((widget) => !visible(widget.id)) && (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>Deine Übersicht ist ausgeblendet</EmptyTitle>
            <EmptyDescription>
              Wähle unter „Anpassen“ die Kacheln aus, die du sehen möchtest.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button onClick={() => setHidden([])}>
              Alle Kacheln einblenden
            </Button>
          </EmptyContent>
        </Empty>
      )}
      <p className="pb-2 text-xs text-muted-foreground">
        Daten werden beim Öffnen und über „Aktualisieren“ neu geladen. Die
        Kachelauswahl gilt für diesen Browser.
      </p>
      {creation?.kind === "invoice" && (
        <InvoiceDrawer
          userId={userId}
          today={today}
          opener={creation.opener}
          onClosed={() => setCreation(null)}
          onSaved={() => saved("Rechnung gespeichert")}
          onRemoved={refresh}
          finalFocus={() => document.getElementById("dashboard-create-invoice")}
        />
      )}
      {creation?.kind === "document" && (
        <DocumentDrawer
          userId={userId}
          initialView="data"
          opener={creation.opener}
          onClosed={() => setCreation(null)}
          onSaved={saved}
        />
      )}
    </div>
  )
}
