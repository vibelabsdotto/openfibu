import {
  AMBIGUOUS_TAX_ACCOUNTS,
  ENTERTAINMENT,
  TAX_ACCOUNTS_VERSION,
  taxRole,
  tradeAddBack,
  type TaxRole,
  type TradeAddBack,
} from './tax-accounts';
import type { AccountShare, AnnualStatements } from './statements';

/** Corporate tax, solidarity surcharge and trade tax of a corporation. Pure
 * functions, amounts in minor units. A fact that is not known is reported in
 * `missing` and never replaced by zero. */
const FIRST_RULES = 'corporate-tax-2026-v1';
/** R 14.1 Satz 3 GewStR 2009 (GewStH 2024): the base amount is rounded down to
 * full euros. From 2026 on; earlier years and closings frozen before this rule
 * keep the figures they were signed with. */
const ROUNDED_TRADE_BASE = { from: 2026, version: 'corporate-tax-2026-v2' };

const EUR = 10_000;
const CENT = 100;

/** § 23 Abs. 1 KStG, per cent. */
export function corporateTaxRate(year: number): number {
  if (year <= 2027) return 15;
  return Math.max(10, 15 - (year - 2027));
}
/** § 4 SolzG, tenths of a per cent. */
const SOLIDARITY_PERMILLE = 55;
/** § 11 Abs. 2 GewStG, tenths of a per cent. */
const TRADE_BASE_PERMILLE = 35;
/** § 16 Abs. 4 GewStG: 280 per cent since 2027 (§ 36 Abs. 5b), 200 before. */
export const minimumTradeTaxRate = (year: number): number =>
  year >= 2027 ? 280 : 200;
/** § 8 Nr. 1 GewStG. */
const ADD_BACK_ALLOWANCE = 200_000 * EUR;
/** Base amount of the minimum taxation and most that is carried back, § 10d
 * EStG. */
const LOSS_BASE = 1_000_000 * EUR;
/** The share above the base amount is documented for these years only. */
const CORPORATE_LOSS_SHARE = { from: 2024, to: 2027, percent: 70 };
const TRADE_LOSS_PERCENT = 60;

export interface TaxAdjustment {
  label: string;
  /** Added to the result for tax purposes, negative if it is deducted. */
  amount: number;
  /** Position of the balance sheet that differs, for the reconciliation in
   * the E-Bilanz. */
  position?: string;
  /** Effect on the equity from the years before, minor units. */
  earlier?: number;
}

/** What the taxes and the trade tax form read from the accounts. A company
 * without a balance sheet fills it from its cash effects (cash-profit.ts). */
export interface TaxStatements {
  income: ReadonlyArray<
    Pick<
      AnnualStatements['income'][number],
      'key' | 'sign' | 'amount' | 'accounts'
    >
  >;
  totals: Pick<AnnualStatements['totals'], 'revenue'>;
  equity: Pick<AnnualStatements['equity'], 'net_income'>;
}

/** What earlier fiscal years of the same assessment already contributed. */
export interface EarlierResult {
  income: number;
  /** Trade tax: weighted amounts of § 8 Nr. 1 and the deduction of § 9 Nr. 1
   * GewStG. */
  weighted: number;
  property: number;
  confirmed_donations: number;
  /** Revenue and wages for the limit of the donations. */
  turnover: number;
  /** Tax that is booked or withheld there. */
  settled: { corporate: number; solidarity: number; trade: number };
}

/** Trade tax of one calendar year of a winding up, § 16 GewStDV. */
export interface TradeTaxYear {
  year: number;
  months: number;
  income: number;
  loss_used: number;
  taxable_income: number;
  base_amount: number;
  tax: number | null;
}

