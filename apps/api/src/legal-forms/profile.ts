import { findLegalForm } from './catalogue';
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
}

type YearFacts = Pick<
  ProfileFacts,
  'valid_from' | 'founded_on' | 'fiscal_year_start_month'
>;

/** All fiscal years ending in `year`. Usually one; two when the start month
 * moves within the year, none before the founding. */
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
  // First days of fiscal years around `year`, per state of the profile.
  const starts = new Set<string>();
  states.forEach((state, i) => {
    const from = i === 0 ? '0000-01-01' : state.valid_from;
    const until = states[i + 1]?.valid_from ?? '9999-12-31';
    for (let y = year - 2; y <= year + 1; y++) {
      const start = iso(y, state.fiscal_year_start_month, 1);
      if (start >= from && start < until) starts.add(start);
    }
    const previous = states[i - 1];
    if (
      previous &&
      previous.fiscal_year_start_month !== state.fiscal_year_start_month
    )
      starts.add(state.valid_from);
  });
  const sorted = [...starts].filter((s) => !founded || s > founded);
  if (founded) sorted.push(founded);
  sorted.sort();
  const result: FiscalYear[] = [];
  for (let i = 0; i + 1 < sorted.length; i++) {
    const from = sorted[i];
    const to = addDays(sorted[i + 1], -1);
    if (Number(to.slice(0, 4)) !== year) continue;
    const full = addDays(
      iso(Number(from.slice(0, 4)) + 1, Number(from.slice(5, 7)), 1),
      -1,
    );
    result.push({ year, from, to, short: from.slice(8) !== '01' || to < full });
  }
  return result;
}

/** The fiscal year ending in `year`, or null before the founding. If the start
 * month moved within the year, the last one; use `fiscalYears` for both. */
export function fiscalYearRange(
  profiles: YearFacts | readonly YearFacts[],
  year: number,
): FiscalYear | null {
  return fiscalYears(profiles, year).at(-1) ?? null;
}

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
  activity: Activity;
  corporate_tax_option?: boolean;
}): TaxProperties | undefined {
  const form = findLegalForm(profile.legal_form);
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
      option || tradeTax === 'no' ? 0 : form.trade_tax_allowance,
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
  vat_period: string;
  vat_extension: boolean;
  charitable: boolean;
  corporate_tax_option: boolean;
  in_formation: boolean;
  in_liquidation: boolean;
  register_type: string | null;
  /** EUR */
  share_capital: number | null;
}): FieldIssue[] {
  const issues: FieldIssue[] = [];
  const add = (field: string, code: string, message: string) =>
    issues.push({ field, code, message });
  const form = findLegalForm(profile.legal_form);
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
  if (form.fiscal_year === 'calendar' && profile.fiscal_year_start_month !== 1)
    add(
      'fiscal_year_start_month',
      'calendar_year_required',
      `Das Geschäftsjahr ist hier das Kalenderjahr (${form.fiscal_year_basis}).`,
    );
  if (!form.vat && profile.vat_status !== 'exempt')
    add(
      'vat_status',
      'vat_not_supported',
      `${form.label} wird ohne Umsatzsteuer geführt.`,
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
