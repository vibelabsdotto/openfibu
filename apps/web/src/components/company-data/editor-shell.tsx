"use client"

import { useEffect, useState, type ReactNode } from "react"
import { XIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Drawer, DrawerContent, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import type { CompanyDataAttempt } from "@/lib/company-data-api"
import { isCompanyDataId } from "@/lib/company-data"
import type { EditorGuard } from "./editor-session"

export type EditorActions = { onGuard: (guard: EditorGuard) => void; onClose: () => void; onSaved: () => void }
export function EditorDrawer({ title, description, opener, onClosed, onSaved, children }: {
  title: string; description: string; opener: HTMLElement; onClosed: () => void; onSaved: () => void
  children: (actions: EditorActions) => ReactNode
}) {
  const [open, setOpen] = useState(true)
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
    <Drawer open={open} swipeDirection="right" onOpenChange={(next, details) => {
      if (!next) { details.cancel(); close() }
    }} onOpenChangeComplete={(next) => { if (!next) onClosed() }}>
      <DrawerContent className="h-dvh w-full max-w-full sm:w-[min(54rem,calc(100vw-3rem))] motion-reduce:transition-none"
        finalFocus={() => opener.isConnected ? opener : document.getElementById("create-company-data")}>
        <DrawerHeader className="gap-2 p-4 sm:p-6">
          <div className="flex items-start justify-between gap-4">
            <div className="flex min-w-0 flex-col gap-2"><DrawerTitle>{title}</DrawerTitle><DrawerDescription>{description}</DrawerDescription></div>
            <Button type="button" variant="ghost" size="icon" disabled={guard.locked} aria-label="Drawer schließen" onClick={close}><XIcon /></Button>
          </div>
        </DrawerHeader>
        <Separator />
        {children({ onGuard: setGuard, onClose: close, onSaved: () => { setOpen(false); onSaved() } })}
        <AlertDialog open={discard} onOpenChange={setDiscard}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{guard.uncertain ? "Ungeklärten Auftrag schließen?" : "Änderungen verwerfen?"}</AlertDialogTitle>
              <AlertDialogDescription>{guard.uncertain
                ? "Die Daten können bereits gespeichert sein. Der offene Auftrag bleibt in diesem Browser gesperrt, bis der gespeicherte Stand bestätigt wurde. Schließen macht keine Speicherung rückgängig."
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
  )
}
export function EditorLoading({ error, retry, close }: { error: string | null; retry: () => void; close: () => void }) {
  return <>
    <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4 sm:p-6">
      {error ? <Alert variant="destructive"><AlertTitle>Daten nicht geladen</AlertTitle><AlertDescription>{error}<Button type="button" variant="outline" onClick={retry}>Erneut laden</Button></AlertDescription></Alert>
        : <div className="flex flex-col gap-6" role="status" aria-label="Daten werden geladen"><Skeleton className="h-10 w-2/3" /><Skeleton className="h-32 w-full" /><Skeleton className="h-64 w-full" /></div>}
    </div>
    <Separator /><DrawerFooter className="flex-row justify-end p-4 sm:px-6"><Button type="button" variant="outline" onClick={close}>Schließen</Button></DrawerFooter>
  </>
}
export function EditorFeedback({ error, attempt, busy, onConfirm }: {
  error: string | null; attempt: CompanyDataAttempt | null; busy: boolean; onConfirm: (id?: string) => void
}) {
  const [candidate, setCandidate] = useState("")
  if (!error && !attempt) return null
  return <Alert variant={error || attempt ? "destructive" : "default"}>
    <AlertTitle>{attempt ? "Speicherung noch nicht bestätigt" : "Bitte Angaben prüfen"}</AlertTitle>
    <AlertDescription className="min-w-0">
      {error && <p className="break-words">{error}</p>}
      {attempt && <>
        <p>Die Daten können bereits gespeichert sein. Speichern bleibt gesperrt, damit kein doppelter Auftrag entsteht. Das Rücklesen sendet keine Änderungen.</p>
        {attempt.id ? <p className="break-all">Datensatz-ID: {attempt.id}</p> : <Field data-disabled={busy}>
          <FieldLabel htmlFor="company-data-recovery-id">ID des vorhandenen Datensatzes</FieldLabel>
          <Input id="company-data-recovery-id" value={candidate} disabled={busy} onChange={(event) => setCandidate(event.target.value)} placeholder="UUID aus der Kontakt- oder Produktliste" />
          <FieldDescription>Die Anlageantwort fehlt. Erst die Liste prüfen. Nur eine exakte Übereinstimmung aller gesendeten Angaben bestätigt den gewählten Datensatz.</FieldDescription>
        </Field>}
        <Button type="button" variant="outline" disabled={busy || (!attempt.id && !isCompanyDataId(candidate))} className="h-auto min-h-8 whitespace-normal" onClick={() => onConfirm(attempt.id ?? candidate)}>
          {busy && <Spinner data-icon="inline-start" />}Gespeicherten Stand prüfen
        </Button>
      </>}
    </AlertDescription>
  </Alert>
}
export function EditorFooter({ busy, disabled, onClose, label = "Speichern" }: { busy: boolean; disabled: boolean; onClose: () => void; label?: string }) {
  return <><Separator /><DrawerFooter className="flex-row flex-wrap justify-end gap-2 p-4 sm:px-6">
    <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Abbrechen</Button>
    <Button type="submit" disabled={disabled}>{busy && <Spinner data-icon="inline-start" />}{busy ? "Wird geprüft …" : label}</Button>
  </DrawerFooter></>
}
