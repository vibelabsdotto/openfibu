import { lazy } from "react"
import { useRouter } from "@tanstack/react-router"

import { useEffect, useMemo, useState } from "react"
import { useSearchParams } from "@/lib/navigation"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { authClient } from "@/lib/auth-client"
import { bookkeepingError, currentBookkeepingOwner, ownerKey, type BookkeepingOwner } from "@/lib/bookkeeping-api"
const AssetsTab = lazy(() => import("./assets-tab").then(module => ({default: module.AssetsTab})))
const ClosingsSection = lazy(() => import("./closings-section").then(module => ({default: module.ClosingsSection})))
const MonthsTab = lazy(() => import("./months-tab").then(module => ({default: module.MonthsTab})))
import { JournalTab } from "./journal-tab"

export function BookkeepingPage({ userId, year }: { userId: string; year: number }) {
  const session = authClient.useSession()
  const user = session.data?.user as { id?: string; tenantId?: string } | undefined
  const sessionId = session.data?.session?.id
  const [revision, setRevision] = useState(0)
  const token = useMemo(() => ({ user: user?.id, tenant: user?.tenantId, sessionId, userId, revision }), [user?.id, user?.tenantId, sessionId, userId, revision])
  const [result, setResult] = useState<{ token: object; owner: BookkeepingOwner | null; error: string | null } | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])
    void currentBookkeepingOwner(userId, undefined, signal).then((owner) => {
      if (!controller.signal.aborted) setResult({ token, owner, error: null })
    }).catch((error) => { if (!controller.signal.aborted) setResult({ token, owner: null, error: bookkeepingError(error) }) })
    return () => controller.abort()
  }, [userId, token])
  const current = result?.token === token ? result : null
  const owner = current?.owner
  const matched = owner && user?.id === owner.userId && user.tenantId === owner.tenantId && sessionId === owner.sessionId
  if (!matched) return <div className="mx-auto flex w-full max-w-7xl flex-col gap-5 p-4 md:p-8"><h1 className="text-2xl font-semibold tracking-tight">Buchhaltung</h1>{current?.error || (!session.isPending && !user) ? <Alert variant="destructive"><AlertTitle>Sitzung nicht bestätigt</AlertTitle><AlertDescription>{current?.error ?? "Bitte melde dich erneut an. Bis dahin bleiben Buchungen ausgeblendet."}<Button variant="outline" className="w-fit" onClick={() => setRevision((value) => value + 1)}>Sitzung erneut prüfen</Button></AlertDescription></Alert> : <div role="status" aria-label="Sitzung wird geprüft" className="flex flex-col gap-3"><Skeleton className="h-10 w-48" /><Skeleton className="h-48 w-full" /></div>}</div>
  return <BookkeepingContent key={ownerKey(owner)} owner={owner} year={year} />
}
const tabs = ["journal", "months", "assets", "closing"] as const
type Tab = typeof tabs[number]
/** Route contract: `?tab=months&month=YYYY-MM`, `?tab=closing`, `?booking=<id>` opens a journal entry. */
function BookkeepingContent({ owner, year }: { owner: BookkeepingOwner; year: number }) {
  const router = useRouter()
  const params = useSearchParams()
  const requested = params.get("tab")
  const month = params.get("month")
  const tab: Tab = tabs.find((value) => value === requested) ?? (month ? "months" : "journal")
  // Rendered only after the client-side owner check, so reading the URL cannot cause a hydration mismatch.
  const [initialBooking] = useState(() => { const id = params.get("booking"); return id && id.length <= 100 ? id : null })
  function navigate(next: Record<string, string | null>) {
    const url = new URL(window.location.href)
    for (const [key, value] of Object.entries(next)) { if (value) url.searchParams.set(key, value); else url.searchParams.delete(key) }
    void router.navigate({href:url.pathname+url.search, replace:true, resetScroll:false})
  }
  return <div className="mx-auto flex w-full max-w-7xl flex-col gap-6 p-4 md:p-8">
    <h1 id="bookkeeping-title" tabIndex={-1} className="text-2xl font-semibold tracking-tight outline-none">Buchhaltung</h1>
    <Tabs value={tab} onValueChange={(value) => navigate({ tab: value === "journal" ? null : String(value), month: null, booking: null })} className="min-w-0 gap-6"><div className="min-w-0 overflow-x-auto border-b pb-1"><TabsList variant="line" className="w-max justify-start gap-4 px-0" aria-label="Buchhaltungsbereiche"><TabsTrigger value="journal">Buchungen</TabsTrigger><TabsTrigger value="months">Monate</TabsTrigger><TabsTrigger value="assets">Anlagen</TabsTrigger><TabsTrigger value="closing">Jahresabschluss</TabsTrigger></TabsList></div>
      <TabsContent value="journal" className="min-w-0"><JournalTab owner={owner} initialBooking={tab === "journal" ? initialBooking : null} /></TabsContent>
      <TabsContent value="months" className="min-w-0"><MonthsTab owner={owner} month={tab === "months" ? month : null} onMonth={(period) => navigate({ tab: "months", month: period })} /></TabsContent>
      <TabsContent value="assets" className="min-w-0"><AssetsTab owner={owner} year={year} /></TabsContent>
      <TabsContent value="closing" className="min-w-0"><ClosingsSection /></TabsContent>
    </Tabs>
  </div>
}
