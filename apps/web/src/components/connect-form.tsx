"use client"

import { useEffect, useState } from "react"
import { authClient } from "@/lib/auth-client"
import { DEFAULT_LEVEL, LEVELS, type Level } from "@/lib/access-levels"
import { connectTarget } from "@/lib/connect-request"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Field, FieldContent, FieldDescription, FieldLabel, FieldLegend, FieldSet, FieldTitle } from "@/components/ui/field"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"

/** An app never manages users or tokens, whatever its level. */
const DESCRIPTIONS: Partial<Record<Level, string>> = {
  write: "Belege, Rechnungen, Umsätze und Buchungen bearbeiten.",
  admin: "Zusätzlich Monate sperren und damit Buchungen festschreiben.",
}

export function ConnectForm({ request, email, owner }: { request: string; email: string; owner: boolean }) {
  const params = new URLSearchParams(request)
  const clientId = params.get("client_id") ?? ""
  const requested = (params.get("scope") ?? "").split(" ").filter(Boolean)
  const levels = LEVELS.filter((level) =>
    level.scopes.every((scope) => requested.includes(scope)) && (level.value !== "admin" || owner))
  const [level, setLevel] = useState<Level | undefined>(levels.find((entry) => entry.value === DEFAULT_LEVEL)?.value ?? levels[0]?.value)
  const [name, setName] = useState<string | null>(null)
  const [busy, setBusy] = useState<"accept" | "deny" | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    authClient
      .$fetch<{ client_name?: string }>("/oauth2/public-client", { query: { client_id: clientId }, signal: controller.signal })
      .then(({ data }) => {
        if (controller.signal.aborted) return
        if (data) setName(data.client_name?.trim() || "Unbenannte App")
        else setError("Diese App ist nicht bekannt. Starte die Verbindung in der App neu.")
      })
      .catch(() => {})
    return () => controller.abort()
  }, [clientId])

  async function answer(accept: boolean) {
    if (busy) return
    const scopes = LEVELS.find((entry) => entry.value === level)?.scopes ?? []
    setBusy(accept ? "accept" : "deny")
    setError(null)
    const { data } = await authClient
      .$fetch<{ url?: string }>("/oauth2/consent", {
        method: "POST",
        body: {
          accept,
          oauth_query: request,
          ...(accept && { scope: [...scopes, ...requested.filter((scope) => scope === "offline_access")].join(" ") }),
        },
      })
      .catch(() => ({ data: null }))
    if (data?.url) {
      window.location.replace(data.url)
      return
    }
    setBusy(null)
    setError("Das hat nicht geklappt. Die Anfrage gilt nur zehn Minuten, starte die Verbindung in der App neu.")
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h1>{name === null && !error ? <Skeleton className="h-5 w-56" /> : `${name ?? "App"} verbinden?`}</h1>
        </CardTitle>
        <CardDescription>
          Die App handelt dann als {email}. Der Zugriff geht an <strong className="font-medium text-foreground">{connectTarget(request)}</strong>.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {levels.length > 0 ? (
          <FieldSet disabled={busy !== null}>
            <FieldLegend variant="label">Zugriff</FieldLegend>
            <RadioGroup value={level} onValueChange={(value) => setLevel(value as Level)}>
              {levels.map((option) => (
                <FieldLabel key={option.value} htmlFor={`connect-level-${option.value}`}>
                  <Field orientation="horizontal">
                    <FieldContent>
                      <FieldTitle>{option.title}</FieldTitle>
                      <FieldDescription>{DESCRIPTIONS[option.value] ?? option.description}</FieldDescription>
                    </FieldContent>
                    <RadioGroupItem id={`connect-level-${option.value}`} value={option.value} />
                  </Field>
                </FieldLabel>
              ))}
            </RadioGroup>
          </FieldSet>
        ) : (
          <Alert variant="destructive"><AlertDescription>Die App fragt keinen Zugriff an, den OpenFibu kennt.</AlertDescription></Alert>
        )}
        {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
        <p className="text-sm text-muted-foreground">Trennen kannst du die App jederzeit unter Einstellungen, Benutzer und Zugriff.</p>
      </CardContent>
      <CardFooter className="flex-row justify-end gap-2">
        <Button variant="outline" disabled={busy !== null || (name === null && !error)} onClick={() => void answer(false)}>
          {busy === "deny" && <Spinner data-icon="inline-start" aria-hidden />}
          Ablehnen
        </Button>
        <Button disabled={busy !== null || name === null || !level} onClick={() => void answer(true)}>
          {busy === "accept" && <Spinner data-icon="inline-start" aria-hidden />}
          Verbinden
        </Button>
      </CardFooter>
    </Card>
  )
}
