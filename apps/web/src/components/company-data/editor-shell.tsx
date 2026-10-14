"use client"

import { createContext, useContext, useEffect, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { cn } from "cn"
import { Badge } from "@/components/ui/badge"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Drawer, DrawerContent, DrawerFooter, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import type { CompanyDataAttempt } from "@/lib/company-data-api"
import { isCompanyDataId } from "@/lib/company-data"
import type { EditorGuard } from "./editor-session"
import { RemovalAction } from "@/components/removal/removal-workflow"
import type { CompanyDataKind, CompanyDataRecord } from "@/lib/company-data"
import type { CompanyDataOwner } from "@/lib/company-data-api"

const FooterContext = createContext<{ target: HTMLDivElement | null; setTarget: (target: HTMLDivElement | null) => void } | null>(null)

export function EditorFooterAction({ children }: { children: ReactNode }) {
  const footer = useContext(FooterContext)
  return footer?.target ? createPortal(children, footer.target) : null
}

export type EditorActions = { onGuard: (guard: EditorGuard) => void; onClose: () => void; onSaved: () => void; onRemoved: (id: string) => void; finalFocus: () => HTMLElement | null | false }
export function EditorDrawer({ title, narrow = false, opener, onClosed, onSaved, onRemoved, finalFocus, children }: {
  title: string; narrow?: boolean; opener: HTMLElement; onClosed: () => void; onSaved: () => void
  onRemoved: (id: string) => void; finalFocus: () => HTMLElement | null | false
  children: (actions: EditorActions) => ReactNode
}) {
  const [footerTarget, setFooterTarget] = useState<HTMLDivElement | null>(null)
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
    <FooterContext.Provider value={{ target: footerTarget, setTarget: setFooterTarget }}>
    <Drawer open={open} swipeDirection="right" onOpenChange={(next, details) => {
      if (!next) { details.cancel(); close() }
    }} onOpenChangeComplete={(next) => { if (!next) onClosed() }}>
      <DrawerContent className={cn("h-dvh w-full max-w-full motion-reduce:transition-none", narrow ? "sm:w-[min(40rem,calc(100vw-3rem))]" : "sm:w-[min(48rem,calc(100vw-3rem))]")}
        finalFocus={() => removed ? finalFocus() : opener.isConnected ? opener : finalFocus()}>
        <DrawerHeader className="gap-2 p-4 sm:px-6">
          <DrawerTitle>{title}</DrawerTitle>
        </DrawerHeader>
        <Separator />
        {children({ onGuard: setGuard, onClose: close, onSaved: () => { setOpen(false); onSaved() }, onRemoved: (id) => { setRemoved(true); setOpen(false); onRemoved(id) }, finalFocus })}
        <AlertDialog open={discard} onOpenChange={setDiscard}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{guard.uncertain ? "Schließen, ohne den Stand zu prüfen?" : "Änderungen verwerfen?"}</AlertDialogTitle>
              <AlertDialogDescription>{guard.uncertain
                ? "Die Daten sind vielleicht schon gespeichert. Speichern bleibt in diesem Browser gesperrt, bis du den gespeicherten Stand geprüft hast. Schließen macht nichts rückgängig."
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
    </FooterContext.Provider>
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
export function EditorFeedback({ error, attempt, busy, onConfirm }: {
  error: string | null; attempt: CompanyDataAttempt | null; busy: boolean; onConfirm: (id?: string) => void
}) {
  const [candidate, setCandidate] = useState("")
  if (!error && !attempt) return null
  return <Alert variant="destructive">
    <AlertTitle>{attempt ? "Speicherung noch nicht bestätigt" : "Speichern fehlgeschlagen"}</AlertTitle>
    <AlertDescription className="min-w-0">
      {error && <p className="break-words">{error}</p>}
      {attempt && <>
        <p>Die Daten sind vielleicht schon gespeichert. Damit nichts doppelt angelegt wird, bleibt Speichern gesperrt, bis du den gespeicherten Stand prüfst. Die Prüfung sendet keine Änderungen.</p>
        {attempt.id ? <p className="break-all">Datensatz-ID: {attempt.id}</p> : <Field data-disabled={busy}>
          <FieldLabel htmlFor="company-data-recovery-id">ID des vorhandenen Datensatzes</FieldLabel>
          <Input id="company-data-recovery-id" value={candidate} disabled={busy} onChange={(event) => setCandidate(event.target.value)} placeholder="UUID aus der Kontakt- oder Produktliste" />
          <FieldDescription>Suche den Eintrag in der Liste und kopiere seine ID über das Aktionsmenü. Bestätigt wird er nur, wenn alle gesendeten Angaben exakt übereinstimmen.</FieldDescription>
        </Field>}
        <EditorFooterAction><Button type="button" variant="outline" disabled={busy || (!attempt.id && !isCompanyDataId(candidate))} className="h-auto min-h-8 whitespace-normal" onClick={() => onConfirm(attempt.id ?? candidate)}>
          {busy && <Spinner data-icon="inline-start" />}Gespeicherten Stand prüfen
        </Button></EditorFooterAction>
      </>}
    </AlertDescription>
  </Alert>
}
export function EditorFooter({ busy, disabled, onClose, label = "Speichern", readOnly = false, removal }: { busy: boolean; disabled: boolean; onClose: () => void; label?: string; readOnly?: boolean; removal?: ReactNode }) {
  const footer = useContext(FooterContext)
  return <><Separator /><DrawerFooter className="flex-row flex-wrap justify-end gap-2 p-4 sm:px-6">
    {removal && <div className="mr-auto empty:hidden">{removal}</div>}
    <div ref={footer?.setTarget} className="flex flex-wrap gap-2 empty:hidden" />
    <Button type="button" variant="outline" disabled={busy} onClick={onClose}>{readOnly ? "Schließen" : "Abbrechen"}</Button>
    {!readOnly && <Button type="submit" disabled={disabled}>{busy && <Spinner data-icon="inline-start" aria-hidden />}{busy ? "Wird gespeichert …" : label}</Button>}
  </DrawerFooter></>
}

export function ArchiveNotice({ record }: { record?: CompanyDataRecord }) {
  if (!record?.archived) return null
  return <Badge variant="secondary" className="w-fit">Archiviert</Badge>
}
export function CompanyRemoval({ kind, record, owner, disabled, onRemoved, finalFocus }: {
  kind: CompanyDataKind; record?: CompanyDataRecord; owner?: CompanyDataOwner; disabled: boolean;
  onRemoved: (id: string) => void; finalFocus: () => HTMLElement | null | false
}) {
  if (!record || !owner || record.archived) return null
  return <RemovalAction key={`${owner.userId}:${owner.tenantId}:${owner.sessionId}:${record.id}`}
    resource={kind} record={record} owner={owner} disabled={disabled}
    label={"display_name" in record ? record.display_name : record.name}
    description="Wird der Eintrag schon verwendet, kann Löschen gesperrt sein. Bestehende Rechnungen und die Historie bleiben unverändert. Das Löschen lässt sich nicht rückgängig machen."
    onRemoved={onRemoved} finalFocus={finalFocus} />
}
