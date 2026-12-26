import { createHash, randomUUID } from "node:crypto"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { createDocument, linkDocument, pendingDocumentWrite, updateDocument } from "@/lib/document-api"
import { commitLock, confirmLock, lockStorageKey, type LockIntent } from "@/lib/period-lock"

vi.mock("@/lib/auth-client", () => ({ authClient: { getSession: async () => ({ data: { user: { id: "test-user", tenantId: "test-tenant" }, session: { id: "test-session" } }, error: null }) } }))
const owner = { userId: "test-user", tenantId: "test-tenant", sessionId: "test-session" }
const signal = () => AbortSignal.timeout(5000)
const answer = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } })
const calls = (fetch: ReturnType<typeof vi.fn>) => fetch.mock.calls.map(([url, options]) => `${options.method ?? "GET"} ${url}`)

beforeEach(() => {
  const kept = new Map<string, string>()
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value) }, removeItem: (key: string) => { kept.delete(key) },
  })
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

const ids = Array.from({ length: 113 }, () => randomUUID())
const intent: LockIntent = {
  owner, period: "2026-01", ids, items: [],
  payload: { version: "period-lock-v1", expected_fingerprint: "a".repeat(64), idempotency_key: randomUUID(), note: "" },
}
const result = (change: object = {}) => ({
  version: "period-lock-v1", period: "2026-01", ids, committed: true, replayed: false, locked: true, unlock_mode: "additions_only",
  period_state: { period: "2026-01", locked: true, events: [], locked_at: null, locked_by: null, note: "" }, ...change,
})

it("trusts the reported lock result without reading each booking", async () => {
  const fetch = vi.fn(async () => answer(result()))
  vi.stubGlobal("fetch", fetch)
  await expect(commitLock(owner, intent, signal())).resolves.toMatchObject({ locked: true })
  expect(calls(fetch)).toEqual(["POST /v1/periods/2026-01/lock-commit"])
  expect(sessionStorage.getItem(lockStorageKey(owner))).toBeNull()
})
it("finds the lock by its key when the answer was lost", async () => {
  const fetch = vi.fn().mockRejectedValueOnce(new TypeError("lost")).mockResolvedValueOnce(answer(result({ replayed: true })))
  vi.stubGlobal("fetch", fetch)
  await expect(commitLock(owner, intent, signal())).rejects.toThrow()
  expect(sessionStorage.getItem(lockStorageKey(owner))).not.toBeNull()
  await expect(confirmLock(owner, intent, signal())).resolves.toMatchObject({ locked: true })
  expect(calls(fetch)[1]).toBe(`GET /v1/periods/2026-01/lock-commands/${intent.payload.idempotency_key}`)
  expect(sessionStorage.getItem(lockStorageKey(owner))).toBeNull()
})
it.each([{ period: "2026-02" }, { ids: ids.slice(1) }, { version: "other" }, { committed: false }])("keeps the lock order open when the result does not fit: %#", async (change) => {
  vi.stubGlobal("fetch", vi.fn(async () => answer(result(change))))
  await expect(commitLock(owner, intent, signal())).rejects.toThrow("Monatssperre")
  expect(sessionStorage.getItem(lockStorageKey(owner))).not.toBeNull()
})

const bytes = Buffer.from("%PDF-1.7 test")
const booking = randomUUID()
const stored = {
  id: randomUUID(), kind: "document", number: "T-1", date: "2026-01-05", info: "", filename: "test.pdf", bytes: bytes.length, original_format: "pdf",
  content_sha256: createHash("sha256").update(bytes).digest("hex"), created_at: "2026-01-05", updated_at: "2026-01-05", links: [],
  counterparty: "", total_amount: null, total_amount_eur: null, currency: null, can_delete: true, delete_block_reason: null,
}
const link = { type: "booking", id: booking, number: "", date: "2026-01-05", label: "" }
const doc = stored as unknown as Parameters<typeof updateDocument>[0]

it("never loads the original to link a document or to change its details", async () => {
  const fetch = vi.fn(async (url: string, options: RequestInit) =>
    answer(url.startsWith("/v1/bookings/") ? { ok: true } : options.method === "PUT" ? { ...stored, info: "new" } : { ...stored, links: url && fetch.mock.calls.some(([, sent]) => sent.method === "POST") ? [link] : [] }))
  vi.stubGlobal("fetch", fetch)
  await updateDocument(doc, "new", owner, signal())
  await linkDocument(doc, booking, owner, signal())
  expect(calls(fetch)).toEqual([
    `GET /v1/documents/${stored.id}`, `PUT /v1/documents/${stored.id}`, `POST /v1/bookings/${booking}/documents`, `GET /v1/documents/${stored.id}`,
  ])
  expect(pendingDocumentWrite(owner)).toBeNull()
})
it("compares the reported hash of an upload with the chosen file", async () => {
  const upload = (hash: string) => {
    vi.stubGlobal("fetch", vi.fn(async (_url: string, options: RequestInit) => answer(options.method === "POST" ? { ...stored, content_sha256: hash } : [])))
    return createDocument(new File([bytes], "test.pdf"), "2026-01-05", "", owner, signal())
  }
  await expect(upload(stored.content_sha256)).resolves.toMatchObject({ id: stored.id })
  await expect(upload("0".repeat(64))).rejects.toThrow("bestätigt den Auftrag nicht")
  expect(pendingDocumentWrite(owner)).not.toBeNull()
})
