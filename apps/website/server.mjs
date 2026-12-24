import { websiteRoutes } from "./http.mjs";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import sirv from "sirv";

const csp = readFileSync("dist/csp.txt", "utf8");
const missing = readFileSync("dist/404.html");
const compressed = gzipSync(missing);

const serve = sirv("dist/client", {
  gzip: true,
  brotli: true,
  etag: true,
  setHeaders(res, path) {
    if (path === "/blog/rss.xml") res.setHeader("Content-Type", "application/rss+xml; charset=utf-8");
    if (path === "/sitemap.xml") res.setHeader("Content-Type", "application/xml");
    res.setHeader(
      "Cache-Control",
      path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "public, max-age=0, must-revalidate",
    );
  },
  onNoMatch(req, res) {
    const gzip = req.headers["accept-encoding"]?.includes("gzip");
    if (gzip) res.setHeader("Content-Encoding", "gzip");
    res.writeHead(404, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      Vary: "Accept-Encoding",
    });
    res.end(gzip ? compressed : missing);
  },
});

const routes = websiteRoutes(csp);
createServer((req, res) => routes(req, res, () => serve(req, res))).listen(
  Number(process.env.PORT ?? 3030),
  process.env.HOST ?? "127.0.0.1",
);
