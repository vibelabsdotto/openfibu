"use client"

import { useEffect, useState } from "react"
import { currentInvoiceOwner, invoiceError, invoiceRequest, type InvoiceOwner } from "@/lib/invoice-api"
import type { Invoice } from "@/lib/invoices"

export function useInvoiceList(path: string, revision: number, owner: InvoiceOwner) {
  const key = `${path}:${revision}`
  const [result, setResult] = useState<{ key: string; data: Invoice[] | null; error: string | null } | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])
    void (async () => {
      await currentInvoiceOwner(owner.userId, owner)
      signal.throwIfAborted()
      const data = await invoiceRequest<Invoice[]>(path, { signal })
      if (!Array.isArray(data) || data.some((row) => !row || typeof row.id !== "string") || new Set(data.map((row) => row.id)).size !== data.length)
        throw new Error("Die Dokumentliste konnte nicht vollständig bestätigt werden.")
      const query = new URL(path, window.location.origin).searchParams
      const archived = query.get("archived") === "true"
      if (data.some((row) => (row.archived === true) !== archived || row.document_type !== query.get("type")))
        throw new Error("Die Antwort bestätigt die gewählte aktive Liste oder das Archiv nicht. Bitte aktualisieren.")
      await currentInvoiceOwner(owner.userId, owner)
      signal.throwIfAborted()
      setResult({ key, data, error: null })
    })().catch((cause) => { if (!controller.signal.aborted) setResult({ key, data: null, error: invoiceError(cause) }) })
    return () => controller.abort()
  }, [path, key, owner])
  return result?.key === key ? { ...result, loading: false } : { data: null, error: null, loading: true }
}
