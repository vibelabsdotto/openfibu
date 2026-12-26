import type { ReportDocument } from '../common/report-output';
import type { ClosingDates } from '../deadlines/rules';
import { openAccountsText, type EuerForm, type TenDayNote } from '../euer/form';
import type {
  Activity,
  CapitalKind,
  IncomeTaxKind,
} from '../legal-forms/types';
import { supervisionRule } from '../legal-forms/foundation-supervision';
import {
  assetSchedule,
  type AssetFacts,
  type AssetScheduleRow,
} from './asset-schedule';
import {
  assessmentForm,
  bodyTaxForm,
  euerSheets,
  ownerForm,
  type CashFormInput,
} from './cash-forms';
import { isWithheldInterest } from '../common/tax-cases';
import { separateTaxForm } from './body-forms';
import {
  withheldTaxProposals,
  type BookedEntry,
  type BookingProposal,
} from './proposals';
import { cashPackages } from './cash-packages';
import {
  assetRegister,
  cashProfit,
  cashStatements,
  FREE_INTEREST,
  partnerResults,
  type AssetRegister,
  type CashProfit,
  type EuerEntry,
  type PartnerAmount,
  type PartnerBasis,
  type PartnerResult,
} from './cash-profit';
import {
  cashQuestions,
  type BodyContext,
  type CashContext,
} from './cash-questions';
import { cashReports } from './cash-reports';
import type { PendingDepreciation } from './work-items';
import { cashWorkList } from './cash-worklist';
import type {
  ClosingCompany,
  ClosingPeriod,
  EvaluatedQuestion,
} from './closing';
import { tradeTaxForm, vatForm, type FormSet, type VatYear } from './forms';
import type { SubmissionPackage } from './packages';
import {
  hasIncome,
  NO_BUSINESS,
  refusals,
  separateIncome,
  withTaxes,
  type BodyFacts,
  type SeparateIncome,
} from './separate-income';
import {
  amountOf,
  answered,
  partnerQuestion,
  textOf,
  yesNo,
  type Answers,
} from './questions';
import { corporateTaxes, type TaxMissing, type TaxResult } from './taxes';
import type { StoredItem, WorkItem } from './worklist';

/** One year of a company without a balance sheet, from the booked payments to
 * the packages. Pure, like composeClosing: the same facts always give the same
 * result, so a frozen version can be compared with the books. */
export const CASH_CLOSING_VERSION = 'cash-closing-v1';

const EUR = 10_000;
/** Tax the bank keeps back from interest. */
const WITHHELD_ANSWERS = {
  '7630': 'creditable_capital_yields_tax',
  '7633': 'creditable_capital_yields_solidarity',
};
const WITHHELD = new Set(Object.keys(WITHHELD_ANSWERS));

/** What the catalogue and the profile say, never the name of a legal form. */
export interface CashRules {
  capital: CapitalKind;
  activity: Activity;
  income_tax: IncomeTaxKind;
  trade_tax: 'yes' | 'economic_only' | 'no';
  allowances: { corporate: number; trade: number };
}

export interface NamedReport {
  name: string;
  label: string;
  report: ReportDocument;
}

export interface CharityYear {
  year: number;
  /** Receipts including VAT, all spheres. */
  income: number;
  business: number;
  /** Of it receipts for supplies, for § 64 Abs. 3 AO. */
  receipts: number;
  business_expense: number;
  purpose: number;
  unassigned: number;
}
export interface CharityFacts {
  /** Statutory purposes from the profile. */
  purposes: string;
  /** This year and the two before. */
  years: CharityYear[];
  spheres: Array<{
    key: string;
    label: string;
    income: number;
    expense: number;
  }>;
  /** § 64 Abs. 3 AO. */
  business_limit: number;
  reserves: Array<{
    key: string;
    label: string;
    basis: string;
    amount: number;
  }>;
  assets_added: Array<{ year: number; amount: number }>;
  free_reserve_exceeded: number;
  /** Funds that should have been spent by the end of the year. */
  overdue_funds: number;
  /** Small enough to use its funds without a time limit. */
  funds_exempt: boolean;
  overdue_plans: number;
  /** Kassenbericht. */
  report: ReportDocument;
}
export interface CommunityFacts {
  resolved_on: string | null;
  version: number | null;
  status: 'draft' | 'resolved' | null;
  issues: string[];
  reports: NamedReport[];
}

