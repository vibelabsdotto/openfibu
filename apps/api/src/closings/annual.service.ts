import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import {
  composeClosing,
  earlierYears,
  type AnnualClosing,
  type ClosingFacts,
  type Resolution,
} from '../annual-accounts/closing';
import {
  composeCashClosing,
  isCashClosing,
  type CashClosing,
} from '../annual-accounts/cash-closing';
import { ASSET_GROUPS, entriesFor } from '../annual-accounts/cash-profit';
import { CASH_QUESTION_LIST } from '../annual-accounts/cash-questions';
import { CASH_ITEM_GROUPS } from '../annual-accounts/cash-worklist';
import type { EarlierYears } from '../annual-accounts/closing-taxes';
import type { TaxAdjustment, TaxMissing } from '../annual-accounts/taxes';
import { closingPrefix, type Deferral } from '../annual-accounts/proposals';
import {
  answerProblems,
  QUESTION_GROUPS,
  type Answers,
} from '../annual-accounts/questions';
import {
  annualStatements,
  type AccountBalance,
} from '../annual-accounts/statements';
import {
  partnerShares,
  sameTradeLines,
  splitByPartner,
} from '../annual-accounts/partner-balances';
import { elsterTaxNumber } from '../annual-accounts/tax-number';
import { overrideProblem } from '../annual-accounts/taxonomy';
import {
  capitalName,
  closingTraits,
  hasPartners,
  hasShares,
  isCorporateTaxed,
  isDirect,
  paysTradeTax,
  type ClosingTraits,
} from '../annual-accounts/traits';
import { itemGroups, type StoredItem } from '../annual-accounts/worklist';
import { accountMovements } from '../appropriations/capital-development';
import { BilanzService } from '../bilanz/bilanz.service';
import { writeAudit, type DbExecutor } from '../common/audit';
import { bookingControls } from '../common/booking-evidence';
import type { UstvaSums } from '../common/tax';
import { readOwnCompany } from '../common/own-company';
import { currentTenant, tenantId } from '../common/tenant';
import { workflowRecordFilter } from '../common/workflow-removal';
import { DatabaseService } from '../database/database.service';
import {
  type CompanyPartner,
  type CompanyProfile,
  LegalFormsService,
  today,
} from '../legal-forms/legal-forms.service';
import {
  assessmentOf,
  yearLinks,
  type YearLinks,
} from '../legal-forms/assessment';
import {
  explainingProfile,
  addDays,
  fiscalYearRange,
  fiscalYears,
  pickFiscalYear,
  previousFiscalYear,
  profileAt,
  taxProperties,
  type FiscalYear,
} from '../legal-forms/profile';
import { closingDates, holidayState } from '../deadlines/rules';
import { resolutionFields } from './resolution-text';
import { partnerAccounts } from '../legal-forms/accounts';
import { profileForm } from '../legal-forms/catalogue';
import type { LegalForm } from '../legal-forms/types';
import { canBeAdjusted } from '../annual-accounts/taxonomy';
import { toMinor } from '../money';
import { ustvaOfficialForm2026 } from '../ustva/official-form-2026';
import { UstvaService } from '../ustva/ustva.service';
import {
  cashSupport,
  noProfile,
  unsupported,
  type AnnualUnsupported,
} from './annual-support';
import { cashFacts } from './cash-facts';
import { closingEntries } from './closing-sources';
import { sourceFindings } from './source-findings';
import { readMonthlyTaxReport } from '../invoices/monthly-services/reporting';
import { charityFacts } from './charity-facts';
import type { ClosingInputDto, ClosingItemDto } from './dto';

type Row = Record<string, unknown>;
/** A fiscal year by the calendar year it ends in; its last day decides where
 * two end in the same one. */
export interface ClosingKey {
  year: number;
  ends_on?: string;
}
const partOf = (range: Pick<FiscalYear, 'part'>): number => range.part ?? 0;

export interface LoadedClosing {
  supported: true;
  annual: AnnualClosing | CashClosing;
  /** The same closing with these fingerprints confirmed, without reading
   * anything again. */
  confirmed(
    fingerprints: ReadonlyMap<string, string>,
  ): AnnualClosing | CashClosing;
}
export type AnnualLoad = LoadedClosing | AnnualUnsupported;

/** `compose` is pure, so a confirmation needs no second reading. */
function loadedClosing<F extends { items: StoredItem[] }>(
  facts: F,
  compose: (facts: F) => AnnualClosing | CashClosing,
): LoadedClosing {
  return {
    supported: true,
    annual: compose(facts),
    confirmed: (fingerprints) =>
      compose({
        ...facts,
        items: facts.items.map((i) => ({
          ...i,
          confirmed: fingerprints.get(i.key) ?? i.confirmed,
        })),
      }),
  };
}

const withoutBalance = () =>
  new ConflictException({
    error: 'closing_without_balance_sheet',
    message:
      'Das gibt es nur mit Bilanz. Was in keiner Zahlung steht, trägst du unter „euer_lines“ ein.',
  });

/** Which companies the guided closing covers. Asked by property, never by a
 * single legal form. */
export function annualSupport(
  profile: CompanyProfile,
  form: LegalForm,
  profiles: CompanyProfile[],
  range: FiscalYear,
): AnnualUnsupported | null {
  if (profile.profit_method !== 'balance')
    return cashSupport(profile, form, profiles, range);
  if (form.capital === 'mutual')
    return unsupported(
      'insurance_unsupported',
      'Versicherer bilanzieren nach der RechVersV mit eigenen Formblättern (§ 341a HGB). Die gibt es hier noch nicht.',
    );
  if (form.capital === 'community')
    return unsupported(
      'legal_form_unsupported',
      `Der geführte Abschluss ist für ${form.label} noch nicht da.`,
    );
  return null;
}

/** VAT fields the annual return does not list yet. A value in one of them
 * keeps the return open instead of being left out. */
const UNLISTED_VAT = {
  kz35_basis_other: 'Umsätze zu anderen Steuersätzen',
  kz36_tax_other: 'Steuer zu anderen Steuersätzen',
  kz87_basis_zero: 'Umsätze zu 0 %',
  kz41_eu_supply: 'Lieferungen in die EU',
  kz43_export: 'Ausfuhren und andere steuerfreie Umsätze mit Vorsteuerabzug',
  kz89_acquisition_basis: 'Einkäufe aus der EU',
  kz93_acquisition_basis_7: 'Einkäufe aus der EU zu 7 %',
  kz90_acquisition_basis_zero: 'Einkäufe aus der EU zu 0 %',
  kz95_acquisition_basis_other: 'Einkäufe aus der EU zu anderen Sätzen',
  kz61_input_eu_acquisition: 'Vorsteuer aus Einkäufen in der EU',
  kz62_input_eu_import: 'Einfuhrumsatzsteuer',
  exempt_review_sum: 'Steuerfreie Umsätze',
} as const satisfies Partial<Record<keyof UstvaSums, string>>;

/** Percent with up to four places, as text for forms. */
const percent = (part: number, whole: number): string =>
  String(Math.round((part / whole) * 1_000_000) / 10_000);

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (value: unknown): value is string =>
  typeof value === 'string' &&
  DATE.test(value) &&
  !Number.isNaN(Date.parse(value)) &&
  new Date(value).toISOString().slice(0, 10) === value;

/** Live state of a fiscal year from booked data, and its inputs. */
@Injectable()
export class AnnualService {
  /** Transactions of `read`. A writing one has rows only it can see. */
  private readonly reading = new WeakSet<DbExecutor>();

  constructor(
    private readonly database: DatabaseService,
    private readonly legalForms: LegalFormsService,
  ) {}

