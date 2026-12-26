// Reads the official HGB taxonomy (unchanged ZIP from www.esteuer.de) and
// writes the rules the E-Bilanz needs as compact data:
//   node scripts/build-taxonomy.mjs 6.10 <path to the zip>
// The reading of the fiscal references follows nullkommanix (MIT), see
// src/annual-accounts/xbrl/LICENSE.nullkommanix.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { XMLParser } from 'fast-xml-parser';

const PACKAGES = {
  6.9: {
    date: '2025-04-01',
    url: 'https://www.esteuer.de/download/taxonomie_20250618/german-gaap-taxonomy-v6.9-2025-04-01-xbrl.zip',
    sha256: 'accd62202d73c036910fee118b30730f0392934afc9730617788e30a0480df87',
  },
  '6.10': {
    date: '2026-04-01',
    url: 'https://www.esteuer.de/download/taxonomie_20260615/germany-gaap-taxonomy-v6.10-2026-04-01-xbrl.zip',
    sha256: 'de00ceaad0e532d238dea24a48160ec335422a3a71c38dd03c7b2b34b32fff76',
  },
};
const ROLES = [
  'balanceSheet',
  'incomeStatement',
  'appropriationProfits',
  'determinationOfTaxableIncome',
  'determinationOfTaxableIncomeBusinessPartnership',
  'transfersTaxAssets',
];

const [version, zip] = process.argv.slice(2);
const pack = PACKAGES[version];
if (!pack || !zip) throw new Error('node scripts/build-taxonomy.mjs <6.9|6.10> <zip>');
const hash = createHash('sha256').update(readFileSync(zip)).digest('hex');
if (hash !== pack.sha256) throw new Error(`Not the official file: ${hash}`);

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
  removeNSPrefix: true,
  parseTagValue: false,
  isArray: (name, _path, _leaf, isAttribute) =>
    !isAttribute && name !== 'schema' && name !== 'linkbase',
});
const names = new Set(
  execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8' }).split('\n'),
);
const read = (name) =>
  parser.parse(
    execFileSync('unzip', ['-p', zip, name], {
      encoding: 'utf8',
      maxBuffer: 1 << 28,
    }),
  );
const file = (module, suffix) =>
  `${module}-${pack.date}/${module}-${pack.date}${suffix}`;
const local = (ref) => ref.replace(/^(de-gaap-ci|de-gcd)[_:]/, '');

/** Element declarations of a schema. */
function declare(name, into) {
  const refs = (node) => {
    if (Array.isArray(node)) return node.flatMap(refs);
    if (!node || typeof node !== 'object') return [];
    return Object.entries(node).flatMap(([key, value]) =>
      key === 'element'
        ? value
            .filter((e) => e.ref)
            .map((e) => `${local(e.ref)}:${e.minOccurs ?? '1'}`)
        : refs(value),
    );
  };
  for (const e of read(name).schema.element ?? []) {
    if (!e.name) continue;
    const group = e.substitutionGroup ?? '';
    into.set(e.name, {
      id: e.name,
      type: (e.type ?? '').split(':').at(-1),
      balance: e.balance ?? '',
      period: e.periodType ?? '',
      abstract: e.abstract === 'true',
      head: /^(xbrli|xbrldt):/.test(group) ? '' : local(group),
      children: group === 'xbrli:tuple' ? refs(e.complexType) : [],
      label: '',
      requirement: '',
      forms: '',
      method: '',
      closed: '',
      special: false,
    });
  }
}

const locators = (link) =>
  new Map((link.loc ?? []).map((l) => [l.label, local(l.href.split('#').at(-1))]));

function labels(name, into) {
  for (const link of read(name).linkbase.labelLink) {
    const loc = locators(link);
    // Attribute and child share the name "label" after removing the prefix.
    const text = new Map(
      link.label
        .filter((l) => l.role === 'http://www.xbrl.org/2003/role/label')
        .map((l) => [l.label, String(l['#text']).replace(/\s+/g, ' ').trim()]),
    );
    for (const arc of link.labelArc) {
      const item = into.get(loc.get(arc.from));
      if (item && text.has(arc.to)) item.label = text.get(arc.to);
    }
  }
}

const REQUIREMENT = {
  Mussfeld: 'M',
  Summenmussfeld: 'S',
  'Rechnerisch notwendig, soweit vorhanden': 'R',
};
/** T: closed to the tax balance sheet, A: to the tax authorities. */
const CLOSED = { steuerlich: 'T', 'Einreichung an Finanzverwaltung': 'A' };

function references(name, into) {
  if (!names.has(name)) return;
  const value = (part) => String(part?.[0]?.['#text'] ?? part?.[0] ?? '').trim();
  for (const link of read(name).linkbase.referenceLink) {
    const loc = locators(link);
    const refs = new Map(link.reference.map((r) => [r.label, r]));
    for (const arc of link.referenceArc) {
      const item = into.get(loc.get(arc.from));
      const ref = refs.get(arc.to);
      if (!item || !ref) continue;
      item.forms =
        (value(ref.legalFormEU) === 'true' ? 'E' : '') +
        (value(ref.legalFormKSt) === 'true' ? 'K' : '') +
        (value(ref.legalFormPG) === 'true' ? 'P' : '');
      if (ref.fiscalRequirement)
        item.requirement = REQUIREMENT[value(ref.fiscalRequirement)];
      if (ref.typeOperatingResult)
        item.method = { GKV: 'G', UKV: 'U', neutral: '' }[
          value(ref.typeOperatingResult)
        ];
      for (const part of ref.notPermittedFor ?? []) {
        const mark = CLOSED[value([part])];
        if (mark && !item.closed.includes(mark)) item.closed += mark;
      }
      if (value(ref.onlyPermittedForSoBil_ErgBil) === 'true')
        item.special = true;
    }
  }
}

