import { lazy } from "react"

import { useState, useTransition } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { FilePlus2Icon, RefreshCwIcon, UploadIcon } from "lucide-react"
import { cn } from "cn"
import { Button } from "@/components/ui/button"
import { toast } from "@/components/ui/toast"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
const InvoiceDrawer = lazy(() => import("@/components/invoices/invoice-drawer").then(module => ({default: module.InvoiceDrawer})))
const DocumentDrawer = lazy(() => import("@/components/documents/document-drawer").then(module => ({default: module.DocumentDrawer})))
import { FinancialOverview } from "./financial-overview"
import { CustomerRanking, OutstandingInvoices } from "./invoice-cards"
import { TaxOverview } from "./tax-overview"
import { BankOverview } from "./bank-cards"
import { SetupChecklist, WorkQueue } from "./work-queue"
import type { DashboardWorklist } from "./dashboard-worklist"
import type { InvoiceSummary } from "./invoice-summary"
import {
  useDashboardResource,
  type DashboardResource,
} from "./use-dashboard-resource"

export function Dashboard({
  userId,
  today,
  invoices,
}: {
  userId: string
  today: string
  invoices: DashboardResource<InvoiceSummary[]>
}) {
  const router = useQueryClient()
  const [revision, setRevision] = useState(0)
  const [refreshing, startTransition] = useTransition()
  const [creation, setCreation] = useState<{
    kind: "invoice" | "document"
    opener: HTMLElement
  } | null>(null)
  const worklist = useDashboardResource<DashboardWorklist>(
    "/v1/dashboard/worklist",
    revision,
  )

  function refresh() {
    setRevision((value) => value + 1)
    startTransition(() => router.invalidateQueries({predicate:q=>q.queryKey[0]==="dashboard" && q.queryKey[2]==="invoices"}))
  }

  function saved(message: string) {
    toast.add({ title: message, type: "success", priority: "low", timeout: 5000 })
    refresh()
  }

  const common = { today, revision, retry: refresh, worklist }
  const invoiceResource: DashboardResource<InvoiceSummary[]> = refreshing
    ? { data: null, error: null, loading: true }
    : invoices
  const invoiceProps = { today, retry: refresh, resource: invoiceResource }

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6 p-4 md:px-8 md:py-8">
      <header className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-4 lg:grid-cols-[minmax(0,1fr)_auto_auto]">
        <h1 className="min-w-0 text-2xl font-semibold tracking-tight">Übersicht</h1>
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
            <RefreshCwIcon className={cn(refreshing && "motion-safe:animate-spin")} />
          </TooltipTrigger>
          <TooltipContent>Neu laden</TooltipContent>
        </Tooltip>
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
      <div className="grid min-w-0 gap-5 lg:grid-cols-2 lg:[&>*:only-child]:col-span-2">
        <SetupChecklist
          worklist={worklist.data}
          onCreateInvoice={(opener) => setCreation({ kind: "invoice", opener })}
        />
        <WorkQueue worklist={worklist} invoices={invoiceResource} today={today} retry={refresh} />
      </div>
      <div className="grid min-w-0 gap-5 lg:grid-cols-2">
        <BankOverview {...common} />
        <OutstandingInvoices {...invoiceProps} />
      </div>
      <FinancialOverview
        currentYear={Number(today.slice(0, 4))}
        revision={revision}
        retry={refresh}
      />
      <div className="grid min-w-0 gap-5 lg:grid-cols-2">
        <TaxOverview {...common} />
        <CustomerRanking {...invoiceProps} />
      </div>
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
