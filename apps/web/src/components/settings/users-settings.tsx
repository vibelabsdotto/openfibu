"use client"

import { useEffect, useRef, useState } from "react"
import { MailPlusIcon, UsersIcon } from "lucide-react"
import { cn } from "cn"
import { CopyField } from "@/components/settings/copy-field"
import { OpenInvitations } from "@/components/settings/invitations-list"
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
import { Drawer, DrawerContent, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet, FieldTitle } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@/components/ui/item"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { authClient } from "@/lib/auth-client"
import { formatDate, formatDateTime } from "@/lib/format"

type Role = "owner" | "member"
type TenantUser = { id: string; email: string; name: string; role: Role; disabled: boolean; createdAt: string }
type Invitation = { email: string; link: string; expiresAt: string }

export const ROLE_LABELS: Record<Role, string> = { owner: "Inhaber", member: "Mitglied" }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function parseUsers(value: unknown): TenantUser[] | null {
  if (!isRecord(value) || !Array.isArray(value.users)) return null
  const users: TenantUser[] = []
  for (const entry of value.users) {
    if (!isRecord(entry) || typeof entry.id !== "string" || typeof entry.email !== "string") continue
    if (entry.role !== "owner" && entry.role !== "member") continue
    users.push({
      id: entry.id,
      email: entry.email,
      name: typeof entry.name === "string" ? entry.name : "",
      role: entry.role,
      disabled: entry.disabled === true,
      createdAt: typeof entry.created_at === "string" ? entry.created_at : "",
    })
  }
  return users
}

function errorCode(value: unknown): string | null {
  return isRecord(value) && typeof value.error === "string" ? value.error : null
}

export function UsersSettings() {
  const session = authClient.useSession()
  // A 401 empties the session. Any other failed check keeps the confirmed one.
  const data: unknown = session.data
  const user = isRecord(data) && isRecord(data.user) ? data.user : null
  const userId = user && typeof user.id === "string" ? user.id : null
  const role = user?.role === "owner" || user?.role === "member" ? user.role : null

  if (session.isPending) {
    return (
      <UsersSection>
        <div role="status" className="flex flex-col gap-2">
          <span className="sr-only">Benutzer werden geladen</span>
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      </UsersSection>
    )
  }
  if (!userId || !role) {
    return (
      <UsersSection>
        <Alert variant="destructive"><AlertDescription>Deine Anmeldung ließ sich nicht bestätigen. Lade die Seite neu.</AlertDescription></Alert>
      </UsersSection>
    )
  }
  if (role !== "owner") {
    return (
      <UsersSection>
        <Alert><AlertDescription>Benutzer einladen und deaktivieren kann nur ein Inhaber.</AlertDescription></Alert>
      </UsersSection>
    )
  }
  return <UserManagement key={userId} currentUserId={userId} />
}

function UsersSection({ action, children }: { action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section aria-labelledby="users-title" className="flex min-w-0 flex-col gap-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 id="users-title" className="text-lg font-semibold">Benutzer</h2>
          <p className="text-sm text-muted-foreground">Wer sich bei OpenFibu anmelden kann.</p>
        </div>
        {action}
      </header>
      {children}
    </section>
  )
}

