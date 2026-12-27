import { readConnection } from "./connection-read"
import { BankProgress } from "./bank-progress"

import Link from "@/lib/navigation"
import { cn } from "cn"
import { useEffect, useMemo, useRef, useState } from "react"
import {
  ChevronDownIcon,
  EllipsisIcon,
  KeyRoundIcon,
  LockKeyholeIcon,
  Trash2Icon,
  LandmarkIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  UnplugIcon,
} from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { toast } from "@/components/ui/toast"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { bankConnectionsQuery } from "@/lib/queries"
import { queryOptions } from "@/lib/resources"
import { useSession } from "@/lib/use-session"
import {
  bankingConfigurationDetail,
  bankingConfigurationMessage,
  bankingError,
  bankingInvalidationEvent,
  bankingRequest,
  currentBankingOwner,
  type BankConnection,
  type BankingOwner,
  type BankingStatus,
} from "@/lib/banking-api"
import { EMPTY, formatAmount, formatDateTime } from "@/lib/format"
import { BankCredentialsDialog, type CredentialAction } from "./bank-credentials-dialog"
import { BankingOperationDialog } from "./banking-operation-dialog"
import { NewBankConnection } from "./new-bank-connection"
import { SetupGuideLink } from "@/components/setup-guide-link"
import { useBankingAccess } from "./use-banking-access"

type ManageAction = "rename" | "reset" | "disconnect"
const statusLabels: Record<BankConnection["status"], string> = {
  draft: "Einrichtung offen",
  connected: "Verbunden",
  disconnected: "Getrennt",
  error: "Prüfung nötig",
}
function date(value: string | null | undefined) {
  const text = formatDateTime(value)
  return text === EMPTY ? null : text
}
function accounts(count: number) {
  return count === 1 ? "1 Konto" : `${count} Konten`
}

/**
 * Bankzugänge als Tab unter Umsätze. Ohne `userId` liest die
 * Komponente den angemeldeten Benutzer selbst; jede Aktion prüft die Sitzung
 * danach weiterhin frisch gegen den Server.
 */
export function BankingSettings({ userId }: { userId?: string }) {
  return userId ? <BankingSettingsContent key={userId} userId={userId} /> : <SessionBankingSettings />
}

function SessionBankingSettings() {
  const session = useSession()
  const userId = (session.data?.user as { id?: string } | undefined)?.id
  if (userId) return <BankingSettingsContent key={userId} userId={userId} />
  return !session.isPending ? (
    <Alert variant="destructive">
      <AlertTitle>Sitzung nicht bestätigt</AlertTitle>
      <AlertDescription>Melde dich erneut an, um Bankzugänge zu sehen.</AlertDescription>
    </Alert>
  ) : (
    <div role="status" className="flex flex-col gap-3">
      <span className="sr-only">Sitzung wird geprüft</span>
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-48 w-full" />
    </div>
  )
}

function BankingSettingsContent({ userId }: { userId: string }) {
  const access = useBankingAccess(userId)
  const { userId: ownerId, tenantId, sessionId } = access.owner ?? {}
  const owner = useMemo(
    () => (ownerId && tenantId && sessionId ? { userId: ownerId, tenantId, sessionId } : null),
    [ownerId, tenantId, sessionId],
  )
  return (
    <div className="flex min-w-0 flex-col gap-6 **:data-[slot=button]:min-h-8">
      {access.invalidated ? (
        <Alert variant="destructive">
          <AlertTitle>Sitzung gewechselt</AlertTitle>
          <AlertDescription>
            Offene Bankeingaben wurden verworfen. Lade die Seite neu oder melde dich erneut an.
          </AlertDescription>
        </Alert>
      ) : access.error ? (
        <Alert variant="destructive">
          <AlertTitle>Bankzugriff nicht verfügbar</AlertTitle>
          <AlertDescription>
            <p>{access.error}</p>
            <Button variant="outline" className="w-fit" onClick={access.refresh}>
              Berechtigung erneut prüfen
            </Button>
          </AlertDescription>
        </Alert>
      ) : !access.status ? (
        <div role="status" className="flex flex-col gap-3">
          <span className="sr-only">Bankberechtigung wird geprüft</span>
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-48 w-full" />
        </div>
      ) : !access.status.can_manage ? (
        <Alert role="status">
          <AlertTitle>Bankzugänge verwaltet nur der Inhaber</AlertTitle>
          <AlertDescription>
            Bitte den Inhaber, die Bank anzubinden. Importierte Umsätze siehst du weiterhin.
          </AlertDescription>
        </Alert>
      ) : (
        owner && (
          <OwnerBankSettings
            key={`${owner.userId}:${owner.tenantId}:${owner.sessionId}`}
            userId={userId}
            owner={owner}
            status={access.status}
          />
        )
      )}
    </div>
  )
}

