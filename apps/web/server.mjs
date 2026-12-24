import { createServer } from "node:http"
import { getRequestListener } from "@hono/node-server"
import sirv from "sirv"
import start from "./server/server.js"
import { gateway } from "./gateway.mjs"

const handle = getRequestListener(start.fetch)
const assets = sirv("dist/client", {
  etag: true,
  brotli: true,
  gzip: true,
  setHeaders(res, path) {
    if (/^\/?assets\/.*-[\w-]{8,}\./.test(path)) res.setHeader("Cache-Control", "public, max-age=31536000, immutable")
  },
})
const middleware = gateway()
createServer((req, res) => middleware(req, res, () => assets(req, res, () => handle(req, res)))).listen(
  Number(process.env.PORT || 3020),
  process.env.HOST || (process.env.HOSTNAME === "0.0.0.0" ? "0.0.0.0" : "localhost"),
)
