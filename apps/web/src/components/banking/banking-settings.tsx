"use client"

import Link from "next/link"
import { cn } from "cn"
import { useEffect, useMemo, useRef, useState } from "react"
import { LandmarkIcon, PlusIcon, RefreshCwIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { toast } from "@/components/ui/toast"
import { bankingConfigurationMessage, bankingError, bankingInvalidationEvent, bankingRequest, currentBankingOwner, endpointHost, loadBankConnections, type BankConnection, type BankingOwner, type BankingStatus } from "@/lib/banking-api"
import { BankingOperationDialog } from "./banking-operation-dialog"
import { NewBankConnection } from "./new-bank-connection"
import { useBankingAccess } from "./use-banking-access"
import { BankingRowMenu } from "./banking-row-menu"

const statusLabels: Record<BankConnection["status"], string> = { draft: "Noch nicht eingerichtet", connected: "Verbunden", disconnected: "Getrennt", error: "Prüfung erforderlich" }
function date(value: string | null) { return value ? new Date(value).toLocaleString("de-DE") : "Noch nicht abgerufen" }
export function BankingSettings({ userId }: { userId: string }) {
  const access = useBankingAccess(userId)
  const { userId: ownerId, tenantId, sessionId } = access.owner ?? {}
  const owner = useMemo(() => ownerId && tenantId && sessionId ? { userId: ownerId, tenantId, sessionId } : null, [ownerId, tenantId, sessionId])
  return <div className="mx-auto flex w-full max-w-7xl flex-col gap-6 p-4 md:p-8 **:data-[slot=button]:min-h-8">
    <header className="flex flex-col gap-2"><h1 className="text-2xl font-semibold tracking-tight">Einstellungen</h1><p className="text-sm text-muted-foreground">Bankverbindungen und Kontenzuordnungen für manuelle FinTS-Abrufe verwalten.</p></header>
    {access.invalidated ? <Alert variant="destructive"><AlertTitle>Sitzung oder Mandant geändert</AlertTitle><AlertDescription>Bankdaten und temporäre Eingaben wurden verworfen. Bitte erneut anmelden oder diese Seite neu öffnen.</AlertDescription></Alert>
      : access.error ? <Alert variant="destructive"><AlertTitle>Bankzugriff nicht verfügbar</AlertTitle><AlertDescription><p>{access.error}</p><Button variant="outline" className="w-fit" onClick={access.refresh}>Berechtigung erneut prüfen</Button></AlertDescription></Alert>
      : !access.status ? <div role="status" className="flex flex-col gap-3"><span className="sr-only">Bankberechtigung wird geprüft</span><Skeleton className="h-12 w-full" /><Skeleton className="h-48 w-full" /></div>
      : !access.status.can_manage ? <Alert><AlertTitle>Bankverbindungen verwalten nur Eigentümer</AlertTitle><AlertDescription>Als Mitglied kannst du bestehende Fachdaten nach deinen Mandantenrechten lesen. Bankzugänge, Kontenzuordnungen und Importläufe sind nur in einer aktiven Eigentümer-Websitzung verfügbar. Bitte wende dich an einen Eigentümer.</AlertDescription></Alert>
      : owner && <OwnerBankSettings key={`${owner.userId}:${owner.tenantId}:${owner.sessionId}`} userId={userId} owner={owner} status={access.status} />}
    <section aria-labelledby="other-settings" className="flex flex-col gap-3"><h2 id="other-settings" className="text-sm font-medium">Weitere Einstellungen</h2><p className="text-sm text-muted-foreground">Unternehmensdaten, Rechnungsdarstellung, weitere Stammdaten, Mitglieder, API-Tokens und Fachbackups sind im neuen Frontend noch nicht verfügbar. Deine bestehenden Daten bleiben unverändert.</p></section>
  </div>
}
function OwnerBankSettings({ userId, owner, status }: { userId: string; owner: BankingOwner; status: BankingStatus }) {
  const [connections, setConnections] = useState<BankConnection[] | null>(null)
  const [revision, setRevision] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [create, setCreate] = useState(false)
  const [operation, setOperation] = useState<BankConnection | null>(null)
  const [manage, setManage] = useState<{ connection: BankConnection; action: "rename" | "reset" | "disconnect" } | null>(null)
  const [invalidated, setInvalidated] = useState(false)
  const opener = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    const invalidate = () => { controller.abort(); setConnections(null); setCreate(false); setOperation(null); setManage(null); setInvalidated(true) }
    window.addEventListener(bankingInvalidationEvent, invalidate)
    async function load() {
      setLoading(true)
      try {
        await currentBankingOwner(userId, owner, controller.signal)
        const data = await loadBankConnections(controller.signal)
        await currentBankingOwner(userId, owner, controller.signal)
        controller.signal.throwIfAborted()
        setConnections(data); setError(null)
      } catch (cause) { if (!controller.signal.aborted) setError(bankingError(cause)) }
      finally { if (!controller.signal.aborted) setLoading(false) }
    }
    void load()
    return () => { controller.abort(); window.removeEventListener(bankingInvalidationEvent, invalidate) }
  }, [userId, owner, revision])
  function restoreFocus() { requestAnimationFrame(() => { if (opener.current?.isConnected) opener.current.focus() }) }
  function close() { setCreate(false); setOperation(null); setManage(null); setRevision((value) => value + 1); restoreFocus() }
  if (invalidated) return null
  return <>
    {!status.configured && <Alert><AlertTitle>Bankabrufe sind gesperrt</AlertTitle><AlertDescription>{bankingConfigurationMessage(status.reason)} Die Instanzkonfiguration ist keine Live-Prüfung deiner Bank. Bestehende Verbindungen und Kontenzuordnungen bleiben lesbar. Gespeicherte Zugangsdaten lassen sich weiterhin entfernen.</AlertDescription></Alert>}
    <section aria-labelledby="bank-connections" className="flex min-w-0 flex-col gap-4">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between"><div className="flex min-w-0 flex-col gap-1"><h2 id="bank-connections" className="text-lg font-semibold">Bankverbindungen</h2><p className="text-sm text-muted-foreground">Mehrere Banken und eigene Konten, mit PIN nur für den jeweiligen Abruf.</p></div><div className="flex shrink-0 flex-wrap gap-2"><Button variant="outline" disabled={loading} className="h-auto whitespace-normal" onClick={() => setRevision((value) => value + 1)}><RefreshCwIcon data-icon="inline-start" />Gespeicherten Stand laden</Button><Button className="h-auto whitespace-normal" disabled={!status.configured || loading} onClick={(event) => { opener.current = event.currentTarget; setCreate(true) }}><PlusIcon data-icon="inline-start" />Bank hinzufügen</Button></div></header>
      {error && <Alert variant="destructive"><AlertTitle>Verbindungen nicht vollständig gelesen</AlertTitle><AlertDescription>{error} Nutze „Gespeicherten Stand laden“, bevor du Bankaktionen ausführst.</AlertDescription></Alert>}
      {loading && !connections ? <div role="status"><span className="sr-only">Bankverbindungen werden geladen</span><Skeleton className="h-48 w-full" /></div> : !connections?.length && !error ? <Empty><EmptyHeader><EmptyMedia variant="icon"><LandmarkIcon /></EmptyMedia><EmptyTitle>Noch keine Bankverbindung</EmptyTitle><EmptyDescription>Füge deine Bank mit dem offiziellen FinTS-Endpunkt hinzu. Nach PIN und Freigabe wählst du eigene Konten aus und ordnest sie einem Fachkonto zu.</EmptyDescription></EmptyHeader></Empty> : connections?.map((connection) => <Card key={connection.id} className="min-w-0">
        <CardHeader><div className="flex min-w-0 flex-wrap items-center gap-2"><CardTitle className="break-words">{connection.name}</CardTitle><Badge variant={connection.status === "error" ? "destructive" : "secondary"}>{statusLabels[connection.status]}</Badge></div><CardDescription className="break-all">BLZ {connection.bank_id} · {endpointHost(connection.bank_url) ?? "Bankadresse nicht mehr hinterlegt"}{connection.user_id_hint ? ` · Kennung ${connection.user_id_hint}` : ""}</CardDescription></CardHeader>
        <CardContent className="flex min-w-0 flex-col gap-4">
          <dl className="grid min-w-0 gap-3 text-sm sm:grid-cols-2"><div><dt className="text-muted-foreground">Letzter vollständiger Abruf</dt><dd>{date(connection.last_sync_at)}</dd></div><div><dt className="text-muted-foreground">TAN-Auswahl</dt><dd className="break-words">{connection.selected_tan_method_id === null ? "Noch nicht gewählt" : `Verfahren ${connection.selected_tan_method_id}`}{connection.selected_tan_media_name ? ` · ${connection.selected_tan_media_name}` : ""}</dd></div></dl>
          {connection.status === "disconnected" && <Alert><AlertTitle>Zugang entfernt, Fachdaten erhalten</AlertTitle><AlertDescription>Lege eine neue Bankverbindung mit echten Bankangaben an. Die frühere Login-Kennung ist nicht mehr gespeichert, daher reicht eine neue PIN hier nicht. Ordne die erhaltenen Fachkonten in der neuen Verbindung erneut zu.</AlertDescription></Alert>}
          {connection.accounts.length > 0 ? <div className="min-w-0 overflow-x-auto"><Table><TableHeader><TableRow><TableHead>Eigenes Fachkonto</TableHead><TableHead>IBAN</TableHead><TableHead>Währung</TableHead><TableHead>Abruf</TableHead><TableHead>Saldo laut Bank</TableHead><TableHead><span className="sr-only">Aktionen</span></TableHead></TableRow></TableHeader><TableBody>{connection.accounts.map((account) => <TableRow key={account.id}><TableCell>{account.name}</TableCell><TableCell>{account.iban || "Nicht gemeldet"}</TableCell><TableCell>{account.currency}</TableCell><TableCell>{account.can_sync && account.currency === "EUR" ? "EUR-Umsätze abrufbar" : "Nicht unterstützt"}</TableCell><TableCell>{account.balance_eur != null ? <div className="flex flex-col gap-1"><span>{account.balance_eur} {account.currency}</span><span className="text-xs text-muted-foreground">{date(account.balance_as_of ?? null)}</span></div> : "Nicht abgerufen"}</TableCell><TableCell><BankingRowMenu label={`Bankkonto ${account.name}`} blockedReason="Dieses Konto ist einer Bankverbindung zugeordnet. Eine einzelne Kontolöschung ist hier nicht freigegeben. Über „Verbindung trennen“ entfernst du den Bankzugang; Konten, Umsätze und Originale bleiben erhalten." /></TableCell></TableRow>)}</TableBody></Table></div> : <p className="text-sm text-muted-foreground">Noch keine eigenen Konten zugeordnet.</p>}
        </CardContent>
        <CardFooter className="flex flex-wrap gap-2">
          {connection.status !== "disconnected" && <><Button className="h-auto whitespace-normal" disabled={!status.configured || loading || !!error} onClick={(event) => { opener.current = event.currentTarget; setOperation(connection) }}>{connection.status === "connected" ? "Verbindung und Konten mit neuer PIN prüfen" : "Einrichtung mit neuer PIN fortsetzen"}</Button><Button variant="outline" className="h-auto whitespace-normal" disabled={loading || !!error} onClick={(event) => { opener.current = event.currentTarget; setManage({ connection, action: "reset" }) }}>TAN-Auswahl zurücksetzen</Button><Button variant="outline" className="h-auto whitespace-normal" disabled={loading || !!error} onClick={(event) => { opener.current = event.currentTarget; setManage({ connection, action: "rename" }) }}>Umbenennen</Button><Button variant="destructive" className="h-auto whitespace-normal" disabled={loading || !!error} onClick={(event) => { opener.current = event.currentTarget; setManage({ connection, action: "disconnect" }) }}>Verbindung trennen</Button></>}
          {connection.status === "connected" && <Link href="/transactions" className={cn(buttonVariants({ variant: "outline" }), "h-auto min-h-8 whitespace-normal")}>Umsätze auswählen und importieren</Link>}
        </CardFooter>
      </Card>)}
      {connections && <p className="text-xs text-muted-foreground">{connections.length} gespeicherte Verbindungen · Produktversion {status.product_version}. Ausschließlich Lesezugriff. Keine Überweisung und keine automatische Buchung.</p>}
    </section>
    {create && status.configured && <NewBankConnection userId={userId} owner={owner} onClose={close} onCreated={(saved) => { setCreate(false); setOperation(saved); setRevision((value) => value + 1) }} />}
    {operation && status.configured && <BankingOperationDialog key={operation.id} userId={userId} owner={owner} connection={operation} action="connect" onClose={close} onSuccess={({ connection }) => { if (!connection) return; close(); toast.add({ title: "Bankverbindung und Kontenzuordnung bestätigt", description: `${connection.accounts.length} eigene Konten wurden gespeichert und zurückgelesen.`, type: "success", timeout: 5000 }) }} />}
    {manage && <ManageBankConnection userId={userId} owner={owner} target={manage} onClose={close} onSaved={() => { close(); toast.add({ title: manage.action === "disconnect" ? "Bankverbindung getrennt" : manage.action === "reset" ? "TAN-Auswahl zurückgesetzt" : "Bankverbindung umbenannt", type: "success", timeout: 5000 }) }} />}
  </>
}
function ManageBankConnection({ userId, owner, target, onClose, onSaved }: { userId: string; owner: BankingOwner; target: { connection: BankConnection; action: "rename" | "reset" | "disconnect" }; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(target.connection.name)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [attempted, setAttempted] = useState(false)
  const lock = useRef(false)
  const controller = useRef<AbortController | null>(null)
  useEffect(() => { const current = new AbortController(); controller.current = current; const abort = () => current.abort(); window.addEventListener(bankingInvalidationEvent, abort); return () => { current.abort(); window.removeEventListener(bankingInvalidationEvent, abort) } }, [])
  function close() { controller.current?.abort(); onClose() }
  async function save() {
    if (lock.current || attempted || !controller.current || target.action === "rename" && !name.trim()) return
    lock.current = true; setBusy(true); setError(null); setAttempted(true)
    const signal = controller.current.signal
    try {
      await currentBankingOwner(userId, owner, signal)
      await bankingRequest(`/v1/banking/connections/${encodeURIComponent(target.connection.id)}`, { method: target.action === "disconnect" ? "DELETE" : "PATCH", ...(target.action === "disconnect" ? {} : { body: target.action === "reset" ? { reset_tan: true } : { name: name.trim() } }), signal })
      const saved = (await loadBankConnections(signal)).find((item) => item.id === target.connection.id)
      if (!saved || (target.action === "disconnect" ? saved.status !== "disconnected" || !!saved.user_id_hint || saved.selected_tan_method_id !== null || saved.selected_tan_media_name !== null : target.action === "reset" ? saved.selected_tan_method_id !== null || saved.selected_tan_media_name !== null : saved.name !== name.trim())) throw new Error("Die Änderung konnte nicht im gespeicherten Stand bestätigt werden. Schließe den Dialog und lade die Verbindungsliste neu.")
      await currentBankingOwner(userId, owner, signal)
      signal.throwIfAborted()
      onSaved()
    } catch (cause) { if (!signal.aborted) setError(bankingError(cause)) }
    finally { lock.current = false; if (!signal.aborted) setBusy(false) }
  }
  return <AlertDialog open onOpenChange={(open) => { if (!open) close() }}><AlertDialogContent className="max-h-[90dvh] max-w-[calc(100%-2rem)] overflow-y-auto sm:max-w-lg"><AlertDialogHeader><AlertDialogTitle>{target.action === "disconnect" ? "Bankverbindung wirklich trennen?" : target.action === "reset" ? "TAN-Auswahl zurücksetzen?" : "Bankverbindung umbenennen"}</AlertDialogTitle><AlertDialogDescription>{target.connection.name}. {target.action === "disconnect" ? "Login-Kennung, TAN-Auswahl und temporäre Dialogdaten werden entfernt. Kontenstamm, importierte Bankbewegungen und Originale bleiben erhalten. Für einen erneuten Zugang musst du eine neue Verbindung anlegen." : target.action === "reset" ? "Das gewählte TAN-Verfahren und Medium werden entfernt. Beim nächsten manuellen Bankkontakt wählst du sie ausdrücklich neu. Ein laufender Dialog blockiert diese Änderung." : "Die Bankadresse und Login-Kennung werden nicht geändert."}</AlertDialogDescription></AlertDialogHeader>{error && <Alert variant="destructive"><AlertTitle>Änderung nicht bestätigt</AlertTitle><AlertDescription>{error} Es erfolgt keine automatische Wiederholung. Bitte schließen und den gespeicherten Stand prüfen.</AlertDescription></Alert>}{target.action === "rename" && <FieldGroup><Field><FieldLabel htmlFor="rename-bank">Name</FieldLabel><Input id="rename-bank" value={name} maxLength={200} disabled={busy || attempted} onChange={(event) => setName(event.target.value)} /></Field></FieldGroup>}<AlertDialogFooter><Button variant="outline" className="h-auto whitespace-normal" onClick={close}>Schließen</Button><Button variant={target.action === "disconnect" ? "destructive" : "default"} className="h-auto whitespace-normal" disabled={busy || attempted || !name.trim()} onClick={() => void save()}>{busy ? "Änderung wird geprüft …" : target.action === "disconnect" ? "Verbindung endgültig trennen" : target.action === "reset" ? "TAN-Auswahl jetzt zurücksetzen" : "Namen speichern"}</Button></AlertDialogFooter></AlertDialogContent></AlertDialog>
}
