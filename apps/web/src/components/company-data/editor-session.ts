"use client"

import { useEffect, useRef, useState } from "react"
import { currentInvoiceOwner } from "@/lib/invoice-api"
import {
  CompanyDataApiError, companyDataError, prepareCompanyLogo, readCompanyData, uploadCompanyLogo, writeCompanyData,
  type CompanyDataOwner,
} from "@/lib/company-data-api"
import type { CompanyDataKind, CompanyDataPayload, CompanyDataRecord, Contact } from "@/lib/company-data"

export type EditorGuard = { dirty: boolean; locked: boolean; uncertain: boolean }
type Loaded = { owner: CompanyDataOwner; record?: CompanyDataRecord; revision: number }

/** One form opening. The API protects the writes (retry key for a create,
 * version check for an update), so the form only has to resend the identical
 * request after an unclear outcome. Fields stay locked until then. */
export function useEditorSession(kind: CompanyDataKind, userId: string, id?: string) {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [uncertain, setUncertain] = useState(false)
  const [stale, setStale] = useState(false)
  const [busy, setBusy] = useState(false)
  const [revision, setRevision] = useState(0)
  const [key] = useState(() => crypto.randomUUID())
  const running = useRef(false)
  const mounted = useRef(false)
  const writeController = useRef<AbortController | null>(null)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; writeController.current?.abort() }
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])
    let active = true
    ;(async () => {
      const owner = await currentInvoiceOwner(userId)
      signal.throwIfAborted()
      const record = id ? await readCompanyData(kind, id, owner, signal) : undefined
      if (active) { setLoaded({ owner, record, revision }); setLoadError(null); setStale(false); setError(null) }
    })().catch((cause) => { if (active) setLoadError(companyDataError(cause)) })
    return () => { active = false; controller.abort() }
  }, [id, kind, userId, revision])

  async function save(body: CompanyDataPayload, file?: File) {
    if (running.current || !loaded || stale) return false
    running.current = true
    setBusy(true)
    setError(null)
    const controller = new AbortController()
    writeController.current = controller
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])
    let dispatched = false
    const onDispatch = () => { dispatched = true }
    try {
      if (file) {
        await prepareCompanyLogo(file)
        await uploadCompanyLogo(loaded.owner, loaded.record as Contact, file, signal, onDispatch)
      } else await writeCompanyData(kind, loaded.owner, loaded.record, body, key, signal, onDispatch)
      if (mounted.current) setUncertain(false)
      return mounted.current
    } catch (cause) {
      if (mounted.current) {
        // Only an unanswered request may have landed; a 4xx answer saved nothing.
        if (dispatched) setUncertain(!(cause instanceof CompanyDataApiError && cause.rejected))
        setStale(cause instanceof CompanyDataApiError && cause.code === "stale_record")
        setError(companyDataError(cause))
      }
      return false
    } finally {
      running.current = false
      if (mounted.current) setBusy(false)
    }
  }
  return { loaded, loadError, error, uncertain, stale, busy, save, reload: () => setRevision((value) => value + 1) }
}
export type EditorSession = ReturnType<typeof useEditorSession>
