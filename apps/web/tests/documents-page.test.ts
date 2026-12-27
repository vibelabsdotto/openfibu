// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, cleanup, render } from "@testing-library/react"
import { createElement } from "react"
import { renderToString } from "react-dom/server"
import { afterEach, expect, it, vi } from "vitest"
import { DocumentsPage } from "@/components/documents/documents-page"
import { documentsQuery } from "@/lib/queries"

vi.mock("@/lib/navigation", () => ({ useFilters: () => ({ params: new URLSearchParams(), replace: () => {}, columns: () => [] }) }))

const owner = { userId: "u", tenantId: "t", sessionId: "s" }
const id = "11111111-1111-4111-8111-111111111111"
const document_ = {
  id, kind: "document", number: "E-1", date: "2026-12-01", filename: "rechnung.pdf", info: "", bytes: 1,
  original_format: "pdf", content_sha256: null, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", links: [],
  can_delete: true, delete_block_reason: null, counterparty: "", total_amount: null, total_amount_eur: null, currency: null,
}
const key = "va-document-delete:t:u"

afterEach(() => { cleanup(); vi.unstubAllGlobals(); sessionStorage.clear() })

it.each([
  { stored: null, shown: null },
  { stored: JSON.stringify({ token: id, owner, document: document_ }), shown: "Löschung noch nicht bestätigt" },
  { stored: "{", shown: "Der offene Löschauftrag ist nicht lesbar" },
])("opens directly with the page of the server, then shows $shown", async ({ stored, shown }) => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
  const client = new QueryClient()
  client.setQueryData(documentsQuery(owner).queryKey, { owner, documents: [] })
  const page = createElement(QueryClientProvider, { client }, createElement(DocumentsPage, { owner }))

  vi.stubGlobal("sessionStorage", undefined)
  const html = renderToString(page)
  vi.unstubAllGlobals()
  expect(html).toContain("Beleg hochladen")
  expect(html).not.toContain("Belege nicht geladen")

  if (stored) sessionStorage.setItem(key, stored)
  const container = document.body.appendChild(document.createElement("div"))
  container.innerHTML = html
  const onRecoverableError = vi.fn()
  await act(async () => { render(page, { container, hydrate: true, onRecoverableError }) })
  expect(onRecoverableError).not.toHaveBeenCalled()
  if (shown) expect(container.textContent).toContain(shown)
  else expect(container.querySelector('[role="alert"]')).toBeNull()
})
