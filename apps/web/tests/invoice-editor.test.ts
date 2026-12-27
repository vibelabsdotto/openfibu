import { afterEach, describe, expect, it, vi } from "vitest"
import { createHash } from "node:crypto"
import { changeTaxRegime, draftForm, draftPayload, duePreview, InvoiceFieldError, matchesDraft, previewTotals, sellerDataGaps, sellerProfileGaps, type DraftPayload, type Invoice, type InvoiceContact } from "@/lib/invoices"
import { invoiceCountries } from "@/lib/invoice-countries"
import { downloadInvoiceAttachment, invoiceAttachmentIssue, InvoiceAttachmentUploadError, listInvoiceAttachments, MAX_INVOICE_ATTACHMENT_BYTES, readAttempt, readConfirmedDraft, readInvoiceAttachment, uploadInvoiceAttachment, type InvoiceAttachment } from "@/lib/invoice-api"

vi.mock("@/lib/auth-client", () => ({ authClient: { getSession: async () => ({ data: { user: { id: "test-user", tenantId: "test-tenant" } }, error: null }) } }))
const owner = { userId: "test-user", tenantId: "test-tenant" }
const documentA = "11111111-1111-4111-8111-111111111111"
const documentB = "22222222-2222-4222-8222-222222222222"
const textKeys = ["subject", "header_text", "footer_text", "contact_person", "cost_center", "tax_exemption_reason"] as const

function validForm() {
  const form = draftForm()
  Object.assign(form, { contact_id: "customer", seller_contact_id: "seller", issue_date: "2026-09-13", terms_kind: "relative", terms_days: "14" })
  Object.assign(form.items[0], { name: "Consulting", description: "", quantity: "1", unit: "Std.", price: "100", tax_rate: "19", service_period_start: "2026-09-13", service_period_end: "2026-09-13" })
  return form
}
function saved(body: DraftPayload): Invoice {
  return {
    ...structuredClone(body), id: "test-draft", document_type: "invoice", status: "draft", number: null,
    buyer_snapshot: { buyer_reference: body.buyer_reference }, seller_snapshot: {}, due_date: "2026-09-27",
    net_total: 0, tax_total: 0, gross_total: 0, remaining: 0, paid_sum: 0,
    items: body.items.map((item, index) => ({ ...item, id: String(index), article_id: item.article_id ?? null })),
  }
}
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe("company profile before the first invoice", () => {
  // What the setup leaves behind when nothing else was entered.
  const seller: InvoiceContact = {
    id: "seller", display_name: "Musterfirma", entity_type: "company", types: ["own"], email: "", phone: "",
    addresses: [{ kind: "billing", street: "Musterweg 1", zip: "01067", city: "Dresden", country: "DE" }],
    company_details: { legal_name: "", tax_number: "201/123/45678", iban: "" },
  }
  it("names everything an e-invoice paid by transfer needs", () => {
    expect(sellerProfileGaps(seller, 1)).toEqual(["E-Mail-Adresse", "Telefon", "IBAN für Überweisungen"])
    expect(sellerProfileGaps(seller, 1, "cash")).toEqual(["E-Mail-Adresse", "Telefon"])
  })
  it("is quiet once the profile is complete", () => {
    expect(sellerProfileGaps({
      ...seller, email: "info@example.com", phone: "0351 123456",
      company_details: { ...seller.company_details, iban: "DE89370400440532013000" },
    }, 1)).toEqual([])
  })
  it("finds the same gaps in the seller data of a draft", () => {
    const snapshot = { name: "Musterfirma", street: "Musterweg 1", zip: "01067", city: "Dresden", country: "DE", tax_id: "DE123456789", email: "", phone: "0351 123456", iban: "" }
    expect(sellerDataGaps(snapshot)).toEqual(["E-Mail-Adresse", "IBAN für Überweisungen"])
    expect(sellerDataGaps({ ...snapshot, email: "info@example.com" }, "cash")).toEqual([])
    expect(sellerDataGaps({})).toHaveLength(9)
  })
})

