import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { cashStatements } from '../annual-accounts/cash-profit';
import { amountOf, type Answers } from '../annual-accounts/questions';
import {
  NO_BUSINESS,
  refusals,
  separateIncome,
  withTaxes,
} from '../annual-accounts/separate-income';
import { annualStatements, sizeAtDate } from '../annual-accounts/statements';
import { BilanzService } from '../bilanz/bilanz.service';
import { SMALL_BUSINESS_LEGAL_BASIS } from '../common/tax-cases';
import { tenantId } from '../common/tenant';
import { workflowRecordFilter } from '../common/workflow-removal';
import { DatabaseService } from '../database/database.service';
import { EuerService } from '../euer/euer.service';
import {
  type CompanyProfile,
  LegalFormsService,
  today,
} from '../legal-forms/legal-forms.service';
import {
  addDays,
  fiscalYearAt,
  fiscalYears,
  previousFiscalYear,
  profileAt,
  sphereScheme,
  taxProperties,
} from '../legal-forms/profile';
import { profileForm } from '../legal-forms/catalogue';
import { fromMinor, toMinor } from '../money';
import { NO_RECEIPT } from '../nonprofit/rules';
import { bodyFacts } from '../nonprofit/body-facts';
import { SpheresService } from '../nonprofit/spheres.service';
import { USTVA_FORM_YEARS } from '../ustva/form-years';
import { UstvaService } from '../ustva/ustva.service';
import type { ForecastQueryDto } from './dto';
import { movements, results } from './figures';
import { type Forecast, type ForecastInput, taxForecast } from './forecast';
import { companyLimits, smallBusinessState, type YearFigures } from './limits';
import { readCashTurnover } from './turnover';
import { vatPeriodCheck, type VatPeriodCheck } from './vat-period';

/** What the VAT status of the profile means for new documents. */
export function vatDefaults(status: 'regular' | 'small_business' | 'exempt') {
  const regular = status === 'regular';
  return {
    tax_regime: status === 'small_business' ? 'small_business' : 'domestic',
    tax_rate: regular ? 19 : 0,
    input_tax_deduction: regular ? null : 'not-deductible',
    vat_return: regular,
  };
}

/** Limits, VAT position and tax forecast from profile and journal. Read-only;
 * drafts count, because the figures warn before anything is closed. */
@Injectable()
export class CompanyTaxService {
  constructor(
    private readonly database: DatabaseService,
    private readonly legalForms: LegalFormsService,
    private readonly bilanz: BilanzService,
    private readonly ustva: UstvaService,
  ) {}

  private async context(date: string) {
    const profiles = await this.legalForms.profiles();
    const profile = profileAt(profiles, date);
    const form = profileForm(profile);
    const tax = profile && taxProperties(profile);
    return profile && form && tax ? { profiles, profile, form, tax } : null;
  }

  async vat(date = today()) {
    const context = await this.context(date);
    if (!context) return { date, profile: false as const };
    const { profile, form } = context;
    const year = Number(date.slice(0, 4));
    const regular = form.vat && profile.vat_status === 'regular';
    const small = form.vat && profile.vat_status === 'small_business';
    return {
      date,
      profile: true as const,
      status: form.vat ? profile.vat_status : ('exempt' as const),
      method: profile.vat_method,
      period: profile.vat_period,
      extension: profile.vat_extension,
      valid_from: profile.valid_from,
      defaults: {
        ...vatDefaults(form.vat ? profile.vat_status : 'exempt'),
        /** Tax fields of a manual revenue booking to 4185. */
        sale: small
          ? {
              tax_category: 'small-business-sale',
              tax_subcase: 'domestic',
              tax_rate_status: 'not-applicable',
              input_tax_deduction: 'not-applicable',
              tax_context: {
                legal_basis: SMALL_BUSINESS_LEGAL_BASIS,
                tax_profile_id: profile.id,
                tax_profile_valid_from: profile.valid_from,
              },
            }
          : null,
      },
      small_business: small
        ? smallBusinessState(
            { year, cash_turnover: await this.receipts(year) },
            { cash_turnover: await this.receipts(year - 1) },
            profile.founded_on,
          )
        : null,
      period_checks: regular ? await this.periodChecks(date) : [],
    };
  }

  private async receipts(year: number) {
    return fromMinor(await readCashTurnover(this.database.db, year));
  }