function UserManagement({ currentUserId }: { currentUserId: string }) {
  const [users, setUsers] = useState<TenantUser[] | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [revision, setRevision] = useState(0)
  const [inviting, setInviting] = useState(false)
  const [confirm, setConfirm] = useState<TenantUser | null>(null)
  const [updating, setUpdating] = useState(false)
  const [updateError, setUpdateError] = useState<string | null>(null)
  const inviteButton = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const controller = new AbortController()
    fetch("/v1/users", { credentials: "same-origin", cache: "no-store", redirect: "error", signal: controller.signal })
      .then(async (response) => (response.ok ? parseUsers(await response.json().catch(() => null)) : null))
      .then((list) => {
        if (controller.signal.aborted) return
        setLoadError(list === null)
        setUsers(list ?? [])
      })
      .catch(() => {
        if (controller.signal.aborted) return
        setLoadError(true)
        setUsers([])
      })
    return () => controller.abort()
  }, [revision])

  async function setDisabled(target: TenantUser, disabled: boolean) {
    if (updating) return
    setUpdating(true)
    setUpdateError(null)
    try {
      const response = await fetch(`/v1/users/${encodeURIComponent(target.id)}`, {
        method: "PATCH",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ disabled }),
      })
      const result: unknown = await response.json().catch(() => null)
      if (!response.ok) {
        const code = errorCode(result)
        setUpdateError(
          code === "last_owner" ? "Der letzte aktive Inhaber lässt sich nicht deaktivieren. Mach zuerst jemand anderen zum Inhaber."
            : code === "cannot_change_self" ? "Dein eigenes Konto kannst du hier nicht deaktivieren."
            : code === "owner_only" || response.status === 403 ? "Das darf nur ein aktiver Inhaber."
            : code === "not_found" ? "Diesen Benutzer gibt es nicht mehr. Lade die Seite neu."
            : "Das hat nicht geklappt. Lade die Seite neu und prüfe die Liste.",
        )
        return
      }
      setConfirm(null)
      setRevision((value) => value + 1)
      const label = target.name || target.email
      toast.add({ title: disabled ? `${label} deaktiviert` : `${label} wieder aktiv`, type: "success", timeout: 4000 })
    } catch {
      setUpdateError("Das hat nicht geklappt. Prüfe deine Verbindung und lade die Seite neu, bevor du es noch einmal versuchst.")
    } finally {
      setUpdating(false)
    }
  }

  return (
    <UsersSection
      action={
        <Button ref={inviteButton} onClick={() => setInviting(true)}>
          <MailPlusIcon data-icon="inline-start" />
          Benutzer einladen
        </Button>
      }
    >
      {loadError && (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center gap-3">
            Die Benutzer ließen sich nicht laden.
            <Button variant="outline" size="sm" onClick={() => { setUsers(null); setRevision((value) => value + 1) }}>Erneut laden</Button>
          </AlertDescription>
        </Alert>
      )}
      {users === null ? (
        <div role="status" className="flex flex-col gap-2">
          <span className="sr-only">Benutzer werden geladen</span>
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      ) : users.length === 0 ? (
        !loadError && (
          <Empty className="border border-dashed">
            <EmptyHeader>
              <EmptyMedia variant="icon"><UsersIcon /></EmptyMedia>
              <EmptyTitle>Keine Benutzer gefunden</EmptyTitle>
              <EmptyDescription>Lade die Seite neu.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        )
      ) : (
        <ItemGroup className="gap-0 overflow-hidden rounded-xl bg-card ring-1 ring-foreground/10">
          {users.map((entry, index) => {
            const self = entry.id === currentUserId
            return (
              <Item key={entry.id} className={cn("rounded-none px-4", index > 0 && "border-t-border")}>
                <ItemContent className="min-w-0">
                  <ItemTitle className={cn("w-full flex-wrap", entry.disabled && "text-muted-foreground")}>
                    <span className="truncate">{entry.name || entry.email}</span>
                    {self && <Badge variant="outline">Du</Badge>}
                  </ItemTitle>
                  <ItemDescription className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    {entry.name && <span className="break-all">{entry.email}</span>}
                    <Badge variant="secondary">{ROLE_LABELS[entry.role]}</Badge>
                    {entry.disabled && <Badge variant="outline">Deaktiviert</Badge>}
                    {entry.createdAt && <span className="text-xs">seit {formatDate(entry.createdAt)}</span>}
                  </ItemDescription>
                </ItemContent>
                {!self && (
                  <ItemActions>
                    <Button variant="outline" size="sm" onClick={() => { setUpdateError(null); setConfirm(entry) }}>
                      {entry.disabled ? "Aktivieren" : "Deaktivieren"}
                    </Button>
                  </ItemActions>
                )}
              </Item>
            )
          })}
        </ItemGroup>
      )}

      <OpenInvitations revision={revision} />

      <InviteDrawer
        open={inviting}
        onOpenChange={setInviting}
        opener={inviteButton}
        onInvited={() => setRevision((value) => value + 1)}
      />

      <AlertDialog
        open={confirm !== null}
        onOpenChange={(open, details) => {
          if (!open && updating) { details.cancel(); return }
          if (!open) setConfirm(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm?.disabled ? `${confirm?.name || confirm?.email} wieder aktivieren?` : `${confirm?.name || confirm?.email} deaktivieren?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm?.disabled
                ? "Die Person kann sich danach wieder anmelden. Früher widerrufene API-Tokens bleiben widerrufen."
                : "Die Person wird sofort abgemeldet, und ihre API-Tokens werden widerrufen. Du kannst sie später wieder aktivieren."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {updateError && <Alert variant="destructive"><AlertDescription>{updateError}</AlertDescription></Alert>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={updating}>Abbrechen</AlertDialogCancel>
            <AlertDialogAction
              variant={confirm?.disabled ? "default" : "destructive"}
              disabled={updating}
              onClick={(event) => {
                event.preventDefault()
                if (confirm) void setDisabled(confirm, !confirm.disabled)
              }}
            >
              {updating && <Spinner data-icon="inline-start" aria-hidden />}
              {confirm?.disabled ? "Aktivieren" : "Deaktivieren"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </UsersSection>
  )
}

function InviteDrawer({ open, onOpenChange, opener, onInvited }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  opener: React.RefObject<HTMLButtonElement | null>
  onInvited: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [role, setRole] = useState<Role>("member")
  const [emailError, setEmailError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [invitation, setInvitation] = useState<Invitation | null>(null)

  function reset() {
    setRole("member")
    setEmailError(null)
    setError(null)
    setInvitation(null)
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const data = new FormData(event.currentTarget)
    const email = String(data.get("email") ?? "").trim()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 320) {
      setEmailError("Prüfe die E-Mail-Adresse.")
      return
    }
    setBusy(true)
    setEmailError(null)
    setError(null)
    try {
      const response = await fetch("/v1/users/invite", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, role }),
      })
      const result: unknown = await response.json().catch(() => null)
      if (!response.ok) {
        const code = errorCode(result)
        if (code === "user_exists") setEmailError("Für diese E-Mail gibt es schon ein Konto.")
        else if (code === "bad_email" || response.status === 400) setEmailError("Prüfe die E-Mail-Adresse.")
        else if (response.status === 403) setError("Einladen darf nur ein aktiver Inhaber.")
        else setError("Die Einladung ließ sich nicht erstellen. Versuche es noch einmal.")
        return
      }
      if (!isRecord(result) || typeof result.invite_token !== "string" || typeof result.email !== "string" || typeof result.expires_at !== "string") {
        setError("Die Einladung wurde nicht bestätigt. Lade die Seite neu, bevor du es noch einmal versuchst.")
        return
      }
      const link = `${window.location.origin}/accept-invitation?code=${encodeURIComponent(result.invite_token)}`
      setInvitation({ email: result.email, link, expiresAt: result.expires_at })
      onInvited()
    } catch {
      setError("Die Einladung wurde nicht bestätigt. Prüfe deine Verbindung und lade die Seite neu, bevor du es noch einmal versuchst.")
    } finally {
      setBusy(false)
    }
  }

  return (
    <Drawer
      open={open}
      swipeDirection="right"
      onOpenChange={(next, details) => {
        if (!next && busy) { details.cancel(); return }
        onOpenChange(next)
      }}
      onOpenChangeComplete={(next) => { if (!next) reset() }}
    >
      <DrawerContent
        className="h-dvh w-full max-w-full sm:w-[min(32rem,calc(100vw-3rem))] motion-reduce:transition-none"
        finalFocus={() => opener.current?.isConnected ? opener.current : document.getElementById("settings-title")}
      >
        {invitation ? (
          <>
            <DrawerHeader className="p-4 sm:p-6">
              <DrawerTitle>Einladung erstellt</DrawerTitle>
              <DrawerDescription>Für {invitation.email}</DrawerDescription>
            </DrawerHeader>
            <Separator />
            <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-4 sm:p-6">
              <Field>
                <FieldLabel htmlFor="invite-link">Einladungslink</FieldLabel>
                <CopyField id="invite-link" value={invitation.link} label="Einladungslink" />
                <FieldDescription>
                  Gültig bis {formatDateTime(invitation.expiresAt)}, einmal verwendbar. OpenFibu verschickt keine E-Mail, schick den Link selbst.
                </FieldDescription>
              </Field>
              <Alert>
                <AlertDescription>Der Link wird nur jetzt angezeigt. Geht er verloren, widerrufe die Einladung unter „Offene Einladungen“ und lade neu ein.</AlertDescription>
              </Alert>
            </div>
            <Separator />
            <DrawerFooter className="flex-row flex-wrap justify-end gap-2 p-4 sm:px-6">
              <Button onClick={() => onOpenChange(false)}>Fertig</Button>
            </DrawerFooter>
          </>
        ) : (
          <form onSubmit={handleSubmit} noValidate aria-busy={busy} className="flex min-h-0 flex-1 flex-col">
            <DrawerHeader className="p-4 sm:p-6">
              <DrawerTitle>Benutzer einladen</DrawerTitle>
              <DrawerDescription>Du bekommst einen Link, mit dem die Person ihr Passwort festlegt.</DrawerDescription>
            </DrawerHeader>
            <Separator />
            <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-4 sm:p-6">
              <FieldGroup>
                <Field data-disabled={busy || undefined} data-invalid={!!emailError || undefined}>
                  <FieldLabel htmlFor="invite-email">E-Mail</FieldLabel>
                  <Input
                    id="invite-email" name="email" type="email" autoComplete="off" autoCapitalize="none" spellCheck={false}
                    maxLength={320} placeholder="name@beispiel.de" disabled={busy} autoFocus
                    aria-invalid={!!emailError || undefined}
                    aria-describedby={emailError ? "invite-email-error" : undefined}
                    onChange={() => setEmailError(null)}
                  />
                  {emailError && <FieldError id="invite-email-error">{emailError}</FieldError>}
                </Field>
                <FieldSet disabled={busy}>
                  <FieldLegend variant="label">Rolle</FieldLegend>
                  <RadioGroup value={role} onValueChange={(value) => { if (value === "owner" || value === "member") setRole(value) }}>
                    <FieldLabel htmlFor="invite-role-member">
                      <Field orientation="horizontal">
                        <FieldContent>
                          <FieldTitle>Mitglied</FieldTitle>
                          <FieldDescription>Arbeitet mit Rechnungen, Belegen, Umsätzen und Buchungen.</FieldDescription>
                        </FieldContent>
                        <RadioGroupItem id="invite-role-member" value="member" />
                      </Field>
                    </FieldLabel>
                    <FieldLabel htmlFor="invite-role-owner">
                      <Field orientation="horizontal">
                        <FieldContent>
                          <FieldTitle>Inhaber</FieldTitle>
                          <FieldDescription>Zusätzlich Benutzer verwalten, Monate sperren und exportieren.</FieldDescription>
                        </FieldContent>
                        <RadioGroupItem id="invite-role-owner" value="owner" />
                      </Field>
                    </FieldLabel>
                  </RadioGroup>
                </FieldSet>
                {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
              </FieldGroup>
            </div>
            <Separator />
            <DrawerFooter className="flex-row flex-wrap justify-end gap-2 p-4 sm:px-6">
              <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>Abbrechen</Button>
              <Button type="submit" disabled={busy}>
                {busy && <Spinner data-icon="inline-start" aria-hidden />}
                {busy ? "Wird erstellt…" : "Einladung erstellen"}
              </Button>
            </DrawerFooter>
          </form>
        )}
      </DrawerContent>
    </Drawer>
  )
}
