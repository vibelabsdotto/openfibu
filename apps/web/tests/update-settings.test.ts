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

it.each<UpdateGuide>(["terminal", "coolify"])("promises the same before every update: %s", async (guide) => {
  await show(UpdateSettings, "owner", release(guide))
  fireEvent.click(screen.getByRole("button", { name: "Jetzt aktualisieren" }))
  const dialog = await screen.findByRole("alertdialog")
  expect(dialog.textContent).toMatch(/Die Datenbank\s+wird gesichert.*kommt die jetzige zurück/s)
})

it("shows the current step of a running update", async () => {
  await show(UpdateSettings, "owner", release("coolify", update({ state: "running", step: "backup" })))
  expect(screen.getAllByRole("listitem").map((item) => item.getAttribute("aria-current"))).toEqual([null, "step", null])
})

it.each<[string, UpdateGuide, Partial<Update>, RegExp]>([
  ["a fixed version", "terminal", { state: "rolled_back", reason: "pinned" }, /Version 0\.1\.1 läuft weiter.*feste Version.*latest/],
  ["changed settings", "coolify", { state: "rolled_back", reason: "settings" }, /Version 0\.1\.1 läuft weiter.*Starte OpenFibu einmal neu/],
  ["a release that does not start", "coolify", { state: "rolled_back", reason: "start" }, /in Coolify das Terminal.*\/openfibu\/\.update\/update\.log/],
  ["the same elsewhere", "terminal", { state: "rolled_back", reason: "start" }, /im Ordner von OpenFibu in \.update\/update\.log/],
  ["a failed way back", "coolify", { reason: "restore", backup: "backups/x" }, /im Container updater in \/openfibu\/backups\/x/],
])("says what to do after %s", async (_name, guide, more, text) => {
  await show(UpdateSettings, "owner", release(guide, update(more)))
  expect(screen.getByRole("alert").textContent).toMatch(text)
  expect(screen.getByRole("button", { name: "Jetzt aktualisieren" })).toBeTruthy()
})