  /** This year, and from November on the next one. */
  private async periodChecks(date: string): Promise<VatPeriodCheck[]> {
    const profiles = await this.legalForms.profiles();
    const year = Number(date.slice(0, 4));
    const years = date.slice(5) >= '11-01' ? [year, year + 1] : [year];
    const checks: VatPeriodCheck[] = [];
    for (const y of years) {
      const profile = profileAt(profiles, y === year ? date : `${y}-01-01`);
      if (!profile || profile.vat_status !== 'regular') continue;
      checks.push(
        vatPeriodCheck({
          year: y,
          stored: profile.vat_period,
          founded_on: profile.founded_on,
          previous_tax: await this.yearTax(y - 1, profile.vat_method),
        }),
      );
    }
    return checks;
  }

  /** VAT of a year from the return calculation; null if it is not complete. */
  private async yearTax(year: number, method: string): Promise<number | null> {
    if (!(USTVA_FORM_YEARS as readonly string[]).includes(String(year)))
      return null;
    let total = 0;
    for (const quarter of [1, 2, 3, 4]) {
      const sums = await this.ustva.preview(
        `${year}-Q${quarter}`,
        method,
        true,
      );
      if (sums.blocking_issues.length > 0) return null;
      total += sums.kz83_balance;
    }
    return fromMinor(total);
  }

  private async period(from: string, to: string) {
    const [opening, closing] = await Promise.all([
      this.bilanz.trialBalance(addDays(from, -1), true),
      this.bilanz.trialBalance(to, true),
    ]);
    const unclear = (issues: typeof closing.draft_issues) =>
      new Set(issues?.map((issue) => issue.booking_id)).size;
    return {
      opening: opening.accounts,
      closing: closing.accounts,
      /** Drafts of this period the ledger cannot count yet. */
      unclear_drafts:
        unclear(closing.draft_issues) - unclear(opening.draft_issues),
    };
  }

  private async figures(year: number): Promise<YearFigures> {
    const { opening, closing } = await this.period(
      `${year}-01-01`,
      `${year}-12-31`,
    );
    const { revenue, profit } = results(movements(opening, closing));
    return {
      year,
      cash_turnover: await this.receipts(year),
      revenue: fromMinor(revenue),
      profit: fromMinor(profit),
    };
  }

  async limits(date = today()) {
    const context = await this.context(date);
    if (!context) return { date, profile: false as const, limits: [] };
    const year = Number(date.slice(0, 4));
    const [current, previous] = [
      await this.figures(year),
      await this.figures(year - 1),
    ];
    const range = fiscalYearAt(context.profiles, date);
    const size =
      context.form.closing.size_classes && range
        ? await this.sizeFigures(range)
        : { total: 0, revenue: 0 };
    return {
      date,
      profile: true as const,
      includes_drafts: true,
      limits: companyLimits({
        ...context,
        current,
        previous,
        balance_total: fromMinor(size.total),
        fiscal_revenue: fromMinor(size.revenue),
        economic_receipts: context.profile.charitable
          ? await this.economicReceipts(year)
          : null,
      }),
    };
  }

  /** Balance sheet total and revenue of a fiscal year, § 267 HGB. */
  private async sizeFigures(range: { from: string; to: string }) {
    const { opening, closing } = await this.period(range.from, range.to);
    return {
      total: annualStatements(
        closing.map((a) => ({
          number: a.number,
          name: a.name,
          opening: 0,
          closing: a.balance,
        })),
      ).totals.size_total,
      revenue: results(movements(opening, closing)).revenue,
    };
  }

  /** § 267 Abs. 4 HGB: micro or small when the last two finished fiscal years
   * were, whatever the number of employees is; otherwise null. */
  async smallSize(date = today()): Promise<'micro' | 'small' | null> {
    const context = await this.context(date);
    if (!context?.form.closing.size_classes) return null;
    const now = fiscalYearAt(context.profiles, date);
    const last = now && previousFiscalYear(context.profiles, now);
    if (!last) return null;
    const before = previousFiscalYear(context.profiles, last);
    const classes = [];
    for (const range of before ? [last, before] : [last]) {
      const size = sizeAtDate({
        ...(await this.sizeFigures(range)),
        employees: Infinity,
      });
      if (size === 'medium' || size === 'large') return null;
      classes.push(size);
    }
    return classes.includes('small') ? 'small' : 'micro';
  }

