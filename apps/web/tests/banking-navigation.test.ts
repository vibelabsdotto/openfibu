// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router"
// Offline navigation and local-management regressions. All responses are fixtures.
import { createElement } from "react"
import { cleanup, fireEvent, render as mount, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { BankingSettings } from "@/components/banking/banking-settings"
import { TransactionsPage } from "@/components/banking/transactions-page"
import { bankingRequest, currentBankingOwner, loadBankConnections, type BankConnection, type BankingStatus } from "@/lib/banking-api"
import { CheckedSessionContext } from "@/lib/use-session"

vi.mock("@/lib/banking-api", async (original) => ({ ...await original<typeof import("@/lib/banking-api")>(), bankingRequest: vi.fn(), currentBankingOwner: vi.fn(), loadBankConnections: vi.fn() }))
function render(element: React.ReactElement) {
  const routeTree = createRootRoute({component: () => element})
  const router = createRouter({routeTree, history: createMemoryHistory({initialEntries:["/"]})})
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return mount(createElement(QueryClientProvider, { client },
    createElement(CheckedSessionContext.Provider, { value: session }, createElement(RouterProvider, {router}))))
}
const owner = { userId: "fixture-owner", tenantId: "fixture-tenant", sessionId: "fixture-session" }
const session = { user: { id: owner.userId, name: "Fixture", email: "fixture@example.com", role: "owner" }, scope: "fixture", stamp: "fixture", owner }
const status: BankingStatus = { configured: false, can_manage: true, reason: "fints_product_id_missing", product_version: "0.1.0", credential_storage: { available: true, reason: null }, banks: [] }
const connection: BankConnection = { id: "fixture-connection", name: "Offline-Fixturebank", bank: "fints", bank_id: "12345678", bank_url: "https://bank.example/fints", user_id_hint: "", status: "connected", selected_tan_method_id: 900, selected_tan_media_name: null, last_sync_at: null, accounts: [] }

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, "error")
  vi.mocked(currentBankingOwner).mockResolvedValue(owner)
  vi.mocked(loadBankConnections).mockResolvedValue([connection])
  vi.mocked(bankingRequest).mockImplementation(async (path) => path === "/v1/banking/status" ? status : { items: [], total: 0, limit: 25, offset: 0 })
  vi.stubGlobal("scrollTo", vi.fn())
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe("Bank navigation preserves real link semantics", () => {
  it.each([
    { page: "settings", name: "Zu den Umsätzen", href: "/transactions?tab=import" },
  ])("renders the $page navigation as a focusable link without Base UI errors", async ({ page, name, href }) => {
    render(page === "transactions"
      ? createElement(TransactionsPage, { userId: owner.userId, today: "2026-09-13" })
      : createElement(BankingSettings, { userId: owner.userId }))
    const link = await screen.findByRole("link", { name }, { timeout: 4000 })
    expect(link.tagName).toBe("A")
    expect(link.getAttribute("href")).toBe(href)
    expect(link.getAttribute("role")).not.toBe("button")
    link.focus()
    expect(document.activeElement).toBe(link)
    expect(console.error).not.toHaveBeenCalled()
  })
})

describe("Local connection management without FinTS product configuration", () => {
  it.each([
    { action: "reset", label: "TAN-Auswahl zurücksetzen", confirm: "TAN-Auswahl jetzt zurücksetzen", method: "PATCH", body: { reset_tan: true } },
    { action: "disconnect", label: "Verbindung trennen", confirm: "Verbindung endgültig trennen", method: "DELETE", body: undefined },
    { action: "rename", label: "Umbenennen", confirm: "Namen speichern", method: "PATCH", body: { name: "Renamed offline fixture" } },
  ])("permits confirmed $action and reads back exact local state without starting bank contact", async ({ action, label, confirm, method, body }) => {
    let saved: BankConnection = { ...connection, user_id_hint: "••er", selected_tan_method_id: 900, selected_tan_media_name: "Fixture phone" }
    vi.mocked(loadBankConnections).mockImplementation(async () => [saved])
    vi.mocked(bankingRequest).mockImplementation(async (path, options) => {
      if (path === "/v1/banking/status") return status
      expect(path).toBe(`/v1/banking/connections/${connection.id}`)
      if (!options?.method) return saved
      expect(options?.method).toBe(method)
      expect(options?.body).toEqual(body)
      saved = action === "disconnect" ? { ...saved, status: "disconnected", user_id_hint: "", selected_tan_method_id: null, selected_tan_media_name: null }
        : action === "reset" ? { ...saved, selected_tan_method_id: null, selected_tan_media_name: null }
        : { ...saved, name: "Renamed offline fixture" }
      return saved
    })
    render(createElement(BankingSettings, { userId: owner.userId }))
    fireEvent.click(await screen.findByRole("button", { name: `Aktionen für ${connection.name}` }))
    const button = await screen.findByRole("menuitem", { name: label })
    expect(button.getAttribute("aria-disabled")).not.toBe("true")
    expect(screen.getByRole("menuitem", { name: "Konten neu auswählen" }).getAttribute("aria-disabled")).toBe("true")
    expect(screen.getByRole("button", { name: "Bank verbinden" }).hasAttribute("disabled")).toBe(true)
    fireEvent.click(button)
    await screen.findByRole("alertdialog")
    expect(vi.mocked(bankingRequest).mock.calls.filter(([, options]) => options?.method === "PATCH" || options?.method === "DELETE")).toHaveLength(0)
    if (action === "rename") fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Renamed offline fixture" } })
    fireEvent.click(screen.getByRole("button", { name: confirm }))
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull())
    expect(vi.mocked(bankingRequest).mock.calls.filter(([, options]) => options?.method === method)).toHaveLength(1)
    expect(loadBankConnections).toHaveBeenCalledTimes(1)
    expect(bankingRequest).toHaveBeenCalledWith(`/v1/banking/connections/${connection.id}`, {signal:expect.any(AbortSignal)})
    expect(vi.mocked(bankingRequest).mock.calls.some(([path]) => path.includes("/operations"))).toBe(false)
    expect(console.error).not.toHaveBeenCalled()
  })

  it("does not expose local management to non-owners", async () => {
    vi.mocked(bankingRequest).mockResolvedValue({ ...status, can_manage: false })
    render(createElement(BankingSettings, { userId: owner.userId }))
    await screen.findByText("Bankzugänge verwaltet nur der Inhaber")
    for (const name of ["TAN-Auswahl zurücksetzen", "Verbindung trennen", "Umbenennen"]) expect(screen.queryByRole("menuitem", { name })).toBeNull()
    expect(screen.queryByRole("button", { name: /^Aktionen für/ })).toBeNull()
    expect(loadBankConnections).not.toHaveBeenCalled()
  })

  it("keeps local management blocked when reloading the saved state fails", async () => {
    render(createElement(BankingSettings, { userId: owner.userId }))
    await screen.findByText(connection.name)
    vi.mocked(loadBankConnections).mockRejectedValue(new Error("Offline fixture read failure"))
    fireEvent.click(screen.getByRole("button", { name: "Neu laden" }))
    await screen.findByText("Bankzugänge nicht vollständig geladen")
    fireEvent.click(screen.getByRole("button", { name: `Aktionen für ${connection.name}` }))
    for (const name of ["TAN-Auswahl zurücksetzen", "Verbindung trennen", "Umbenennen"]) expect((await screen.findByRole("menuitem", { name })).getAttribute("aria-disabled")).toBe("true")
  })
})
