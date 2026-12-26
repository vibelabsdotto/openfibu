import http from "node:http"
import { once } from "node:events"
import { afterEach, expect, it } from "vitest"
import { apiOrigin, gateway } from "../gateway.mjs"

const servers: http.Server[] = []
async function listen(handler: http.RequestListener) {
  const server = http.createServer(handler).listen(0, "127.0.0.1")
  servers.push(server)
  await once(server, "listening")
  const address = server.address()
  if (!address || typeof address === "string") throw Error()
  return "http://127.0.0.1:" + address.port
}
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    server.close()
  }
})
async function setup(handler: http.RequestListener) {
  const upstream = await listen(handler)
  const proxy = gateway(upstream)
  return listen((req, res) => proxy(req, res, () => res.writeHead(404).end()))
}

it("streams upload and download with cookies, method, IP chain, disposition and status intact", async () => {
  const bytes = Buffer.alloc(3_000_000, 0xab)
  const url = await setup((req, res) => {
    expect(req.method).toBe("PUT")
    expect(req.url).toBe("/v1/documents?name=a%2Bb")
    expect(req.headers.cookie).toBe("sid=example")
    expect(req.headers["x-forwarded-for"]).toBe("192.0.2.1, 127.0.0.1")
    res.writeHead(201, {
      "Set-Cookie": ["a=1; HttpOnly", "b=2"],
      "Content-Disposition": "attachment; filename=test.bin",
      "X-Frame-Options": "ALLOW",
    })
    req.pipe(res)
  })
  const response = await fetch(url + "/v1/documents?name=a%2Bb", {
    method: "PUT",
    body: bytes,
    headers: { cookie: "sid=example", "x-forwarded-for": "192.0.2.1" },
  })
  expect(response.status).toBe(201)
  expect(response.headers.getSetCookie()).toEqual(["a=1; HttpOnly", "b=2"])
  expect(response.headers.get("content-disposition")).toContain("test.bin")
  expect(response.headers.get("x-frame-options")).toBe("DENY")
  expect(Buffer.from(await response.arrayBuffer()).equals(bytes)).toBe(true)
})
it("does not follow or emit external redirects", async () => {
  expect(() => apiOrigin("https://example.invalid/path")).toThrow()
  const url = await setup((_, res) => res.writeHead(302, { Location: "//example.invalid" }).end())
  expect((await fetch(url + "/api/auth/test", { redirect: "manual" })).status).toBe(502)
})
it("lets only the answer to a connecting app leave", async () => {
  const seen: (string | undefined)[] = []
  const url = await setup((req, res) => {
    seen.push(req.url)
    res.writeHead(302, { Location: req.url!.includes("again") ? "/sign-in?sig=a%2Bb" : "https://app.example/callback?code=1" }).end()
  })
  const location = async (path: string) => {
    const response = await fetch(url + path, { redirect: "manual" })
    return response.status === 302 ? response.headers.get("location") : response.status
  }
  expect(await location("/api/auth/oauth2/authorize?client_id=a")).toBe("https://app.example/callback?code=1")
  expect(await location("/api/auth/oauth2/authorize?again")).toBe("/sign-in?sig=a%2Bb")
  expect(await location("/api/auth/oauth2/authorize/x")).toBe(502)
  expect(await location("/mcp/files/x")).toBe(502)
  expect(await location("/.well-known/oauth-protected-resource/mcp")).toBe(502)
  // Everything else under these names belongs to the pages.
  expect(await location("/mcpx")).toBe(404)
  expect(await location("/.well-known/security.txt")).toBe(404)
  expect(await location("/.well-known/oauth-other")).toBe(404)
  expect(seen).toHaveLength(5)
})
it("closes the API stream when the browser cancels", async () => {
  const { promise, resolve } = Promise.withResolvers<void>()
  const url = await setup((_, res) => {
    res.on("close", resolve)
    res.write("streaming")
  })
  const response = await fetch(url + "/v1/documents")
  await response.body?.cancel()
  await promise
})
it("answers a page only for the sign-in it was opened with", async () => {
  const reached: http.IncomingHttpHeaders[] = []
  const url = await setup((req, res) => {
    reached.push(req.headers)
    res.writeHead(200, { "Content-Type": "application/json", "x-openfibu-sign-in": "from-the-api" }).end('{"ok":true}')
  })
  const cookie = "theme=dark; __Secure-better-auth.session_token=first.sig"
  const read = (headers: Record<string, string>, method = "GET") => fetch(url + "/v1/invoices", { method, headers })
  const stamp = (await read({ cookie })).headers.get("x-openfibu-sign-in")!
  expect(stamp).not.toContain("first")
  expect(stamp).toBe((await read({ cookie: "__Secure-better-auth.session_token=first.sig; theme=light" })).headers.get("x-openfibu-sign-in"))
  expect((await read({ cookie, "x-openfibu-sign-in": stamp })).status).toBe(200)
  // The API keeps deciding by the cookie alone.
  expect(reached.every((headers) => !("x-openfibu-sign-in" in headers))).toBe(true)

  reached.length = 0
  const other = cookie.replace("first", "second")
  for (const headers of [{ cookie: other }, { cookie: "theme=dark" }, {}] as Record<string, string>[])
    for (const method of ["GET", "POST"]) {
      const response = await read({ ...headers, "x-openfibu-sign-in": stamp }, method)
      expect(response.status).toBe(409)
      expect(await response.json()).toEqual({ error: "sign_in_changed" })
      expect(response.headers.get("x-openfibu-sign-in")).not.toBe(stamp)
    }
  expect(reached).toEqual([])
  expect((await read({})).headers.has("x-openfibu-sign-in")).toBe(false)
})
it("compresses lists, not files, and keeps the version of an answer", async () => {
  const list = JSON.stringify(Array.from({ length: 500 }, (_, id) => ({ id })))
  const pdf = Buffer.alloc(5000, 65)
  const url = await setup((req, res) => {
    if (req.url === "/v1/pdf") return res.writeHead(200, { "Content-Type": "application/pdf", "Content-Length": pdf.length }).end(pdf)
    if (req.headers["if-none-match"] === '"a"') return res.writeHead(304, { ETag: '"a"' }).end()
    res.writeHead(200, { "Content-Type": "application/json", "Content-Length": list.length, ETag: '"a"' }).end(list)
  })
  const answer = await fetch(url + "/v1/list")
  expect(answer.headers.get("content-encoding")).toBeTruthy()
  expect(answer.headers.get("etag")).toBe('"a"')
  expect(await answer.text()).toBe(list)
  expect((await fetch(url + "/v1/list", { headers: { "if-none-match": '"a"' } })).status).toBe(304)
  const file = await fetch(url + "/v1/pdf")
  expect(file.headers.get("content-encoding")).toBeNull()
  expect(file.headers.get("content-length")).toBe("5000")
})
