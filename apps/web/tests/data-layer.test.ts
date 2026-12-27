import { QueryClient } from "@tanstack/react-query"
import { describe, expect, it } from "vitest"
import { showAhead } from "@/lib/ahead"
import { claim, inOrder, underWay } from "@/lib/in-order"
import { affects } from "@/lib/changes"

// A wrong answer here would show outdated figures without any error.
describe("which reads a write makes outdated", () => {
  it.each([
    ["/v1/bookings/kontierung", "/v1/bookings/bank-transactions?page=1"],
    ["/v1/bookings/1/documents", "/v1/documents"],
    ["/v1/invoices/1/finalize", "/v1/dashboard/worklist"],
    ["/v1/periods/2026-01/lock", "/v1/ustva/preview?month=2026-01"],
    ["/v1/contacts/1", "/v1/invoices?type=invoice"],
    ["/v1/banking/imports/1/commit", "/v1/reports/trial-balance?as-of=2026-01-31"],
    ["/v1/company-profile", "/v1/bookings/tax-cases"],
    ["/v1/unknown-area", "/v1/bookings/journal?page=1"],
  ])("%s reaches %s", (written, read) => expect(affects(written, read)).toBe(true))
  it.each([
    ["/v1/tokens", "/v1/bookings/journal?page=1"],
    ["/v1/bookings", "/v1/users"],
    ["/v1/bookings", "/v1/updates"],
    ["/v1/updates", "/v1/bookings/journal?page=1"],
    ["/v1/bookings", "/v1/legal-forms"],
    ["/v1/invoices", "/v1/company-profile"],
  ])("%s leaves %s alone", (written, read) => expect(affects(written, read)).toBe(false))
})

describe("a result shown before the write is confirmed", () => {
  const key = ["documents", { userId: "u", tenantId: "t", sessionId: "s" }, "/v1/documents"]
  const change = { key: ["documents", { userId: "u", tenantId: "t" }], change: () => ["ahead"] }
  it("goes back to the last answer when the write fails", () => {
    const client = new QueryClient()
    client.setQueryData(key, ["saved"])
    const { takeBack } = showAhead(client, [change])
    expect(client.getQueryData(key)).toEqual(["ahead"])
    takeBack()
    expect(client.getQueryData(key)).toEqual(["saved"])
  })
  it("keeps what the server has answered since", () => {
    const client = new QueryClient()
    client.setQueryData(key, ["saved"])
    const { takeBack } = showAhead(client, [change])
    client.setQueryData(key, ["newer"])
    takeBack()
    expect(client.getQueryData(key)).toEqual(["newer"])
  })
  it("brings nothing back after another sign-in and never reaches another tenant", () => {
    const client = new QueryClient()
    const other = ["documents", { userId: "u", tenantId: "other", sessionId: "s" }, "/v1/documents"]
    client.setQueryData(key, ["saved"])
    client.setQueryData(other, ["other"])
    const { takeBack } = showAhead(client, [change])
    expect(client.getQueryData(other)).toEqual(["other"])
    client.clear()
    takeBack()
    expect(client.getQueryData(key)).toBeUndefined()
  })
})

describe("writes that share one open request", () => {
  it("run one after another and only count as unconfirmed once they ended without an answer", async () => {
    const steps: string[] = []
    let finish = () => {}
    const first = inOrder("slot", async () => {
      claim("slot")
      await new Promise<void>((resolve) => { finish = resolve })
      steps.push("first")
      throw new Error("offline")
    })
    const second = inOrder("slot", async () => { steps.push(underWay("slot") ? "too early" : "second") })
    expect(underWay("slot")).toBe(true)
    finish()
    await expect(first).rejects.toThrow("offline")
    expect(underWay("slot")).toBe(false)
    await second
    expect(steps).toEqual(["first", "second"])
  })
})
