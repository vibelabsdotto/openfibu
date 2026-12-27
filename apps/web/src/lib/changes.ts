import { signedFetch } from "@/lib/sign-in"

/** A check without writing changes nothing for other views. */
const checkOnly = (path: string, body: RequestInit["body"]) =>
  /[/-](preview|check)$/.test(path.split("?")[0]) || (typeof body === "string" && body.includes('"dry_run":true'))

/** Catalogues of the app itself. No write of a company changes them. */
const catalogue = /^\/v1\/(legal-forms|asset-categories|ustva\/cases)\b/
/** Set by the company itself, never by its books. */
const own: Record<string, RegExp> = {
  "/v1/bookings/tax-cases": /^company-/,
  "/v1/company-profile": /^(company-|contacts)/,
  "/v1/banking/status": /^banking/,
}
const area = (path: string) => path.split(/[/?]/)[2]
/** Areas whose writes reach only a few reads. Everything else touches the books, so every view reads again. */
const reach: Record<string, string[]> = {
  tokens: ["tokens", "dashboard"],
  users: ["users", "invitations"],
  invitations: ["users", "invitations"],
  "invoice-templates": ["invoice-templates", "invoices", "dashboard"],
  articles: ["articles", "invoices"],
  contacts: ["contacts", "invoices", "bookings", "documents", "company-partners", "dashboard"],
  banking: ["banking", "bank-accounts", "skr", "dashboard"],
  updates: ["updates"],
}
/** Accounts, sign-ins and the version of the app are never touched by the books. */
const apart = ["tokens", "users", "invitations", "updates"]

/** Whether a write to one address can change what a read of another one answers. */
export function affects(written: string, read: string) {
  if (catalogue.test(read)) return false
  const from = area(written), to = area(read)
  if (own[read]) return own[read].test(from)
  if (from === "banking" && /^\/v1\/banking\/(imports|bookings|sync)\b/.test(written)) return !apart.includes(to)
  return reach[from]?.includes(to) ?? !apart.includes(to)
}
/** The address a query reads: every key names it. */
export const readPath = (key: readonly unknown[]) =>
  key.findLast((part): part is string => typeof part === "string" && part.startsWith("/v1/"))

export const bankSyncPath = "/v1/banking/sync"
/** Tells every view that data changed without a write of this page. */
export const reportChange = (path: string) => window.dispatchEvent(new CustomEvent("openfibu:change", { detail: path }))

/** The API counts requests per route and minute. Every id, year or month of a route counts together. */
const minute = 60_000
const sent = new Map<string, number[]>()
const routeOf = (path: string) => path.split("?")[0].replace(/\/(?=[^/]*\d)[0-9a-f-]+(?=\/|$)/gi, "/:id")
function count(path: string) {
  const route = routeOf(path), now = Date.now()
  sent.set(route, [...(sent.get(route) ?? []).filter((at) => now - at < minute), now])
}
/** Half of the 600 the API allows. Reading ahead stops there, so what a person opens always gets through. */
const aheadLimit = 300
export const crowded = (path: string) =>
  (sent.get(routeOf(path)) ?? []).filter((at) => Date.now() - at < minute).length >= aheadLimit

// Notify mounted views even after a lost response. Verification GETs stay uncached.
export async function apiFetch(path: string, options: RequestInit = {}) {
  const method = options.method ?? "GET"
  if (typeof window !== "undefined") count(path)
  try {
    return await signedFetch(path, options)
  } finally {
    // A bank fetch only starts here. The view that follows it reports what arrived.
    if (method !== "GET" && !checkOnly(path, options.body) && !path.includes("/operations") && path !== bankSyncPath && typeof window !== "undefined")
      reportChange(path)
  }
}
