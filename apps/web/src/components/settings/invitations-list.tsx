"use client"

import { apiFetch } from "@/lib/changes"
import { useEffect, useState } from "react"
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
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@/components/ui/item"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { formatDateTime } from "@/lib/format"

type Role = "owner" | "member"
type OpenInvitation = { id: string; email: string; role: Role; expiresAt: string }

const ROLE_LABELS: Record<Role, string> = { owner: "Inhaber", member: "Mitglied" }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function parseInvitations(value: unknown): OpenInvitation[] | null {
  if (!isRecord(value) || !Array.isArray(value.invitations)) return null
  const list: OpenInvitation[] = []
  for (const entry of value.invitations) {
    if (!isRecord(entry) || typeof entry.id !== "string" || typeof entry.email !== "string" || typeof entry.expires_at !== "string") continue
    if (entry.role !== "owner" && entry.role !== "member") continue
    list.push({ id: entry.id, email: entry.email, role: entry.role, expiresAt: entry.expires_at })
  }
  return list
}

/** Open invitations with expiry and "Widerrufen". Reloads when `revision` changes. */
export function OpenInvitations({ revision }: { revision: number }) {
  const [invitations, setInvitations] = useState<OpenInvitation[] | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [reload, setReload] = useState(0)
  const [confirm, setConfirm] = useState<OpenInvitation | null>(null)
  const [revoking, setRevoking] = useState(false)
  const [revokeError, setRevokeError] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    apiFetch("/v1/users/invitations", { credentials: "same-origin", cache: "no-store", redirect: "error", signal: controller.signal })
      .then(async (response) => (response.ok ? parseInvitations(await response.json().catch(() => null)) : null))
      .then((list) => {
        if (controller.signal.aborted) return
        setLoadError(list === null)
        setInvitations(list ?? [])
      })
      .catch(() => {
        if (controller.signal.aborted) return
        setLoadError(true)
        setInvitations([])
      })
    return () => controller.abort()
  }, [revision, reload])

  async function revoke(target: OpenInvitation) {
    if (revoking) return
    setRevoking(true)
    setRevokeError(null)
    try {
      const response = await apiFetch(`/v1/users/invitations/${encodeURIComponent(target.id)}`, {
        method: "DELETE",
        credentials: "same-origin",
        cache: "no-store",
      })
      const result: unknown = await response.json().catch(() => null)
      if (!response.ok) {
        const code = isRecord(result) && typeof result.error === "string" ? result.error : null
        if (code === "not_found" || response.status === 404) {
          setRevokeError("Diese Einladung gibt es nicht mehr. Sie wurde schon angenommen oder widerrufen.")
          setReload((value) => value + 1)
        } else if (code === "owner_only" || response.status === 403) {
          setRevokeError("Das darf nur ein aktiver Inhaber.")
        } else {
          setRevokeError("Das hat nicht geklappt. Lade die Seite neu und prüfe die Liste.")
        }
        return
      }
      if (!isRecord(result) || result.id !== target.id || result.revoked !== true) {
        setRevokeError("Der Widerruf wurde nicht bestätigt. Lade die Seite neu und prüfe die Liste.")
        return
      }
      setConfirm(null)
      setReload((value) => value + 1)
      toast.add({ title: `Einladung für ${target.email} widerrufen`, type: "success", timeout: 4000 })
    } catch {
      setRevokeError("Das hat nicht geklappt. Prüfe deine Verbindung und lade die Seite neu, bevor du es noch einmal versuchst.")
    } finally {
      setRevoking(false)
    }
  }

  if (invitations === null) return null
  if (loadError) {
    return (
      <Alert variant="destructive">
        <AlertDescription className="flex flex-wrap items-center gap-3">
          Die offenen Einladungen ließen sich nicht laden.
          <Button variant="outline" size="sm" onClick={() => setReload((value) => value + 1)}>Erneut laden</Button>
        </AlertDescription>
      </Alert>
    )
  }
  if (invitations.length === 0) return null

  return (
    <section aria-labelledby="invitations-title" className="flex min-w-0 flex-col gap-3">
      <h3 id="invitations-title" className="text-sm font-medium">Offene Einladungen</h3>
      <ItemGroup className="gap-0 overflow-hidden rounded-xl bg-card ring-1 ring-foreground/10">
        {invitations.map((entry, index) => (
          <Item key={entry.id} className={cn("rounded-none px-4", index > 0 && "border-t-border")}>
            <ItemContent className="min-w-0">
              <ItemTitle className="w-full"><span className="break-all">{entry.email}</span></ItemTitle>
              <ItemDescription className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <Badge variant="secondary">{ROLE_LABELS[entry.role]}</Badge>
                <span className="text-xs">Gültig bis {formatDateTime(entry.expiresAt)}</span>
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Button variant="outline" size="sm" onClick={() => { setRevokeError(null); setConfirm(entry) }}>Widerrufen</Button>
            </ItemActions>
          </Item>
        ))}
      </ItemGroup>

      <AlertDialog
        open={confirm !== null}
        onOpenChange={(open, details) => {
          if (!open && revoking) { details.cancel(); return }
          if (!open) setConfirm(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Einladung für {confirm?.email} widerrufen?</AlertDialogTitle>
            <AlertDialogDescription>
              Der Einladungslink funktioniert danach nicht mehr. Du kannst die Person später neu einladen.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {revokeError && <Alert variant="destructive"><AlertDescription>{revokeError}</AlertDescription></Alert>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={revoking}>Abbrechen</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={revoking}
              onClick={(event) => {
                event.preventDefault()
                if (confirm) void revoke(confirm)
              }}
            >
              {revoking && <Spinner data-icon="inline-start" aria-hidden />}
              Widerrufen
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
