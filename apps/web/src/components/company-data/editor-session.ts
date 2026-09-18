"use client"

import { useEffect, useRef, useState } from "react"
import { currentInvoiceOwner } from "@/lib/invoice-api"
import {
  CompanyDataApiError, clearCompanyDataAttempt, companyDataAttemptKey, companyDataError, confirmCompanyData, prepareCompanyLogo,
  readCompanyData, readCompanyDataAttempt, recordCompanyDataAttempt, writeCompanyData,
  type CompanyDataAttempt, type CompanyDataOwner,
} from "@/lib/company-data-api"
import { type CompanyDataKind, type CompanyDataPayload, type CompanyDataRecord, type ContactForm, type ProductForm } from "@/lib/company-data"

export type EditorGuard = { dirty: boolean; locked: boolean; uncertain: boolean }
export function useEditorSession(kind: CompanyDataKind, userId: string, id?: string) {
  const [loaded, setLoaded] = useState<{ owner: CompanyDataOwner; record?: CompanyDataRecord; key: string; attempt: CompanyDataAttempt | null } | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState<CompanyDataAttempt | null>(null)
  const [busy, setBusy] = useState(false)
  const [revision, setRevision] = useState(0)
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
      const key = companyDataAttemptKey(owner, kind, id)
      const record = id ? await readCompanyData(kind, id, owner, signal) : undefined
      // Retain any uncertain write in storage, but never let it hide a readonly archive.
      const attempt = record?.archived ? null : readCompanyDataAttempt(key, owner, kind)
      await currentInvoiceOwner(userId, owner)
      signal.throwIfAborted()
      if (active) {
        setLoaded({ owner, record, key, attempt })
        setPending(attempt)
        setLoadError(null)
      }
    })().catch((cause) => { if (active) setLoadError(companyDataError(cause)) })
    return () => { active = false; controller.abort() }
  }, [id, kind, userId, revision])

  async function save(body: CompanyDataPayload, form: ContactForm | ProductForm, file?: File) {
    if (running.current || !loaded || pending || loaded.record?.archived) return false
    running.current = true
    setBusy(true)
    setError(null)
    const controller = new AbortController()
    writeController.current = controller
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])
    let dispatched = false
    let attempt: CompanyDataAttempt | undefined
    try {
      // Recheck durable state as well as React state before every dispatch.
      if (readCompanyDataAttempt(loaded.key, loaded.owner, kind)) throw new Error("Es gibt bereits einen offenen Speicherauftrag. Bitte den gespeicherten Stand prüfen.")
      const logo = file ? await prepareCompanyLogo(file) : undefined
      const initial = loaded.record
      attempt = {
        kind, owner: loaded.owner, id, operation: file ? "logo" : "save",
        body: structuredClone(body), form: structuredClone(form),
        ...(initial && "entity_type" in initial ? { expectedLogo: initial.company_details?.logo_path ?? "" } : {}),
        ...(logo ? { logo } : {}),
      }
      const currentAttempt = attempt
      await writeCompanyData(attempt, initial, signal,
        () => {
          signal.throwIfAborted()
          recordCompanyDataAttempt(loaded.key, currentAttempt)
          dispatched = true
          if (mounted.current) setPending({ ...currentAttempt })
        },
        () => {
          recordCompanyDataAttempt(loaded.key, currentAttempt)
          if (mounted.current) setPending({ ...currentAttempt })
        }, file)
      clearCompanyDataAttempt(loaded.key)
      if (mounted.current) setPending(null)
      return mounted.current
    } catch (cause) {
      const rejected = cause instanceof CompanyDataApiError && cause.writeRejected
      if (dispatched && rejected) clearCompanyDataAttempt(loaded.key)
      if (mounted.current) {
        if (dispatched && rejected) setPending(null)
        else if (dispatched && attempt) setPending({ ...attempt })
        setError(companyDataError(cause))
      }
      return false
    } finally {
      running.current = false
      if (mounted.current) setBusy(false)
    }
  }
  async function confirm(candidateId?: string) {
    if (running.current || !loaded || !pending) return false
    running.current = true
    setBusy(true)
    setError(null)
    const controller = new AbortController()
    writeController.current = controller
    try {
      await confirmCompanyData(pending, AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]), candidateId || undefined)
      clearCompanyDataAttempt(loaded.key)
      if (mounted.current) setPending(null)
      return mounted.current
    } catch (cause) {
      if (mounted.current) setError(companyDataError(cause))
      return false
    } finally {
      running.current = false
      if (mounted.current) setBusy(false)
    }
  }
  return { loaded, loadError, error, pending, busy, save, confirm, reload: () => setRevision((value) => value + 1) }
}
