"use client"

import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import { ChevronDownIcon, KeyRoundIcon, PlusIcon } from "lucide-react"
import { cn } from "cn"
import { apiFetch } from "@/lib/changes"
import { CopyField } from "@/components/settings/copy-field"
import { Alert, AlertDescription } from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Drawer, DrawerContent, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet, FieldTitle } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group"
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@/components/ui/item"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { toast } from "@/components/ui/toast"
import { authClient } from "@/lib/auth-client"
import { readAuthSession } from "@/lib/auth-session"
import { formatDate, formatDateTime } from "@/lib/format"

type TokenMeta = {
  id: string
  name: string
  prefix: string
  scopes: string[] | null
  createdAt: string
  expiresAt: string | null | undefined
  ownerId: string | null
  expired: boolean
  revokedAt: string | null
  lastUsedAt: string | null
}

function validDate(value: unknown): string | null {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null
}

const shortDate = formatDate

const SCOPES = ["read", "write", "admin"] as const
const SCOPE_LABELS = { read: "Lesen", write: "Schreiben", admin: "Verwalten" }

// The API keeps its scope arrays. The form offers three fixed levels that map onto them.
const LEVELS = [
  { value: "read", title: "Nur lesen", description: "Daten abrufen und auswerten, nichts ändern.", scopes: ["read"] },
  { value: "write", title: "Lesen und buchen", description: "Für Agents: Belege, Rechnungen, Umsätze und Buchungen bearbeiten.", scopes: ["read", "write"] },
  { value: "admin", title: "Voller Zugriff", description: "Zusätzlich Monate sperren, exportieren sowie Benutzer, Einladungen und Tokens verwalten. Nur für Inhaber.", scopes: ["read", "write", "admin"] },
] as const
type Level = (typeof LEVELS)[number]["value"]
const DEFAULT_LEVEL: Level = "write"

function levelOf(scopes: string[]): (typeof LEVELS)[number] | null {
  return LEVELS.find((level) => level.scopes.length === scopes.length && level.scopes.every((scope) => scopes.includes(scope))) ?? null
}

const noSubscription = () => () => {}

function useIsMac() {
  return useSyncExternalStore(noSubscription, () => /Mac/.test(navigator.platform), () => false)
}

type TokenSession = { userId: string; tenantId: string; sessionId: string; role: "owner" | "member" }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function parseTokenSession(value: unknown): TokenSession | null {
  if (!isRecord(value) || !isRecord(value.user) || !isRecord(value.session)) return null
  const { user, session } = value
  if (typeof user.id !== "string" || !user.id || typeof user.tenantId !== "string" || !user.tenantId ||
    typeof session.id !== "string" || !session.id || user.disabled === true ||
    (user.role !== "owner" && user.role !== "member")) return null
  return { userId: user.id, tenantId: user.tenantId, sessionId: session.id, role: user.role }
}

function expiryLabel(token: TokenMeta): string {
  if (token.revokedAt) return `widerrufen am ${shortDate(token.revokedAt)}`
  if (token.expiresAt === null) return "läuft nicht ab"
  if (token.expiresAt === undefined) return "Ablauf unbekannt"
  const date = shortDate(token.expiresAt)
  return token.expired ? `abgelaufen am ${date}` : `läuft am ${date} ab`
}

function parseTokens(result: unknown, now: number): TokenMeta[] {
  if (!isRecord(result) || !Array.isArray(result.tokens)) return []
  const list: TokenMeta[] = []
  for (const entry of result.tokens) {
    if (!isRecord(entry)) continue
    if (typeof entry.id !== "string" || typeof entry.name !== "string") continue
    const expiresAt = entry.expiresAt === null ? null :
      typeof entry.expiresAt === "string" && Number.isFinite(Date.parse(entry.expiresAt)) ? entry.expiresAt : undefined
    list.push({
      id: entry.id,
      name: entry.name,
      prefix: typeof entry.prefix === "string" ? entry.prefix : "",
      scopes: Array.isArray(entry.scopes) && entry.scopes.length > 0 &&
        entry.scopes.every((s): s is string => typeof s === "string" && SCOPES.some((scope) => scope === s))
        ? entry.scopes : null,
      createdAt: typeof entry.createdAt === "string" ? entry.createdAt : "",
      expiresAt,
      ownerId: typeof entry.ownerId === "string" ? entry.ownerId : null,
      expired: typeof expiresAt === "string" && Date.parse(expiresAt) <= now,
      revokedAt: validDate(entry.revokedAt),
      lastUsedAt: validDate(entry.lastUsedAt),
    })
  }
  return list
}

