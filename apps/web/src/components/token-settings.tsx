"use client"

import { useEffect, useState } from "react"
import { cn } from "cn"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"

type TokenMeta = {
  id: string
  name: string
  prefix: string
  scopes: string[]
  createdAt: string
  expiresAt: string | null
  ownerId: string | null
}

const SCOPES = ["read", "write", "admin"] as const
const DEFAULT_SCOPES: readonly string[] = ["read", "write"]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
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
      scopes: Array.isArray(entry.scopes) ? entry.scopes.filter((s): s is string => typeof s === "string") : [],
      createdAt: typeof entry.createdAt === "string" ? entry.createdAt : "",
      expiresAt: typeof entry.expiresAt === "string" ? entry.expiresAt : null,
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
  const [tokens, setTokens] = useState<TokenMeta[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const [revoking, setRevoking] = useState<string | null>(null)
  const [newToken, setNewToken] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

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
    const scopes = SCOPES.filter((scope) => data.get(`scope-${scope}`) === "on")
    const useScopes = scopes.length > 0 ? scopes : [...DEFAULT_SCOPES]
    setBusy(true)
    setError(null)
    setNewToken(null)
    setCopied(false)
    try {
      const response = await fetch("/v1/tokens", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, scopes: useScopes }),
      })
      const result: unknown = await response.json().catch(() => null)
      if (!response.ok) {
        setError(response.status === 401 || response.status === 403
          ? "Nur angemeldete Benutzer können Tokens erstellen."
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
              <Field>
                <FieldLabel>Scopes</FieldLabel>
                <div className="flex flex-wrap gap-4">
                  {SCOPES.map((scope) => (
                    <label key={scope} className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        name={`scope-${scope}`}
                        defaultChecked={scope !== "admin"}
                        disabled={busy}
                        className="size-4 rounded border-input"
                      />
                      {scope}
                    </label>
                  ))}
                </div>
                <FieldDescription>Mindestens einen Scope wählen; ohne Auswahl erhält der Token Lese- und Schreibzugriff.</FieldDescription>
              </Field>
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
                    <span className="font-mono text-xs text-muted-foreground">{token.prefix}… · {token.scopes.join(", ") || "read, write"}</span>
                    {token.expiresAt && <span className="text-xs text-muted-foreground">läuft ab: {new Date(token.expiresAt).toLocaleDateString("de-DE")}</span>}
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