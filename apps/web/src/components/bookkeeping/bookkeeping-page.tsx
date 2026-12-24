import { lazy, Suspense, useState } from "react"
import { ClientOnly, useRouter } from "@tanstack/react-router"
import { useSearchParams } from "@/lib/navigation"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { type BookkeepingOwner } from "@/lib/bookkeeping-api"
const AssetsTab = lazy(() => import("./assets-tab").then((module) => ({ default: module.AssetsTab })))
const ClosingsSection = lazy(() => import("./closings-section").then((module) => ({ default: module.ClosingsSection })))
const MonthsTab = lazy(() => import("./months-tab").then((module) => ({ default: module.MonthsTab })))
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
          <TabsList variant="line" className="w-max justify-start gap-4 px-0" aria-label="Buchhaltungsbereiche">
            <TabsTrigger value="journal">Buchungen</TabsTrigger>
            <TabsTrigger value="months">Monate</TabsTrigger>
            <TabsTrigger value="assets">Anlagen</TabsTrigger>
            <TabsTrigger value="closing">Jahresabschluss</TabsTrigger>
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
            <ClosingsSection />
          </Suspense>
        </TabsContent>
      </Tabs>
    </div>
  )
}
