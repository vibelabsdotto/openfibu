import { afterEach, describe, expect, it, vi } from "vitest"
import { accountMappingError, BankingApiError, bankingConfigurationMessage, bankingError, bankingRequest, bankingRequestTimeout, currentBankingOwner, decoupledDelay, endpointHost, loadBankConnections, validateBankConnection, type BankAccount, type BankConnection, type BankOperation, type DiscoveredAccount } from "@/lib/banking-api"
import { authClient } from "@/lib/auth-client"

// Owner checks read the session through the shared Better Auth reader.
vi.mock("@/lib/auth-client", () => ({ authClient: { getSession: vi.fn() } }))
const getSession = vi.mocked(authClient.getSession) as unknown as ReturnType<typeof vi.fn>

const owner = { userId: "user-1", tenantId: "tenant-1", sessionId: "session-1" }
const connection: BankConnection = { id: "connection-1", name: "Testbank", bank_id: "12345678", bank_url: "https://bank.example/fints", user_id_hint: "••1", status: "draft", selected_tan_method_id: null, selected_tan_media_name: null, last_sync_at: null, accounts: [] }
const account: DiscoveredAccount = { account_key: "account-1", account_number: "123", sub_account: "", iban: "DE001234", bic: "TEST", name: "Giro", holder: "Test", currency: "EUR", can_sync: true, can_balance: true }
const domain: BankAccount = { id: "domain-1", name: "Giro", iban: account.iban, bic: "TEST", holder: "Test", bank_name: "Testbank", skr_account: "1800", is_cash: false }
const operation: BankOperation = { id: "operation-1", connection_id: connection.id, action: "connect", state: "approval_pending", expires_at: "2099-01-01T00:00:00Z", challenge: { text: "Testfreigabe", decoupled: true, retry_after_ms: 5000 } }
function response(body: unknown, status = 200) { return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }) }
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe("Banking request privacy and owner binding", () => {
  it("sends secrets only in the POST body and always disables HTTP cache and redirects", async () => {
    const fetch = vi.fn().mockResolvedValue(response(operation))
    vi.stubGlobal("fetch", fetch)
    await bankingRequest("/v1/banking/connections/connection-1/operations", { method: "POST", body: { action: "connect", pin: "fixture-only-pin" } })
    expect(fetch).toHaveBeenCalledTimes(1)
    const [path, options] = fetch.mock.calls[0]
    expect(path).not.toContain("fixture-only-pin")
    expect(options).toMatchObject({ method: "POST", credentials: "same-origin", cache: "no-store", redirect: "error", keepalive: false, body: JSON.stringify({ action: "connect", pin: "fixture-only-pin" }) })
    expect(options.signal).toBeInstanceOf(AbortSignal)
    expect(bankingRequestTimeout).toBe(120_000)
  })
  it("combines cancellation with a long bounded FinTS timeout", async () => {
    const fetch = vi.fn().mockResolvedValue(response(operation)); vi.stubGlobal("fetch", fetch)
    const controller = new AbortController()
    await bankingRequest("/v1/banking/operations/operation-1", { signal: controller.signal })
    const requestSignal = fetch.mock.calls[0][1].signal as AbortSignal
    expect(requestSignal.aborted).toBe(false)
    controller.abort()
    expect(requestSignal.aborted).toBe(true)
  })
  it("does not retry login or expose arbitrary bank error messages", async () => {
    const fetch = vi.fn().mockResolvedValue(response({ error: "fints_bank_rejected", message: "DO NOT DISPLAY PIN fixture-only-pin" }, 422)); vi.stubGlobal("fetch", fetch)
    let message = ""
    try { await bankingRequest("/v1/banking/connections/connection-1/operations", { method: "POST", body: { pin: "fixture-only-pin" } }) } catch (error) { message = bankingError(error) }
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(message).toContain("Bank hat den Vorgang abgelehnt")
    expect(message).not.toContain("fixture-only-pin")
  })
  it("rejects non-same-origin and unrelated API paths before fetching", async () => {
    const fetch = vi.fn(); vi.stubGlobal("fetch", fetch)
    for (const path of ["https://bank.example/v1/banking/status", "//example.test/v1/banking/status", "/v1/invoices"]) await expect(bankingRequest(path)).rejects.toThrow("API-Pfad")
    expect(fetch).not.toHaveBeenCalled()
  })
  it("reserves stale and concurrent advice for exact known error codes", () => {
    expect(new BankingApiError(409, "preview_stale").message).toContain("nicht mehr aktuell")
    expect(new BankingApiError(409, "commit_conflict").message).toContain("bereits mit einer anderen Auswahl")
    expect(new BankingApiError(409, "operation_active").message).toContain("läuft bereits ein Vorgang")
    expect(new BankingApiError(409, "operation_busy").message).toContain("verarbeitet noch eine Anfrage")
    expect(new BankingApiError(409, "connection_busy").message).toContain("wird gerade geändert")
    expect(new BankingApiError(409, "capture_policy_missing").message).toContain("Betreiber um Aktualisierung")
    expect(new BankingApiError(409, "capture_policy_missing").message).not.toMatch(/läuft|neu laden|erneut anmelden|festlegen/)
    expect(new BankingApiError(409, "period_locked").message).toContain("Zeitraum ist gesperrt")
  })
  it.each(["unknown_constraint", "banking_conflict", "capture_policy_missing", "__proto__", "constructor", "private-fixture-pin"])("does not turn HTTP 409 %s into a stale/login retry or expose server text", async (code) => {
    const fetch = vi.fn().mockResolvedValue(response({ error: code, message: "private-fixture-pin", fields: [{ path: "pin", message: "private-fixture-pin" }] }, 409))
    vi.stubGlobal("fetch", fetch)
    let message = ""
    try { await bankingRequest("/v1/banking/imports/fixture-run/commit", { method: "POST", body: { version: 1, transaction_ids: ["fixture-row"], reviewed_ids: [] } }) } catch (error) { message = bankingError(error) }
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(message).toContain("Betreiber")
    expect(message).not.toMatch(/anderer Vorgang|parallel|geändert|aktuell|lade|anmeld|private-fixture-pin/i)
  })
  it("binds continuation to the exact user, tenant and auth session", async () => {
    getSession.mockResolvedValue({ data: { user: { id: owner.userId, tenantId: owner.tenantId }, session: { id: owner.sessionId } }, error: null })
    expect(await currentBankingOwner(owner.userId, owner)).toEqual(owner)
    expect(getSession).toHaveBeenCalledWith({ query: { disableCookieCache: true }, fetchOptions: { cache: "no-store" } })
    for (const changed of [{ ...owner, userId: "other" }, { ...owner, tenantId: "other" }, { ...owner, sessionId: "other" }]) {
      getSession.mockResolvedValueOnce({ data: { user: { id: changed.userId, tenantId: changed.tenantId }, session: { id: changed.sessionId } }, error: null })
      await expect(currentBankingOwner(owner.userId, owner)).rejects.toThrow("geändert")
    }
  })
  it("rejects expired or disabled sessions", async () => {
    for (const payload of [null, { user: { id: owner.userId, tenantId: owner.tenantId, disabled: true }, session: { id: owner.sessionId } }, { user: { id: owner.userId, tenantId: owner.tenantId }, session: { id: owner.sessionId, expiresAt: "2000-01-01T00:00:00Z" } }]) {
      getSession.mockResolvedValueOnce({ data: payload, error: null })
      await expect(currentBankingOwner(owner.userId, owner)).rejects.toThrow()
    }
  })
  it("reads every paginated connection and refuses inconsistent totals", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(response({ items: [connection], total: 2 })).mockResolvedValueOnce(response({ items: [{ ...connection, id: "connection-2" }], total: 2 })); vi.stubGlobal("fetch", fetch)
    expect(await loadBankConnections()).toHaveLength(2)
    expect(fetch.mock.calls[1][0]).toBe("/v1/banking/connections?page=2&limit=100")
    fetch.mockReset().mockResolvedValueOnce(response({ items: [connection], total: 2 })).mockResolvedValueOnce(response({ items: [], total: 2 }))
    await expect(loadBankConnections()).rejects.toThrow("unvollständig")
  })
})

