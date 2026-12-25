// @vitest-environment jsdom
// Offline UI regression tests. Responses below are fixtures, not live-bank evidence.
import { createElement } from "react"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { BankingOperationDialog } from "@/components/banking/banking-operation-dialog"
import { bankingRequest, currentBankingOwner, loadBankConnections, type BankConnection, type BankOperation } from "@/lib/banking-api"

vi.mock("@/lib/banking-api", async (original) => ({ ...await original<typeof import("@/lib/banking-api")>(), bankingRequest: vi.fn(), currentBankingOwner: vi.fn(), loadBankConnections: vi.fn() }))
const owner = { userId: "test-owner", tenantId: "test-tenant", sessionId: "test-session" }
const connection: BankConnection = { id: "test-connection", name: "Fixturebank", bank: "fints", bank_id: "12345678", bank_url: "https://bank.example/fints", user_id_hint: "", status: "draft", selected_tan_method_id: null, selected_tan_media_name: null, last_sync_at: null, accounts: [] }
const step = (state: BankOperation["state"], extra: Partial<BankOperation> = {}): BankOperation => ({ id: "test-operation", connection_id: connection.id, action: "connect", state, expires_at: new Date(Date.now() + 600_000).toISOString(), ...extra })
function mount() {
  const onClose = vi.fn(); const onSuccess = vi.fn()
  const view = render(createElement(BankingOperationDialog, { userId: owner.userId, owner, connection, onClose, onCredentials: vi.fn(), onSuccess }))
  return { ...view, onClose, onSuccess }
}
beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(currentBankingOwner).mockResolvedValue(owner)
  vi.mocked(loadBankConnections).mockResolvedValue([connection])
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