export interface TaxInputs {
  /** Year in which the fiscal year ends. */
  year: number;
  /** Rules a frozen closing of this year was computed with, if there is one. */
  frozen_rules?: string | null;
  /** First fiscal year: no loss from before, no year to carry back to. */
  founding_year: boolean;
  statements: TaxStatements;
  /** Municipal rate in per cent, § 16 GewStG. */
  trade_tax_rate: number | null;
  /** § 24 KStG and § 11 Abs. 1 GewStG, from the legal form catalogue, in
   * minor units. */
  corporate_tax_allowance: number;
  trade_tax_allowance: number;
  /** Losses at the end of the previous year from the assessment notices. */
  corporate_loss_carryforward: number | null;
  trade_loss_carryforward: number | null;
  /** Part of this year's loss carried back; null: not decided. */
  corporate_loss_carryback: number | null;
  /** § 8 Abs. 3 Satz 2 KStG; null: question not answered. */
  hidden_distributions: number | null;
  /** Commercial to tax balance sheet; null: not checked. */
  balance_adjustments: TaxAdjustment[] | null;
  /** Share of the donations with a confirmation; null: not checked. */
  confirmed_donations: number | null;
  corporate_donation_carryforward: number | null;
  trade_donation_carryforward: number | null;
  /** Creditable tax with a certificate from the bank. */
  creditable_capital_yields_tax: number | null;
  creditable_capital_yields_solidarity: number | null;
  /** Account 6845 and similar: true if not deductible. */
  ambiguous_accounts: Readonly<Record<string, 'deductible' | 'not_deductible'>>;
  /** Rent for electric vehicles and bicycles, only half counts. */
  electric_rent: number | null;
  /** Real estate tax on own property, § 9 Nr. 1 GewStG. */
  own_property_tax: number | null;
  /** Bodies taxed per kind of income: interest, rent and other income. They
   * belong to the corporate tax only, § 2 Abs. 3 GewStG. */
  other_income?: readonly TaxStep[];
  /** Only when several fiscal years are taxed together. */
  earlier?: EarlierResult | null;
  /** Winding up only: the income is spread over the calendar years. */
  trade_months?: ReadonlyArray<{ year: number; months: number }>;
}

export interface TaxMissing {
  code: string;
  message: string;
  amount?: number;
}

export interface TaxStep {
  key: string;
  label: string;
  amount: number;
  basis: string;
  accounts?: AccountShare[];
}

export interface TaxResult {
  rules_version: string;
  accounts_version: string;
  /** Result of the income statement up to the taxable income. */
  bridge: TaxStep[];
  corporate: {
    income: number;
    deductible_donations: number;
    donation_carryforward: number;
    income_after_donations: number;
    loss_of_year: number;
    loss_used: number;
    loss_carryforward: number | null;
    /** § 24 KStG. */
    allowance: number;
    taxable_income: number;
    rate: number;
    tax: number;
  };
  solidarity: { tax: number };
  trade: {
    income: number;
    add_backs: Array<{
      kind: TradeAddBack | 'electric_rent';
      amount: number;
      weighted: number;
      accounts: AccountShare[];
    }>;
    weighted_total: number;
    add_back: number;
    property_deduction: number;
    deductible_donations: number;
    donation_carryforward: number;
    income_before_loss: number;
    loss_of_year: number;
    loss_used: number;
    loss_carryforward: number | null;
    /** § 11 Abs. 1 Satz 3 GewStG. */
    allowance: number;
    /** Rounded down to full 100 EUR, less the allowance. */
    taxable_income: number;
    base_amount: number;
    rate: number | null;
    tax: number | null;
    /** Only in a winding up over more than one calendar year. */
    years?: TradeTaxYear[];
  };
  /** Tax of the year against what is booked; positive: still to be booked. */
  to_book: {
    corporate: number;
    solidarity: number;
    trade: number | null;
  };
  /** Facts without which the result is not final. */
  missing: TaxMissing[];
  notes: string[];
}

const floorTo = (value: number, unit: number) =>
  Math.floor(value / unit) * unit;

/** Exact share of an amount in minor units, without floating point. */
const share = (value: number, numerator: number, denominator: number) => {
  const product = BigInt(value) * BigInt(numerator);
  const d = BigInt(denominator);
  const quotient = product / d;
  return Number(product < 0n && product % d !== 0n ? quotient - 1n : quotient);
};

