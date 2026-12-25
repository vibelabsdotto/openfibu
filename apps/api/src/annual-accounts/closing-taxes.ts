import { splitByWeights } from '../appropriations/split';
import { amountOf, partnerQuestionKey, type Answers } from './questions';
import { annualStatements, type AccountBalance } from './statements';
import {
  corporateTaxes,
  type EarlierResult,
  type TaxInputs,
  type TaxMissing,
  type TaxResult,
} from './taxes';
import { hasPartners, isCorporateTaxed, type ClosingTraits } from './traits';

/** Taxes of a closing by the properties of the company. The calculation stays
 * the one of `taxes.ts`; this decides which income it starts from and which
 * taxes the company itself owes. Amounts in minor units. */

/** Spheres of a charitable body, § 64 AO. */
export interface CharityFacts {
  /** Receipts with VAT of the taxable business, § 64 Abs. 3 AO. */
  business_income: number;
  /** Limit of § 64 Abs. 3 AO. */
  business_limit: number;
  /** Net movements of the business per account of the income statement. */
  business: AccountBalance[];
  /** Posted income, expenses and purchases without a sphere. */
  unassigned: number;
  /** Use of funds, § 55 Abs. 1 Nr. 5 AO, and reserves, § 62 AO. */
  funds: {
    /** Received and not used yet. */
    open: number;
    /** Of it beyond the two years allowed. */
    overdue: number;
    /** Income of the body up to 100,000 EUR: no time limit. */
    exempt: boolean;
    reserves: number;
    /** Free reserve above § 62 Abs. 1 Nr. 3 AO. */
    free_exceeded: number;
  };
  spheres: Array<{
    key: string;
    label: string;
    income: number;
    expense: number;
  }>;
}

export interface ShareOwner {
  id: string;
  name: string;
  role: string;
  share_parts: number | null;
  contribution: number;
  loss_participation: boolean;
  /** Left during the year: a part of its result, none at its end. */
  left?: true;
}

export interface PartnerIncome {
  id: string;
  name: string;
  role: string;
  /** Part of the profit after remunerations and special results. */
  share: number;
  /** § 15 Abs. 1 Satz 1 Nr. 2 EStG: booked on 6028. */
  remuneration: number;
  special: number;
  total: number;
  /** Part of the trade tax base amount, § 35 Abs. 2 EStG. */
  trade_base: number;
}

/** Earlier fiscal years of the same assessment, as their closings state them. */
export interface EarlierYears {
  from: string;
  to: string;
  /** The company was founded in one of them. */
  founding: boolean;
  result: EarlierResult;
  /** Differs from the income only where a part is taxed elsewhere. */
  trade_income: number;
  partner_income: PartnerIncome[];
  /** Equity of the opening balance sheet of a winding up. */
  opening_equity: number | null;
}

/** Above the limit the business of a charitable body is taxed. */
export const businessTaxed = (charity: CharityFacts | null): boolean =>
  charity !== null && charity.business_income > charity.business_limit;

const NO_CORPORATE = {
  corporate_loss_carryforward: 0,
  corporate_loss_carryback: 0,
  hidden_distributions: 0,
  corporate_donation_carryforward: 0,
  creditable_capital_yields_tax: 0,
  creditable_capital_yields_solidarity: 0,
};
const NO_TRADE = {
  trade_loss_carryforward: 0,
  trade_donation_carryforward: 0,
  electric_rent: 0,
  own_property_tax: 0,
};

/** Taxes on the income of the owners never belong into the accounts. */
const OWNER_TAXES = new Set([
  'corporate_tax',
  'solidarity',
  'capital_yields_tax',
]);

