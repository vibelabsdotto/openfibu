"use client"

import { useEffect, useRef, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { useOpened } from "@/lib/resources"
import { useOwner } from "@/lib/use-session"
import { showSavedRecord } from "./use-company-data"
import {
  CompanyDataApiError, companyDataError, companyRecordQuery, prepareCompanyLogo, uploadCompanyLogo, writeCompanyData,
} from "@/lib/company-data-api"
import type { CompanyDataKind, CompanyDataPayload, CompanyDataRecord, Contact } from "@/lib/company-data"

export type EditorGuard = { dirty: boolean; locked: boolean; uncertain: boolean }

/** One form opening. The API protects the writes (retry key for a create,
 * version check for an update), so the form only has to resend the identical
 * request after an unclear outcome. Fields stay locked until then. */
export function useEditorSession(kind: CompanyDataKind, userId: string, id?: string) {
  const owner = useOwner(userId)
  const client = useQueryClient()
  const source = companyRecordQuery(kind, owner ?? { userId: "", tenantId: "" }, id ?? "")
  const { data: record, version, newer, error: loadFailure, adopt, reload } = useOpened(source, !!owner && !!id)
  const loaded = owner && (!id || record) ? { owner, record: record ?? undefined, revision: version } : null
  const loadError = !owner ? "Die Anmeldung konnte nicht geprüft werden. Bitte erneut anmelden." : loadFailure ? companyDataError(loadFailure) : null
  const [error, setError] = useState<string | null>(null)
  const [uncertain, setUncertain] = useState(false)
  const [stale, setStale] = useState(false)
  const [busy, setBusy] = useState(false)
  const [key] = useState(() => crypto.randomUUID())
  const running = useRef(false)
  const mounted = useRef(false)
  const writeController = useRef<AbortController | null>(null)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; writeController.current?.abort() }
  }, [])

  async function save(body: CompanyDataPayload, file?: File) {
    if (running.current || !loaded || stale) return false
    running.current = true
    setBusy(true)
    setError(null)
    const controller = new AbortController()
    writeController.current = controller
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])
    let dispatched = false
    let saved: CompanyDataRecord
    const onDispatch = () => { dispatched = true }
    try {
      if (file) {
        await prepareCompanyLogo(file)
        saved = await uploadCompanyLogo(loaded.owner, loaded.record as Contact, file, signal, onDispatch)
      } else saved = await writeCompanyData(kind, loaded.owner, loaded.record, body, key, signal, onDispatch)
      client.setQueryData(companyRecordQuery(kind, loaded.owner, saved.id).queryKey, saved)
      showSavedRecord(client, kind, loaded.owner, saved)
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
  return { loaded, loadError, error, uncertain, stale, busy, save, newer, adopt,
    reload: () => { setStale(false); setError(null); void reload() } }
}
export type EditorSession = ReturnType<typeof useEditorSession>
/** Shows a newer saved state as long as nothing was typed. Typed values are never replaced. */
export function useNewerRecord({ newer, adopt }: EditorSession, untouched: boolean) {
  useEffect(() => { if (newer && untouched) adopt() })
}
