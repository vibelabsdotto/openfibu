import { onDemand, useQuietWork } from "@/lib/on-demand"
import { Suspense } from "react"
import { useResource } from "@/lib/resources"
import {confirmedRead} from "@/lib/session-check"
import {useRouter} from "@tanstack/react-router"

import { usePathname, useSearchParams } from "@/lib/navigation"
import { useEffect, useMemo, useRef, useState } from "react"
import { ChevronLeftIcon, ChevronRightIcon, DownloadIcon, LandmarkIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Pagination, PaginationContent, PaginationItem } from "@/components/ui/pagination"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { toast } from "@/components/ui/toast"
import { RemovalRecovery } from "@/components/removal/removal-workflow"
import { formatDateTime } from "@/lib/format"
import { RefreshButton } from "@/components/refresh-button"
import { OverlaySuspense } from "@/components/overlay-suspense"
import { BankingRowMenu } from "./banking-row-menu"
const BankingSettings = onDemand(() => import("./banking-settings").then((module) => module.BankingSettings))
import {
  bankingConfigurationMessage, bankingError, bankingRequest, currentBankingOwner,
  type BankConnection, type BankingOwner, type BankingStatus, type ImportSummary, type PageResult,
} from "@/lib/banking-api"
const BankingOperationDialog = onDemand(() => import("./banking-operation-dialog").then((module) => module.BankingOperationDialog))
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
const runStatusLabels: Record<ImportSummary["status"], string> = {
  preview: "Vorschau offen", committed: "Übernommen", failed: "Fehlgeschlagen", discarded: "Verworfen",
}