  /** § 64 Abs. 3 AO: receipts including VAT of bookings assigned to the
   * economic business; null while no booking is assigned at all. */
  private async economicReceipts(year: number): Promise<number | null> {
    const res = await this.database.db.execute<{
      assigned: string;
      gross: string | null;
    }>(
      sql`select count(*) as assigned,
          sum(case when s.sphere = 'business' and c.number like '4%' and c.number !~ ${NO_RECEIPT}
            then abs(b.amount) + case when b.posting_kind = 'import' then 0 else abs(b.tax_amount) end
            when s.sphere = 'business' and d.number like '4%' and d.number !~ ${NO_RECEIPT}
            then -(abs(b.amount) + case when b.posting_kind = 'import' then 0 else abs(b.tax_amount) end)
            else 0 end) as gross
        from booking_spheres s
        join bookings b on b.tenant_id = s.tenant_id and b.id = s.booking_id
        left join chart_of_accounts d on d.tenant_id = b.tenant_id and d.id = b.coa_id
        left join chart_of_accounts c on c.tenant_id = b.tenant_id and c.id = b.counter_coa_id
        where s.tenant_id = ${tenantId()} and b.type = 'entry'
          and b.status in ('draft', 'posted')
          and b.booking_date between ${`${year}-01-01`} and ${`${year}-12-31`}
          and ${workflowRecordFilter('booking', sql`b.id`)}`,
    );
    const row = res.rows[0];
    return Number(row?.assigned ?? 0) === 0
      ? null
      : fromMinor(Number(row?.gross ?? 0));
  }

  /** The kinds of income of an association or foundation that is not
   * charitable, worked out like in its closing; null while no booking has a
   * sphere. */
  private async separate(
    profiles: CompanyProfile[],
    year: number,
    depreciation: boolean,
  ): Promise<{
    income: NonNullable<ForecastInput['separate']>;
    answers: Answers;
    unclear_drafts: number;
  } | null> {
    const spheres = new SpheresService(
      this.database,
      this.legalForms,
      this.bilanz,
    );
    const { facts, business, assigned } = await bodyFacts(
      spheres,
      this.bilanz,
      profiles,
      spheres.range(profiles, year),
    );
    if (!assigned) return null;
    const saved = await this.database.db.execute<{ data: Answers }>(
      sql`select data from closing_inputs where tenant_id=${tenantId()}
        and year=${year} and part=0 and kind='answers' order by version desc limit 1`,
    );
    const answers = saved.rows[0]?.data ?? {};
    const own = facts.business
      ? await new EuerService(this.database, this.legalForms).getEuer(
          year,
          business,
          true,
        )
      : null;
    const { steps, missing } = separateIncome(facts, answers);
    const share = amountOf(answers, 'business_depreciation');
    return {
      answers,
      unclear_drafts: new Set(own?.blocking_issues.map((i) => i.id)).size,
      income: {
        business: facts.business,
        statements: withTaxes(
          own
            ? cashStatements(
                [...own.einnahmen, ...own.ausgaben, ...own.sonstige],
                own.form ?? { lines: [] },
              )
            : NO_BUSINESS,
          facts.taxes,
        ),
        other_income: steps,
        depreciation: share ?? 0,
        creditable_tax: amountOf(answers, 'creditable_capital_yields_tax'),
        creditable_solidarity: amountOf(
          answers,
          'creditable_capital_yields_solidarity',
        ),
        missing: [
          ...refusals(answers, new Set(Object.keys(answers))),
          ...missing,
        ],
        assumptions: [
          'Gerechnet nach Bereichen. Beiträge und Ausgaben für die Satzung zählen nicht.',
          ...(own && depreciation && share === null
            ? [
                'Die Abschreibung des Betriebs fehlt noch. Sie kommt aus dem Jahresabschluss.',
              ]
            : []),
        ],
      },
    };
  }

