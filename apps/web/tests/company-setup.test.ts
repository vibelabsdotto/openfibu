import { describe, expect, it } from "vitest"
import { defaultValidFrom } from "@/lib/company-setup"

describe("first day of the company data", () => {
  it.each([
    ["2026-12-26", 1, "2026-08-24", "2026-08-24"],
    // The founding year still needs its closing.
    ["2027-01-02", 1, "2026-08-24", "2026-08-24"],
    ["2027-01-02", 1, "2024-08-24", "2027-01-01"],
    ["2027-03-01", 7, "2020-01-01", "2026-07-01"],
    ["2027-03-01", 1, "", "2027-01-01"],
  ])("on %s with month %i, founded %s: %s", (today, month, founded, from) => {
    expect(defaultValidFrom(today, month, founded)).toBe(from)
  })
})
