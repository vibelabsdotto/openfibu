// @vitest-environment jsdom
// Offline UI regression tests. Responses below are fixtures, not live-bank evidence.
import { createElement } from "react"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { BankingOperationDialog } from "@/components/banking/banking-operation-dialog"
import { bankingRequest, currentBankingOwner, loadBankConnections, type BankConnection, type BankOperation } from "@/lib/banking-api"

vi.mock("@/lib/banking-api", async (original) => ({ ...await original<typeof import("@/lib/banking-api")>(), bankingRequest: vi.fn(), currentBankingOwner: vi.fn(), loadBankConnections: vi.fn() }))
const owner = { userId: "test-owner", tenantId: "test-tenant", sessionId: "test-session" }
const connection: BankConnection = { id: "test-connection", name: "Fixturebank", bank_id: "12345678", bank_url: "https://bank.example/fints", user_id_hint: "••er", status: "draft", selected_tan_method_id: null, selected_tan_media_name: null, last_sync_at: null, accounts: [] }
const step = (state: BankOperation["state"], extra: Partial<BankOperation> = {}): BankOperation => ({ id: "test-operation", connection_id: connection.id, action: "connect", state, expires_at: new Date(Date.now() + 600_000).toISOString(), ...extra })
function mount(changes: Partial<Parameters<typeof BankingOperationDialog>[0]> = {}) {
  const onClose = vi.fn(); const onSuccess = vi.fn()
  const view = render(createElement(BankingOperationDialog, { userId: owner.userId, owner, connection, action: "connect", onClose, onSuccess, ...changes }))
  return { ...view, onClose, onSuccess }
}
async function start() {
  fireEvent.click(await screen.findByRole("checkbox", { name: /offiziellen HTTPS-Endpunkt/ }))
  const pin = await screen.findByLabelText("Onlinebanking-PIN")
  fireEvent.change(pin, { target: { value: "fixture-only-pin" } })
  fireEvent.click(screen.getByRole("button", { name: "Mit der Bank verbinden" }))
}
async function startWithFakeClock() {
  fireEvent.click(screen.getByRole("checkbox", { name: /offiziellen HTTPS-Endpunkt/ }))
  fireEvent.change(screen.getByLabelText("Onlinebanking-PIN"), { target: { value: "fixture-only-pin" } })
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Mit der Bank verbinden" })) })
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
  it("shows and requires the bank host before the PIN, clears PIN after submission, and never auto-selects a TAN method", async () => {
    vi.mocked(bankingRequest).mockResolvedValue(step("select_tan_method", { tan_methods: [{ id: 900, name: "Test TAN", decoupled: false }, { id: 901, name: "Test App", decoupled: true }] }))
    const view = mount()
    expect(await screen.findByText("bank.example")).toBeTruthy()
    expect(screen.queryByLabelText("Onlinebanking-PIN")).toBeNull()
    await start()
    await screen.findByLabelText("TAN-Verfahren")
    expect(screen.queryByLabelText("Onlinebanking-PIN")).toBeNull()
    expect(screen.getByRole("button", { name: "Gewähltes TAN-Verfahren verwenden" }).hasAttribute("disabled")).toBe(true)
    expect(bankingRequest).toHaveBeenCalledTimes(1)
    expect(vi.mocked(bankingRequest).mock.calls[0]).toMatchObject(["/v1/banking/connections/test-connection/operations", { method: "POST", body: { action: "connect", pin: "fixture-only-pin" } }])
    expect(view.onSuccess).not.toHaveBeenCalled()
  })
  it("keeps challenge text inert and clears the TAN immediately after a single submission", async () => {
    vi.mocked(bankingRequest).mockResolvedValueOnce(step("tan_required", { challenge: { text: '<img src="https://external.example/challenge" onerror="alert(1)">', decoupled: false, retry_after_ms: 0 } })).mockResolvedValueOnce(step("failed", { error: { code: "fints_bank_rejected", message: "Sanitized bank rejection" } }))
    mount(); await start()
    const tan = await screen.findByLabelText("TAN für diesen Vorgang")
    expect(document.querySelector('img[src="https://external.example/challenge"]')).toBeNull()
    expect(screen.getByText(/<img src=/)).toBeTruthy()
    fireEvent.change(tan, { target: { value: "fixture-only-tan" } })
    fireEvent.click(screen.getByRole("button", { name: "TAN einmalig senden" }))
    await screen.findByRole("heading", { name: "Bankvorgang abgelehnt" })
    expect(screen.queryByLabelText("TAN für diesen Vorgang")).toBeNull()
    expect(vi.mocked(bankingRequest).mock.calls[1]).toMatchObject(["/v1/banking/operations/test-operation/continue", { method: "POST", body: { tan: "fixture-only-tan" } }])
    expect(bankingRequest).toHaveBeenCalledTimes(2)
  })
  it("requires separate explicit method and media choices through real Select controls", async () => {
    vi.mocked(bankingRequest).mockResolvedValueOnce(step("select_tan_method", { tan_methods: [{ id: 900, name: "Test TAN", decoupled: false }] }))
      .mockResolvedValueOnce(step("select_tan_media", { tan_media: ["Testgerät A", "Testgerät B"] }))
      .mockResolvedValueOnce(step("tan_required"))
    mount(); await start()
    fireEvent.click(await screen.findByLabelText("TAN-Verfahren"))
    fireEvent.click(await screen.findByRole("option", { name: "Test TAN" }))
    fireEvent.click(screen.getByRole("button", { name: "Gewähltes TAN-Verfahren verwenden" }))
    await screen.findByLabelText("TAN-Medium")
    expect(screen.getByRole("button", { name: "Gewähltes TAN-Medium verwenden" }).hasAttribute("disabled")).toBe(true)
    expect(vi.mocked(bankingRequest).mock.calls[1]).toMatchObject(["/v1/banking/operations/test-operation/continue", { method: "POST", body: { tan_method_id: 900 } }])
    fireEvent.click(screen.getByLabelText("TAN-Medium"))
    const device = await screen.findByRole("option", { name: "Testgerät B" })
    fireEvent.pointerMove(device, { pointerType: "mouse", clientX: 1, clientY: 1 })
    fireEvent.pointerDown(device, { pointerType: "mouse", button: 0 })
    fireEvent.pointerUp(device, { pointerType: "mouse", button: 0 })
    fireEvent.click(device)
    await waitFor(() => expect(screen.getByRole("button", { name: "Gewähltes TAN-Medium verwenden" }).hasAttribute("disabled")).toBe(false))
    fireEvent.click(screen.getByRole("button", { name: "Gewähltes TAN-Medium verwenden" }))
    await screen.findByLabelText("TAN für diesen Vorgang")
    expect(vi.mocked(bankingRequest).mock.calls[2]).toMatchObject(["/v1/banking/operations/test-operation/continue", { method: "POST", body: { tan_media_name: "Testgerät B" } }])
  })
  it("requires account selection and identity consent, omits empty SKR, and reads mapping back before success", async () => {
    const discovered = { account_key: "test-account", account_number: "123", sub_account: "", iban: "DE001234", bic: "TEST", name: "Testgiro", holder: "Fixture owner", currency: "EUR", can_sync: true, can_balance: true }
    const saved = { ...connection, status: "connected" as const, accounts: [{ id: "test-link", bank_account_id: "test-domain", account_key: discovered.account_key, name: discovered.name, iban: discovered.iban, currency: "EUR", can_sync: true, last_sync_at: null }] }
    let written = false
    let confirmRead: ((value: BankConnection[]) => void) | undefined
    vi.mocked(loadBankConnections).mockResolvedValueOnce([connection]).mockImplementationOnce(() => new Promise((resolve) => { confirmRead = resolve }))
    vi.mocked(bankingRequest).mockImplementation(async (path, options) => {
      if (path.endsWith("/operations")) return step("accounts_available", { accounts: [discovered] })
      if (path === "/v1/bank-accounts") return []
      if (options?.method === "PUT") { written = true; return saved }

      return step("cancelled")
    })
    const view = mount(); await start()
    const checkbox = await screen.findByRole("checkbox", { name: "Testgiro · EUR" })
    expect(checkbox.getAttribute("aria-checked")).toBe("false")
    fireEvent.click(checkbox)
    fireEvent.click(screen.getByLabelText("Buchhalterisches Fachkonto"))
    fireEvent.click(await screen.findByRole("option", { name: "Neues Bank-Fachkonto anlegen" }))
    const confirm = screen.getByRole("checkbox", { name: /Kontoinhaber, IBAN und Fachkonto/ })
    expect(confirm.getAttribute("aria-checked")).toBe("false")
    fireEvent.click(confirm)
    fireEvent.click(screen.getByRole("button", { name: /1 Bankkonten zuordnen/ }))
    await waitFor(() => expect(written).toBe(true))
    expect(view.onSuccess).not.toHaveBeenCalled()
    const mapping = vi.mocked(bankingRequest).mock.calls.find(([, options]) => options?.method === "PUT")
    expect(mapping?.[1]?.body).toEqual({ operation_id: "test-operation", accounts: [{ account_key: "test-account", name: "Testgiro" }] })
    await act(async () => confirmRead?.([saved]))
    await waitFor(() => expect(view.onSuccess).toHaveBeenCalledWith({ connection: saved }))
  })
  it("expires a TAN challenge and destroys the entered value without a bank retry", async () => {
    vi.mocked(bankingRequest).mockResolvedValue(step("tan_required", { expires_at: new Date(Date.now() + 500).toISOString() }))
    mount(); await start()
    fireEvent.change(await screen.findByLabelText("TAN für diesen Vorgang"), { target: { value: "fixture-only-tan" } })
    await screen.findByRole("heading", { name: "Bankvorgang abgelaufen" }, { timeout: 2500 })
    expect(screen.queryByLabelText("TAN für diesen Vorgang")).toBeNull()
    expect(bankingRequest).toHaveBeenCalledTimes(2)
    expect(bankingRequest).toHaveBeenLastCalledWith("/v1/banking/operations/test-operation/cancel", { method: "POST", body: {}, keepalive: true })
  })
  it("aborts and disposes an active operation on close", async () => {
    vi.mocked(bankingRequest).mockResolvedValue(step("tan_required"))
    const view = mount(); await start(); await screen.findByLabelText("TAN für diesen Vorgang")
    fireEvent.click(screen.getByRole("button", { name: "Abbrechen und Bankdialog schließen" }))
    expect(view.onClose).toHaveBeenCalledTimes(1)
    expect(bankingRequest).toHaveBeenLastCalledWith("/v1/banking/operations/test-operation/cancel", { method: "POST", body: {}, keepalive: true })
    expect(vi.mocked(bankingRequest).mock.calls[0][1]?.signal?.aborted).toBe(true)
  })
  it("disposes secrets and closes on a session/account invalidation", async () => {
    vi.mocked(bankingRequest).mockResolvedValue(step("tan_required"))
    const view = mount(); await start()
    fireEvent.change(await screen.findByLabelText("TAN für diesen Vorgang"), { target: { value: "fixture-only-tan" } })
    act(() => window.dispatchEvent(new Event("va-banking-invalidated")))
    expect(view.onClose).toHaveBeenCalledTimes(1)
    expect(document.querySelector('input[type="password"]')).toBeNull()
    expect(bankingRequest).toHaveBeenLastCalledWith("/v1/banking/operations/test-operation/cancel", { method: "POST", body: {}, keepalive: true })
  })
  it("never retries an uncertain initial login", async () => {
    vi.mocked(bankingRequest).mockRejectedValue(new Error("Fixture transport failure"))
    mount(); await start()
    await screen.findByText(/Vorgangs-ID ist nicht bekannt/)
    expect(screen.queryByRole("button", { name: "Mit der Bank verbinden" })).toBeNull()
    expect(bankingRequest).toHaveBeenCalledTimes(1)
  })
  it("requires a new connection after disconnect, never just a PIN", async () => {
    mount({ connection: { ...connection, status: "disconnected", user_id_hint: "" } })
    await screen.findByText("Neue Verbindung erforderlich")
    expect(screen.queryByLabelText("Onlinebanking-PIN")).toBeNull()
    expect(screen.queryByRole("button", { name: "Mit der Bank verbinden" })).toBeNull()
    expect(bankingRequest).not.toHaveBeenCalled()
  })
  it("serializes decoupled POST polls and observes the bank's retry delay", async () => {
    let resolvePoll: ((value: BankOperation) => void) | undefined
    const pending = step("approval_pending", { challenge: { text: "Approve fixture", decoupled: true, retry_after_ms: 1100 } })
    vi.mocked(bankingRequest).mockResolvedValueOnce(pending).mockImplementationOnce(() => new Promise((resolve) => { resolvePoll = resolve }))
    mount(); await start()
    await screen.findByRole("heading", { name: "In der Banking-App freigeben" })
    expect(bankingRequest).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(bankingRequest).toHaveBeenCalledTimes(2), { timeout: 3000 })
    await new Promise((resolve) => setTimeout(resolve, 1200))
    expect(bankingRequest).toHaveBeenCalledTimes(2)
    expect(vi.mocked(bankingRequest).mock.calls[1]).toMatchObject(["/v1/banking/operations/test-operation/continue", { method: "POST", body: {} }])
    await act(async () => resolvePoll?.(step("failed")))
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
    await startWithFakeClock()
    expect(screen.getByRole("heading", { name: "Bankanfrage läuft" })).toBeTruthy()
    expect(screen.queryByLabelText("Onlinebanking-PIN")).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    await act(async () => {
      fireEvent.change(screen.getByLabelText("TAN für diesen Vorgang"), { target: { value: "fixture-only-tan" } })
      fireEvent.click(screen.getByRole("button", { name: "TAN einmalig senden" }))
    })
    expect(screen.getByRole("heading", { name: "Bankanfrage läuft" })).toBeTruthy()
    expect(screen.queryByLabelText("TAN für diesen Vorgang")).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    expect(screen.getByRole("heading", { name: "Eigene Konten zuordnen" })).toBeTruthy()
    expect(statusReads).toBe(2)
    const writes = vi.mocked(bankingRequest).mock.calls.filter(([, options]) => options?.method === "POST")
    expect(writes).toHaveLength(2)
    expect(writes[1]).toMatchObject(["/v1/banking/operations/test-operation/continue", { body: { tan: "fixture-only-tan" } }])
    expect(view.onSuccess).not.toHaveBeenCalled()
  })

  it("still reads the outcome after the final allowed decoupled POST instead of trapping the dialog in running", async () => {
    vi.useFakeTimers()
    let bankPolls = 0
    const pending = step("approval_pending", { challenge: { text: "Offline approval fixture", decoupled: true, retry_after_ms: 1100 } })
    vi.mocked(bankingRequest).mockImplementation(async (path, options) => {
      if (path.endsWith("/operations")) return pending
      if (path.endsWith("/continue")) {
        bankPolls++
        return bankPolls === 60 ? step("running") : pending
      }
      expect(options?.method).toBe("GET")
      return step("failed", { error: { code: "fints_bank_rejected", message: "Offline final bank rejection" } })
    })
    mount()
    await startWithFakeClock()
    for (let index = 0; index < 60; index++) await act(async () => { await vi.advanceTimersByTimeAsync(1100) })
    expect(bankPolls).toBe(60)
    expect(screen.getByRole("heading", { name: "Bankanfrage läuft" })).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    expect(screen.getByRole("heading", { name: "Bankvorgang abgelehnt" })).toBeTruthy()
    expect(vi.mocked(bankingRequest).mock.calls.filter(([, options]) => options?.method === "GET")).toHaveLength(1)
    expect(bankPolls).toBe(60)
  })

  it("identifies unavailable bank-source format validation as an instance problem, without exposing raw error text", async () => {
    vi.mocked(bankingRequest).mockResolvedValue(step("failed", { error: { code: "bank_source_validator_unavailable", message: "private-fixture-payload-never-render" } }))
    mount(); await start()
    await screen.findByText(/Dokumentenvalidierung/)
    expect(screen.queryByText(/private-fixture-payload-never-render/)).toBeNull()
    expect(screen.queryByText("Die Bank hat den Vorgang abgelehnt")).toBeNull()
    expect(bankingRequest).toHaveBeenCalledTimes(1)
  })
})
