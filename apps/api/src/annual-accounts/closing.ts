import type { AssetFacts, AssetScheduleRow } from './asset-schedule';
import { assetSchedule } from './asset-schedule';
import {
  annualEBilanz,
  openingEBilanz,
  type EBilanzCompany,
  type EBilanzFiles,
  type EBilanzPerson,
} from './ebilanz';
import {
  corporateTaxForm,
  registerForm,
  tradeTaxForm,
  vatForm,
  type FormCompany,
  type FormPartner,
  type FormSet,
  type VatYear,
} from './forms';
import { buildPackages, type SubmissionPackage } from './packages';
import {
  bookingProposals,
  type BookedEntry,
  type BookingProposal,
  type Deferral,
} from './proposals';
import {
  amountOf,
  answered,
  detailKey,
  questionsFor,
  textOf,
  yesNo,
  type Answers,
  type Question,
  type QuestionContext,
} from './questions';
import {
  annualStatements,
  legalReserveRequired,
  sizeAtDate,
  sizeClass,
  type AccountBalance,
  type AnnualStatements,
  type SizeClass,
} from './statements';
import { AMBIGUOUS_TAX_ACCOUNTS } from './tax-accounts';
import {
  corporateTaxes,
  type TaxAdjustment,
  type TaxMissing,
  type TaxResult,
} from './taxes';
import { TAXONOMY_YEARS } from './taxonomy';
import { buildWorkList, type StoredItem, type WorkItem } from './worklist';

/** One fiscal year of a corporation from booked balances to the packages for
 * tax office and register. Pure: the same facts always give the same result,
 * so a frozen version can be compared with the books. */
export const ANNUAL_CLOSING_VERSION = 'annual-closing-v1';

const EUR = 10_000;

export interface ClosingPeriod {
  year: number;
  from: string;
  to: string;
  short: boolean;
  founding_year: boolean;
}

export interface Resolution {
  /** Balance sheet drawn up and signed, § 245 HGB. */
  prepared_on: string | null;
  /** Adopted by the shareholders, § 42a Abs. 2 GmbHG. */
  adopted_on: string | null;
  place: string;
  /** Use of the balance sheet profit, minor units. The rest is carried
   * forward. */
  other_reserves: number;
  distribution: number;
}

export interface ClosingCompany extends FormCompany {
  phone: string;
  email: string;
  legal_form_key: string;
  /** Persons who sign, in the order of the profile. */
  managers: string[];
  management_label: string;
  shareholder_label: string;
  assembly: string | null;
}

export interface DeadlineMonths {
  preparation: number | null;
  adoption: number | null;
  publication: number | null;
  basis: string;
}

export interface ClosingFacts {
  period: ClosingPeriod;
  previous_period: { from: string; to: string } | null;
  company: ClosingCompany;
  company_issues: TaxMissing[];
  partners: FormPartner[];
  share_capital: number | null;
  trade_tax_rate: number | null;
  allowances: { corporate: number; trade: number };
  /** Legal reserve of the entrepreneurial company, § 5a GmbHG. */
  has_quarter_reserve: boolean;
  /** Rules per size: [others, small]. */
  deadlines: { regular: DeadlineMonths; small: DeadlineMonths };
  stored_size: SizeClass | null;
  tax_advisor: boolean;
  balances: AccountBalance[];
  previous_balances: AccountBalance[] | null;
  opening_day: Array<{ number: string; name: string; balance: number }> | null;
  chart: string[];
  assets: AssetFacts[];
  asset_issues: string[];
  assets_pending: Array<{ id: string; name: string; years: number[] }>;
  drafts: number;
  source_issues: Array<{ message: string; count: number }>;
  foreign_currency: number;
  vat_status: 'regular' | 'small_business' | 'exempt';
  vat_method: 'soll' | 'ist';
  vat_special_prepayment: boolean;
  vat: Omit<VatYear, 'advance'> | null;
  /** Sum of the recorded advance returns. */
  vat_filed: number;
  vat_issues: TaxMissing[];
  booked: Array<BookedEntry & { document_number: string }>;
  locked_periods: string[];
  answers: Answers;
  adjustments: TaxAdjustment[] | null;
  account_positions: Record<string, string>;
  deferrals: Deferral[] | null;
  previous_deferrals: Deferral[];
  resolution: Resolution | null;
  items: StoredItem[];
  /** Totals of the last archived closing of the previous year. */
  previous_closing: { assets: number; equity: number } | null;
  /** Packages of this year that were already handed in. */
  submitted: string[];
}

