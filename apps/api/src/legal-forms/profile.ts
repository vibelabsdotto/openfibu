import { findLegalForm, profileForm } from './catalogue';
import type {
  Activity,
  IncomeTaxKind,
  LegalForm,
  ProfileFacts,
  ProfitMethodRule,
} from './types';

/** Pure functions on profiles. Dates are ISO strings (YYYY-MM-DD). */

const pad = (n: number, width = 2) => String(n).padStart(width, '0');
const iso = (y: number, m: number, d: number) =>
  `${pad(y, 4)}-${pad(m)}-${pad(d)}`;

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** State of the company on a date; undefined before the first state. */
export function profileAt<T extends { valid_from: string }>(
  profiles: readonly T[],
  date: string,
): T | undefined {
  let found: T | undefined;
  for (const p of profiles)
    if (p.valid_from <= date && (!found || p.valid_from > found.valid_from))
      found = p;
  return found;
}

/** State that explains a date: a day before the first state belongs to that
 * state, because a profile is usually entered later. */
export const explainingProfile = <T extends { valid_from: string }>(
  profiles: readonly T[],
  date: string,
): T | undefined =>
  profileAt(profiles, date) ??
  profiles.reduce<T | undefined>(
    (first, p) => (!first || p.valid_from < first.valid_from ? p : first),
    undefined,
  );

export interface FiscalYear {
  /** Calendar year in which the fiscal year ends (§ 4a Abs. 2 Nr. 2 EStG,
   * § 7 Abs. 4 Satz 2 KStG). */
  year: number;
  from: string;
  to: string;
  /** Rumpfgeschäftsjahr: shorter than twelve months. */
  short: boolean;
  /** Only when more than one fiscal year ends in `year`: its place, from 0. A
   * later change of the fiscal year only adds places behind it. */
  part?: number;
}

export type YearFacts = Pick<
  ProfileFacts,
  'valid_from' | 'founded_on' | 'fiscal_year_start_month'
> & {
  legal_form?: string;
  in_liquidation?: boolean;
  extras?: Record<string, unknown>;
};

/** Entries of `extras` for a company that is being wound up. */
export const LIQUIDATION_ENDED = 'liquidation_ended_on';
export const LIQUIDATION_KEEPS_YEAR = 'liquidation_keeps_fiscal_year';

/** Opening balance sheet and yearly accounts from the dissolution on: § 71
 * GmbHG, § 270 AktG, § 89 GenG. Partnerships keep their years, § 148 Abs. 4
 * HGB. */
const LIQUIDATION_YEARS = [
  'share_capital',
  'share_capital_with_partners',
  'cooperative',
];
export const hasLiquidationYears = (legalForm: string | undefined): boolean =>
  LIQUIDATION_YEARS.includes(findLegalForm(legalForm)?.capital ?? '');

const sameDay = (date: string, year: number): string =>
  date.slice(5) === '02-29' &&
  new Date(Date.UTC(year, 1, 29)).getUTCDate() !== 29
    ? `${pad(year, 4)}-03-01`
    : `${pad(year, 4)}${date.slice(4)}`;

/** Winding up of the company: its first day and, once it is over, its last. */
export function liquidationPeriod(
  profiles: readonly YearFacts[],
): { from: string; ended_on: string | null; own_years: boolean } | null {
  const states = [...profiles].sort((a, b) =>
    a.valid_from.localeCompare(b.valid_from),
  );
  const last = states.at(-1);
  if (!last?.in_liquidation) return null;
  let first = states.length - 1;
  while (first > 0 && states[first - 1].in_liquidation) first--;
  const ended = last.extras?.[LIQUIDATION_ENDED];
  return {
    from: states[first].valid_from,
    ended_on: typeof ended === 'string' ? ended : null,
    own_years: hasLiquidationYears(last.legal_form),
  };
}

/** All fiscal years ending in `year`. Usually one; two when the start month
 * moves within the year, none before the founding. The winding up of a
 * corporation starts a year of its own. */
