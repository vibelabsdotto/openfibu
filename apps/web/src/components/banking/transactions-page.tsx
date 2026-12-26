import { onDemand, useQuietWork } from "@/lib/on-demand"
import { Suspense } from "react"
import { useResource } from "@/lib/resources"
import {confirmedRead} from "@/lib/session-check"
import {useRouter} from "@tanstack/react-router"

import { usePathname, useSearchParams } from "@/lib/navigation"
import { useEffect, useMemo, useState } from "react"
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Pagination, PaginationContent, PaginationItem } from "@/components/ui/pagination"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { toast } from "@/components/ui/toast"
import { RemovalRecovery } from "@/components/removal/removal-workflow"
import { formatDateTime } from "@/lib/format"
import { RefreshButton } from "@/components/refresh-button"
import { OverlaySuspense } from "@/components/overlay-suspense"
import { BankSyncAccounts, BankSyncButton } from "./bank-sync"
import { BankingRowMenu } from "./banking-row-menu"
const BankingSettings = onDemand(() => import("./banking-settings").then((module) => module.BankingSettings))
import {
  bankingConfigurationMessage, bankingError, bankingRequest, currentBankingOwner,
  type BankingOwner, type BankingStatus, type ImportSummary, type PageResult,
} from "@/lib/banking-api"
import { ImportPreview, formatBankDate, importStatusLabels, type ImportFilters } from "./import-preview"
const TransactionDrawer = onDemand(() => import("./transaction-drawer").then((module) => module.TransactionDrawer))
import { StatementUpload } from "./statement-upload"
import { TransactionsTable } from "./transactions-table"
import { useBankingAccess } from "./use-banking-access"