export interface EvaluatedQuestion extends Omit<Question, 'when'> {
  answered: boolean;
}

export interface AnnualClosing {
  version: string;
  period: ClosingPeriod;
  previous_period: { from: string; to: string } | null;
  company: ClosingCompany;
  partners: FormPartner[];
  statements: AnnualStatements;
  previous_statements: AnnualStatements | null;
  /** Opening balance sheet, § 242 Abs. 1 HGB. Only in the founding year. */
  opening_statements: AnnualStatements | null;
  size: { class: SizeClass; employees: number } | null;
  notes: string[];
  asset_schedule: { rows: AssetScheduleRow[]; total: AssetScheduleRow };
  taxes: TaxResult;
  reserve: { required: number; booked: number } | null;
  resolution: Resolution | null;
  /** Balance sheet profit less everything the resolution uses. */
  carried_forward: number;
  questions: EvaluatedQuestion[];
  answers: Answers;
  adjustments: TaxAdjustment[] | null;
  account_positions: Record<string, string>;
  deferrals: Deferral[] | null;
  items: WorkItem[];
  proposals: BookingProposal[];
  forms: FormSet[];
  ebilanz: EBilanzFiles;
  opening_ebilanz: EBilanzFiles | null;
  packages: SubmissionPackage[];
  /** Every point of the accounts themselves is settled. */
  accounts_ready: boolean;
  /** Every package that is needed can be handed in. */
  submission_ready: boolean;
}

const splitStreet = (street: string): [string, string] => {
  const match =
    /^(.*\S)\s+(\d+\s*[a-zA-Z]?(?:\s*[-/]\s*\d+\s*[a-zA-Z]?)?)$/.exec(
      street.trim(),
    );
  return match ? [match[1], match[2]] : [street.trim(), ''];
};

export const accountAmount = (
  balances: readonly AccountBalance[],
  from: number,
  to = from,
  field: 'closing' | 'opening' = 'closing',
): number =>
  balances
    .filter((a) => Number(a.number) >= from && Number(a.number) <= to)
    .reduce((sum, a) => sum + a[field], 0);

/** Text under the balance sheet instead of notes, § 264 Abs. 1 Satz 5 HGB. */
function balanceNotes(answers: Answers): string[] {
  const notes: string[] = [];
  const statement = (key: string, none: string, title: string) => {
    const value = yesNo(answers, key);
    if (value === false) notes.push(none);
    if (value === true)
      notes.push(`${title}: ${textOf(answers, detailKey(key))}`);
  };
  statement(
    'liabilities_for_others',
    'Haftungsverhältnisse nach § 251 HGB bestehen nicht.',
    'Haftungsverhältnisse nach § 251 HGB',
  );
  statement(
    'management_loans',
    'Vorschüsse und Kredite an die Geschäftsführung bestehen nicht.',
    'Vorschüsse und Kredite an die Geschäftsführung',
  );
  const other = textOf(answers, 'other_notes');
  if (other) notes.push(other);
  return notes;
}