export function fiscalYears(
  profiles: YearFacts | readonly YearFacts[],
  year: number,
): FiscalYear[] {
  const states = ([] as YearFacts[]).concat(profiles);
  states.sort((a, b) => a.valid_from.localeCompare(b.valid_from));
  if (states.length === 0) return [];
  const founded = states.reduce<string | null>(
    (found, s) => s.founded_on ?? found,
    null,
  );
  const liquidation = liquidationPeriod(states);
  const own =
    liquidation?.own_years && liquidation.from > states[0].valid_from
      ? liquidation.from
      : null;
  const ended = liquidation?.ended_on ?? null;
  // First days of fiscal years around `year`, per state of the profile.
  const starts = new Set<string>();
  states.forEach((state, i) => {
    const from = i === 0 ? '0000-01-01' : state.valid_from;
    const until = states[i + 1]?.valid_from ?? '9999-12-31';
    const keeps = state.extras?.[LIQUIDATION_KEEPS_YEAR] === true;
    for (let y = year - 2; y <= year + 1; y++) {
      const start =
        own && state.in_liquidation && from >= own && !keeps
          ? sameDay(own, y)
          : iso(y, state.fiscal_year_start_month, 1);
      if (start >= from && start < until) starts.add(start);
    }
    if (from === own) starts.add(own);
    const previous = states[i - 1];
    if (
      previous &&
      previous.fiscal_year_start_month !== state.fiscal_year_start_month &&
      !(own && from > own && !keeps)
    )
      starts.add(state.valid_from);
  });
  const sorted = [...starts].filter(
    (s) => (!founded || s > founded) && (!ended || s <= ended),
  );
  if (founded) sorted.push(founded);
  if (ended) sorted.push(addDays(ended, 1));
  sorted.sort();
  const result: FiscalYear[] = [];
  for (let i = 0; i + 1 < sorted.length; i++) {
    const from = sorted[i];
    const to = addDays(sorted[i + 1], -1);
    if (Number(to.slice(0, 4)) !== year) continue;
    const full = addDays(sameDay(from, Number(from.slice(0, 4)) + 1), -1);
    result.push({ year, from, to, short: to < full });
  }
  return result.length > 1 ? result.map((r, part) => ({ ...r, part })) : result;
}

/** The fiscal year ending in `year`, or null before the founding. If the start
 * month moved within the year, the last one; use `fiscalYears` for both. */
export function fiscalYearRange(
  profiles: YearFacts | readonly YearFacts[],
  year: number,
): FiscalYear | null {
  return fiscalYears(profiles, year).at(-1) ?? null;
}

/** One fiscal year ending in `year`: the one ending on `endsOn`, otherwise the
 * last. */
export function pickFiscalYear(
  profiles: readonly YearFacts[],
  year: number,
  endsOn?: string,
): FiscalYear | null {
  const years = fiscalYears(profiles, year);
  return (endsOn ? years.find((y) => y.to === endsOn) : years.at(-1)) ?? null;
}

/** The fiscal year that ended the day before this one began. */
export const previousFiscalYear = (
  profiles: readonly YearFacts[],
  range: Pick<FiscalYear, 'from'>,
): FiscalYear | null => fiscalYearAt(profiles, addDays(range.from, -1));

/** The fiscal year that contains a date. */
export function fiscalYearAt(
  profiles: YearFacts | readonly YearFacts[],
  date: string,
): FiscalYear | null {
  const y = Number(date.slice(0, 4));
  for (const year of [y, y + 1])
    for (const range of fiscalYears(profiles, year))
      if (range.from <= date && date <= range.to) return range;
  return null;
}

/** § 4a Abs. 1 Nr. 1 EStG: agriculture has a year of its own in every form. */
export const calendarYearOnly = (form: LegalForm, activity: Activity) =>
  form.fiscal_year === 'calendar' && activity !== 'agriculture';

export function profitMethodRule(
  form: LegalForm,
  activity: Activity,
): ProfitMethodRule | undefined {
  return form.profit_methods.find((r) => r.activity === activity);
}

export interface TaxProperties {
  income_tax: IncomeTaxKind;
  /** yes, no, or only for the economic business (§ 2 Abs. 3 GewStG). */
  trade_tax: 'yes' | 'economic_only' | 'no';
  /** EUR, § 11 Abs. 1 GewStG. */
  trade_tax_allowance: number;
  /** EUR, § 24 KStG. */
  corporate_tax_allowance: number;
  /** § 20 UStG: free of the turnover limit, or up to 800,000 EUR. */
  cash_vat: 'unlimited' | 'turnover' | 'none';
  /** Private withdrawals exist only where people own the business directly. */
  private_accounts: boolean;
}

/** Tax properties of a stored profile: form, activity and additions. */
export function taxProperties(profile: {
  legal_form: string;
  vat_status?: string;
  activity: Activity;
  corporate_tax_option?: boolean;
  charitable?: boolean;
}): TaxProperties | undefined {
  const form = profileForm(profile);
  if (!form) return undefined;
  // § 1a KStG, § 2 Abs. 8 GewStG: treated as a corporation.
  const option = profile.corporate_tax_option === true;
  const direct = ['owner', 'partners', 'limited_partners'].includes(
    form.capital,
  );
  let tradeTax: TaxProperties['trade_tax'] = 'no';
  if (option || form.trade_tax === 'always') tradeTax = 'yes';
  else if (form.trade_tax === 'economic_only') tradeTax = 'economic_only';
  else if (
    form.trade_tax === 'if_commercial' &&
    profile.activity === 'commercial'
  )
    tradeTax = 'yes';
  return {
    income_tax: option ? 'corporate' : form.income_tax,
    trade_tax: tradeTax,
    trade_tax_allowance:
      option || tradeTax === 'no'
        ? 0
        : // § 11 Abs. 1 Satz 3 Nr. 2 GewStG names the charitable bodies of
          // § 3 Nr. 6, a gGmbH among them.
          profile.charitable && form.income_tax === 'corporate'
          ? 5_000
          : form.trade_tax_allowance,
    corporate_tax_allowance: form.corporate_tax_allowance,
    cash_vat: !form.vat
      ? 'none'
      : (direct && profile.activity === 'freelance') ||
          form.capital === 'public'
        ? 'unlimited'
        : 'turnover',
    private_accounts: direct,
  };
}