function OwnerBankSettings({ userId, owner, status }: { userId: string; owner: BankingOwner; status: BankingStatus }) {
  const client = useQueryClient()
  const query = bankConnectionsQuery(owner)
  const saved = useQuery({ ...queryOptions(query), enabled: !import.meta.env.SSR })
  const connections = saved.data ?? null
  // The list stays in view while it is read again; changes wait for the confirmed state.
  const loading = saved.isFetching
  const error = saved.error ? bankingError(saved.error) : null
  const [done, setDone] = useState<BankConnection | null>(null)
  function update(saved: BankConnection) {
    client.setQueryData<BankConnection[]>(query.queryKey, (old) => [saved, ...(old ?? []).filter((item) => item.id !== saved.id)])
  }
  const [create, setCreate] = useState(false)
  const [operation, setOperation] = useState<BankConnection | null>(null)
  const [manage, setManage] = useState<{ connection: BankConnection; action: ManageAction } | null>(null)
  const [credentials, setCredentials] = useState<{ connection: BankConnection; action: CredentialAction } | null>(null)
  const [invalidated, setInvalidated] = useState(false)
  const opener = useRef<HTMLElement | null>(null)
  const refocus = useRef(false)
  useEffect(() => {
    const invalidate = () => {
      setDone(null)
      setCreate(false)
      setOperation(null)
      setManage(null)
      setCredentials(null)
      setInvalidated(true)
    }
    window.addEventListener(bankingInvalidationEvent, invalidate)
    return () => window.removeEventListener(bankingInvalidationEvent, invalidate)
  }, [])
  function focusOpener() {
    const current = opener.current
    const target =
      current?.isConnected && !current.matches(":disabled") ? current : document.getElementById("bank-connections")
    target?.focus()
  }
  useEffect(() => {
    // The opener can be disabled while the list reloads; return focus once it is usable again.
    if (loading || !refocus.current) return
    refocus.current = false
    requestAnimationFrame(() => {
      if (document.activeElement === document.body || document.activeElement?.id === "bank-connections") focusOpener()
    })
  }, [loading])
  function close() {
    setCreate(false)
    setOperation(null)
    setManage(null)
    setCredentials(null)
    refocus.current = true
    requestAnimationFrame(focusOpener)
  }
  if (invalidated) return null
  const locked = loading || !!error
  // Without a server key no access data can be stored, so no bank can be connected.
  const ready = status.configured && status.credential_storage.available
  const reason = status.reason ?? status.credential_storage.reason
  return (
    <>
      {done && (
        <Card>
          <CardHeader>
            <CardTitle id="bank-done" tabIndex={-1}>
              Bankzugang eingerichtet
            </CardTitle>
            <BankProgress step={4} />
          </CardHeader>
          <CardContent>
            {done.name} · {accounts(done.accounts.length)} verbunden
          </CardContent>
          <CardFooter>
            <Button
              nativeButton={false}
              render={<Link href="/transactions?tab=import" />}
            >
              Weiter zu den Umsätzen
            </Button>
          </CardFooter>
        </Card>
      )}
      {!ready && <NotConfigured reason={reason} />}
      <section aria-labelledby="bank-connections" className="flex min-w-0 flex-col gap-4">
        <header className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex min-w-0 flex-col gap-1">
            <h2 id="bank-connections" tabIndex={-1} className="text-lg font-semibold outline-none">
              Bankzugänge
            </h2>
            <p className="text-sm text-muted-foreground">
              Alle Konten dieser Banken ruft OpenFibu gemeinsam ab.
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="outline"
                    size="icon"
                    aria-label="Neu laden"
                    disabled={loading}
                    onClick={() => void saved.refetch()}
                  />
                }
              >
                <RefreshCwIcon />
              </TooltipTrigger>
              <TooltipContent>Neu laden</TooltipContent>
            </Tooltip>
            <Button
              className="h-auto whitespace-normal"
              disabled={!ready || loading}
              onClick={(event) => {
                opener.current = event.currentTarget
                setDone(null)
                setCreate(true)
              }}
            >
              <PlusIcon data-icon="inline-start" />
              Bank verbinden
            </Button>
          </div>
        </header>
        {error && (
          <Alert variant="destructive">
            <AlertTitle>Bankzugänge nicht vollständig geladen</AlertTitle>
            <AlertDescription>{error} Lade neu, bevor du einen Bankzugang änderst.</AlertDescription>
          </Alert>
        )}
        {loading && !connections ? (
          <div role="status">
            <span className="sr-only">Bankzugänge werden geladen</span>
            <Skeleton className="h-48 w-full" />
          </div>
        ) : !connections?.length && !error ? (
          <Empty className="border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <LandmarkIcon />
              </EmptyMedia>
              <EmptyTitle>Noch keine Bank verbunden</EmptyTitle>
              <EmptyDescription>
                Verbinde dein Geschäftskonto, dann holt OpenFibu die Umsätze direkt von der Bank.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          connections?.map((connection) => (
            <BankConnectionCard
              key={connection.id}
              connection={connection}
              configured={ready}
              locked={locked}
              onCheck={(trigger) => {
                opener.current = trigger
                if (connection.credentials?.stored) setOperation(connection)
                else setCredentials({ connection, action: "store" })
              }}
              onCredentials={(trigger, action) => {
                opener.current = trigger
                setCredentials({ connection, action })
              }}
              onManage={(trigger, action) => {
                opener.current = trigger
                setManage({ connection, action })
              }}
            />
          ))
        )}
      </section>
      {create && ready && (
        <NewBankConnection
          banks={status.banks}
          connections={connections ?? []}
          userId={userId}
          owner={owner}
          onClose={close}
          onCreated={(saved) => {
            setCreate(false)
            setOperation(saved)
            update(saved)
          }}
        />
      )}
      {operation && ready && (
        <BankingOperationDialog
          key={operation.id}
          userId={userId}
          owner={owner}
          connection={operation}
          onClose={close}
          onCredentials={() => {
            setOperation(null)
            setCredentials({ connection: operation, action: "store" })
          }}
          onSuccess={(connection) => {
            update(connection)
            close()
            setDone(connection)
            requestAnimationFrame(() => document.getElementById("bank-done")?.focus())
          }}
        />
      )}
      {credentials && (
        <BankCredentialsDialog
          userId={userId}
          owner={owner}
          connection={credentials.connection}
          fields={status.banks.find((bank) => bank.id === credentials.connection.bank)?.credentials ?? []}
          action={credentials.action}
          onClose={close}
          onSaved={(saved) => {
            update(saved)
            const action = credentials.action
            close()
            // The accounts of a bank that never finished connecting are still to be chosen.
            if (action === "store" && saved.status !== "connected") return setOperation(saved)
            toast.add({
              title: action === "delete" ? "Zugangsdaten gelöscht" : "Zugangsdaten gespeichert",
              type: "success",
              timeout: 5000,
            })
          }}
        />
      )}
      {manage && (
        <ManageBankConnection
          userId={userId}
          owner={owner}
          target={manage}
          onClose={close}
          onSaved={(saved) => {
            update(saved)
            close()
            toast.add({
              title:
                manage.action === "disconnect"
                  ? "Bankzugang getrennt"
                  : manage.action === "reset"
                    ? "TAN-Auswahl zurückgesetzt"
                    : "Bankzugang umbenannt",
              type: "success",
              timeout: 5000,
            })
          }}
        />
      )}
    </>
  )
}

