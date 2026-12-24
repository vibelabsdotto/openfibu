import { contentSecurityPolicy } from "../http.mjs";
import { copyFile, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { brotliCompressSync, gzipSync } from "node:zlib";

const root = "dist/client";
await rename(root + "/404/index.html", "dist/404.html");
await copyFile(new URL(import.meta.resolve("@fontsource-variable/geist/LICENSE")), root + "/geist-license.txt");
await writeFile("dist/csp.txt", contentSecurityPolicy(process.env.NEXT_PUBLIC_OPENPANEL_CLIENT_ID));

// Only ship assets referenced by static documents. Start's client entry is unused.
const files = await readdir(root, { recursive: true });
const html = await Promise.all(files.filter((f) => f.endsWith(".html")).map((f) => readFile(root + "/" + f, "utf8")));
for (const doc of html) {
  for (const [, asset] of doc.matchAll(/(?:href|src)="\/(assets\/[^"]+)"/g)) {
    if (!files.includes(asset)) throw new Error("Missing prerendered asset: " + asset);
  }
}
for (const file of files) {
  const path = root + "/" + file;
  if (file.startsWith("assets/") && file.endsWith(".js") && !html.some((doc) => doc.includes('src="/' + file + '"'))) {
    await rm(path);
    continue;
  }
  if (!/\.(html|css|js|xml|txt)$/.test(file)) continue;
  const bytes = await readFile(path);
  await writeFile(path + ".br", brotliCompressSync(bytes));
  await writeFile(path + ".gz", gzipSync(bytes, { level: 9 }));
}
