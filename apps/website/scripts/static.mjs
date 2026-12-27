import { contentSecurityPolicy } from "../http.mjs";
import { existsSync } from "node:fs";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { brotliCompress, gzip } from "node:zlib";

const root = "dist";
const files = await readdir(root, { recursive: true });

// Every local link and asset in the built pages has to exist.
const redirects = new Set(["/datenschutz", "/privacy", "/opengraph-image"]);
const broken = new Set();
for (const file of files.filter((name) => name.endsWith(".html"))) {
  const html = await readFile(`${root}/${file}`, "utf8");
  for (const [, target] of html.matchAll(/(?:href|src)="(\/[^"/][^"]*)"/g)) {
    const path = decodeURI(target.split(/[?#]/)[0]);
    if (redirects.has(path) || existsSync(root + path) || existsSync(`${root + path}.html`)) continue;
    broken.add(`${file} → ${path}`);
  }
}
if (broken.size) throw new Error(`Verweise ins Leere:\n${[...broken].join("\n")}`);

await writeFile(`${root}/csp.txt`, contentSecurityPolicy(process.env.NEXT_PUBLIC_OPENPANEL_CLIENT_ID));

const [toBrotli, toGzip] = [promisify(brotliCompress), promisify(gzip)];
await Promise.all(
  files
    .filter((name) => /\.(html|css|js|json|md|svg|txt|webmanifest|xml)$/.test(name))
    .map(async (name) => {
      const path = `${root}/${name}`;
      const bytes = await readFile(path);
      await Promise.all([
        toBrotli(bytes).then((out) => writeFile(`${path}.br`, out)),
        toGzip(bytes, { level: 9 }).then((out) => writeFile(`${path}.gz`, out)),
      ]);
    }),
);
