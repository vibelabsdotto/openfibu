// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { getSession } from "@/lib/server-auth"

const state = vi.hoisted(() => ({ cookie: "", fetch: vi.fn() }))
vi.mock("@tanstack/react-start/server", () => ({ getRequestHeader: () => state.cookie }))
const user = { id: "test-user", tenantId: "company", email: "test@example.invalid", name: "Test User" }
beforeEach(() => {
  state.cookie = "test-session=synthetic"
  vi.stubGlobal("fetch", state.fetch)
  vi.stubEnv("API_URL", "http://localhost:3120")
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe("server-side session verification", () => {
  it("does not contact the API without cookies", async () => {
    state.cookie = ""
    expect(await getSession()).toBeNull()
    expect(state.fetch).not.toHaveBeenCalled()
  })
  it("forwards cookies only to the configured backend and disables caching", async () => {
    state.fetch.mockResolvedValue(Response.json({ session: { id: "session" }, user }))
    expect(await getSession()).toMatchObject({
      user: { id: user.id, name: user.name, email: user.email },
      owner: { userId: user.id, tenantId: user.tenantId, sessionId: "session" },
    })
    expect(state.fetch).toHaveBeenCalledWith(
      "http://localhost:3120/api/auth/get-session",
      expect.objectContaining({ headers: { cookie: state.cookie }, cache: "no-store", redirect: "error" }),
    )
  })
  it.each([
    null,
    { session: {}, user },
    { session: { id: "session" }, user: { ...user, tenantId: null } },
    { session: null, user },
    { session: {}, user: { ...user, disabled: true } },
    { session: {}, user: { ...user, id: 123 } },
  ])("rejects missing, disabled or malformed sessions", async (data) => {
    state.fetch.mockResolvedValue(Response.json(data))
    expect(await getSession()).toBeNull()
  })
  it("treats a 401 as an unauthenticated request", async () => {
    state.fetch.mockResolvedValue(new Response(null, { status: 401 }))
    expect(await getSession()).toBeNull()
  })
  it("does not turn an API outage into a logout", async () => {
    state.fetch.mockResolvedValue(new Response(null, { status: 503 }))
    await expect(getSession()).rejects.toThrow("Anmeldung konnte nicht geprüft werden.")
  })
  it("does not leak transport details", async () => {
    state.fetch.mockRejectedValue(new Error("sensitive backend details"))
    await expect(getSession()).rejects.toThrow(/^Anmeldung konnte nicht geprüft werden\.$/)
  })
})
