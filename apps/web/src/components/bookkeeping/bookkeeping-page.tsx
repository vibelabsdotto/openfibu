"use client"

import { useEffect, useMemo, useState } from "react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { authClient } from "@/lib/auth-client"
import { bookkeepingError, currentBookkeepingOwner, ownerKey, type BookkeepingOwner } from "@/lib/bookkeeping-api"
import { AssetsTab } from "./assets-tab"
import { JournalTab } from "./journal-tab"
import { PeriodsTab } from "./periods-tab"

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
  if (!matched) return <div className="mx-auto flex w-full max-w-7xl flex-col gap-5 p-4 md:p-8"><h1 className="text-2xl font-semibold tracking-tight">Buchhaltung</h1>{current?.error || (!session.isPending && !user) ? <Alert variant="destructive"><AlertTitle>Sitzung nicht bestätigt</AlertTitle><AlertDescription>{current?.error ?? "Bitte erneut anmelden. Auswahl, Details und Vorschau sind ausgeblendet."}<Button variant="outline" className="w-fit" onClick={() => setRevision((value) => value + 1)}>Sitzung erneut prüfen</Button></AlertDescription></Alert> : <div role="status" aria-label="Sitzung wird geprüft" className="flex flex-col gap-3"><Skeleton className="h-10 w-48" /><Skeleton className="h-48 w-full" /></div>}</div>
  return <BookkeepingContent key={ownerKey(owner)} owner={owner} year={year} />
}
function BookkeepingContent({ owner, year }: { owner: BookkeepingOwner; year: number }) {
  const [tab, setTab] = useState("journal")
  return <div className="mx-auto flex w-full max-w-7xl flex-col gap-6 p-4 md:p-8">
    <header className="flex min-w-0 flex-col gap-2"><h1 id="bookkeeping-title" tabIndex={-1} className="text-2xl font-semibold tracking-tight">Buchhaltung</h1><p className="text-sm text-muted-foreground">Buchungen nachvollziehen, festschreiben und Anlagen verwalten.</p></header>
    <Tabs value={tab} onValueChange={setTab} className="min-w-0 gap-6"><div className="min-w-0 overflow-x-auto border-b pb-1"><TabsList variant="line" className="w-max justify-start gap-4 px-0" aria-label="Buchhaltungsbereiche"><TabsTrigger value="journal">Buchungen</TabsTrigger><TabsTrigger value="assets">Anlagen</TabsTrigger><TabsTrigger value="periods">Perioden</TabsTrigger></TabsList></div><TabsContent value="journal" className="min-w-0"><JournalTab owner={owner} /></TabsContent><TabsContent value="assets" className="min-w-0"><AssetsTab owner={owner} year={year} /></TabsContent><TabsContent value="periods" className="min-w-0"><PeriodsTab /></TabsContent></Tabs>
  </div>
}
