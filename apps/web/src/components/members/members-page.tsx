import { useState } from "react"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import type { BookkeepingOwner } from "@/lib/bookkeeping-api"
import { useCompanyForm } from "@/lib/company-form"
import { useFilters } from "@/lib/navigation"
import { FeesTab } from "./fees-tab"
import { MembersTab } from "./members-tab"
import { PlansTab } from "./plans-tab"

/** Route contract: `?tab=fees` or `?tab=plans`. */
export function MembersPage({ owner, canWrite, today, initialTab }: { owner: BookkeepingOwner; canWrite: boolean; today: string; initialTab: string | undefined }) {
  const filters = useFilters()
  const company = useCompanyForm(owner.userId)
  const housing = company?.memberRole?.role === "unit_owner"
  const [tab, setTab] = useState(initialTab === "fees" || initialTab === "plans" ? initialTab : "members")
  const shown = tab === "plans" && !housing ? "members" : tab
  const label = company?.memberRole?.label_plural ?? "Mitglieder"
  return <div className="mx-auto flex w-full max-w-7xl flex-col gap-6 p-4 md:p-8">
    <h1 id="bookkeeping-title" tabIndex={-1} className="text-2xl font-semibold tracking-tight outline-none">{label}</h1>
    <Tabs value={shown} onValueChange={(value) => { setTab(value as string); filters.replace({ tab: value === "members" ? null : value as string }) }} className="min-w-0 gap-6">
      <div className="min-w-0 overflow-x-auto border-b pb-1">
        <TabsList variant="line" className="w-max justify-start gap-4 px-0" aria-label={label}>
          <TabsTrigger value="members">{label}</TabsTrigger>
          {housing && <TabsTrigger value="plans">Pläne</TabsTrigger>}
          <TabsTrigger value="fees">{housing ? "Hausgeld" : "Beiträge"}</TabsTrigger>
        </TabsList>
      </div>
      <TabsContent value="members" className="min-w-0"><MembersTab owner={owner} canWrite={canWrite} /></TabsContent>
      {housing && <TabsContent value="plans" className="min-w-0"><PlansTab owner={owner} canWrite={canWrite} today={today} /></TabsContent>}
      <TabsContent value="fees" className="min-w-0"><FeesTab owner={owner} canWrite={canWrite} today={today} /></TabsContent>
    </Tabs>
  </div>
}