describe("Invoice entry simplification", () => {
  it("offers unique ISO countries with German display names", () => {
    expect(invoiceCountries).toHaveLength(249)
    expect(new Set(invoiceCountries.map((country) => country.value)).size).toBe(249)
    expect(invoiceCountries).toContainEqual({ value: "DE", label: "Deutschland" })
    expect(invoiceCountries).toContainEqual({ value: "AT", label: "Österreich" })
    expect(invoiceCountries.every((country) => /^[A-Z]{2}$/.test(country.value) && !!country.label)).toBe(true)
  })

  it("synchronizes an explicit zero-tax rule and restores the prior reduced rate", () => {
    const form = validForm()
    form.items[0].tax_rate = "7"
    const exempt = changeTaxRegime(form, "small_business")
    expect(exempt.items[0].tax_rate).toBe("0")
    expect(exempt.document_settings.tax_exemption_reason).toContain("§ 19 UStG")
    expect(exempt.items[0].tax_exemption_reason).toBe("")
    expect(form.items[0].tax_rate).toBe("7")
    expect(changeTaxRegime(exempt, "domestic").items[0].tax_rate).toBe("7")
  })

  it("preserves explicit line exemption reasons and keeps OSS disabled", () => {
    const form = validForm()
    form.items[0].tax_rate = "0"
    form.items[0].tax_exemption_reason = "Specific documented reason"
    const exempt = changeTaxRegime(form, "small_business")
    expect(exempt.items[0].tax_exemption_reason).toBe("Specific documented reason")
    expect(changeTaxRegime(exempt, "domestic").items[0].tax_rate).toBe("0")
    expect(changeTaxRegime(form, "oss")).toBe(form)
  })

  it("does not infer header dates or erase an explicit historical line period", () => {
    const wire = saved(draftPayload(validForm()))
    const form = draftForm(wire)
    expect(form.delivery_date).toBe("")
    expect(form.service_period_start).toBe("")
    expect(form.items[0].service_period_start).toBe("2026-09-13")
    wire.service_period_start = "2026-09-01"
    wire.service_period_end = "2026-09-30"
    expect(draftForm(wire)).toMatchObject({ service_period_start: "2026-09-01", service_period_end: "2026-09-30" })
    expect(draftForm(wire).items[0].service_period_start).toBe("2026-09-13")
  })
})

