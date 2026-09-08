import { writeFileSync } from 'node:fs';
import { CATALOG } from '../lib/run.mjs';
import { llmsDocs } from '../lib/catalog.mjs';

for (const full of [false, true]) {
  const name = full ? 'llms-full.txt' : 'llms.txt';
  writeFileSync(new URL(`../${name}`, import.meta.url), llmsDocs(CATALOG, full));
  console.log(`Generiert: ${name}`);
}
