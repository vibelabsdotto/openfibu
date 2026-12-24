import { useResource } from "@/lib/resources"
import { confirmedRead } from "@/lib/session-check"
import { currentInvoiceOwner, invoiceError, invoiceRequest, type InvoiceOwner } from "@/lib/invoice-api"
import type { Invoice } from "@/lib/invoices"

export function invoiceList(path: string, owner: InvoiceOwner) {
  return {
    queryKey: ["invoices", owner, path],
    load: async (signal: AbortSignal) => {
      const data = await confirmedRead(
        invoiceRequest<Invoice[]>(path, { signal }),
        currentInvoiceOwner(owner.userId, owner),
      )
      if (
        !Array.isArray(data) ||
        data.some((row) => !row || typeof row.id !== "string") ||
        new Set(data.map((row) => row.id)).size !== data.length
      )
        throw new Error("Die Dokumentliste konnte nicht vollständig bestätigt werden.")
      const query = new URL(path, window.location.origin).searchParams
      const archived = query.get("archived") === "true"
      if (data.some((row) => (row.archived === true) !== archived || row.document_type !== query.get("type")))
        throw new Error("Die Antwort bestätigt die gewählte aktive Liste oder das Archiv nicht. Bitte aktualisieren.")
      return data
    },
  }
}
export function useInvoiceList(path: string, revision: number, owner: InvoiceOwner) {
  const { queryKey, load } = invoiceList(path, owner)
  return useResource(queryKey, revision, true, load, invoiceError)
}