function parseNewToken(result: unknown): { id: string; token: string } | null {
  if (!isRecord(result)) return null
  const { id, token } = result
  if (typeof id !== "string" || typeof token !== "string" || !token.startsWith("va_")) return null
  return { id, token }
}

export function TokenSettings({ className, ...props }: React.ComponentProps<"section">) {
  const session = authClient.useSession()
  // A 401 empties the session. Any other failed check keeps the confirmed one.
  const identity = parseTokenSession(session.data)
  if (!identity) return (
    <TokenSection className={className} {...props}>
      {session.isPending ? (
        <div role="status" className="flex flex-col gap-2">
          <span className="sr-only">Berechtigungen werden geprüft</span>
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      ) : (
        <Alert variant="destructive">
          <AlertDescription>Deine Anmeldung ließ sich nicht bestätigen. Lade die Seite neu, um API-Tokens zu verwalten.</AlertDescription>
        </Alert>
      )}
    </TokenSection>
  )
  return <TokenSettingsForm key={`${identity.userId}:${identity.tenantId}:${identity.sessionId}:${identity.role}`} identity={identity} className={className} {...props} />
}

function TokenSection({ action, children, className, ...props }: React.ComponentProps<"section"> & { action?: React.ReactNode }) {
  return (
    <section id="api-tokens" aria-labelledby="api-tokens-title" className={cn("flex min-w-0 scroll-mt-6 flex-col gap-4", className)} {...props}>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 id="api-tokens-title" className="text-lg font-semibold">API-Tokens</h2>
          <p className="text-sm text-muted-foreground">Damit melden sich die CLI <code className="font-mono text-xs">openfibu</code> und dein Agent an.</p>
        </div>
        {action}
      </header>
      {children}
    </section>
  )
}

