import { cpSync, existsSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

// apps/docs builds the handbook for openfibu.io/docs; this server delivers it.
const source = fileURLToPath(new URL("../../docs/dist", import.meta.url));
const target = fileURLToPath(new URL("../dist/docs", import.meta.url));

if (!existsSync(source + "/index.html"))
  throw new Error(`Keine gebauten Docs in ${source}`);
rmSync(target, { recursive: true, force: true });
cpSync(source, target, { recursive: true });
// Config files for hosts we do not use. server.mjs sets the headers.
for (const file of ["_headers", "vercel.json"]) rmSync(`${target}/${file}`, { force: true });
