import { Injectable, NotFoundException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { BilanzService } from '../bilanz/bilanz.service';
import type { DbExecutor } from '../common/audit';
import { masterdataWrite } from '../common/masterdata-history';
import { readOwnCompany } from '../common/own-company';
import {
  deDate,
  type ReportDocument,
  type ReportRow,
} from '../common/report-output';
import { currentTenant, tenantId } from '../common/tenant';
import {
  assertSpheres,
  charitableRequired,
  hasMembers,
  writeSphere,
} from './sphere-write';
import { DatabaseService } from '../database/database.service';
import {
  type CompanyProfile,
  LegalFormsService,
  today,
} from '../legal-forms/legal-forms.service';
import {
  fiscalYearAt,
  fiscalYears,
  profileAt,
  type SphereScheme,
  sphereScheme,
} from '../legal-forms/profile';
import { fromMinor } from '../money';
import type { AssignSpheresDto, SphereBookingsQueryDto } from './dto';
import { type LedgerFact, ledgerFacts, suggester } from './facts';
import {
  businessLimit,
  businessReceipts,
  limitState,
  type Sphere,
  type SphereFact,
  type SphereRule,
  spheresOf,
  type SphereTotals,
  sphereTotals,
  timelyUseLimit,
} from './rules';

export interface FiscalRange {
  year: number;
  from: string;
  to: string;
}
export const isAssignable = (
  f: LedgerFact,
): f is LedgerFact & { direction: SphereFact['direction'] } =>
  f.direction !== 'other';

const eurTotals = (t: SphereTotals) => ({
  income: fromMinor(t.income),
  expense: fromMinor(t.expense),
  investment: fromMinor(t.investment),
  surplus: fromMinor(t.surplus),
});
const eurLimit = (l: ReturnType<typeof limitState>) => ({
  ...l,
  amount: fromMinor(l.amount),
  limit: fromMinor(l.limit),
  remaining: fromMinor(l.remaining),
});

/** Spheres of associations and foundations: assignment and yearly report. */
@Injectable()
export class SpheresService {
  constructor(
    private readonly databaseService: DatabaseService,
    private readonly legalForms: LegalFormsService,
    private readonly bilanz: BilanzService,
  ) {}

  private get db(): DbExecutor {
    return this.databaseService.db;
  }

  /** Profiles of a charitable body; 409 for everybody else. */
  async charitableProfiles(
    exec: DbExecutor = this.db,
  ): Promise<CompanyProfile[]> {
    const profiles = await this.legalForms.profiles(exec);
    if (!profiles.some((p) => p.charitable)) throw charitableRequired();
    return profiles;
  }

  /** Profiles of a body with spheres; 409 for everybody else. */
  private async sphereProfiles(): Promise<CompanyProfile[]> {
    const profiles = await this.legalForms.profiles(this.db);
    assertSpheres(profiles);
    return profiles;
  }

  /** What the state at the end of the year makes of the spheres. A year whose
   * state has none keeps the view of the others. */
  rules(
    profiles: readonly CompanyProfile[],
    to: string,
  ): {
    scheme: SphereScheme;
    members: boolean;
    spheres: readonly SphereRule[];
  } {
    const state = profileAt(profiles, to) ?? profiles[0];
    const scheme =
      sphereScheme(state) ??
      (profiles.some((p) => p.charitable) ? 'charitable' : 'separate_income');
    const members = hasMembers(state);
    return { scheme, members, spheres: spheresOf(scheme, members) };
  }

  /** The spheres to choose from today. */
  async spheres() {
    const profiles = await this.legalForms.profiles(this.db);
    const known = profiles.some((p) => sphereScheme(p));
    return {
      data: known
        ? this.rules(profiles, today()).spheres
        : spheresOf('charitable', true),
    };
  }

  /** Fiscal year ending in `year`, short years of a change included. */
  range(profiles: CompanyProfile[], year?: number): FiscalRange {
    const wanted = year ?? fiscalYearAt(profiles, today())?.year;
    const found = wanted ? fiscalYears(profiles, wanted) : [];
    const y = wanted ?? Number(today().slice(0, 4));
    return found.length
      ? { year: y, from: found[0].from, to: found[found.length - 1].to }
      : { year: y, from: `${y}-01-01`, to: `${y}-12-31` };
  }

  /** Cash principle unless the body keeps double-entry accounts. */
  usesCash(profiles: CompanyProfile[], range: FiscalRange): boolean {
    return (
      (profileAt(profiles, range.to) ?? profiles[0]).profit_method !== 'balance'
    );
  }

  async facts(profiles: CompanyProfile[], range: FiscalRange, exec = this.db) {
    const result = await ledgerFacts(
      exec,
      range.from,
      range.to,
      this.usesCash(profiles, range),
    );
    if (this.rules(profiles, range.to).scheme === 'charitable') return result;
    // Assigned while the body was still charitable: to be decided again.
    return {
      ...result,
      facts: result.facts.map((f) =>
        f.sphere === 'purpose' ? { ...f, sphere: null } : f,
      ),
    };
  }

  async bookings(query: SphereBookingsQueryDto) {
    const profiles = await this.sphereProfiles();
    const range = this.range(profiles, query.year);
    const { scheme, spheres } = this.rules(profiles, range.to);
    const { facts } = await this.facts(profiles, range);
    // Suggestions also learn from the year before.
    const before = await this.facts(
      profiles,
      this.range(profiles, range.year - 1),
    );
    const suggest = suggester(
      [...facts, ...before.facts],
      scheme === 'separate_income',
    );
    const assignable = facts.filter((f) => isAssignable(f) && !f.second);
    const wanted = query.sphere ?? 'unassigned';
    const selected = assignable.filter((f) =>
      wanted === 'all'
        ? true
        : wanted === 'unassigned'
          ? !f.sphere
          : f.sphere === wanted,
    );
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const count = (sphere: Sphere | null) =>
      assignable.filter((f) => f.sphere === sphere).length;
    return {
      ...range,
      counts: {
        all: assignable.length,
        unassigned: count(null),
        ...Object.fromEntries(spheres.map((s) => [s.key, count(s.key)])),
      },
      total: selected.length,
      page,
      page_size: limit,
      data: selected.slice((page - 1) * limit, page * limit).map((f) => ({
        id: f.id,
        date: f.date,
        direction: f.direction,
        amount: fromMinor(f.gross),
        account: f.account,
        account_name: f.account_name,
        contact: f.contact,
        text: f.text,
        document_number: f.document_number,
        draft: f.draft,
        sphere: f.sphere,
        suggestion: f.sphere ? null : suggest(f),
      })),
    };
  }

  /** Sphere of one booking; a reversal follows its original. */
  async booking(id: string) {
    await this.sphereProfiles();
    const res = await this.db.execute(
      sql`select b.id, s.sphere, o.sphere as inherited from bookings b
        left join booking_spheres s on s.tenant_id = b.tenant_id and s.booking_id = b.id
        left join booking_spheres o on o.tenant_id = b.tenant_id and o.booking_id = b.reversal_of
        where b.tenant_id = ${tenantId()} and b.type = 'entry' and b.id = ${id}`,
    );
    const row = res.rows[0] as
      | { id: string; sphere: Sphere | null; inherited: Sphere | null }
      | undefined;
    if (!row) throw new NotFoundException({ error: 'not_found' });
    return { id: row.id, sphere: row.sphere ?? row.inherited };
  }

  async assign(dto: AssignSpheresDto) {
    assertSpheres(
      await this.legalForms.profiles(this.db),
      dto.items.map((i) => i.sphere ?? null),
    );
    const items = new Map(
      dto.items.map((i) => [i.booking_id.toLowerCase(), i.sphere ?? null]),
    );
    return masterdataWrite(this.databaseService, async (tx) => {
      const ids = sql.join(
        [...items.keys()].map((id) => sql`${id}::uuid`),
        sql`, `,
      );
      const known = await tx.execute(
        sql`select b.id, s.sphere from bookings b
          left join booking_spheres s on s.tenant_id = b.tenant_id and s.booking_id = b.id
          where b.tenant_id = ${tenantId()} and b.type = 'entry' and b.id in (${ids})`,
      );
      const before = new Map(
        (known.rows as { id: string; sphere: Sphere | null }[]).map((r) => [
          r.id,
          r.sphere,
        ]),
      );
      if (before.size !== items.size)
        throw new NotFoundException({
          error: 'not_found',
          message: 'Eine der Buchungen gibt es nicht mehr. Bitte neu laden.',
        });
      const actor = currentTenant().email;
      let changed = 0;
      for (const [id, sphere] of items) {
        if (before.get(id) === sphere) continue;
        changed++;
        await writeSphere(tx, id, sphere, before.get(id) ?? null, actor);
      }
      return { ok: true, changed };
    });
  }

  // -- report ------------------------------------------------------------

  async report(year?: number) {
    const profiles = await this.sphereProfiles();
    const range = this.range(profiles, year);
    const { scheme, members, spheres } = this.rules(profiles, range.to);
    const previousRange = this.range(profiles, range.year - 1);
    const [{ facts, unsupported }, previous, assets] = await Promise.all([
      this.facts(profiles, range),
      this.facts(profiles, previousRange),
      this.assets(range.to),
    ]);
    const assignable = facts.filter(isAssignable);
    const totals = sphereTotals(assignable);
    const before = sphereTotals(previous.facts.filter(isAssignable));
    const lines = (
      sphere: Sphere | null,
      direction: LedgerFact['direction'],
    ) => {
      const sums = new Map<
        string,
        { account: string; name: string; amount: number; previous: number }
      >();
      const add = (f: LedgerFact, field: 'amount' | 'previous') => {
        const line = sums.get(f.account) ?? {
          account: f.account,
          name: f.account_name,
          amount: 0,
          previous: 0,
        };
        line[field] += f.gross;
        sums.set(f.account, line);
      };
      const matches = (f: LedgerFact) =>
        f.sphere === sphere && f.direction === direction;
      facts.filter(matches).forEach((f) => add(f, 'amount'));
      previous.facts.filter(matches).forEach((f) => add(f, 'previous'));
      return [...sums.values()]
        .sort((a, b) => a.account.localeCompare(b.account))
        .map((l) => ({
          ...l,
          amount: fromMinor(l.amount),
          previous: fromMinor(l.previous),
        }));
    };
    const block = (sphere: Sphere | null) => ({
      ...eurTotals(totals[sphere ?? 'unassigned']),
      previous: eurTotals(before[sphere ?? 'unassigned']),
      lines: {
        income: lines(sphere, 'income'),
        expense: lines(sphere, 'expense'),
        investment: lines(sphere, 'investment'),
      },
    });
    const other = facts.filter((f) => f.direction === 'other');
    return {
      ...range,
      previous_from: previousRange.from,
      previous_to: previousRange.to,
      method: this.usesCash(profiles, range) ? 'cash' : 'accrual',
      draft_count: facts.filter((f) => f.draft && !f.second).length,
      unsupported_count: unsupported.length,
      spheres: spheres.map((s) => ({
        key: s.key,
        label: s.label,
        ...block(s.key),
      })),
      unassigned: {
        count: assignable.filter((f) => !f.sphere && !f.second).length,
        ...block(null),
      },
      total: {
        ...eurTotals(totals.total),
        previous: eurTotals(before.total),
      },
      /** Loans, transfers of capital and similar; neither income nor cost. */
      other_flows: fromMinor(other.reduce((sum, f) => sum + f.gross, 0)),
      /** Only for charitable bodies. */
      limits:
        scheme === 'charitable'
          ? {
              business_income: {
                basis: '§ 64 Abs. 3 AO',
                ...eurLimit(
                  limitState(
                    businessReceipts(assignable),
                    businessLimit(range.year),
                  ),
                ),
              },
              total_income: {
                basis: '§ 55 Abs. 1 Nr. 5 Satz 4 AO',
                ...eurLimit(
                  limitState(totals.total.income, timelyUseLimit(range.year)),
                ),
              },
            }
          : null,
      ...(scheme === 'separate_income' ? { members } : {}),
      assets,
    };
  }

  /** Vermögensübersicht: what the body owns and owes on a day. */
  async assets(asOf: string) {
    const { accounts, draft_issues } = await this.bilanz.trialBalance(
      asOf,
      true,
    );
    const groups = [
      {
        key: 'money',
        label: 'Bank und Kasse',
        gruppe: ['geldmittel'],
        sign: 1,
      },
      {
        key: 'fixed',
        label: 'Anlagen und Einrichtung',
        gruppe: ['anlagevermoegen'],
        sign: 1,
      },
      { key: 'stock', label: 'Vorräte', gruppe: ['vorraete'], sign: 1 },
      {
        key: 'receivables',
        label: 'Forderungen',
        gruppe: ['forderungen-steuern'],
        sign: 1,
      },
      {
        key: 'liabilities',
        label: 'Schulden',
        gruppe: ['fremdkapital'],
        sign: -1,
      },
    ].map(({ gruppe, sign, ...g }) => {
      const rows = accounts
        .filter((a) => gruppe.includes(a.gruppe) && a.balance !== 0)
        .map((a) => ({
          account: a.number,
          name: a.name,
          amount: a.balance * sign,
        }));
      return {
        ...g,
        rows: rows.map((r) => ({ ...r, amount: fromMinor(r.amount) })),
        total: rows.reduce((sum, r) => sum + r.amount, 0),
      };
    });
    const reserves = await this.db.execute(
      sql`select coalesce(sum(case when release_of is null then amount else -amount end), 0) as total
        from charitable_reserves where tenant_id = ${tenantId()}
          and year <= ${Number(asOf.slice(0, 4))}`,
    );
    const net = groups.reduce(
      (sum, g) => sum + (g.key === 'liabilities' ? -g.total : g.total),
      0,
    );
    return {
      as_of: asOf,
      /** Drafts that cannot be posted yet are not in the balances. */
      missing_count: new Set((draft_issues ?? []).map((i) => i.booking_id))
        .size,
      groups: groups.map((g) => ({ ...g, total: fromMinor(g.total) })),
      net: fromMinor(net),
      reserves: fromMinor(
        Number((reserves.rows[0] as { total: string }).total),
      ),
    };
  }

  /** Kassenbericht of a charitable body, for the assembly and the tax office;
   * otherwise the account to the members or the yearly accounts of the
   * foundation: receipts and payments with a list of what is there (§§ 259,
   * 260, 666 BGB). */
  async reportDocument(year?: number): Promise<ReportDocument> {
    const report = await this.report(year);
    const own = await readOwnCompany(this.db);
    const m = (eur: number) => Math.round(eur * 10_000);
    const amounts = (now: number, prev: number) => [m(now), m(prev)];
    const thisYear = String(report.year);
    const lastYear = String(report.year - 1);
    const blocks = [
      ...report.spheres,
      ...(hasAmounts(report.unassigned)
        ? [{ label: 'Noch keinem Bereich zugeordnet', ...report.unassigned }]
        : []),
    ];
    const a = report.assets;
    const { limits } = report;
    const members = report.members ?? true;
    return {
      title: `${limits ? 'Kassenbericht' : members ? 'Rechenschaftsbericht' : 'Jahresrechnung'} ${report.year}`,
      issuer: own.name,
      subtitle: `${deDate(report.from)} bis ${deDate(report.to)}, ${
        report.method === 'cash'
          ? 'nach Zahlungseingang und Zahlungsausgang'
          : 'nach Buchführung'
      }, alle Beträge in Euro einschließlich Umsatzsteuer${
        report.draft_count
          ? `, davon ${report.draft_count} noch nicht festgeschrieben`
          : ''
      }`,
      sections: [
        {
          heading: 'Übersicht',
          columns: ['Bereich', 'Einnahmen', 'Ausgaben', 'Überschuss'],
          rows: [
            ...blocks.map((s) => ({
              cells: [s.label, m(s.income), m(s.expense), m(s.surplus)],
            })),
            {
              cells: [
                'Gesamt',
                m(report.total.income),
                m(report.total.expense),
                m(report.total.surplus),
              ],
              strong: true,
            },
            {
              cells: [
                `Vorjahr ${lastYear}`,
                m(report.total.previous.income),
                m(report.total.previous.expense),
                m(report.total.previous.surplus),
              ],
            },
          ],
        },
        ...blocks
          .filter((s) => Object.values(s.lines).some((l) => l.length > 0))
          .map((s) => {
            const rows: ReportRow[] = [];
            const part = (
              label: string,
              list: {
                account: string;
                name: string;
                amount: number;
                previous: number;
              }[],
              now: number,
              prev: number,
            ) => {
              if (!list.length) return;
              for (const l of list)
                rows.push({
                  cells: [
                    `${l.account} ${l.name}`,
                    ...amounts(l.amount, l.previous),
                  ],
                });
              rows.push({
                cells: [label, ...amounts(now, prev)],
                strong: true,
              });
            };
            part('Einnahmen', s.lines.income, s.income, s.previous.income);
            part('Ausgaben', s.lines.expense, s.expense, s.previous.expense);
            rows.push({
              cells: ['Überschuss', ...amounts(s.surplus, s.previous.surplus)],
              strong: true,
            });
            part(
              'Anschaffungen',
              s.lines.investment,
              s.investment,
              s.previous.investment,
            );
            return {
              heading: s.label,
              columns: ['Konto', thisYear, lastYear],
              rows,
            };
          }),
        ...(limits
          ? [
              {
                heading: 'Grenzen',
                columns: ['Grenze', 'Stand', 'Grenze', 'Noch frei'],
                rows: [
                  {
                    cells: [
                      `Einnahmen wirtschaftlicher Geschäftsbetrieb (${limits.business_income.basis})`,
                      m(limits.business_income.amount),
                      m(limits.business_income.limit),
                      m(limits.business_income.remaining),
                    ],
                  },
                  {
                    cells: [
                      `Einnahmen gesamt, zeitnahe Mittelverwendung (${limits.total_income.basis})`,
                      m(limits.total_income.amount),
                      m(limits.total_income.limit),
                      m(limits.total_income.remaining),
                    ],
                  },
                ],
              },
            ]
          : []),
        {
          heading: `${limits ? 'Vermögen' : members ? 'Bestandsverzeichnis' : 'Vermögensübersicht'} am ${deDate(a.as_of)}${a.missing_count ? `, ${a.missing_count} unvollständige Entwürfe nicht enthalten` : ''}`,
          columns: ['Posten', 'Betrag'],
          rows: [
            ...a.groups.flatMap((g) => [
              ...g.rows.map((r) => ({
                cells: [`${r.account} ${r.name}`, m(r.amount)],
              })),
              ...(g.rows.length
                ? [{ cells: [g.label, m(g.total)], strong: true }]
                : []),
            ]),
            { cells: ['Reinvermögen', m(a.net)], strong: true },
            ...(limits
              ? [{ cells: ['davon Rücklagen nach § 62 AO', m(a.reserves)] }]
              : []),
          ],
        },
      ],
    };
  }
}

/** Bookings without a sphere in this year or the year before. */
const hasAmounts = (block: {
  count: number;
  previous: { income: number; expense: number; investment: number };
}) =>
  block.count > 0 ||
  block.previous.income !== 0 ||
  block.previous.expense !== 0 ||
  block.previous.investment !== 0;