const historyPageSize = 25
/** Fokusziel nach einem per Link geöffneten Import: das Zeilenmenü des Imports, sonst die Überschrift. */
function linkedImportOpener(id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-import-row="${id}"] button`) ?? document.getElementById("import-history-title")
}
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const emptyFilters: ImportFilters = { query: "", accountId: "all" }

/** What became of a run. A fetch may take over a part and leave the rest to be checked. */
function runLabel({ archived, status, counts }: ImportSummary) {
  if (archived) return "Zurückgenommen"
  if (status === "preview") return (counts.new ?? 0) + (counts.review ?? 0) === 0 ? "Nichts Neues" : counts.imported ? "Rest offen" : "Vorschau offen"
  if (status === "committed" || status === "discarded") return counts.imported ? "Übernommen" : status === "discarded" ? "Verworfen" : "Nichts Neues"
  return "Fehlgeschlagen"
}

function useBankingList<T>(path: string, userId: string, owner: BankingOwner, revision: number) {
  return useResource(["bank",owner,path],revision,true,async signal=>{
    const data = await confirmedRead(bankingRequest<PageResult<T>>(path,{signal}),currentBankingOwner(userId,owner,signal))
    if (!Array.isArray(data.items) || !Number.isInteger(data.total) || data.total < data.items.length) throw new Error("Die Liste konnte nicht vollständig gelesen werden.")
    return data
  },bankingError)
}

function BankingLoading({ label }: { label: string }) {
  return <div role="status" className="flex flex-col gap-3"><span className="sr-only">{label}</span><Skeleton className="h-9 w-64 max-w-full" /><Skeleton className="h-40 w-full" /></div>
}

export function TransactionsPage({ userId, today }: { userId: string; today: string }) {
  const access = useBankingAccess(userId)
  const { userId: ownerUserId, tenantId, sessionId } = access.owner ?? {}
  // A harmless status refresh must not restart a modal's in-flight request.
  const owner = useMemo(() => ownerUserId && tenantId && sessionId
    ? { userId: ownerUserId, tenantId, sessionId }
    : null, [ownerUserId, tenantId, sessionId])
  // Routenvertrag: ?tab=transactions|import|connections, ?filter=open, ?id=<Umsatz-ID> öffnet den Drawer,
  // ?tab=import&import=<Importlauf-ID> öffnet diesen Import und markiert ihn in der Liste.
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const tabParam = params.get("tab")
  const tab = tabParam === "import" || tabParam === "connections" ? tabParam : "transactions"
  const filterParam = params.get("filter") === "open" ? "open" as const : undefined
  const linkedId = params.get("id")
  const importParam = params.get("import")
  const linkedImport = tab === "import" && !!importParam && uuidPattern.test(importParam) ? importParam : null
  function navigate(next: Record<string, string | null>) {
    const query = new URLSearchParams(params.toString())
    for (const [name, value] of Object.entries(next)) { if (value === null) query.delete(name); else query.set(name, value) }
    const text = query.toString()
    void router.navigate({href:text ? `${pathname}?${text}` : pathname,replace:true,resetScroll:false})
  }
  useQuietWork([TransactionDrawer.preload])
  const setTab = (value: string) => navigate({ tab: value === "transactions" ? null : value, id: null, import: null })
  const [selection, setSelection] = useState<{ id: string; opener: HTMLElement; ownerKey: string; intent?: "document" } | null>(null)
  // Ein Link aus dem Drawer auf einen anderen Tab (etwa „Zum Bankabruf“) schließt den Drawer.
  const [shownTab, setShownTab] = useState(tab)
  if (shownTab !== tab) { setShownTab(tab); setSelection(null) }
  const ownerKey = owner ? JSON.stringify([owner.userId, owner.tenantId, owner.sessionId]) : ""
  const [revision, setRevision] = useState(0)
  const [dismissedLink, setDismissedLink] = useState<string | null>(null)
  const linkOpener = typeof document === "undefined" ? null : document.getElementById("transactions-title")
  const validLink = !!linkedId && uuidPattern.test(linkedId) && dismissedLink !== linkedId
  const shown = selection ?? (validLink && owner && linkOpener ? { id: linkedId!, opener: linkOpener, ownerKey, intent: undefined } : null)
  function closeDrawer() {
    if (!selection && linkedId) { setDismissedLink(linkedId); navigate({ id: null }) }
    setSelection(null)
  }
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6 p-4 md:p-8">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 flex-col gap-2">
          <h1 id="transactions-title" tabIndex={-1} className="text-2xl font-semibold tracking-tight outline-none">Umsätze</h1>
          <p className="text-sm text-muted-foreground">Ordne jedem Umsatz einen Beleg zu und verbuche ihn.</p>
        </div>
        <div className="flex w-fit shrink-0 flex-wrap gap-2">
          {owner && access.status?.can_manage && <BankSyncButton key={ownerKey} owner={owner} watch={tab === "import"} />}
        </div>
      </header>
      {owner && !access.invalidated && <RemovalRecovery key={ownerKey} resource="bookings" owner={owner} onRemoved={() => { setSelection(null); setRevision((value) => value + 1) }} finalFocus={() => document.getElementById("transactions-title")} />}
      {owner && !access.invalidated && <RemovalRecovery key={`restore:${ownerKey}`} resource="banking/bookings" owner={owner} onRemoved={() => setRevision((value) => value + 1)} finalFocus={() => document.getElementById("transactions-title")} />}
      {access.invalidated ? (
        <Alert variant="destructive"><AlertTitle>Sitzung oder Unternehmen geändert</AlertTitle><AlertDescription>Bankdaten und Auswahl sind verworfen. Lade die Seite neu und melde dich bei Bedarf erneut an.</AlertDescription></Alert>
      ) : (
        <Tabs value={tab} onValueChange={setTab} className="min-w-0 gap-6">
          <div className="min-w-0 overflow-x-auto border-b pb-1">
            <TabsList variant="line" className="w-max justify-start gap-4 px-0" aria-label="Umsatzbereiche">
              <TabsTrigger value="transactions">Umsätze</TabsTrigger>
              <TabsTrigger value="import">Bankabruf</TabsTrigger>
              <TabsTrigger value="connections">Bankzugänge</TabsTrigger>
            </TabsList>
          </div>
          <TabsContent value="transactions" className="min-w-0">
            {owner ? <TransactionsTable key={`${ownerKey}:${filterParam ?? ""}`} initialAllocation={filterParam} owner={owner} today={today} revision={revision} onOpenDetail={(id, opener, intent) => setSelection({ id, opener, ownerKey, intent })} /> : access.error ? <Alert variant="destructive"><AlertTitle>Sitzung nicht bestätigt</AlertTitle><AlertDescription>{access.error}<Button variant="outline" className="w-fit" onClick={access.refresh}>Erneut prüfen</Button></AlertDescription></Alert> : <BankingLoading label="Sitzung wird geprüft" />}
          </TabsContent>
          <TabsContent value="import" className="min-w-0">
            {access.error ? (
              <Alert variant="destructive"><AlertTitle>Bankzugriff konnte nicht geprüft werden</AlertTitle><AlertDescription><p>{access.error}</p><Button variant="outline" className="w-fit" onClick={access.refresh}>Erneut prüfen</Button></AlertDescription></Alert>
            ) : !access.status ? (
              <BankingLoading label="Bankberechtigung wird geprüft" />
            ) : !access.status.can_manage ? (
              <Alert role="status"><AlertTitle>Bankabruf nur für Inhaber</AlertTitle><AlertDescription>Du kannst die vorhandenen Umsätze lesen. Für einen neuen Abruf wende dich an den Inhaber.</AlertDescription></Alert>
            ) : owner?.userId === userId ? (
              <OwnerTransactions key={`${owner.userId}:${owner.tenantId}:${owner.sessionId}`} userId={userId} owner={owner} status={access.status} linkedImport={linkedImport} onLinkedImportClosed={() => navigate({ import: null })} onImported={() => {setRevision(value=>value+1); void router.navigate({to:"/transactions",replace:true})}} onCommitted={() => setRevision((value) => value + 1)} onOpenTransaction={(id, opener) => setSelection({ id, opener, ownerKey })} />
            ) : (
              <Alert variant="destructive"><AlertTitle>Keine aktive Inhaber-Sitzung</AlertTitle><AlertDescription>Melde dich erneut an, bevor du Bankdaten abrufst.</AlertDescription></Alert>
            )}
          </TabsContent>
          <TabsContent value="connections" className="min-w-0">
            {tab === "connections" && <Suspense fallback={<BankingLoading label="Bankzugänge werden geladen" />}><BankingSettings /></Suspense>}
          </TabsContent>
        </Tabs>
      )}
      {shown && shown.ownerKey === ownerKey && !access.invalidated && owner?.userId === userId && <OverlaySuspense><TransactionDrawer key={`${ownerKey}:${shown.id}`} owner={owner} bankId={shown.id} opener={shown.opener} intent={shown.intent} onChanged={() => setRevision((value) => value + 1)} onClosed={closeDrawer} /></OverlaySuspense>}
    </div>
  )
}

function OwnerTransactions({ userId, owner, status, linkedImport, onLinkedImportClosed, onImported, onCommitted, onOpenTransaction }: { userId: string; owner: BankingOwner; status: BankingStatus; linkedImport: string | null; onLinkedImportClosed: () => void; onImported: () => void; onCommitted: () => void; onOpenTransaction: (id: string, opener: HTMLElement) => void }) {
  const [revision, setRevision] = useState(0)
  const [historyPage, setHistoryPage] = useState(1)
  const [historyArchived, setHistoryArchived] = useState(false)
  const history = useBankingList<ImportSummary>(`/v1/banking/imports?page=${historyPage}&limit=${historyPageSize}${historyArchived ? "&archived=true" : ""}`, userId, owner, revision)
  const [preview, setPreview] = useState<{ id: string; open: boolean; filters: ImportFilters; opener?: HTMLElement } | null>(null)
  // Deep-Link (etwa „Zum Bankabruf“ am Umsatz): öffnet den Import einmal und markiert ihn, solange man auf dem Tab bleibt.
  const [seenImportLink, setSeenImportLink] = useState<string | null>(null)
  const [markedImport, setMarkedImport] = useState<string | null>(null)
  if (linkedImport && linkedImport !== seenImportLink) {
    setSeenImportLink(linkedImport)
    setMarkedImport(linkedImport)
    setPreview({ id: linkedImport, open: true, filters: { ...emptyFilters } })
  }
  const [invalidated, setInvalidated] = useState(false)

  useEffect(() => {
    const invalidate = () => {
      setInvalidated(true)
      setPreview(null)
    }
    window.addEventListener("va-banking-invalidated", invalidate)
    return () => window.removeEventListener("va-banking-invalidated", invalidate)
  }, [])

  if (invalidated) return null
  const historyPages = Math.max(1, Math.ceil((history.data?.total ?? 0) / historyPageSize))

  function openPreview(id: string, opener: HTMLElement) {
    setPreview((previous) => ({ id, open: true, opener, filters: previous?.id === id ? previous.filters : { ...emptyFilters } }))
  }

  return (
    <div className="flex min-w-0 flex-col gap-8">
      {!status.configured && (
        <Alert role="status"><AlertTitle>Bankabruf noch nicht freigeschaltet</AlertTitle><AlertDescription>{bankingConfigurationMessage(status.reason)} Kontoauszüge kannst du trotzdem hochladen.</AlertDescription></Alert>
      )}
      <Card className="min-w-0">
        <CardHeader><CardTitle>Konten</CardTitle><CardDescription>„Umsätze abrufen“ holt alle Konten auf einmal und übernimmt neue Umsätze.</CardDescription></CardHeader>
        <CardContent><BankSyncAccounts owner={owner} /></CardContent>
      </Card>
      <StatementUpload owner={owner} onPreview={(id, opener) => { openPreview(id, opener); setRevision((value) => value + 1) }} />
      <section aria-labelledby="import-history-title" className="flex min-w-0 flex-col gap-4">
        <RemovalRecovery resource="banking/imports" owner={owner} onRemoved={() => { setRevision((value) => value + 1); onCommitted() }} finalFocus={() => document.getElementById("import-history-title")} />
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 id="import-history-title" tabIndex={-1} className="text-lg font-semibold">Importe</h2>
          <div className="flex flex-wrap items-center gap-2">
            <ToggleGroup aria-label="Importbestand" variant="outline" spacing={0} data-horizontal="" value={[historyArchived ? "archive" : "active"]} onValueChange={(value: string[]) => { if (!value[0]) return; setHistoryArchived(value[0] === "archive"); setHistoryPage(1); setRevision((current) => current + 1) }}>
              <ToggleGroupItem value="active" className="text-muted-foreground aria-pressed:text-foreground">Aktiv</ToggleGroupItem>
              <ToggleGroupItem value="archive" className="text-muted-foreground aria-pressed:text-foreground">Zurückgenommen</ToggleGroupItem>
            </ToggleGroup>
            <RefreshButton label="Importe aktualisieren" refreshing={history.refreshing} onClick={() => setRevision((value) => value + 1)} />
          </div>
        </div>
        {history.error ? (
          <Alert variant="destructive"><AlertTitle>Importe nicht geladen</AlertTitle><AlertDescription><p>{history.error}</p><Button variant="outline" className="w-fit" onClick={() => setRevision((value) => value + 1)}>Erneut laden</Button></AlertDescription></Alert>
        ) : history.loading && !history.data ? <BankingLoading label="Importe werden geladen" /> : history.data?.items.length ? (
          <div className="min-w-0 rounded-xl border bg-card" aria-busy={history.refreshing}>
            <Table><TableHeader><TableRow><TableHead>Abruf</TableHead><TableHead>Zeitraum</TableHead><TableHead>Status</TableHead><TableHead>Umsätze</TableHead><TableHead><span className="sr-only">Aktion</span></TableHead></TableRow></TableHeader>
              <TableBody>{history.data.items.map((run) => <TableRow key={run.id} data-import-row={run.id} data-state={run.id === markedImport ? "selected" : undefined} aria-current={run.id === markedImport ? "true" : undefined}>
                <TableCell className="min-w-36 max-w-64 whitespace-normal wrap-anywhere"><span className="block font-medium">{run.connection_name}</span><span className="text-xs text-muted-foreground">{formatDateTime(run.created_at)}</span></TableCell>
                <TableCell>{formatBankDate(run.from)}<span className="block text-muted-foreground">bis {formatBankDate(run.to)}</span></TableCell>
                <TableCell><Badge variant={run.status === "failed" ? "destructive" : run.status === "preview" && !run.archived ? "default" : "secondary"}>{runLabel(run)}</Badge></TableCell>
                <TableCell className="min-w-44 max-w-80 whitespace-normal"><div className="flex flex-wrap gap-1">{Object.entries(importStatusLabels).filter(([value]) => (run.counts[value as keyof typeof run.counts] ?? 0) > 0).map(([value, label]) => <Badge key={value} variant="outline">{label} {run.counts[value as keyof typeof run.counts]}</Badge>)}</div></TableCell>
                <TableCell className="w-12"><BankingRowMenu label={`Import ${run.connection_name} vom ${formatBankDate(run.from)} bis ${formatBankDate(run.to)}`} onOpen={(opener) => openPreview(run.id, opener)} openLabel={run.status === "preview" ? "Offene Umsätze prüfen" : "Details ansehen"} removal={{ resource: "banking/imports", owner, record: run, label: `Bankimport ${run.connection_name}`, description: "Alle noch aktiven Umsätze aus diesem Import werden zurückgenommen, nicht gelöscht. Der tatsächliche Geldfluss bleibt unverändert. Zugeordnete Entwürfe werden vom Umsatz gelöst, nicht gelöscht. Geschützte Verwendungen sperren den ganzen Vorgang. Originaldateien, Importhistorie und andere Importe bleiben erhalten. Die Bank wird nicht kontaktiert.", disabled: history.loading, onRemoved: () => { setRevision((value) => value + 1); onCommitted() }, finalFocus: () => document.getElementById("import-history-title") }} /></TableCell>
              </TableRow>)}</TableBody>
            </Table>
          </div>
        ) : (
          <Empty className="border bg-background"><EmptyHeader><EmptyTitle>{historyPage > 1 ? "Keine Importe auf dieser Seite" : historyArchived ? "Keine zurückgenommenen Importe" : "Noch keine Importe"}</EmptyTitle><EmptyDescription>{historyPage > 1 ? "Die Liste hat sich geändert. Gehe zur ersten Seite zurück." : historyArchived ? "Zurückgenommene Importe erscheinen hier." : "Hier steht jeder Abruf und jeder hochgeladene Auszug."}</EmptyDescription></EmptyHeader>{historyPage > 1 && <Button variant="outline" onClick={() => setHistoryPage(1)}>Erste Seite</Button>}</Empty>
        )}
        {history.data && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground" aria-live="polite">{history.data.total === 1 ? "1 Import" : `${history.data.total} Importe`}, Seite {historyPage} von {historyPages}</p>
            <Pagination className="mx-0 w-auto" aria-label="Seiten der Importhistorie"><PaginationContent>
              <PaginationItem><Button variant="outline" size="icon" aria-label="Vorherige Seite" disabled={history.loading || historyPage <= 1} onClick={() => setHistoryPage((value) => value - 1)}><ChevronLeftIcon /></Button></PaginationItem>
              <PaginationItem><Button variant="outline" size="icon" aria-label="Nächste Seite" disabled={history.loading || historyPage >= historyPages} onClick={() => setHistoryPage((value) => value + 1)}><ChevronRightIcon /></Button></PaginationItem>
            </PaginationContent></Pagination>
          </div>
        )}
      </section>
      {preview?.open && <ImportPreview key={preview.id} userId={userId} owner={owner} importId={preview.id} filters={preview.filters} opener={preview.opener ?? (() => linkedImportOpener(preview.id))} onOpenTransaction={(id) => { onOpenTransaction(id, preview.opener ?? document.getElementById("import-history-title") ?? document.body); setPreview((current) => current ? { ...current, open: false } : null) }} onFiltersChange={(filters) => setPreview((current) => current ? { ...current, filters } : null)} onClose={() => { setPreview((current) => current ? { ...current, open: false } : null); if (linkedImport) onLinkedImportClosed() }} onRestored={() => { setRevision((value) => value + 1); onCommitted() }} onDiscarded={() => setRevision((value) => value + 1)} onCommitted={(_detail, count) => {
   toast.add({ title: count === 1 ? "1 Umsatz übernommen" : `${count} Umsätze übernommen`, description: "Ordne jetzt Belege zu und verbuche die Umsätze.", type: "success", timeout: 5000 })
   setRevision((value) => value + 1)
   onImported()
 }} />}
    </div>
  )
}
