"use client"

import { useRef, useState, type FormEvent } from "react"
import Link from "@/lib/navigation"
import { cn } from "cn"
import { authClient } from "@/lib/auth-client"
import { connectRequest } from "@/lib/connect-request"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Spinner } from "@/components/ui/spinner"

import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Field,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"

function connectBody() {
  const request = connectRequest(window.location.search)
  return request ? { oauth_query: request } : {}
}

export function LoginForm({
  className,
  passwordReset = false,
  connecting = false,
  ...props
}: React.ComponentProps<"div"> & { passwordReset?: boolean; connecting?: boolean }) {
  const submitting = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const invalid = error === "E-Mail oder Passwort ist nicht korrekt."

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting.current || !event.currentTarget.checkValidity()) return
    const form = new FormData(event.currentTarget)
    submitting.current = true
    setBusy(true)
    setError(null)
    try {
      const result = await authClient.signIn.email({
        email: String(form.get("email") ?? "").trim(),
        password: String(form.get("password") ?? ""),
        ...connectBody(),
      })
      if (result.error) {
        setError(result.error.status === 429
          ? "Zu viele Anmeldeversuche. Bitte warte einen Moment."
          : result.error.status >= 500
            ? "Anmeldung ist gerade nicht möglich. Bitte versuche es erneut."
            : (result.error as { error?: string }).error === "invalid_signature"
              ? "Die Anfrage der App ist abgelaufen. Starte die Verbindung in der App neu."
              : "E-Mail oder Passwort ist nicht korrekt.")
        return
      }
      // An app waits for access: the API answers with its consent page.
      if (result.data?.redirect && result.data.url) {
        window.location.replace(result.data.url)
        return
      }
      if (!result.data?.user) throw new Error("Missing authenticated user")
      window.location.replace("/")
    } catch {
      setError("Anmeldung ist gerade nicht möglich. Bitte versuche es erneut.")
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  return (
    <div className={cn("flex flex-col gap-6", className)} {...props}>
      <Card>
        <CardHeader>
          <CardTitle><h1>Anmelden</h1></CardTitle>
          <CardDescription>
            {connecting ? "Melde dich an, um eine App mit deiner Buchhaltung zu verbinden." : "Melde dich mit deinem OpenFibu-Konto an."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} aria-busy={busy}>
            <FieldGroup>
              <Field data-disabled={busy || undefined} data-invalid={invalid || undefined}>
                <FieldLabel htmlFor="email">E-Mail</FieldLabel>
                <Input
                  id="email"
                  name="email"
                  type="email"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder="name@beispiel.de"
                  disabled={busy}
                  aria-invalid={invalid || undefined}
                  aria-describedby={error ? "login-error" : undefined}
                  onChange={() => setError(null)}
                  required
                />
              </Field>
              <Field data-disabled={busy || undefined} data-invalid={invalid || undefined}>
                <div className="flex items-center gap-2">
                  <FieldLabel htmlFor="password">Passwort</FieldLabel>
                  {passwordReset && (
                    <Link href="/reset-password" className="ml-auto rounded-sm text-sm underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50">
                      Passwort vergessen?
                    </Link>
                  )}
                </div>
                <Input id="password" name="password" type="password" autoComplete="current-password"
                  maxLength={128} disabled={busy} aria-invalid={invalid || undefined}
                  aria-describedby={error ? "login-error" : undefined} onChange={() => setError(null)} required />
              </Field>
              {error && <Alert id="login-error" variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
              <Field>
                <Button type="submit" disabled={busy}>
                  {busy && <Spinner data-icon="inline-start" aria-label="Anmeldung läuft" />}
                  {busy ? "Wird angemeldet…" : "Anmelden"}
                </Button>
              </Field>
            </FieldGroup>
          </form>
        </CardContent>
      </Card>
    </div>
  )
}
