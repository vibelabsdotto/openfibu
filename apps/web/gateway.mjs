import http from "node:http"
import https from "node:https"
import compression from "compression"
import { signInHeader, signInStamp } from "./sign-in-stamp.mjs"

const compress = compression()
const security = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "DENY",
}

export function apiOrigin(value = process.env.API_URL || "http://localhost:3120") {
  const url = new URL(value)
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.pathname !== "/" || url.search || url.hash)
    throw Error("API_URL muss ein HTTP(S)-Ursprung sein.")
  return url.origin
}

function endToEnd(headers) {
  const copy = { ...headers }
  for (const key of [
    "connection",
    "upgrade",
    "keep-alive",
    "transfer-encoding",
    "trailer",
    "te",
    "proxy-authorization",
    "proxy-authenticate",
    ...String(headers.connection ?? "")
      .toLowerCase()
      .split(","),
  ])
    delete copy[key.trim()]
  return copy
}

function proxy(req, res, origin) {
  const target = new URL(origin)
  const headers = endToEnd(req.headers)
  // A page names the sign-in it was opened with. Another session cookie gets no
  // data and writes nothing; an answer names the sign-in it was given to.
  const signIn = signInStamp(req.headers.cookie)
  const expected = headers[signInHeader]
  delete headers[signInHeader]
  if (expected !== undefined && expected !== signIn) {
    req.resume()
    res.writeHead(409, { "content-type": "application/json", [signInHeader]: signIn }).end('{"error":"sign_in_changed"}')
    return
  }
  headers.host = target.host
  const ip = req.socket.remoteAddress
  if (ip) {
    headers["x-forwarded-for"] = [headers["x-forwarded-for"], ip].filter(Boolean).join(", ")
    headers["x-real-ip"] ??= ip
  }
  // The only way out of here: a connected app gets its answer at the address
  // it registered. The API has checked that address.
  const connectsApp = req.url.split("?")[0] === "/api/auth/oauth2/authorize"
  // The target socket is fixed. Never resolve a supplied path as an origin or follow redirects.
  const transport = target.protocol === "https:" ? https : http
  const upstream = transport.request(target, { method: req.method, headers, path: req.url }, (response) => {
    const outgoing = endToEnd(response.headers)
    if (outgoing.location) {
      try {
        const destination = new URL(outgoing.location, origin + req.url)
        const local = destination.host === req.headers.host && ["https:", "http:"].includes(destination.protocol)
        const own = destination.origin === origin || local
        if (own ? destination.pathname.startsWith("//") : !connectsApp) throw Error()
        if (own) outgoing.location = destination.pathname + destination.search + destination.hash
      } catch {
        response.destroy()
        res.writeHead(502).end()
        return
      }
    }
    delete outgoing[signInHeader]
    // Books never reach the disk cache of a browser. The page keeps its answers in memory and asks with their tag.
    outgoing["cache-control"] = "private, no-store"
    res.writeHead(response.statusCode, { ...outgoing, ...security, ...(signIn && { [signInHeader]: signIn }) })
    response.on("error", () => res.destroy())
    res.on("close", () => response.destroy())
    response.pipe(res)
  })
  upstream.on("error", () => {
    if (!res.headersSent) res.writeHead(502).end()
    else res.destroy()
  })
  res.on("close", () => upstream.destroy())
  req.on("error", () => upstream.destroy())
  req.pipe(upstream)
}

export function gateway(origin = apiOrigin()) {
  return (req, res, next) => {
    for (const [key, value] of Object.entries(security)) res.setHeader(key, value)
    const path = req.url.split("?")[0]
    if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) return res.writeHead(400).end()
    if (!path.startsWith("/assets/")) res.setHeader("Cache-Control", "private, no-store")
    if (path === "/health" || path === "/v1/health") {
      res.setHeader("Content-Type", "application/json")
      if (!["GET", "HEAD"].includes(req.method)) return res.writeHead(405).end()
      if (path === "/health") return res.end('{"status":"ok"}')
      const fail = () => res.writeHead(503).end('{"ok":false,"db":false}')
      fetch(origin + "/health", { redirect: "error", signal: AbortSignal.timeout(5000) })
        .then(async (response) => {
          const data = await response.json()
          if (!response.ok || data?.ok !== true || data.db !== true) return fail()
          res.end('{"ok":true,"db":true}')
        })
        .catch(fail)
      return
    }
    if (/^\/(api\/auth|mcp)(\/|$)/.test(path) || /^\/\.well-known\/oauth-(protected-resource|authorization-server)(\/|$)/.test(path)) return proxy(req, res, origin)
    // Lists shrink to about a tenth. Files stay as they are, their type decides.
    if (/^\/v1(\/|$)/.test(path)) return compress(req, res, () => proxy(req, res, origin))
    compress(req, res, next)
  }
}