function arcs(name, kind) {
  const list = [];
  for (const link of read(name).linkbase[`${kind}Link`] ?? []) {
    const loc = locators(link);
    for (const arc of link[`${kind}Arc`] ?? [])
      if (arc.use !== 'prohibited')
        list.push({
          role: link.role.split('/').at(-1),
          from: loc.get(arc.from),
          to: loc.get(arc.to),
          order: Number(arc.order ?? 1),
          weight: Number(arc.weight ?? 1),
        });
  }
  return list;
}

/** Elements of a presentation tree in order, with their parent. */
function tree(list) {
  const children = new Map();
  for (const a of list)
    children.set(a.from, [...(children.get(a.from) ?? []), a]);
  const below = new Set(list.map((a) => a.to));
  const rows = [];
  const seen = new Set();
  const walk = (id, parent) => {
    if (seen.has(id)) return;
    seen.add(id);
    rows.push([id, parent]);
    for (const a of (children.get(id) ?? []).sort((x, y) => x.order - y.order))
      walk(a.to, id);
  };
  for (const a of list) if (!below.has(a.from)) walk(a.from, '');
  return rows;
}

const gaap = new Map();
declare(file('de-gaap-ci', '.xsd'), gaap);
declare(file('de-gaap-ci', '-dimensions.xsd'), gaap);
labels(file('de-gaap-ci', '-label-de.xml'), gaap);
labels(file('de-gaap-ci', '-dimensions-label-de.xml'), gaap);
references(file('de-gaap-ci', '-reference-fiscal.xml'), gaap);
references(file('de-gaap-ci', '-dimensions-reference-fiscal.xml'), gaap);
const gcd = new Map();
declare(file('de-gcd', '.xsd'), gcd);
labels(file('de-gcd', '-label-de.xml'), gcd);
references(file('de-gcd', '-reference-fiscal.xml'), gcd);

const kind = (e) =>
  (e.abstract || e.children.length ? 'x' : e.type === 'monetaryItemType' ? 'm' : 't') +
  ({ debit: 'd', credit: 'c' }[e.balance] ?? '-') +
  (e.period === 'instant' ? 'i' : 'd');
const rules = (e) =>
  [e.requirement, e.forms, e.method, e.closed, e.special ? '1' : ''].join('|');

const out = {
  version,
  date: pack.date,
  source: pack.url,
  sha256: pack.sha256,
  // id | kind | requirement | forms | method | closed | special |
  // parent in the calculation : weight | parent in the presentation | label
  // Parents are row numbers of the same list.
  positions: {},
  // Movements of the asset schedule and of the capital accounts, same columns.
  tables: [],
  // id | kind | requirement | forms | method | closed | special |
  // head of the choice | children of a tuple with minOccurs | label
  company: [],
};
for (const role of ROLES) {
  const rows = tree(arcs(file('de-gaap-ci', `-presentation-${role}.xml`), 'presentation'));
  const index = new Map(rows.map(([id], i) => [id, i]));
  const total = new Map();
  const calculation = file('de-gaap-ci', `-calculation-${role}.xml`);
  for (const a of arcs(calculation, 'calculation')) {
    if (!index.has(a.from) || !index.has(a.to)) {
      console.warn(`${role}: ${a.from} -> ${a.to} is not in the presentation`);
      continue;
    }
    if (total.has(a.to)) console.warn(`${role}: ${a.to} has two totals`);
    total.set(a.to, `${index.get(a.from)}:${a.weight}`);
  }
  out.positions[role] = rows.map(([id, parent]) => {
    const e = gaap.get(id);
    return [id, kind(e), rules(e), total.get(id) ?? '', parent ? index.get(parent) : '', e.label].join('|');
  });
}
const TABLES =
  /^(all|gross|accDepr|revaluation|all_Prev_period)$|^(grossCost|gross|accDepr)\.|^table\.kke\.sumEquityAccounts\.sumYearEnd|^table\.kke\.allKindsOfEquityAccounts/;
for (const e of gaap.values())
  if (TABLES.test(e.id))
    out.tables.push([e.id, kind(e), rules(e), '', '', e.label].join('|'));
for (const e of gcd.values())
  out.company.push([e.id, kind(e), rules(e), e.head, e.children.join(','), e.label].join('|'));

const target = new URL(
  `../src/annual-accounts/xbrl/taxonomy-${version}.json`,
  import.meta.url,
);
writeFileSync(target, `${JSON.stringify(out, null, 1)}\n`);
console.log(
  Object.entries(out.positions).map(([r, l]) => `${r} ${l.length}`).join(', '),
  `tables ${out.tables.length}, company ${out.company.length}`,
);
