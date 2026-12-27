import { createServer } from "node:http"
import { getRequestListener } from "@hono/node-server"
import { join } from "node:path"
import sirv from "sirv"
import start from "./server/server.js"
import { gateway } from "./gateway.mjs"

const handle = getRequestListener(start.fetch)
const assets = sirv(join(import.meta.dirname, "client"), {
  etag: true,
  brotli: true,
  gzip: true,
  setHeaders(res, path) {
    if (/^\/?assets\/.*-[\w-]{8,}\./.test(path)) res.setHeader("Cache-Control", "public, max-age=31536000, immutable")
  },
})
const middleware = gateway()
const server = createServer((req, res) => middleware(req, res, () => assets(req, res, () => handle(req, res)))).listen(
  Number(process.env.PORT || 3020),
  process.env.HOST || (process.env.HOSTNAME === "0.0.0.0" ? "0.0.0.0" : "localhost"),
)
// The first process of a container ignores SIGTERM unless it handles it.
// Running requests get five seconds, idle connections close at once.
process.once("SIGTERM", () => {
  server.close(() => process.exit(0))
  setTimeout(() => server.closeAllConnections(), 5000)
})
