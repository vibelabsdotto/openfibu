import { useState } from "react"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import type { BookkeepingOwner } from "@/lib/bookkeeping-api"
import { useCompanyForm } from "@/lib/company-form"
import { useFilters } from "@/lib/navigation"
import { YearPicker } from "./parts"
import { ReceiptsTab } from "./receipts-tab"
import { ReservesTab } from "./reserves-tab"
import { SphereReportTab } from "./sphere-report-tab"
import { SpheresTab } from "./spheres-tab"

const tabs = ["spheres", "report", "reserves", "donations"] as const
type Tab = (typeof tabs)[number]
/** Route contract: `?tab=report&year=2026`. */
export function NonprofitPage({ owner, canWrite, initialTab, initialYear }: { owner: BookkeepingOwner; canWrite: boolean; initialTab: string | undefined; initialYear: number }) {
  const filters = useFilters()
  const donationsOnly = useCompanyForm(owner.userId)?.donations === true
  const [tab, setTab] = useState<Tab>(tabs.find((value) => value === initialTab) ?? "spheres")
  const [year, setYear] = useState(initialYear)
  const choose = (next: Tab, nextYear = year) => {
    setTab(next)
    setYear(nextYear)
    filters.replace({ tab: next === "spheres" ? null : next, year: String(nextYear) })
  }
  return <div className="mx-auto flex w-full max-w-7xl flex-col gap-6 p-4 md:p-8">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h1 id="bookkeeping-title" tabIndex={-1} className="text-2xl font-semibold tracking-tight outline-none">{donationsOnly ? "Spenden" : "Gemeinnützigkeit"}</h1>
      <YearPicker year={year} onYear={(next) => choose(tab, next)} />
    </header>
    {donationsOnly ? <ReceiptsTab owner={owner} year={year} canWrite={canWrite} /> : <Tabs value={tab} onValueChange={(value) => choose(value as Tab)} className="min-w-0 gap-6">
      <div className="min-w-0 overflow-x-auto border-b pb-1">
        <TabsList variant="line" className="w-max justify-start gap-4 px-0" aria-label="Gemeinnützigkeit">
          <TabsTrigger value="spheres">Bereiche</TabsTrigger>
          <TabsTrigger value="report">Bericht</TabsTrigger>
          <TabsTrigger value="reserves">Rücklagen</TabsTrigger>
          <TabsTrigger value="donations">Spenden</TabsTrigger>
        </TabsList>
      </div>
      <TabsContent value="spheres" className="min-w-0"><SpheresTab key={year} owner={owner} year={year} /></TabsContent>
      <TabsContent value="report" className="min-w-0"><SphereReportTab owner={owner} year={year} onAssign={() => choose("spheres")} /></TabsContent>
      <TabsContent value="reserves" className="min-w-0"><ReservesTab owner={owner} year={year} canWrite={canWrite} onAssign={(open) => choose("spheres", open)} /></TabsContent>
      <TabsContent value="donations" className="min-w-0"><ReceiptsTab owner={owner} year={year} canWrite={canWrite} /></TabsContent>
    </Tabs>}
  </div>
}