describe("Bank wizard with actual Base UI controls", () => {
  it("connects with the stored access data and never auto-selects a TAN method", async () => {
    vi.mocked(bankingRequest).mockResolvedValue(step("select_tan_method", { tan_methods: [{ id: 900, name: "Test TAN", decoupled: false }, { id: 901, name: "Test App", decoupled: true }] }))
    const view = mount()
    await screen.findByLabelText("TAN-Verfahren")
    expect(document.querySelector('input[type="password"]')).toBeNull()
    expect(screen.getByRole("button", { name: "Weiter" }).hasAttribute("disabled")).toBe(true)
    expect(bankingRequest).toHaveBeenCalledTimes(1)
    expect(vi.mocked(bankingRequest).mock.calls[0]).toMatchObject(["/v1/banking/connections/test-connection/operations", { method: "POST", body: { action: "connect" } }])
    expect(view.onSuccess).not.toHaveBeenCalled()
  })
  it("keeps challenge text inert and clears the TAN immediately after a single submission", async () => {
    vi.mocked(bankingRequest).mockResolvedValueOnce(step("tan_required", { challenge: { text: '<img src="https://external.example/challenge" onerror="alert(1)">', decoupled: false, retry_after_ms: 0 } })).mockResolvedValueOnce(step("failed", { error: { code: "fints_bank_rejected", message: "Sanitized bank rejection" } }))
    mount()
    const tan = await screen.findByLabelText("TAN", { exact: true })
    expect(document.querySelector('img[src="https://external.example/challenge"]')).toBeNull()
    expect(screen.getByText(/<img src=/)).toBeTruthy()
    fireEvent.change(tan, { target: { value: "fixture-only-tan" } })
    fireEvent.click(screen.getByRole("button", { name: "TAN senden" }))
    await screen.findByText("Nicht verbunden")
    expect(screen.queryByLabelText("TAN")).toBeNull()
    expect(vi.mocked(bankingRequest).mock.calls[1]).toMatchObject(["/v1/banking/operations/test-operation/continue", { method: "POST", body: { tan: "fixture-only-tan" } }])
    expect(bankingRequest).toHaveBeenCalledTimes(2)
  })
  it("requires separate explicit method and media choices through real Select controls", async () => {
    vi.mocked(bankingRequest).mockResolvedValueOnce(step("select_tan_method", { tan_methods: [{ id: 900, name: "Test TAN", decoupled: false }] }))
      .mockResolvedValueOnce(step("select_tan_media", { tan_media: ["Testgerät A", "Testgerät B"] }))
      .mockResolvedValueOnce(step("tan_required"))
    mount()
    fireEvent.click(await screen.findByLabelText("TAN-Verfahren"))
    fireEvent.click(await screen.findByRole("option", { name: "Test TAN" }))
    fireEvent.click(screen.getByRole("button", { name: "Weiter" }))
    await screen.findByLabelText("Gerät für die Freigabe")
    expect(screen.getByRole("button", { name: "Weiter" }).hasAttribute("disabled")).toBe(true)
    expect(vi.mocked(bankingRequest).mock.calls[1]).toMatchObject(["/v1/banking/operations/test-operation/continue", { method: "POST", body: { tan_method_id: 900 } }])
    fireEvent.click(screen.getByLabelText("Gerät für die Freigabe"))
    const device = await screen.findByRole("option", { name: "Testgerät B" })
    fireEvent.pointerMove(device, { pointerType: "mouse", clientX: 1, clientY: 1 })
    fireEvent.pointerDown(device, { pointerType: "mouse", button: 0 })
    fireEvent.pointerUp(device, { pointerType: "mouse", button: 0 })
    fireEvent.click(device)
    await waitFor(() => expect(screen.getByRole("button", { name: "Weiter" }).hasAttribute("disabled")).toBe(false))
    fireEvent.click(screen.getByRole("button", { name: "Weiter" }))
    await screen.findByLabelText("TAN", { exact: true })
    expect(vi.mocked(bankingRequest).mock.calls[2]).toMatchObject(["/v1/banking/operations/test-operation/continue", { method: "POST", body: { tan_media_name: "Testgerät B" } }])
  })
  it("preselects eligible accounts, requires a target, omits empty SKR, and reads mapping back before success", async () => {
    const discovered = { account_key: "test-account", account_number: "123", sub_account: "", iban: "DE001234", bic: "TEST", name: "Testgiro", holder: "Fixture owner", currency: "EUR", can_sync: true, can_balance: true }
    const saved = { ...connection, status: "connected" as const, accounts: [{ id: "test-link", bank_account_id: "test-domain", account_key: discovered.account_key, name: discovered.name, iban: discovered.iban, currency: "EUR", can_sync: true, last_sync_at: null }] }
    let written = false
    let confirmRead: ((value: BankConnection) => void) | undefined
    vi.mocked(loadBankConnections).mockResolvedValueOnce([connection])
    vi.mocked(bankingRequest).mockImplementation(async (path, options) => {
      if (path.endsWith("/operations")) return step("accounts_available", { accounts: [discovered] })
      if (path === "/v1/bank-accounts") return []
      if (path === `/v1/banking/connections/${connection.id}`) return new Promise<BankConnection>(resolve=>{ confirmRead=resolve })
      if (options?.method === "PUT") { written = true; return saved }

      return step("cancelled")
    })
    const view = mount()
    const checkbox = await screen.findByRole("checkbox", { name: "Testgiro" })
    expect(checkbox.getAttribute("aria-checked")).toBe("true")
    fireEvent.click(screen.getByLabelText("Buchhalterisches Fachkonto"))
    fireEvent.click(await screen.findByRole("option", { name: "Neues Bank-Fachkonto anlegen" }))
    fireEvent.click(screen.getByRole("button", { name: /1 Konto zuordnen/ }))
    await waitFor(() => expect(written).toBe(true))
    expect(view.onSuccess).not.toHaveBeenCalled()
    const mapping = vi.mocked(bankingRequest).mock.calls.find(([, options]) => options?.method === "PUT")
    expect(mapping?.[1]?.body).toEqual({ operation_id: "test-operation", accounts: [{ account_key: "test-account", name: "Testgiro" }] })
    await act(async () => confirmRead?.(saved))
    await waitFor(() => expect(view.onSuccess).toHaveBeenCalledWith(saved))
  })
  it("expires a TAN challenge and destroys the entered value without a bank retry", async () => {
    vi.mocked(bankingRequest).mockResolvedValue(step("tan_required", { expires_at: new Date(Date.now() + 500).toISOString() }))
    mount()
    fireEvent.change(await screen.findByLabelText("TAN", { exact: true }), { target: { value: "fixture-only-tan" } })
    await screen.findByText("Die Freigabe kam nicht rechtzeitig.", undefined, { timeout: 2500 })
    expect(screen.queryByLabelText("TAN")).toBeNull()
    expect(bankingRequest).toHaveBeenCalledTimes(2)
    expect(bankingRequest).toHaveBeenLastCalledWith("/v1/banking/operations/test-operation/cancel", { method: "POST", body: {}, keepalive: true })
  })
  it("aborts and disposes an active operation on close", async () => {
    vi.mocked(bankingRequest).mockResolvedValue(step("tan_required"))
    const view = mount(); await screen.findByLabelText("TAN", { exact: true })
    fireEvent.click(screen.getByRole("button", { name: "Abbrechen" }))
    expect(view.onClose).toHaveBeenCalledTimes(1)
    view.unmount()
    expect(bankingRequest).toHaveBeenLastCalledWith("/v1/banking/operations/test-operation/cancel", { method: "POST", body: {}, keepalive: true })
    expect(vi.mocked(bankingRequest).mock.calls[0][1]?.signal?.aborted).toBe(true)
  })
  it("disposes secrets and closes on a session/account invalidation", async () => {
    vi.mocked(bankingRequest).mockResolvedValue(step("tan_required"))
    const view = mount()
    fireEvent.change(await screen.findByLabelText("TAN", { exact: true }), { target: { value: "fixture-only-tan" } })
    act(() => window.dispatchEvent(new Event("va-banking-invalidated")))
    expect(view.onClose).toHaveBeenCalledTimes(1)
    view.unmount()
    expect(bankingRequest).toHaveBeenLastCalledWith("/v1/banking/operations/test-operation/cancel", { method: "POST", body: {}, keepalive: true })
  })
  it("never retries an uncertain start on its own", async () => {
    vi.mocked(bankingRequest).mockRejectedValue(new Error("Fixture transport failure"))
    mount()
    await screen.findByRole("button", { name: "Noch einmal versuchen" })
    expect(bankingRequest).toHaveBeenCalledTimes(1)
  })
  it("only reads the state while the owner approves in the banking app", async () => {
    vi.mocked(bankingRequest).mockResolvedValueOnce(step("approval_pending", { challenge: { text: "Approve fixture", decoupled: true, retry_after_ms: 1100 } }))
      .mockResolvedValueOnce(step("failed", { error: { code: "fints_bank_rejected", message: "Offline rejection" } }))
    mount()
    await screen.findByText("Bitte in deiner Banking-App freigeben")
    await screen.findByText("Nicht verbunden", undefined, { timeout: 3500 })
    expect(vi.mocked(bankingRequest).mock.calls[1]).toMatchObject(["/v1/banking/operations/test-operation", { method: "GET" }])
    expect(bankingRequest).toHaveBeenCalledTimes(2)
  })

  it("polls running start and TAN continuation with GET until account discovery, without repeating either write", async () => {
    vi.useFakeTimers()
    let statusReads = 0
    const discovered = { account_key: "fixture-account", account_number: "123", sub_account: "", iban: "DE001234", bic: "TEST", name: "Offline giro", holder: "Fixture owner", currency: "EUR", can_sync: true, can_balance: true }
    vi.mocked(bankingRequest).mockImplementation(async (path, options) => {
      if (path === "/v1/bank-accounts") return []
      if (path.endsWith("/operations") || path.endsWith("/continue")) return step("running")
      expect(path).toBe("/v1/banking/operations/test-operation")
      expect(options?.method).toBe("GET")
      statusReads++
      return statusReads === 1 ? step("tan_required") : step("accounts_available", { accounts: [discovered] })
    })
    const view = mount()
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(screen.getByText("Warte auf die Bank")).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    await act(async () => {
      fireEvent.change(screen.getByLabelText("TAN"), { target: { value: "fixture-only-tan" } })
      fireEvent.click(screen.getByRole("button", { name: "TAN senden" }))
    })
    expect(screen.getByText("Warte auf die Bank")).toBeTruthy()
    expect(screen.queryByLabelText("TAN")).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    expect(screen.getByRole("group", { name: "Welche Konten soll OpenFibu abrufen?" })).toBeTruthy()
    expect(statusReads).toBe(2)
    const writes = vi.mocked(bankingRequest).mock.calls.filter(([, options]) => options?.method === "POST")
    expect(writes).toHaveLength(2)
    expect(writes[1]).toMatchObject(["/v1/banking/operations/test-operation/continue", { body: { tan: "fixture-only-tan" } }])
    expect(view.onSuccess).not.toHaveBeenCalled()
  })

  it("identifies unavailable bank-source format validation as an instance problem, without exposing raw error text", async () => {
    vi.mocked(bankingRequest).mockResolvedValue(step("failed", { error: { code: "bank_source_validator_unavailable", message: "private-fixture-payload-never-render" } }))
    mount()
    await screen.findByText(/Bankoriginale lassen sich/)
    expect(screen.queryByText(/private-fixture-payload-never-render/)).toBeNull()
    expect(bankingRequest).toHaveBeenCalledTimes(1)
  })
})
