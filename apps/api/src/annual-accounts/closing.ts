import { monthName } from '../common/periods';
import { taxOfficeNumber } from './tax-number';
import type { AccountMovement } from '../appropriations/capital-development';
import { requiredReserve } from '../appropriations/compute';
import {
  formStatements,
  type FormStatements,
} from '../appropriations/form-statements';
import type { ClosingDates } from '../deadlines/rules';
import type { PartnerAccountFacts } from '../legal-forms/accounts';
import {
  isPlainYear,
  monthsPerYear,
  type YearLinks,
} from '../legal-forms/assessment';
import type { AssetFacts, AssetScheduleRow } from './asset-schedule';
import { assetSchedule } from './asset-schedule';
import {
  annualEBilanz,
  openingEBilanz,
  type EBilanzCompany,
  type EBilanzFiles,
  type EBilanzPerson,
} from './ebilanz';
import { addressParts, equityMovement } from './equity-movement';
import {
  businessTaxed,
  closingTaxes,
  partnerIncome,
  type CharityFacts,
  type EarlierYears,
  type PartnerIncome,
  type ShareOwner,
} from './closing-taxes';
import {
  corporateTaxForm,
  ownerTaxForm,
  profitAssessmentForm,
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
  type LegalReserve,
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
  type TaxAdjustment,
  type TaxInputs,
  type TaxMissing,
  type TaxResult,
} from './taxes';
import { TAXONOMY_YEARS } from './taxonomy';
import {
  hasPartners,
  hasShares,
  isCorporateTaxed,
  isFirstKind,
  paysTradeTax,
  type ClosingTraits,
} from './traits';
import { closingEBilanz, type ClosingReport } from './xbrl';
import { formEBilanz, type FormReport } from './xbrl/from-forms';
import { taxonomyFor } from './xbrl/official';
import type { PendingDepreciation } from './work-items';
import {
  bookedShares,
  buildWorkList,
  type StoredItem,
  type WorkItem,
} from './worklist';

/** One fiscal year of a company with a balance sheet from booked balances to the packages for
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
  /** See `FiscalYear.part`. */
  part?: number;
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

/** Owner with the accounts of his capital, § 120, § 167 HGB. */
export type ClosingOwner = PartnerAccountFacts &
  ShareOwner & {
    /** Running number, the same over the years. */
    number: number;
    natural_person: boolean;
  };

export interface ClosingFacts {
  traits: ClosingTraits;
  /** Owners and partners with capital accounts of their own. */
  owners: ClosingOwner[];
  /** Somebody joined or left within the year. */
  owners_changed: boolean;
  capital_movements: AccountMovement[];
  /** Capital accounts that belong to nobody. */
  unassigned_capital: string[];
  /** Rule of the articles for the reserve, per cent and minor units. */
  reserve_rule: {
    rate: number | null;
    minimum: number | null;
    cap_rate: number | null;
  };
  charity: CharityFacts | null;
  period: ClosingPeriod;
  previous_period: { from: string; to: string } | null;
  /** Assessment, VAT return and winding up of this fiscal year. */
  links: YearLinks;
  earlier: EarlierYears | null;
  /** § 267 HGB: only for a short year that is not the first one. */
  revenue_twelve_months: number | null;
  company: ClosingCompany;
  company_issues: TaxMissing[];
  partners: FormPartner[];
  share_capital: number | null;
  trade_tax_rate: number | null;
  allowances: { corporate: number; trade: number };
  /** `taxes.rules_version` of the last frozen version of this year. */
  frozen_tax_rules?: string | null;
  dates: ClosingDates;
  stored_size: SizeClass | null;
  balances: AccountBalance[];
  previous_balances: AccountBalance[] | null;
  /** Credits on trade accounts whose partner is not known, by account. */
  partner_gaps: Array<{ number: string; name: string; amount: number }>;
  opening_day: Array<{ number: string; name: string; balance: number }> | null;
  chart: string[];
  assets: AssetFacts[];
  asset_issues: string[];
  /** Asset accounts that differ from the register. */
  asset_gaps: string[];
  assets_pending: PendingDepreciation[];
  drafts: number;
  /** Accounts of the drafts of this fiscal year. */
  draft_accounts: Array<{ debit: string; credit: string }>;
  source_issues: Array<{ message: string; count: number; ids?: string[] }>;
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
  /** Only where the fiscal year does not stand alone or the company is being
   * wound up. */
  links?: YearLinks;
  earlier?: EarlierYears;
  /** Missing in versions from before the other legal forms. */
  traits?: ClosingTraits;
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
  reserve: LegalReserve | null;
  /** Income per partner; missing where the company pays the tax itself. */
  partner_income?: PartnerIncome[];
  charity?: CharityFacts;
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
  /** Owners, capital and taxable profit of the forms beyond GmbH and UG. */
  ebilanz_form?: {
    annual: FormReport;
    opening: FormReport | null;
    corrected: boolean;
    /** The opening balance sheet was handed in before. */
    opening_corrected?: boolean;
  };
  packages: SubmissionPackage[];
  /** Every point of the accounts themselves is settled. */
  accounts_ready: boolean;
  /** Every package that is needed can be handed in. */
  submission_ready: boolean;
}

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