export function bankSyncValidation(connection: BankConnection | undefined, accountIds: string[], from: string, to: string, today: string) {
  if (!connection || connection.status !== "connected") return "Wähle einen verbundenen Bankzugang aus."
  if (!accountIds.length) return "Wähle mindestens ein Konto ausdrücklich aus."
  if (new Set(accountIds).size !== accountIds.length || accountIds.some((id) => !connection.accounts.some((account) => account.id === id && account.can_sync && account.currency === "EUR"))) {
    return "Die Kontenauswahl ist nicht mehr gültig. Wähle abrufbare EUR-Konten dieses Bankzugangs."
  }
  const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
  if (!validDate(from) || !validDate(to)) return "Gib ein gültiges Anfangs- und Enddatum ein."
  if (from > to) return "Das Anfangsdatum darf nicht nach dem Enddatum liegen."
  if (accountIds.length > 50) return "Pro Abruf sind höchstens 50 Konten zulässig."
  if (Date.parse(to) - Date.parse(from) > 366 * 86_400_000) return "Der Zeitraum darf höchstens 366 Tage umfassen."
  if (to > today) return "Das Enddatum darf nicht in der Zukunft liegen."
  return null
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
  const setTab = (value: string) => navigate({ tab: value === "transactions" ? null : value, id: null, import: null,connection:null })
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
          {tab === "transactions" && <Button className="h-auto min-h-8 whitespace-normal" onClick={() => setTab("import")} disabled={!access.status?.can_manage}>
            <DownloadIcon data-icon="inline-start" />Umsätze abrufen
          </Button>}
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
              <OwnerTransactions key={`${owner.userId}:${owner.tenantId}:${owner.sessionId}`} userId={userId} owner={owner} status={access.status} today={today} linkedImport={linkedImport} onLinkedImportClosed={() => navigate({ import: null })} onImported={() => {setRevision(value=>value+1); void router.navigate({to:"/transactions",replace:true})}} onCommitted={() => setRevision((value) => value + 1)} onOpenTransaction={(id, opener) => setSelection({ id, opener, ownerKey })} onOpenConnections={() => setTab("connections")} />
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

function OwnerTransactions({ userId, owner, status, today, linkedImport, onLinkedImportClosed, onImported, onCommitted, onOpenTransaction, onOpenConnections }: { userId: string; owner: BankingOwner; status: BankingStatus; today: string; linkedImport: string | null; onLinkedImportClosed: () => void; onImported: () => void; onCommitted: () => void; onOpenTransaction: (id: string, opener: HTMLElement) => void; onOpenConnections: () => void }) {
  const [revision, setRevision] = useState(0)
  const [connectionPage, setConnectionPage] = useState(1)
  const connections = useBankingList<BankConnection>(`/v1/banking/connections?page=${connectionPage}&limit=50`, userId, owner, revision)
  const [historyPage, setHistoryPage] = useState(1)
  const [historyArchived, setHistoryArchived] = useState(false)
  const history = useBankingList<ImportSummary>(`/v1/banking/imports?page=${historyPage}&limit=${historyPageSize}${historyArchived ? "&archived=true" : ""}`, userId, owner, revision)
  const requested=useSearchParams().get("connection")
  const [choice, setConnectionId] = useState<string | null>(null)
  const [selection, setAccountIds] = useState<string[]|null>(null)
  const [startDate, setFrom] = useState<string|null>(null)
  const [to, setTo] = useState(today)
  const [submitted, setSubmitted] = useState(false)
  const [operation, setOperation] = useState<{ connection: BankConnection; sync: { account_ids: string[]; from: string; to: string } } | null>(null)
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
  const fetchButton = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const invalidate = () => {
      setInvalidated(true)
      setOperation(null)
      setPreview(null)
      setConnectionId(null)
      setAccountIds([])
    }
    window.addEventListener("va-banking-invalidated", invalidate)
    return () => window.removeEventListener("va-banking-invalidated", invalidate)
  }, [])

  if (invalidated) return null
  const connected = connections.data?.items.filter(item=>item.status==="connected")??[]
  const connectionId = choice ?? connected.find(item=>item.id===requested)?.id ?? (connected.length===1 ? connected[0].id : null)
  const connection = connections.data?.items.find((item) => item.id === connectionId)
  const available=connection?.accounts.filter(item=>item.can_sync && item.currency==="EUR")??[]
  const accountIds=selection??(available.length<=50?available.map(item=>item.id):[])
  const last = available.filter(item=>accountIds.includes(item.id)).map(item=>item.last_sync_at?.slice(0,10)??"").sort()[0]
  const defaultFrom = last && Number.isFinite(Date.parse(last)) && last<=today && Date.parse(today)-Date.parse(last)<=363*86400000
    ? new Date(Date.parse(last)-3*86400000).toISOString().slice(0,10)
    : today.slice(0,7)+"-01"
  const from=startDate??defaultFrom
  const options = connections.data?.items.map((item) => ({
    value: item.id,
    label: item.status !== "connected" ? `${item.name} (nicht verbunden)` : item.name,
  })) ?? []
  const validation = bankSyncValidation(connection, accountIds, from, to, today)
  const historyPages = Math.max(1, Math.ceil((history.data?.total ?? 0) / historyPageSize))
  const connectionPages = Math.max(1, Math.ceil((connections.data?.total ?? 0) / 50))

  function openPreview(id: string, opener: HTMLElement) {
    setPreview((previous) => ({ id, open: true, opener, filters: previous?.id === id ? previous.filters : { ...emptyFilters } }))
  }

  function startSync(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSubmitted(true)
    if (validation || !connection || !status.configured || connections.loading || operation) return
    setOperation({ connection, sync: { account_ids: [...accountIds], from, to } })
  }

  // Without a bank connection the statement file is the only way in. The key keeps a chosen file when the card moves.
  const uploadFirst = !status.configured || connections.data?.total === 0
  const statementUpload = <StatementUpload key="statement-upload" owner={owner} onPreview={(id, opener) => { openPreview(id, opener); setRevision((value) => value + 1) }} />

  return (
    <div className="flex min-w-0 flex-col gap-8">
      {uploadFirst && statementUpload}
      {!status.configured && (
        <Alert role="status"><AlertTitle>Bankabruf noch nicht freigeschaltet</AlertTitle><AlertDescription>{bankingConfigurationMessage(status.reason)} Gespeicherte Importe und offene Vorschauen kannst du weiter öffnen.</AlertDescription></Alert>
      )}
      <Card className="min-w-0">
        <CardHeader><CardTitle>Umsätze von der Bank abrufen</CardTitle><CardDescription>Wähle Konten und Zeitraum für die Vorschau.</CardDescription></CardHeader>
        <CardContent>
          {connections.error ? (
            <Alert variant="destructive"><AlertTitle>Bankzugänge nicht verfügbar</AlertTitle><AlertDescription><p>{connections.error}</p><Button variant="outline" className="w-fit" onClick={() => setRevision((value) => value + 1)}>Erneut laden</Button></AlertDescription></Alert>
          ) : connections.loading && !connections.data ? <BankingLoading label="Bankzugänge werden geladen" /> : !connections.data?.items.length ? (
            <Empty><EmptyHeader><EmptyMedia variant="icon"><LandmarkIcon /></EmptyMedia><EmptyTitle>Noch kein Bankzugang</EmptyTitle><EmptyDescription>Verbinde deine Bank, um Umsätze direkt abzurufen.</EmptyDescription></EmptyHeader><Button variant="outline" onClick={onOpenConnections}>Bank verbinden</Button></Empty>
          ) : (
            <form id="bank-sync-form" onSubmit={startSync} noValidate>
              <FieldGroup>
                <Field data-invalid={submitted && !connection}>
                  <FieldLabel htmlFor="sync-connection">Bankzugang</FieldLabel>
                  <Select items={options} value={connectionId} disabled={connections.loading || !!operation} onValueChange={(value) => { setConnectionId(value); setAccountIds(null); setFrom(null); setSubmitted(false) }}>
                    <SelectTrigger id="sync-connection" className="w-full min-w-0 sm:max-w-md" aria-invalid={submitted && !connection}><SelectValue placeholder="Bankzugang auswählen" /></SelectTrigger>
                    <SelectContent><SelectGroup>{connections.data.items.map((item) => <SelectItem key={item.id} value={item.id} disabled={item.status !== "connected"}>{options.find((option) => option.value === item.id)?.label}</SelectItem>)}</SelectGroup></SelectContent>
                  </Select>
                </Field>
                {connection && (
                  <FieldSet>
                    <FieldLegend variant="label">Konten</FieldLegend>
                    {available.length>1 && <div className="flex gap-2"><Button type="button" variant="outline" disabled={available.length>50 || !!operation} onClick={()=>setAccountIds(null)}>Alle</Button><Button type="button" variant="outline" disabled={!!operation} onClick={()=>setAccountIds([])}>Keine</Button></div>}
                    <FieldGroup>
                      {connection.accounts.length ? connection.accounts.map((account) => {
                        const eligible = account.can_sync && account.currency === "EUR"
                        return <Field key={account.id} orientation="horizontal" data-disabled={!eligible}>
                          <Checkbox id={`sync-${account.id}`} checked={accountIds.includes(account.id)} disabled={!eligible || !!operation || connections.loading} onCheckedChange={(checked) => { setAccountIds(checked ? [...accountIds.filter((id) => id !== account.id), account.id] : accountIds.filter((id) => id !== account.id)) }} />
                          <FieldContent className="min-w-0">
                            <FieldLabel htmlFor={`sync-${account.id}`} className="wrap-anywhere">{account.name}</FieldLabel>
                            <FieldDescription className="flex flex-wrap items-center gap-2 wrap-anywhere"><span>{account.iban || "IBAN nicht angegeben"}</span><Badge variant="outline">{account.currency}</Badge>{!eligible && <Badge variant="outline">Nicht abrufbar</Badge>}</FieldDescription>
                          </FieldContent>
                        </Field>
                      }) : <FieldDescription>Noch keine Konten zugeordnet. Prüfe den Bankzugang unter Bankzugänge mit neuer PIN.</FieldDescription>}
                    </FieldGroup>
                  </FieldSet>
                )}
                <FieldGroup className="grid gap-4 sm:grid-cols-2">
                  <Field data-invalid={submitted && !!validation}>
                    <FieldLabel htmlFor="sync-from">Von</FieldLabel>
                    <Input id="sync-from" type="date" value={from} max={to || today} required disabled={!!operation} aria-invalid={submitted && !!validation} aria-describedby={submitted && validation ? "sync-error" : undefined} onChange={(event) => setFrom(event.target.value)} />
                  </Field>
                  <Field data-invalid={submitted && !!validation}>
                    <FieldLabel htmlFor="sync-to">Bis einschließlich</FieldLabel>
                    <Input id="sync-to" type="date" value={to} min={from} max={today} required disabled={!!operation} aria-invalid={submitted && !!validation} aria-describedby={submitted && validation ? "sync-error" : undefined} onChange={(event) => setTo(event.target.value)} />
                  </Field>
                </FieldGroup>
                {submitted && validation && <FieldError id="sync-error">{validation}</FieldError>}
              </FieldGroup>
            </form>
          )}
        </CardContent>
        <CardFooter className="flex flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-muted-foreground">Du siehst zuerst eine Vorschau und wählst dort aus, was übernommen wird.</p>
          <Button ref={fetchButton} type="submit" form="bank-sync-form" className="h-auto min-h-8 w-fit shrink-0 whitespace-normal" disabled={!status.configured || connections.loading || !!connections.error || !connections.data?.items.length || !!operation}>
            <DownloadIcon data-icon="inline-start" />Umsätze abrufen
          </Button>
        </CardFooter>
      </Card>
      {connectionPages > 1 && <div className="flex flex-wrap items-center justify-end gap-2"><span className="text-sm text-muted-foreground">Bankzugänge, Seite {connectionPage} von {connectionPages}</span><Button variant="outline" disabled={connections.loading || connectionPage <= 1} onClick={() => { setConnectionId(null); setAccountIds(null); setFrom(null); setConnectionPage((value) => value - 1) }}>Zurück</Button><Button variant="outline" disabled={connections.loading || connectionPage >= connectionPages} onClick={() => { setConnectionId(null); setAccountIds(null); setFrom(null); setConnectionPage((value) => value + 1) }}>Weiter</Button></div>}
      {!uploadFirst && statementUpload}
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
                <TableCell className="max-w-64 whitespace-normal wrap-anywhere"><span className="block font-medium">{run.connection_name}</span><span className="text-xs text-muted-foreground">{formatDateTime(run.created_at)}</span></TableCell>
                <TableCell>{formatBankDate(run.from)}<span className="block text-muted-foreground">bis {formatBankDate(run.to)}</span></TableCell>
                <TableCell><Badge variant={run.status === "failed" ? "destructive" : run.status === "preview" && !run.archived ? "default" : "secondary"}>{run.archived ? "Zurückgenommen" : run.status === "preview" && (run.counts.new ?? 0) + (run.counts.review ?? 0) === 0 ? "Nichts Neues" : runStatusLabels[run.status]}</Badge></TableCell>
                <TableCell className="min-w-44 max-w-80 whitespace-normal"><div className="flex flex-wrap gap-1">{Object.entries(importStatusLabels).filter(([value]) => (run.counts[value as keyof typeof run.counts] ?? 0) > 0).map(([value, label]) => <Badge key={value} variant="outline">{label} {run.counts[value as keyof typeof run.counts]}</Badge>)}</div></TableCell>
                <TableCell className="w-12"><BankingRowMenu label={`Import ${run.connection_name} vom ${formatBankDate(run.from)} bis ${formatBankDate(run.to)}`} onOpen={(opener) => openPreview(run.id, opener)} openLabel={run.status === "preview" ? "Vorschau prüfen" : "Details ansehen"} removal={{ resource: "banking/imports", owner, record: run, label: `Bankimport ${run.connection_name}`, description: "Alle noch aktiven Umsätze aus diesem Import werden zurückgenommen, nicht gelöscht. Der tatsächliche Geldfluss bleibt unverändert. Zugeordnete Entwürfe werden vom Umsatz gelöst, nicht gelöscht. Geschützte Verwendungen sperren den ganzen Vorgang. Originaldateien, Importhistorie und andere Importe bleiben erhalten. Die Bank wird nicht kontaktiert.", disabled: history.loading, onRemoved: () => { setRevision((value) => value + 1); onCommitted() }, finalFocus: () => document.getElementById("import-history-title") }} /></TableCell>
              </TableRow>)}</TableBody>
            </Table>
          </div>
        ) : (
          <Empty className="border bg-background"><EmptyHeader><EmptyTitle>{historyPage > 1 ? "Keine Importe auf dieser Seite" : historyArchived ? "Keine zurückgenommenen Importe" : "Noch keine Importe"}</EmptyTitle><EmptyDescription>{historyPage > 1 ? "Die Liste hat sich geändert. Gehe zur ersten Seite zurück." : historyArchived ? "Zurückgenommene Importe erscheinen hier." : "Nach dem ersten Abruf oder Auszug siehst du hier die Vorschau und wählst aus, was übernommen wird."}</EmptyDescription></EmptyHeader>{historyPage > 1 && <Button variant="outline" onClick={() => setHistoryPage(1)}>Erste Seite</Button>}</Empty>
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
      {operation && status.configured && <OverlaySuspense><BankingOperationDialog key={`sync:${operation.connection.id}`} userId={userId} owner={owner} connection={operation.connection} action="sync" sync={operation.sync} onClose={() => { setOperation(null); fetchButton.current?.focus() }} onSuccess={(result) => {
        setOperation(null)
        setRevision((value) => value + 1)
        if (result.empty) toast.add({ title: "Keine Umsätze im gewählten Zeitraum", description: "Der Abruf hat geklappt, es gibt nichts zu übernehmen.", type: "info", timeout: 5000 })
        if (result.importDetail && fetchButton.current) openPreview(result.importDetail.id, fetchButton.current)
      }} /></OverlaySuspense>}
      {preview?.open && <ImportPreview key={preview.id} userId={userId} owner={owner} importId={preview.id} filters={preview.filters} opener={preview.opener ?? (() => linkedImportOpener(preview.id))} onOpenTransaction={(id) => { onOpenTransaction(id, preview.opener ?? document.getElementById("import-history-title") ?? document.body); setPreview((current) => current ? { ...current, open: false } : null) }} onFiltersChange={(filters) => setPreview((current) => current ? { ...current, filters } : null)} onClose={() => { setPreview((current) => current ? { ...current, open: false } : null); if (linkedImport) onLinkedImportClosed() }} onRestored={() => { setRevision((value) => value + 1); onCommitted() }} onDiscarded={() => setRevision((value) => value + 1)} onCommitted={(_detail, count) => {
   toast.add({ title: count === 1 ? "1 Umsatz übernommen" : `${count} Umsätze übernommen`, description: "Ordne jetzt Belege zu und verbuche die Umsätze.", type: "success", timeout: 5000 })
   setRevision((value) => value + 1)
   onImported()
 }} />}
    </div>
  )
}