export function composeClosing(facts: ClosingFacts): AnnualClosing {
  const { period, answers, company } = facts;
  const statements = annualStatements(facts.balances);
  const previous = facts.previous_balances
    ? annualStatements(
        facts.previous_balances,
        statements.equity.after_appropriation,
      )
    : null;
  const booked = (from: number, to = from) =>
    accountAmount(facts.balances, from, to) -
    accountAmount(facts.balances, from, to, 'opening');
  const ambiguous = [...AMBIGUOUS_TAX_ACCOUNTS.keys()].filter(
    (n) => booked(Number(n)) !== 0,
  );
  const reserveAdded = -booked(2920, 2928);
  const context: QuestionContext = {
    founding_year: period.founding_year,
    loss: statements.equity.net_income < 0,
    donations: booked(6391, 6393) + booked(6395, 6398) !== 0,
    capital_yields_tax: booked(7630) + booked(7633) !== 0,
    property_tax: booked(7680) !== 0,
    movable_rent:
      booked(6498) + booked(6560) + booked(6833, 6836) + booked(6838, 6840) !==
      0,
    capital_reserve_added: reserveAdded !== 0,
    ambiguous_accounts: ambiguous,
    closing_provision:
      accountAmount(facts.balances, 3095, 3095, 'opening') !== 0,
    vat_periods_missing:
      facts.vat_status === 'regular' && facts.vat
        ? facts.vat.advance_missing
        : [],
    vat_special_prepayment:
      facts.vat_status === 'regular' &&
      facts.vat !== null &&
      facts.vat_special_prepayment,
  };
  const questions = questionsFor(context).map(({ when, ...q }) => {
    void when;
    return { ...q, answered: answered(q, answers) };
  });

  const decisions: Record<string, 'deductible' | 'not_deductible'> = {};
  for (const number of ambiguous) {
    const value = answers[`account_${number}`];
    if (value === 'deductible' || value === 'not_deductible')
      decisions[number] = value;
  }
  const lost = amountOf(answers, 'loss_lost');
  const carried = amountOf(answers, 'corporate_loss_carryforward');
  const computed = corporateTaxes({
    year: period.year,
    founding_year: period.founding_year,
    statements,
    trade_tax_rate: facts.trade_tax_rate,
    corporate_tax_allowance: facts.allowances.corporate,
    trade_tax_allowance: facts.allowances.trade,
    corporate_loss_carryforward:
      carried === null || lost === null ? null : Math.max(0, carried - lost),
    trade_loss_carryforward: amountOf(answers, 'trade_loss_carryforward'),
    corporate_loss_carryback: amountOf(answers, 'corporate_loss_carryback'),
    hidden_distributions: amountOf(answers, 'hidden_distributions'),
    balance_adjustments: facts.adjustments,
    confirmed_donations: amountOf(answers, 'confirmed_donations'),
    corporate_donation_carryforward: amountOf(
      answers,
      'corporate_donation_carryforward',
    ),
    trade_donation_carryforward: amountOf(
      answers,
      'trade_donation_carryforward',
    ),
    creditable_capital_yields_tax: amountOf(
      answers,
      'creditable_capital_yields_tax',
    ),
    creditable_capital_yields_solidarity: amountOf(
      answers,
      'creditable_capital_yields_solidarity',
    ),
    ambiguous_accounts: decisions,
    electric_rent: amountOf(answers, 'electric_rent'),
    own_property_tax: amountOf(answers, 'own_property_tax'),
  });
  const unsupported: TaxMissing[] = [];
  const rejects = (code: string, message: string) =>
    unsupported.push({ code, message });
  if (!period.founding_year && (lost ?? 0) > 0)
    rejects(
      'share_sale_trade_loss',
      'Der Anteilsverkauf betrifft auch den Gewerbeverlust (§ 10a Satz 10 GewStG). Das wird noch nicht berechnet.',
    );
  if (yesNo(answers, 'planned_investments') === true)
    rejects(
      'investment_deduction_unsupported',
      'Der Investitionsabzugsbetrag (§ 7g EStG) wird noch nicht berechnet.',
    );
  if (yesNo(answers, 'relocation') === true)
    rejects(
      'allocation_unsupported',
      'Mehrere Gemeinden brauchen die Zerlegung (GewSt 1 D). Sie wird noch nicht berechnet.',
    );
  if (context.movable_rent && amountOf(answers, 'electric_rent') === null)
    rejects(
      'electric_rent',
      'Wie viel der Miete für bewegliche Sachen betrifft Elektrofahrzeuge?',
    );
  const taxes: TaxResult = {
    ...computed,
    missing: [...computed.missing, ...unsupported],
  };

  const reserve = facts.has_quarter_reserve
    ? {
        required: legalReserveRequired(
          statements.equity.net_income,
          statements.equity.carry_forward,
        ),
        booked: statements.equity.appropriation.add_legal,
      }
    : null;

  const employees = answers.employees;
  let size: AnnualClosing['size'] = null;
  if (typeof employees === 'number') {
    const current = {
      total: statements.totals.size_total,
      revenue: statements.totals.revenue,
      employees,
    };
    const before = previous && {
      total: previous.totals.size_total,
      revenue: previous.totals.revenue,
      employees,
    };
    size = {
      employees,
      class: sizeClass(
        current,
        before
          ? { facts: before, applied: facts.stored_size ?? sizeAtDate(before) }
          : null,
      ),
    };
  }

  const names = new Map(facts.balances.map((a) => [a.number, a.name]));
  const schedule = assetSchedule(facts.assets, period, names);

  const [street, houseNo] = splitStreet(company.street);
  const eCompany: EBilanzCompany = {
    name: company.name,
    street,
    house_no: houseNo,
    zip_code: company.zip,
    city: company.city,
    country: 'Deutschland',
    tax_number: textOf(answers, 'tax_number'),
    tax_office_number: textOf(answers, 'tax_office_number'),
    economic_id: textOf(answers, 'economic_id'),
    business: textOf(answers, 'business'),
  };
  const sender: EBilanzPerson | null = company.managers.length
    ? {
        name: company.managers[0],
        street,
        house_no: houseNo,
        zip_code: company.zip,
        city: company.city,
        country: 'Deutschland',
        phone: company.phone,
        email: company.email,
      }
    : null;
  const mapping = { decisions, overrides: facts.account_positions };
  const opening = facts.opening_day
    ? openingEBilanz({
        date: period.from,
        year: period.year,
        balances: facts.opening_day,
        company: eCompany,
        sender,
        mapping,
      })
    : null;
  const openingEquity = facts.opening_day
    ? -facts.opening_day
        .filter((a) => {
          const n = Number(a.number);
          return n === 1298 || (n >= 2900 && n < 3000);
        })
        .reduce((sum, a) => sum + a.balance, 0)
    : null;
  const previousEquity = previous
    ? previous.equity.total
    : period.founding_year
      ? openingEquity
      : null;
  // Paid-in capital of the year: share capital and capital reserve.
  const capital = (s: AnnualStatements) =>
    s.equity.subscribed - s.equity.uncalled + s.equity.capital_reserve;
  const contributions =
    previousEquity === null
      ? 0
      : capital(statements) - (previous ? capital(previous) : previousEquity);
  const ebilanz = annualEBilanz({
    statements,
    balances: facts.balances,
    period: {
      year: period.year,
      from: period.from,
      to: period.to,
      previous: facts.previous_period,
    },
    company: eCompany,
    sender,
    asset_schedule: schedule.rows,
    previous_equity: previousEquity,
    contributions,
    deviations: facts.adjustments ? facts.adjustments.length : null,
    mapping,
    corrected: facts.submitted.includes('ebilanz'),
  });

  const unfiled = facts.vat?.advance_missing ?? [];
  const extra = unfiled.length ? amountOf(answers, 'vat_advances_unfiled') : 0;
  const special = context.vat_special_prepayment
    ? amountOf(answers, 'vat_special_prepayment')
    : 0;
  const vat: VatYear | null = facts.vat && {
    ...facts.vat,
    advance_missing: extra === null ? unfiled : [],
    advance:
      extra === null || special === null
        ? null
        : facts.vat_filed + extra + special,
  };

  const resolution = facts.resolution;
  const usable = statements.equity.balance_profit;
  const carriedForward =
    usable -
    (resolution?.other_reserves ?? 0) -
    (resolution?.distribution ?? 0);
  const notes = balanceNotes(answers);
  const formInput = {
    period,
    company,
    partners: facts.partners,
    statements,
    taxes,
    answers,
  };
  const forms: FormSet[] = [
    corporateTaxForm(formInput),
    tradeTaxForm(formInput),
    vatForm({
      period,
      method: facts.vat_method,
      status: facts.vat_status,
      vat,
      issues: facts.vat_issues,
    }),
    registerForm({
      period,
      company,
      statements,
      previous,
      notes,
      size_class: size?.class ?? null,
      adopted_on: resolution?.adopted_on ?? null,
      signed_on: resolution?.prepared_on ?? null,
      signatories: company.managers,
    }),
  ];

  const deferrals = facts.deferrals ?? [];
  const proposalInput = {
    year: period.year,
    from: period.from,
    to: period.to,
    chart: new Set(facts.chart),
    booked: new Map(facts.booked.map((b) => [b.document_number, b])),
    closing_costs: amountOf(answers, 'closing_costs'),
    closing_costs_released: amountOf(answers, 'closing_costs_released'),
    deferrals,
    previous_deferrals: facts.previous_deferrals,
    statements,
    taxes,
    reserve_required: reserve?.required ?? null,
  };
  const workInput = {
    facts,
    statements,
    previous,
    taxes,
    reserve,
    size,
    questions,
    ebilanz,
    vat,
    carried_forward: carriedForward,
    reserve_added: reserveAdded,
  };
  // The taxes wait for everything before them, so the list is built twice.
  // A draft of the taxes themselves must not hold up the next tax.
  const taxDrafts = facts.booked.filter(
    (b) =>
      b.status === 'draft' &&
      /-(GEWST|KST|SOLZ|RUECKLAGE)$/.test(b.document_number),
  ).length;
  const first = buildWorkList({
    ...workInput,
    facts: { ...facts, drafts: facts.drafts - taxDrafts },
    proposals: bookingProposals({ ...proposalInput, before_taxes_done: false }),
  });
  const beforeTaxes = first
    .filter((i) => i.before_taxes)
    .every((i) => i.status !== 'open');
  const proposals = bookingProposals({
    ...proposalInput,
    before_taxes_done: beforeTaxes,
  }).map((p) =>
    p.status === 'open' && facts.locked_periods.includes(p.date.slice(0, 7))
      ? {
          ...p,
          status: 'waiting' as const,
          note: `${new Date(p.date).toLocaleDateString('de-DE', { month: 'long', year: 'numeric', timeZone: 'UTC' })} ist festgeschrieben. Öffne den Monat zuerst wieder.`,
        }
      : p,
  );
  const items = buildWorkList({ ...workInput, proposals });
  const accountsReady = items
    .filter((i) => i.group !== 'filing')
    .every((i) => i.status !== 'open');

  const small =
    size === null || size.class === 'micro' || size.class === 'small';
  const packages = buildPackages({
    period,
    form_sets: forms,
    ebilanz,
    opening_ebilanz: opening,
    taxonomy_available: TAXONOMY_YEARS.includes(period.year),
    vat_available: facts.vat !== null,
    accounts_ready: accountsReady,
    adopted: !!resolution?.adopted_on,
    stored: facts.items,
    deadlines: small ? facts.deadlines.small : facts.deadlines.regular,
    tax_advisor: facts.tax_advisor,
    donations: context.donations,
  });

  return {
    version: ANNUAL_CLOSING_VERSION,
    period,
    previous_period: facts.previous_period,
    company,
    partners: facts.partners,
    statements,
    previous_statements: previous,
    opening_statements:
      facts.opening_day &&
      annualStatements(
        facts.opening_day.map((a) => ({
          number: a.number,
          name: a.name,
          opening: 0,
          closing: a.balance,
        })),
      ),
    size,
    notes,
    asset_schedule: schedule,
    taxes,
    reserve,
    resolution,
    carried_forward: carriedForward,
    questions,
    answers,
    adjustments: facts.adjustments,
    account_positions: facts.account_positions,
    deferrals: facts.deferrals,
    items,
    proposals,
    forms,
    ebilanz,
    opening_ebilanz: opening,
    packages,
    accounts_ready: accountsReady,
    submission_ready:
      accountsReady && packages.every((p) => !p.needed || p.ready),
  };
}

export const euro = (minor: number): string =>
  (minor / EUR).toLocaleString('de-DE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }) + ' €';

const WORDING = new Set(['label', 'basis', 'text']);

/**
 * What a frozen version states: figures, answers and decisions. A new wording
 * or a new layout of the files leaves a signed and submitted version valid, a
 * changed figure does not.
 */
export function closingFacts(annual: AnnualClosing) {
  const {
    period,
    company,
    partners,
    statements,
    previous_statements,
    opening_statements,
    asset_schedule,
    size,
    taxes,
    reserve,
    resolution,
    carried_forward,
    answers,
    adjustments,
    account_positions,
    deferrals,
  } = annual;
  const facts = {
    period,
    company,
    partners,
    statements,
    previous_statements,
    opening_statements,
    asset_schedule,
    size,
    taxes,
    reserve,
    resolution,
    carried_forward,
    answers,
    adjustments,
    account_positions,
    deferrals,
    items: annual.items.map((i) => [i.key, i.status]),
    packages: annual.packages.map((p) => [p.key, p.needed]),
  };
  return JSON.parse(
    JSON.stringify(facts, (key, value: unknown) =>
      WORDING.has(key) ? undefined : value,
    ),
  ) as Record<string, unknown>;
}