function BankConnectionCard({
  connection,
  configured,
  locked,
  onCheck,
  onManage,
  onCredentials,
}: {
  connection: BankConnection
  configured: boolean
  locked: boolean
  onCheck: (trigger: HTMLElement) => void
  onManage: (trigger: HTMLElement, action: ManageAction) => void
  onCredentials: (trigger: HTMLElement, action: CredentialAction) => void
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const handoff = useRef(false)
  const active = connection.status !== "disconnected"
  function launch(action: (opener: HTMLElement) => void) {
    if (!trigger.current) return
    handoff.current = true
    action(trigger.current)
  }
  const details: { label: string; value: string }[] = [
    { label: "Letzter Abruf", value: date(connection.last_sync_at) ?? "Noch keiner" },
    ...(connection.selected_tan_media_name
      ? [{ label: "Gerät für die Freigabe", value: connection.selected_tan_media_name }]
      : []),
  ]
  const chosenTan = connection.selected_tan_method_id !== null || !!connection.selected_tan_media_name
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="min-w-0 [overflow-wrap:anywhere]">{connection.name}</span>
          <Badge
            variant={
              connection.status === "error"
                ? "destructive"
                : connection.status === "connected"
                  ? "secondary"
                  : "outline"
            }
          >
            {statusLabels[connection.status]}
          </Badge>
        </CardTitle>
        {active && (
          <CardAction>
            <DropdownMenu
              onOpenChange={(open) => {
                if (open) handoff.current = false
              }}
            >
              <DropdownMenuTrigger
                render={
                  <Button ref={trigger} variant="ghost" size="icon-sm" aria-label={`Aktionen für ${connection.name}`} />
                }
              >
                <EllipsisIcon />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="w-auto max-w-[calc(100vw-2rem)]"
                finalFocus={() => (handoff.current ? false : trigger.current)}
              >
                <DropdownMenuGroup>
                  {connection.status === "connected" && (
                    <DropdownMenuItem disabled={!configured || locked} onClick={() => launch(onCheck)}>
                      <KeyRoundIcon />
                      Konten neu auswählen
                    </DropdownMenuItem>
                  )}
                  {chosenTan && (
                    <DropdownMenuItem disabled={locked} onClick={() => launch((opener) => onManage(opener, "reset"))}>
                      <RotateCcwIcon />
                      TAN-Auswahl zurücksetzen
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem disabled={locked} onClick={() => launch((opener) => onManage(opener, "rename"))}>
                    <PencilIcon />
                    Umbenennen
                  </DropdownMenuItem>
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  <DropdownMenuItem
                    variant="destructive"
                    disabled={locked}
                    onClick={() => launch((opener) => onManage(opener, "disconnect"))}
                  >
                    <UnplugIcon />
                    Verbindung trennen
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-4">
        <dl className="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,8.5rem),1fr))] gap-x-6 gap-y-3 text-sm">
          {details.map((item) => (
            <div key={item.label} className="flex min-w-0 flex-col gap-0.5">
              <dt className="text-muted-foreground">{item.label}</dt>
              <dd className="[overflow-wrap:anywhere]">{item.value}</dd>
            </div>
          ))}
        </dl>
        {active && (
          <BankCredentialsSection
            connection={connection}
            available={configured}
            locked={locked}
            onCredentials={onCredentials}
          />
        )}
        {connection.status === "disconnected" && (
          <Alert role="status">
            <AlertTitle>Zugang getrennt, Daten erhalten</AlertTitle>
            <AlertDescription>
              Konten und Umsätze bleiben. Für neue Umsätze verbindest du die Bank wieder.
            </AlertDescription>
          </Alert>
        )}
        {connection.accounts.length > 0 ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Konto</TableHead>
                <TableHead className="hidden md:table-cell">IBAN</TableHead>
                <TableHead className="hidden md:table-cell">Abruf</TableHead>
                <TableHead className="text-right">Saldo laut Bank</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {connection.accounts.map((account) => {
                const eligible = account.can_sync && account.currency === "EUR"
                const asOf = date(account.balance_as_of)
                const iban = account.iban ? (
                  <span className="font-mono text-xs">
                    {account.iban.replace(/\s/g, "").replace(/(.{4})(?=.)/g, "$1 ")}
                  </span>
                ) : (
                  <span className="text-muted-foreground">IBAN nicht gemeldet</span>
                )
                const sync = (
                  <Badge variant={eligible ? "secondary" : "outline"}>
                    {eligible
                      ? "Abrufbar"
                      : account.currency === "EUR"
                        ? "Nicht abrufbar"
                        : `${account.currency} nicht abrufbar`}
                  </Badge>
                )
                return (
                  <TableRow key={account.id}>
                    <TableCell className="max-w-64 min-w-36 whitespace-normal">
                      <div className="flex min-w-0 flex-col items-start gap-1">
                        <span className="[overflow-wrap:anywhere]">{account.name}</span>
                        <span className="flex min-w-0 flex-col items-start gap-1 md:hidden">
                          <span className="[overflow-wrap:anywhere]">{iban}</span>
                          {sync}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className="hidden md:table-cell">{iban}</TableCell>
                    <TableCell className="hidden md:table-cell">{sync}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {account.balance_eur != null ? (
                        <div className="flex flex-col items-end gap-0.5">
                          <span>{formatAmount(account.balance_eur, account.currency)}</span>
                          {asOf && <span className="text-xs text-muted-foreground">Stand {asOf}</span>}
                        </div>
                      ) : (
                        <span className="text-muted-foreground">Nicht abgerufen</span>
                      )}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        ) : (
          active && (
            <p className="text-sm text-muted-foreground">
              Noch keine Konten zugeordnet. Schließe die Einrichtung ab, um Konten auszuwählen.
            </p>
          )
        )}
      </CardContent>
      {connection.status === "connected" ? (
        <CardFooter className="flex flex-wrap gap-2">
          <Link href="/transactions?tab=import" className={cn(buttonVariants({ variant: "outline" }), "h-auto min-h-8 whitespace-normal")}>
            Zu den Umsätzen
          </Link>
        </CardFooter>
      ) : (
        active && (
          <CardFooter className="flex flex-wrap gap-2">
            <Button
              className="h-auto whitespace-normal"
              disabled={!configured || locked}
              onClick={(event) => onCheck(event.currentTarget)}
            >
              <KeyRoundIcon data-icon="inline-start" />
              Verbindung fertigstellen
            </Button>
          </CardFooter>
        )
      )}
    </Card>
  )
}

function BankCredentialsSection({
  connection,
  available,
  locked,
  onCredentials,
}: {
  connection: BankConnection
  available: boolean
  locked: boolean
  onCredentials: (trigger: HTMLElement, action: CredentialAction) => void
}) {
  const stored = !!connection.credentials?.stored
  return (
    <section
      aria-label={`Zugangsdaten für ${connection.name}`}
      className="flex min-w-0 flex-col gap-3 rounded-lg border p-3"
    >
      <div className="flex min-w-0 items-start gap-3">
        <LockKeyholeIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="flex min-w-0 flex-col gap-1">
          <h3 className="text-sm font-medium">Zugangsdaten</h3>
          <p className="text-sm text-muted-foreground">
            {stored
              ? `Verschlüsselt gespeichert seit ${date(connection.credentials?.updated_at) ?? "unbekannt"}.`
              : available
                ? "Fehlen. Ohne sie kann OpenFibu keine Umsätze abrufen."
                : "Auf diesem Server lassen sich gerade keine Zugangsdaten speichern."}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          className="h-auto min-h-8 whitespace-normal"
          disabled={locked || !available}
          onClick={(event) => onCredentials(event.currentTarget, "store")}
        >
          <KeyRoundIcon data-icon="inline-start" />
          {stored ? "Zugangsdaten ersetzen" : "Zugangsdaten eintragen"}
        </Button>
        {stored && (
          <Button
            variant="ghost"
            size="sm"
            className="h-auto min-h-8 whitespace-normal text-destructive"
            disabled={locked}
            onClick={(event) => onCredentials(event.currentTarget, "delete")}
          >
            <Trash2Icon data-icon="inline-start" />
            Löschen
          </Button>
        )}
      </div>
    </section>
  )
}

function ManageBankConnection({
  userId,
  owner,
  target,
  onClose,
  onSaved,
}: {
  userId: string
  owner: BankingOwner
  target: { connection: BankConnection; action: ManageAction }
  onClose: () => void
  onSaved: (saved: BankConnection) => void
}) {
  const [name, setName] = useState(target.connection.name)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [attempted, setAttempted] = useState(false)
  const lock = useRef(false)
  const controller = useRef<AbortController | null>(null)
  useEffect(() => {
    const current = new AbortController()
    controller.current = current
    const abort = () => current.abort()
    window.addEventListener(bankingInvalidationEvent, abort)
    return () => {
      current.abort()
      window.removeEventListener(bankingInvalidationEvent, abort)
    }
  }, [])
  function close() {
    controller.current?.abort()
    onClose()
  }
  async function save() {
    if (lock.current || attempted || !controller.current || (target.action === "rename" && !name.trim())) return
    lock.current = true
    setBusy(true)
    setError(null)
    setAttempted(true)
    const signal = controller.current.signal
    try {
      await currentBankingOwner(userId, owner, signal)
      await bankingRequest(`/v1/banking/connections/${encodeURIComponent(target.connection.id)}`, {
        method: target.action === "disconnect" ? "DELETE" : "PATCH",
        ...(target.action === "disconnect"
          ? {}
          : { body: target.action === "reset" ? { reset_tan: true } : { name: name.trim() } }),
        signal,
      })
      const saved = await readConnection(target.connection.id, owner, signal)
      if (
        !saved ||
        (target.action === "disconnect"
          ? saved.status !== "disconnected" ||
            !!saved.user_id_hint ||
            saved.selected_tan_method_id !== null ||
            saved.selected_tan_media_name !== null
          : target.action === "reset"
            ? saved.selected_tan_method_id !== null || saved.selected_tan_media_name !== null
            : saved.name !== name.trim())
      )
        throw new Error("Der gespeicherte Stand bestätigt die Änderung nicht.")
      onSaved(saved)
    } catch (cause) {
      if (!signal.aborted) setError(bankingError(cause))
    } finally {
      lock.current = false
      if (!signal.aborted) setBusy(false)
    }
  }
  const copy =
    target.action === "disconnect"
      ? {
          title: "Bankzugang trennen?",
          description:
            "Die Zugangsdaten werden gelöscht. Konten, Umsätze und Originale bleiben. Für neue Umsätze verbindest du die Bank später wieder.",
          confirm: "Verbindung endgültig trennen",
        }
      : target.action === "reset"
        ? {
            title: "TAN-Auswahl zurücksetzen?",
            description:
              "Beim nächsten Abruf wählst du TAN-Verfahren und TAN-Medium neu. Während eines laufenden Bankvorgangs ist das nicht möglich.",
            confirm: "TAN-Auswahl jetzt zurücksetzen",
          }
        : {
            title: "Bankzugang umbenennen",
            description: "Der Name steht nur in OpenFibu. Am Zugang ändert sich nichts.",
            confirm: "Namen speichern",
          }
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <AlertDialogContent className="max-h-[90dvh] max-w-[calc(100%-2rem)] overflow-y-auto sm:max-w-lg">
        <AlertDialogHeader>
          <AlertDialogTitle>{copy.title}</AlertDialogTitle>
          <AlertDialogDescription>
            <span className="font-medium text-foreground [overflow-wrap:anywhere]">{target.connection.name}</span>.{" "}
            {copy.description}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <Alert variant="destructive">
            <AlertTitle>Änderung nicht bestätigt</AlertTitle>
            <AlertDescription>{error} Schließe das Fenster und lade neu.</AlertDescription>
          </Alert>
        )}
        {target.action === "rename" && (
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="rename-bank">Name</FieldLabel>
              <Input
                id="rename-bank"
                value={name}
                maxLength={200}
                disabled={busy || attempted}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
          </FieldGroup>
        )}
        <AlertDialogFooter>
          <Button variant="outline" className="h-auto whitespace-normal" onClick={close}>
            {attempted ? "Schließen" : "Abbrechen"}
          </Button>
          <Button
            variant={target.action === "disconnect" ? "destructive" : "default"}
            className="h-auto whitespace-normal"
            disabled={busy || attempted || !name.trim()}
            onClick={() => void save()}
          >
            {busy ? "Änderung wird geprüft …" : copy.confirm}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function NotConfigured({ reason }: { reason: string | null }) {
  const detail = bankingConfigurationDetail(reason)
  return (
    <Alert role="status">
      <AlertTitle>{bankingConfigurationMessage(reason)}</AlertTitle>
      <AlertDescription>
        <p><SetupGuideLink page="bankzugang-fints#produktnummer-eintragen" />. Kontoauszüge kannst du auch ohne Bankabruf als Datei hochladen.</p>
        <p>Bestehende Bankzugänge kannst du weiter umbenennen, zurücksetzen oder trennen.</p>
        {detail && (
          <Collapsible>
            <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="group/trigger -ml-2.5" />}>
              Technische Angaben
              <ChevronDownIcon
                data-icon="inline-end"
                className="transition-transform group-data-[panel-open]/trigger:rotate-180"
              />
            </CollapsibleTrigger>
            <CollapsibleContent className="pt-1">
              <code className="text-xs [overflow-wrap:anywhere]">{detail}</code>
            </CollapsibleContent>
          </Collapsible>
        )}
      </AlertDescription>
    </Alert>
  )
}