  /** Repeatable read, so that every figure belongs to the same moment. */
  read<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
    return this.database.db.transaction(
      (tx) => {
        this.reading.add(tx);
        return fn(tx);
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  /** `beforeVersion`: packages handed in with this or a later version of the
   * closing are not a reason to mark the files as corrected. */
  async load(
    tx: DbExecutor,
    key: ClosingKey,
    beforeVersion: number,
  ): Promise<AnnualLoad> {
    const profiles = await this.legalForms.profiles(tx);
    if (!profiles.length)
      return noProfile(
        'Es fehlt das Unternehmensprofil. Trage unter Einstellungen, Unternehmen die Unternehmensform ein. Danach geht der Jahresabschluss.',
      );
    const range = pickFiscalYear(profiles, key.year, key.ends_on);
    if (!range)
      return unsupported(
        'no_fiscal_year',
        key.ends_on
          ? `Am ${key.ends_on.split('-').reverse().join('.')} endet kein Geschäftsjahr dieses Unternehmens.`
          : `${key.year} endet kein Geschäftsjahr dieses Unternehmens.`,
      );
    const profile = profileAt(profiles, range.to);
    const form = profileForm(profile);
    if (!profile || !form)
      return noProfile(
        `Für ${key.year} ist keine Unternehmensform eingetragen. Trage unter Einstellungen, Unternehmen einen Stand ein, der ${key.year} schon gilt.`,
      );
    const reason = annualSupport(profile, form, profiles, range);
    if (reason) return reason;
    if (profile.profit_method !== 'balance') {
      if (assessmentOf(profiles, range).years.length > 1)
        return unsupported(
          'fiscal_year_unsupported',
          `${range.year} enden zwei Geschäftsjahre, die zusammen besteuert werden. Ohne Bilanz kann der geführte Abschluss das noch nicht.`,
        );
      const { base, inputs } = await this.base(
        tx,
        range,
        profiles,
        profile,
        form,
        beforeVersion,
        () => Promise.resolve(null),
      );
      return loadedClosing(
        await cashFacts({
          tx,
          database: this.adapter(tx),
          range,
          profile,
          form,
          base,
          inputs,
        }),
        composeCashClosing,
      );
    }
    // Fiscal years of one assessment build on each other.
    const { years } = assessmentOf(profiles, range);
    const before = years[years.findIndex((y) => y.to === range.to) - 1];
    const loaded = before
      ? await this.load(tx, { year: before.year, ends_on: before.to }, 99_999)
      : null;
    if (loaded && !loaded.supported) return loaded;
    const earlier = loaded?.supported ? loaded.annual : null;
    if (earlier && isCashClosing(earlier))
      return unsupported(
        'profit_method_unsupported',
        'Die Zeit davor wird zusammen besteuert, hat aber keine Bilanz. Das kann der geführte Abschluss nicht verbinden.',
      );
    const facts = await this.facts(
      tx,
      range,
      earlier && earlierYears(earlier),
      profiles,
      profile,
      form,
      beforeVersion,
    );
    return loadedClosing(facts, composeClosing);
  }

  private async facts(
    tx: DbExecutor,
    range: FiscalYear,
    earlier: EarlierYears | null,
    profiles: CompanyProfile[],
    profile: CompanyProfile,
    form: LegalForm,
    beforeVersion: number,
  ): Promise<ClosingFacts> {
    const tid = tenantId();
    const { year, from, to } = range;
    const part = partOf(range);
    const prefix = closingPrefix(range);
    const links = yearLinks(profiles, range);
    const bilanz = BilanzService.onSnapshot(this.adapter(tx));
    const foundingYear = profile.founded_on === from;
    const previousRange = foundingYear
      ? null
      : previousFiscalYear(profiles, range);
    const { base, traits, everyone, partners, inputs, beside } =
      await this.base(
        tx,
        range,
        profiles,
        profile,
        form,
        beforeVersion,
        async () => ({
          trial: await bilanz.trialBalance(to),
          opening: await bilanz.trialBalance(addDays(from, -1)),
          previous:
            previousRange &&
            (await bilanz.trialBalance(addDays(previousRange.from, -1))),
          founding: foundingYear ? await bilanz.trialBalance(from) : null,
          entries: await bilanz.partnerEntries(to),
        }),
      );
    const { trial, opening, previous, founding, entries } = beside;
    const rows = async (query: ReturnType<typeof sql>) =>
      (await tx.execute(query)).rows as Row[];
    const frozen = await frozenYear(tx, range);
    const archived = previousRange && (await frozenYear(tx, previousRange));
    const oppositeAt = (day: string) => partnerShares(entries, day).opposite;
    const atStart = oppositeAt(addDays(from, -1));
    const balances = shownLines(
      merge(trial.accounts, opening.accounts),
      atStart,
      oppositeAt(to),
      frozen,
    );
    const previousBalances =
      previousRange && previous
        ? shownLines(
            merge(opening.accounts, previous.accounts),
            oppositeAt(addDays(previousRange.from, -1)),
            atStart,
            archived,
          )
        : null;
    // The first day of the company, or the day before its winding up began.
    const windingUp =
      links.liquidation?.own_years === true && links.liquidation.begins;
    const openingDay =
      founding || windingUp
        ? splitByPartner(
            merge((founding ?? opening).accounts, []),
            new Map(),
            founding ? oppositeAt(from) : atStart,
          ).map((a) => ({ number: a.number, name: a.name, balance: a.closing }))
        : null;

    // Who left during the year still gets a part of its result.
    const owners = closingOwners(traits, everyone, range);
    const previousInputs = previousRange
      ? await this.inputs(tx, previousRange)
      : {};
    const twelveMonths =
      range.short && !foundingYear && traits.size_classes
        ? annualStatements(
            merge(
              trial.accounts,
              (await bilanz.trialBalance(yearBefore(to))).accounts,
            ),
          ).totals.revenue
        : null;
    const booked = await closingEntries(tx, prefix);
    // The use of the result can hold the legal reserve and the resolution
    // already. Both screens then show the same entries, never a second one.
    const [reserveDraft] = await rows(
      sql`select min(b.id::text) as id, sum(b.amount) as amount from bookings b
        join chart_of_accounts d on d.tenant_id=b.tenant_id and d.id=b.coa_id and d.number='7765'
        join chart_of_accounts c on c.tenant_id=b.tenant_id and c.id=b.counter_coa_id and c.number='2930'
        where b.tenant_id=${tid} and b.type='entry' and b.reversal_of is null and b.status='draft'
          and b.booking_date between ${from}::date and ${to}::date
          and coalesce(b.document_number,'') not like ${`${prefix}%`}
          and ${workflowRecordFilter('booking', sql`b.id`)}`,
    );
    const [used] = await rows(
      sql`select coalesce(sum(b.amount) filter (where c.number between '2930' and '2969'),0) as other_reserves,
          coalesce(sum(b.amount) filter (where c.number not between '2930' and '2969'),0) as distribution
        from profit_appropriations a
        join profit_appropriation_bookings l on l.tenant_id=a.tenant_id and l.appropriation_id=a.id
        join bookings b on b.tenant_id=l.tenant_id and b.id=l.booking_id
        join chart_of_accounts d on d.tenant_id=b.tenant_id and d.id=b.coa_id and d.number='2970'
        join chart_of_accounts c on c.tenant_id=b.tenant_id and c.id=b.counter_coa_id
        where a.tenant_id=${tid} and a.fiscal_year=${year} and a.fiscal_year_part=${part} and a.status='posted' and a.reversal_of is null`,
    );
    const booked2970 = {
      other_reserves: Number(used.other_reserves),
      distribution: Number(used.distribution),
    };
    const resolved = booked2970.other_reserves + booked2970.distribution > 0;
    const locked = await rows(
      sql`select period from accounting_periods where tenant_id=${tid} and locked
        and period between ${from.slice(0, 7)} and ${to.slice(0, 7)} order by period`,
    );
    const statements = archived?.statements;
    const deferrals = (data: Row | undefined): Deferral[] | null =>
      data
        ? (data.items as Deferral[]).map((d) => ({
            ...d,
            amount: toMinor(d.amount),
          }))
        : null;
    const resolution = inputs.resolution as
      | (Omit<Resolution, 'other_reserves' | 'distribution'> & {
          other_reserves: number;
          distribution: number;
        })
      | undefined;
    const listed = await this.formPartners(
      tx,
      // Members of a cooperative or an association are not listed.
      hasShares(traits)
        ? partners.filter((p) => p.role === 'shareholder')
        : isDirect(traits)
          ? everyone.filter((p) =>
              [...owners, ...(earlier?.partner_income ?? [])].some(
                (o) => o.id === p.id,
              ),
            )
          : [],
      profile,
    );
    return {
      ...base,
      company_issues: [
        ...base.company_issues,
        ...partnerGaps(listed, hasShares(traits)),
      ],
      traits,
      owners,
      owners_changed:
        !foundingYear &&
        everyone.some(
          (p) =>
            owners.some((o) => o.id === p.id) &&
            ((p.joined_on && p.joined_on > from) ||
              (p.left_on && p.left_on < to)),
        ),
      capital_movements: isDirect(traits)
        ? accountMovements({
            from,
            to,
            founding: foundingYear,
            owners,
            postings: [...(await bilanz.accountPostings(to)).postings.values()]
              .flat()
              .filter((p) => p.account.startsWith('2')),
          })
        : [],
      unassigned_capital: unassignedCapital(
        traits,
        owners.filter((o) => !o.left),
        balances,
      ),
      reserve_rule: {
        rate: profile.reserve_rate,
        minimum:
          profile.reserve_minimum === null
            ? null
            : toMinor(profile.reserve_minimum),
        cap_rate: profile.reserve_cap_rate,
      },
      charity: traits.charitable
        ? await charityFacts({
            tx,
            database: this.adapter(tx),
            legalForms: this.legalForms,
            bilanz,
            profiles,
            range,
          })
        : null,
      previous_period: previousRange && {
        from: previousRange.from,
        to: previousRange.to,
      },
      links,
      earlier,
      revenue_twelve_months: twelveMonths,
      partners: listed,
      share_capital:
        profile.share_capital === null ? null : toMinor(profile.share_capital),
      // § 267 Abs. 4 HGB: the class that applied last year.
      stored_size: profile.size_class ?? archived?.size_class ?? null,
      balances,
      partner_gaps: [...partnerShares(entries, to).unassigned].map(
        ([number, amount]) => ({
          number,
          name: balances.find((a) => a.number === number)?.name ?? '',
          amount,
        }),
      ),
      previous_balances: previousBalances,
      opening_day: openingDay,
      chart: trial.accounts.map((a) => a.number),
      foreign_currency: trial.skipped_foreign,
      booked: [
        ...booked,
        ...(typeof reserveDraft.id === 'string'
          ? [
              {
                id: reserveDraft.id,
                status: 'draft',
                amount: Number(reserveDraft.amount),
                document_number: `${prefix}RUECKLAGE`,
                elsewhere: true,
              },
            ]
          : []),
      ],
      locked_periods: locked.map((l) => String(l.period)),
      adjustments: inputs.adjustments
        ? (inputs.adjustments.items as TaxAdjustment[]).map((a) => ({
            label: a.label,
            amount: toMinor(a.amount),
            ...(a.position ? { position: a.position } : {}),
            ...(a.earlier ? { earlier: toMinor(a.earlier) } : {}),
          }))
        : null,
      account_positions: (inputs.account_positions ?? {}) as Record<
        string,
        string
      >,
      deferrals: deferrals(inputs.deferrals),
      previous_deferrals: deferrals(previousInputs.deferrals) ?? [],
      resolution: resolution
        ? {
            ...resolution,
            // A booked resolution counts, not a second set of figures.
            ...(resolved
              ? booked2970
              : {
                  other_reserves: toMinor(resolution.other_reserves),
                  distribution: toMinor(resolution.distribution),
                }),
          }
        : null,
      previous_closing: statements
        ? { assets: statements.totals.assets, equity: statements.equity.total }
        : null,
    };
  }

  /** Every reader works inside the given transaction. A preview that opens its
   * own would end this one, so it runs in the same. */
  private adapter(tx: DbExecutor): DatabaseService {
    const db: DbExecutor = new Proxy(tx, {
      get(target, key) {
        if (key === 'transaction')
          return (fn: (inner: DbExecutor) => unknown) => fn(db);
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === 'function'
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });
    return new Proxy(this.database, {
      get(_target, key) {
        if (key === 'db') return db;
        throw new Error('annual_closing_requires_transaction_adapter');
      },
    });
  }

  /** What every closing needs, with or without a balance sheet. `readBeside`
   * is read while the controls run, the longest question of all. */
  private async base<T>(
    tx: DbExecutor,
    range: FiscalYear,
    profiles: CompanyProfile[],
    profile: CompanyProfile,
    form: LegalForm,
    beforeVersion: number,
    readBeside: () => Promise<T>,
  ) {
    const tid = tenantId();
    const { year, from, to } = range;
    const adapter = this.adapter(tx);
    const ustva = new UstvaService(adapter);
    const everyone = await this.legalForms.partners(tx);
    const partners = everyone.filter(
      (p) =>
        p.role !== 'silent' &&
        // The last day still counts, as everywhere else.
        (!p.left_on || p.left_on >= to) &&
        (!p.joined_on || p.joined_on <= to),
    );
    const traits = closingTraits(profile, form);
    const { company, issues } = await this.company(
      ustva,
      profile,
      form,
      traits,
      partners,
    );
    const register = await new BilanzService(adapter).assetRegister(range);
    const inputs = await this.inputs(tx, range);
    const links = yearLinks(profiles, range);
    const part = partOf(range);
    const readFigures = async () => ({
      vat: await this.vat(tx, ustva, profile, links.vat),
      beside: await readBeside(),
    });
    const readControls = (db: DbExecutor) => bookingControls(db, tid, to);
    const [{ vat, beside }, controls] = this.reading.has(tx)
      ? await this.database.readTogether(tx, readFigures, readControls)
      : [await readFigures(), await readControls(tx)];
    const rows = async (query: ReturnType<typeof sql>) =>
      (await tx.execute(query)).rows as Row[];
    const drafts = await rows(
      sql`select b.id, b.booking_date::text as day, d.number as debit, c.number as credit
        from bookings b
        left join chart_of_accounts d on d.tenant_id=b.tenant_id and d.id=b.coa_id
        left join chart_of_accounts c on c.tenant_id=b.tenant_id and c.id=b.counter_coa_id
        where b.tenant_id=${tid} and b.type='entry' and b.status='draft'
          and b.booking_date<=${to}::date and ${workflowRecordFilter('booking', sql`b.id`)}`,
    );
    const monthly = await readMonthlyTaxReport(
      tx,
      { tenant_id: tid, actor: currentTenant().email },
      from,
      to,
      'soll',
    );
    const { findings } = await sourceFindings(tx, to, controls, monthly);
    // Drafts are counted on their own, their open points come with posting.
    const draftIds = new Set(drafts.map((d) => String(d.id)));
    const items = await rows(
      sql`select item_key, status, reason from closing_items
        where tenant_id=${tid} and year=${year} and part=${part} order by item_key`,
    );
    const submitted = await rows(
      sql`select distinct s.kind from closing_submissions s
        join closing_records c on c.tenant_id=s.tenant_id and c.id=s.closing_id
        where s.tenant_id=${tid} and c.year=${year} and c.part=${part} and c.version<${beforeVersion}
        order by s.kind`,
    );
    const confirmations = (inputs.confirmations ?? {}) as Record<
      string,
      string
    >;
    const properties = taxProperties(profile)!;
    const [frozen] = await rows(
      sql`select c.snapshot->'annual'->'taxes'->>'rules_version' as rules
        from closing_records c where c.tenant_id=${tid} and c.year=${year} and c.part=${part}
          and c.snapshot->>'artifact_type'='annual-close'
          and not exists(select 1 from closing_events e where e.tenant_id=c.tenant_id
            and e.closing_id=c.id and e.type='rejected')
        order by c.version desc limit 1`,
    );
    const base = {
      frozen_tax_rules: (frozen?.rules ?? null) as string | null,
      period: { ...range, founding_year: profile.founded_on === from },
      company,
      company_issues: issues,
      trade_tax_rate: profile.trade_tax_rate,
      allowances: {
        corporate: toMinor(properties.corporate_tax_allowance),
        trade: toMinor(properties.trade_tax_allowance),
      },
      dates: closingDates(
        {
          today: today(),
          profiles,
          state: holidayState(profiles, today()),
        },
        range,
        links,
      ),
      assets: register.assets
        .filter((a) => !a.acquisition_pending)
        .map((a) => {
          const raw = a as unknown as Row;
          return {
            account: String(raw.fixed_account),
            cost: a.cost,
            acquired_at: a.acquired_at,
            disposed_at: a.disposal_pending ? null : a.disposed_at,
            depreciation_year: Number(raw[`depreciation_${year}`]),
            depreciation_total: a.depreciation_cumulative,
          };
        }),
      asset_issues: assetTexts(register, false),
      asset_gaps: assetTexts(register, true),
      assets_pending: register.assets
        .filter((a) => a.pending_depreciation_years.length)
        .map((a) => {
          const raw = a as unknown as Row;
          return {
            id: String(raw.id),
            name: String(raw.name),
            years: a.pending_depreciation_years,
            drafted: a.pending_journal_depreciation_years,
          };
        }),
      drafts: drafts.length,
      draft_accounts: drafts
        .filter((d) => String(d.day) >= from)
        .map((d) => ({
          debit: typeof d.debit === 'string' ? d.debit : '',
          credit: typeof d.credit === 'string' ? d.credit : '',
        })),
      source_issues: findings
        .map((f) => ({
          message: f.action,
          ids: f.ids.filter((id) => !draftIds.has(id)),
        }))
        .filter((f) => f.ids.length > 0)
        .map((f) => ({ ...f, count: f.ids.length })),
      vat_status: profile.vat_status,
      vat_method: profile.vat_method,
      vat_special_prepayment:
        profile.vat_extension && profile.vat_period === 'monthly',
      ...vat,
      answers: (inputs.answers ?? {}) as Answers,
      items: items.map((i): StoredItem => ({
        key: String(i.item_key),
        status: i.status as StoredItem['status'],
        reason: String(i.reason),
        confirmed: confirmations[String(i.item_key)] ?? null,
      })),
      submitted: submitted.map((s) => String(s.kind)),
    };
    return { base, traits, everyone, partners, inputs, beside };
  }

  private async company(
    ustva: UstvaService,
    profile: CompanyProfile,
    form: LegalForm,
    traits: ClosingTraits,
    partners: CompanyPartner[],
  ): Promise<{ company: ClosingFacts['company']; issues: TaxMissing[] }> {
    const issues: TaxMissing[] = [];
    const own = await ustva.ownCompany().catch((error: unknown) => {
      if (!(error instanceof BadRequestException)) throw error;
      issues.push({
        code: 'own_company',
        message:
          'Die eigene Firma mit Anschrift fehlt oder ist mehrfach angelegt.',
      });
      return null;
    });
    const need = (value: unknown, code: string, message: string) => {
      if (value === null || value === undefined || value === '')
        issues.push({ code, message });
    };
    const managers = signatories(profile, form, traits, partners, own?.name);
    if (own) {
      need(own.street, 'street', 'Die Straße der Firma fehlt.');
      need(own.zip, 'zip', 'Die Postleitzahl der Firma fehlt.');
      if (own.zip && !/^\d{5}$/.test(own.zip))
        issues.push({
          code: 'zip',
          message: 'Die Postleitzahl der Firma braucht fünf Ziffern.',
        });
      need(own.city, 'city', 'Der Ort der Firma fehlt.');
    }
    need(profile.founded_on, 'founded_on', 'Das Gründungsdatum fehlt.');
    if (
      form.letterhead.fields.includes('registered_office') ||
      traits.publication ||
      isCorporateTaxed(traits)
    )
      need(profile.registered_office, 'office', 'Der Sitz fehlt.');
    if (form.register_required) {
      need(profile.register_court, 'court', 'Das Registergericht fehlt.');
      need(profile.register_number, 'number', 'Die Registernummer fehlt.');
    }
    need(profile.tax_office, 'tax_office', 'Das Finanzamt fehlt.');
    if (paysTradeTax(traits)) {
      need(profile.municipality, 'municipality', 'Die Gemeinde fehlt.');
      need(
        profile.trade_tax_rate,
        'trade_tax_rate',
        'Der Hebesatz der Gemeinde fehlt.',
      );
    }
    if (!managers.length)
      issues.push({
        code: 'management',
        message: `${form.organs.management ?? 'Der Name des Inhabers'} fehlt.`,
      });
    const missingRoles = form.partner_roles.filter(
      (rule) =>
        rule.min > 0 &&
        rule.role !== 'owner' &&
        partners.filter((p) => p.role === rule.role).length <
          // One entry shows that the list is kept.
          (isDirect(traits) ? rule.min : 1),
    );
    const capital = capitalName(traits);
    const holders = partners.filter((p) => p.role === 'shareholder');
    if (missingRoles.length)
      issues.push({
        code: 'partners',
        message: `Die ${missingRoles.map((m) => m.label_plural).join(' und ')} fehlen.`,
      });
    else if (
      capital !== null &&
      holders.length &&
      profile.share_capital !== null &&
      holders.reduce((a, p) => a + toMinor(p.contribution), 0) !==
        toMinor(profile.share_capital)
    )
      issues.push({
        code: 'partner_shares',
        message: `Die Anteile der ${
          form.partner_roles.find((r) => r.role === 'shareholder')
            ?.label_plural ?? 'Gesellschafter'
        } ergeben zusammen nicht das ${capital}.`,
      });
    return {
      company: {
        name: own?.name ?? '',
        street: own?.street ?? '',
        zip: own?.zip ?? '',
        city: own?.city ?? '',
        phone: own?.phone ?? '',
        email: own?.email ?? '',
        registered_office: profile.registered_office,
        register_court: profile.register_court,
        register_number: [profile.register_type, profile.register_number]
          .filter(Boolean)
          .join(' ')
          // The number may already carry the type.
          .replace(/^(\w+) \1\b/, '$1'),
        legal_form: form.label,
        legal_form_key: form.key,
        tax_office: profile.tax_office,
        municipality: profile.municipality,
        managers,
        management_label: profile.in_liquidation
          ? form.reserve === 'aktg'
            ? 'Abwickler'
            : 'Liquidator'
          : (form.organs.management ?? 'Inhaber'),
        shareholder_label: form.organs.partners ?? 'Gesellschafter',
        assembly: form.organs.assembly,
      },
      issues,
    };
  }

  private async formPartners(
    tx: DbExecutor,
    partners: CompanyPartner[],
    profile: CompanyProfile,
  ): Promise<ClosingFacts['partners']> {
    const result = await tx.execute(
      sql`select distinct on (contact_id) contact_id, street, zip, city
        from contact_addresses where tenant_id=${tenantId()}
        order by contact_id, case when kind='billing' then 0 else 1 end, id`,
    );
    const addresses = new Map(
      (result.rows as Row[]).map((a) => [
        String(a.contact_id),
        [a.street, [a.zip, a.city].filter(Boolean).join(' ')]
          .filter(Boolean)
          .join(', '),
      ]),
    );
    const capital =
      profile.share_capital ?? partners.reduce((a, p) => a + p.contribution, 0);
    return partners.map((p) => ({
      name: p.name,
      address: (p.contact_id && addresses.get(p.contact_id)) || '',
      contribution: toMinor(p.contribution),
      share_percent: capital ? percent(p.contribution, capital) : '',
      joined_on: p.joined_on,
    }));
  }

  private async vat(
    tx: DbExecutor,
    ustva: UstvaService,
    profile: CompanyProfile,
    range: YearLinks['vat'],
  ): Promise<Pick<ClosingFacts, 'vat' | 'vat_filed' | 'vat_issues'>> {
    if (profile.vat_status !== 'regular' || !range)
      return { vat: null, vat_filed: 0, vat_issues: [] };
    const { year, from, to } = range;
    if (year !== 2026)
      return {
        vat: null,
        vat_filed: 0,
        vat_issues: [
          {
            code: 'vat_year_unsupported',
            message: `Für ${year} ist die Berechnung der Umsatzsteuer noch nicht hinterlegt.`,
          },
        ],
      };
    const quarters: UstvaSums[] = await ustva.previews(
      [1, 2, 3, 4].map((q) => `${year}-Q${q}`),
      profile.vat_method,
    );
    const sum = (key: keyof UstvaSums['locked_totals']) =>
      quarters.reduce((a, q) => a + (q[key] ?? 0), 0);
    const exempt = sum('kz48_exempt_basis');
    const rent = sum('kz48_rent_basis');
    const issues: TaxMissing[] = quarters.flatMap((q) =>
      q.blocking_issues.map((i) => ({
        code: i.reason,
        message:
          i.message ??
          `Umsatzsteuer ${q.period}: Buchung ${i.id} klären (${i.reason}).`,
      })),
    );
    const foreign = quarters.reduce((a, q) => a + q.skipped_foreign, 0);
    if (foreign)
      issues.push({
        code: 'vat_foreign_currency',
        message: `${foreign} Buchungen in fremder Währung fehlen in der Umsatzsteuer.`,
      });
    for (const [key, label] of Object.entries(UNLISTED_VAT))
      if (quarters.some((q) => q[key as keyof typeof UNLISTED_VAT] !== 0))
        issues.push({
          code: `vat_line_unsupported:${key}`,
          message: `${label} sind gebucht. Diese Zeile der Jahreserklärung wird noch nicht erstellt.`,
        });
    const expected =
      profile.vat_period === 'yearly'
        ? []
        : Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0'))
            .filter(
              (m) =>
                `${year}-${m}` >= from.slice(0, 7) &&
                `${year}-${m}` <= to.slice(0, 7),
            )
            .map((m) =>
              profile.vat_period === 'monthly'
                ? `${year}-${m}`
                : `${year}-Q${Math.ceil(Number(m) / 3)}`,
            )
            .filter((p, i, all) => all.indexOf(p) === i);
    const result = await tx.execute(
      sql`select distinct on (f.period) f.period, f.snapshot from filing_records f
        where f.tenant_id=${tenantId()} and f.kind='ustva' and f.period like ${`${year}-%`}
          and (select e.type from filing_events e where e.tenant_id=f.tenant_id and e.filing_id=f.id
            order by e.created_at desc, e.id desc limit 1) in ('submitted','accepted')
        order by f.period, f.version desc`,
    );
    const filed = new Map(
      (result.rows as Row[]).map((f) => [
        String(f.period),
        ustvaOfficialForm2026(
          f.snapshot as Parameters<typeof ustvaOfficialForm2026>[0],
        )?.fields.find((x) => x.kz === '83')?.minor,
      ]),
    );
    const known = expected.filter((p) => filed.get(p) !== undefined);
    return {
      vat: {
        basis_19: sum('kz81_basis_19'),
        tax_19: sum('kz81_tax_19'),
        basis_7: sum('kz86_basis_7'),
        tax_7: sum('kz86_tax_7'),
        eu_b2b_services: sum('kz21_eu_b2b_service_basis'),
        ...(exempt || rent
          ? { exempt_rent: rent, exempt_interest: exempt - rent }
          : {}),
        eu_services_basis: sum('kz46_eu_service_basis'),
        eu_services_tax: sum('kz47_eu_service_tax'),
        other_reverse_charge_basis: sum('kz84_rc_basis'),
        other_reverse_charge_tax: sum('kz85_rc_tax'),
        input_invoices: sum('kz66_input_tax'),
        input_reverse_charge: sum('kz67_input_rc'),
        advance_missing: expected.filter((p) => !known.includes(p)),
      },
      vat_filed: known.reduce((a, p) => a + filed.get(p)!, 0),
      vat_issues: issues,
    };
  }

  // -- inputs --------------------------------------------------------------

  /** Answers known from the previous year. Only a proposal: they count once
   * someone saved them as answers of this year. */
  async suggestions(
    tx: DbExecutor,
    annual: AnnualClosing | CashClosing,
  ): Promise<Record<string, string | number>> {
    const profiles = await this.legalForms.profiles(tx);
    const number = elsterTaxNumber(
      (await readOwnCompany(tx)).tax_number,
      explainingProfile(profiles, annual.period.to)?.federal_state ?? null,
    );
    const own: Record<string, string> = number ? { tax_number: number } : {};
    const previous = previousFiscalYear(profiles, annual.period);
    if (!previous) return own;
    const { answers = {} } = (await this.inputs(tx, previous)) as {
      answers?: Answers;
    };
    const known: Record<string, string | number> = { ...own };
    // The same assessment starts with the same figures from the last notice.
    const inWindingUp = !isCashClosing(annual) && !!annual.earlier;
    if (inWindingUp)
      for (const key of CARRIED) {
        const value = answers[key];
        if (typeof value === 'number') known[key] = value;
      }
    for (const key of [
      'tax_number',
      'tax_office_number',
      'economic_id',
      'business',
      'business_name',
      'statute_date',
      'foundation_kind',
      'supervision_state',
      'replacement_tax_date',
    ]) {
      const value = answers[key];
      if (typeof value === 'string' && value) known[key] = value;
    }
    const [row] = (
      await tx.execute(sql`select c.snapshot->'annual' as annual from closing_records c
        where c.tenant_id=${tenantId()} and c.year=${previous.year} and c.part=${partOf(previous)}
          and c.snapshot->>'artifact_type'='annual-close'
          and not exists(select 1 from closing_events e where e.tenant_id=c.tenant_id
            and e.closing_id=c.id and e.type='rejected')
        order by c.version desc limit 1`)
    ).rows as Array<{ annual: AnnualClosing | CashClosing }>;
    if (!row || inWindingUp) return known;
    const { taxes, forms } = row.annual;
    if (taxes && !taxes.missing.length)
      for (const [key, amount] of Object.entries({
        corporate_loss_carryforward: taxes.corporate.loss_carryforward,
        trade_loss_carryforward: taxes.trade.loss_carryforward,
        corporate_donation_carryforward: taxes.corporate.donation_carryforward,
        trade_donation_carryforward: taxes.trade.donation_carryforward,
      }))
        if (amount !== null) known[key] = amount / 10_000;
    const contributions = forms
      .flatMap((f) => f.sheets)
      .find((s) => s.part === 'KSt 1 F')
      ?.lines.find((l) => l.line === '152')?.value;
    if (typeof contributions === 'number')
      known.contribution_account = contributions / 10_000;
    return known;
  }

  /** Newest version of every kind. */
  private async inputs(
    tx: DbExecutor,
    range: Pick<FiscalYear, 'year' | 'part'>,
  ): Promise<Record<string, Row | undefined>> {
    const result = await tx.execute(
      sql`select distinct on (kind) kind, data from closing_inputs
        where tenant_id=${tenantId()} and year=${range.year} and part=${partOf(range)} order by kind, version desc`,
    );
    return Object.fromEntries(
      (result.rows as Array<{ kind: string; data: Row }>).map((r) => [
        r.kind,
        r.data,
      ]),
    );
  }

  private async store(
    tx: DbExecutor,
    range: Pick<FiscalYear, 'year' | 'part'>,
    kind: string,
    data: Row,
    before: Row | undefined,
  ) {
    const actor = currentTenant().email;
    const id = randomUUID();
    const { year } = range;
    const part = partOf(range);
    await tx.execute(
      sql`insert into closing_inputs(id,tenant_id,year,part,kind,version,data,created_by)
        select ${id}::uuid,${tenantId()}::uuid,${year}::int,${part}::int,${kind}::text,
          coalesce(max(version),0)+1,${JSON.stringify(data)}::jsonb,${actor}::text
        from closing_inputs where tenant_id=${tenantId()} and year=${year} and part=${part} and kind=${kind}`,
    );
    await writeAudit(tx, {
      actor,
      action: 'closing.input.save',
      entity: 'closing_input',
      entityId: id,
      reason: `Jahresabschluss ${year}: ${kind}`,
      before: before ?? null,
      after: data,
    });
  }

  private write<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
    if (currentTenant().role !== 'owner')
      throw new ForbiddenException({ error: 'owner_only' });
    return this.database.transaction(async (tx) => {
      await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
      return fn(tx);
    });
  }

  async saveInput(key: ClosingKey, dto: ClosingInputDto): Promise<void> {
    await this.write(async (tx) => {
      const { annual } = await this.supported(tx, key);
      const all = await this.inputs(tx, annual.period);
      const before = all[dto.kind];
      const data =
        dto.kind === 'answers' || dto.kind === 'account_positions'
          ? merged(before, dto.data)
          : dto.data;
      const problems = isCashClosing(annual)
        ? cashInputProblems(dto.kind, data, annual)
        : inputProblems(
            dto.kind,
            dto.kind === 'account_positions' ? newEntries(before, data) : data,
            annual.period.to,
          );
      if (problems.length)
        throw new BadRequestException({
          error: 'closing_input_invalid',
          message: problems.map((p) => p.message).join(' '),
          problems,
        });
      await this.store(tx, annual.period, dto.kind, data, before);
    });
  }

  async saveItem(key: ClosingKey, dto: ClosingItemDto): Promise<void> {
    await this.write(async (tx) => {
      const { annual } = await this.supported(tx, key);
      const { year } = annual.period;
      const part = partOf(annual.period);
      const pack = annual.packages.find((p) => `package:${p.key}` === dto.key);
      const item = annual.items.find((i) => i.key === dto.key);
      const reason = dto.reason?.trim() ?? '';
      if (!pack && !item) throw new NotFoundException({ error: 'not_found' });
      if (dto.status === 'not_applicable' && !reason)
        throw new BadRequestException({
          error: 'closing_item_reason_required',
          message: 'Bitte einen Grund eintragen.',
        });
      if (pack) {
        // needed false with can_skip: already marked, may be taken back.
        if (!pack.can_skip || dto.status === 'done')
          throw new ConflictException({
            error: 'closing_package_required',
            message: 'Diese Unterlage muss hier fertig werden.',
          });
      } else if (item!.check !== 'person')
        throw new ConflictException({
          error: 'closing_item_from_books',
          message:
            `Dieser Punkt wird aus den Buchungen geprüft. ${item!.missing.join(' ')}`.trim(),
        });
      else if (dto.status !== 'open' && dto.fingerprint !== item!.fingerprint)
        throw new ConflictException({
          error: 'closing_item_changed',
          message: 'Die Zahlen haben sich geändert. Bitte noch einmal ansehen.',
          fingerprint: item!.fingerprint,
        });
      const actor = currentTenant().email;
      const old = await tx.execute(
        sql`select id,status,reason from closing_items where tenant_id=${tenantId()}
          and year=${year} and part=${part} and item_key=${dto.key}`,
      );
      const before = (old.rows as Row[])[0] ?? null;
      const id = before ? String(before.id) : randomUUID();
      await tx.execute(
        sql`insert into closing_items(id,tenant_id,year,part,item_key,status,reason,updated_by)
          values(${id},${tenantId()},${year},${part},${dto.key},${dto.status},${reason},${actor})
          on conflict on constraint closing_items_key_unique
          do update set status=excluded.status,reason=excluded.reason,
            updated_by=excluded.updated_by,updated_at=now()`,
      );
      await writeAudit(tx, {
        actor,
        action: 'closing.item.save',
        entity: 'closing_item',
        entityId: id,
        reason: `Jahresabschluss ${year}: ${dto.key}`,
        before,
        after: { status: dto.status, reason },
      });
      if (item) {
        const { confirmations } = await this.inputs(tx, annual.period);
        const next: Row = { ...confirmations };
        if (dto.status === 'open') delete next[dto.key];
        else next[dto.key] = item.fingerprint;
        await this.store(
          tx,
          annual.period,
          'confirmations',
          next,
          confirmations,
        );
      }
    });
  }

  /** Closing entries change figures a person has confirmed. If nothing else
   * changed, the confirmation goes along: `before` and `after` are read around
   * the entries in the same transaction. Points behind the taxes speak about
   * the finished result and are looked at again. */
  async carryConfirmations(
    tx: DbExecutor,
    before: AnnualClosing | CashClosing,
    loaded: LoadedClosing,
  ): Promise<AnnualClosing | CashClosing> {
    const after = loaded.annual;
    const known = new Set(
      before.items.filter((i) => i.confirmed).map((i) => i.key),
    );
    const moved = after.items.filter(
      (i) => i.before_taxes && known.has(i.key) && !i.confirmed,
    );
    if (!moved.length) return after;
    const fingerprints = new Map(moved.map((i) => [i.key, i.fingerprint]));
    const { confirmations } = await this.inputs(tx, after.period);
    await this.store(
      tx,
      after.period,
      'confirmations',
      {
        ...confirmations,
        ...Object.fromEntries(fingerprints),
      },
      confirmations,
    );
    return loaded.confirmed(fingerprints);
  }

  async supported(tx: DbExecutor, key: ClosingKey): Promise<LoadedClosing> {
    const loaded = await this.load(tx, key, 1);
    if (!loaded.supported)
      throw new ConflictException({
        error: loaded.code,
        message: loaded.message,
      });
    return loaded;
  }

  /** Closings with entries to book: with a balance sheet, and associations
   * and foundations for the tax the bank kept back. */
  async withProposals(tx: DbExecutor, key: ClosingKey): Promise<LoadedClosing> {
    const loaded = await this.supported(tx, key);
    if (isCashClosing(loaded.annual) && !loaded.annual.proposals)
      throw withoutBalance();
    return loaded;
  }

  /** For steps that exist only with a balance sheet. */
  async withBalance(tx: DbExecutor, key: ClosingKey): Promise<AnnualClosing> {
    const { annual } = await this.supported(tx, key);
    if (isCashClosing(annual)) throw withoutBalance();
    return annual;
  }

  /** Where the versions of a fiscal year are stored. */
  async place(
    tx: DbExecutor,
    key: ClosingKey,
  ): Promise<Pick<FiscalYear, 'year' | 'part'>> {
    return (
      pickFiscalYear(
        await this.legalForms.profiles(tx),
        key.year,
        key.ends_on,
      ) ?? { year: key.year }
    );
  }

  /** Fiscal years that end in the same calendar year, for a choice. */
  async endsOn(tx: DbExecutor, year: number): Promise<string[]> {
    const years = fiscalYears(await this.legalForms.profiles(tx), year);
    return years.length > 1 ? years.map((y) => y.to) : [];
  }

  /** The last finished year the company profile covers, otherwise this year. */
  async defaultYear(tx: DbExecutor): Promise<number> {
    const now = Number(today().slice(0, 4));
    const profiles = await this.legalForms.profiles(tx);
    // A fiscal year that does not end in December can be over already.
    const current = fiscalYearRange(profiles, now);
    if (current && current.to < today() && profileAt(profiles, current.to))
      return now;
    const last = fiscalYearRange(profiles, now - 1);
    return last && profileAt(profiles, last.to) ? now - 1 : now;
  }
}

/** Figures of the last notice, § 10d EStG, § 10a GewStG, § 27 KStG. */
const CARRIED = [
  'corporate_loss_carryforward',
  'trade_loss_carryforward',
  'corporate_donation_carryforward',
  'trade_donation_carryforward',
  'contribution_account',
];

const yearBefore = (date: string): string => {
  const [y, m, d] = date.split('-').map(Number);
  // 29 February has no counterpart and falls back to the last day.
  const last = new Date(Date.UTC(y - 1, m, 0)).getUTCDate();
  return addDays(
    addDays(`${y - 1}-${String(m).padStart(2, '0')}-01`, -1),
    Math.min(d, last),
  );
};

/** Who signs the accounts, § 245 HGB: the owner, every fully liable partner
 * or the management. */
function signatories(
  profile: CompanyProfile,
  form: LegalForm,
  traits: ClosingTraits,
  partners: readonly CompanyPartner[],
  companyName: string | undefined,
): string[] {
  const managers = profile.management.map((m) => m.name).filter(Boolean);
  if (traits.capital === 'owner') {
    const owner = partners.find((p) => p.role === 'owner')?.name;
    // Without an entry in a register the business carries the own name.
    return [owner || (form.register ? '' : (companyName ?? ''))].filter(
      Boolean,
    );
  }
  if (!hasPartners(traits)) return managers;
  const full = partners.filter((p) => p.role === 'general_partner');
  const names = [
    ...full.filter((p) => p.natural_person).map((p) => p.name),
    // A company as partner is represented by its own management.
    ...(full.some((p) => !p.natural_person) ? managers : []),
  ].filter(Boolean);
  return [...new Set(names.length ? names : managers)];
}

/** Owners and partners with capital accounts of their own. */
function closingOwners(
  traits: ClosingTraits,
  everyone: readonly CompanyPartner[],
  { from, to }: Pick<FiscalYear, 'from' | 'to'>,
): ClosingFacts['owners'] {
  // By entry, so a partner who leaves does not change the others.
  const numbers = [...everyone]
    .sort((a, b) =>
      a.created_at === b.created_at
        ? a.id.localeCompare(b.id)
        : a.created_at.localeCompare(b.created_at),
    )
    .map((p) => p.id);
  const owners = everyone
    .filter(
      (p) =>
        ['owner', 'general_partner', 'limited_partner'].includes(p.role) &&
        (!p.left_on || p.left_on >= from) &&
        (!p.joined_on || p.joined_on <= to),
    )
    .map((p) => ({
      id: p.id,
      role: p.role,
      name: p.name,
      account_digit: p.account_digit,
      accounts: p.accounts,
      share_parts: p.share_parts,
      contribution: toMinor(p.contribution),
      loss_participation: p.loss_participation,
      number: numbers.indexOf(p.id) + 1,
      natural_person: p.natural_person,
      ...(p.left_on && p.left_on < to ? { left: true as const } : {}),
    }));
  // A business with one owner works without an entry in the partner list.
  return traits.capital === 'owner' && !owners.length
    ? [
        {
          id: '',
          role: 'owner',
          name: '',
          account_digit: 0,
          accounts: {},
          share_parts: null,
          contribution: 0,
          loss_participation: true,
          number: 1,
          natural_person: true,
        },
      ]
    : owners;
}

/** Capital accounts 2000 to 2899 with a balance that no owner has. */
function unassignedCapital(
  traits: ClosingTraits,
  owners: ClosingFacts['owners'],
  balances: readonly AccountBalance[],
): string[] {
  if (!isDirect(traits) && traits.capital !== 'share_capital_with_partners')
    return [];
  const known = new Set(
    owners.flatMap((o) =>
      Object.values(partnerAccounts(o)).map((a) => a.number),
    ),
  );
  return balances
    .filter(
      (a) =>
        a.number.length === 4 &&
        a.number >= '2000' &&
        a.number <= '2899' &&
        a.closing !== 0 &&
        !known.has(a.number),
    )
    .map((a) => `${a.number} ${a.name}`);
}

/** A booked disposal needs no further review here. */
export function assetIssues(register: {
  assets: Array<{ asset_status: string }>;
  reconciliation: {
    blocking_issues: Array<{ code: string; action: string; ids?: string[] }>;
  };
}): Array<{ code: string; action: string; ids?: string[] }> {
  const disposed = new Set(
    register.assets
      .filter((a) => a.asset_status === 'disposed')
      .map((a) => String((a as unknown as Row).id)),
  );
  return register.reconciliation.blocking_issues.filter(
    (i) =>
      i.code !== 'asset_disposal_review_required' ||
      !i.ids?.every((id) => disposed.has(id)),
  );
}

/** `gaps`: asset accounts that differ from the register, else the rest. */
const assetTexts = (
  register: Parameters<typeof assetIssues>[0],
  gaps: boolean,
) => [
  ...new Set(
    assetIssues(register)
      .filter((i) => (i.code === 'asset_gl_difference') === gaps)
      .map((i) => i.action),
  ),
];

interface FrozenYear {
  statements: AnnualClosing['statements'] | null;
  size_class: ClosingFacts['stored_size'];
  /** Signed: this version has to stay as it is. */
  signed: boolean;
}

/** The last frozen version of a fiscal year that was not rejected. */
async function frozenYear(
  tx: DbExecutor,
  range: Pick<FiscalYear, 'year' | 'part'>,
): Promise<FrozenYear | null> {
  const { rows } = await tx.execute(
    sql`select c.snapshot->'annual'->'statements' as statements,
        c.snapshot->'annual'->'size'->>'class' as size_class,
        exists(select 1 from closing_events e where e.tenant_id=c.tenant_id
          and e.closing_id=c.id and e.type='approved_preparation') as signed
      from closing_records c
      where c.tenant_id=${tenantId()} and c.year=${range.year} and c.part=${partOf(range)}
        and c.snapshot->>'artifact_type'='annual-close'
        and not exists(select 1 from closing_events e where e.tenant_id=c.tenant_id
          and e.closing_id=c.id and e.type='rejected')
      order by c.version desc limit 1`,
  );
  return (rows[0] as FrozenYear | undefined) ?? null;
}

/** Balances with the shares of partners on the other side. A signed version
 * from before this rule keeps the lines it was signed with. */
function shownLines(
  balances: AccountBalance[],
  start: ReadonlyMap<string, number>,
  end: ReadonlyMap<string, number>,
  frozen: FrozenYear | null,
): AccountBalance[] {
  const split = splitByPartner(balances, start, end);
  return frozen?.signed &&
    frozen.statements &&
    split.length !== balances.length &&
    sameTradeLines(frozen.statements, annualStatements(balances))
    ? balances
    : split;
}

function merge(
  closing: ReadonlyArray<{ number: string; name: string; balance: number }>,
  opening: ReadonlyArray<{ number: string; name: string; balance: number }>,
): AccountBalance[] {
  const before = new Map(opening.map((a) => [a.number, a.balance]));
  return closing
    .map((a) => ({
      number: a.number,
      name: a.name,
      opening: before.get(a.number) ?? 0,
      closing: a.balance,
    }))
    .filter((a) => a.opening !== 0 || a.closing !== 0);
}

/** null removes an entry, everything else replaces it. */
function merged(before: Row | undefined, patch: Row): Row {
  const next: Row = { ...before };
  for (const [key, value] of Object.entries(patch))
    if (value === null) delete next[key];
    else next[key] = value;
  return next;
}

/** Entries that differ from what is stored. */
const newEntries = (before: Row | undefined, next: Row): Row =>
  Object.fromEntries(
    Object.entries(next).filter(([key, value]) => before?.[key] !== value),
  );

export interface InputProblem {
  key: string;
  message: string;
}
/** Collects what is wrong with an input. */
function inputCheck(data: Row) {
  const problems: InputProblem[] = [];
  const add = (key: string, message: string) => problems.push({ key, message });
  const onlyKeys = (row: Row, allowed: string[], at: string) => {
    for (const key of Object.keys(row))
      if (!allowed.includes(key))
        add(`${at}${key}`, `Die Angabe „${key}“ gibt es nicht.`);
  };
  const amount = (value: unknown): value is number =>
    typeof value === 'number' &&
    Number.isFinite(value) &&
    // Cents only, and small enough for exact sums.
    Math.abs(value) < 1e9 &&
    Math.abs(value * 100 - Math.round(value * 100)) < 1e-6;
  const list = (): Row[] => {
    onlyKeys(data, ['items'], '');
    if (
      !Array.isArray(data.items) ||
      data.items.length > 200 ||
      data.items.some((i) => typeof i !== 'object' || i === null)
    ) {
      add('items', 'Bitte eine Liste „items“ angeben. Sie darf leer sein.');
      return [];
    }
    return data.items as Row[];
  };
  const label = (row: Row, at: string) => {
    if (typeof row.label !== 'string' || !row.label.trim())
      add(`${at}label`, 'Bitte jeden Eintrag benennen.');
  };
  return { problems, add, onlyKeys, amount, list, label };
}

export function inputProblems(
  kind: ClosingInputDto['kind'],
  data: Row,
  yearEnd: string,
): InputProblem[] {
  const { problems, add, onlyKeys, amount, list, label } = inputCheck(data);
  switch (kind) {
    case 'answers':
      return answerProblems(data as Answers);
    case 'account_positions':
      for (const [number, position] of Object.entries(data)) {
        const problem = overrideProblem(number, String(position));
        if (problem)
          add(
            number,
            {
              unknown_position: `Die Position „${String(position)}“ gibt es nicht.`,
              not_needed: `Konto ${number} ist schon zugeordnet.`,
              other_line: `Konto ${number} passt nicht zu dieser Position.`,
            }[problem],
          );
      }
      return problems;
    case 'adjustments':
      list().forEach((row, i) => {
        const at = `items.${i}.`;
        onlyKeys(row, ['label', 'amount', 'position', 'earlier'], at);
        label(row, at);
        if (!amount(row.amount))
          add(`${at}amount`, 'Bitte einen Betrag in Euro eintragen.');
        if (row.earlier !== undefined && !amount(row.earlier))
          add(`${at}earlier`, 'Bitte einen Betrag in Euro eintragen.');
        if (
          row.position !== undefined &&
          !(typeof row.position === 'string' && canBeAdjusted(row.position))
        )
          add(
            `${at}position`,
            'Bitte eine Position der Bilanz wählen, nicht das Eigenkapital.',
          );
      });
      return problems;
    case 'deferrals':
      list().forEach((row, i) => {
        const at = `items.${i}.`;
        onlyKeys(row, ['label', 'side', 'account', 'amount'], at);
        label(row, at);
        if (row.side !== 'prepaid' && row.side !== 'income')
          add(`${at}side`, 'Bitte Ausgabe oder Einnahme wählen.');
        // The same ranges as the tax case of the entry.
        else if (
          typeof row.account !== 'string' ||
          !/^\d{4}$/.test(row.account) ||
          (row.side === 'prepaid'
            ? row.account < '5000' || row.account > '6969'
            : !row.account.startsWith('4'))
        )
          add(
            `${at}account`,
            row.side === 'prepaid'
              ? 'Bitte ein Kostenkonto (5000 bis 6969) eintragen.'
              : 'Bitte ein Erlöskonto (4000 bis 4999) eintragen.',
          );
        if (!amount(row.amount) || row.amount <= 0)
          add(`${at}amount`, 'Bitte einen Betrag über 0 eintragen.');
      });
      return problems;
    case 'resolution': {
      onlyKeys(
        data,
        [
          'prepared_on',
          'adopted_on',
          'place',
          'other_reserves',
          'distribution',
        ],
        '',
      );
      if (typeof data.place !== 'string')
        add('place', 'Bitte den Ort eintragen.');
      for (const key of ['other_reserves', 'distribution'])
        if (!amount(data[key]) || data[key] < 0)
          add(key, 'Bitte einen Betrag ab 0 eintragen.');
      for (const key of ['prepared_on', 'adopted_on']) {
        const value = data[key];
        if (value === null) continue;
        if (!validDate(value)) add(key, 'Bitte ein Datum eintragen.');
        else if (value <= yearEnd)
          add(key, 'Das Datum liegt vor dem Ende des Geschäftsjahres.');
      }
      if (
        validDate(data.adopted_on) &&
        (!validDate(data.prepared_on) || data.adopted_on < data.prepared_on)
      )
        add(
          'adopted_on',
          'Der Beschluss kommt nach der Unterschrift unter den Abschluss.',
        );
      return problems;
    }
    case 'euer_lines':
    case 'partner_amounts':
      add('kind', 'Diese Angabe gibt es nur ohne Bilanz.');
      return problems;
  }
}

/** The same for a year without a balance sheet. */
export function cashInputProblems(
  kind: ClosingInputDto['kind'],
  data: Row,
  closing: Pick<CashClosing, 'rules' | 'partners' | 'asset_schedule'>,
): InputProblem[] {
  const { problems, add, onlyKeys, amount, list } = inputCheck(data);
  switch (kind) {
    case 'answers':
      return answerProblems(data as Answers, CASH_QUESTION_LIST);
    case 'account_positions': {
      const accounts = new Set(
        closing.asset_schedule.rows.map((r) => r.account),
      );
      for (const [number, group] of Object.entries(data)) {
        if (!accounts.has(number))
          add(number, `Konto ${number} hat keine Anlagen.`);
        if (typeof group !== 'string' || !(group in ASSET_GROUPS))
          add(number, `Die Gruppe „${String(group)}“ gibt es nicht.`);
      }
      return problems;
    }
    case 'euer_lines': {
      const rules = new Map(
        entriesFor(closing.rules.income_tax === 'corporate').map((e) => [
          e.key,
          e,
        ]),
      );
      const seen = new Set<unknown>();
      list().forEach((row, i) => {
        const at = `items.${i}.`;
        onlyKeys(row, ['key', 'amount'], at);
        const rule = rules.get(String(row.key));
        if (!rule)
          add(`${at}key`, `Die Angabe „${String(row.key)}“ gibt es nicht.`);
        else if (seen.has(row.key))
          add(`${at}key`, `„${rule.label}“ ist doppelt.`);
        seen.add(row.key);
        if (!amount(row.amount) || (row.amount < 0 && !rule?.signed))
          add(`${at}amount`, 'Bitte einen Betrag ab 0 eintragen.');
      });
      return problems;
    }
    case 'partner_amounts': {
      const partners = new Set(closing.partners.map((p) => p.partner_id));
      const rows = list();
      rows.forEach((row, i) => {
        const at = `items.${i}.`;
        onlyKeys(row, ['partner_id', 'prior', 'special', 'share'], at);
        if (!partners.delete(String(row.partner_id)))
          add(
            `${at}partner_id`,
            'Diese Person ist nicht beteiligt oder doppelt.',
          );
        if (!amount(row.prior) || !amount(row.special))
          add(`${at}prior`, 'Bitte Beträge in Euro eintragen.');
        if (row.share !== null && !amount(row.share))
          add(`${at}share`, 'Bitte einen Betrag oder nichts eintragen.');
      });
      if (
        rows.some((r) => r.share !== null) &&
        (partners.size || rows.some((r) => r.share === null))
      )
        add('items', 'Trage den Anteil bei allen ein oder bei niemandem.');
      return problems;
    }
    default:
      add('kind', 'Diese Angabe gibt es nur mit Bilanz.');
      return problems;
  }
}

export const annualLabels = (annual: AnnualClosing | CashClosing) =>
  isCashClosing(annual)
    ? {
        item_groups: CASH_ITEM_GROUPS,
        question_groups: { ...QUESTION_GROUPS, shareholders: 'Beteiligte' },
      }
    : {
        item_groups: itemGroups(
          annual.traits!,
          annual.company.shareholder_label,
        ),
        question_groups: QUESTION_GROUPS,
        resolution: resolutionFields(annual),
      };

/** The returns name every partner with an address (KSt 1 from line 22, ESt 1 B)
 * and shareholders with the day they joined (line 23b). */
const partnerGaps = (
  partners: ClosingFacts['partners'],
  shares: boolean,
): TaxMissing[] =>
  partners.flatMap((p) => [
    ...(p.address
      ? []
      : [
          {
            code: 'partner_address',
            message: `Die Anschrift von ${p.name} fehlt. Wähle bei den Beteiligten den Kontakt mit Anschrift.`,
          },
        ]),
    ...(shares && !p.joined_on
      ? [
          {
            code: 'partner_joined',
            message: `Seit wann ${p.name} beteiligt ist, fehlt.`,
          },
        ]
      : []),
  ]);
