"use client"

import { useEffect, useState } from "react"
import { cn } from "cn"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { authClient } from "@/lib/auth-client"

type TokenMeta = {
  id: string
  name: string
  prefix: string
  scopes: string[] | null
  createdAt: string
  expiresAt: string | null | undefined
  ownerId: string | null
}

const SCOPES = ["read", "write", "admin"] as const
const DEFAULT_SCOPES: readonly string[] = ["read"]
const SCOPE_LABELS = { read: "Lesen", write: "Schreiben", admin: "Admin, nur für Eigentümer" }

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

function expiryLabel(expiresAt: TokenMeta["expiresAt"]): string {
  if (expiresAt === null) return "Unbegrenzt, kein automatischer Ablauf"
  if (expiresAt === undefined) return "Ablauf unbekannt"
  return `Läuft ab: ${new Date(expiresAt).toLocaleDateString("de-DE")}`
}

function parseTokens(result: unknown): TokenMeta[] {
  if (!isRecord(result) || !Array.isArray(result.tokens)) return []
  const list: TokenMeta[] = []
  for (const entry of result.tokens) {
    if (!isRecord(entry)) continue
    if (typeof entry.id !== "string" || typeof entry.name !== "string") continue
    list.push({
      id: entry.id,
      name: entry.name,
      prefix: typeof entry.prefix === "string" ? entry.prefix : "",
      scopes: Array.isArray(entry.scopes) && entry.scopes.length > 0 &&
        entry.scopes.every((s): s is string => typeof s === "string" && SCOPES.some((scope) => scope === s))
        ? entry.scopes : null,
      createdAt: typeof entry.createdAt === "string" ? entry.createdAt : "",
      expiresAt: entry.expiresAt === null ? null :
        typeof entry.expiresAt === "string" && Number.isFinite(Date.parse(entry.expiresAt)) ? entry.expiresAt : undefined,
      ownerId: typeof entry.ownerId === "string" ? entry.ownerId : null,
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

export function TokenSettings({ className, ...props }: React.ComponentProps<"div">) {
  const session = authClient.useSession()
  const identity = session.error ? null : parseTokenSession(session.data)
  if (!identity) return (
    <div className={className} {...props}>
      {session.isPending ? <p role="status">Token-Berechtigungen werden geprüft…</p> :
        <Alert variant="destructive"><AlertDescription>Die Anmeldung für API-Tokens konnte nicht bestätigt werden. Bitte die Seite erneut öffnen.</AlertDescription></Alert>}
    </div>
  )
  return <TokenSettingsForm key={`${identity.userId}:${identity.tenantId}:${identity.sessionId}:${identity.role}`} identity={identity} className={className} {...props} />
}

function TokenSettingsForm({ identity, className, ...props }: React.ComponentProps<"div"> & { identity: TokenSession }) {
  const [tokens, setTokens] = useState<TokenMeta[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const [revoking, setRevoking] = useState<string | null>(null)
  const [newToken, setNewToken] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [scopes, setScopes] = useState<string[]>([...DEFAULT_SCOPES])
  const [unlimited, setUnlimited] = useState(false)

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
    return parseTokens(result)
  }

  useEffect(() => {
    const controller = new AbortController()
    loadTokens(controller.signal)
      .then((list) => {
        if (controller.signal.aborted) return
        if (list === null) {
          setLoadError("Tokens konnten nicht geladen werden.")
          setTokens([])
        } else {
          setTokens(list)
        }
      })
      .catch(() => {
        if (controller.signal.aborted) return
        setLoadError("Tokens konnten nicht geladen werden.")
        setTokens([])
      })
    return () => controller.abort()
  }, [revision])

  async function handleCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const form = event.currentTarget
    if (!form.checkValidity()) return
    const data = new FormData(form)
    const name = String(data.get("name") ?? "").trim()
    if (!name) return
    if (scopes.length === 0) {
      setError("Bitte mindestens einen Scope ausdrücklich auswählen.")
      return
    }
    if (scopes.includes("admin") && identity.role !== "owner") {
      setError("Admin-Rechte erfordern eine aktive Eigentümer-Web-Session.")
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
      const current = await authClient.getSession({ query: { disableCookieCache: true }, fetchOptions: { cache: "no-store" } })
      const checked = current.error ? null : parseTokenSession(current.data)
      if (!checked || checked.userId !== identity.userId || checked.tenantId !== identity.tenantId ||
        checked.sessionId !== identity.sessionId || (scopes.includes("admin") && checked.role !== "owner")) {
        setError("Anmeldung oder Berechtigung geändert. Bitte die Seite erneut öffnen und die Scopes neu wählen.")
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
          ? "Tokens erfordern eine aktive Web-Session. Admin-Rechte können nur Eigentümer vergeben."
          : "Der Token konnte nicht erstellt werden.")
        return
      }
      const created = parseNewToken(result)
      if (!created) {
        setError("Der Token konnte nicht erstellt werden.")
        return
      }
      setNewToken(created.token)
      form.reset()
      setScopes([...DEFAULT_SCOPES])
      setUnlimited(false)
      setRevision((v) => v + 1)
    } catch {
      setError("Der Token konnte nicht erstellt werden.")
    } finally {
      setBusy(false)
    }
  }

  async function handleRevoke(id: string) {
    if (revoking) return
    setRevoking(id)
    setError(null)
    try {
      const response = await fetch(`/v1/tokens/${id}`, {
        method: "DELETE",
        credentials: "same-origin",
        cache: "no-store",
      })
      if (!response.ok) {
        setError("Der Token konnte nicht widerrufen werden.")
        return
      }
      setRevision((v) => v + 1)
    } catch {
      setError("Der Token konnte nicht widerrufen werden.")
    } finally {
      setRevoking(null)
    }
  }

  async function copyToken() {
    if (!newToken) return
    try {
      await navigator.clipboard.writeText(newToken)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  return (
    <div className={cn("flex flex-col gap-6", className)} {...props}>
      <Card>
        <CardHeader>
          <CardTitle><h2>API-Tokens</h2></CardTitle>
          <CardDescription>
            Tokens für den CLI- und Agent-Zugriff. Der vollständige Token wird nur einmal direkt nach dem Erstellen angezeigt.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-6">
          {newToken && (
            <Alert role="status">
              <AlertDescription className="flex flex-col gap-3">
                <span className="break-all font-mono text-xs">{newToken}</span>
                <span className="flex items-center gap-3">
                  <Button type="button" size="sm" onClick={copyToken}>{copied ? "Kopiert" : "Kopieren"}</Button>
                  <span className="text-xs text-muted-foreground">Bitte jetzt sichern. Später ist der Token nicht mehr sichtbar.</span>
                </span>
              </AlertDescription>
            </Alert>
          )}
          {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
          {loadError && <Alert><AlertDescription>{loadError}</AlertDescription></Alert>}
          <form onSubmit={handleCreate} aria-busy={busy}>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="token-name">Name</FieldLabel>
                <Input id="token-name" name="name" type="text" maxLength={100} placeholder="z. B. AI-Agent" disabled={busy} required />
                <FieldDescription>Zur Wiedererkennung in der Liste.</FieldDescription>
              </Field>
              <FieldSet disabled={busy} aria-describedby="token-scopes-help">
                <FieldLegend variant="label">Scopes</FieldLegend>
                <div className="flex flex-wrap gap-4">
                  {SCOPES.map((scope) => (
                    <FieldLabel key={scope} htmlFor={`token-scope-${scope}`}>
                      <Checkbox
                        id={`token-scope-${scope}`}
                        name={`scope-${scope}`}
                        checked={scopes.includes(scope)}
                        onCheckedChange={(checked) => setScopes((current) => checked ? [...current, scope] : current.filter((value) => value !== scope))}
                        disabled={busy || (scope === "admin" && identity.role !== "owner")}
                      />
                      {SCOPE_LABELS[scope]} <span className="font-mono text-xs">{scope}</span>
                    </FieldLabel>
                  ))}
                </div>
                <FieldDescription id="token-scopes-help">Standard ist nur Lesen. Schreiben und Admin müssen ausdrücklich gewählt werden. Für Erfassungsrichtlinien benötigt ein Eigentümer write und admin, zum Anmelden und Rücklesen zusätzlich read. Die API prüft Rolle und Scopes bei jedem Zugriff.</FieldDescription>
              </FieldSet>
              <Field data-disabled={busy || unlimited}>
                <FieldLabel htmlFor="token-days">Laufzeit in Tagen</FieldLabel>
                <Input id="token-days" name="expiresInDays" type="number" min={1} max={90} step={1} defaultValue={30} required={!unlimited} disabled={busy || unlimited} aria-describedby="token-lifetime-help" />
                <FieldDescription id="token-lifetime-help">1 bis 90 Tage, standardmäßig 30 Tage. Bestehende Tokens werden nicht verlängert.</FieldDescription>
              </Field>
              <Field orientation="horizontal">
                <Checkbox id="token-unlimited" name="unlimited" checked={unlimited} onCheckedChange={setUnlimited} disabled={busy} aria-describedby="token-unlimited-help" />
                <FieldLabel htmlFor="token-unlimited">Unbegrenzt, kein automatischer Ablauf</FieldLabel>
              </Field>
              <FieldDescription id="token-unlimited-help">Bei Verlust sofort widerrufen. Unbegrenzt ändert weder Rolle noch Scopes; Kontosperrung und Widerruf gelten weiterhin.</FieldDescription>
              <Field>
                <Button type="submit" disabled={busy}>
                  {busy && <Spinner data-icon="inline-start" aria-label="Token wird erstellt" />}
                  {busy ? "Wird erstellt…" : "Token erstellen"}
                </Button>
              </Field>
            </FieldGroup>
          </form>
          {tokens === null ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner aria-label="Tokens werden geladen" /> Tokens werden geladen…</div>
          ) : tokens.length === 0 ? (
            <p className="text-sm text-muted-foreground">Noch keine Tokens vorhanden.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {tokens.map((token) => (
                <li key={token.id} className="flex items-center justify-between gap-4 rounded-lg border px-4 py-3">
                  <div className="flex min-w-0 flex-col gap-1">
                    <span className="truncate text-sm font-medium">{token.name}</span>
                    <span className="break-words font-mono text-xs text-muted-foreground">{token.prefix}… · {token.scopes?.join(", ") ?? "Unbekannte Rechte"}</span>
                    <span className="text-xs text-muted-foreground">{expiryLabel(token.expiresAt)}</span>
                  </div>
                  <Button type="button" variant="outline" size="sm" onClick={() => handleRevoke(token.id)} disabled={revoking !== null}>
                    {revoking === token.id ? "Wird widerrufen…" : "Widerrufen"}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  )
}