function TokenSettingsForm({ identity, className, ...props }: React.ComponentProps<"section"> & { identity: TokenSession }) {
  const [tokens, setTokens] = useState<TokenMeta[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const [creating, setCreating] = useState(false)
  const [busy, setBusy] = useState(false)
  const [revoking, setRevoking] = useState(false)
  const [confirm, setConfirm] = useState<TokenMeta | null>(null)
  const [revokeError, setRevokeError] = useState<string | null>(null)
  const [newToken, setNewToken] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [level, setLevel] = useState<Level>(DEFAULT_LEVEL)
  const [unlimited, setUnlimited] = useState(false)
  const createButton = useRef<HTMLButtonElement>(null)
  const isMac = useIsMac()
  const scopes: string[] = [...(LEVELS.find((entry) => entry.value === level)?.scopes ?? ["read"])]
  const active = tokens?.filter((token) => !token.revokedAt && !token.expired) ?? []
  const inactive = tokens?.filter((token) => token.revokedAt || token.expired) ?? []

  async function loadTokens(signal: AbortSignal): Promise<TokenMeta[] | null> {
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(10_000)])
    const response = await fetch("/v1/tokens", {
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal: timeout,
    })
    if (!response.ok) return null
    const result: unknown = await response.json().catch(() => null)
    return parseTokens(result, Date.now())
  }

  useEffect(() => {
    const controller = new AbortController()
    loadTokens(controller.signal)
      .then((list) => {
        if (controller.signal.aborted) return
        if (list === null) {
          setLoadError("Die Tokens ließen sich nicht laden.")
          setTokens([])
        } else {
          setLoadError(null)
          setTokens(list)
        }
      })
      .catch(() => {
        if (controller.signal.aborted) return
        setLoadError("Die Tokens ließen sich nicht laden.")
        setTokens([])
      })
    return () => controller.abort()
  }, [revision])

  function openCreate() {
    setError(null)
    setNewToken(null)
    setLevel(DEFAULT_LEVEL)
    setUnlimited(false)
    setCreating(true)
  }

  async function handleCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const form = event.currentTarget
    if (!form.checkValidity()) return
    const data = new FormData(form)
    const name = String(data.get("name") ?? "").trim()
    if (!name) return
    if (scopes.includes("admin") && identity.role !== "owner") {
      setError("Voller Zugriff geht nur für Inhaber.")
      return
    }
    const expiresInDays = unlimited ? null : Number(data.get("expiresInDays"))
    if (expiresInDays !== null && (!Number.isInteger(expiresInDays) || expiresInDays < 1 || expiresInDays > 90)) {
      setError("Die Laufzeit muss eine ganze Zahl von 1 bis 90 Tagen sein.")
      return
    }
    setBusy(true)
    setError(null)
    setNewToken(null)
    try {
      const current = await readAuthSession()
      const checked = current.error ? null : parseTokenSession(current.data)
      if (!checked || checked.userId !== identity.userId || checked.tenantId !== identity.tenantId ||
        checked.sessionId !== identity.sessionId || (scopes.includes("admin") && checked.role !== "owner")) {
        setError("Anmeldung oder Rolle hat sich geändert. Lade die Seite neu und wähle die Berechtigungen erneut.")
        return
      }
      const response = await apiFetch("/v1/tokens", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, scopes, expiresInDays }),
      })
      const result: unknown = await response.json().catch(() => null)
      if (!response.ok) {
        setError(response.status === 401 || response.status === 403
          ? "Tokens lassen sich nur in einer aktiven Web-Sitzung erstellen, voller Zugriff nur als Inhaber. Melde dich neu an und versuche es noch einmal."
          : "Der Token ließ sich nicht erstellen. Versuche es noch einmal.")
        return
      }
      const created = parseNewToken(result)
      if (!created) {
        setError("Der Token ließ sich nicht erstellen. Versuche es noch einmal.")
        return
      }
      setNewToken(created.token)
      setRevision((v) => v + 1)
    } catch {
      setError("Der Token ließ sich nicht erstellen. Prüfe deine Verbindung und versuche es noch einmal.")
    } finally {
      setBusy(false)
    }
  }

  async function handleRevoke(token: TokenMeta) {
    if (revoking) return
    setRevoking(true)
    setRevokeError(null)
    try {
      const response = await apiFetch(`/v1/tokens/${token.id}`, {
        method: "DELETE",
        credentials: "same-origin",
        cache: "no-store",
      })
      if (!response.ok) {
        setRevokeError("Der Token ließ sich nicht widerrufen. Lade die Seite neu und prüfe die Liste.")
        return
      }
      setConfirm(null)
      setRevision((v) => v + 1)
      toast.add({ title: `„${token.name}“ widerrufen`, type: "success", timeout: 4000 })
    } catch {
      setRevokeError("Der Token ließ sich nicht widerrufen. Prüfe deine Verbindung und versuche es noch einmal.")
    } finally {
      setRevoking(false)
    }
  }

  const origin = typeof window === "undefined" ? "" : window.location.origin
  const loginCommand = `${isMac ? "pbpaste | " : ""}openfibu auth login --instance ${origin} --token-stdin`

  return (
    <TokenSection
      className={className}
      {...props}
      action={
        <Button ref={createButton} onClick={openCreate}>
          <PlusIcon data-icon="inline-start" />
          Token erstellen
        </Button>
      }
    >
      {loadError && (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center gap-3">
            {loadError}
            <Button variant="outline" size="sm" onClick={() => { setTokens(null); setRevision((v) => v + 1) }}>Erneut laden</Button>
          </AlertDescription>
        </Alert>
      )}
      {tokens === null ? (
        <div role="status" className="flex flex-col gap-2">
          <span className="sr-only">Tokens werden geladen</span>
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      ) : tokens.length === 0 ? (
        !loadError && (
          <Empty className="border border-dashed">
            <EmptyHeader>
              <EmptyMedia variant="icon"><KeyRoundIcon /></EmptyMedia>
              <EmptyTitle>Noch keine Tokens</EmptyTitle>
              <EmptyDescription>Erstelle einen Token, damit sich dein Agent mit <code className="font-mono">openfibu auth login</code> anmelden kann.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        )
      ) : (
        <>
          {active.length > 0 ? (
            <TokenList tokens={active} onRevoke={(token) => { setRevokeError(null); setConfirm(token) }} />
          ) : (
            <Empty className="border border-dashed">
              <EmptyHeader>
                <EmptyMedia variant="icon"><KeyRoundIcon /></EmptyMedia>
                <EmptyTitle>Kein aktiver Token</EmptyTitle>
                <EmptyDescription>Erstelle einen neuen Token, damit sich dein Agent wieder anmelden kann.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
          {inactive.length > 0 && (
            <Collapsible>
              <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="group/trigger -ml-2.5" />}>
                {inactive.length === 1 ? "1 abgelaufener oder widerrufener Token" : `${inactive.length} abgelaufene oder widerrufene Tokens`}
                <ChevronDownIcon data-icon="inline-end" className="transition-transform group-data-[panel-open]/trigger:rotate-180" />
              </CollapsibleTrigger>
              <CollapsibleContent className="pt-2">
                <TokenList tokens={inactive} onRevoke={(token) => { setRevokeError(null); setConfirm(token) }} />
              </CollapsibleContent>
            </Collapsible>
          )}
        </>
      )}

      <Drawer
        open={creating}
        swipeDirection="right"
        onOpenChange={(open, details) => {
          if (!open && busy) { details.cancel(); return }
          setCreating(open)
        }}
      >
        <DrawerContent
          className="h-dvh w-full max-w-full sm:w-[min(32rem,calc(100vw-3rem))] motion-reduce:transition-none"
          finalFocus={() => createButton.current?.isConnected ? createButton.current : document.getElementById("settings-title")}
        >
          {newToken ? (
            <>
              <DrawerHeader className="p-4 sm:p-6">
                <DrawerTitle>Token erstellt</DrawerTitle>
                <DrawerDescription>Kopiere ihn jetzt. Nach dem Schließen zeigt OpenFibu ihn nicht mehr an.</DrawerDescription>
              </DrawerHeader>
              <Separator />
              <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4 sm:p-6">
                <Field>
                  <FieldLabel htmlFor="login-command">1. Befehl kopieren und im Terminal einfügen</FieldLabel>
                  <CopyField id="login-command" value={loginCommand} label="Befehl" multiline />
                  {!isMac && <FieldDescription>Der Befehl liest den Token von der Standardeingabe. Leite ihn per Pipe hinein.</FieldDescription>}
                </Field>
                <Field>
                  <FieldLabel htmlFor="new-token">2. Token kopieren</FieldLabel>
                  <CopyField id="new-token" value={newToken} label="Token" />
                  <FieldDescription>{isMac ? "Danach den Befehl mit Enter ausführen. Er liest den Token aus der Zwischenablage." : "Danach den Befehl ausführen."}</FieldDescription>
                </Field>
              </div>
              <Separator />
              <DrawerFooter className="flex-row flex-wrap justify-end gap-2 p-4 sm:px-6">
                <Button onClick={() => setCreating(false)}>Fertig</Button>
              </DrawerFooter>
            </>
          ) : (
            <form onSubmit={handleCreate} aria-busy={busy} className="flex min-h-0 flex-1 flex-col">
              <DrawerHeader className="p-4 sm:p-6">
                <DrawerTitle>Token erstellen</DrawerTitle>
                <DrawerDescription>Damit meldet sich die CLI oder dein Agent an.</DrawerDescription>
              </DrawerHeader>
              <Separator />
              <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-4 sm:p-6">
                <FieldGroup>
                  <Field data-disabled={busy || undefined}>
                    <FieldLabel htmlFor="token-name">Name</FieldLabel>
                    <Input id="token-name" name="name" type="text" maxLength={100} placeholder="z. B. Buchhaltungs-Agent" disabled={busy} required autoFocus />
                  </Field>
                  <FieldSet disabled={busy}>
                    <FieldLegend variant="label">Zugriff</FieldLegend>
                    <RadioGroup value={level} onValueChange={(value) => { if (LEVELS.some((entry) => entry.value === value)) setLevel(value as Level) }}>
                      {LEVELS.map((option) => {
                        const locked = option.value === "admin" && identity.role !== "owner"
                        return (
                          <FieldLabel key={option.value} htmlFor={`token-level-${option.value}`}>
                            <Field orientation="horizontal" data-disabled={locked || undefined}>
                              <FieldContent>
                                <FieldTitle>{option.title}</FieldTitle>
                                <FieldDescription>{option.description}</FieldDescription>
                              </FieldContent>
                              <RadioGroupItem id={`token-level-${option.value}`} value={option.value} disabled={busy || locked} />
                            </Field>
                          </FieldLabel>
                        )
                      })}
                    </RadioGroup>
                  </FieldSet>
                  <Field data-disabled={busy || unlimited || undefined}>
                    <FieldLabel htmlFor="token-days">Laufzeit</FieldLabel>
                    <InputGroup className="w-40">
                      <InputGroupInput id="token-days" name="expiresInDays" type="number" min={1} max={90} step={1} defaultValue={30} required={!unlimited} disabled={busy || unlimited} aria-describedby="token-lifetime-help" />
                      <InputGroupAddon align="inline-end"><InputGroupText>Tage</InputGroupText></InputGroupAddon>
                    </InputGroup>
                    <FieldDescription id="token-lifetime-help">1 bis 90 Tage.</FieldDescription>
                  </Field>
                  <Field orientation="horizontal" data-disabled={busy || undefined}>
                    <Switch id="token-unlimited" name="unlimited" checked={unlimited} onCheckedChange={setUnlimited} disabled={busy} aria-describedby="token-unlimited-help" />
                    <div className="flex flex-col gap-1">
                      <FieldLabel htmlFor="token-unlimited">Läuft nie ab</FieldLabel>
                      <FieldDescription id="token-unlimited-help">Gilt, bis du ihn widerrufst oder das Konto deaktiviert wird.</FieldDescription>
                    </div>
                  </Field>
                  {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
                </FieldGroup>
              </div>
              <Separator />
              <DrawerFooter className="flex-row flex-wrap justify-end gap-2 p-4 sm:px-6">
                <Button type="button" variant="outline" disabled={busy} onClick={() => setCreating(false)}>Abbrechen</Button>
                <Button type="submit" disabled={busy}>
                  {busy && <Spinner data-icon="inline-start" aria-hidden />}
                  {busy ? "Wird erstellt…" : "Token erstellen"}
                </Button>
              </DrawerFooter>
            </form>
          )}
        </DrawerContent>
      </Drawer>

      <AlertDialog
        open={confirm !== null}
        onOpenChange={(open, details) => {
          if (!open && revoking) { details.cancel(); return }
          if (!open) setConfirm(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>„{confirm?.name}“ widerrufen?</AlertDialogTitle>
            <AlertDialogDescription>
              Agents und Skripte mit diesem Token verlieren sofort den Zugriff. Das lässt sich nicht rückgängig machen.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {revokeError && <Alert variant="destructive"><AlertDescription>{revokeError}</AlertDescription></Alert>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={revoking}>Abbrechen</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={revoking} onClick={() => { if (confirm) void handleRevoke(confirm) }}>
              {revoking && <Spinner data-icon="inline-start" aria-hidden />}
              Token widerrufen
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </TokenSection>
  )
}

function TokenList({ tokens, onRevoke }: { tokens: TokenMeta[]; onRevoke: (token: TokenMeta) => void }) {
  return (
    <ItemGroup className="gap-0 overflow-hidden rounded-xl bg-card ring-1 ring-foreground/10">
      {tokens.map((token, index) => {
        const inactive = !!token.revokedAt || token.expired
        return (
          <Item key={token.id} className={cn("rounded-none px-4", index > 0 && "border-t-border")}>
            <ItemContent className="min-w-0">
              <ItemTitle className={cn("w-full", inactive && "text-muted-foreground")}>
                <span className="truncate">{token.name}</span>
              </ItemTitle>
              <ItemDescription className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="flex flex-wrap gap-1">
                  {token.scopes ? (
                    levelOf(token.scopes)
                      ? <Badge variant="secondary">{levelOf(token.scopes)?.title}</Badge>
                      : token.scopes.map((scope) => <Badge key={scope} variant="secondary">{SCOPE_LABELS[scope as keyof typeof SCOPE_LABELS] ?? scope}</Badge>)
                  ) : <Badge variant="outline">Rechte unbekannt</Badge>}
                </span>
                {inactive
                  ? <Badge variant="outline">{expiryLabel(token)}</Badge>
                  : <span className="text-xs">{token.lastUsedAt ? `Zuletzt benutzt ${formatDateTime(token.lastUsedAt)}` : "Noch nie benutzt"}, {expiryLabel(token)}</span>}
              </ItemDescription>
            </ItemContent>
            {!token.revokedAt && (
              <ItemActions>
                <Button variant="outline" size="sm" onClick={() => onRevoke(token)}>
                  Widerrufen
                </Button>
              </ItemActions>
            )}
          </Item>
        )
      })}
    </ItemGroup>
  )
}
