import {
  allowed,
  shortLabel,
  taxonomy,
  type OfficialPosition,
  type Role,
  type Taxonomy,
} from './official';
import {
  ownerName,
  type CapitalEntry,
  type CapitalMovement,
  type EBilanzReport,
  type OwnerGroup,
  type ReportAssetRow,
  type ReportIssue,
} from './report';

/** Totals along the official calculation rules and every part that follows
 * from figures already stated: capital of the owners, comparison of the
 * business assets, taxable income, reconciliation. Amounts in whole cents.
 *
 * Structure and rules follow nullkommanix (MIT, Copyright (c) 2026 Maximilian
 * Köhlenbeck, see LICENSE.nullkommanix) and the technical guide of the
 * taxonomy; the chapters are named next to each rule. */

const EQUITY = 'bs.eqLiab.equity';
const DEFICIT = 'bs.ass.deficitNotCoveredByCapital';
const RESULT = 'is.netIncome';
const BALANCING = `${EQUITY}.netIncome.taxBalanceGenerally`;
/** Collects changes of the result without a position of their own. Allowed
 * only inside the reconciliation, B.13. */
const COLLECTIVE = 'is.netIncome.collItemChangeProfitHbst';
const FIXED_ASSETS = 'bs.ass.fixAss';
const BVV = 'BVV.profitLoss';

/** Movement: position below the capital share, fact of the development of the
 * capital accounts. */
const MOVEMENTS: Record<CapitalMovement, [balance: string, table: string]> = {
  opening: ['beginYear', 'begin'],
  adjustment: ['capAdjust', 'capitalAdjustmentOther'],
  contribution: ['incomeUseDeposits', 'deposits'],
  withdrawal: ['incomeUseWithdrawals', 'withdrawals'],
  reserve_6b: ['capAdjust6bRes', 'capAdjust6bRes'],
  result_share: ['netIncome', 'incomeShare'],
  transfer: ['capMovements', 'capitalMovements'],
};
export const CAPITAL_TABLE = 'table.kke.sumEquityAccounts.sumYearEnd';
export const CAPITAL_KINDS = 'table.kke.allKindsOfEquityAccounts';
const ACCOUNT_KINDS = {
  FK: 'FK',
  VK: 'VK',
  VVK: 'VVK',
  KK: 'KK',
  reserve: 'participationReserves',
  uncalled: 'uncalledContributionsGenPartner',
} as const;

const UNLIMITED: ReadonlySet<OwnerGroup> = new Set<OwnerGroup>([
  'genPartnerFullyLiable',
  'genPartnerPersLiableOHG',
  'genPartnerOther',
  'genPartnerTrustee',
]);

export interface AccountDetail {
  position: string;
  /** In the sign of the position. */
  amount: number;
  /** Empty: there is no account for this part. */
  number: string;
  name: string;
}

export type AssetFigures = Record<string, number>;

export interface ComputedReport {
  taxonomy: Taxonomy;
  /** Reported figures of the year with all totals. */
  values: ReadonlyMap<string, number>;
  previous: ReadonlyMap<string, number>;
  /** Figures after the reconciliation; without one the same as `values`. */
  tax_values: ReadonlyMap<string, number>;
  details: AccountDetail[];
  /** Per partner and kind of capital account, totals included. */
  capital: Array<{ owner: number; kind: string; figures: AssetFigures }>;
  /** Per position of the fixed assets, totals included. */
  assets: ReadonlyMap<string, AssetFigures>;
  transfers: Array<{ id: string; current: number; earlier: number }>;
  issues: ReportIssue[];
}

