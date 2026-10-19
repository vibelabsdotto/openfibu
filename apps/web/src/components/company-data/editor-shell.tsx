"use client"

import { createContext, useContext, useEffect, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { cn } from "cn"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Drawer, DrawerContent, DrawerFooter, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { MoreHorizontalIcon, Trash2Icon } from "lucide-react"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import type { EditorGuard, EditorSession } from "./editor-session"
import { RemovalAction } from "@/components/removal/removal-workflow"
import type { CompanyDataKind, CompanyDataRecord } from "@/lib/company-data"
import type { CompanyDataOwner } from "@/lib/company-data-api"

const HeaderContext = createContext<HTMLDivElement | null>(null)

export type EditorActions = { onGuard: (guard: EditorGuard) => void; onClose: () => void; onSaved: () => void; onRemoved: (id: string) => void; finalFocus: () => HTMLElement | null | false }
export function EditorDrawer({ title, narrow = false, opener, onClosed, onSaved, onRemoved, finalFocus, children }: {
  title: string; narrow?: boolean; opener: HTMLElement; onClosed: () => void; onSaved: () => void
  onRemoved: (id: string) => void; finalFocus: () => HTMLElement | null | false
  children: (actions: EditorActions) => ReactNode
}) {
  const [headerTarget, setHeaderTarget] = useState<HTMLDivElement | null>(null)
  const [open, setOpen] = useState(true)
  const [removed, setRemoved] = useState(false)
  const [guard, setGuard] = useState<EditorGuard>({ dirty: false, locked: false, uncertain: false })
  const [discard, setDiscard] = useState(false)
  useEffect(() => {
    if (!guard.dirty && !guard.locked && !guard.uncertain) return
    const prevent = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = "" }
    window.addEventListener("beforeunload", prevent)
    return () => window.removeEventListener("beforeunload", prevent)
  }, [guard])
  function close() {
    if (guard.locked) return
    if (guard.dirty || guard.uncertain) setDiscard(true)
    else setOpen(false)
  }
  return (
    <HeaderContext.Provider value={headerTarget}>
    <Drawer open={open} swipeDirection="right" onOpenChange={(next, details) => {
      if (!next) { details.cancel(); close() }
    }} onOpenChangeComplete={(next) => { if (!next) onClosed() }}>
      <DrawerContent className={cn("h-dvh w-full max-w-full motion-reduce:transition-none", narrow ? "sm:w-[min(40rem,calc(100vw-3rem))]" : "sm:w-[min(48rem,calc(100vw-3rem))]")}
        finalFocus={() => removed ? finalFocus() : opener.isConnected ? opener : finalFocus()}>
        <DrawerHeader className="flex-row items-center justify-between gap-2 p-4 sm:px-6">
          <DrawerTitle className="min-w-0">{title}</DrawerTitle>
          <div ref={setHeaderTarget} className="shrink-0 empty:hidden" />
        </DrawerHeader>
        <Separator />
        {children({ onGuard: setGuard, onClose: close, onSaved: () => { setOpen(false); onSaved() }, onRemoved: (id) => { setRemoved(true); setOpen(false); onRemoved(id) }, finalFocus })}
        <AlertDialog open={discard} onOpenChange={setDiscard}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{guard.uncertain ? "Schließen, ohne erneut zu senden?" : "Änderungen verwerfen?"}</AlertDialogTitle>
              <AlertDialogDescription>{guard.uncertain
                ? "Vielleicht ist der Eintrag schon gespeichert. Sieh nach dem Schließen in der Liste nach, bevor du ihn noch einmal anlegst."
                : "Deine ungespeicherten Eingaben gehen verloren. Bereits gespeicherte Daten bleiben unverändert."}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Weiter bearbeiten</AlertDialogCancel>
              <AlertDialogAction variant="destructive" onClick={() => { setDiscard(false); setOpen(false) }}>{guard.uncertain ? "Trotzdem schließen" : "Verwerfen"}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DrawerContent>
    </Drawer>
    </HeaderContext.Provider>
  )
}
export function EditorLoading({ error, retry, close }: { error: string | null; retry: () => void; close: () => void }) {
  return <>
    <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4 sm:p-6">
      {error ? <Alert variant="destructive"><AlertTitle>Daten nicht geladen</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>
        : <div className="flex flex-col gap-6" role="status" aria-label="Daten werden geladen"><Skeleton className="h-10 w-2/3" /><Skeleton className="h-32 w-full" /><Skeleton className="h-64 w-full" /></div>}
    </div>
    <Separator /><DrawerFooter className="flex-row flex-wrap justify-end gap-2 p-4 sm:px-6">{error && <Button type="button" variant="outline" onClick={retry}>Erneut laden</Button>}<Button type="button" variant="outline" onClick={close}>Schließen</Button></DrawerFooter>
  </>
}
/** Unclear outcome: fields stay locked and the submit button resends the same
 * request. Foreign change: reload discards the inputs and shows the stored state. */