/** Statements with the equity block of the legal form. GmbH and UG keep the
 * plain result, so versions that are already signed stay the same. */
export function closingStatements(
  traits: ClosingTraits,
  owners: readonly PartnerAccountFacts[],
  balances: readonly AccountBalance[],
  asBalanceProfit = false,
): AnnualStatements | FormStatements {
  return isFirstKind(traits)
    ? annualStatements(balances, asBalanceProfit)
    : formStatements(balances, traits, owners, asBalanceProfit);
}

/** Result and carry-forward less everything already used in the year. */
const profitLeft = (s: AnnualStatements | FormStatements): number =>
  'figures' in s
    ? s.figures.result + s.figures.carry - s.figures.used
    : s.equity.balance_profit;

/** § 268 Abs. 8 HGB: own intangible assets and deferred tax assets beyond the
 * deferred tax liabilities. */
export function lockedProfit(s: AnnualStatements): number {
  const amount = (list: AnnualStatements['assets'], key: string) =>
    list.find((l) => l.key === key)?.amount ?? 0;
  return Math.max(
    0,
    amount(s.assets, 'a.A.I.1') +
      amount(s.assets, 'a.D') -
      amount(s.liabilities, 'l.E'),
  );
}
/** Everything the packages are built from. */
export type ClosingContent = Omit<
  AnnualClosing,
  'packages' | 'submission_ready'
>;

/** Errors of the own E-Bilanz. The date in the file does not matter here. */
const ebilanzMissing = (
  closing: ClosingContent,
  which: ClosingReport,
): string[] => {
  const errors = (
    closingEBilanz(closing, which, closing.period.to)?.issues ?? []
  ).filter((i) => i.level === 'error');
  // Without a file for this legal form nothing else has to be settled.
  const pending = errors.filter((i) => i.code === 'legal_form_pending');
  return (pending.length ? pending : errors).map((i) => i.message);
};

