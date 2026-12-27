// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { createElement, type ComponentType } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, expect, it, vi } from "vitest"
import { InstalledVersion } from "@/components/installed-version"
import { UpdateSettings, WithoutUpdater } from "@/components/settings/update-settings"
import { updatesQuery, type Update, type UpdateGuide, type Updates } from "@/lib/updates"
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
async function show(component: ComponentType, role: string, updates: Updates) {
  vi.stubGlobal("scrollTo", vi.fn())
  const client = new QueryClient()
  client.setQueryData(updatesQuery(owner).queryKey, updates)
  const session = { user: { id: "u", name: "U", email: "u@example.com", role }, scope: "s", stamp: "s", owner }
  const routeTree = createRootRoute({ component: () => createElement("main", null, createElement(component)) })
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: ["/"] }) })
  render(createElement(QueryClientProvider, { client },
    createElement(CheckedSessionContext.Provider, { value: session }, createElement(RouterProvider, { router }))))
  await waitFor(() => screen.getByRole("main"))
}

it.each<[string, Updates]>([
  ["Version 0.1.1", { available: false, current: "0.1.1", guide: "coolify" }],
  ["Version 0.1.1", { available: true, guide: "terminal", current: "0.1.1", latest: null, update_available: false, checked_at: null, update: null }],
  ["Selbst gebaute Version", { available: false, current: null, guide: "terminal" }],
])("shows an owner %s in the sidebar", async (name, updates) => {
  await show(InstalledVersion, "owner", updates)
  expect(screen.getByRole("link", { name }).getAttribute("href")).toBe("/settings/updates")
})

it("shows no version to people who may not ask for it", async () => {
  await show(InstalledVersion, "member", { available: false, current: "0.1.1", guide: "coolify" })
  expect(screen.queryByRole("link")).toBeNull()
})

const release = (guide: UpdateGuide, update: Update | null = null): Updates => ({
  available: true, guide, current: "0.1.1", update_available: true, checked_at: null, update,
  latest: { version: "0.1.2", url: "https://example.com", published_at: "2026-12-27T00:00:00Z" },
})
const update = (more: Partial<Update>): Update => ({ from: "0.1.1", to: "0.1.2", state: "failed", started_at: "2026-12-27T00:00:00Z", ...more })

it.each<[UpdateGuide, RegExp, RegExp]>([
  ["terminal", /kommt die jetzige zurück/, /bleibt OpenFibu aus/],
  ["coolify", /bleibt OpenFibu aus, bis du es in Coolify behebst/, /kommt die jetzige zurück/],
])("promises before an update only what %s keeps", async (guide, kept, not) => {
  await show(UpdateSettings, "owner", release(guide))
  fireEvent.click(screen.getByRole("button", { name: "Jetzt aktualisieren" }))
  const dialog = await screen.findByRole("alertdialog")
  expect(dialog.textContent).toMatch(kept)
  expect(dialog.textContent).toMatch(/Datenbank wird gesichert/)
  expect(dialog.textContent).not.toMatch(not)
})

it("shows no steps for an update that Coolify does", async () => {
  await show(UpdateSettings, "owner", release("coolify", update({ state: "running", step: "install" })))
  expect(screen.getByText(/Coolify lädt und startet die neue Version/)).toBeTruthy()
  expect(screen.queryByRole("list")).toBeNull()
})

it.each([
  ["webhook", /Version 0\.1\.1 läuft weiter.*UPDATE_TOKEN/],
  ["coolify", /in Coolify unter „Deployments“ und „Logs“/],
])("says where to look when an update through Coolify fails: %s", async (reason, text) => {
  await show(UpdateSettings, "owner", release("coolify", update({ reason })))
  expect(screen.getByRole("alert").textContent).toMatch(text)
  expect(screen.queryByText(/update\.log/)).toBeNull()
  expect(screen.getByRole("button", { name: "Jetzt aktualisieren" })).toBeTruthy()
})
