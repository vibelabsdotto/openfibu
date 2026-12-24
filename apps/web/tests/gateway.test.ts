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
