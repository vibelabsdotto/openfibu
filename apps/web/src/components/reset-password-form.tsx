"use client"

import { useRef, useState, type FormEvent } from "react"
import Link from "@/lib/navigation"
import { cn } from "cn"
import { SetupGuideLink } from "@/components/setup-guide-link"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { authClient } from "@/lib/auth-client"

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function ResetCard({ title, description, children, footer = true }: {
  title: string
  description: string
  children: React.ReactNode
  footer?: boolean
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle><h1>{title}</h1></CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>{children}</CardContent>
      {footer && (
        <CardFooter>
          <Link href="/sign-in" className={cn(buttonVariants({ variant: "link" }), "w-full")}>Zur Anmeldung</Link>
        </CardFooter>
      )}
    </Card>
  )
}

/** Step 1: ask for the address. The answer never says whether an account exists. */
export function RequestResetForm() {
  const submitting = useRef(false)
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)
  const [emailError, setEmailError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting.current || sent) return
    const email = String(new FormData(event.currentTarget).get("email") ?? "").trim()
    if (!EMAIL_RE.test(email) || email.length > 320) {
      setEmailError("Prüfe die E-Mail-Adresse.")
      return
    }
    submitting.current = true
    setBusy(true)
    setEmailError(null)
    setError(null)
    try {
      const result = await authClient.requestPasswordReset({ email })
      if (result.error) {
        setError(result.error.status === 429
          ? "Zu viele Anfragen. Warte eine Viertelstunde und versuche es dann noch einmal."
          : result.error.status === 400 && result.error.code === "RESET_PASSWORD_DISABLED"
            ? "Passwort zurücksetzen ist auf diesem Server nicht eingerichtet."
            : result.error.status === 400
              ? "Prüfe die E-Mail-Adresse."
              : "Das hat gerade nicht geklappt. Versuche es gleich noch einmal.")
        return
      }
      setSent(true)
    } catch {
      setError("Das hat gerade nicht geklappt. Prüfe deine Verbindung und versuche es noch einmal.")
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  if (sent) {
    return (
      <ResetCard title="E-Mail unterwegs" description="Schau in dein Postfach.">
        <Alert role="status">
          <AlertDescription>
            Gibt es zu dieser Adresse ein Konto, bekommst du gleich eine E-Mail mit einem Link. Er gilt eine Stunde.
          </AlertDescription>
        </Alert>
      </ResetCard>
    )
  }

  return (
    <ResetCard title="Passwort vergessen" description="Wir schicken dir einen Link, mit dem du ein neues Passwort festlegst.">
      <form onSubmit={handleSubmit} noValidate aria-busy={busy}>
        <FieldGroup>
          <Field data-disabled={busy || undefined} data-invalid={!!emailError || undefined}>
            <FieldLabel htmlFor="reset-email">E-Mail</FieldLabel>
            <Input
              id="reset-email" name="email" type="email" autoComplete="username" autoCapitalize="none" spellCheck={false}
              maxLength={320} placeholder="name@beispiel.de" disabled={busy} required
              aria-invalid={!!emailError || undefined}
              aria-describedby={emailError ? "reset-email-error" : undefined}
              onChange={() => { setEmailError(null); setError(null) }}
            />
            {emailError && <FieldError id="reset-email-error">{emailError}</FieldError>}
          </Field>
          {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
          <Field>
            <Button type="submit" disabled={busy}>
              {busy && <Spinner data-icon="inline-start" aria-hidden />}
              {busy ? "Wird gesendet…" : "Link anfordern"}
            </Button>
          </Field>
        </FieldGroup>
      </form>
    </ResetCard>
  )
}

/** Step 2: set the new password with the token from the mail link. */
export function SetPasswordForm({ token }: { token: string }) {
  const submitting = useRef(false)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [invalidLink, setInvalidLink] = useState(false)
  const [unconfirmed, setUnconfirmed] = useState(false)
  const [passwordError, setPasswordError] = useState<string | null>(null)
  const [repeatError, setRepeatError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const disabled = busy || unconfirmed

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting.current || unconfirmed || done) return
    const form = event.currentTarget
    const data = new FormData(form)
    const password = String(data.get("password") ?? "")
    const repeat = String(data.get("repeat") ?? "")
    const validPassword = password.length >= 12 && password.length <= 128
    setPasswordError(validPassword ? null : "12 bis 128 Zeichen.")
    setRepeatError(validPassword && password !== repeat ? "Die Passwörter stimmen nicht überein." : null)
    setError(null)
    if (!validPassword || password !== repeat) return
    submitting.current = true
    setBusy(true)
    try {
      const result = await authClient.resetPassword({ newPassword: password, token })
      if (result.error) {
        if (result.error.status === 400 && (result.error.code === "INVALID_TOKEN" || result.error.code === "USER_NOT_FOUND")) {
          setInvalidLink(true)
        } else if (result.error.status === 429) {
          setError("Zu viele Versuche. Warte eine Minute und versuche es dann noch einmal.")
        } else if (result.error.status === 400) {
          setPasswordError("12 bis 128 Zeichen.")
        } else {
          // A lost answer can follow a saved password. Never resend automatically.
          setUnconfirmed(true)
          setError("Die Änderung ließ sich nicht bestätigen. Melde dich mit dem neuen Passwort an. Klappt das nicht, fordere einen neuen Link an.")
        }
        return
      }
      form.reset()
      setDone(true)
    } catch {
      setUnconfirmed(true)
      setError("Die Änderung ließ sich nicht bestätigen. Melde dich mit dem neuen Passwort an. Klappt das nicht, fordere einen neuen Link an.")
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  if (done) {
    return (
      <ResetCard title="Passwort geändert" description="Alle Sitzungen und API-Tokens dieses Kontos sind beendet. Melde dich mit dem neuen Passwort an." footer={false}>
        <Link href="/sign-in" className={cn(buttonVariants(), "w-full")}>Zur Anmeldung</Link>
      </ResetCard>
    )
  }
  if (invalidLink) return <InvalidResetLink />

  return (
    <ResetCard
      title="Neues Passwort festlegen"
      description="Danach meldest du dich überall neu an. Alle API-Tokens dieses Kontos werden widerrufen, für CLI und Agents legst du neue an."
    >
      <form onSubmit={handleSubmit} noValidate aria-busy={busy}>
        <FieldGroup>
          <Field data-disabled={disabled || undefined} data-invalid={!!passwordError || undefined}>
            <FieldLabel htmlFor="new-password">Neues Passwort</FieldLabel>
            <Input
              id="new-password" name="password" type="password" autoComplete="new-password"
              minLength={12} maxLength={128} required disabled={disabled} autoFocus
              aria-invalid={!!passwordError || undefined}
              aria-describedby="new-password-hint"
              onChange={() => { setPasswordError(null); setError(null) }}
            />
            {passwordError ? <FieldError id="new-password-hint">{passwordError}</FieldError>
              : <FieldDescription id="new-password-hint">12 bis 128 Zeichen.</FieldDescription>}
          </Field>
          <Field data-disabled={disabled || undefined} data-invalid={!!repeatError || undefined}>
            <FieldLabel htmlFor="repeat-password">Passwort wiederholen</FieldLabel>
            <Input
              id="repeat-password" name="repeat" type="password" autoComplete="new-password"
              maxLength={128} required disabled={disabled}
              aria-invalid={!!repeatError || undefined}
              aria-describedby={repeatError ? "repeat-password-error" : undefined}
              onChange={() => { setRepeatError(null); setError(null) }}
            />
            {repeatError && <FieldError id="repeat-password-error">{repeatError}</FieldError>}
          </Field>
          {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
          <Field>
            <Button type="submit" disabled={disabled}>
              {busy && <Spinner data-icon="inline-start" aria-hidden />}
              {busy ? "Wird gespeichert…" : "Passwort speichern"}
            </Button>
          </Field>
        </FieldGroup>
      </form>
    </ResetCard>
  )
}

/** Expired, used or malformed link. */
export function InvalidResetLink() {
  return (
    <ResetCard title="Link nicht mehr gültig" description="Der Link ist abgelaufen, wurde schon benutzt oder ist unvollständig.">
      <Link href="/reset-password" className={cn(buttonVariants(), "w-full")}>Neuen Link anfordern</Link>
    </ResetCard>
  )
}

export function ResetUnavailable() {
  return (
    <ResetCard
      title="Passwort vergessen"
      description="Auf diesem Server ist das Zurücksetzen per E-Mail nicht eingerichtet."
    >
      <p className="text-sm text-muted-foreground">
        OpenFibu kann dir deshalb keinen Link schicken. Wer OpenFibu bei euch betreibt, kann den E-Mail-Versand einrichten. <SetupGuideLink page="e-mail" />
      </p>
    </ResetCard>
  )
}
