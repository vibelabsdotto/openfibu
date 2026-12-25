import type { Contact } from "@/lib/company-data"
import { currentInvoiceOwner, invoiceRequest, type InvoiceOwner } from "@/lib/invoice-api"
import type { ResourceQuery } from "@/lib/resources"
import { confirmedRead } from "@/lib/session-check"

/** What Einstellungen > Unternehmen shows. */
const ownedRead = <T,>(path: string, owner: InvoiceOwner, signal: AbortSignal) =>
  confirmedRead(invoiceRequest<T>(path, { signal }), currentInvoiceOwner(owner.userId, owner))

const ownPath = "/v1/contacts?type=own&limit=100"
/** The profiles of the company itself, oldest first. */
export const ownCompaniesQuery = (owner: InvoiceOwner): ResourceQuery<Contact[]> => ({
  queryKey: ["company", owner, ownPath],
  load: async (signal) => {
    const rows = await ownedRead<Contact[]>(ownPath, owner, signal)
    if (!Array.isArray(rows)) throw new Error("invalid")
    return rows.filter((row) => row.types?.includes("own")).sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
  },
})

export const rangeKinds = [
  { kind: "invoice", label: "Rechnungen", href: "/invoices" },
  { kind: "quote", label: "Angebote", href: "/invoices" },
  { kind: "receipt", label: "Belege", href: "/documents" },
] as const
/** The next number of each kind. Read only: the peek endpoint never allocates one. */
export const numberRangesQuery = (owner: InvoiceOwner): ResourceQuery<Record<string, string | null>> => ({
  queryKey: ["company", owner, "/v1/number-ranges/next"],
  load: async (signal) => Object.fromEntries(await Promise.all(rangeKinds.map(({ kind }) =>
    ownedRead<{ next?: unknown }>(`/v1/number-ranges/next?kind=${kind}`, owner, signal)
      .then((value) => [kind, typeof value?.next === "string" ? value.next : null] as const)
      .catch(() => [kind, null] as const)))),
})
