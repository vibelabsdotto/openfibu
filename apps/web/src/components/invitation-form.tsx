"use client"

import { useRef, useState, type FormEvent } from "react"
import Link from "next/link"
import { cn } from "cn"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"

const TOKEN_PATTERN = "vai_[0-9a-f]{64}"
const TOKEN_ERROR = "Bitte den vollständigen Einladungscode eingeben: vai_ gefolgt von genau 64 Zeichen aus 0–9 und a–f."
const PASSWORD_ERROR = "Das Passwort muss 12 bis 128 Zeichen lang sein."
const UNCONFIRMED_ERROR = "Die Annahme konnte nicht bestätigt werden. Bitte prüfe zuerst die Anmeldung mit deiner eingeladenen E-Mail und dem gewählten Passwort. Falls das nicht klappt, kläre den Kontostand mit der einladenden Person, bevor du erneut sendest."

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

export function InvitationForm({ className, ...props }: React.ComponentProps<"div">) {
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
    const token = data.get("token")
    const password = data.get("password")
    const validToken = typeof token === "string" && token.length === 68 && /^vai_[0-9a-f]{64}$/.test(token)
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
        referrerPolicy: "no-referrer",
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
          setTokenError("Diese Einladung ist ungültig, abgelaufen oder bereits verwendet. Bitte prüfe den Code oder frage die einladende Person nach einer neuen Einladung.")
        } else if (response.status === 401 || response.status === 403) {
          setError("Die Anfrage wurde aus Sicherheitsgründen abgelehnt. Bitte öffne diese Seite über die reguläre VibeAccounting-Adresse.")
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
      form.reset()
      data.delete("token")
      data.delete("password")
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
            {email ? "Dein VibeAccounting-Konto ist eingerichtet."
              : "Gib deinen Einladungscode ein und lege dein Passwort für VibeAccounting fest."}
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
                    pattern={TOKEN_PATTERN} minLength={68} required disabled={disabled}
                    aria-invalid={!!tokenError || undefined}
                    aria-describedby={tokenError ? "invitation-token-hint invitation-token-error" : "invitation-token-hint"}
                    onChange={() => { setTokenError(null); setError(null) }}
                  />
                  <FieldDescription id="invitation-token-hint">
                    Nur den Code eingeben, keinen Link. Er beginnt mit vai_ und enthält danach 64 Zeichen aus 0–9 und a–f.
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
