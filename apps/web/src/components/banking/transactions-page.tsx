"use client"

import Link from "next/link"
import { cn } from "cn"
import { useEffect, useMemo, useRef, useState } from "react"
import { ChevronLeftIcon, ChevronRightIcon, DownloadIcon, LandmarkIcon, RefreshCwIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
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
import { toast } from "@/components/ui/toast"
import { RemovalAction, RemovalRecovery } from "@/components/removal/removal-workflow"
import {
  bankingConfigurationMessage, bankingError, bankingRequest, currentBankingOwner,
  type BankConnection, type BankingOwner, type BankingStatus, type ImportSummary, type PageResult,
} from "@/lib/banking-api"
import { BankingOperationDialog } from "./banking-operation-dialog"
import { ImportPreview, formatBankDate, importStatusLabels, type ImportFilters } from "./import-preview"
import { TransactionDrawer } from "./transaction-drawer"
import { TransactionsTable } from "./transactions-table"
import { useBankingAccess } from "./use-banking-access"

const historyPageSize = 25
const emptyFilters: ImportFilters = { query: "", status: "all", accountId: "all" }
const runStatusLabels: Record<ImportSummary["status"], string> = {
  preview: "Vorschau", committed: "Erfasst", failed: "Fehlgeschlagen",
}

export function bankSyncValidation(connection: BankConnection | undefined, accountIds: string[], from: string, to: string, today: string) {
  if (!connection || connection.status !== "connected") return "Wähle eine verbundene Bankverbindung aus."
  if (!accountIds.length) return "Wähle mindestens ein Konto ausdrücklich aus."
  if (new Set(accountIds).size !== accountIds.length || accountIds.some((id) => !connection.accounts.some((account) => account.id === id && account.can_sync && account.currency === "EUR"))) {
    return "Die Kontenauswahl ist nicht mehr gültig. Wähle abrufbare EUR-Konten dieser Verbindung."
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
  const [result, setResult] = useState<{ path: string; revision: number; data: PageResult<T> | null; error: string | null } | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    const invalidate = () => { controller.abort(); setResult(null) }
    window.addEventListener("va-banking-invalidated", invalidate)
    async function load() {
      try {
        await currentBankingOwner(userId, owner, controller.signal)
        controller.signal.throwIfAborted()
        const data = await bankingRequest<PageResult<T>>(path, { signal: controller.signal })
        controller.signal.throwIfAborted()
        await currentBankingOwner(userId, owner, controller.signal)
        controller.signal.throwIfAborted()
        if (!Array.isArray(data.items) || !Number.isInteger(data.total) || data.total < data.items.length) throw new Error("Die Liste konnte nicht vollständig gelesen werden.")
        setResult({ path, revision, data, error: null })
      } catch (cause) {
        if (!controller.signal.aborted) setResult({ path, revision, data: null, error: bankingError(cause) })
      }
    }
    void load()
    return () => { controller.abort(); window.removeEventListener("va-banking-invalidated", invalidate) }
  }, [path, userId, owner, revision])
  return {
    data: result?.path === path ? result.data : null,
    error: result?.path === path && result.revision === revision ? result.error : null,
    loading: result?.path !== path || result?.revision !== revision,
  }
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
  const [tab, setTab] = useState("transactions")
  const [selection, setSelection] = useState<{ id: string; opener: HTMLElement; ownerKey: string } | null>(null)
  const ownerKey = owner ? JSON.stringify([owner.userId, owner.tenantId, owner.sessionId]) : ""
  const [revision, setRevision] = useState(0)
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6 p-4 md:p-8">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 flex-col gap-2">
          <h1 id="transactions-title" tabIndex={-1} className="text-2xl font-semibold tracking-tight">Umsätze</h1>
          <p className="text-sm text-muted-foreground">Kontobewegungen prüfen, Belege zuordnen und verbuchen.</p>
        </div>
        <div className="flex w-fit shrink-0 flex-wrap gap-2">
          <Button className="h-auto min-h-8 whitespace-normal" onClick={() => setTab("import")} disabled={!access.status?.can_manage}>
            <DownloadIcon data-icon="inline-start" />Umsätze abrufen
          </Button>
          <Link href="/settings" className={cn(buttonVariants({ variant: "outline" }), "h-auto min-h-8 w-fit shrink-0 whitespace-normal")}>Bankverbindungen verwalten</Link>
        </div>
      </header>
      {owner && !access.invalidated && <RemovalRecovery key={ownerKey} resource="bookings" owner={owner} onRemoved={() => { setSelection(null); setRevision((value) => value + 1) }} finalFocus={() => document.getElementById("transactions-title")} />}
      {owner && !access.invalidated && <RemovalRecovery key={`restore:${ownerKey}`} resource="banking/bookings" owner={owner} onRemoved={() => setRevision((value) => value + 1)} finalFocus={() => document.getElementById("transactions-title")} />}
      {access.invalidated ? (
        <Alert variant="destructive"><AlertTitle>Sitzung oder Mandant geändert</AlertTitle><AlertDescription>Bankdaten und laufende Auswahl wurden verworfen. Melde dich bei Bedarf erneut an und lade die Seite neu.</AlertDescription></Alert>
      ) : (
        <Tabs value={tab} onValueChange={setTab} className="min-w-0 gap-6">
          <div className="min-w-0 overflow-x-auto border-b pb-1">
            <TabsList variant="line" className="w-max justify-start gap-4 px-0" aria-label="Umsatzbereiche">
              <TabsTrigger value="transactions">Kontobewegungen</TabsTrigger>
              <TabsTrigger value="import">Importhistorie</TabsTrigger>
            </TabsList>
          </div>
          <TabsContent value="transactions" className="min-w-0">
            {owner ? <TransactionsTable key={ownerKey} owner={owner} today={today} revision={revision} onOpenDetail={(id, opener) => setSelection({ id, opener, ownerKey })} /> : access.error ? <Alert variant="destructive"><AlertTitle>Sitzung nicht bestätigt</AlertTitle><AlertDescription>{access.error}<Button variant="outline" className="w-fit" onClick={access.refresh}>Erneut prüfen</Button></AlertDescription></Alert> : <BankingLoading label="Sitzung wird geprüft" />}
          </TabsContent>
          <TabsContent value="import" className="min-w-0">
            {access.error ? (
              <Alert variant="destructive"><AlertTitle>Bankzugriff konnte nicht geprüft werden</AlertTitle><AlertDescription><p>{access.error}</p><Button variant="outline" className="w-fit" onClick={access.refresh}>Erneut prüfen</Button></AlertDescription></Alert>
            ) : !access.status ? (
              <BankingLoading label="Bankberechtigung wird geprüft" />
            ) : !access.status.can_manage ? (
              <Alert><AlertTitle>Bankimport nur für Eigentümer</AlertTitle><AlertDescription>Als Mitglied kannst du vorhandene Kontobewegungen im Rahmen deiner Mandantenrechte lesen. Bankverbindungen, Abrufe und die Importhistorie sind ausschließlich Eigentümern mit aktiver Web-Sitzung zugänglich. Bitte wende dich für einen Import an einen Eigentümer.</AlertDescription></Alert>
            ) : owner?.userId === userId ? (
              <OwnerTransactions key={`${owner.userId}:${owner.tenantId}:${owner.sessionId}`} userId={userId} owner={owner} status={access.status} today={today} onCommitted={() => setRevision((value) => value + 1)} onOpenTransaction={(id, opener) => setSelection({ id, opener, ownerKey })} />
            ) : (
              <Alert variant="destructive"><AlertTitle>Keine aktive Eigentümer-Sitzung</AlertTitle><AlertDescription>Bitte melde dich erneut an, bevor du Bankdaten abrufst.</AlertDescription></Alert>
            )}
          </TabsContent>
        </Tabs>
      )}
      {selection && selection.ownerKey === ownerKey && !access.invalidated && owner?.userId === userId && <TransactionDrawer key={`${ownerKey}:${selection.id}`} owner={owner} bankId={selection.id} opener={selection.opener} onChanged={() => setRevision((value) => value + 1)} onClosed={() => setSelection(null)} />}
    </div>
  )
}