export function EditorFeedback({ session }: { session: Pick<EditorSession, "error" | "uncertain" | "stale" | "busy" | "reload"> }) {
  const { error, uncertain, stale, busy, reload } = session
  if (!error) return null
  return <Alert variant="destructive">
    <AlertTitle>{uncertain ? "Speichern nicht bestätigt" : stale ? "Inzwischen geändert" : "Nicht gespeichert"}</AlertTitle>
    <AlertDescription className="flex min-w-0 flex-col items-start gap-3">
      <p className="break-words">{error}{uncertain && " Erneut senden schickt dieselben Angaben noch einmal. Doppelt angelegt wird dabei nichts."}</p>
      {stale && <Button type="button" variant="outline" disabled={busy} onClick={reload}>Neu laden</Button>}
    </AlertDescription>
  </Alert>
}
export function EditorFooter({ busy, disabled, onClose, label = "Speichern", removal }: { busy: boolean; disabled: boolean; onClose: () => void; label?: string; removal?: ReactNode }) {
  const header = useContext(HeaderContext)
  return <><Separator /><DrawerFooter className="flex-row flex-wrap justify-end gap-2 p-4 sm:px-6">
    {removal && header && createPortal(removal, header)}
    <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Abbrechen</Button>
    <Button type="submit" disabled={disabled}>{busy && <Spinner data-icon="inline-start" aria-hidden />}{busy ? "Wird gespeichert …" : label}</Button>
  </DrawerFooter></>
}
export function CompanyRemoval({ kind, record, owner, disabled, onRemoved, finalFocus }: {
  kind: CompanyDataKind; record?: CompanyDataRecord; owner?: CompanyDataOwner; disabled: boolean;
  onRemoved: (id: string) => void; finalFocus: () => HTMLElement | null | false
}) {
  if (!record || !owner || record.archived) return null
  return <RemovalAction key={`${owner.userId}:${owner.tenantId}:${owner.sessionId}:${record.id}`}
    resource={kind} record={record} owner={owner} disabled={disabled}
    label={"display_name" in record ? record.display_name : record.name}
    description="Löschen lässt sich nicht rückgängig machen."
    onRemoved={onRemoved} finalFocus={finalFocus}
    renderTrigger={({ open, disabled: blocked, hint, pending, dialogOpen }) => <DropdownMenu>
      <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon-sm" aria-label="Weitere Aktionen" />}><MoreHorizontalIcon /></DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64 max-w-[calc(100vw-2rem)]" finalFocus={dialogOpen ? false : undefined}>
        <DropdownMenuGroup>
          <DropdownMenuItem variant="destructive" disabled={blocked || pending} onClick={open}><Trash2Icon />Löschen</DropdownMenuItem>
          {pending && <DropdownMenuItem onClick={open}>Löschstatus prüfen</DropdownMenuItem>}
        </DropdownMenuGroup>
        {hint && <p className="px-2 py-1.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">{hint}</p>}
      </DropdownMenuContent>
    </DropdownMenu>} />
}