export function closingTaxes(
  traits: ClosingTraits,
  inputs: TaxInputs,
  facts: {
    answers: Answers;
    owners: readonly ShareOwner[];
    /** Expense on 6028. */
    remuneration: number;
    /** Membership fees, § 8 Abs. 5 KStG; credit is positive. */
    membership_fees: number;
    /** Result shares of the general partners of a KGaA. */
    general_partners: number;
    charity: CharityFacts | null;
    earlier?: EarlierYears | null;
  },
): TaxResult {
  const corporate = isCorporateTaxed(traits);
  if (traits.charitable) {
    if (!businessTaxed(facts.charity)) return untaxed(inputs);
    // Only the income of the business counts, § 64 Abs. 1 AO.
    return withMissing(
      corporateTaxes({
        ...inputs,
        statements: annualStatements(facts.charity!.business),
      }),
      facts.charity!.unassigned
        ? [
            {
              code: 'spheres_unassigned',
              message: 'Nicht jede Buchung ist einem Bereich zugeordnet.',
            },
          ]
        : [],
    );
  }
  const trade = traits.trade_tax !== 'no';
  const kgaa = traits.capital === 'share_capital_with_partners';
  const earlier = facts.earlier ?? null;
  const generalPartners =
    facts.general_partners +
    (kgaa && earlier ? earlier.trade_income - earlier.result.income : 0);
  if (earlier)
    inputs = {
      ...inputs,
      earlier: kgaa
        ? { ...earlier.result, income: earlier.trade_income }
        : earlier.result,
    };
  const extra: TaxInputs['balance_adjustments'] = [];
  const missing: TaxMissing[] = [];
  if (!corporate && hasPartners(traits)) {
    if (facts.remuneration)
      extra.push({
        label: 'Vergütungen an Mitunternehmer (§ 15 Abs. 1 Satz 1 Nr. 2 EStG)',
        amount: facts.remuneration,
      });
    for (const owner of facts.owners) {
      const special = amountOf(
        facts.answers,
        partnerQuestionKey('special_result', owner.id),
      );
      if (special)
        extra.push({
          label: `Sonder- und Ergänzungsbilanz ${owner.name}`,
          amount: special,
        });
    }
  }
  if (traits.capital === 'association' && facts.membership_fees)
    extra.push({
      label: 'Beiträge der Mitglieder (§ 8 Abs. 5 KStG)',
      amount: -facts.membership_fees,
    });
  const adjusted = (more: typeof extra): TaxInputs => ({
    ...inputs,
    ...(corporate ? {} : NO_CORPORATE),
    ...(trade ? {} : NO_TRADE),
    balance_adjustments: inputs.balance_adjustments && [
      ...inputs.balance_adjustments,
      ...more,
    ],
  });
  let result = corporateTaxes(
    extra.length || !corporate || !trade ? adjusted(extra) : inputs,
  );
  // § 10 Nr. 4 KStG halves it for corporations only.
  const board = corporate
    ? 0
    : (result.bridge.find((b) => b.key === 'supervisory_board')?.amount ?? 0);
  if (board) {
    extra.push({
      label: 'Vergütung des Beirats, voll abziehbar',
      amount: -board,
    });
    result = corporateTaxes(adjusted(extra));
  }
  if (traits.trade_tax === 'economic_only') {
    // § 2 Abs. 3 GewStG: only the economic business is a trade.
    const economic = amountOf(facts.answers, 'economic_result');
    if (economic === null)
      missing.push({
        code: 'trade_economic_result',
        message: 'Das Ergebnis des wirtschaftlichen Geschäftsbetriebs fehlt.',
      });
    const other = corporateTaxes(
      adjusted([
        ...extra,
        {
          label: 'Nicht im wirtschaftlichen Geschäftsbetrieb',
          amount:
            (economic ?? 0) +
            (earlier?.trade_income ?? 0) -
            result.corporate.income,
        },
      ]),
    );
    result = {
      ...result,
      trade: other.trade,
      to_book: { ...result.to_book, trade: other.to_book.trade },
    };
  }
  if (generalPartners) {
    // § 9 Abs. 1 Nr. 1 KStG, added back by § 8 Nr. 4 GewStG.
    const part = generalPartners;
    const reduced = corporateTaxes({
      ...inputs,
      balance_adjustments: inputs.balance_adjustments && [
        ...inputs.balance_adjustments,
        {
          label:
            'Gewinnanteil der persönlich haftenden Gesellschafter (§ 9 Abs. 1 Nr. 1 KStG)',
          amount: -part,
        },
      ],
    });
    result = {
      ...reduced,
      trade: result.trade,
      to_book: { ...reduced.to_book, trade: result.to_book.trade },
    };
  }
  if (!corporate) result = withoutCorporate(result);
  if (!trade) result = withoutTrade(result);
  return withMissing(result, missing);
}