export interface CashFacts {
  period: ClosingPeriod;
  company: ClosingCompany;
  company_issues: TaxMissing[];
  rules: CashRules;
  partners: PartnerBasis[];
  trade_tax_rate: number | null;
  /** `taxes.rules_version` of the last frozen version of this year. */
  frozen_tax_rules?: string | null;
  dates: ClosingDates;
  /** null: this company has no profit to declare. For a charitable body only
   * the bookings of the taxable business. */
  euer: {
    accounts: Array<{ account: string; name: string; amount: number }>;
    form: EuerForm | null;
    ten_days: TenDayNote[];
  } | null;
  /** All cash effects of the year, for the statement of accounts. */
  overview: {
    income: Array<{ account: string; name: string; amount: number }>;
    expense: Array<{ account: string; name: string; amount: number }>;
    other: Array<{ account: string; name: string; amount: number }>;
  } | null;
  /** Booked without a payment on accounts for private use. */
  private_use_booked: number;
  withdrawals: number;
  contributions: number;
  banks: Array<{ label: string; amount: number }>;
  assets: AssetFacts[];
  asset_names: Record<string, string>;
  /** Entries created from proposals; only with `body`. */
  closing_entries?: Array<BookedEntry & { document_number: string }>;
  asset_issues: string[];
  /** Asset accounts that differ from the register. */
  asset_gaps: string[];
  assets_pending: PendingDepreciation[];
  low_value: Array<{ label: string; amount: number }>;
  drafts: number;
  source_issues: Array<{ message: string; count: number; ids?: string[] }>;
  foreign_currency: number;
  vat_status: 'regular' | 'small_business' | 'exempt';
  vat_method: 'soll' | 'ist';
  vat_special_prepayment: boolean;
  vat: Omit<VatYear, 'advance'> | null;
  vat_filed: number;
  vat_issues: TaxMissing[];
  answers: Answers;
  entries: EuerEntry[] | null;
  partner_amounts: PartnerAmount[] | null;
  asset_groups: Record<string, string>;
  charity: CharityFacts | null;
  /** An association or foundation that is not charitable; absent otherwise. */
  body?: BodyFacts;
  community: CommunityFacts | null;
  items: StoredItem[];
  submitted: string[];
}

export interface CashClosing {
  kind: 'cash';
  version: string;
  period: ClosingPeriod;
  company: ClosingCompany;
  rules: CashRules;
  profit: CashProfit | null;
  register: AssetRegister;
  asset_schedule: { rows: AssetScheduleRow[]; total: AssetScheduleRow };
  withdrawals: number;
  contributions: number;
  partners: PartnerResult[];
  taxes: TaxResult | null;
  charity: Omit<CharityFacts, 'report'> | null;
  /** Only for an association or foundation that is not charitable. */
  body?: Omit<BodyFacts, 'report'> & { separate: SeparateIncome };
  community: Omit<CommunityFacts, 'reports'> | null;
  questions: EvaluatedQuestion[];
  /** Tax the bank kept back and nobody booked. Only with `body`. */
  proposals?: BookingProposal[];
  answers: Answers;
  entries: EuerEntry[] | null;
  partner_amounts: PartnerAmount[] | null;
  asset_groups: Record<string, string>;
  items: WorkItem[];
  forms: FormSet[];
  packages: SubmissionPackage[];
  reports: NamedReport[];
  /** Who signs before anything is handed in; null: nobody has to. */
  signature: {
    label: string;
    title: string;
    text: string;
    document: string;
  } | null;
  accounts_ready: boolean;
  submission_ready: boolean;
}

/** Versions from before this kind existed carry none: they have a balance
 * sheet. */
