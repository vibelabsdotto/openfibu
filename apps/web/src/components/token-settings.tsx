"use client"

import { useEffect, useRef, useState } from "react"
import { CheckIcon, ChevronDownIcon, CopyIcon, KeyRoundIcon, PlusIcon } from "lucide-react"
import { cn } from "cn"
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
import { Checkbox } from "@/components/ui/checkbox"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput, InputGroupText } from "@/components/ui/input-group"
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@/components/ui/item"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { toast } from "@/components/ui/toast"
import { authClient } from "@/lib/auth-client"
import { readAuthSession } from "@/lib/auth-session"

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

function shortDate(value: string) {
  return new Date(value).toLocaleDateString("de-DE")
}

const SCOPES = ["read", "write", "admin"] as const
const DEFAULT_SCOPES: readonly string[] = ["read"]
const SCOPE_LABELS = { read: "Lesen", write: "Schreiben", admin: "Admin" }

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
  const identity = session.error ? null : parseTokenSession(session.data)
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
  const [copied, setCopied] = useState(false)
  const [scopes, setScopes] = useState<string[]>([...DEFAULT_SCOPES])
  const [unlimited, setUnlimited] = useState(false)
  const createButton = useRef<HTMLButtonElement>(null)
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
    setCopied(false)
    setScopes([...DEFAULT_SCOPES])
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
    if (scopes.length === 0) {
      setError("Wähle mindestens eine Berechtigung aus.")
      return
    }
    if (scopes.includes("admin") && identity.role !== "owner") {
      setError("Admin-Rechte kann nur ein Eigentümer vergeben.")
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
    setCopied(false)
    try {
      const current = await readAuthSession()
      const checked = current.error ? null : parseTokenSession(current.data)
      if (!checked || checked.userId !== identity.userId || checked.tenantId !== identity.tenantId ||
        checked.sessionId !== identity.sessionId || (scopes.includes("admin") && checked.role !== "owner")) {
        setError("Anmeldung oder Rolle hat sich geändert. Lade die Seite neu und wähle die Berechtigungen erneut.")
        return
      }
      const response = await fetch("/v1/tokens", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, scopes, expiresInDays }),
      })
      const result: unknown = await response.json().catch(() => null)
      if (!response.ok) {
        setError(response.status === 401 || response.status === 403
          ? "Tokens lassen sich nur in einer aktiven Web-Sitzung erstellen, Admin-Rechte nur als Eigentümer. Melde dich neu an und versuche es noch einmal."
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
      const response = await fetch(`/v1/tokens/${token.id}`, {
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

  async function copyToken() {
    if (!newToken) return
    try {
      await navigator.clipboard.writeText(newToken)
      setCopied(true)
    } catch {
      setCopied(false)
      toast.add({ title: "Kopieren nicht möglich", description: "Markiere den Token und kopiere ihn von Hand.", type: "error" })
    }
  }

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
            <EmptyContent>
              <Button onClick={openCreate}><PlusIcon data-icon="inline-start" />Token erstellen</Button>
            </EmptyContent>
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

      <Dialog
        open={creating}
        onOpenChange={(open, details) => {
          if (!open && busy) { details.cancel(); return }
          setCreating(open)
        }}
      >
        <DialogContent className="sm:max-w-md" finalFocus={createButton}>
          {newToken ? (
            <>
              <DialogHeader>
                <DialogTitle>Token erstellt</DialogTitle>
                <DialogDescription>Kopiere ihn jetzt. Nach dem Schließen zeigt OpenFibu ihn nicht mehr an.</DialogDescription>
              </DialogHeader>
              <InputGroup>
                <InputGroupInput readOnly value={newToken} aria-label="Neuer Token" className="font-mono text-xs" onFocus={(event) => event.currentTarget.select()} />
                <InputGroupAddon align="inline-end">
                  <InputGroupButton size="icon-xs" aria-label={copied ? "Kopiert" : "Token kopieren"} onClick={copyToken}>
                    {copied ? <CheckIcon /> : <CopyIcon />}
                  </InputGroupButton>
                </InputGroupAddon>
              </InputGroup>
              <p className="text-sm text-muted-foreground">
                Anmelden mit <code className="font-mono text-xs">openfibu auth login --token-stdin</code>
              </p>
              <DialogFooter>
                <Button onClick={() => setCreating(false)}>Fertig</Button>
              </DialogFooter>
            </>
          ) : (
            <form onSubmit={handleCreate} aria-busy={busy} className="flex flex-col gap-4">
              <DialogHeader>
                <DialogTitle>Token erstellen</DialogTitle>
                <DialogDescription>Gib dem Token nur die Rechte, die dein Agent braucht.</DialogDescription>
              </DialogHeader>
              <FieldGroup>
                <Field data-disabled={busy || undefined}>
                  <FieldLabel htmlFor="token-name">Name</FieldLabel>
                  <Input id="token-name" name="name" type="text" maxLength={100} placeholder="z. B. Buchhaltungs-Agent" disabled={busy} required autoFocus />
                </Field>
                <FieldSet disabled={busy} aria-describedby="token-scopes-help">
                  <FieldLegend variant="label">Berechtigungen</FieldLegend>
                  <div className="flex flex-wrap gap-x-5 gap-y-3">
                    {SCOPES.map((scope) => (
                      <Field key={scope} orientation="horizontal" className="w-auto" data-disabled={busy || (scope === "admin" && identity.role !== "owner") || undefined}>
                        <Checkbox
                          id={`token-scope-${scope}`}
                          name={`scope-${scope}`}
                          checked={scopes.includes(scope)}
                          onCheckedChange={(checked) => setScopes((current) => checked ? [...current, scope] : current.filter((value) => value !== scope))}
                          disabled={busy || (scope === "admin" && identity.role !== "owner")}
                        />
                        <FieldLabel htmlFor={`token-scope-${scope}`} className="font-normal">{SCOPE_LABELS[scope]}</FieldLabel>
                      </Field>
                    ))}
                  </div>
                  <FieldDescription id="token-scopes-help">
                    Erfassungsrichtlinien brauchen Schreiben und Admin, zum Anmelden zusätzlich Lesen. Admin vergeben nur Eigentümer.
                  </FieldDescription>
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
                    <FieldDescription id="token-unlimited-help">Gilt, bis du ihn widerrufst oder das Konto gesperrt wird.</FieldDescription>
                  </div>
                </Field>
                {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
              </FieldGroup>
              <DialogFooter>
                <Button type="button" variant="outline" disabled={busy} onClick={() => setCreating(false)}>Abbrechen</Button>
                <Button type="submit" disabled={busy}>
                  {busy && <Spinner data-icon="inline-start" aria-hidden />}
                  {busy ? "Wird erstellt…" : "Token erstellen"}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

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
                <code className="font-mono text-xs">{token.prefix}…</code>
                <span className="flex flex-wrap gap-1">
                  {token.scopes
                    ? token.scopes.map((scope) => <Badge key={scope} variant="secondary">{SCOPE_LABELS[scope as keyof typeof SCOPE_LABELS] ?? scope}</Badge>)
                    : <Badge variant="outline">Rechte unbekannt</Badge>}
                </span>
                {inactive
                  ? <Badge variant="outline">{expiryLabel(token)}</Badge>
                  : <span className="text-xs">{expiryLabel(token)}{token.lastUsedAt ? `, zuletzt benutzt am ${shortDate(token.lastUsedAt)}` : ", noch nie benutzt"}</span>}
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
