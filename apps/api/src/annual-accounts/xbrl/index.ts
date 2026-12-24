import type { ClosingContent } from '../closing';
import { canBeAdjusted } from '../taxonomy';
import { checkReport } from './check';
import {
  CAPITAL_KINDS,
  CAPITAL_TABLE,
  computeReport,
  type ComputedReport,
} from './compute';
import { reportFromClosing, type ClosingReport } from './from-closing';
import { reportParts, writeInstance } from './instance';
import { allowed, shortLabel, type Role } from './official';
import {
  ownerName,
  type AccountingStandard,
  type EBilanzReport,
  type ReportIssue,
  type Revision,
  type StatementKind,
} from './report';

export type { ClosingReport } from './from-closing';

/** The E-Bilanz of OpenFibu: input, check, preview and file in one place. */

export interface EBilanz {
  report: EBilanzReport;
  computed: ComputedReport;
  issues: ReportIssue[];
  /** No error, warnings are allowed. */
  valid: boolean;
}

export function buildEBilanz(
  report: EBilanzReport,
  before: readonly ReportIssue[] = [],
): EBilanz {
  const computed = computeReport(report);
  const issues = [...before, ...checkReport(report, computed)];
  return {
    report,
    computed,
    issues,
    valid: issues.every((i) => i.level !== 'error'),
  };
}

export function closingEBilanz(
  closing: ClosingContent,
  which: ClosingReport,
  generatedOn: string,
): EBilanz | null {
  const input = reportFromClosing(closing, which, generatedOn);
  return input && buildEBilanz(input.report, input.issues);
}

export const ebilanzXml = (e: EBilanz): string =>
  `<?xml version="1.0" encoding="UTF-8"?>\n${writeInstance(e.report, e.computed)}\n`;

export interface PreviewRow {
  id: string;
  label: string;
  /** Steps below the heading of the section, from 0. */
  depth: number;
  /** Minor units, like every amount of the closing. */
  amount: number;
  previous: number | null;
  /** After the reconciliation, only where one exists. */
  tax_amount: number | null;
  total: boolean;
  accounts: Array<{ number: string; name: string; amount: number }>;
}

export interface EBilanzPreview {
  taxonomy: string;
  taxonomy_date: string;
  kind: StatementKind;
  revision: Revision;
  standard: AccountingStandard;
  period: EBilanzReport['period'];
  company: EBilanzReport['company'];
  /** Codes of the announced parts, e.g. B, GuV, KS. */
  parts: string[];
  sections: Array<{ key: Role; title: string; rows: PreviewRow[] }>;
  capital: Array<{
    owner: string;
    kind: string;
    start: number;
    contributions: number;
    withdrawals: number;
    result: number;
    other: number;
    end: number;
  }>;
  assets: Array<{
    id: string;
    label: string;
    cost_start: number;
    additions: number;
    disposals: number;
    depreciation: number;
    end: number;
  }>;
  transfers: Array<{
    id: string;
    label: string;
    current: number;
    earlier: number;
  }>;
  issues: ReportIssue[];
  valid: boolean;
}

const SECTIONS: Array<[Role, string]> = [
  ['balanceSheet', 'Bilanz'],
  ['incomeStatement', 'Gewinn- und Verlustrechnung'],
  ['appropriationProfits', 'Verwendung des Ergebnisses'],
  ['transfersTaxAssets', 'Vergleich des Betriebsvermögens'],
  ['determinationOfTaxableIncome', 'Steuerlicher Gewinn'],
  [
    'determinationOfTaxableIncomeBusinessPartnership',
    'Steuerlicher Gewinn der Gesellschaft',
  ],
];

/** Choices for the position of a deviation from the commercial balance sheet. */
export const adjustmentOptions = ({ report, computed }: EBilanz) =>
  [...computed.taxonomy.positions.values()]
    .filter(
      (p) =>
        canBeAdjusted(p.id) &&
        allowed(p, report.form_group, report.income_format, false),
    )
    .map((p) => ({ position: p.id, label: p.label }));

/** What the file says, in words. Positions without a value are left out. */
export function previewEBilanz(e: EBilanz): EBilanzPreview {
  const { report, computed: c } = e;
  const tax = c.taxonomy;
  const minor = (cents: number) => cents * 100 || 0;
  const shown = (id: string) =>
    c.values.has(id) || c.previous.has(id) || !!c.tax_values.get(id);
  const sections = SECTIONS.map(([key, title]) => {
    const depths = new Map<string, number>();
    // Not every part has a previous year or a tax value of its own.
    const own = tax.roles.get(key) ?? [];
    const earlier = own.some((p) => c.previous.has(p.id));
    const taxed =
      c.transfers.length > 0 && own.some((p) => c.tax_values.has(p.id));
    const rows: PreviewRow[] = [];
    for (const p of own) {
      if (!shown(p.id) || p.heading) continue;
      const depth = p.parent ? (depths.get(p.parent) ?? -1) + 1 : 0;
      depths.set(p.id, depth);
      const amount = c.values.get(p.id) ?? 0;
      const accounts = c.details.filter((d) => d.position === p.id && d.number);
      rows.push({
        id: p.id,
        label: shortLabel(tax, p.id),
        depth,
        amount: minor(amount),
        previous: earlier ? minor(c.previous.get(p.id) ?? 0) : null,
        tax_amount: taxed ? minor(c.tax_values.get(p.id) ?? amount) : null,
        total: own.some((o) => o.total?.id === p.id && shown(o.id)),
        accounts: accounts.map(({ number, name, amount: value }) => ({
          number,
          name,
          amount: minor(value),
        })),
      });
    }
    return { key, title, rows };
  }).filter((s) => s.rows.length);
  const owner = (n: number) => {
    const found = report.owners.find((o) => o.number === n);
    return found ? ownerName(found) : String(n);
  };
  return {
    taxonomy: tax.version,
    taxonomy_date: tax.date,
    kind: report.kind,
    revision: report.revision,
    standard: report.standard,
    period: report.period,
    company: report.company,
    parts: Object.entries(reportParts(report, c)).flatMap(([key, on]) =>
      on ? [key] : [],
    ),
    sections,
    capital: c.capital
      .filter((k) => k.kind === CAPITAL_KINDS)
      .map(({ owner: n, figures }) => {
        const at = (name: string) => minor(figures[`${CAPITAL_TABLE}.${name}`]);
        return {
          owner: owner(n),
          kind: 'Kapital',
          start: at('begin'),
          contributions: at('deposits'),
          withdrawals: at('withdrawals'),
          result: at('incomeShare'),
          other:
            at('capAdjust6bRes') +
            at('capitalMovements') +
            at('capitalAdjustmentOther'),
          end: minor(figures[CAPITAL_TABLE]),
        };
      }),
    assets: report.asset_schedule.flatMap(({ id }) => {
      const f = c.assets.get(id);
      return f
        ? [
            {
              id,
              label: shortLabel(tax, id),
              cost_start: minor(f['grossCost.beginning']),
              additions: minor(f['gross.addition']),
              disposals: minor(f['gross.release']),
              depreciation: minor(f.accDepr),
              end: minor(f.all),
            },
          ]
        : [];
    }),
    transfers: c.transfers.map((t) => ({
      id: t.id,
      label: shortLabel(tax, t.id),
      current: minor(t.current),
      earlier: minor(t.earlier),
    })),
    issues: e.issues,
    valid: e.valid,
  };
}