/** Which rules sort the bookings of a body into spheres; null: none do. With a
 * balance sheet the result is taxed as a whole, as before. */
export type SphereScheme = 'charitable' | 'separate_income';
export function sphereScheme(profile: {
  legal_form: string;
  charitable: boolean;
  profit_method: string;
}): SphereScheme | null {
  if (profile.charitable) return 'charitable';
  return profile.profit_method !== 'balance' &&
    profileForm(profile)?.separate_income
    ? 'separate_income'
    : null;
}

/** § 18 Abs. 2 UStG: usually quarterly. In the founding year and the year after
 * it is monthly (Satz 4); Satz 6 suspends that for 2021 to 2026. Above 9,000 EUR
 * of VAT in the previous year it is monthly as well; the user has to say so. */
export function defaultVatPeriod(
  foundedOn: string | null,
  date: string,
): 'monthly' | 'quarterly' {
  const year = Number(date.slice(0, 4));
  const suspended = year >= 2021 && year <= 2026;
  return !suspended && foundedOn && Number(foundedOn.slice(0, 4)) >= year - 1
    ? 'monthly'
    : 'quarterly';
}

/** The period of a state in another year. Quarterly from a year in which the
 * monthly duty of founders was suspended does not carry over into a year in
 * which it applies. */
export function vatPeriodIn(
  state: {
    valid_from: string;
    vat_period: 'monthly' | 'quarterly' | 'yearly';
    founded_on: string | null;
  },
  date: string,
): 'monthly' | 'quarterly' | 'yearly' {
  return state.vat_period === 'quarterly' &&
    state.valid_from.slice(0, 4) < date.slice(0, 4)
    ? defaultVatPeriod(state.founded_on, date)
    : state.vat_period;
}

export interface FieldIssue {
  field: string;
  code: string;
  message: string;
}

