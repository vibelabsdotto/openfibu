import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildEBilanz, ebilanzXml } from '../src/annual-accounts/xbrl';
import { SAMPLES } from '../src/annual-accounts/xbrl/samples.testing';

/** Writes the E-Bilanz of every invented company for both taxonomies, so an
 * independent XBRL validator can check them: tsx scripts/ebilanz-samples.ts
 * <folder>. See docs/CONTRACT.md for the check with Arelle. */
const folder = process.argv[2];
if (!folder) throw new Error('usage: ebilanz-samples.ts <folder>');
for (const version of ['6.9', '6.10'] as const) {
  mkdirSync(join(folder, version), { recursive: true });
  for (const [name, sample] of Object.entries(SAMPLES)) {
    const result = buildEBilanz(sample(version));
    writeFileSync(join(folder, version, `${name}.xbrl`), ebilanzXml(result));
    const text = result.issues.map((i) => `\n  ${i.code}: ${i.message}`);
    console.log(`${version} ${name}: ${result.valid}${text.join('')}`);
  }
}