const withMissing = (
  result: TaxResult,
  missing: readonly TaxMissing[],
): TaxResult =>
  missing.length
    ? { ...result, missing: [...result.missing, ...missing] }
    : result;

function withoutCorporate(result: TaxResult): TaxResult {
  const owner = result.bridge.filter(
    (s) => OWNER_TAXES.has(s.key) && s.accounts?.some((a) => a.amount !== 0),
  );
  return {
    ...result,
    bridge: result.bridge
      .filter(
        (s) =>
          s.amount !== 0 ||
          !(OWNER_TAXES.has(s.key) || s.key === 'hidden_distributions'),
      )
      .map((s) =>
        s.key === 'net_income'
          ? { ...s, basis: '§ 4 Abs. 1, § 5 Abs. 1 EStG' }
          : s.key === 'donations'
            ? { ...s, basis: '§ 10b EStG' }
            : s,
      ),
    corporate: {
      ...result.corporate,
      loss_carryforward: 0,
      allowance: 0,
      taxable_income: 0,
      rate: 0,
      tax: 0,
    },
    solidarity: { tax: 0 },
    to_book: { ...result.to_book, corporate: 0, solidarity: 0 },
    missing: [
      ...result.missing.filter(
        (m) =>
          !m.code.startsWith('corporate_') &&
          !m.code.startsWith('capital_yields_') &&
          m.code !== 'loss_share_unknown',
      ),
      ...(owner.length
        ? [
            {
              code: 'owner_tax_booked',
              message:
                'Einkommensteuer und Kapitalertragsteuer zahlen die Inhaber selbst. Bitte auf ihre Privatkonten umbuchen.',
              amount: owner.reduce((a, s) => a + s.amount, 0),
            },
          ]
        : []),
    ],
  };
}

const withoutTrade = (result: TaxResult): TaxResult => ({
  ...result,
  trade: {
    ...result.trade,
    add_backs: [],
    weighted_total: 0,
    add_back: 0,
    loss_of_year: 0,
    loss_used: 0,
    loss_carryforward: 0,
    allowance: 0,
    taxable_income: 0,
    base_amount: 0,
    rate: null,
    tax: 0,
  },
  to_book: { ...result.to_book, trade: 0 },
  missing: result.missing.filter((m) => !m.code.startsWith('trade_')),
  notes: [],
});

/** § 5 Abs. 1 Nr. 9 KStG, § 3 Nr. 6 GewStG: nothing is taxed. */
const untaxed = (inputs: TaxInputs): TaxResult => {
  const none = corporateTaxes({
    ...inputs,
    ...NO_CORPORATE,
    ...NO_TRADE,
    statements: annualStatements([]),
    balance_adjustments: [],
    confirmed_donations: 0,
  });
  return {
    ...none,
    bridge: [],
    trade: { ...none.trade, tax: 0 },
    to_book: { corporate: 0, solidarity: 0, trade: 0 },
    missing: [],
  };
};

const fullCents = (value: number) => Math.round(value / 100) * 100 || 0;

/** § 180 Abs. 1 Nr. 2 Buchst. a AO: the income of every partner. Remuneration
 * and special results go to the partner they belong to, the rest is split by
 * the agreed shares (§ 709 Abs. 3 BGB, § 120 HGB). */
