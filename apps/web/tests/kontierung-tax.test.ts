import { describe, expect, it } from "vitest"
import { deriveTax, emptyTaxInput } from "@/components/banking/kontierung-tax-fields"
import type { TaxCaseCatalog } from "@/lib/tax-model"

const support = { capture: true, posting: true, correction: true, ustva: true, datev: false }
const catalog: TaxCaseCatalog = { model_version: "datev-v1", cases: [{
  id: "non-taxable-payroll", label: "Lohn", kind: "transaction", subcases: [
    { id: "payroll-accrual", label: "Lohn und Gehalt", offered: true },
    { id: "partner-remuneration", label: "Vergütung an einen Mitunternehmer", offered: false },
  ],
  allowed_rates: [], input_tax_deductions: ["not-applicable"], required_fields: ["tax_subcase"], support, blocking_reason: null, offered: true,
}] }

describe("cases that do not fit the legal form", () => {
  it("fills in the only fitting subcase, because no choice is shown", () => {
    const derived = deriveTax({ ...emptyTaxInput, taxCategory: "non-taxable-payroll" }, catalog, "manual")
    expect(derived.fields.tax_subcase).toBe("payroll-accrual")
    expect(derived.missing).toEqual([])
  })
  it("keeps a stored subcase that is no longer offered", () => {
    const derived = deriveTax({ ...emptyTaxInput, taxCategory: "non-taxable-payroll", taxSubcase: "partner-remuneration" }, catalog, "manual")
    expect(derived.fields.tax_subcase).toBe("partner-remuneration")
    expect(derived.subcaseOptions.map((option) => option.value)).toEqual(["payroll-accrual", "partner-remuneration"])
  })
})