describe("Explicit bank destination and selection validation", () => {
  it.each(["http://bank.example/fints", "https://person:pin@bank.example/fints", "https://bank.example:8443/fints", "https://bank.example/fints#secret", "https://127.0.0.1/fints", "https://[::1]/fints", "https://machine.local/fints", "https://localhost/fints"]) ("rejects unsafe endpoint %s", (url) => { expect(endpointHost(url)).toBeNull() })
  it("preserves exact bank ID rather than silently repairing it", () => {
    expect(endpointHost(connection.bank_url)).toBe("bank.example")
    const form = { name: "Test", bank_id: "12345678", bank_url: connection.bank_url, user_id: "test-user" }
    expect(validateBankConnection(form)).toEqual({})
    expect(validateBankConnection({ ...form, bank_id: " 12345678" }).bank_id).toBeTruthy()
    expect(validateBankConnection({ ...form, bank_id: "1234 678" }).bank_id).toBeTruthy()
  })
  it("distinguishes missing product ID and unsupported multi-process deployment", () => {
    expect(bankingConfigurationMessage("fints_product_id_missing")).toContain("Produkt-ID")
    expect(bankingConfigurationMessage("fints_single_process_required")).toContain("genau einen API-Prozess")
    expect(bankingConfigurationMessage("fints_single_process_required")).not.toContain("Produkt-ID fehlt")
  })
  it("never derives a polling request from a malformed or TAN challenge", () => {
    expect(decoupledDelay(operation)).toBe(5000)
    expect(decoupledDelay({ ...operation, challenge: { text: "", decoupled: true, retry_after_ms: 0 } })).toBe(1000)
    for (const delay of [NaN, Infinity, -1]) expect(decoupledDelay({ ...operation, challenge: { text: "", decoupled: true, retry_after_ms: delay } })).toBeNull()
    expect(decoupledDelay({ ...operation, state: "tan_required" })).toBeNull()
    expect(decoupledDelay({ ...operation, challenge: undefined })).toBeNull()
  })
  it("requires explicit own account selection and validates existing/cash/foreign mapping", () => {
    expect(accountMappingError([account], [], [domain], [], connection.id)).toContain("ausdrücklich")
    expect(accountMappingError([account], [{ account_key: "foreign", bank_account_id: domain.id }], [domain], [], connection.id)).toBeTruthy()
    expect(accountMappingError([account], [{ account_key: account.account_key, bank_account_id: domain.id }], [{ ...domain, is_cash: true }], [], connection.id)).toBeTruthy()
    expect(accountMappingError([account], [{ account_key: account.account_key, bank_account_id: domain.id }], [domain], [], connection.id)).toBeNull()
    expect(accountMappingError([account], [{ account_key: account.account_key, bank_account_id: domain.id }], [{ ...domain, iban: "" }], [], connection.id)).toBeNull()
    expect(accountMappingError([account], [{ account_key: account.account_key, bank_account_id: domain.id }], [{ ...domain, iban: "DE_OTHER" }], [], connection.id)).toBeTruthy()
  })
  it("permits preserved Fachkonten after disconnect but prevents parallel active links", () => {
    const existing: BankConnection = { ...connection, id: "other-connection", status: "connected", accounts: [{ id: "link-1", account_key: account.account_key, bank_account_id: domain.id, name: domain.name, iban: domain.iban, currency: "EUR", can_sync: true, last_sync_at: null }] }
    expect(accountMappingError([account], [{ account_key: account.account_key, bank_account_id: domain.id }], [domain], [existing], connection.id)).toContain("anderen aktiven")
    expect(accountMappingError([account], [{ account_key: account.account_key, bank_account_id: domain.id }], [domain], [{ ...existing, status: "disconnected" }], connection.id)).toBeNull()
  })
  it("validates new non-cash bank Fachkonto without requiring an optional SKR number", () => {
    expect(accountMappingError([account], [{ account_key: account.account_key, name: "Bank" }], [], [], connection.id)).toBeNull()
    expect(accountMappingError([account], [{ account_key: account.account_key, name: "" }], [], [], connection.id)).toContain("Namen")
    expect(accountMappingError([account], [{ account_key: account.account_key, name: "Bank", skr_account: "123" }], [], [], connection.id)).toContain("vier bis acht")
  })
})