describe("Invoice editor wire and exact readback regressions", () => {
  it("allows a title with an empty description and preserves both independently", () => {
    const body = draftPayload(validForm())
    expect(body.items[0]).toMatchObject({ name: "Consulting", description: "" })
    expect(matchesDraft(saved(body), body)).toBe(true)
    const swapped = saved(body)
    Object.assign(swapped.items[0], { name: "", description: "Consulting" })
    expect(matchesDraft(swapped, body)).toBe(false)
    const form = validForm()
    form.items[0].name = ""
    expect(draftPayload(form).items[0]).toMatchObject({ name: "", description: "" })
    const blank = draftPayload(draftForm())
    expect(blank).toMatchObject({ contact_id: null, seller_contact_id: null, issue_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), payment_terms: { kind: "relative", days: 14 } })
    expect(blank.items[0]).toMatchObject({ net_price: null, quantity: "1", tax_rate: "19", service_period_start: null, service_period_end: null })
    expect(matchesDraft({ ...saved(blank), due_date: duePreview(draftForm(saved(blank))) }, blank)).toBe(true)
    form.items[0].description = "Legacy description"
    expect(draftPayload(form).items[0].description).toBe("Legacy description")
  })

  it.each(["domestic_exempt", "reverse_charge", "reverse_charge_eu", "intra_community", "export", "non_taxable_abroad", "small_business", "domestic"] as const)("compares inherited zero-rate reasons for %s without changing the attempt", (tax_regime) => {
    const form = validForm()
    form.document_settings.tax_regime = tax_regime
    form.document_settings.tax_exemption_reason = "  Gesetzlicher Befreiungsgrund\n"
    form.items[0].tax_rate = "0"
    const body = draftPayload(form)
    const before = JSON.stringify(body)
    const wire = saved(body)
    wire.items[0].tax_exemption_reason = form.document_settings.tax_exemption_reason
    expect(matchesDraft(wire, body)).toBe(true)
    expect(JSON.stringify(body)).toBe(before)
    expect(body.items[0].tax_exemption_reason).toBe("")
    wire.items[0].tax_exemption_reason = "Different reason"
    expect(matchesDraft(wire, body)).toBe(false)
  })

  it("does not hide an explicit line reason behind the header reason", () => {
    const form = validForm()
    form.items[0].tax_rate = "0"
    form.items[0].tax_exemption_reason = "Explicit reason"
    form.document_settings.tax_exemption_reason = "Header reason"
    const body = draftPayload(form)
    const wire = saved(body)
    wire.items[0].tax_exemption_reason = "Header reason"
    expect(matchesDraft(wire, body)).toBe(false)
  })

  it("accepts nullable optional wire texts as empty editor values", () => {
    const form = validForm()
    for (const key of textKeys) form.document_settings[key] = null
    form.recipient = { name: "Customer", street: "Street 1", zip: "10115", city: "Berlin", country: "DE", address_extra: null }
    const body = draftPayload(form)
    for (const key of textKeys) expect(body.document_settings[key]).toBe("")
    expect(body.recipient?.address_extra).toBe("")
    const wire = saved(body)
    for (const key of textKeys) wire.document_settings![key] = null
    wire.recipient!.address_extra = null
    const reopened = draftForm(wire)
    for (const key of textKeys) expect(reopened.document_settings[key]).toBe("")
    expect(reopened.recipient?.address_extra).toBe("")
    expect(matchesDraft(wire, body)).toBe(true)
    const oldBody = structuredClone(body)
    oldBody.document_settings = structuredClone(wire.document_settings!)
    oldBody.recipient = { ...body.recipient!, address_extra: null }
    expect(matchesDraft(wire, oldBody)).toBe(true)
  })

  it("retains exact text formatting through form, payload and comparison", () => {
    const form = validForm()
    form.document_settings.header_text = "\nDear customer,\n"
    form.document_settings.footer_text = "\nThank you.\n"
    form.document_settings.subject = " Invoice subject "
    form.document_settings.contact_person = " Contact person "
    form.document_settings.cost_center = " Center "
    form.items[0].name = " Service "
    form.items[0].description = "\nDescription\n"
    form.items[0].unit = " h "
    form.terms_text = "\nPay within the agreed term.\n"
    form.recipient = { name: " Customer ", street: " Street 1 ", zip: "10115", city: " Berlin ", country: "DE", address_extra: " Floor 1 " }
    const body = draftPayload(form)
    expect(body.document_settings.header_text).toBe(form.document_settings.header_text)
    expect(body.items[0].name).toBe(form.items[0].name)
    expect(body.items[0].description).toBe(form.items[0].description)
    expect(body.items[0].unit).toBe(form.items[0].unit)
    expect(body.payment_terms?.text).toBe(form.terms_text)
    expect(body.recipient).toEqual(form.recipient)
    const wire = saved(body)
    expect(draftPayload(draftForm(wire))).toEqual(body)
    expect(matchesDraft(wire, body)).toBe(true)
    for (const key of textKeys.filter((key) => key !== "tax_exemption_reason")) {
      const changed = saved(body)
      changed.document_settings![key] = changed.document_settings![key]!.trim()
      expect(matchesDraft(changed, body)).toBe(false)
    }
    const changed = saved(body)
    changed.items[0].description = changed.items[0].description.trim()
    expect(matchesDraft(changed, body)).toBe(false)
  })

  it.each(["0", "0.0000", "100"])("accepts API-supported cash discount percent %s", (percent) => {
    const form = validForm()
    form.document_settings.cash_discount = { days: 0, percent }
    const body = draftPayload(form)
    expect(body.document_settings.cash_discount?.percent).toBe(percent)
    expect(matchesDraft(saved(body), body)).toBe(true)
  })

  it.each(["-0.0001", "100.0001"])("rejects out-of-range cash discount %s", (percent) => {
    const form = validForm()
    form.document_settings.cash_discount = { days: 0, percent }
    expect(() => draftPayload(form)).toThrow(InvoiceFieldError)
  })

  it("uses the inclusive API quantity ceiling in both validation and preview", () => {
    const form = validForm()
    form.items[0].price = "0.01"
    for (const quantity of ["99999999", "99999999.0000"]) {
      form.items[0].quantity = quantity
      expect(() => draftPayload(form)).not.toThrow()
      expect(previewTotals(form.items)).not.toBeNull()
    }
    for (const quantity of ["99999999.0001", "99999999.5", "100000000"]) {
      form.items[0].quantity = quantity
      expect(() => draftPayload(form)).toThrow(InvoiceFieldError)
      expect(previewTotals(form.items)).toBeNull()
    }
  })

  it("defaults missing document IDs, compares sets, and rejects malformed IDs or duplicates", () => {
    const form = validForm()
    expect(form.document_ids).toEqual([])
    form.document_ids = [documentB, documentA]
    const body = draftPayload(form)
    const before = JSON.stringify(body)
    const wire = saved(body)
    wire.document_ids = [documentA, documentB]
    expect(matchesDraft(wire, body)).toBe(true)
    expect(JSON.stringify(body)).toBe(before)
    wire.document_ids = [documentA]
    expect(matchesDraft(wire, body)).toBe(false)
    for (const ids of [[documentA, documentA], [` ${documentA}`], [`${documentA} `], ["malformed"]]) {
      expect(() => draftPayload({ ...form, document_ids: ids })).toThrow(InvoiceFieldError)
      expect(matchesDraft({ ...wire, document_ids: ids }, body)).toBe(false)
    }
  })

  it("upgrades only saved attempt form defaults and confirms legacy zero-rate requests", async () => {
    const form = validForm()
    form.document_settings.tax_regime = "small_business"
    form.document_settings.tax_exemption_reason = "§ 19 UStG"
    form.document_settings.subject = null
    form.items[0].tax_rate = "0"
    const { document_ids: _ids, ...legacyBody } = draftPayload(form)
    void _ids
    legacyBody.document_settings.subject = null
    const body = { ...legacyBody, idempotency_key: "same-original-key", document_type: "invoice" as const }
    const attempt = { owner, method: "POST" as const, id: "test-draft", body, form: { ...form, document_ids: undefined } }
    const raw = JSON.stringify(attempt)
    vi.stubGlobal("sessionStorage", { getItem: () => raw })
    const restored = readAttempt("attempt")!
    expect(restored.body).toEqual(body)
    expect(restored.body).not.toHaveProperty("document_ids")
    expect(restored.form.document_ids).toEqual([])
    expect(restored.form.document_settings.subject).toBe("")
    const wire = saved(legacyBody)
    wire.idempotency_key = body.idempotency_key
    wire.items[0].tax_exemption_reason = "§ 19 UStG"
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(wire), { headers: { "Content-Type": "application/json" } })))
    await expect(readConfirmedDraft(restored, owner.userId)).resolves.toMatchObject({ id: "test-draft" })
    expect(JSON.stringify(restored.body)).toBe(JSON.stringify(body))
  })
})

