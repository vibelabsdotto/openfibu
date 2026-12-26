"use client"

import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react"
import Link from "@/lib/navigation"
import { ArrowRightIcon, Trash2Icon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { type DocumentOwner } from "@/lib/document-api"
import { confirmRemoval, parseRemoval, deleteRecord, removalActionBlockReason, removalBlockLink, removalChangeEvent, removalError, removalSnapshot, removeRecord, type RemovalBlockLink, type RemovalCommand, type RemovalRecord } from "@/lib/removal-api"

/** Optionale Beschriftung, wenn die Aktion fachlich kein Löschen ist (etwa Import zurücknehmen). */
export type RemovalWording = { action: string; done: string }
type SharedProps = { resource: string; owner: DocumentOwner; onRemoved?: (id: string) => void; finalFocus?: () => HTMLElement | null | false; wording?: RemovalWording }
const deleted = "Der Eintrag wird endgültig gelöscht. Verknüpfte Belege, Historie und vergebene Nummern bleiben erhalten."
function subscribe(listener: () => void) {
  window.addEventListener(removalChangeEvent, listener)
  window.addEventListener("storage", listener)
  return () => { window.removeEventListener(removalChangeEvent, listener); window.removeEventListener("storage", listener) }
}
function usePending(resource: string, owner: DocumentOwner) {
  const raw = useSyncExternalStore(subscribe, () => removalSnapshot(resource, owner), () => "")
  return useMemo(() => {
    try { return { command: parseRemoval(raw, resource, owner), error: null } }
    catch (error) { return { command: null, error: removalError(error) } }
  }, [raw, resource, owner])
}
export function useRemovalPending(resource: string, owner: DocumentOwner | null | undefined) {
  const raw = useSyncExternalStore(subscribe, () => owner ? removalSnapshot(resource, owner) : "", () => "")
  return !!raw
}
export function RemovalAction(props: SharedProps & {
  record: RemovalRecord; label: string; description?: string; disabled?: boolean
  renderTrigger?: (state: { open: () => void; disabled: boolean; hint: string | null; hintLink: RemovalBlockLink | null; pending: boolean; dialogOpen: boolean }) => ReactNode
  returnFocus?: () => HTMLElement | null | false
}) {
  const { command, error } = usePending(props.resource, props.owner)
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const reasonId = useId()
  const own = command?.record.id === props.record.id
  const restoration = props.resource === "banking/bookings"
  const reason = error ?? (command && !own ? "Zuerst den offenen Auftrag in dieser Übersicht prüfen." : removalActionBlockReason(props.resource, props.record))
  const hint = own ? "Der Auftrag ist noch nicht bestätigt. Prüfe den gespeicherten Status." : reason ?? (props.disabled ? "Speichere oder verwirf zuerst deine Änderungen." : null)
  const hintLink = !own && !error && !command && reason ? removalBlockLink(props.record) : null
  if (props.record.archived && !own && !restoration && !props.renderTrigger) return <p className="text-sm text-muted-foreground">{reason}</p>
  const disabled = !!error || (!own && (!!reason || !!props.disabled))
  return <>
    {props.renderTrigger ? props.renderTrigger({ open: () => setOpen(true), disabled, hint, hintLink, pending: !!own, dialogOpen: open }) : <div className="flex min-w-0 flex-col items-start gap-2">
    <Button ref={trigger} type="button" variant="outline" className="h-auto min-h-8 max-w-full whitespace-normal" aria-describedby={hint ? reasonId : undefined}
      disabled={disabled} onClick={() => setOpen(true)}>
      <Trash2Icon data-icon="inline-start" />{own ? "Auftragsstatus prüfen" : props.wording?.action ?? (restoration ? "Umsatz wieder aufnehmen" : props.resource === "banking/imports" ? "Import zurücknehmen" : "Löschen")}
    </Button>
    {hint && <p id={reasonId} className="max-w-sm text-xs text-muted-foreground">{hint}</p>}
    {hintLink && <Button variant="link" size="sm" className="h-auto px-0" render={<Link href={hintLink.href} />} nativeButton={false}>{hintLink.label}<ArrowRightIcon data-icon="inline-end" /></Button>}
    </div>}
    <RemovalDialog {...props} description={props.description ?? deleted} open={open} setOpen={setOpen} command={own ? command : null} blocked={!!reason || !!props.disabled} trigger={() => props.returnFocus?.() ?? trigger.current} />
  </>
}
export function RemovalRecovery(props: SharedProps) {
  const { command: pending, error } = usePending(props.resource, props.owner)
  const [selected, setSelected] = useState<RemovalCommand | null>(null)
  const command = pending ?? selected
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  if (error) return <Alert variant="destructive"><AlertTitle>Offener Auftrag nicht lesbar</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>
  if (!command) return null
  return <>
    <Alert variant="destructive"><AlertTitle>{props.resource === "banking/bookings" ? "Wiederaufnahme noch nicht bestätigt" : "Auftrag noch nicht bestätigt"}</AlertTitle><AlertDescription>
      <p className="[overflow-wrap:anywhere]">{command.label}</p>
      <p>Der Auftrag ist vielleicht schon ausgeführt. Prüfe den Status, statt ihn zu wiederholen. Dabei wird nichts gesendet.</p>
      <Button ref={trigger} type="button" variant="outline" className="h-auto min-h-8 w-fit whitespace-normal" onClick={() => { setSelected(command); setOpen(true) }}>{props.resource === "banking/bookings" ? "Wiederaufnahme prüfen" : "Status prüfen"}</Button>
    </AlertDescription></Alert>
    <RemovalDialog {...props} label={command.label} description={command.description} record={command.record} command={command} open={open} setOpen={setOpen} onClosed={() => setSelected(null)} trigger={() => trigger.current} blocked />
  </>
}
function RemovalDialog({ resource, owner, record, label, description, command, open, setOpen, blocked, trigger, finalFocus, onRemoved, onClosed, wording }: SharedProps & {
  record: RemovalRecord; label: string; description: string; command: RemovalCommand | null; open: boolean; setOpen: (open: boolean) => void; blocked: boolean; trigger: () => HTMLElement | null | false; onClosed?: () => void
}) {
  const [busy, setBusy] = useState(false)
  const restoration = resource === "banking/bookings"
  const [error, setError] = useState<string | null>(null)
  const [rejected, setRejected] = useState(false)
  const cancel = useRef<HTMLButtonElement>(null)
  const request = useRef<AbortController | null>(null)
  const completed = useRef(false)
  const completedId = useRef<string | null>(null)
  const callback = useRef(onRemoved)
  useEffect(() => { callback.current = onRemoved }, [onRemoved])
  // Identity, not changing list-row object references, owns the request lifecycle.
  useEffect(() => () => { request.current?.abort() }, [owner.userId, owner.tenantId, owner.sessionId, resource, record.id])
  async function run() {
    if (request.current || (!command && (blocked || rejected))) return
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setError(null)
    try {
      const id = command ? await confirmRemoval(command, owner, controller.signal) : await removeRecord(resource, record, label, description, owner, controller.signal)
      if (controller.signal.aborted || request.current !== controller || id !== record.id) return
      completed.current = true
      completedId.current = id
      setOpen(false)
    } catch (error) {
      if (controller.signal.aborted || request.current !== controller) return
      setError(removalError(error))
      if (!removalSnapshot(resource, owner)) setRejected(true)
    } finally {
      if (!controller.signal.aborted && request.current === controller) { request.current = null; setBusy(false) }
    }
  }
  return <AlertDialog open={open} onOpenChange={(next, details) => { if (busy) details.cancel(); else setOpen(next) }} onOpenChangeComplete={(next) => { if (!next) { if (completedId.current) { const id = completedId.current; completedId.current = null; toast.add({ title: wording?.done ?? (restoration ? "Umsatz wieder aufgenommen" : resource === "banking/imports" ? "Import zurückgenommen" : "Gelöscht"), description: label, type: "success", timeout: 5000 }); callback.current?.(id) } onClosed?.() } }}>
    <AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto" initialFocus={cancel} finalFocus={() => completed.current ? finalFocus?.() ?? false : trigger()}>
      <AlertDialogHeader><AlertDialogTitle className="[overflow-wrap:anywhere]">{command ? "Auftrag noch nicht bestätigt" : wording ? `${wording.action}?` : restoration ? "Umsatz wieder aufnehmen?" : resource === "banking/imports" ? "Import zurücknehmen?" : `${label} löschen?`}</AlertDialogTitle>
        <AlertDialogDescription className="[overflow-wrap:anywhere]">{command ? "Der Auftrag ist vielleicht schon ausgeführt. Die Prüfung liest genau diesen Eintrag zurück und sendet nichts erneut." : description}</AlertDialogDescription>
      </AlertDialogHeader>
      {(command || wording || restoration || resource === "banking/imports") && <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{label}</p>}
      {error && <Alert variant="destructive"><AlertTitle>{command ? "Status ungeklärt" : restoration ? "Nicht wieder aufgenommen" : resource === "banking/imports" ? "Nicht zurückgenommen" : "Nicht gelöscht"}</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
      {rejected && !command && <p className="text-sm text-muted-foreground">Schließe die Details und öffne den aktuellen Stand neu, bevor du es erneut versuchst.</p>}
      <AlertDialogFooter>
        <AlertDialogCancel ref={cancel} disabled={busy}>{command ? "Später prüfen" : "Abbrechen"}</AlertDialogCancel>
        <Button type="button" variant={command || restoration ? "outline" : "destructive"} className="h-auto min-h-8 whitespace-normal" disabled={busy || (!command && (blocked || rejected))} onClick={() => void run()}>
          {busy && <Spinner data-icon="inline-start" />}{busy ? "Wird geprüft …" : command ? restoration ? "Wiederaufnahme prüfen" : "Status prüfen" : wording?.action ?? (restoration ? "Umsatz wieder aufnehmen" : resource === "banking/imports" ? "Import zurücknehmen" : `${label} löschen`)}
        </Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}

/** Endgültige Löschung für nie festgeschriebene Entwürfe. Die Freigabe
 * entscheidet allein der Server; ein blockierter Versuch schaltet nichts frei. */
export function RemovalDeleteAction({ resource, owner, record, label, disabled, onRunning, onDeleted, finalFocus, actionLabel = "Löschen", renderTrigger }: SharedProps & {
  record: { id: string }; label: string; disabled?: boolean; onDeleted: (id: string) => void
  /** A view that reads the record itself keeps showing it while this is true: the server already answers 404. */
  onRunning?: (running: boolean) => void
  actionLabel?: string; renderTrigger?: (open: () => void, disabled: boolean, dialogOpen: boolean) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => { request.current?.abort() }, [owner.userId, owner.tenantId, owner.sessionId, resource, record.id])
  async function run() {
    if (request.current || disabled) return
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setError(null)
    onRunning?.(true)
    try {
      await deleteRecord(resource, record.id, owner, controller.signal)
      if (controller.signal.aborted || request.current !== controller) return
      setOpen(false)
      toast.add({ title: actionLabel === "Löschen" ? "Gelöscht" : "Endgültig gelöscht", description: label, type: "success", timeout: 5000 })
      onDeleted(record.id)
    } catch (error) {
      if (controller.signal.aborted || request.current !== controller) return
      setError(removalError(error))
      onRunning?.(false)
    } finally {
      if (!controller.signal.aborted && request.current === controller) { request.current = null; setBusy(false) }
    }
  }
  return <AlertDialog open={open} onOpenChange={(next, details) => { if (busy) details.cancel(); else { setOpen(next); if (!next) setError(null) } }}>
    {renderTrigger ? renderTrigger(() => setOpen(true), busy || !!disabled, open) : <Button type="button" variant="outline" className="h-auto min-h-8 max-w-full whitespace-normal border-destructive/50 text-destructive hover:bg-destructive/10"
      disabled={busy || disabled} onClick={() => setOpen(true)}>
      <Trash2Icon data-icon="inline-start" />{actionLabel}
    </Button>}
    <AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto" initialFocus={cancel} finalFocus={finalFocus}>
      <AlertDialogHeader><AlertDialogTitle className="[overflow-wrap:anywhere]">{label} {actionLabel.toLowerCase()}?</AlertDialogTitle>
        <AlertDialogDescription className="[overflow-wrap:anywhere]">{deleted}</AlertDialogDescription>
      </AlertDialogHeader>
      {error && <Alert variant="destructive"><AlertTitle>Nicht gelöscht</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
      <AlertDialogFooter>
        <AlertDialogCancel ref={cancel} disabled={busy}>Abbrechen</AlertDialogCancel>
        <Button type="button" variant="destructive" className="h-auto min-h-8 whitespace-normal" disabled={busy || disabled} onClick={() => void run()}>
          {busy && <Spinner data-icon="inline-start" />}{busy ? "Wird gelöscht …" : `${label} ${actionLabel.toLowerCase()}`}
        </Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}

