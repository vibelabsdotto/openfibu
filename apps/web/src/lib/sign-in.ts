import type { CheckedSession } from "@/lib/server-auth"
import { authClient } from "@/lib/auth-client"

type Answer = Pick<Awaited<ReturnType<typeof authClient.getSession>>, "data" | "error">

/** Same names as in `sign-in-stamp.mjs`, which runs in the server only. */
const header = "x-openfibu-sign-in"
/** The API checks every request itself. This only bounds how long a role or a name can lag. */
const confirmedFor = 60_000

/** The confirmed sign-in of this tab and the stamp of its cookie. Browser only, never cached elsewhere. */
let known: { stamp: string; answer: Answer; at: number } | null = null
let reading: Promise<Answer> | null = null

export function learnSignIn(session: CheckedSession) {
  if (typeof window === "undefined" || !session.stamp) return
  if (known?.stamp !== session.stamp) answers.clear()
  known = {
    stamp: session.stamp,
    at: Date.now(),
    answer: {
      data: { user: { ...session.user, tenantId: session.owner.tenantId }, session: { id: session.owner.sessionId } } as unknown as Answer["data"],
      error: null,
    },
  }
}
export function forgetSignIn() {
  known = null
  answers.clear()
}

/**
 * The sign-in of this tab. Requests carry its stamp and the gateway refuses
 * them for any other session cookie, so an answer always belongs to the
 * confirmed account and needs no session request of its own. Without a
 * confirmed stamp the session is read from the server. That request goes out
 * after the current synchronous work, so it is never older than a data request
 * dispatched before asking.
 */
export async function readAuthSession(signal?: AbortSignal): Promise<Answer> {
  signal?.throwIfAborted()
  if (known && Date.now() - known.at < confirmedFor) return known.answer
  reading ??= Promise.resolve().then(() => {
    reading = null
    return load()
  })
  return withSignal(reading, signal)
}
async function load(): Promise<Answer> {
  let stamp: string | null = null
  const { data, error } = await authClient.getSession({
    query: { disableCookieCache: true },
    fetchOptions: { cache: "no-store", onSuccess: ({ response }) => { stamp = response.headers.get(header) } },
  })
  if (known && known.stamp !== stamp) answers.clear()
  known = stamp && data && !error ? { stamp, answer: { data, error }, at: Date.now() } : null
  return { data, error }
}
function withSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener("abort", abort, { once: true })
    promise.finally(() => signal.removeEventListener("abort", abort)).then(resolve, reject)
  })
}

/** Last answer per address, only in memory: an unchanged list costs a 304 instead of the list. */
const answers = new Map<string, { tag: string; body: string }>()
const keptAnswers = 150

/** `fetch` for the own API, bound to the confirmed sign-in of this tab. */
export async function signedFetch(path: string, options: RequestInit = {}): Promise<Response> {
  const stamp = known?.stamp
  const read = (options.method ?? "GET") === "GET"
  const headers = new Headers(options.headers)
  if (stamp) headers.set(header, stamp)
  const kept = read && stamp ? answers.get(path) : undefined
  if (kept) headers.set("if-none-match", kept.tag)
  // "no-store" would send "Cache-Control: no-cache", and the API then repeats the whole answer.
  const response = await fetch(path, { ...options, headers, ...(kept && { cache: "no-cache" as const }) })
  if (stamp && response.status === 409 && response.headers.get(header) !== stamp) {
    // Another account signed in or out in this browser. The page starts over.
    if (known?.stamp === stamp) {
      forgetSignIn()
      window.dispatchEvent(new Event(signInChangedEvent))
    }
    return response
  }
  if (!read || !stamp || known?.stamp !== stamp) return response
  if (response.status === 304 && kept) return new Response(kept.body, { headers: { "content-type": "application/json" } })
  const tag = response.headers.get("etag")
  if (!response.ok || !tag || !response.headers.get("content-type")?.startsWith("application/json")) return response
  const body = await response.text()
  answers.delete(path)
  if (known?.stamp === stamp) answers.set(path, { tag, body })
  if (answers.size > keptAnswers) answers.delete(answers.keys().next().value!)
  return new Response(body, { status: response.status, headers: response.headers })
}
export const signInChangedEvent = "openfibu:sign-in"
