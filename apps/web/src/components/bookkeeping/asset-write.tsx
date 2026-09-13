"use client"

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { bookkeepingRequest, currentBookkeepingOwner, type BookkeepingOwner } from "@/lib/bookkeeping-api"
import {
  ASSET_STORAGE_EVENT, AssetUiError, assetError, assetStorageKey, assetStorageSnapshot,
  assetWriteRejected, parseAssetIntent, storeAssetIntent, type PendingAssetWrite,
} from "@/lib/bookkeeping-assets"

function subscribe(listener: () => void) {
  window.addEventListener(ASSET_STORAGE_EVENT, listener)
  window.addEventListener("storage", listener)
  return () => {
    window.removeEventListener(ASSET_STORAGE_EVENT, listener)
    window.removeEventListener("storage", listener)
  }
}
const serverSnapshot = () => null

export function useAssetWrite(owner: BookkeepingOwner, scope: string) {
  const key = assetStorageKey(owner, scope)
  const raw = useSyncExternalStore(subscribe, useCallback(() => assetStorageSnapshot(key), [key]), serverSnapshot)
  const stored = useMemo(() => {
    try { return { pending: parseAssetIntent(raw), storageError: null } }
    catch { return { pending: null, storageError: "Ein früherer Anlagenauftrag ist nicht sicher lesbar. Neue Schreibvorgänge bleiben gesperrt. Den Anlagenbestand und die konkrete Anschaffung bzw. das AfA-Jahr prüfen." } }
  }, [raw])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [key])

  async function perform(task: (signal: AbortSignal) => Promise<void>) {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    setError(null)
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)])
    try {
      await currentBookkeepingOwner(owner.userId, owner, signal)
      await task(signal)
    } catch (cause) {
      if (!controller.signal.aborted) setError(assetError(cause))
    } finally {
      if (!controller.signal.aborted) setBusy(false)
      if (active.current === controller) active.current = null
    }
  }
  async function send<T>(intent: PendingAssetWrite, path: string, method: string, body: object, signal: AbortSignal) {
    // Read again synchronously to guard two open drawers and double clicks.
    if (assetStorageSnapshot(key) !== null) throw new AssetUiError("Ein früherer Auftrag muss zuerst geprüft werden.")
    storeAssetIntent(key, intent)
    try { return await bookkeepingRequest<T>(owner, path, signal, method, body) }
    catch (cause) {
      if (assetWriteRejected(cause)) storeAssetIntent(key, null)
      throw cause
    }
  }
  function checkpoint(intent: PendingAssetWrite) { storeAssetIntent(key, intent) }
  function confirmed() { storeAssetIntent(key, null) }
  return { ...stored, busy, error, perform, send, checkpoint, confirmed, setError }
}

export function AssetWriteNotice({ pending, error, storageError, busy, onVerify }: {
  pending: PendingAssetWrite | null; error: string | null; storageError: string | null;
  busy: boolean; onVerify: () => void;
}) {
  if (!pending && !error && !storageError) return null
  return (
    <Alert variant="destructive">
      <AlertTitle>{pending ? "Schreibergebnis noch nicht bestätigt" : "Aktion nicht bestätigt"}</AlertTitle>
      <AlertDescription>
        {storageError ?? error ?? "Der Auftrag wurde gesendet, aber noch nicht vollständig zurückgelesen."}
        {pending && <>
          <p>Keine erneute Ausführung. Auch nach Schließen oder Neuladen bleibt dieser Auftrag in derselben Sitzung zur Prüfung erhalten.</p>
          <Button variant="outline" className="h-auto min-h-8 w-fit whitespace-normal" disabled={busy} onClick={onVerify}>
            {busy && <Spinner data-icon="inline-start" />}Gespeicherten Stand prüfen
          </Button>
        </>}
      </AlertDescription>
    </Alert>
  )
}
