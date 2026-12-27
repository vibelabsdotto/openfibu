import { websiteRoutes } from "./http.mjs";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import sirv from "sirv";

const root = "dist";
const csp = readFileSync(`${root}/csp.txt`, "utf8");
const notFound = (path) => {
  const plain = readFileSync(path);
  return { plain, gzip: gzipSync(plain) };
};
const missing = notFound(`${root}/404.html`);
const missingDocs = notFound(`${root}/docs/404.html`);

const contentTypes = new Map([
  [".md", "text/markdown; charset=utf-8"],
  [".mdx", "text/markdown; charset=utf-8"],
  [".txt", "text/plain; charset=utf-8"],
  ["/blog/rss.xml", "application/rss+xml; charset=utf-8"],
  ["/.well-known/api-catalog", "application/linkset+json"],
]);

const serve = sirv(root, {
  gzip: true,
  brotli: true,
  etag: true,
  // The docs publish their agent index under /docs/.well-known.
  dotfiles: true,
  setHeaders(res, path) {
    for (const [suffix, type] of contentTypes) if (path.endsWith(suffix)) res.setHeader("Content-Type", type);
    // Markdown twins of the docs pages are for agents, not for search results.
    if (/^\/docs\/.+\.mdx?$/.test(path)) res.setHeader("X-Robots-Tag", "noindex");
    res.setHeader(
      "Cache-Control",
      /^\/(docs\/)?_astro\//.test(path) ? "public, max-age=31536000, immutable" : "public, max-age=0, must-revalidate",
    );
  },
  onNoMatch(req, res) {
    const page = req.url.startsWith("/docs/") ? missingDocs : missing;
    const gzip = req.headers["accept-encoding"]?.includes("gzip");
    if (gzip) res.setHeader("Content-Encoding", "gzip");
    res.writeHead(404, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      Vary: "Accept-Encoding",
    });
    res.end(gzip ? page.gzip : page.plain);
  },
});

const routes = websiteRoutes(csp);
createServer((req, res) => routes(req, res, () => serve(req, res))).listen(
  Number(process.env.PORT ?? 3030),
  process.env.HOST ?? "127.0.0.1",
);
