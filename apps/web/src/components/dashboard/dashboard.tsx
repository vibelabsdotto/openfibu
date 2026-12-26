
import { onDemand, useQuietWork } from "@/lib/on-demand"
import { useState } from "react"
import { useIsFetching, useQueryClient } from "@tanstack/react-query"
import { FilePlus2Icon, UploadIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { toast } from "@/components/ui/toast"
import { BankSyncButton } from "@/components/banking/bank-sync"
import { RefreshButton } from "@/components/refresh-button"
const InvoiceDrawer = onDemand(() => import("@/components/invoices/invoice-drawer").then((module) => module.InvoiceDrawer))
const DocumentDrawer = onDemand(() => import("@/components/documents/document-drawer").then((module) => module.DocumentDrawer))
import { OverlaySuspense } from "@/components/overlay-suspense"
import { FinancialOverview } from "./financial-overview"
import { CustomerRanking, OutstandingInvoices } from "./invoice-cards"
import { TaxOverview } from "./tax-overview"
import { NextDeadlines } from "@/components/taxes/deadlines"
import { BankOverview } from "./bank-cards"
import { LegalFormHint } from "./legal-form-hint"
import { SetupChecklist, WorkQueue } from "./work-queue"
import { readPath } from "@/lib/changes"
import { invoicesPath, worklistPath } from "@/lib/queries"
import { useCompanyForm } from "@/lib/company-form"
import { useSession, useSignedIn } from "@/lib/use-session"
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
  const client = useQueryClient()
  const owner = useSignedIn()
  const canFetch = useSession().data?.user.role === "owner"
  const [revision, setRevision] = useState(0)
  const refreshing = useIsFetching({ queryKey: ["dashboard"] }) > 0
  const [creation, setCreation] = useState<{
    kind: "invoice" | "document"
    opener: HTMLElement
  } | null>(null)
  const worklist = useDashboardResource<DashboardWorklist>(
    worklistPath,
    revision,
  )

  function refresh() {
    setRevision((value) => value + 1)
    void client.invalidateQueries({ predicate: (query) => readPath(query.queryKey) === invoicesPath("invoice") })
  }

  function saved(message: string) {
    toast.add({ title: message, type: "success", priority: "low", timeout: 5000 })
    refresh()
  }

  useQuietWork([InvoiceDrawer.preload, DocumentDrawer.preload])
  const taxFree = !!useCompanyForm(userId)?.taxFree
  const common = { today, revision, retry: refresh, worklist }
  const invoiceProps = { today, retry: refresh, resource: invoices }

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6 p-4 md:px-8 md:py-8">
      <header className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-4 lg:grid-cols-[minmax(0,1fr)_auto_auto]">
        <h1 className="min-w-0 text-2xl font-semibold tracking-tight">Übersicht</h1>
        <RefreshButton variant="ghost" label="Übersicht neu laden" refreshing={refreshing} onClick={refresh} />
        <div
          aria-label="Schnellaktionen"
          role="group"
          className="col-span-2 grid grid-cols-2 gap-2 sm:flex sm:justify-end lg:col-span-1 [&>:first-child:nth-last-child(3)]:max-sm:col-span-2"
        >
          {canFetch && <BankSyncButton owner={owner} variant="outline" />}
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
      <LegalFormHint userId={userId} />
      <div className="grid min-w-0 gap-5 lg:grid-cols-2 lg:[&>*:only-child]:col-span-2">
        <SetupChecklist
          worklist={worklist.data}
          onCreateInvoice={(opener) => setCreation({ kind: "invoice", opener })}
        />
        <WorkQueue worklist={worklist} invoices={invoices} today={today} revision={revision} retry={refresh} />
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
      <div className="grid min-w-0 gap-5 lg:grid-cols-2 lg:[&>*:last-child:nth-child(odd)]:col-span-2">
        {!taxFree && <TaxOverview {...common} />}
        <NextDeadlines revision={revision} retry={refresh} />
        <CustomerRanking {...invoiceProps} />
      </div>
      {creation && <OverlaySuspense>{creation.kind === "invoice" ? (
        <InvoiceDrawer
          userId={userId}
          today={today}
          opener={creation.opener}
          onClosed={() => setCreation(null)}
          onSaved={() => saved("Rechnung gespeichert")}
          onRemoved={refresh}
          finalFocus={() => document.getElementById("dashboard-create-invoice")}
        />
      ) : (
        <DocumentDrawer
          userId={userId}
          initialView="data"
          opener={creation.opener}
          onClosed={() => setCreation(null)}
          onSaved={saved}
        />
      )}</OverlaySuspense>}
    </div>
  )
}
