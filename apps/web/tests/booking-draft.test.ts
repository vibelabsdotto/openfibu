import { describe, expect, it } from "vitest"
import { amountWire, findCreated, parseGross, splitGross, type BookingPayload } from "@/lib/booking-draft"
import type { JournalRow } from "@/lib/bookkeeping-api"

describe("splitting a receipt total", () => {
  it.each([
    ["59,50", 19, "50.00", "9.50"],
    ["9,99", 19, "8.39", "1.60"],
    ["1.234,56", 19, "1037.45", "197.11"],
    ["10,70", 7, "10.00", "0.70"],
    ["0,72", 19, "0.61", "0.11"],
    ["0,01", 19, "0.01", "0.00"],
  ])("%s at %i %%", (input, rate, net, tax) => {
    const split = splitGross(parseGross(input)!, rate)
    expect([amountWire(split.net), amountWire(split.tax)]).toEqual([net, tax])
  })
  it("asks again for zero, negative or unreadable totals", () => {
    expect(parseGross("")).toBeNull()
    for (const input of ["0", "-5,00", "abc"]) expect(parseGross(input)).toBeUndefined()
  })
})

describe("finding a booking after a lost answer", () => {
  const payload: BookingPayload = { type: "entry", posting_kind: "manual", coa_id: "expense", counter_coa_id: "payable", booking_date: "2026-12-01", tax_date: null, amount_eur: "50.00", tax_amount_eur: "9.50", document_id: "receipt", notes: "Hosting" }
  const minor = { amount: BigInt(500000), tax: BigInt(95000) }
  const row = { id: "new", lifecycle: "draft", amount: 500000, tax_amount: 95000, booking_date: "2026-12-01", notes: "Hosting", debit_account: { id: "expense" }, credit_account: { id: "payable" }, documents: [{ id: "receipt" }] } as unknown as JournalRow
  it("takes the new equal booking", () => expect(findCreated([row], [], payload, minor)?.id).toBe("new"))
  it("never takes an equal booking that existed before", () => expect(findCreated([row], ["new"], payload, minor)).toBeUndefined())
  it("does not take a booking with another amount or receipt", () => {
    expect(findCreated([{ ...row, amount: 500100 }], [], payload, minor)).toBeUndefined()
    expect(findCreated([{ ...row, documents: [] }], [], payload, minor)).toBeUndefined()
  })
})