/** Everything a profile state must satisfy, derived from the catalogue. */
export function profileIssues(profile: {
  valid_from: string;
  legal_form: string;
  activity: Activity;
  profit_method: string;
  founded_on: string | null;
  fiscal_year_start_month: number;
  vat_status: string;
  vat_method: string;
  vat_period: string;
  vat_extension: boolean;
  charitable: boolean;
  corporate_tax_option: boolean;
  in_formation: boolean;
  in_liquidation: boolean;
  register_type: string | null;
  /** EUR */
  share_capital: number | null;
  extras?: Record<string, unknown>;
}): FieldIssue[] {
  const issues: FieldIssue[] = [];
  const add = (field: string, code: string, message: string) =>
    issues.push({ field, code, message });
  const form = profileForm(profile);
  if (!form) {
    add(
      'legal_form',
      'unknown_legal_form',
      'Diese Unternehmensform gibt es nicht.',
    );
    return issues;
  }
  if (!form.activities.includes(profile.activity))
    add(
      'activity',
      'activity_not_allowed',
      `Diese Tätigkeit passt nicht zu ${form.label}.`,
    );
  const methods = profitMethodRule(form, profile.activity);
  if (methods && !(methods.allowed as string[]).includes(profile.profit_method))
    add(
      'profit_method',
      'profit_method_not_allowed',
      `${methods.reason} (${methods.basis})`,
    );
  if (profile.founded_on && profile.valid_from < profile.founded_on)
    add(
      'valid_from',
      'before_founding',
      'Der Stand kann nicht vor der Gründung beginnen.',
    );
  if (
    calendarYearOnly(form, profile.activity) &&
    profile.fiscal_year_start_month !== 1
  )
    add(
      'fiscal_year_start_month',
      'calendar_year_required',
      `Das Geschäftsjahr ist hier das Kalenderjahr (${form.fiscal_year_basis}).`,
    );
  if (!form.vat && profile.vat_status !== 'exempt')
    add(
      'vat_status',
      'vat_not_supported',
      form.vat_option
        ? `${form.label}: Möglich ist nur der Verzicht auf die Steuerbefreiung (${form.vat_option}).`
        : `${form.label} wird ohne Umsatzsteuer geführt.`,
    );
  if (
    form.vat_option &&
    profile.vat_status === 'regular' &&
    profile.vat_method !== 'ist'
  )
    add(
      'vat_method',
      'cash_method_required',
      `${form.label}: Hausgeld wird erst bei Zahlung gebucht. Deshalb geht nur die Versteuerung nach Zahlung (§ 20 UStG).`,
    );
  if (
    profile.vat_extension &&
    (profile.vat_status !== 'regular' || profile.vat_period === 'yearly')
  )
    add(
      'vat_extension',
      'extension_needs_return',
      'Eine Dauerfristverlängerung gibt es nur mit monatlicher oder vierteljährlicher Voranmeldung (§ 46 UStDV).',
    );
  if (profile.charitable && !form.charitable_possible)
    add(
      'charitable',
      'not_possible',
      `${form.label} kann nicht gemeinnützig sein (§ 51 AO).`,
    );
  if (profile.corporate_tax_option && !form.corporate_tax_option_possible)
    add(
      'corporate_tax_option',
      'not_possible',
      `${form.label} kann nicht zur Körperschaftsteuer wechseln (§ 1a KStG).`,
    );
  if (profile.in_formation && !form.in_formation_possible)
    add(
      'in_formation',
      'not_possible',
      `Der Zusatz „in Gründung“ passt nicht zu ${form.label}.`,
    );
  if (profile.in_liquidation && !form.liquidation_possible)
    add(
      'in_liquidation',
      'not_possible',
      `Der Zusatz „in Liquidation“ passt nicht zu ${form.label}.`,
    );
  if (profile.in_formation && profile.in_liquidation)
    add(
      'in_liquidation',
      'contradiction',
      'Gründung und Liquidation schließen sich aus.',
    );
  const ended = profile.extras?.[LIQUIDATION_ENDED];
  if (ended !== undefined && ended !== null) {
    if (typeof ended !== 'string' || !isDate(ended))
      add('extras', 'liquidation_end_invalid', 'Das Ende ist kein Datum.');
    else if (!profile.in_liquidation || ended < profile.valid_from)
      add(
        'extras',
        'liquidation_end_invalid',
        'Das Ende der Liquidation liegt nach ihrem Beginn.',
      );
  }
  if (profile.register_type !== null && profile.register_type !== form.register)
    add(
      'register_type',
      'wrong_register',
      `Dieses Register passt nicht zu ${form.label}.`,
    );
  if (profile.share_capital !== null) {
    if (
      form.minimum_capital !== null &&
      profile.share_capital < form.minimum_capital
    )
      add(
        'share_capital',
        'below_minimum',
        `Das Kapital beträgt mindestens ${euro(form.minimum_capital)} (${form.minimum_capital_basis}).`,
      );
    if (
      form.capital_below !== null &&
      profile.share_capital >= form.capital_below
    )
      add(
        'share_capital',
        'above_maximum',
        `Das Kapital muss unter ${euro(form.capital_below)} liegen (${form.minimum_capital_basis}).`,
      );
  }
  return issues;
}

const isDate = (value: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(value)) &&
  new Date(value).toISOString().slice(0, 10) === value;

const euro = (value: number) => `${value.toLocaleString('de-DE')} €`;

/** Proposal from a company name, e.g. "Muster GmbH & Co. KG". */
export function suggestLegalForm(
  name: string,
  forms: readonly LegalForm[],
): {
  legal_form: string;
  charitable: boolean;
  in_formation: boolean;
  in_liquidation: boolean;
} | null {
  const squash = (s: string) =>
    s
      .toLowerCase()
      .replace(/\(haftungsbeschränkt\)/g, ' ')
      .replace(/\bund co\b/g, '& co')
      .replace(/\./g, ' ')
      .replace(/\s*&\s*/g, ' & ')
      .replace(/\s+/g, ' ')
      .trim();
  let text = squash(name);
  const addition = / i ?(g|l)$/.exec(text);
  if (addition) text = text.slice(0, addition.index);
  let best: { form: LegalForm; length: number; charitable: boolean } | null =
    null;
  for (const form of forms) {
    if (!form.suffix || form.foreign) continue;
    const pattern = squash(form.suffix)
      .split(' ')
      .map((part) => part.replace(/[^\p{L}\p{N}&]/gu, ''))
      .join(' ?');
    const match = new RegExp(`(?:^|[\\s-])(g?)${pattern}$`, 'u').exec(text);
    if (match && (!best || pattern.length > best.length))
      best = {
        form,
        length: pattern.length,
        charitable: match[1] === 'g' && form.charitable_possible,
      };
  }
  if (!best) return null;
  return {
    legal_form: best.form.key,
    charitable: best.charitable,
    in_formation: addition?.[1] === 'g' && best.form.in_formation_possible,
    in_liquidation: addition?.[1] === 'l' && best.form.liquidation_possible,
  };
}