  async forecast(query: ForecastQueryDto) {
    const now = today();
    const profiles = await this.legalForms.profiles();
    const year =
      query.year ??
      fiscalYearAt(profiles, now)?.year ??
      Number(now.slice(0, 4));
    const range = fiscalYears(profiles, year).at(-1);
    const context = range ? await this.context(range.to) : null;
    if (!range || !context)
      return { year, profile: false as const, forecast: null };
    const { opening, closing, unclear_drafts } = await this.period(
      range.from,
      range.to,
    );
    const before = new Map(opening.map((a) => [a.number, a.balance]));
    const eur = (value: number | undefined) =>
      value === undefined ? null : toMinor(value);
    const separate =
      sphereScheme(context.profile) === 'separate_income' &&
      range.from === `${year}-01-01`
        ? await this.separate(
            profiles,
            year,
            movements(opening, closing).some(
              (a) => /^62[2-6]\d$/.test(a.number) && a.amount !== 0,
            ),
          )
        : null;
    const known = (key: string) =>
      separate ? amountOf(separate.answers, key) : null;
    const forecast = taxForecast({
      year,
      founding_year: context.profile.founded_on === range.from,
      unclear_drafts: separate?.unclear_drafts ?? unclear_drafts,
      separate: separate?.income,
      profile: context.profile,
      form: context.form,
      tax: context.tax,
      statements: annualStatements(
        closing.map((a) => ({
          number: a.number,
          name: a.name,
          opening: before.get(a.number) ?? 0,
          closing: a.balance,
        })),
      ),
      expected_profit: eur(query.expected_profit),
      corporate_loss_carryforward:
        eur(query.corporate_loss_carryforward) ??
        known('corporate_loss_carryforward'),
      trade_loss_carryforward:
        eur(query.trade_loss_carryforward) ?? known('trade_loss_carryforward'),
      not_deductible: eur(query.not_deductible) ?? 0,
      partners: (await this.legalForms.partners()).filter(
        (p) => !p.left_on || p.left_on >= range.to,
      ),
    });
    return {
      year,
      profile: true as const,
      from: range.from,
      to: range.to,
      income_tax: context.tax.income_tax,
      // Only a business of such a body pays trade tax.
      trade_tax_applies:
        context.tax.trade_tax !== 'no' &&
        (!separate || forecast.trade_tax !== null),
      ...(separate ? { by_income: true as const } : {}),
      trade_tax_rate: context.profile.trade_tax_rate,
      municipality: context.profile.municipality,
      includes_drafts: true,
      forecast: inEur(forecast),
    };
  }
}

/** The view keeps the steps a person can follow, in EUR. */
function inEur(f: Forecast) {
  const eur = (value: number | null) =>
    value === null ? null : fromMinor(value);
  const d = f.detail;
  return {
    profit: fromMinor(f.profit),
    corporate_tax: eur(f.corporate_tax),
    solidarity: eur(f.solidarity),
    trade_tax: eur(f.trade_tax),
    total:
      f.trade_tax === null && f.set_aside === null
        ? null
        : fromMinor(
            (f.corporate_tax ?? 0) + (f.solidarity ?? 0) + (f.trade_tax ?? 0),
          ),
    booked: fromMinor(f.booked),
    set_aside: eur(f.set_aside),
    reason: f.reason,
    assumptions: f.assumptions,
    missing: f.missing.map(({ amount, ...m }) => ({
      ...m,
      ...(amount === undefined ? {} : { amount: fromMinor(amount) }),
    })),
    partners: f.partners.map((p) => ({ ...p, amount: fromMinor(p.amount) })),
    steps: d
      ? {
          bridge: d.bridge
            .filter((s) => s.amount !== 0)
            .map((s) => ({
              key: s.key,
              label:
                s.key === 'net_income' ? 'Bisher gebuchtes Ergebnis' : s.label,
              amount: fromMinor(s.amount),
              // The expected rest of the year is an entry, not a rule.
              basis: s.key.startsWith('adjustment')
                ? ''
                : s.key === 'net_income' && f.corporate_tax === null
                  ? '§ 7 GewStG'
                  : s.basis,
            })),
          corporate:
            f.corporate_tax === null
              ? null
              : {
                  taxable_income: fromMinor(d.corporate.taxable_income),
                  allowance: fromMinor(d.corporate.allowance),
                  loss_used: fromMinor(d.corporate.loss_used),
                  rate: d.corporate.rate,
                },
          trade: {
            add_back: fromMinor(d.trade.add_back),
            loss_used: fromMinor(d.trade.loss_used),
            allowance: fromMinor(d.trade.allowance),
            taxable_income: fromMinor(d.trade.taxable_income),
            base_amount: fromMinor(d.trade.base_amount),
            rate: d.trade.rate,
          },
        }
      : null,
  };
}