export const euroText = (cents: number): string =>
  `${(cents / 100).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;

/** Opening balance sheets have neither result nor comparison, B.9.2. */
export const isOpening = (r: EBilanzReport) =>
  r.kind === 'opening' || r.kind === 'liquidation_opening';

/** Adds leaves up to the topmost total of a role. */
export function addUp(
  tax: Taxonomy,
  leaves: ReadonlyMap<string, number>,
): Map<string, number> {
  const values = new Map<string, number>();
  for (const [leaf, amount] of leaves) {
    let id = leaf;
    let signed = amount;
    for (;;) {
      values.set(id, (values.get(id) ?? 0) + signed);
      const total = tax.positions.get(id)?.total;
      if (!total) break;
      signed *= total.weight;
      id = total.id;
    }
  }
  return values;
}

export function computeReport(report: EBilanzReport): ComputedReport {
  const tax = taxonomy(report.taxonomy);
  const issues: ReportIssue[] = [];
  const error = (code: string, message: string, positions?: string[]) =>
    issues.push({
      level: 'error',
      code,
      message,
      ...(positions ? { positions } : {}),
    });
  const opening = isOpening(report);
  const commercial = report.standard === 'commercial';

  const fractions = new Set<string>();
  const cents = (minor: number, id: string): number => {
    if (minor % 100 !== 0) fractions.add(id);
    return Math.round(minor / 100) || 0;
  };
  const usable = (id: string, roles: readonly Role[]): boolean => {
    const p = tax.positions.get(id);
    if (!p || !p.role || !roles.includes(p.role) || p.heading || !p.monetary) {
      error(
        'position_unknown',
        `Die Position „${id}“ gibt es in der Taxonomie ${tax.version} nicht.`,
        [id],
      );
      return false;
    }
    if (!allowed(p, report.form_group, report.income_format, !commercial)) {
      error(
        'position_not_allowed',
        `„${shortLabel(tax, id)}“ ist für diese Rechtsform oder diese Bilanz nicht zulässig.`,
        [id],
      );
      return false;
    }
    return true;
  };

  // -- leaves and accounts ---------------------------------------------------
  const leaves = new Map<string, number>();
  const details: AccountDetail[] = [];
  const add = (
    id: string,
    amount: number,
    accounts: ReadonlyArray<{ number: string; name: string; amount: number }>,
  ) => {
    leaves.set(id, (leaves.get(id) ?? 0) + amount);
    const debit = tax.positions.get(id)?.balance === 'debit';
    for (const a of accounts)
      details.push({
        position: id,
        number: /^\d+$/.test(a.number) && Number(a.number) ? a.number : '',
        name: a.name,
        amount: cents(debit ? a.amount : -a.amount, id) || 0,
      });
    if (!accounts.length)
      details.push({ position: id, number: '', name: '', amount });
  };
  const roles: Role[] = opening
    ? ['balanceSheet']
    : ['balanceSheet', 'incomeStatement', 'appropriationProfits'];
  for (const p of report.positions)
    if (usable(p.id, roles)) add(p.id, cents(p.amount, p.id), p.accounts);

  const income = addUp(
    tax,
    new Map([...leaves].filter(([id]) => id.startsWith('is.'))),
  ).get(RESULT);
  // An announced income statement needs at least one value, B.9.2.
  const result = income ?? 0;

  // -- capital of the owners -------------------------------------------------
  const owners = new Map(report.owners.map((o) => [o.number, o]));
  const capital: CapitalEntry[] = [...report.capital];
  if (report.form_group === 'corporation' && capital.length)
    error('capital_form', 'Kapitalkonten gibt es hier nicht.');
  if (report.form_group === 'sole_proprietor' && !opening && result !== 0)
    capital.push({
      owner: null,
      account_kind: null,
      movement: 'result_share',
      amount: result * 100,
      accounts: [],
    });
  const kinds = new Map<
    string,
    { owner: number; kind: string; figures: AssetFigures }
  >();
  const comparison = { opening: 0, adjustments: 0, contributions: 0 };
  let withdrawals = 0;
  let reserve6b = 0;
  let shares = 0;
  let transferred = 0;
  if (report.form_group !== 'corporation') {
    const share = (c: CapitalEntry) =>
      c.account_kind !== 'reserve' && c.account_kind !== 'uncalled';
    const total = new Map<number | null, number>();
    for (const c of capital.filter(share))
      total.set(c.owner, (total.get(c.owner) ?? 0) + c.amount);
    for (const c of capital) {
      const amount = cents(c.amount, EQUITY);
      if (c.movement === 'opening') comparison.opening += amount;
      if (c.movement === 'adjustment') comparison.adjustments += amount;
      if (c.movement === 'contribution') comparison.contributions += amount;
      if (c.movement === 'withdrawal') withdrawals -= amount;
      if (c.movement === 'reserve_6b') reserve6b += amount;
      if (c.movement === 'result_share') shares += amount;
      if (c.movement === 'transfer') transferred += amount;
      const book = (id: string) => {
        if (!usable(id, ['balanceSheet'])) return;
        const debit = tax.positions.get(id)!.balance === 'debit';
        add(id, (debit ? -amount : amount) || 0, c.accounts);
      };
      if (report.form_group === 'sole_proprietor') {
        const negative = (total.get(c.owner) ?? 0) < 0;
        const [suffix] = MOVEMENTS[c.movement];
        const part =
          c.movement !== 'transfer'
            ? suffix
            : negative
              ? 'reallocation'
              : 'adjustment';
        book(
          `${negative ? DEFICIT : `${EQUITY}.subscribed`}.privateAccountSP.${part}`,
        );
        continue;
      }
      const owner = c.owner === null ? undefined : owners.get(c.owner);
      if (!owner?.group || !c.account_kind) {
        error(
          'capital_owner',
          'Ein Kapitalkonto gehört zu keinem Gesellschafter.',
        );
        continue;
      }
      const side = UNLIMITED.has(owner.group) ? 'unlimited' : 'limited';
      if (c.account_kind === 'reserve')
        book(
          `${EQUITY}.reservesPartnership.${
            {
              opening: 'finalPrev',
              adjustment: 'capAdjust',
              reserve_6b: 'capAdjust',
              transfer: 'movements',
              contribution: 'changePresentYear',
              withdrawal: 'changePresentYear',
              result_share: 'changePresentYear',
            }[c.movement]
          }`,
        );
      else if (c.account_kind === 'uncalled')
        book(`${EQUITY}.subscribed.${side}LiablePartners.unpaidCap`);
      else
        book(
          `${
            (total.get(c.owner) ?? 0) < 0
              ? `${DEFICIT}.loss${side === 'unlimited' ? 'Unlimited' : 'Limited'}LiablePartnerS`
              : `${EQUITY}.subscribed.${side}LiablePartners`
          }.${MOVEMENTS[c.movement][0]}`,
        );
      const group = `${CAPITAL_KINDS}.${side}Partners`;
      for (const kind of [
        CAPITAL_KINDS,
        group,
        `${group}.${ACCOUNT_KINDS[c.account_kind]}`,
      ]) {
        const key = `${owner.number} ${kind}`;
        const row = kinds.get(key) ?? {
          owner: owner.number,
          kind,
          figures: Object.fromEntries(
            ['', ...Object.values(MOVEMENTS).map(([, t]) => `.${t}`)].map(
              (t) => [`${CAPITAL_TABLE}${t}`, 0],
            ),
          ),
        };
        kinds.set(key, row);
        row.figures[CAPITAL_TABLE] += amount;
        // Withdrawals are deducted, B.19.
        row.figures[`${CAPITAL_TABLE}.${MOVEMENTS[c.movement][1]}`] +=
          c.movement === 'withdrawal' ? -amount : amount;
      }
    }
    if (report.form_group === 'partnership') {
      if (!opening && shares !== result)
        error(
          'result_shares',
          `Die Ergebnisanteile ergeben ${euroText(shares)}, das Ergebnis ist ${euroText(result)}.`,
        );
      if (transferred !== 0)
        error(
          'capital_transfers',
          `Umbuchungen zwischen Kapitalkonten gehen nicht auf (${euroText(transferred)}).`,
        );
      const without = report.owners.filter(
        (o) => o.group && !kinds.has(`${o.number} ${CAPITAL_KINDS}`),
      );
      if (without.length)
        error(
          'capital_missing',
          `Die Kapitalkonten fehlen für: ${without.map(ownerName).join(', ')}.`,
        );
    }
  }

  // -- balance sheet and income statement ------------------------------------
  const values = addUp(tax, leaves);
  if (!values.has('bs.ass')) values.set('bs.ass', 0);
  if (!values.has('bs.eqLiab')) values.set('bs.eqLiab', 0);
  if (!opening && !values.has(RESULT)) values.set(RESULT, 0);

  // -- reconciliation, B.15 --------------------------------------------------
  const transfers = new Map<string, { current: number; earlier: number }>();
  if (report.transfers.length && !commercial)
    error(
      'transfers_standard',
      'Eine Überleitung gibt es nur zu einer Handelsbilanz.',
    );
  else if (report.transfers.length && report.form_group === 'partnership')
    error(
      'transfers_partnership',
      'Die Überleitung zur Steuerbilanz geht für Personengesellschaften noch nicht. Ein eigener steuerlicher Abschluss ist nötig.',
    );
  else if (report.transfers.length) {
    const current = new Map<string, number>();
    const earlier = new Map<string, number>();
    const put = (into: Map<string, number>, id: string, amount: number) =>
      amount !== 0 && into.set(id, (into.get(id) ?? 0) + amount);
    let equityNow = 0;
    let equityBefore = 0;
    let resultNow = 0;
    for (const t of report.transfers) {
      const p = tax.positions.get(t.id);
      if (!usable(t.id, ['balanceSheet', 'incomeStatement']) || !p) continue;
      const now = cents(t.current, t.id);
      const before = cents(t.earlier, t.id);
      put(current, t.id, now);
      if (p.role === 'balanceSheet') {
        const effect = p.balance === 'debit' ? 1 : -1;
        put(earlier, t.id, before);
        equityNow += effect * now;
        equityBefore += effect * before;
      } else resultNow += p.balance === 'credit' ? now : -now;
    }
    put(current, `${BALANCING}.transferDiffTaxAccounts`, equityNow);
    put(earlier, `${BALANCING}.finalPrev`, equityBefore);
    put(current, COLLECTIVE, equityNow - resultNow);
    // The authorities change position by position, so totals are named too.
    for (const [id, amount] of addUp(tax, current))
      transfers.set(id, { current: amount, earlier: 0 });
    for (const [id, amount] of addUp(tax, earlier))
      transfers.set(id, {
        current: transfers.get(id)?.current ?? 0,
        earlier: amount,
      });
  }
  const taxValues = new Map(values);
  for (const [id, t] of transfers)
    taxValues.set(id, (taxValues.get(id) ?? 0) + t.current + t.earlier);
  const taxResult = taxValues.get(RESULT) ?? 0;

  // -- comparison of the business assets, B.14.3.2.12 ------------------------
  if (!opening) {
    const end = (taxValues.get(EQUITY) ?? 0) - (taxValues.get(DEFICIT) ?? 0);
    const before = transfers.get(`${BALANCING}.finalPrev`)?.earlier ?? 0;
    if (report.form_group === 'corporation') {
      if (!report.equity || report.equity.opening === null)
        error(
          'opening_equity',
          'Das Eigenkapital am Anfang des Geschäftsjahres ist nicht bekannt.',
        );
      const e = report.equity;
      comparison.opening = cents(e?.opening ?? 0, EQUITY) + before;
      comparison.adjustments = cents(e?.adjustments ?? 0, EQUITY);
      comparison.contributions = cents(e?.contributions ?? 0, EQUITY);
      withdrawals = cents(e?.withdrawals ?? 0, EQUITY);
    } else comparison.opening += before;
    const change =
      end -
      comparison.opening -
      comparison.adjustments -
      comparison.contributions -
      reserve6b +
      withdrawals;
    const put = (id: string, amount: number, always = false) => {
      if (amount !== 0 || always) values.set(id, amount);
    };
    put(`${BVV}.assetsCurrentYear`, end, true);
    put(`${BVV}.assetsPreviousYear.assets`, comparison.opening, true);
    put(`${BVV}.assetsPreviousYear.capAdjustments`, comparison.adjustments);
    put(
      `${BVV}.assetsPreviousYear`,
      comparison.opening + comparison.adjustments,
      true,
    );
    put(`${BVV}.withdrawalDistrib`, withdrawals);
    put(`${BVV}.contribution`, comparison.contributions);
    put(`${BVV}.EStG6b`, reserve6b);
    put(BVV, change, true);
    if (change !== taxResult && report.equity?.opening !== null)
      error(
        'equity_comparison',
        `Die Entwicklung des Eigenkapitals ergibt ${euroText(change)}, das Ergebnis ist ${euroText(taxResult)}.`,
      );
  }

  // -- taxable income of the owners, B.14.3.2.6 to 9 -------------------------
  if (report.form_group === 'corporation' || opening) {
    if (report.tax_adjustments.length)
      error(
        'adjustments_form',
        'Eine steuerliche Gewinnermittlung gehört nicht in diese E-Bilanz.',
      );
  } else {
    const plus = new Map([['fpl.netIncome', taxResult]]);
    const joint = new Map<string, number>();
    for (const a of report.tax_adjustments) {
      if (!usable(a.id, INCOME_ROLES)) continue;
      const into = a.id.startsWith('fplgm.') ? joint : plus;
      into.set(a.id, (into.get(a.id) ?? 0) + cents(a.amount, a.id));
    }
    const own = addUp(tax, plus);
    for (const [id, amount] of own) values.set(id, amount);
    if (report.form_group === 'partnership') {
      joint.set('fplgm.net', own.get('fpl') ?? 0);
      for (const [id, amount] of addUp(tax, joint)) values.set(id, amount);
    }
    const nonzero = (id: string) => (values.get(id) ?? 0) !== 0;
    const COST = 'is.netIncome.regular.operatingTC.otherCost.limitedDeductible';
    if (
      (nonzero(`${COST}.gifts.nondeductible`) ||
        nonzero(`${COST}.entertainment.nonDeductible`)) &&
      !nonzero('fpl.additions.nonDeductableExpEStG4_5EStG4_7')
    )
      error(
        'adjustment_expenses',
        'Nicht abziehbare Bewirtung oder Geschenke müssen dem Gewinn wieder hinzugerechnet werden (§ 4 Abs. 5 EStG).',
        ['fpl.additions.nonDeductableExpEStG4_5EStG4_7'],
      );
    if (
      nonzero('is.netIncome.tax') &&
      ![
        'fpl.additions.tradeTaxEStG4_5b',
        'fpl.additions.minst',
        'fpl.additions.otherPersonalTax',
      ].some(nonzero)
    )
      error(
        'adjustment_trade_tax',
        'Die Gewerbesteuer muss dem Gewinn wieder hinzugerechnet werden (§ 4 Abs. 5b EStG).',
        ['fpl.additions.tradeTaxEStG4_5b'],
      );
  }

  // -- asset schedule, B.14.12 -----------------------------------------------
  const assets = assetFigures(report, tax, cents, usable);
  const book = commercial ? values : taxValues;
  const fixed = [...leaves.keys()].filter((id) =>
    id.startsWith(`${FIXED_ASSETS}.`),
  );
  if (assets.size) {
    for (const id of new Set([
      ...fixed,
      ...report.asset_schedule.map((r) => r.id),
    ])) {
      const shown = assets.get(id)?.all ?? 0;
      if (shown !== (book.get(id) ?? 0))
        error(
          'asset_schedule',
          `${shortLabel(tax, id)}: Der Anlagenspiegel ergibt ${euroText(shown)}, die Bilanz ${euroText(book.get(id) ?? 0)}.`,
          [id],
        );
    }
    const all = assets.get(FIXED_ASSETS);
    if (all && (all['gross.movements'] || all['accDepr.movements']))
      error(
        'asset_transfers',
        'Umbuchungen im Anlagenspiegel müssen zusammen 0,00 € ergeben.',
      );
    // A position written down to zero is named with zero in the balance sheet.
    for (const id of assets.keys())
      if (!values.has(id)) {
        values.set(id, 0);
        taxValues.set(id, 0);
        if (report.asset_schedule.some((r) => r.id === id))
          details.push({ position: id, number: '', name: '', amount: 0 });
      }
  } else if (fixed.some((id) => values.get(id)) && !opening)
    issues.push({
      level: 'warning',
      code: 'asset_schedule_missing',
      message: 'Es gibt Anlagevermögen, aber keinen Anlagenspiegel.',
    });

  // -- figures of the previous year, B.8.3 -----------------------------------
  let previous: Map<string, number> = new Map();
  if (report.previous_positions.length && !commercial)
    error(
      'previous_standard',
      'Vorjahreswerte gibt es nur in einer Handelsbilanz.',
    );
  else {
    const before = new Map<string, number>();
    for (const p of report.previous_positions)
      if (usable(p.id, ['balanceSheet', 'incomeStatement']))
        before.set(p.id, (before.get(p.id) ?? 0) + cents(p.amount, p.id));
    previous = addUp(tax, before);
  }

  if (fractions.size)
    error(
      'fraction_of_cent',
      'Diese Beträge enthalten Bruchteile von Cent und lassen sich nicht senden.',
      [...fractions],
    );

  return {
    taxonomy: tax,
    values,
    previous,
    tax_values: taxValues,
    details: oneWithoutAccount(details),
    capital: [...kinds.values()].sort(
      (a, b) => a.owner - b.owner || a.kind.length - b.kind.length,
    ),
    assets,
    transfers: [...transfers].map(([id, t]) => ({ id, ...t })),
    issues,
  };
}

const INCOME_ROLES: Role[] = [
  'determinationOfTaxableIncome',
  'determinationOfTaxableIncomeBusinessPartnership',
];

/** Only one entry per position may be without account, B.12.1. */
function oneWithoutAccount(details: AccountDetail[]): AccountDetail[] {
  const without = new Map<string, AccountDetail>();
  const result: AccountDetail[] = [];
  for (const d of details) {
    const known = d.number ? undefined : without.get(d.position);
    if (known) {
      known.amount += d.amount;
      continue;
    }
    const entry = { ...d };
    if (!d.number) without.set(d.position, entry);
    result.push(entry);
  }
  return result;
}

function assetFigures(
  report: EBilanzReport,
  tax: Taxonomy,
  cents: (minor: number, id: string) => number,
  usable: (id: string, roles: readonly Role[]) => boolean,
): Map<string, AssetFigures> {
  const rows = new Map<string, AssetFigures>();
  const field = (r: ReportAssetRow, key: Exclude<keyof ReportAssetRow, 'id'>) =>
    cents(r[key], r.id);
  for (const r of report.asset_schedule) {
    if (!usable(r.id, ['balanceSheet'])) continue;
    const cost =
      field(r, 'cost_start') +
      field(r, 'additions') -
      field(r, 'disposals') +
      field(r, 'transfers');
    const year =
      field(r, 'depreciation_year') +
      field(r, 'depreciation_extraordinary') +
      field(r, 'depreciation_special');
    const depreciation =
      field(r, 'depreciation_start') +
      year -
      field(r, 'depreciation_disposals') +
      field(r, 'depreciation_transfers');
    const figures: AssetFigures = {
      all: cost - depreciation + field(r, 'write_ups'),
      gross: cost,
      'grossCost.beginning': field(r, 'cost_start'),
      'gross.addition': field(r, 'additions'),
      'gross.release': field(r, 'disposals'),
      'gross.movements': field(r, 'transfers'),
      accDepr: depreciation,
      'accDepr.beginning': field(r, 'depreciation_start'),
      'accDepr.DeprPeriod': year,
      'accDepr.DeprPeriod.regular': field(r, 'depreciation_year'),
      'accDepr.DeprPeriod.extraordinary': field(
        r,
        'depreciation_extraordinary',
      ),
      'accDepr.DeprPeriod.impairment': field(r, 'depreciation_special'),
      'accDepr.release': field(r, 'depreciation_disposals'),
      'accDepr.movements': field(r, 'depreciation_transfers'),
      revaluation: field(r, 'write_ups'),
      all_Prev_period: field(r, 'cost_start') - field(r, 'depreciation_start'),
    };
    let at: OfficialPosition | undefined = tax.positions.get(r.id);
    while (at && at.id.startsWith(FIXED_ASSETS)) {
      const sum = rows.get(at.id) ?? {};
      for (const [key, amount] of Object.entries(figures))
        sum[key] = (sum[key] ?? 0) + amount;
      rows.set(at.id, sum);
      at = at.total ? tax.positions.get(at.total.id) : undefined;
    }
  }
  return rows;
}
