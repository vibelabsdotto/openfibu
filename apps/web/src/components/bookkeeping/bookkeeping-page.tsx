import { onDemand, useQuietWork } from "@/lib/on-demand"
import { useQueryClient } from "@tanstack/react-query"
import { filingsQuery } from "@/components/taxes/use-filings"
import { annualYearQuery } from "@/lib/closing-queries"
import { assetsPath, bookkeepingQuery, journalPath, periodOverviewPath } from "@/lib/queries"
import { preload } from "@/lib/resources"
import { usePeek } from "@/lib/use-peek"
import { Suspense, useState } from "react"
import { ClientOnly, useRouter } from "@tanstack/react-router"
import { useSearchParams } from "@/lib/navigation"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { type BookkeepingOwner } from "@/lib/bookkeeping-api"
const AssetsTab = onDemand(() => import("./assets-tab").then((module) => module.AssetsTab))
const ClosingTab = onDemand(() => import("./annual-closing").then((module) => module.ClosingTab))
const MonthsTab = onDemand(() => import("./months-tab").then((module) => module.MonthsTab))
import { JournalTab } from "./journal-tab"

const tabLoading = (
  <div role="status" className="flex flex-col gap-3 rounded-xl border bg-background p-4">
    <span className="sr-only">Bereich wird geladen</span>
    <Skeleton className="h-9 w-64 max-w-full" />
    <Skeleton className="h-40 w-full" />
  </div>
)
const tabs = ["journal", "months", "assets", "closing"] as const
type Tab = (typeof tabs)[number]
/** Route contract: `?tab=months&month=YYYY-MM`, `?tab=closing`, `?booking=<id>` opens a journal entry. */
export function BookkeepingPage({ owner, year }: { owner: BookkeepingOwner; year: number }) {
  const router = useRouter()
  const params = useSearchParams()
  const requested = params.get("tab")
  const month = params.get("month")
  const tab: Tab = tabs.find((value) => value === requested) ?? (month ? "months" : "journal")
  const [initialBooking] = useState(() => {
    const id = params.get("booking")
    return id && id.length <= 100 ? id : null
  })
  function navigate(next: Record<string, string | null>) {
    const url = new URL(window.location.href)
    for (const [key, value] of Object.entries(next)) {
      if (value) url.searchParams.set(key, value)
      else url.searchParams.delete(key)
    }
    void router.navigate({ href: url.pathname + url.search, replace: true, resetScroll: false })
  }
  const client = useQueryClient()
  // Code and data behind each tab: read ahead in quiet moments, at the latest when the pointer reaches the tab.
  const ahead: Record<string, () => Promise<unknown>> = {
    journal: async () => preload(client, bookkeepingQuery(owner, journalPath())),
    months: () => { preload(client, bookkeepingQuery(owner, periodOverviewPath), filingsQuery(owner)); return MonthsTab.preload() },
    assets: () => { preload(client, bookkeepingQuery(owner, assetsPath({ year }))); return AssetsTab.preload() },
    closing: () => { preload(client, annualYearQuery(owner, null)); return ClosingTab.preload() },
  }
  useQuietWork([ahead.months, ahead.assets, ahead.closing])
  const peek = usePeek("[data-tab]", (element) => void ahead[element.dataset.tab!]?.())
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6 p-4 md:p-8">
      <h1 id="bookkeeping-title" tabIndex={-1} className="text-2xl font-semibold tracking-tight outline-none">
        Buchhaltung
      </h1>
      <Tabs
        value={tab}
        onValueChange={(value) =>
          navigate({ tab: value === "journal" ? null : String(value), month: null, booking: null })
        }
        className="min-w-0 gap-6"
      >
        <div className="min-w-0 overflow-x-auto border-b pb-1">
          <TabsList variant="line" className="w-max justify-start gap-4 px-0" aria-label="Buchhaltungsbereiche" {...peek}>
            <TabsTrigger value="journal" data-tab="journal">Buchungen</TabsTrigger>
            <TabsTrigger value="months" data-tab="months">Monate</TabsTrigger>
            <TabsTrigger value="assets" data-tab="assets">Anlagen</TabsTrigger>
            <TabsTrigger value="closing" data-tab="closing">Jahresabschluss</TabsTrigger>
          </TabsList>
        </div>
        <TabsContent value="journal" className="min-w-0">
          <ClientOnly><JournalTab owner={owner} initialBooking={tab === "journal" ? initialBooking : null} /></ClientOnly>
        </TabsContent>
        <TabsContent value="months" className="min-w-0">
          <Suspense fallback={tabLoading}>
            <MonthsTab
              owner={owner}
              month={tab === "months" ? month : null}
              onMonth={(period) => navigate({ tab: "months", month: period })}
            />
          </Suspense>
        </TabsContent>
        <TabsContent value="assets" className="min-w-0">
          <Suspense fallback={tabLoading}>
            <AssetsTab owner={owner} year={year} />
          </Suspense>
        </TabsContent>
        <TabsContent value="closing" className="min-w-0">
          <Suspense fallback={tabLoading}>
            <ClosingTab owner={owner} />
          </Suspense>
        </TabsContent>
      </Tabs>
    </div>
  )
}