export const isCashClosing = (closing: object): closing is CashClosing =>
  'kind' in closing && closing.kind === 'cash';

export function composeCashClosing(facts: CashFacts): CashClosing {
  const { period, rules, answers, company } = facts;
  const corporate = rules.income_tax === 'corporate';
  const { charity, body } = facts;
  // The business is only a part: its own bookings, not those of everything.
  const part = charity !== null || !!body;
  const form = facts.euer?.form ?? null;
  const accounts = facts.euer?.accounts ?? [];
  const names = new Map(Object.entries(facts.asset_names));
  const schedule = assetSchedule(facts.assets, period, names);
  const register = assetRegister(schedule.rows, facts.asset_groups);

  // A business within an association or foundation: its share of the depreciation is not
  // in any booking, so it comes from a question.
  const businessDepreciation = part
    ? (amountOf(answers, 'business_depreciation') ?? 0)
    : 0;
  const booked: Pick<EuerForm, 'lines'> | null =
    form && businessDepreciation
      ? {
          lines: [
            ...form.lines.filter((l) => l.line !== 34),
            {
              line: 34,
              code: '130',
              title: 'AfA auf bewegliche Wirtschaftsgüter',
              section: 'expense',
              amount: businessDepreciation,
              amount_eur: '',
              not_deductible: 0,
              accounts: [],
            },
          ],
        }
      : form;
  const profit = booked && cashProfit(booked, facts.entries ?? [], corporate);

  const issues: TaxMissing[] = [];
  const missing = (code: string, message: string) =>
    issues.push({ code, message });
  if (facts.euer) {
    if (!form)
      missing(
        'euer_year_unsupported',
        `Für ${period.year} ist die Anlage EÜR noch nicht hinterlegt.`,
      );
    if (form?.open.length)
      missing('euer_accounts_open', openAccountsText(form.open));
    if (facts.entries === null)
      missing(
        'euer_entries',
        'Trage ein, was in keiner Zahlung steht. Gibt es nichts, bestätige das.',
      );
    if (yesNo(answers, 'business_ended') === true)
      missing(
        'business_ended_unsupported',
        'Verkauf oder Aufgabe des Betriebs braucht eine Schlussrechnung. Sie wird noch nicht erstellt.',
      );
    const interest = form?.lines.find((l) => l.line === 57)?.amount ?? 0;
    if (
      !corporate &&
      interest > FREE_INTEREST &&
      !facts.entries?.some((e) => e.key === 'interest_4a')
    )
      missing(
        'interest_4a',
        'Über 2.050 € Schuldzinsen: Trage den nicht abziehbaren Teil ein (§ 4 Abs. 4a EStG). Sind keine betroffen, 0 €.',
      );
    if (!part && profit) {
      if (register.open.length)
        missing(
          'asset_groups_open',
          `Ordne die Anlagen einer Gruppe zu: ${register.open.map((a) => `${a.account} ${a.name}`).join(', ')}.`,
        );
      const line = (n: number) =>
        profit.lines.find((l) => l.line === n)?.amount ?? 0;
      for (const [n, amount, label] of [
        [32, register.depreciation.land, 'Grundstücke'],
        [33, register.depreciation.intangible, 'immaterielle Güter'],
        [34, register.depreciation.movable, 'bewegliche Güter'],
      ] as const)
        if (!register.open.length && line(n) !== amount)
          missing(
            `depreciation_mismatch_${n}`,
            `Die gebuchte Abschreibung für ${label} ist nicht gleich der im Anlageverzeichnis.`,
          );
    }
  }

  // -- partners --------------------------------------------------------------
  const amounts = facts.partner_amounts ?? [];
  const shares =
    rules.income_tax === 'partners' && profit
      ? partnerResults(profit.profit, facts.partners, amounts)
      : [];
  if (shares === null)
    missing(
      'partner_split',
      'Die eingetragenen Anteile ergeben zusammen nicht den Gewinn.',
    );
  if (
    rules.income_tax === 'partners' &&
    facts.partners.some(
      (p) =>
        (p.joined_on && p.joined_on > period.from) ||
        (p.left_on && p.left_on < period.to),
    ) &&
    !period.founding_year &&
    !amounts.some((a) => a.share !== null)
  )
    missing(
      'partner_change',
      'Im Jahr ist jemand ein- oder ausgetreten. Trage die Anteile am Gewinn ein.',
    );
  const special = amounts.reduce((a, p) => a + p.special, 0);

  // -- taxes -----------------------------------------------------------------
  const separate = body && separateIncome(body, answers);
  const taxable = corporate && (body ? hasIncome(body) : facts.euer !== null);
  const trade =
    rules.trade_tax === 'yes' ||
    (rules.trade_tax === 'economic_only' && facts.euer !== null);
  const expense = (from: number, to = from) =>
    accounts.some(
      (a) =>
        Number(a.account) >= from && Number(a.account) <= to && a.amount !== 0,
    );
  const family = textOf(answers, 'foundation_kind') === 'family';
  const supervision =
    body && !body.members
      ? supervisionRule(
          body.federal_state ?? textOf(answers, 'supervision_state'),
          family,
        )
      : null;
  const withheldBooked = !!body?.taxes.some((a) => WITHHELD.has(a.account));
  const bodyContext: BodyContext | null =
    body && separate
      ? {
          members: body.members,
          registered: body.registered,
          business: body.business,
          fees: body.fees !== 0,
          interest: separate.income.capital.gross > 0,
          withheld_booked: withheldBooked,
          withheld:
            withheldBooked ||
            (separate.income.capital.gross > 0 &&
              yesNo(answers, 'interest_net') === true),
          rent: separate.income.rental.gross !== 0,
          other: body.other.length > 0,
          services:
            amountOf(answers, 'other_rent') !== null &&
            separate.income.other.gross !== 0,
          asset_costs: body.asset_costs.length > 0,
          family,
          payments: (amountOf(answers, 'beneficiary_payments') ?? 0) > 0,
          endowment_booked: body.endowment !== null,
          state_known: body.federal_state !== null,
          supervision: supervision?.duty ?? null,
        }
      : null;
  const context: CashContext = {
    income_tax: rules.income_tax,
    activity: rules.activity,
    founding_year: period.founding_year,
    euer: facts.euer !== null,
    charitable: charity !== null,
    taxable_body: taxable,
    corporate_loss:
      (separate?.steps ?? []).reduce(
        (n, s) => n + s.amount,
        profit?.surplus ?? 0,
      ) < 0,
    trade_tax: trade,
    vehicles: register.groups.some((g) => g.group === 'vehicle'),
    depreciation: body
      ? schedule.total.depreciation_year !== 0
      : register.groups.some((g) => g.depreciation !== 0),
    property_tax: expense(7680),
    movable_rent: expense(6498) || expense(6560) || expense(6833, 6840),
    vat_periods_missing:
      facts.vat_status === 'regular' && !!facts.vat?.advance_missing.length,
    vat_special_prepayment:
      facts.vat_status === 'regular' &&
      facts.vat !== null &&
      facts.vat_special_prepayment,
    body: bodyContext,
  };
  const questions = [
    ...cashQuestions(context),
    ...(rules.income_tax === 'partners'
      ? facts.partners.map((p) => partnerQuestion('tax_id', p))
      : []),
  ].map((q): EvaluatedQuestion => ({
    ...q,
    answered: answered(q, answers),
  }));

  const withheldOpen: Array<{
    account: string;
    interest: string;
    amount: number;
  }> = [];
  if (separate) {
    issues.push(
      ...refusals(answers, new Set(questions.map((q) => q.key))),
      ...separate.missing,
    );
    for (const [account, key] of Object.entries(WITHHELD_ANSWERS)) {
      const booked = body.taxes
        .filter((a) => a.account === account)
        .reduce((n, a) => n + a.amount, 0);
      const open = (amountOf(answers, key) ?? 0) - booked;
      if (!bodyContext!.withheld || open <= 0) continue;
      withheldOpen.push({
        account,
        interest:
          body.capital.find((a) => isWithheldInterest(account, a.account))
            ?.account ?? '7100',
        amount: open,
      });
      missing(
        `capital_tax_open:${account}`,
        `Die Steuerbescheinigung nennt mehr, als auf ${account} gebucht ist. Lege den Entwurf an und schreibe ihn fest.`,
      );
    }
    if (
      bodyContext!.withheld &&
      !withheldBooked &&
      amountOf(answers, 'creditable_capital_yields_tax') === 0
    )
      missing(
        'capital_tax_open',
        'Die Bank hat Steuer abgezogen, angegeben sind 0 €. Trage den Betrag aus der Steuerbescheinigung ein.',
      );
    const used = businessDepreciation + separate.income.rental.depreciation;
    if (used > schedule.total.depreciation_year)
      missing(
        'depreciation_share',
        'Es ist weniger Abschreibung gebucht, als ihr für Betrieb und Vermietung angebt. Lege die Anlagen an und buche ihre Abschreibung.',
      );
  }

  let taxes: TaxResult | null = null;
  // Without a business there is no Anlage EÜR, but interest and rent count.
  const statements =
    profit && form
      ? cashStatements(accounts, form)
      : body && !facts.euer
        ? NO_BUSINESS
        : null;
  if (statements && (taxable || trade || body)) {
    const own = (key: string) => (taxable ? amountOf(answers, key) : 0);
    const computed = corporateTaxes({
      year: period.year,
      founding_year: period.founding_year,
      statements: withTaxes(statements, body?.taxes ?? []),
      other_income: separate?.steps,
      frozen_rules: facts.frozen_tax_rules,
      trade_tax_rate: trade ? facts.trade_tax_rate : 0,
      corporate_tax_allowance: rules.allowances.corporate,
      trade_tax_allowance: rules.allowances.trade,
      corporate_loss_carryforward: body
        ? amountOf(answers, 'corporate_loss_carryforward')
        : own('corporate_loss_carryforward'),
      trade_loss_carryforward: trade
        ? amountOf(answers, 'trade_loss_carryforward')
        : 0,
      corporate_loss_carryback: own('corporate_loss_carryback'),
      hidden_distributions: 0,
      balance_adjustments: [
        ...(profit?.adjustments ?? []),
        ...(businessDepreciation
          ? [
              {
                label: 'Abschreibung des wirtschaftlichen Betriebs',
                amount: -businessDepreciation,
              },
            ]
          : []),
        ...(special
          ? [
              {
                label: 'Sonderbetriebsergebnis der Beteiligten',
                amount: special,
              },
            ]
          : []),
      ],
      confirmed_donations: null,
      corporate_donation_carryforward: own('corporate_donation_carryforward'),
      trade_donation_carryforward: trade
        ? own('trade_donation_carryforward')
        : 0,
      creditable_capital_yields_tax: body
        ? amountOf(answers, 'creditable_capital_yields_tax')
        : null,
      creditable_capital_yields_solidarity: body
        ? amountOf(answers, 'creditable_capital_yields_solidarity')
        : null,
      // The Anlage EÜR lists this account as not deductible.
      ambiguous_accounts: { '6845': 'not_deductible' },
      electric_rent: context.movable_rent
        ? amountOf(answers, 'electric_rent')
        : 0,
      own_property_tax: amountOf(answers, 'own_property_tax'),
    });
    const unsupported: TaxMissing[] = [];
    if (!trade)
      computed.missing = computed.missing.filter(
        (m) => !m.code.startsWith('trade_') && m.code !== 'own_property_tax',
      );
    if (trade && yesNo(answers, 'relocation') === true)
      unsupported.push({
        code: 'allocation_unsupported',
        message:
          'Mehrere Gemeinden brauchen die Zerlegung (GewSt 1 D). Sie wird noch nicht berechnet.',
      });
    if (
      trade &&
      context.movable_rent &&
      amountOf(answers, 'electric_rent') === null
    )
      unsupported.push({
        code: 'electric_rent',
        message:
          'Wie viel der Miete für bewegliche Sachen betrifft Elektrofahrzeuge?',
      });
    if (taxable && yesNo(answers, 'flat_profit') === true)
      unsupported.push({
        code: 'corporate_flat_profit',
        message:
          'Der geschätzte Gewinn nach § 64 Abs. 5 und 6 AO wird noch nicht berechnet.',
      });
    const result =
      (profit ? (corporate ? profit.surplus : profit.profit) : 0) + special;
    const expected = (separate?.steps ?? []).reduce(
      (n, s) => n + s.amount,
      result,
    );
    if (!form?.open.length && computed.corporate.income !== expected)
      unsupported.push({
        code: 'income_check',
        message:
          'Der Gewinn für die Steuer weicht von der Anlage EÜR ab. Bitte die nicht abziehbaren Konten prüfen.',
        amount: computed.corporate.income - expected,
      });
    // § 20 Abs. 1 Nr. 10 Buchst. b EStG: profit of a business without its own
    // legal personality can count as distributed to its public owner.
    if (
      taxable &&
      rules.capital === 'public' &&
      profit &&
      (profit.surplus > 30_000 * EUR || profit.income > 350_000 * EUR)
    )
      unsupported.push({
        code: 'corporate_public_capital_yields',
        message:
          'Über 30.000 € Gewinn oder 350.000 € Umsatz: Kapitalertragsteuer nach § 20 Abs. 1 Nr. 10 Buchst. b EStG prüfen. Sie wird noch nicht berechnet.',
      });
    taxes = { ...computed, missing: [...computed.missing, ...unsupported] };
  }

  // -- forms -----------------------------------------------------------------
  const input: CashFormInput = {
    period,
    company,
    activity: rules.activity,
    income_tax: rules.income_tax,
    answers,
    profit,
    register: part ? { ...register, groups: [], open: [] } : register,
    withdrawals: facts.withdrawals,
    contributions: facts.contributions,
    partners: shares ?? [],
    taxes: trade ? taxes : null,
    issues,
  };
  const unfiled = facts.vat?.advance_missing ?? [];
  const extra = unfiled.length ? amountOf(answers, 'vat_advances_unfiled') : 0;
  const prepaid = context.vat_special_prepayment
    ? amountOf(answers, 'vat_special_prepayment')
    : 0;
  const vat: VatYear | null = facts.vat && {
    ...facts.vat,
    advance_missing: extra === null ? unfiled : [],
    advance:
      extra === null || prepaid === null
        ? null
        : facts.vat_filed + extra + prepaid,
  };
  const forms: FormSet[] = [
    ...(facts.euer ? [euerSheets(input, 'Buchungen und Angaben')] : []),
    ...(rules.income_tax === 'owner' ? [ownerForm(input)] : []),
    ...(rules.income_tax === 'partners' ? [assessmentForm(input)] : []),
    ...(corporate
      ? [
          body && separate
            ? separateTaxForm({
                ...input,
                taxes,
                body,
                separate: separate.income,
                allowance: rules.allowances.corporate,
              })
            : bodyTaxForm({
                ...input,
                taxes,
                charity,
                allowance: rules.allowances.corporate,
              }),
        ]
      : []),
    ...(trade && taxes && form
      ? [
          tradeTaxForm({
            period,
            company,
            traits: rules,
            statements: cashStatements(accounts, form),
            taxes,
            answers,
            profit_source: corporate
              ? 'Anlage EÜR Zeile 23 und 76'
              : special
                ? 'Anlage EÜR und Sonderbetriebsergebnis'
                : 'Anlage EÜR Zeile 98',
          }),
        ]
      : []),
    ...(rules.income_tax === 'none' && facts.vat_status !== 'regular'
      ? []
      : [
          vatForm({
            period,
            method: facts.vat_method,
            status: facts.vat_status,
            vat,
            issues: facts.vat_issues,
          }),
        ]),
  ];

  const items = cashWorkList({
    facts,
    profit,
    register,
    shares: shares ?? [],
    taxes,
    trade,
    questions,
    vat,
    issues,
    separate: separate?.income,
  });
  const accountsReady = items.every((i) => i.status !== 'open');
  const packages = cashPackages({
    facts,
    forms,
    taxes,
    trade,
    profit,
    accounts_ready: accountsReady,
    supervision,
  });
  const strip = <T extends object, K extends keyof T>(
    value: T | null,
    key: K,
  ): Omit<T, K> | null => {
    if (!value) return null;
    const { [key]: dropped, ...rest } = value;
    void dropped;
    return rest;
  };
  const base = {
    period,
    company,
    profit,
    asset_schedule: schedule,
    // The people stay visible while the entered shares do not add up yet.
    partners:
      shares ?? partnerResults(profit!.profit, facts.partners, []) ?? [],
    answers,
  };
  return {
    kind: 'cash',
    version: CASH_CLOSING_VERSION,
    ...base,
    rules,
    register,
    withdrawals: facts.withdrawals,
    contributions: facts.contributions,
    taxes,
    charity: strip(charity, 'report'),
    ...(body && separate
      ? {
          body: { ...strip(body, 'report')!, separate: separate.income },
          proposals: withheldTaxProposals(
            {
              ...period,
              chart: new Set(Object.keys(facts.asset_names)),
              booked: new Map(
                (facts.closing_entries ?? []).map((e) => [
                  e.document_number,
                  e,
                ]),
              ),
            },
            withheldOpen,
          ),
        }
      : {}),
    community: strip(facts.community, 'reports'),
    questions,
    entries: facts.entries,
    partner_amounts: facts.partner_amounts,
    asset_groups: facts.asset_groups,
    items,
    forms,
    packages,
    reports: cashReports(facts, { ...base, separate: separate?.income }),
    signature: charity
      ? {
          label: 'Kassenbericht',
          title: 'Kassenbericht unterschreiben und ablegen',
          text: 'Drucke den Kassenbericht. Vorstand und Kassenprüfer unterschreiben, dann hochladen.',
          document: 'kassenbericht.pdf',
        }
      : body
        ? body.members
          ? {
              label: 'Rechenschaftsbericht',
              title: 'Rechenschaftsbericht unterschreiben und ablegen',
              text: 'Drucke den Rechenschaftsbericht. Der Vorstand unterschreibt, dann hochladen.',
              document: 'rechenschaftsbericht.pdf',
            }
          : {
              label: 'Jahresrechnung',
              title: 'Jahresrechnung unterschreiben und ablegen',
              text: 'Drucke die Jahresrechnung. Der Vorstand unterschreibt, dann hochladen.',
              document: 'jahresrechnung.pdf',
            }
        : null,
    accounts_ready: accountsReady,
    submission_ready:
      accountsReady && packages.every((p) => !p.needed || p.ready),
  };
}

const WORDING = new Set(['label', 'basis', 'text', 'title']);

/** What a frozen version states; a new wording does not make it stale. */
export function cashClosingFacts(c: CashClosing): Record<string, unknown> {
  const facts = {
    kind: c.kind,
    period: c.period,
    company: c.company,
    rules: c.rules,
    profit: c.profit,
    register: c.register,
    asset_schedule: c.asset_schedule,
    withdrawals: c.withdrawals,
    contributions: c.contributions,
    partners: c.partners,
    taxes: c.taxes,
    charity: c.charity,
    body: c.body,
    community: c.community,
    answers: c.answers,
    entries: c.entries,
    partner_amounts: c.partner_amounts,
    asset_groups: c.asset_groups,
    // The company data stand above. A stricter check of them must not make a
    // signed version stale.
    items: c.items
      .filter((i) => i.key !== 'company')
      .map((i) => [i.key, i.status]),
    packages: c.packages.map((p) => [p.key, p.needed]),
  };
  return JSON.parse(
    JSON.stringify(facts, (key, value: unknown) =>
      WORDING.has(key) ? undefined : value,
    ),
  ) as Record<string, unknown>;
}