describe("Invoice attachment API safety", () => {
  const bytes = Buffer.from("%PDF-1.7\nAttachment unit-test fixture")
  const hash = createHash("sha256").update(bytes).digest("hex")
  const document: InvoiceAttachment = { id: documentA, kind: "document", filename: "contract.pdf", number: "TEST-1", date: "2026-09-13", bytes: bytes.length, original_format: "pdf", content_sha256: hash }
  const response = (value: unknown) => new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json" } })
  const signal = () => AbortSignal.timeout(5000)

  it.each([
    {},
    { extracted: null },
    { quarantined: true, extracted: { scan: { status: "infected", source_sha256: "old-scan-hash" } } },
    { quarantined: true, extracted: { scan: { status: "unavailable" } } },
  ])("selects, uploads and downloads originals independently of historical scan fields: %j", async (historical) => {
    const original = { ...document, ...historical }
    const attachment = { ...original, kind: "invoice_attachment", date: null, number: null }
    const fetch = vi.fn(async (url: string) => {
      if (url.endsWith("/file")) return new Response(bytes)
      return response(attachment)
    })
    vi.stubGlobal("fetch", fetch)
    fetch.mockResolvedValueOnce(response([original]))
    fetch.mockResolvedValueOnce(response([]))
    await expect(listInvoiceAttachments(owner.userId, owner, signal())).resolves.toEqual([document])
    await expect(uploadInvoiceAttachment(new File([bytes], document.filename), owner.userId, owner, signal())).resolves.toEqual({ ...document, kind: "invoice_attachment", date: null, number: null })
    const downloaded = await downloadInvoiceAttachment(documentA, owner.userId, owner, signal())
    expect(Buffer.from(await downloaded.blob.arrayBuffer())).toEqual(bytes)
    expect(fetch.mock.calls.some(([url]) => url.endsWith("/scan"))).toBe(false)
  })

  it("still rejects invalid original metadata without depending on scan results", () => {
    expect(invoiceAttachmentIssue(document)).toBeNull()
    for (const invalid of [
      { kind: "bank_source" as const }, { bytes: 0 }, { bytes: MAX_INVOICE_ATTACHMENT_BYTES + 1 },
      { filename: "original.xml", original_format: "xrechnung" }, { filename: "bad/name.pdf" },
      { original_format: null }, { content_sha256: null }, { content_sha256: "not-a-sha256" },
    ]) expect(invoiceAttachmentIssue({ ...document, ...invalid })).not.toBeNull()
  })

  it("uploads without a receipt number range or document date", async () => {
    const fetch = vi.fn(async () => response({ ...document, kind: "invoice_attachment", number: null, date: null }))
    vi.stubGlobal("fetch", fetch)
    await expect(uploadInvoiceAttachment(new File([bytes], document.filename), owner.userId, owner, signal())).resolves.toMatchObject({ kind: "invoice_attachment", number: null, date: null })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch).not.toHaveBeenCalledWith("/v1/number-ranges", expect.anything())
  })

  it("posts multipart once and compares the reported hash with the chosen file", async () => {
    const fetch = vi.fn(async () => response({ ...document, kind: "invoice_attachment", number: null, date: null }))
    vi.stubGlobal("fetch", fetch)
    const file = new File([bytes], document.filename, { type: "application/pdf" })
    await expect(uploadInvoiceAttachment(file, owner.userId, owner, signal())).resolves.toMatchObject({ id: documentA })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenNthCalledWith(1, "/v1/invoices/attachments", expect.objectContaining({ method: "POST", body: expect.any(FormData), credentials: "same-origin", cache: "no-store", redirect: "error" }))
  })

  it("rejects invalid files before writing", async () => {
    const fetch = vi.fn()
    vi.stubGlobal("fetch", fetch)
    for (const file of [new File([], "empty.pdf"), new File([bytes], "bad.exe"), new File([bytes], 'bad"name.pdf'), new File([new Uint8Array(MAX_INVOICE_ATTACHMENT_BYTES + 1)], "large.pdf")])
      await expect(uploadInvoiceAttachment(file, owner.userId, owner, signal())).rejects.toThrow()
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each(["lost-response", "different-name", "different-hash", "different-size"])("never retries an uncertain upload: %s", async (failure) => {
    const fetch = vi.fn()
    if (failure === "lost-response") fetch.mockRejectedValueOnce(new TypeError("lost response"))
    else {
      fetch.mockResolvedValueOnce(response({ ...document, kind: "invoice_attachment", number: null, date: null, ...(failure === "different-name" ? { filename: "other.pdf" } : failure === "different-hash" ? { content_sha256: "0".repeat(64) } : { bytes: bytes.length + 1 }) }))
    }
    vi.stubGlobal("fetch", fetch)
    await expect(uploadInvoiceAttachment(new File([bytes], document.filename), owner.userId, owner, signal())).rejects.toBeInstanceOf(InvoiceAttachmentUploadError)
    expect(fetch.mock.calls.filter(([, options]) => options.method === "POST")).toHaveLength(1)
  })

  it("rejects a different user or tenant before metadata, list, upload or download", async () => {
    const fetch = vi.fn()
    vi.stubGlobal("fetch", fetch)
    const changed = { ...owner, tenantId: "other-tenant" }
    await expect(readInvoiceAttachment(documentA, owner.userId, changed, signal())).rejects.toThrow()
    await expect(listInvoiceAttachments(owner.userId, changed, signal())).rejects.toThrow()
    await expect(uploadInvoiceAttachment(new File([bytes], document.filename), owner.userId, changed, signal())).rejects.toThrow()
    await expect(downloadInvoiceAttachment(documentA, owner.userId, changed, signal())).rejects.toThrow()
    expect(fetch).not.toHaveBeenCalled()
  })

  it("downloads only the exact protected file endpoint and rejects a cut-off file", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(response(document)).mockResolvedValueOnce(new Response(bytes))
    vi.stubGlobal("fetch", fetch)
    await expect(downloadInvoiceAttachment(documentA, owner.userId, owner, signal())).resolves.toMatchObject({ filename: document.filename })
    expect(fetch).toHaveBeenNthCalledWith(2, `/v1/documents/${documentA}/file`, expect.objectContaining({ credentials: "same-origin", redirect: "error", cache: "no-store" }))
    fetch.mockResolvedValueOnce(response(document)).mockResolvedValueOnce(new Response(Buffer.alloc(bytes.length - 1)))
    await expect(downloadInvoiceAttachment(documentA, owner.userId, owner, signal())).rejects.toThrow("Originaldatei")
  })

  it("does not confirm missing, duplicate or corrupt attachment snapshots", async () => {
    const form = validForm()
    form.document_ids = [documentA]
    const body = { ...draftPayload(form), idempotency_key: "attachment-write" }
    const invoice = saved(body)
    invoice.idempotency_key = body.idempotency_key
    const attachment = { document_id: documentA, position: 1, filename: document.filename, bytes: bytes.length, content_sha256: hash, media_type: "application/pdf", integrity: "verified" as const, download_url: `/v1/invoices/${invoice.id}/attachments/${documentA}/file` }
    const fetch = vi.fn()
    vi.stubGlobal("fetch", fetch)
    const attempt = { owner, id: invoice.id, method: "POST" as const, body, form }
    for (const attachments of [undefined, [], [attachment, attachment], [{ ...attachment, integrity: "corrupt" }], [{ ...attachment, document_id: documentB }]]) {
      fetch.mockResolvedValueOnce(response({ ...invoice, attachments }))
      await expect(readConfirmedDraft(attempt, owner.userId)).rejects.toThrow("bestätigt")
    }
    fetch.mockResolvedValueOnce(response({ ...invoice, attachments: [attachment] }))
    await expect(readConfirmedDraft(attempt, owner.userId)).resolves.toMatchObject({ id: invoice.id })
  })
})