function OwnerTransactions({ userId, owner, status, today, onCommitted, onOpenTransaction }: { userId: string; owner: BankingOwner; status: BankingStatus; today: string; onCommitted: () => void; onOpenTransaction: (id: string, opener: HTMLElement) => void }) {
  const [revision, setRevision] = useState(0)
  const [connectionPage, setConnectionPage] = useState(1)
  const connections = useBankingList<BankConnection>(`/v1/banking/connections?page=${connectionPage}&limit=50`, userId, owner, revision)
  const [historyPage, setHistoryPage] = useState(1)
  const [historyArchived, setHistoryArchived] = useState(false)
  const history = useBankingList<ImportSummary>(`/v1/banking/imports?page=${historyPage}&limit=${historyPageSize}${historyArchived ? "&archived=true" : ""}`, userId, owner, revision)
  const [connectionId, setConnectionId] = useState<string | null>(null)
  const [accountIds, setAccountIds] = useState<string[]>([])
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`)
  const [to, setTo] = useState(today)
  const [submitted, setSubmitted] = useState(false)
  const [operation, setOperation] = useState<{ connection: BankConnection; sync: { account_ids: string[]; from: string; to: string } } | null>(null)
  const [preview, setPreview] = useState<{ id: string; open: boolean; filters: ImportFilters; opener: HTMLElement } | null>(null)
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
  const connection = connections.data?.items.find((item) => item.id === connectionId)
  const options = connections.data?.items.map((item) => ({
    value: item.id,
    label: `${item.name}${item.status !== "connected" ? " · nicht verbunden" : ""}`,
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

  return (
    <>
      {!status.configured && (
        <Alert><AlertTitle>Bankabruf noch nicht freigeschaltet</AlertTitle><AlertDescription>{bankingConfigurationMessage(status.reason)} Neue Bankabrufe sind gesperrt. Gespeicherte Importläufe können weiterhin gelesen und offene Vorschauen geprüft werden. Die Konfiguration ist kein Nachweis einer erfolgreichen Live-Bankverbindung.</AlertDescription></Alert>
      )}
      <Card className="min-w-0">
        <CardHeader><CardTitle>Umsätze von der Bank abrufen</CardTitle><CardDescription>Wähle Verbindung, eigene Konten und Zeitraum. PIN und Freigabe werden erst im nächsten Dialog abgefragt und nicht im Browser gespeichert.</CardDescription></CardHeader>
        <CardContent>
          {connections.error ? (
            <Alert variant="destructive"><AlertTitle>Verbindungen nicht verfügbar</AlertTitle><AlertDescription><p>{connections.error}</p><Button variant="outline" className="w-fit" onClick={() => setRevision((value) => value + 1)}>Erneut laden</Button></AlertDescription></Alert>
          ) : connections.loading && !connections.data ? <BankingLoading label="Bankverbindungen werden geladen" /> : !connections.data?.items.length ? (
            <Empty><EmptyHeader><EmptyMedia variant="icon"><LandmarkIcon /></EmptyMedia><EmptyTitle>Keine Bankverbindung vorhanden</EmptyTitle><EmptyDescription>Richte unter Einstellungen eine Bankverbindung ein und ordne die Bankkonten zu. Vorhandene Importläufe bleiben unten erreichbar.</EmptyDescription></EmptyHeader></Empty>
          ) : (
            <form id="bank-sync-form" onSubmit={startSync} noValidate>
              <FieldGroup>
                <Field data-invalid={submitted && !connection}>
                  <FieldLabel htmlFor="sync-connection">Bankverbindung</FieldLabel>
                  <Select items={options} value={connectionId} disabled={connections.loading || !!operation} onValueChange={(value) => { setConnectionId(value); setAccountIds([]); setSubmitted(false) }}>
                    <SelectTrigger id="sync-connection" className="w-full min-w-0 sm:max-w-md" aria-invalid={submitted && !connection}><SelectValue placeholder="Verbindung ausdrücklich auswählen" /></SelectTrigger>
                    <SelectContent><SelectGroup>{connections.data.items.map((item) => <SelectItem key={item.id} value={item.id} disabled={item.status !== "connected"}>{options.find((option) => option.value === item.id)?.label}</SelectItem>)}</SelectGroup></SelectContent>
                  </Select>
                  <FieldDescription>Es wird keine Verbindung und kein Konto automatisch ausgewählt.</FieldDescription>
                </Field>
                {connection && (
                  <FieldSet>
                    <FieldLegend>Eigene Konten für diesen Abruf</FieldLegend>
                    <FieldDescription>Nur zugeordnete, abrufbare EUR-Konten. Nicht unterstützte Konten bleiben sichtbar.</FieldDescription>
                    <FieldGroup>
                      {connection.accounts.length ? connection.accounts.map((account) => {
                        const eligible = account.can_sync && account.currency === "EUR"
                        return <Field key={account.id} orientation="horizontal" data-disabled={!eligible}>
                          <Checkbox id={`sync-${account.id}`} checked={accountIds.includes(account.id)} disabled={!eligible || !!operation || connections.loading} onCheckedChange={(checked) => { setAccountIds((ids) => checked ? [...ids.filter((id) => id !== account.id), account.id] : ids.filter((id) => id !== account.id)) }} />
                          <FieldContent className="min-w-0">
                            <FieldLabel htmlFor={`sync-${account.id}`} className="wrap-anywhere">{account.name}</FieldLabel>
                            <FieldDescription className="wrap-anywhere">{account.iban || "IBAN nicht angegeben"} · {account.currency}{!eligible && " · Nicht abrufbar"}</FieldDescription>
                          </FieldContent>
                        </Field>
                      }) : <FieldDescription>Keine Konten zugeordnet. Bitte die Verbindung unter Einstellungen erneut verbinden.</FieldDescription>}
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
          <p className="text-sm text-muted-foreground">Nur manueller Lesezugriff. Erst die bestätigte Auswahl in der Vorschau erfasst Bankbewegungen, noch ohne Journalbuchung.</p>
          <Button ref={fetchButton} type="submit" form="bank-sync-form" className="h-auto w-fit shrink-0 whitespace-normal" disabled={!status.configured || connections.loading || !!connections.error || !connections.data?.items.length || !!operation}>
            <DownloadIcon data-icon="inline-start" />Umsätze abrufen
          </Button>
        </CardFooter>
      </Card>
      {connectionPages > 1 && <div className="flex flex-wrap items-center justify-end gap-2"><span className="text-sm text-muted-foreground">Verbindungen · Seite {connectionPage} von {connectionPages}</span><Button variant="outline" disabled={connections.loading || connectionPage <= 1} onClick={() => { setConnectionId(null); setAccountIds([]); setConnectionPage((value) => value - 1) }}>Zurück</Button><Button variant="outline" disabled={connections.loading || connectionPage >= connectionPages} onClick={() => { setConnectionId(null); setAccountIds([]); setConnectionPage((value) => value + 1) }}>Weiter</Button></div>}
      <section aria-labelledby="import-history-title" className="flex min-w-0 flex-col gap-4">
        <RemovalRecovery resource="banking/imports" owner={owner} onRemoved={() => { setRevision((value) => value + 1); onCommitted() }} finalFocus={() => document.getElementById("import-history-title")} />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-col gap-1"><h2 id="import-history-title" tabIndex={-1} className="text-lg font-semibold">Importhistorie</h2><p className="text-sm text-muted-foreground">Gespeicherte Vorschauen und abgeschlossene Läufe. Das Öffnen löst keinen Bankkontakt aus.</p></div>
          <Select value={historyArchived ? "archive" : "active"} items={[{ value: "active", label: "Aktive Importläufe" }, { value: "archive", label: "Archiv / zurückgezogen" }]} onValueChange={(value) => { setHistoryArchived(value === "archive"); setHistoryPage(1); setRevision((current) => current + 1) }}><SelectTrigger aria-label="Importarchiv"><SelectValue /></SelectTrigger><SelectContent><SelectGroup><SelectItem value="active">Aktive Importläufe</SelectItem><SelectItem value="archive">Archiv / zurückgezogen</SelectItem></SelectGroup></SelectContent></Select>
          <Button variant="outline" disabled={history.loading} onClick={() => setRevision((value) => value + 1)}><RefreshCwIcon data-icon="inline-start" />Aktualisieren</Button>
        </div>
        {history.error ? (
          <Alert variant="destructive"><AlertTitle>Importhistorie nicht verfügbar</AlertTitle><AlertDescription><p>{history.error}</p><Button variant="outline" className="w-fit" onClick={() => setRevision((value) => value + 1)}>Erneut laden</Button></AlertDescription></Alert>
        ) : history.loading && !history.data ? <BankingLoading label="Importhistorie wird geladen" /> : history.data?.items.length ? (
          <div className="min-w-0 rounded-xl border bg-card" aria-busy={history.loading}>
            <Table><TableHeader><TableRow><TableHead>Verbindung / Abruf</TableHead><TableHead>Zeitraum</TableHead><TableHead>Importstatus</TableHead><TableHead>Umsätze</TableHead><TableHead><span className="sr-only">Aktion</span></TableHead></TableRow></TableHeader>
              <TableBody>{history.data.items.map((run) => <TableRow key={run.id}>
                <TableCell className="max-w-64 whitespace-normal wrap-anywhere"><span className="block font-medium">{run.connection_name}</span><span className="text-xs text-muted-foreground">{new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Berlin" }).format(new Date(run.created_at))}</span></TableCell>
                <TableCell>{formatBankDate(run.from)}<span className="block text-muted-foreground">bis {formatBankDate(run.to)}</span></TableCell>
                <TableCell><Badge variant={run.status === "failed" ? "destructive" : "secondary"}>{run.archived ? "Zurückgezogen / archiviert" : runStatusLabels[run.status]}</Badge></TableCell>
                <TableCell className="min-w-52 max-w-80 whitespace-normal"><div className="flex flex-wrap gap-1">{Object.entries(importStatusLabels).map(([value, label]) => <Badge key={value} variant="outline">{label}: {run.counts[value as keyof typeof run.counts]}</Badge>)}</div></TableCell>
                <TableCell className="min-w-64 max-w-80 whitespace-normal"><div className="flex flex-col items-start gap-2"><Button variant="outline" size="sm" onClick={(event) => openPreview(run.id, event.currentTarget)} aria-label={`Import ${run.connection_name} vom ${formatBankDate(run.from)} bis ${formatBankDate(run.to)} öffnen`}>{run.status === "preview" ? "Vorschau prüfen" : "Details ansehen"}</Button>{!run.archived && <RemovalAction resource="banking/imports" owner={owner} record={run} label={`Bankimport ${run.connection_name}`} description="Alle noch aktiven, von diesem Import angelegten Kontobewegungen werden zurückgezogen. Ungebuchte Entwürfe werden davon gelöst, nicht gelöscht. Geschützte Verwendungen sperren den gesamten Auftrag. Originaldateien, Importhistorie und fremde Importläufe bleiben erhalten und im Archiv zugänglich. Es erfolgt kein neuer Bankkontakt." onRemoved={() => { setRevision((value) => value + 1); onCommitted(); toast.add({ title: "Bankimport zurückgezogen", type: "success", timeout: 5000 }) }} finalFocus={() => document.getElementById("import-history-title")} />}</div></TableCell>
              </TableRow>)}</TableBody>
            </Table>
          </div>
        ) : (
          <Empty className="border"><EmptyHeader><EmptyTitle>{historyPage > 1 ? "Keine Importläufe auf dieser Seite" : "Noch keine Importläufe"}</EmptyTitle><EmptyDescription>{historyPage > 1 ? "Die Historie hat sich geändert. Gehe zur ersten Seite zurück." : "Rufe gebuchte Umsätze von einer verbundenen Bank ab. Anschließend entscheidest du in der Vorschau, welche Zeilen übernommen werden."}</EmptyDescription></EmptyHeader>{historyPage > 1 && <Button variant="outline" onClick={() => setHistoryPage(1)}>Erste Seite</Button>}</Empty>
        )}
        {history.data && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground" aria-live="polite">{history.data.total} Importläufe insgesamt · Seite {historyPage} von {historyPages}</p>
            <Pagination className="mx-0 w-auto" aria-label="Seiten der Importhistorie"><PaginationContent>
              <PaginationItem><Button variant="outline" size="icon" aria-label="Vorherige Seite" disabled={history.loading || historyPage <= 1} onClick={() => setHistoryPage((value) => value - 1)}><ChevronLeftIcon /></Button></PaginationItem>
              <PaginationItem><Button variant="outline" size="icon" aria-label="Nächste Seite" disabled={history.loading || historyPage >= historyPages} onClick={() => setHistoryPage((value) => value + 1)}><ChevronRightIcon /></Button></PaginationItem>
            </PaginationContent></Pagination>
          </div>
        )}
      </section>
      {operation && status.configured && <BankingOperationDialog key={`sync:${operation.connection.id}`} userId={userId} owner={owner} connection={operation.connection} action="sync" sync={operation.sync} onClose={() => { setOperation(null); fetchButton.current?.focus() }} onSuccess={(result) => {
        setOperation(null)
        setRevision((value) => value + 1)
        if (result.empty) toast.add({ title: "Keine Umsätze im gewählten Zeitraum", description: "Der Abruf war erfolgreich. Es wurde kein Importlauf angelegt.", type: "info", timeout: 5000 })
        if (result.importDetail && fetchButton.current) openPreview(result.importDetail.id, fetchButton.current)
      }} />}
      {preview?.open && <ImportPreview key={preview.id} userId={userId} owner={owner} importId={preview.id} filters={preview.filters} opener={preview.opener} onOpenTransaction={(id) => { onOpenTransaction(id, preview.opener); setPreview((current) => current ? { ...current, open: false } : null) }} onFiltersChange={(filters) => setPreview((current) => current ? { ...current, filters } : null)} onClose={() => setPreview((current) => current ? { ...current, open: false } : null)} onRestored={() => { setRevision((value) => value + 1); onCommitted() }} onCommitted={(_detail, count) => {
   toast.add({ title: `${count} Kontobewegungen erfasst`, description: "Gespeicherten Import geprüft. Der Import hat keine Beträge zugeordnet, nichts ins Journal gebucht und keine Rechnung als bezahlt markiert.", type: "success", timeout: 5000 })
   setRevision((value) => value + 1)
   onCommitted()
 }} />}
    </>
  )
}
