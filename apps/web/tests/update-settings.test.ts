// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router"
import { cleanup, render, screen, waitFor } from "@testing-library/react"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, expect, it, vi } from "vitest"
import { InstalledVersion } from "@/components/installed-version"
import { WithoutUpdater } from "@/components/settings/update-settings"
import { updatesQuery, type Updates } from "@/lib/updates"
import { CheckedSessionContext } from "@/lib/use-session"

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it.each([
  { current: "0.1.1", guide: "coolify" as const, shown: ["Version 0.1.1", "https://openfibu.io/docs/coolify#aktualisieren"] },
  { current: "0.1.1", guide: "terminal" as const, shown: ["Version 0.1.1", "https://openfibu.io/docs/aktualisieren#ohne-den-updater"] },
  { current: "0.1.1", guide: null, shown: ["Version 0.1.1", "Betreiber"] },
  { current: null, guide: "terminal" as const, shown: ["Selbst gebaute Version", "https://openfibu.io/docs/aktualisieren#ohne-den-updater"] },
])("names version $current and the way to a new one: $guide", ({ shown, ...props }) => {
  const html = renderToStaticMarkup(createElement(WithoutUpdater, props))
  for (const text of shown) expect(html).toContain(text)
})

const owner = { userId: "u", tenantId: "t", sessionId: "s" }
async function sidebar(role: string, updates: Updates) {
  vi.stubGlobal("scrollTo", vi.fn())
  const client = new QueryClient()
  client.setQueryData(updatesQuery(owner).queryKey, updates)
  const session = { user: { id: "u", name: "U", email: "u@example.com", role }, scope: "s", stamp: "s", owner }
  const routeTree = createRootRoute({ component: () => createElement("main", null, createElement(InstalledVersion)) })
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: ["/"] }) })
  render(createElement(QueryClientProvider, { client },
    createElement(CheckedSessionContext.Provider, { value: session }, createElement(RouterProvider, { router }))))
  await waitFor(() => screen.getByRole("main"))
}

it.each<[string, Updates]>([
  ["Version 0.1.1", { available: false, current: "0.1.1", guide: "coolify" }],
  ["Version 0.1.1", { available: true, current: "0.1.1", latest: null, update_available: false, checked_at: null, update: null }],
  ["Selbst gebaute Version", { available: false, current: null, guide: "terminal" }],
])("shows an owner %s in the sidebar", async (name, updates) => {
  await sidebar("owner", updates)
  expect(screen.getByRole("link", { name }).getAttribute("href")).toBe("/settings/updates")
})

it("shows no version to people who may not ask for it", async () => {
  await sidebar("member", { available: false, current: "0.1.1", guide: "coolify" })
  expect(screen.queryByRole("link")).toBeNull()
})
