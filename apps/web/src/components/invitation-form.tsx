"use client"

import { useRef, useState, type FormEvent } from "react"
import Link from "@/lib/navigation"
import { cn } from "cn"
import { authClient } from "@/lib/auth-client"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"

const TOKEN_ERROR = "Code unvollständig. Kopiere den ganzen Link oder Code aus deiner Einladung."
const PASSWORD_ERROR = "Das Passwort muss 12 bis 128 Zeichen lang sein."
const UNCONFIRMED_ERROR = "Die Annahme konnte nicht bestätigt werden. Bitte prüfe zuerst die Anmeldung mit deiner eingeladenen E-Mail und dem gewählten Passwort. Falls das nicht klappt, kläre den Kontostand mit der einladenden Person, bevor du erneut sendest."

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

/** Accepts the bare code or the full invitation link. */
function invitationCode(value: string): string {
  const trimmed = value.trim()
  const match = /[?&]code=([^&#\s]+)/.exec(trimmed)
  if (!match) return trimmed
  try {
    return decodeURIComponent(match[1])
  } catch {
    return match[1]
  }
}

export function InvitationForm({ code, className, ...props }: React.ComponentProps<"div"> & { code?: string }) {
  const submitting = useRef(false)
  const [busy, setBusy] = useState(false)
  const [unconfirmed, setUnconfirmed] = useState(false)
  const [email, setEmail] = useState<string | null>(null)
  const [tokenError, setTokenError] = useState<string | null>(null)
  const [passwordError, setPasswordError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const disabled = busy || unconfirmed

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting.current || unconfirmed || email) return
    const form = event.currentTarget
    // Read the native fields at submission, including vault autofill without change events.
    const data = new FormData(form)
    const rawToken = data.get("token")
    const token = typeof rawToken === "string" ? invitationCode(rawToken) : ""
    const password = data.get("password")
    const validToken = token.length === 68 && /^vai_[0-9a-f]{64}$/.test(token)
    const validPassword = typeof password === "string" && password.length >= 12 && password.length <= 128
    setTokenError(validToken ? null : TOKEN_ERROR)
    setPasswordError(validPassword ? null : PASSWORD_ERROR)
    setError(null)
    if (!validToken || !validPassword) {
      const input = form.elements.namedItem(!validToken ? "token" : "password")
      if (input instanceof HTMLInputElement) input.focus()
      return
    }

    submitting.current = true
    setBusy(true)
    try {
      const response = await fetch("/v1/users/accept-invitation", {
        method: "POST",
        credentials: "same-origin",
        mode: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password }),
      })
      const result: unknown = await response.json().catch(() => null)
      if (!response.ok) {
        if (response.status >= 500 || response.status === 408) {
          setUnconfirmed(true)
          setError(UNCONFIRMED_ERROR)
        } else if (response.status === 429) {
          setError("Zu viele Versuche. Bitte warte einen Moment, bevor du die Einladung erneut annimmst.")
        } else if (response.status === 400 && isRecord(result) && result.error === "invalid_invitation") {
          setTokenError("Diese Einladung ist ungültig, abgelaufen oder schon verwendet. Frag die einladende Person nach einer neuen.")
        } else if (response.status === 401 || response.status === 403) {
          setError("Die Anfrage wurde aus Sicherheitsgründen abgelehnt. Bitte öffne diese Seite über die reguläre OpenFibu-Adresse.")
        } else if (response.status === 400 || response.status === 422) {
          setError("Die Angaben wurden abgelehnt. Bitte prüfe den Einladungscode und die Passwortlänge.")
        } else {
          setError("Die Einladung konnte nicht angenommen werden. Bitte wende dich an die einladende Person.")
        }
        return
      }
      if (!isRecord(result) || typeof result.id !== "string" || !result.id ||
        typeof result.email !== "string" || result.email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result.email)) {
        setUnconfirmed(true)
        setError(UNCONFIRMED_ERROR)
        return
      }
      // Straight into the app, a new company continues with its setup there.
      // Without a sign-in the login page takes over.
      const signedIn = await authClient.signIn.email({ email: result.email, password }).catch(() => null)
      form.reset()
      data.delete("token")
      data.delete("password")
      if (signedIn?.data?.user) { window.location.replace("/"); return }
      setEmail(result.email)
    } catch {
      // A lost response can follow a committed redemption. Never retry this write automatically.
      setUnconfirmed(true)
      setError(UNCONFIRMED_ERROR)
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  return (
    <div className={cn("flex flex-col gap-6", className)} {...props}>
      <Card>
        <CardHeader>
          <CardTitle><h1>{email ? "Einladung angenommen" : "Einladung annehmen"}</h1></CardTitle>
          <CardDescription>
            {email ? "Dein OpenFibu-Konto ist eingerichtet."
              : code ? "Lege dein Passwort für OpenFibu fest." : "Füge deinen Einladungscode ein und lege dein Passwort fest."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {email ? (
            <Alert role="status">
              <AlertDescription className="break-all">
                Du kannst dich jetzt mit {email} und deinem gewählten Passwort anmelden.
              </AlertDescription>
            </Alert>
          ) : (
            <form method="post" action="/accept-invitation" onSubmit={handleSubmit} noValidate aria-busy={busy}>
              <FieldGroup>
                <Field data-disabled={disabled || undefined} data-invalid={!!tokenError || undefined}>
                  <FieldLabel htmlFor="token">Einladungscode</FieldLabel>
                  <Input
                    id="token" name="token" type="text" autoComplete="off" autoCapitalize="none" spellCheck={false}
                    defaultValue={code} required disabled={disabled}
                    aria-invalid={!!tokenError || undefined}
                    aria-describedby={tokenError ? "invitation-token-hint invitation-token-error" : "invitation-token-hint"}
                    onChange={() => { setTokenError(null); setError(null) }}
                  />
                  <FieldDescription id="invitation-token-hint">
                    {code ? "Aus deinem Einladungslink übernommen." : "Code oder Link aus deiner Einladung einfügen."}
                  </FieldDescription>
                  {tokenError && <FieldError id="invitation-token-error">{tokenError}</FieldError>}
                </Field>
                <Field data-disabled={disabled || undefined} data-invalid={!!passwordError || undefined}>
                  <FieldLabel htmlFor="password">Neues Passwort</FieldLabel>
                  <Input
                    id="password" name="password" type="password" autoComplete="new-password"
                    minLength={12} maxLength={128} required disabled={disabled}
                    aria-invalid={!!passwordError || undefined}
                    aria-describedby={passwordError ? "invitation-password-hint invitation-password-error" : "invitation-password-hint"}
                    onChange={() => { setPasswordError(null); setError(null) }}
                  />
                  <FieldDescription id="invitation-password-hint">12 bis 128 Zeichen.</FieldDescription>
                  {passwordError && <FieldError id="invitation-password-error">{passwordError}</FieldError>}
                </Field>
                {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
                <Field>
                  <Button type="submit" disabled={disabled} className="h-auto min-h-8 whitespace-normal">
                    {busy && <Spinner data-icon="inline-start" aria-label="Einladung wird angenommen" />}
                    {busy ? "Wird angenommen…" : "Einladung annehmen"}
                  </Button>
                </Field>
              </FieldGroup>
            </form>
          )}
        </CardContent>
        <CardFooter>
          <Link href="/sign-in" className={cn(buttonVariants({ variant: "link" }), "w-full")}>
            Zur Anmeldung
          </Link>
        </CardFooter>
      </Card>
    </div>
  )
}
