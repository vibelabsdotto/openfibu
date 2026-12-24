// @vitest-environment jsdom
// Offline import regressions. All responses are synthetic, never live bank data.
import { createElement } from "react"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  ImportPreview, buildImportCommit, commitBankingImport, filterImportItems, formatImportAmount,
  readBankingImport, verifyImportedSelection,
} from "@/components/banking/import-preview"
import { bankSyncValidation } from "@/components/banking/transactions-page"
import { BankingApiError, bankingRequest, currentBankingOwner, type BankConnection, type BankingOwner, type ImportDetail, type ImportItem } from "@/lib/banking-api"

vi.mock("@/lib/banking-api", async (original) => ({
  ...await original<typeof import("@/lib/banking-api")>(),
  bankingRequest: vi.fn(),
  currentBankingOwner: vi.fn(),
}))
vi.mock("@/components/banking/use-banking-access", () => ({ useBankingAccess: vi.fn() }))
vi.mock("@/components/banking/banking-operation-dialog", () => ({ BankingOperationDialog: () => null }))

const owner: BankingOwner = { userId: "owner-a", tenantId: "tenant-a", sessionId: "session-a" }
function row(id: string, status: ImportItem["status"] = "new", changes: Partial<ImportItem> = {}): ImportItem {
  return {
    id, bank_account_id: "bank-a", account_name: "Geschäftskonto", booking_date: "2026-09-10", value_date: "2026-09-11",
    amount: 1234567, amount_eur: "123.4567", currency: "EUR", counterparty_name: "Kunde", counterparty_iban: "DE00123",
    purpose: "Rechnung 2026-001", status, review_reason: status === "review" ? "Bestandsabgleich erforderlich" : null,
    booking_id: status === "imported" ? `booking-${id}` : null, ...changes,
  }
}
function preview(items = [row("new"), row("review", "review"), row("duplicate", "duplicate"), row("unsupported", "unsupported"), row("imported", "imported")]): ImportDetail {
  return {
    id: "run-a", connection_id: "connection-a", connection_name: "Hausbank", status: "preview", version: 3,
    from: "2026-09-01", to: "2026-09-13", created_at: "2026-09-13T10:00:00Z",
    counts: items.reduce((counts, item) => { counts[item.status]++; return counts }, { new: 0, review: 0, duplicate: 0, unsupported: 0, imported: 0 }), items,
  }
}
function saved(ids = ["new"]): ImportDetail {
  return { ...preview(ids.map((id) => row(id, "imported"))), status: "committed", version: 4 }
}
const connection: BankConnection = {
  id: "connection-a", name: "Hausbank", bank_id: "12345678", bank_url: "https://bank.example/fints", user_id_hint: "a***",
  status: "connected", selected_tan_method_id: null, selected_tan_media_name: null, last_sync_at: null,
  accounts: [
    { id: "link-eur", bank_account_id: "bank-a", account_key: "a", name: "Giro", iban: "DE00123", currency: "EUR", can_sync: true, last_sync_at: null },
    { id: "link-usd", bank_account_id: "bank-b", account_key: "b", name: "USD", iban: "DE00456", currency: "USD", can_sync: true, last_sync_at: null },
    { id: "link-no-sync", bank_account_id: "bank-c", account_key: "c", name: "Depot", iban: "DE00789", currency: "EUR", can_sync: false, last_sync_at: null },
  ],
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(currentBankingOwner).mockResolvedValue(owner)
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected network call in offline import test")))
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe("Importauswahl und Prüfbestätigung", () => {
  it("requires an explicit selection and separate review consent", () => {
    expect(() => buildImportCommit(preview(), [], [])).toThrow("mindestens")
    expect(() => buildImportCommit(preview(), ["review"], [])).toThrow("ausdrücklich")
    expect(buildImportCommit(preview(), ["new", "review"], ["review"])).toEqual({
      version: 3, transaction_ids: ["new", "review"], reviewed_ids: ["review"],
    })
  })
  it.each(["duplicate", "unsupported", "imported", "foreign"]) ("rejects ineligible or foreign row %s", (id) => {
    expect(() => buildImportCommit(preview(), [id], [])).toThrow("nicht importierbaren")
  })
  it("does not allow reviewed_ids to import unselected rows or bypass deduplication", () => {
    expect(() => buildImportCommit(preview(), ["new"], ["review"])).toThrow("Prüfbestätigung")
    expect(() => buildImportCommit(preview(), ["new"], ["new"])).toThrow("Prüfbestätigung")
    expect(() => buildImportCommit(preview(), ["duplicate"], ["duplicate"])).toThrow()
  })
  it("rejects repeated identities, non-EUR, existing booking IDs and terminal runs", () => {
    expect(() => buildImportCommit(preview(), ["new", "new"], [])).toThrow("doppelte IDs")
    expect(() => buildImportCommit(preview([row("a"), row("a")]), ["a"], [])).toThrow("doppelte IDs")
    expect(() => buildImportCommit(preview([row("a", "new", { currency: "USD" })]), ["a"], [])).toThrow()
    expect(() => buildImportCommit(preview([row("a", "new", { booking_id: "exists" })]), ["a"], [])).toThrow()
    expect(() => buildImportCommit({ ...preview(), status: "committed" }, ["new"], [])).toThrow()
    expect(() => buildImportCommit({ ...preview(), status: "failed" }, ["new"], [])).toThrow()
    expect(() => buildImportCommit({ ...preview(), version: 0 }, ["new"], [])).toThrow()
  })
  it("preserves exact decimal source, even beyond JS safe integers", () => {
    expect(formatImportAmount("-9007199254740993.0001", "EUR")).toBe("−9.007.199.254.740.993,0001 €")
    expect(formatImportAmount("0.0100", "EUR")).toBe("0,01 €")
    expect(Object.keys(buildImportCommit(preview(), ["new"], []))).toEqual(["version", "transaction_ids", "reviewed_ids"])
  })
  it("filters own accounts, states and plain counterparty/purpose text without changing selection", () => {
    const data = preview([row("a"), row("b", "review", { bank_account_id: "bank-b", purpose: "Miete BERLIN" })])
    expect(filterImportItems(data.items, { query: "berlin", accountId: "bank-b" }).map((item) => item.id)).toEqual(["b"])
    expect(filterImportItems(data.items, { query: "", accountId: "all" })).toHaveLength(2)
    expect(data.items[1].status).toBe("review")
  })
  it.each([
    ["148,75", ["a"]], ["148.75", ["a"]], ["-148,75 €", ["a"]], ["−148,75", ["a"]],
    ["1.500,00", ["b"]], ["1500", ["b"]], ["1.500", ["b"]], ["1500.00", ["b"]], ["1500,00 EUR", ["b"]],
    ["-1.500,00", []], ["Rechnung 101", ["b"]],
  ])("finds amounts the way they are shown and typed: %s", (query, ids) => {
    const items = [
      row("a", "new", { amount_eur: "-148.7500", purpose: "Büro" }),
      row("b", "new", { amount_eur: "1500.0000", purpose: "Rechnung 101" }),
    ]
    expect(filterImportItems(items, { query, accountId: "all" }).map((item) => item.id)).toEqual(ids)
  })
})

describe("Commit und verbindliches Rücklesen", () => {
  it("posts only identity/version/review consent, then GETs the exact saved run", async () => {
    vi.mocked(bankingRequest).mockResolvedValueOnce(preview()).mockResolvedValueOnce(saved(["new", "review"]))
    const signal = new AbortController().signal
    const result = await commitBankingImport(preview(), ["new", "review"], ["review"], owner.userId, owner, signal)
    expect(bankingRequest).toHaveBeenNthCalledWith(1, "/v1/banking/imports/run-a/commit", {
      method: "POST", body: { version: 3, transaction_ids: ["new", "review"], reviewed_ids: ["review"] }, signal,
    })
    expect(bankingRequest).toHaveBeenNthCalledWith(2, "/v1/banking/imports/run-a", { signal })
    expect(currentBankingOwner).toHaveBeenCalledTimes(2)
    expect(currentBankingOwner).toHaveBeenLastCalledWith(owner.userId, owner, signal)
    expect(result.status).toBe("committed")
  })
  it.each([
    saved([]),
    { ...saved(), id: "another-run" },
    { ...saved(), status: "preview" },
    { ...saved(), items: [row("new", "imported", { booking_id: null })] },
    { ...saved(), items: [row("new", "imported", { booking_id: " " })] },
    { ...saved(), items: [row("new", "new", { booking_id: "booking-a" })] },
  ])("does not confirm an incomplete or wrong saved result", async (result) => {
    vi.mocked(bankingRequest).mockResolvedValueOnce(saved()).mockResolvedValueOnce(result)
    await expect(commitBankingImport(preview(), ["new"], [], owner.userId, owner, new AbortController().signal)).rejects.toThrow()
    expect(bankingRequest).toHaveBeenCalledTimes(2)
  })
  it("rejects duplicate IDs in readback and requires all selected rows", () => {
    expect(verifyImportedSelection(saved(), "run-a", ["new", "review"])).toBe(false)
    expect(verifyImportedSelection({ ...saved(), items: [row("new", "imported"), row("new", "imported")] }, "run-a", ["new"])).toBe(false)
    expect(verifyImportedSelection(saved(), "run-a", [])).toBe(false)
    expect(verifyImportedSelection(saved(), "run-a", ["new"])).toBe(true)
  })
  it("never posts when account/session ownership validation fails", async () => {
    vi.mocked(currentBankingOwner).mockRejectedValueOnce(new Error("Session changed"))
    await expect(commitBankingImport(preview(), ["new"], [], owner.userId, owner, new AbortController().signal)).rejects.toThrow("Session changed")
    expect(bankingRequest).not.toHaveBeenCalled()
  })
  it("does not accept readback after a tenant/session change", async () => {
    vi.mocked(bankingRequest).mockResolvedValue(saved())
    vi.mocked(currentBankingOwner).mockResolvedValueOnce(owner).mockRejectedValueOnce(new Error("Tenant changed"))
    await expect(commitBankingImport(preview(), ["new"], [], owner.userId, owner, new AbortController().signal)).rejects.toThrow("Tenant changed")
  })
  it("does not retry a failed POST or a failed GET", async () => {
    vi.mocked(bankingRequest).mockRejectedValueOnce(new Error("timeout"))
    await expect(commitBankingImport(preview(), ["new"], [], owner.userId, owner, new AbortController().signal)).rejects.toThrow("timeout")
    expect(bankingRequest).toHaveBeenCalledTimes(1)
    vi.mocked(bankingRequest).mockReset().mockResolvedValueOnce(saved()).mockRejectedValueOnce(new Error("readback timeout"))
    await expect(commitBankingImport(preview(), ["new"], [], owner.userId, owner, new AbortController().signal)).rejects.toThrow("readback timeout")
    expect(bankingRequest).toHaveBeenCalledTimes(2)
  })
  it("aborts before sending and rejects a late response after close", async () => {
    const alreadyClosed = new AbortController()
    alreadyClosed.abort()
    await expect(readBankingImport("run-a", owner.userId, owner, alreadyClosed.signal)).rejects.toThrow()
    expect(bankingRequest).not.toHaveBeenCalled()
    const controller = new AbortController()
    vi.mocked(bankingRequest).mockImplementationOnce(async () => { controller.abort(); return saved() })
    await expect(commitBankingImport(preview(), ["new"], [], owner.userId, owner, controller.signal)).rejects.toThrow()
    expect(bankingRequest).toHaveBeenCalledTimes(1)
  })
})

describe("Bankbewegungen erfassen mit echten UI-Controls und Offline-Antworten", () => {
  function mountImport() {
    const onCommitted = vi.fn()
    render(createElement(ImportPreview, {
      userId: owner.userId, owner, importId: "run-a", filters: { query: "", accountId: "all" },
      onFiltersChange: vi.fn(), onClose: vi.fn(), onCommitted,
    }))
    return onCommitted
  }
  async function confirmCapture() {
    const button = await screen.findByRole("button", { name: "1 Umsatz übernehmen" })
    fireEvent.click(button)
    expect(screen.queryByRole("alertdialog")).toBeNull()
  }
  it("captures selected bank movements without a policy request, and confirms capture only after exact readback", async () => {
    let commitSent = false
    let confirmRead: ((detail: ImportDetail) => void) | undefined
    vi.mocked(bankingRequest).mockImplementation(async (path, options) => {
      if (options?.method === "POST") { commitSent = true; return saved() }
      expect(path).toBe("/v1/banking/imports/run-a")
      return commitSent ? new Promise<ImportDetail>((resolve) => { confirmRead = resolve }) : preview([row("new")])
    })
    const onCommitted = mountImport()
    expect(await screen.findByText(/Der Import ordnet keine Beträge zu, bucht nichts ins Journal/)).toBeTruthy()
    await confirmCapture()
    await waitFor(() => expect(confirmRead).toBeTypeOf("function"))
    expect(onCommitted).not.toHaveBeenCalled()
    await act(async () => confirmRead?.(saved()))
    await waitFor(() => expect(onCommitted).toHaveBeenCalledWith(saved(), 1))
    expect(await screen.findByText(/Das bestätigt keine Journalbuchung/)).toBeTruthy()
    expect(screen.queryByText("Erfasst", { selector: '[data-slot="badge"]' })).toBeNull()
    fireEvent.click(screen.getByText(/schon vorhanden/))
    expect(await screen.findByText("Erfasst", { selector: '[data-slot="badge"]' })).toBeTruthy()
    expect(vi.mocked(bankingRequest).mock.calls.map(([path]) => path)).toEqual([
      "/v1/banking/imports/run-a", "/v1/banking/imports/run-a/commit", "/v1/banking/imports/run-a",
    ])
    expect(vi.mocked(bankingRequest).mock.calls[1][1]?.body).toEqual({ version: 3, transaction_ids: ["new"], reviewed_ids: [] })
  })
  it.each(["capture_policy_missing", "unknown_constraint", "banking_conflict"])("stops after HTTP 409 %s without reload/login advice or automatic retry", async (code) => {
    vi.mocked(bankingRequest).mockImplementation(async (_path, options) => {
      if (options?.method === "POST") throw new BankingApiError(409, code)
      return preview([row("new")])
    })
    const onCommitted = mountImport()
    await confirmCapture()
    await screen.findByText("Import konnte nicht verarbeitet werden")
    const alert = screen.getByRole("alert")
    expect(alert.textContent).toContain("nicht unverändert")
    expect(alert.textContent).not.toMatch(/anderer Vorgang|parallel|neu laden|anmeld|laufender Schreibvorgang/i)
    expect(screen.queryByRole("button", { name: "Vorschau neu laden" })).toBeNull()
    expect(screen.queryByRole("button", { name: "Gespeicherten Stand prüfen" })).toBeNull()
    expect(screen.getByRole("button", { name: "0 Umsätze übernehmen" }).hasAttribute("disabled")).toBe(true)
    expect(bankingRequest).toHaveBeenCalledTimes(2)
    expect(onCommitted).not.toHaveBeenCalled()
  })
  it("reloads only a known stale preview, selects new rows again and keeps deselected ones out", async () => {
    vi.mocked(bankingRequest).mockImplementation(async (_path, options) => {
      if (options?.method === "POST") throw new BankingApiError(409, "preview_stale")
      return preview([row("new"), row("private", "new", { counterparty_name: "Privat" }), row("review", "review", { counterparty_name: "Prüffall" })])
    })
    mountImport()
    fireEvent.click(await screen.findByRole("checkbox", { name: "Umsatz auswählen: Privat" }))
    await confirmCapture()
    await screen.findByText("Import konnte nicht verarbeitet werden")
    expect(screen.getByRole("alert").textContent).toContain("nicht mehr aktuell")
    fireEvent.click(screen.getByRole("button", { name: "Vorschau neu laden" }))
    await waitFor(() => expect(screen.getByRole("checkbox", { name: "Umsatz auswählen: Kunde" }).hasAttribute("disabled")).toBe(false))
    expect(screen.getByRole("checkbox", { name: "Umsatz auswählen: Kunde" }).getAttribute("aria-checked")).toBe("true")
    for (const name of ["Privat", "Prüffall"])
      expect(screen.getByRole("checkbox", { name: `Umsatz auswählen: ${name}` }).getAttribute("aria-checked")).toBe("false")
    expect(screen.getByRole("button", { name: "1 Umsatz übernehmen" }).hasAttribute("disabled")).toBe(false)
    expect(vi.mocked(bankingRequest).mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(1)
  })
})

describe("Expliziter Konto- und Zeitraumabruf", () => {
  it("requires a connection and explicit eligible linked account IDs, never domain bank IDs", () => {
    expect(bankSyncValidation(undefined, [], "2026-09-01", "2026-09-13", "2026-09-13")).toContain("Bankzugang")
    expect(bankSyncValidation(connection, [], "2026-09-01", "2026-09-13", "2026-09-13")).toContain("ausdrücklich")
    for (const id of ["bank-a", "link-usd", "link-no-sync", "foreign"]) {
      expect(bankSyncValidation(connection, [id], "2026-09-01", "2026-09-13", "2026-09-13")).toContain("Kontenauswahl")
    }
    expect(bankSyncValidation(connection, ["link-eur"], "2026-09-01", "2026-09-13", "2026-09-13")).toBeNull()
  })
  it.each([
    ["2026-09-14", "2026-09-13"], ["2026-09-01", "2026-09-14"],
    ["2026-02-30", "2026-09-13"], ["2026-9-1", "2026-09-13"], ["", "2026-09-13"],
  ])("rejects invalid date range %s / %s", (from, to) => {
    expect(bankSyncValidation(connection, ["link-eur"], from, to, "2026-09-13")).not.toBeNull()
  })
})