export function partnerIncome(
  taxes: TaxResult,
  owners: readonly ShareOwner[],
  answers: Answers,
  earlier: EarlierYears | null = null,
  /** Booked shares of the result; given if the partners changed in the year. */
  agreed: ReadonlyMap<string, number> | null = null,
): PartnerIncome[] {
  if (!owners.length) return [];
  const part = (kind: 'special_result' | 'remuneration', id: string) =>
    amountOf(answers, partnerQuestionKey(kind, id)) ?? 0;
  const own = owners.map((o) => ({
    special: part('special_result', o.id),
    remuneration: part('remuneration', o.id),
  }));
  const pool = fullCents(
    taxes.corporate.income -
      (earlier?.result.income ?? 0) -
      own.reduce((a, o) => a + o.special + o.remuneration, 0),
  );
  const weights = shareWeights(owners);
  // Partners without a part in the loss leave it to the others.
  const bearing = owners.map((o, i) =>
    pool < 0 && !o.loss_participation ? 0 : weights[i],
  );
  const booked = owners.map((o) => agreed?.get(o.id) ?? 0);
  const shares = booked.reduce((a, b) => a + b, 0)
    ? inProportion(pool, booked)
    : splitByWeights(pool, bearing.some((w) => w > 0) ? bearing : weights).map(
        (s) => s.amount,
      );
  // § 35 Abs. 2 Satz 2 EStG: by the general key, without advance shares, and
  // only for partners at the end of the period (BFH 14.1.2016, IV R 5/14).
  const base = splitByWeights(fullCents(taxes.trade.base_amount), weights);
  // Who left in an earlier fiscal year of the same assessment keeps its part.
  const gone = (earlier?.partner_income ?? [])
    .filter((p) => !owners.some((o) => o.id === p.id))
    .map((p) => ({ ...p, trade_base: 0 }));
  const now = owners.map((o, i) => {
    const before = earlier?.partner_income.find((p) => p.id === o.id);
    return {
      id: o.id,
      name: o.name,
      role: o.role,
      share: shares[i] + (before?.share ?? 0),
      special: own[i].special + (before?.special ?? 0),
      remuneration: own[i].remuneration + (before?.remuneration ?? 0),
      total:
        shares[i] + own[i].special + own[i].remuneration + (before?.total ?? 0),
      trade_base: base[i].amount,
    };
  });
  return [...now, ...gone];
}

/** Splits full cents like the given amounts, which can have both signs. The
 * rounding goes to the largest one. */
function inProportion(total: number, amounts: readonly number[]): number[] {
  const sum = BigInt(amounts.reduce((a, b) => a + b, 0));
  const parts = amounts.map(
    (a) => Number((BigInt(total / 100) * BigInt(a)) / sum) * 100 || 0,
  );
  const largest = amounts.reduce(
    (at, a, i) => (Math.abs(a) > Math.abs(amounts[at]) ? i : at),
    0,
  );
  parts[largest] += total - parts.reduce((a, b) => a + b, 0);
  return parts;
}

/** Weights at the end of the year; who left before has none. */
export function shareWeights(all: readonly ShareOwner[]): number[] {
  const owners = all.filter((o) => !o.left);
  if (!owners.length) return all.map(() => 1);
  const weights = agreedWeights(owners);
  return all.map((o) => (o.left ? 0 : weights[owners.indexOf(o)]));
}

/** § 709 Abs. 3 BGB: agreed shares, then contributions, then equal parts. */
function agreedWeights(owners: readonly ShareOwner[]): number[] {
  if (
    owners.every((o) => o.share_parts !== null) &&
    owners.some((o) => o.share_parts! > 0)
  )
    return owners.map((o) => o.share_parts!);
  return owners.some((o) => o.contribution > 0)
    ? owners.map((o) => o.contribution)
    : owners.map(() => 1);
}
