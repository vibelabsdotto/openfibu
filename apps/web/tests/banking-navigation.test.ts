// @vitest-environment jsdom
// Offline navigation and local-management regressions. All responses are fixtures.
import { createElement } from "react"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { BankingSettings } from "@/components/banking/banking-settings"
import { TransactionsPage } from "@/components/banking/transactions-page"
import { RecentMovements } from "@/components/dashboard/bank-cards"
import { bankingRequest, currentBankingOwner, loadBankConnections, type BankConnection, type BankingStatus } from "@/lib/banking-api"

vi.mock("@/lib/banking-api", async (original) => ({ ...await original<typeof import("@/lib/banking-api")>(), bankingRequest: vi.fn(), currentBankingOwner: vi.fn(), loadBankConnections: vi.fn() }))
const owner = { userId: "fixture-owner", tenantId: "fixture-tenant", sessionId: "fixture-session" }
const status: BankingStatus = { configured: false, can_manage: true, reason: "fints_product_id_missing", product_version: "0.1.0", pin_storage: "memory_only" }
const connection: BankConnection = { id: "fixture-connection", name: "Offline-Fixturebank", bank_id: "12345678", bank_url: "https://bank.example/fints", user_id_hint: "", status: "connected", selected_tan_method_id: null, selected_tan_media_name: null, last_sync_at: null, accounts: [] }

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, "error")
  vi.mocked(currentBankingOwner).mockResolvedValue(owner)
  vi.mocked(loadBankConnections).mockResolvedValue([connection])
  vi.mocked(bankingRequest).mockImplementation(async (path) => path === "/v1/banking/status" ? status : { items: [], total: 0, limit: 25, offset: 0 })
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe("Bank navigation preserves real link semantics", () => {
  it.each([
    { page: "transactions", name: "Bankverbindungen", href: "/settings" },
    { page: "settings", name: "Umsätze auswählen und importieren", href: "/transactions" },
  ])("renders the $page navigation as a focusable link without Base UI errors", async ({ page, name, href }) => {
    render(page === "transactions"
      ? createElement(TransactionsPage, { userId: owner.userId, today: "2026-09-13" })
      : createElement(BankingSettings, { userId: owner.userId }))
    const link = await screen.findByRole("link", { name })
    expect(link.tagName).toBe("A")
    expect(link.getAttribute("href")).toBe(href)
    expect(link.getAttribute("role")).not.toBe("button")
    link.focus()
    expect(document.activeElement).toBe(link)
    expect(console.error).not.toHaveBeenCalled()
  })
})

describe("Bank movement status from offline Booking DTO fixtures", () => {
  it("shows amount allocation and journal posting independently, preferring additive statuses", async () => {
    const statuses = [
      { allocation_status: "unassigned", journal_status: "unposted", expected: "Betrag nicht zugeordnet, nicht im Journal gebucht" },
      { allocation_status: "partial", journal_status: "partial", expected: "Betrag teilweise zugeordnet, teilweise im Journal gebucht" },
      { allocation_status: "complete", journal_status: "unposted", expected: "Betrag vollständig zugeordnet, nicht im Journal gebucht" },
      { allocation_status: "complete", journal_status: "posted", expected: "Betrag vollständig zugeordnet, im Journal gebucht" },
    ]
    const rows = statuses.map(({ allocation_status, journal_status }, index) => ({ id: `fixture-${index}`, notes: `Offline Bewegung ${index}`, document_number: "", booking_date: "2026-09-13", amount: 10000, currency: "EUR", status: "linked", allocation_status, journal_status }))
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(rows), { status: 200 }))
    vi.stubGlobal("fetch", fetch)
    render(createElement(RecentMovements, { today: "2026-09-13", revision: 0, retry: vi.fn() }))
    for (const row of statuses) expect(await screen.findByText(`13.09.2026, ${row.expected}`)).toBeTruthy()
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch.mock.calls[0][0]).toBe("/v1/bookings?type=bank")
    expect(console.error).not.toHaveBeenCalled()
  })
  it("never infers journal posting from legacy linked, open or ok when additive fields are absent or null", async () => {
    const rows = [
      { id: "fixture-linked", status: "linked" },
      { id: "fixture-open", status: "open" },
      { id: "fixture-ok", status: "ok", allocation_status: null, journal_status: null },
    ].map((row) => ({ ...row, notes: row.id, document_number: "", booking_date: "2026-09-13", amount: 10000, currency: "EUR" }))
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(rows), { status: 200 })))
    render(createElement(RecentMovements, { today: "2026-09-13", revision: 0, retry: vi.fn() }))
    expect(await screen.findByText("13.09.2026, Betrag zugeordnet, Journalstatus unbekannt")).toBeTruthy()
    expect(screen.getAllByText("13.09.2026, Zuordnung offen, Journalstatus unbekannt")).toHaveLength(2)
    expect(screen.queryByText(/im Journal gebucht/i)).toBeNull()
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
    expect(screen.getByRole("menuitem", { name: "Verbindung und Konten mit neuer PIN prüfen" }).getAttribute("aria-disabled")).toBe("true")
    expect(screen.getByRole("button", { name: "Bank hinzufügen" }).hasAttribute("disabled")).toBe(true)
    fireEvent.click(button)
    await screen.findByRole("alertdialog")
    expect(vi.mocked(bankingRequest).mock.calls.filter(([, options]) => options?.method === "PATCH" || options?.method === "DELETE")).toHaveLength(0)
    if (action === "rename") fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Renamed offline fixture" } })
    fireEvent.click(screen.getByRole("button", { name: confirm }))
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull())
    expect(vi.mocked(bankingRequest).mock.calls.filter(([, options]) => options?.method === method)).toHaveLength(1)
    expect(vi.mocked(loadBankConnections).mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(vi.mocked(bankingRequest).mock.calls.some(([path]) => path.includes("/operations"))).toBe(false)
    expect(console.error).not.toHaveBeenCalled()
  })

  it("does not expose local management to non-owners", async () => {
    vi.mocked(bankingRequest).mockResolvedValue({ ...status, can_manage: false })
    render(createElement(BankingSettings, { userId: owner.userId }))
    await screen.findByText("Bankverbindungen verwalten nur Eigentümer")
    for (const name of ["TAN-Auswahl zurücksetzen", "Verbindung trennen", "Umbenennen"]) expect(screen.queryByRole("menuitem", { name })).toBeNull()
    expect(screen.queryByRole("button", { name: /^Aktionen für/ })).toBeNull()
    expect(loadBankConnections).not.toHaveBeenCalled()
  })

  it("keeps local management blocked when reloading the saved state fails", async () => {
    render(createElement(BankingSettings, { userId: owner.userId }))
    await screen.findByText(connection.name)
    vi.mocked(loadBankConnections).mockRejectedValue(new Error("Offline fixture read failure"))
    fireEvent.click(screen.getByRole("button", { name: "Gespeicherten Stand laden" }))
    await screen.findByText("Verbindungen nicht vollständig gelesen")
    fireEvent.click(screen.getByRole("button", { name: `Aktionen für ${connection.name}` }))
    for (const name of ["TAN-Auswahl zurücksetzen", "Verbindung trennen", "Umbenennen"]) expect((await screen.findByRole("menuitem", { name })).getAttribute("aria-disabled")).toBe("true")
  })
})