export function composeClosing(facts: ClosingFacts): AnnualClosing {
  const { period, answers, company, traits, links, earlier } = facts;
  /** First assessment of the company: nothing can be carried forward. */
  const firstAssessment = period.founding_year || earlier?.founding === true;
  const winding = links.liquidation;
  const statements = closingStatements(traits, facts.owners, facts.balances);
  const previous = facts.previous_balances
    ? closingStatements(
        traits,
        facts.owners,
        facts.previous_balances,
        statements.equity.after_appropriation,
      )
    : null;
  const corporate = isCorporateTaxed(traits);
  const taxable = !traits.charitable || businessTaxed(facts.charity);
  const booked = (from: number, to = from) =>
    accountAmount(facts.balances, from, to) -
    accountAmount(facts.balances, from, to, 'opening');
  const ambiguous = [...AMBIGUOUS_TAX_ACCOUNTS.keys()].filter(
    (n) => booked(Number(n)) !== 0,
  );
  const reserveAdded = -booked(2920, 2928);
  const employees = answers.employees;
  let size: AnnualClosing['size'] = null;
  if (traits.size_classes && typeof employees === 'number') {
    const current = {
      total: statements.totals.size_total,
      revenue: facts.revenue_twelve_months ?? statements.totals.revenue,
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

  const remuneration = booked(6028);
  const decisions: Record<string, 'deductible' | 'not_deductible'> = {};
  for (const number of ambiguous) {
    const value = answers[`account_${number}`];
    if (value === 'deductible' || value === 'not_deductible')
      decisions[number] = value;
  }
  const lost = amountOf(answers, 'loss_lost');
  const carried = amountOf(answers, 'corporate_loss_carryforward');
  const inputs: TaxInputs = {
    year: period.year,
    founding_year: firstAssessment,
    statements,
    frozen_rules: facts.frozen_tax_rules,
    trade_tax_rate: facts.trade_tax_rate,
    corporate_tax_allowance: facts.allowances.corporate,
    trade_tax_allowance: facts.allowances.trade,
    corporate_loss_carryforward:
      carried === null || (lost === null && hasShares(traits))
        ? null
        : Math.max(0, carried - (lost ?? 0)),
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
    ...(links.assessment.liquidation
      ? { trade_months: monthsPerYear(links.assessment.from, period.to) }
      : {}),
  };
  const computed = closingTaxes(traits, inputs, {
    answers,
    owners: facts.owners,
    remuneration,
    membership_fees: -booked(4090, 4095),
    general_partners:
      traits.capital === 'share_capital_with_partners' ? booked(7800, 7899) : 0,
    charity: facts.charity,
    earlier,
  });
  const context: QuestionContext = {
    traits,
    partners: facts.owners,
    partner_remuneration: remuneration !== 0,
    size: size?.class ?? null,
    taxable_business: businessTaxed(facts.charity),
    founding_year: firstAssessment,
    loss: computed.corporate.loss_of_year > 0,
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
  const questions = questionsFor(context, answers).map(({ when, ...q }) => {
    void when;
    return { ...q, answered: answered(q, answers) };
  });

  const unsupported: TaxMissing[] = [];
  const rejects = (code: string, message: string) =>
    unsupported.push({ code, message });
  if (!firstAssessment && (lost ?? 0) > 0)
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
  if (
    context.movable_rent &&
    paysTradeTax(traits) &&
    taxable &&
    amountOf(answers, 'electric_rent') === null
  )
    rejects(
      'electric_rent',
      'Wie viel der Miete für bewegliche Sachen betrifft Elektrofahrzeuge?',
    );
  const taxes: TaxResult = {
    ...computed,
    missing: [...computed.missing, ...unsupported],
  };

  const reserve = reserveOf(facts, statements, booked);
  const partners =
    hasPartners(traits) && !corporate
      ? partnerIncome(
          taxes,
          facts.owners,
          answers,
          earlier,
          facts.owners_changed ? bookedShares(facts) : null,
        )
      : [];

  const names = new Map(facts.balances.map((a) => [a.number, a.name]));
  const schedule = assetSchedule(facts.assets, period, names);

  const [street, houseNo] = addressParts(company.street);
  const eCompany: EBilanzCompany = {
    name: company.name,
    street,
    house_no: houseNo,
    zip_code: company.zip,
    city: company.city,
    country: 'Deutschland',
    tax_number: textOf(answers, 'tax_number'),
    tax_office_number: taxOfficeNumber(answers),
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
  const firstKind = isFirstKind(traits);
  const openingBalances =
    facts.opening_day?.map((a) => ({
      number: a.number,
      name: a.name,
      // The winding up starts with everything the company had earned before.
      opening: winding?.own_years ? a.balance : 0,
      closing: a.balance,
    })) ?? null;
  const openingStatements =
    openingBalances && closingStatements(traits, facts.owners, openingBalances);
  const movement = equityMovement(statements, previous, openingStatements);
  const formInputs = {
    period,
    legal_form: company.legal_form_key,
    traits,
    taxable,
    owners: facts.owners,
    movements: facts.capital_movements,
    answers,
    mapping,
  };
  const openingForm =
    openingBalances && !firstKind
      ? formEBilanz({
          ...formInputs,
          opening: true,
          statements: openingStatements as FormStatements,
          previous: null,
          opening_statements: null,
          balances: openingBalances,
          taxes: null,
          deviations: true,
        })
      : null;
  const openingCorrected = facts.submitted.includes('opening_ebilanz');
  const opening = firstKind
    ? facts.opening_day &&
      openingEBilanz({
        date: period.from,
        year: period.year,
        balances: facts.opening_day,
        company: eCompany,
        sender,
        mapping,
        corrected: openingCorrected,
      })
    : (openingForm?.files ?? null);
  const annualForm = firstKind
    ? null
    : formEBilanz({
        ...formInputs,
        opening: false,
        statements: statements as FormStatements,
        previous: previous as FormStatements | null,
        opening_statements: openingStatements as FormStatements | null,
        balances: facts.balances,
        taxes,
        deviations: facts.adjustments !== null,
      });
  const ebilanz =
    annualForm?.files ??
    annualEBilanz({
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
      previous_equity: movement.opening,
      contributions: movement.contributions,
      deviations: facts.adjustments ? facts.adjustments.length : null,
      mapping,
      corrected: facts.submitted.includes('ebilanz'),
    });

  const ebilanzForm = annualForm
    ? {
        annual: annualForm.report,
        opening: openingForm?.report ?? null,
        corrected: facts.submitted.includes('ebilanz'),
        ...(openingCorrected ? { opening_corrected: true } : {}),
      }
    : undefined;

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
  const usable = profitLeft(statements);
  const carriedForward =
    usable -
    (resolution?.other_reserves ?? 0) -
    (resolution?.distribution ?? 0);
  const notes = balanceNotes(answers);
  const formInput = {
    period: {
      ...period,
      from: links.assessment.from,
      founding_year: firstAssessment,
    },
    links,
    company,
    partners: facts.partners,
    statements,
    taxes,
    answers,
    traits,
    taxable,
    charity: facts.charity,
    partner_income: partners,
    opening_equity:
      openingStatements?.equity.total ?? earlier?.opening_equity ?? null,
  };
  const taxForms = (): FormSet[] => [
    ...(corporate ? [corporateTaxForm(formInput)] : []),
    ...(traits.income_tax === 'partners' && !corporate
      ? [profitAssessmentForm(formInput)]
      : []),
    ...(traits.income_tax === 'owner' ? [ownerTaxForm(formInput)] : []),
    ...(paysTradeTax(traits) && taxable ? [tradeTaxForm(formInput)] : []),
  ];
  const forms: FormSet[] = [
    // The returns belong to the closing that ends their period.
    ...(links.assessment.final ? taxForms() : []),
    ...(links.vat
      ? [
          vatForm({
            period: {
              ...period,
              year: links.vat.year,
              from: links.vat.from,
              to: links.vat.to,
              founding_year: links.vat.founding,
            },
            method: facts.vat_method,
            status: facts.vat_status,
            vat,
            issues: facts.vat_issues,
          }),
        ]
      : []),
    ...(traits.publication
      ? [
          registerForm({
            period,
            basis:
              traits.capital === 'cooperative'
                ? 'Jede Genossenschaft legt ihre Bilanz offen (§ 339 HGB).'
                : hasPartners(traits)
                  ? 'Ohne einen Menschen, der voll haftet, gelten die Regeln für Kapitalgesellschaften (§§ 264a, 325 HGB).'
                  : 'Jede Kapitalgesellschaft legt ihre Bilanz offen (§ 325 HGB).',
            appendix_ready: yesNo(answers, 'appendix_ready'),
            company,
            statements,
            previous,
            notes,
            size_class: size?.class ?? null,
            adopted_on: resolution?.adopted_on ?? null,
            signed_on: resolution?.prepared_on ?? null,
            signatories: company.managers,
          }),
        ]
      : []),
  ];

  const proposalInput = {
    year: period.year,
    part: period.part,
    from: period.from,
    to: period.to,
    chart: new Set(facts.chart),
    booked: new Map(facts.booked.map((b) => [b.document_number, b])),
    closing_costs: amountOf(answers, 'closing_costs'),
    closing_costs_released: amountOf(answers, 'closing_costs_released'),
    deferrals: facts.deferrals,
    previous_deferrals: facts.previous_deferrals,
    taxes,
    reserve,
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
    usable,
    locked:
      hasShares(traits) || traits.no_natural_full_partner
        ? lockedProfit(statements)
        : 0,
    partner_income: partners,
    opening_statements: openingStatements,
    opening_capital_missing: !!opening?.issues.some(
      (i) => i.code === 'opening_capital',
    ),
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
          locked_period: p.date.slice(0, 7),
          note: `${monthName(p.date)} ist gesperrt. „Alles buchen“ öffnet den Monat, bucht und sperrt ihn wieder.${p.note ? ` ${p.note}` : ''}`,
        }
      : p,
  );
  const items = buildWorkList({ ...workInput, proposals });
  const accountsReady = items
    .filter((i) => i.group !== 'filing')
    .every((i) => i.status !== 'open');

  const closing: ClosingContent = {
    version: ANNUAL_CLOSING_VERSION,
    traits,
    period,
    previous_period: facts.previous_period,
    company,
    partners: facts.partners,
    statements,
    previous_statements: previous,
    opening_statements: openingStatements,
    ...(isPlainYear(links, period) ? {} : { links }),
    ...(earlier ? { earlier } : {}),
    size,
    notes,
    asset_schedule: schedule,
    taxes,
    reserve,
    ...(partners.length ? { partner_income: partners } : {}),
    ...(facts.charity ? { charity: facts.charity } : {}),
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
    ...(ebilanzForm ? { ebilanz_form: ebilanzForm } : {}),
    accounts_ready: accountsReady,
  };
  const packages = buildPackages({
    period,
    form_sets: forms,
    ebilanz,
    opening_ebilanz: opening,
    ebilanz_missing: ebilanzMissing(closing, 'annual'),
    opening_ebilanz_missing: ebilanzMissing(closing, 'opening'),
    taxonomy_available: taxonomyFor(period.from, period.to) !== null,
    import_file_available: firstKind && TAXONOMY_YEARS.includes(period.year),
    vat_available: facts.vat !== null,
    accounts_ready: accountsReady,
    adopted: !!resolution?.adopted_on,
    stored: facts.items,
    dates: facts.dates,
    donations: context.donations,
    liquidation: winding,
    vat_year: links.vat?.year ?? period.year,
    traits,
    size: size?.class ?? null,
    ebilanz_needed: {
      needed: taxable && traits.income_tax !== 'none',
      reason:
        'Nur für den steuerpflichtigen Geschäftsbetrieb (§ 5b Abs. 1 EStG, § 64 Abs. 3 AO).',
    },
  });

  return {
    ...closing,
    packages,
    submission_ready:
      accountsReady && packages.every((p) => !p.needed || p.ready),
  };
}

function reserveOf(
  facts: ClosingFacts,
  statements: AnnualStatements | FormStatements,
  booked: (from: number, to?: number) => number,
): LegalReserve | null {
  const { traits } = facts;
  if (traits.reserve === 'none') return null;
  if (traits.reserve === 'ug')
    return {
      required: legalReserveRequired(
        statements.equity.net_income,
        statements.equity.carry_forward,
      ),
      booked: statements.equity.appropriation.add_legal,
    };
  const account = traits.capital === 'mutual' ? 7775 : 7765;
  const added = booked(account);
  const net =
    statements.equity.net_income -
    (traits.capital === 'share_capital_with_partners' ? booked(7800, 7899) : 0);
  const { amount, basis } = requiredReserve(
    {
      capital: traits.capital,
      reserve: traits.reserve,
      carry:
        'figures' in statements
          ? statements.figures.carry
          : statements.equity.carry_forward,
      booked: new Map([[String(account), added]]),
      share_capital: facts.share_capital,
      reserve_rate: facts.reserve_rule.rate,
      reserve_minimum: facts.reserve_rule.minimum,
      reserve_cap_rate: facts.reserve_rule.cap_rate,
    },
    net,
    (number) => -accountAmount(facts.balances, Number(number)) || 0,
    // A missing rule is an open point of the company data.
    () => undefined,
  );
  return { required: amount, booked: added, ...(basis ? { basis } : {}) };
}

/** What the next fiscal year of the same assessment needs from this one. */
export function earlierYears(c: AnnualClosing): EarlierYears {
  const { taxes, statements, earlier } = c;
  const wages = statements.income.find((l) => l.key === '6a')?.amount ?? 0;
  const { corporate, solidarity, trade, to_book } = taxes;
  return {
    from: earlier?.from ?? c.period.from,
    to: c.period.to,
    founding: c.period.founding_year || earlier?.founding === true,
    result: {
      income: corporate.income,
      weighted: trade.weighted_total,
      property: trade.property_deduction,
      confirmed_donations:
        (amountOf(c.answers, 'confirmed_donations') ?? 0) +
        (earlier?.result.confirmed_donations ?? 0),
      turnover:
        statements.totals.revenue + wages + (earlier?.result.turnover ?? 0),
      settled: {
        corporate: corporate.tax - to_book.corporate,
        solidarity: solidarity.tax - to_book.solidarity,
        trade: (trade.tax ?? 0) - (to_book.trade ?? 0),
      },
    },
    trade_income: trade.income,
    partner_income: c.partner_income ?? [],
    opening_equity: c.links?.liquidation?.begins
      ? (c.opening_statements?.equity.total ?? null)
      : (earlier?.opening_equity ?? null),
  };
}

export const euro = (minor: number): string =>
  (minor / EUR).toLocaleString('de-DE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }) + ' €';

const WORDING = new Set(['label', 'basis', 'text', 'closing_basis']);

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
  const { traits, partner_income, charity, links, earlier } = annual;
  const facts = {
    // Versions from before the other legal forms have no such fields.
    ...(traits && !isFirstKind(traits)
      ? { traits, partner_income, charity }
      : {}),
    ...(links ? { links } : {}),
    ...(earlier ? { earlier } : {}),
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
    // These follow from the company data and the figures above. A rule that
    // became stricter must not make a signed version stale.
    items: annual.items
      .filter((i) => !['company', 'asset_additions', 'capital'].includes(i.key))
      .map((i) => [i.key, i.status]),
    packages: annual.packages.map((p) => [p.key, p.needed]),
  };
  return JSON.parse(
    JSON.stringify(facts, (key, value: unknown) =>
      // Versions from before the allowances have no such field.
      WORDING.has(key) || (key === 'allowance' && value === 0)
        ? undefined
        : value,
    ),
  ) as Record<string, unknown>;
}
