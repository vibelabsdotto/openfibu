import { signedFetch } from "@/lib/sign-in"

/** A check without writing changes nothing for other views. */
const checkOnly = (path: string, body: RequestInit["body"]) =>
  /[/-](preview|check)$/.test(path.split("?")[0]) || (typeof body === "string" && body.includes('"dry_run":true'))

/** Catalogues of the app itself. No write of a company changes them. */
const catalogue = /^\/v1\/(legal-forms|asset-categories|ustva\/cases)\b/
const taxCases = "/v1/bookings/tax-cases"
const area = (path: string) => path.split(/[/?]/)[2]
/** Areas whose writes reach only a few reads. Everything else touches the books, so every view reads again. */
const reach: Record<string, string[]> = {
  tokens: ["tokens", "dashboard"],
  users: ["users", "invitations"],
  invitations: ["users", "invitations"],
  "invoice-templates": ["invoice-templates", "invoices", "dashboard"],
  articles: ["articles", "invoices"],
  contacts: ["contacts", "invoices", "bookings", "documents", "company-partners", "dashboard"],
  banking: ["banking", "bank-accounts", "dashboard"],
}
/** Accounts and sign-ins are never touched by the books. */
const apart = ["tokens", "users", "invitations"]

/** Whether a write to one address can change what a read of another one answers. */
export function affects(written: string, read: string) {
  if (catalogue.test(read)) return false
  const from = area(written), to = area(read)
  // Which cases are offered follows from the company profile alone.
  if (read === taxCases) return from.startsWith("company-")
  if (from === "banking" && /^\/v1\/banking\/(imports|bookings)\b/.test(written)) return !apart.includes(to)
  return reach[from]?.includes(to) ?? !apart.includes(to)
}
/** The address a query reads: every key names it. */
export const readPath = (key: readonly unknown[]) =>
  key.findLast((part): part is string => typeof part === "string" && part.startsWith("/v1/"))

// Notify mounted views even after a lost response. Verification GETs stay uncached.
export async function apiFetch(path: string, options: RequestInit = {}) {
  const method = options.method ?? "GET"
  try {
    return await signedFetch(path, options)
  } finally {
    if (method !== "GET" && !checkOnly(path, options.body) && !path.includes("/operations") && typeof window !== "undefined")
      window.dispatchEvent(new CustomEvent("openfibu:change", { detail: path }))
  }
}