const WEIGHTS: Record<TradeAddBack | 'electric_rent', [number, number]> = {
  interest: [1, 1],
  annuity: [1, 1],
  silent_partner: [1, 1],
  movable_rent: [1, 5],
  electric_rent: [1, 10],
  immovable_rent: [1, 2],
  licence: [1, 4],
};

export const ADD_BACK_LABELS: Record<TradeAddBack | 'electric_rent', string> = {
  interest: 'Zinsen und andere Entgelte für Schulden',
  annuity: 'Renten und dauernde Lasten',
  silent_partner: 'Gewinnanteile stiller Gesellschafter',
  movable_rent: 'Miete und Leasing für bewegliche Sachen',
  electric_rent: 'Miete und Leasing für Elektrofahrzeuge und Fahrräder',
  immovable_rent: 'Miete und Pacht für Räume und Grundstücke',
  licence: 'Befristete Rechte und Lizenzen',
};

/** Loss deduction with minimum taxation: base amount in full, a share above. */
export function lossDeduction(
  income: number,
  carryforward: number,
  percent: number | null,
): { used: number; undocumented: boolean } {
  if (income <= 0 || carryforward <= 0) return { used: 0, undocumented: false };
  const above = Math.max(0, income - LOSS_BASE);
  if (above > 0 && carryforward > LOSS_BASE && percent === null)
    return { used: LOSS_BASE, undocumented: true };
  const limit = Math.min(income, LOSS_BASE) + share(above, percent ?? 0, 100);
  return { used: Math.min(carryforward, limit), undocumented: false };
}

