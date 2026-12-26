import v69 from './taxonomy-6.9.json';
import v610 from './taxonomy-6.10.json';
import type { FormGroup, TaxonomyVersion } from './report';

/** The official HGB taxonomy as versioned data: positions, sides, obligatory
 * fields per group of legal forms and the calculation rules. Written by
 * scripts/build-taxonomy.mjs from the unchanged package of the tax
 * authorities; source and checksum are part of the data. */

export type Role =
  | 'balanceSheet'
  | 'incomeStatement'
  | 'appropriationProfits'
  | 'determinationOfTaxableIncome'
  | 'determinationOfTaxableIncomeBusinessPartnership'
  | 'transfersTaxAssets';

export interface OfficialPosition {
  id: string;
  label: string;
  role: Role | null;
  monetary: boolean;
  /** Heading or tuple, takes no value of its own. */
  heading: boolean;
  balance: 'debit' | 'credit' | '';
  instant: boolean;
  /** M mandatory, S mandatory total, R needed for the calculation. */
  requirement: 'M' | 'S' | 'R' | '';
  forms: ReadonlySet<FormGroup>;
  /** Only with the total cost (G) or the cost of sales method (U). */
  method: 'G' | 'U' | '';
  /** T: closed to a tax balance sheet, A: never sent to the authorities. */
  closed_tax: boolean;
  closed_always: boolean;
  /** Only in a special balance sheet of a partner. */
  special: boolean;
  /** Total this position is part of. */
  total: { id: string; weight: 1 | -1 } | null;
  /** Position above in the outline. */
  parent: string | null;
}

export interface CompanyField {
  id: string;
  label: string;
  requirement: 'M' | 'S' | 'R' | '';
  forms: ReadonlySet<FormGroup>;
  closed: boolean;
  /** Head of the choice the element belongs to. */
  choice: string;
}

export interface Taxonomy {
  version: TaxonomyVersion;
  date: string;
  source: string;
  /** Balance sheet to comparison of business assets, in outline order. */
  positions: ReadonlyMap<string, OfficialPosition>;
  roles: ReadonlyMap<Role, readonly OfficialPosition[]>;
  /** Movements of the asset schedule and of the capital accounts. */
  tables: ReadonlyMap<string, OfficialPosition>;
  company: ReadonlyMap<string, CompanyField>;
}

const FORMS: Record<string, FormGroup> = {
  E: 'sole_proprietor',
  K: 'corporation',
  P: 'partnership',
};
const forms = (text: string) =>
  new Set([...text].map((letter) => FORMS[letter]));

interface RawTaxonomy {
  version: string;
  date: string;
  source: string;
  positions: Record<string, string[]>;
  tables: string[];
  company: string[];
}

function position(
  row: string,
  role: Role | null,
  idAt: (index: string) => string,
): OfficialPosition {
  const [id, kind, requirement, form, method, closed, special, total, parent] =
    row.split('|');
  const [at, weight] = total.split(':');
  return {
    id,
    label: row.split('|').slice(9).join('|'),
    role,
    monetary: kind[0] === 'm',
    heading: kind[0] === 'x',
    balance: kind[1] === 'd' ? 'debit' : kind[1] === 'c' ? 'credit' : '',
    instant: kind[2] === 'i',
    requirement: requirement as OfficialPosition['requirement'],
    forms: forms(form),
    method: method as OfficialPosition['method'],
    closed_tax: closed.includes('T'),
    closed_always: closed.includes('A'),
    special: special === '1',
    total: total ? { id: idAt(at), weight: Number(weight) as 1 | -1 } : null,
    parent: parent ? idAt(parent) : null,
  };
}

function load(raw: RawTaxonomy): Taxonomy {
  const positions = new Map<string, OfficialPosition>();
  const roles = new Map<Role, OfficialPosition[]>();
  for (const [role, rows] of Object.entries(raw.positions)) {
    const idAt = (index: string) => rows[Number(index)].split('|', 1)[0];
    const list = rows.map((row) => position(row, role as Role, idAt));
    roles.set(role as Role, list);
    for (const p of list) positions.set(p.id, p);
  }
  return {
    version: raw.version as TaxonomyVersion,
    date: raw.date,
    source: raw.source,
    positions,
    roles,
    tables: new Map(
      raw.tables.map((row) => {
        const p = position(row, null, () => '');
        return [p.id, p];
      }),
    ),
    company: new Map(
      raw.company.map((row) => {
        const parts = row.split('|');
        const [id, , requirement, form, , closed, , choice] = parts;
        return [
          id,
          {
            id,
            label: parts.slice(9).join('|'),
            requirement: requirement as CompanyField['requirement'],
            forms: forms(form),
            closed: closed !== '',
            choice,
          },
        ];
      }),
    ),
  };
}

const RAW: Record<TaxonomyVersion, RawTaxonomy> = { '6.9': v69, '6.10': v610 };
const loaded = new Map<TaxonomyVersion, Taxonomy>();

export function taxonomy(version: TaxonomyVersion): Taxonomy {
  let result = loaded.get(version);
  if (!result) loaded.set(version, (result = load(RAW[version])));
  return result;
}

/** Version for a fiscal year, by its first and last day. null: none stored.
 *
 * 6.9: years beginning after 31.12.2025, accepted for years beginning after
 * 31.12.2024 (BMF 10.06.2025). 6.10: years beginning after 31.12.2026 (BMF
 * 08.06.2026), last for years that end before 31.12.2028 (technical guide
 * 6.10, B.18). An opening balance sheet uses the version of the closing of
 * its first fiscal year. */
export function taxonomyFor(from: string, to = from): TaxonomyVersion | null {
  if (from < '2025-01-01' || to >= '2028-12-31') return null;
  return from < '2027-01-01' ? '6.9' : '6.10';
}

/** Can the position be reported by this group of legal forms? */
export const allowed = (
  p: OfficialPosition,
  form: FormGroup,
  method: 'GKV' | 'UKV',
  taxBalanceSheet: boolean,
): boolean =>
  p.forms.has(form) &&
  (p.method === '' || p.method === method[0]) &&
  !p.special &&
  !p.closed_always &&
  !(taxBalanceSheet && p.closed_tax);

/** Label without the repeated names of the positions above. */
export function shortLabel(tax: Taxonomy, id: string): string {
  const own = tax.positions.get(id) ?? tax.tables.get(id);
  if (!own) return id;
  const above = own.parent && tax.positions.get(own.parent)?.label;
  return above && own.label.startsWith(`${above},`)
    ? own.label.slice(above.length + 1).trim()
    : own.label;
}
