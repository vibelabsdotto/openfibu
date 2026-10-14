"use client"

import {
  useCallback,
  useMemo,
  useState,
  useSyncExternalStore,
  useTransition,
} from "react"
import { useRouter } from "next/navigation"
import {
  EyeOffIcon,
  FilePlus2Icon,
  RefreshCwIcon,
  SlidersHorizontalIcon,
  UploadIcon,
} from "lucide-react"
import { cn } from "cn"
import { Button } from "@/components/ui/button"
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
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { InvoiceDrawer } from "@/components/invoices/invoice-drawer"
import { DocumentDrawer } from "@/components/documents/document-drawer"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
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
  { id: "financial", label: "Finanzverlauf" },
  { id: "invoices", label: "Ausstehende Rechnungen" },
  { id: "tax", label: "Umsatzsteuer-Voranmeldung" },
  { id: "bank", label: "Bank und Kasse" },
  { id: "bookkeeping", label: "Offene Bankbewegungen" },
  { id: "customers", label: "Top 5 Kunden" },
  { id: "expenses", label: "Top 5 Aufwandskonten" },
  { id: "products", label: "Top 5 Artikel" },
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
      <header className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-4 lg:grid-cols-[minmax(0,1fr)_auto_auto]">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight">Übersicht</h1>
          <p className="mt-1 text-sm break-words text-muted-foreground">
            Willkommen zurück, {userName}.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Übersicht neu laden"
                  disabled={refreshing}
                  onClick={refresh}
                />
              }
            >
              <RefreshCwIcon
                className={cn(refreshing && "motion-safe:animate-spin")}
              />
            </TooltipTrigger>
            <TooltipContent>Neu laden</TooltipContent>
          </Tooltip>
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="outline" />}>
              <SlidersHorizontalIcon data-icon="inline-start" />
              Anpassen
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              <DropdownMenuGroup>
                <DropdownMenuLabel>Kacheln in diesem Browser</DropdownMenuLabel>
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
        <div
          aria-label="Schnellaktionen"
          role="group"
          className="col-span-2 grid grid-cols-2 gap-2 sm:flex sm:justify-end lg:col-span-1"
        >
          <Button
            id="dashboard-create-document"
            variant="outline"
            onClick={(event) => setCreation({ kind: "document", opener: event.currentTarget })}
          >
            <UploadIcon data-icon="inline-start" />
            Beleg hochladen
          </Button>
          <Button
            id="dashboard-create-invoice"
            onClick={(event) => setCreation({ kind: "invoice", opener: event.currentTarget })}
          >
            <FilePlus2Icon data-icon="inline-start" />
            Rechnung schreiben
          </Button>
        </div>
      </header>
      {storageError && (
        <Alert variant="destructive">
          <AlertDescription>
            Dein Browser lässt das Speichern der Kachelauswahl nicht zu. Prüfe,
            ob Cookies und Websitedaten für OpenFibu erlaubt sind.
          </AlertDescription>
        </Alert>
      )}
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
        <Empty className="border border-dashed">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <EyeOffIcon />
            </EmptyMedia>
            <EmptyTitle>Alle Kacheln sind ausgeblendet</EmptyTitle>
            <EmptyDescription>
              Blende alle wieder ein oder wähle unter „Anpassen“ einzelne aus.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button onClick={() => setHidden([])}>
              Alle Kacheln einblenden
            </Button>
          </EmptyContent>
        </Empty>
      )}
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
