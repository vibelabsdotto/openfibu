"use client"

import { useEffect, useId, useRef, useState } from "react"
import { Trash2Icon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { confirmDocumentDelete, deleteDocument, documentError, pendingDocumentDelete, type DocumentOwner } from "@/lib/document-api"
import { documentDeleteBlockReason, type DocumentRecord } from "@/lib/documents"

export type DocumentDeleteGuard = { busy: boolean; uncertain: boolean }

export function DocumentDelete({ document: doc, owner, disabled, dirty, onGuard, onDeleted, recoveryOnly = false, initiallyOpen = false, onClosed, finalFocus }: {
  document: DocumentRecord
  owner: DocumentOwner
  disabled: boolean
  dirty: boolean
  onGuard: (guard: DocumentDeleteGuard) => void
  onDeleted: () => void
  recoveryOnly?: boolean
  initiallyOpen?: boolean
  onClosed?: () => void
  finalFocus?: () => HTMLElement | null | false
}) {
  const [pending, setPending] = useState(() => pendingDocumentDelete(owner))
  const [open, setOpen] = useState(initiallyOpen || pending?.document.id === doc.id)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [rejected, setRejected] = useState(false)
  const request = useRef<AbortController | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const completed = useRef(false)
  const reasonId = useId()
  const ownPending = pending?.document.id === doc.id
  const reason = documentDeleteBlockReason(doc)
    ?? (pending && !ownPending ? "Zuerst den offenen Löschauftrag in der Belegübersicht prüfen."
      : dirty ? "Speichere oder verwirf zuerst die geänderte Beschreibung."
        : disabled ? "Zuerst den offenen Speicherauftrag abschließen."
          : rejected ? "Der Löschauftrag wurde nicht freigegeben. Bitte den Beleg schließen und den aktuellen Stand neu öffnen." : null)

  useEffect(() => { onGuard({ busy, uncertain: !!pending }) }, [busy, pending, onGuard])
  useEffect(() => () => { request.current?.abort() }, [])

  async function run(checkOnly: boolean) {
    if (request.current || (!checkOnly && (disabled || dirty || reason || rejected || pending))) return
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setError(null)
    try {
      // Each read-only recovery gets a fresh timeout, still tied to this mount.
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(45000)])
      if (checkOnly) await confirmDocumentDelete(doc.id, owner, signal)
      else await deleteDocument(doc, owner, signal)
      if (controller.signal.aborted || request.current !== controller) return
      completed.current = true
      setPending(null)
      setOpen(false)
      onDeleted()
    } catch (error) {
      if (controller.signal.aborted || request.current !== controller) return
      setError(documentError(error))
      try {
        const next = pendingDocumentDelete(owner)
        setPending(next)
        if (!next) setRejected(true)
      } catch (storageError) {
        setError(documentError(storageError))
        setRejected(true)
      }
    } finally {
      if (!controller.signal.aborted && request.current === controller) {
        request.current = null
        setBusy(false)
      }
    }
  }

  if ((recoveryOnly || doc.archived) && !ownPending) return null
  return <section aria-label="Beleg löschen" className="flex flex-col items-start gap-2">
    {!initiallyOpen && <><Button ref={trigger} type="button" variant="destructive" disabled={busy || (!ownPending && !!reason)} aria-describedby={reasonId} onClick={() => setOpen(true)}>
      <Trash2Icon data-icon="inline-start" />{ownPending ? "Löschstatus prüfen" : "Löschen"}
    </Button>
    <p id={reasonId} className="text-xs text-muted-foreground">
      {ownPending ? "Löschung noch nicht bestätigt. Nur den gespeicherten Stand prüfen, nicht erneut löschen."
        : reason ?? "Beleg und Originaldatei werden gelöscht. Der Server prüft geschützte Verwendungen erneut."}
    </p></>}
    <AlertDialog open={open} onOpenChange={(next, details) => { if (busy) details.cancel(); else setOpen(next) }} onOpenChangeComplete={(next) => { if (!next) onClosed?.() }}>
      <AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto" initialFocus={cancel} finalFocus={() => finalFocus ? finalFocus() : completed.current ? false : trigger.current}>
        <AlertDialogHeader>
          <AlertDialogTitle>{ownPending ? "Löschung noch nicht bestätigt" : "Beleg löschen?"}</AlertDialogTitle>
          <AlertDialogDescription className="[overflow-wrap:anywhere]">
            {ownPending ? "Der Löschauftrag für " : "Möchtest du den Beleg "}
            <strong>{doc.number || doc.id}</strong>{doc.filename ? ` · ${doc.filename}` : ""}
            {ownPending ? " kann bereits ausgeführt worden sein. Die Statusprüfung liest ausschließlich diesen Beleg zurück und sendet keinen neuen Löschauftrag."
              : " samt Originaldatei löschen? Historienzeilen und andere Vorgänge bleiben erhalten. Geschützte Verwendungen sperren die Löschung. Dies lässt sich nicht rückgängig machen."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && <Alert variant="destructive"><AlertTitle>{ownPending ? "Löschstatus ungeklärt" : "Beleg nicht gelöscht"}</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
        {rejected && !ownPending && <p className="text-sm text-muted-foreground">Bitte den Beleg schließen und neu öffnen, um seinen aktuellen Stand zu sehen.</p>}
        <AlertDialogFooter>
          <AlertDialogCancel ref={cancel} disabled={busy}>{ownPending ? "Später prüfen" : "Abbrechen"}</AlertDialogCancel>
          {ownPending ? <Button type="button" variant="outline" className="h-auto min-h-8 whitespace-normal" disabled={busy} onClick={() => void run(true)}>{busy && <Spinner data-icon="inline-start" />}Löschstatus prüfen</Button>
            : <AlertDialogAction type="button" variant="destructive" className="h-auto min-h-8 whitespace-normal" disabled={busy || !!reason || rejected} onClick={() => void run(false)}>{busy && <Spinner data-icon="inline-start" />}{busy ? "Wird geprüft …" : "Wirklich löschen"}</AlertDialogAction>}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </section>
}