export function corporateTaxes(input: TaxInputs): TaxResult {
  const missing: TaxMissing[] = [];
  const notes: string[] = [];
  const { statements } = input;
  const known = (
    value: number | null,
    code: string,
    message: string,
    amount?: number,
  ): number => {
    if (value !== null) return value;
    missing.push({ code, message, ...(amount ? { amount } : {}) });
    return 0;
  };

  // Booked expenses per role. Income lines carry positive income, so expense
  // is the value with the sign of an expense.
  const byRole = new Map<TaxRole, AccountShare[]>();
  const byAddBack = new Map<TradeAddBack, AccountShare[]>();
  const expenseOf = new Map<string, AccountShare>();
  for (const line of statements.income)
    for (const account of line.accounts) {
      const expense = { ...account, amount: -line.sign * account.amount };
      expenseOf.set(account.number, expense);
      const role = taxRole(account.number);
      if (role) byRole.set(role, [...(byRole.get(role) ?? []), expense]);
      const addBack = tradeAddBack(account.number);
      if (addBack)
        byAddBack.set(addBack, [...(byAddBack.get(addBack) ?? []), expense]);
    }
  const accounts = (...roles: TaxRole[]) =>
    roles.flatMap((role) => byRole.get(role) ?? []);
  const total = (list: readonly AccountShare[]) =>
    list.reduce((a, b) => a + b.amount, 0);

  for (const [number, message] of AMBIGUOUS_TAX_ACCOUNTS) {
    const account = expenseOf.get(number);
    if (!account || account.amount === 0) continue;
    const decision = input.ambiguous_accounts[number];
    if (decision === 'not_deductible')
      byRole.set('limited', [...(byRole.get('limited') ?? []), account]);
    else if (decision !== 'deductible')
      missing.push({
        code: `account_${number}_decision`,
        message,
        amount: account.amount,
      });
  }

  // § 4 Abs. 5 Nr. 2 EStG: 30 per cent of the entertainment is not deductible.
  const meals = expenseOf.get(ENTERTAINMENT.deductible)?.amount ?? 0;
  const mealsRest = expenseOf.get(ENTERTAINMENT.rest)?.amount ?? 0;
  const expectedRest = share(meals + mealsRest, 30, 100);
  if (Math.abs(expectedRest - mealsRest) >= CENT)
    missing.push({
      code: 'entertainment_split',
      message:
        'Von der Bewirtung müssen 30 Prozent auf Konto 6644 stehen. Bitte umbuchen.',
      amount: expectedRest - mealsRest,
    });
  const foreign = total(accounts('foreign_tax'));
  if (foreign !== 0)
    missing.push({
      code: 'foreign_tax_unsupported',
      message:
        'Ausländische Steuern: Anrechnung oder Abzug wird noch nicht berechnet.',
      amount: foreign,
    });
  const participation = total(accounts('participation'));
  if (participation !== 0)
    missing.push({
      code: 'participation_unsupported',
      message:
        'Erträge oder Aufwendungen aus Beteiligungen (§ 8b KStG) werden noch nicht berechnet.',
      amount: participation,
    });

  // From the result to the income (Anlage GK).
  const bridge: TaxStep[] = [];
  const step = (
    key: string,
    label: string,
    amount: number,
    basis: string,
    list?: AccountShare[],
  ) => {
    bridge.push({
      key,
      label,
      amount: amount || 0,
      basis,
      ...(list ? { accounts: list } : {}),
    });
    return amount;
  };
  const roleStep = (
    key: string,
    label: string,
    basis: string,
    ...roles: TaxRole[]
  ) => {
    const list = accounts(...roles);
    return step(key, label, total(list), basis, list);
  };
  const adjustments = input.balance_adjustments;
  if (adjustments === null)
    missing.push({
      code: 'balance_adjustments',
      message:
        'Gibt es Abweichungen zwischen Handelsbilanz und Steuerbilanz? Bitte bestätigen oder eintragen.',
    });
  const donations = accounts('donation', 'donation_not_deductible');
  let income =
    step(
      'net_income',
      'Jahresüberschuss/Jahresfehlbetrag',
      statements.equity.net_income,
      '§ 8 Abs. 1 KStG',
    ) +
    roleStep(
      'corporate_tax',
      'Körperschaftsteuer',
      '§ 10 Nr. 2 KStG',
      'corporate_tax',
      'corporate_tax_previous',
    ) +
    roleStep(
      'solidarity',
      'Solidaritätszuschlag',
      '§ 10 Nr. 2 KStG',
      'solidarity',
      'solidarity_previous',
      'capital_yields_solidarity',
    ) +
    roleStep(
      'capital_yields_tax',
      'Kapitalertragsteuer',
      '§ 10 Nr. 2 KStG',
      'capital_yields_tax',
    ) +
    roleStep(
      'trade_tax',
      'Gewerbesteuer',
      '§ 4 Abs. 5b EStG',
      'trade_tax',
      'trade_tax_previous',
    ) +
    roleStep(
      'tax_penalty',
      'Nicht abziehbare Nebenleistungen zu Steuern',
      '§ 10 Nr. 2 KStG, § 4 Abs. 5b EStG',
      'tax_penalty',
    ) +
    roleStep(
      'limited',
      'Nicht abziehbare Betriebsausgaben',
      '§ 4 Abs. 5 EStG, § 10 Nr. 3 KStG',
      'limited',
    ) +
    roleStep(
      'supervisory_board',
      'Hälfte der Aufsichtsratsvergütung',
      '§ 10 Nr. 4 KStG',
      'supervisory_board',
    ) +
    step(
      'donations',
      'Alle Spenden',
      total(donations),
      '§ 9 Abs. 1 Nr. 2 KStG',
      donations,
    ) +
    step(
      'hidden_distributions',
      'Verdeckte Gewinnausschüttungen',
      known(
        input.hidden_distributions,
        'hidden_distributions',
        'Gab es Vorteile für Gesellschafter, die ein Fremder nicht bekommen hätte?',
      ),
      '§ 8 Abs. 3 Satz 2 KStG',
    );
  for (const [i, a] of (adjustments ?? []).entries())
    income += step(`adjustment_${i + 1}`, a.label, a.amount, '§ 5 EStG');
  const earlier = input.earlier ?? null;
  if (earlier)
    income += step(
      'earlier_years',
      'Einkünfte der früheren Geschäftsjahre im selben Zeitraum',
      earlier.income,
      '§ 7 Abs. 4 Satz 2, § 11 KStG',
    );
  const business = income;
  for (const o of input.other_income ?? [])
    income += step(o.key, o.label, o.amount, o.basis, o.accounts);
  step('income', 'Summe der Einkünfte', income, '');

  // Donations: 20 per cent of the income or 0.4 per cent of revenue and wages.
  const booked = total(accounts('donation'));
  const confirmed =
    (earlier?.confirmed_donations ?? 0) +
    (booked === 0
      ? 0
      : known(
          input.confirmed_donations,
          'donation_receipts',
          'Liegen für alle Spenden Bestätigungen vor?',
          booked,
        ));
  const wages = statements.income.find((l) => l.key === '6a')?.amount ?? 0;
  const turnoverLimit = share(
    statements.totals.revenue + wages + (earlier?.turnover ?? 0),
    4,
    1000,
  );
  const donationLimit = (base: number) =>
    base <= 0 ? 0 : Math.max(share(base, 20, 100), turnoverLimit, 0);
  if (confirmed > 0 && income <= 0)
    missing.push({
      code: 'donation_in_loss_year',
      message:
        'Spenden in einem Jahr ohne positives Einkommen: Abzug und Vortrag bitte klären.',
      amount: confirmed,
    });
  const carry = (value: number | null, code: string, message: string) =>
    input.founding_year ? 0 : known(value, code, message);

  const corporateDonations =
    confirmed +
    carry(
      input.corporate_donation_carryforward,
      'corporate_donation_carryforward',
      'Spendenvortrag Körperschaftsteuer am Ende des Vorjahres fehlt.',
    );
  const usedDonations = Math.min(
    corporateDonations,
    donationLimit(income),
    Math.max(0, income),
  );
  const afterDonations = income - usedDonations;
  const corporateLoss = Math.max(0, -afterDonations);
  const corporateCarry = carry(
    input.corporate_loss_carryforward,
    'corporate_loss_carryforward',
    'Verlustvortrag Körperschaftsteuer am Ende des Vorjahres fehlt (letzter Bescheid).',
  );
  const corporateShare =
    input.year >= CORPORATE_LOSS_SHARE.from &&
    input.year <= CORPORATE_LOSS_SHARE.to
      ? CORPORATE_LOSS_SHARE.percent
      : null;
  const corporateUse = lossDeduction(
    afterDonations,
    corporateCarry,
    corporateShare,
  );
  if (corporateUse.undocumented)
    missing.push({
      code: 'loss_share_unknown',
      message:
        'Für dieses Jahr ist der Verlustabzug über 1 Mio. € noch nicht hinterlegt.',
    });
  const requested =
    corporateLoss === 0 || input.founding_year
      ? 0
      : known(
          input.corporate_loss_carryback,
          'corporate_loss_carryback',
          'Soll der Verlust ins Vorjahr zurückgetragen werden?',
          corporateLoss,
        );
  const carryback = Math.min(Math.max(0, requested), corporateLoss, LOSS_BASE);
  // The loss changes with every booking, the answer does not.
  if (carryback !== requested)
    missing.push({
      code: 'corporate_loss_carryback',
      message:
        'Der angegebene Rücktrag passt nicht zum Verlust. Möglich ist höchstens der Verlust des Jahres, bis 1 Mio. €.',
      amount: Math.min(corporateLoss, LOSS_BASE),
    });
  const beforeAllowance = Math.max(0, afterDonations - corporateUse.used);
  // § 24 KStG: at most the income itself.
  const corporateAllowance = Math.min(
    beforeAllowance,
    input.corporate_tax_allowance,
  );
  const taxable = beforeAllowance - corporateAllowance;
  const rate = corporateTaxRate(input.year);
  // § 31 Abs. 1 Satz 2 KStG: full euros in favour of the taxpayer.
  const corporateTax = floorTo(share(taxable, rate, 100), EUR);
  const creditTax = accounts('capital_yields_tax');
  const creditSoli = accounts('capital_yields_solidarity');
  const credit = (list: AccountShare[], value: number | null, code: string) => {
    if (total(list) === 0) return 0;
    return known(
      value,
      code,
      'Steuerbescheinigung der Bank für die einbehaltene Steuer fehlt.',
      total(list),
    );
  };
  const creditableTax = credit(
    creditTax,
    input.creditable_capital_yields_tax,
    'capital_yields_certificate',
  );
  const creditableSoli = credit(
    creditSoli,
    input.creditable_capital_yields_solidarity,
    'capital_yields_solidarity_certificate',
  );
  // § 4 Satz 3 SolzG: fractions of a cent are dropped.
  const solidarity = floorTo(
    share(corporateTax, SOLIDARITY_PERMILLE, 1000),
    CENT,
  );

  // Trade tax starts with the income before donations and loss deduction.
  const addBacks: TaxResult['trade']['add_backs'] = [];
  const addBack = (
    kind: TradeAddBack | 'electric_rent',
    amount: number,
    list: AccountShare[],
  ) => {
    if (amount === 0) return;
    const [n, d] = WEIGHTS[kind];
    addBacks.push({
      kind,
      amount,
      weighted: share(amount, n, d),
      accounts: list,
    });
  };
  const movable = byAddBack.get('movable_rent') ?? [];
  const electric = Math.min(input.electric_rent ?? 0, total(movable));
  for (const kind of Object.keys(WEIGHTS) as Array<
    TradeAddBack | 'electric_rent'
  >) {
    if (kind === 'electric_rent') addBack(kind, electric, []);
    else {
      const list = byAddBack.get(kind) ?? [];
      addBack(
        kind,
        total(list) - (kind === 'movable_rent' ? electric : 0),
        list,
      );
    }
  }
  const weighted = addBacks.reduce(
    (a, b) => a + b.weighted,
    earlier?.weighted ?? 0,
  );
  const added = share(Math.max(0, weighted - ADD_BACK_ALLOWANCE), 1, 4);
  const propertyTax = expenseOf.get('7680')?.amount ?? 0;
  const property =
    (earlier?.property ?? 0) +
    (propertyTax === 0
      ? 0
      : known(
          input.own_property_tax,
          'own_property_tax',
          'Welcher Teil der Grundsteuer betrifft eigene Grundstücke der Gesellschaft?',
          propertyTax,
        ));
  const tradeDonations =
    confirmed +
    carry(
      input.trade_donation_carryforward,
      'trade_donation_carryforward',
      'Spendenvortrag Gewerbesteuer am Ende des Vorjahres fehlt.',
    );
  const beforeDonations = business + added - property;
  const usedTradeDonations = Math.min(
    tradeDonations,
    donationLimit(business),
    Math.max(0, beforeDonations),
  );
  const tradeIncome = beforeDonations - usedTradeDonations;
  const tradeLoss = Math.max(0, -tradeIncome);
  const tradeCarry = carry(
    input.trade_loss_carryforward,
    'trade_loss_carryforward',
    'Verlustvortrag Gewerbesteuer am Ende des Vorjahres fehlt (letzter Bescheid).',
  );
  const tradeRate = input.trade_tax_rate;
  if (tradeRate === null)
    missing.push({
      code: 'trade_tax_rate',
      message: 'Der Hebesatz der Gemeinde fehlt.',
    });
  else if (tradeRate < minimumTradeTaxRate(input.year))
    missing.push({
      code: 'trade_tax_rate_too_low',
      message: `Der Hebesatz beträgt für ${input.year} mindestens ${minimumTradeTaxRate(input.year)} Prozent.`,
    });
  const fullEuros =
    input.year >= ROUNDED_TRADE_BASE.from && input.frozen_rules !== FIRST_RULES;
  /** § 10a, § 11 GewStG for one calendar year. */
  const tradeYear = (amount: number, carried: number) => {
    const { used } = lossDeduction(amount, carried, TRADE_LOSS_PERCENT);
    const rounded = floorTo(Math.max(0, amount - used), 100 * EUR);
    // § 11 Abs. 1 Satz 3 GewStG: rounding first, then the allowance.
    const allowance = Math.min(rounded, input.trade_tax_allowance);
    const exact = share(rounded - allowance, TRADE_BASE_PERMILLE, 1000);
    const base = fullEuros ? floorTo(exact, EUR) : exact;
    return {
      used,
      allowance,
      taxable: rounded - allowance,
      base,
      tax:
        tradeRate === null
          ? null
          : floorTo(share(base, Math.round(tradeRate * 100), 10_000), CENT),
    };
  };
  const months = input.trade_months ?? [];
  const tradeYears: TradeTaxYear[] = [];
  const spread = { used: 0, allowance: 0, taxable: 0, base: 0, tax: 0 };
  if (months.length > 1) {
    const all = months.reduce((a, m) => a + m.months, 0);
    let rest = tradeIncome;
    let carried = tradeCarry;
    months.forEach((m, i) => {
      const part =
        i === months.length - 1
          ? rest
          : floorTo(share(tradeIncome, m.months, all), CENT);
      rest -= part;
      const y = tradeYear(part, carried);
      carried += Math.max(0, -part) - y.used;
      spread.used += y.used;
      spread.allowance += y.allowance;
      spread.taxable += y.taxable;
      spread.base += y.base;
      spread.tax += y.tax ?? 0;
      tradeYears.push({
        ...m,
        income: part,
        loss_used: y.used,
        taxable_income: y.taxable,
        base_amount: y.base,
        tax: y.tax,
      });
    });
  }
  const tradeUse = tradeYears.length
    ? { ...spread, tax: tradeRate === null ? null : spread.tax }
    : tradeYear(tradeIncome, tradeCarry);
  const { base, tax: tradeTax } = tradeUse;
  if (base % EUR !== 0)
    notes.push(
      'Der Messbetrag ist nicht gerundet. Das Finanzamt kann um weniger als 1 € abweichen.',
    );

  const bookedTax = (...roles: TaxRole[]) => total(accounts(...roles));
  return {
    rules_version: fullEuros ? ROUNDED_TRADE_BASE.version : FIRST_RULES,
    accounts_version: TAX_ACCOUNTS_VERSION,
    bridge,
    corporate: {
      income,
      deductible_donations: usedDonations,
      donation_carryforward: corporateDonations - usedDonations,
      income_after_donations: afterDonations,
      loss_of_year: corporateLoss,
      loss_used: corporateUse.used,
      loss_carryforward:
        !input.founding_year && input.corporate_loss_carryforward === null
          ? null
          : corporateCarry - corporateUse.used + corporateLoss - carryback,
      allowance: corporateAllowance,
      taxable_income: taxable,
      rate,
      tax: corporateTax,
    },
    solidarity: { tax: solidarity },
    trade: {
      income: business,
      add_backs: addBacks,
      weighted_total: weighted,
      add_back: added,
      property_deduction: property,
      deductible_donations: usedTradeDonations,
      donation_carryforward: tradeDonations - usedTradeDonations,
      income_before_loss: tradeIncome,
      loss_of_year: tradeLoss,
      loss_used: tradeUse.used,
      loss_carryforward:
        !input.founding_year && input.trade_loss_carryforward === null
          ? null
          : tradeCarry - tradeUse.used + tradeLoss,
      allowance: tradeUse.allowance,
      taxable_income: tradeUse.taxable,
      base_amount: base,
      rate: tradeRate,
      tax: tradeTax,
      ...(tradeYears.length ? { years: tradeYears } : {}),
    },
    to_book: {
      // Withheld tax is part of the corporate tax only if it can be credited.
      corporate:
        corporateTax -
        creditableTax -
        bookedTax('corporate_tax') -
        (earlier?.settled.corporate ?? 0),
      solidarity:
        solidarity -
        creditableSoli -
        bookedTax('solidarity') -
        (earlier?.settled.solidarity ?? 0),
      trade:
        tradeTax === null
          ? null
          : tradeTax - bookedTax('trade_tax') - (earlier?.settled.trade ?? 0),
    },
    missing,
    notes,
  };
}
