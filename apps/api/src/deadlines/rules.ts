import type { CompanyProfile } from '../legal-forms/legal-forms.service';
import { assessmentOf } from '../legal-forms/assessment';
import { profileForm } from '../legal-forms/catalogue';
import {
  addDays,
  fiscalYears,
  liquidationPeriod,
  profileAt,
  taxProperties,
  vatPeriodIn,
  type TaxProperties,
} from '../legal-forms/profile';
import type { LegalForm } from '../legal-forms/types';
import { nextWorkingDay } from './holidays';

/** Statutory dates of a company profile. Pure functions, ISO dates. */

export const DEADLINE_CATEGORIES = [
  { key: 'vat', label: 'Umsatzsteuer' },
  { key: 'income', label: 'Einkommensteuer und Gewinnfeststellung' },
  { key: 'corporate', label: 'Körperschaftsteuer' },
  { key: 'trade', label: 'Gewerbesteuer' },
  { key: 'closing', label: 'Jahresabschluss' },
  { key: 'charity', label: 'Gemeinnützigkeit' },
  { key: 'community', label: 'Eigentümergemeinschaft' },
] as const;
export type DeadlineCategory = (typeof DEADLINE_CATEGORIES)[number]['key'];

export type DeadlineProfile = Pick<
  CompanyProfile,
  | 'valid_from'
  | 'legal_form'
  | 'activity'
  | 'profit_method'
  | 'founded_on'
  | 'fiscal_year_start_month'
  | 'vat_status'
  | 'vat_period'
  | 'vat_extension'
  | 'tax_advisor'
  | 'charitable'
  | 'charitable_notice_kind'
  | 'charitable_notice_date'
  | 'corporate_tax_option'
  | 'size_class'
> &
  Partial<Pick<CompanyProfile, 'in_liquidation' | 'extras'>>;

export interface Deadline {
  key: string;
  /** 2026-11, 2026-Q4, 2026 or the id of the event. */
  period: string;
  category: DeadlineCategory;
  title: string;
  period_label: string;
  /** Day named by the statute; null: no fixed statutory day. */
  statutory_date: string | null;
  /** After § 108 Abs. 3 AO. */
  due_date: string | null;
  shifted_because: string | null;
  basis: string;
  /** Applies only under this condition. */
  condition: string | null;
  note: string | null;
}

export interface DeadlineInput {
  today: string;
  profiles: readonly DeadlineProfile[];
  state: string | null;
  /** Quarters (2026-Q4) with services to businesses in other EU countries. */
  recapitulative_quarters: readonly string[];
  distributions: ReadonlyArray<{ id: string; paid_on: string }>;
  /** Computed size class, used while the profile names none. */
  size_class?: CompanyProfile['size_class'];
}

const pad = (n: number) => String(n).padStart(2, '0');
const MONTHS =
  'Januar Februar März April Mai Juni Juli August September Oktober November Dezember'.split(
    ' ',
  );

/** Last day of the month `months` after the month of `date`. */
export function endOfMonthAfter(date: string, months: number): string {
  const d = new Date(
    Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) + months, 0),
  );
  return d.toISOString().slice(0, 10);
}

/** One month later, on the last day of a shorter month (§ 188 Abs. 3 BGB). */
const oneMonthAfter = (date: string): string => {
  const last = endOfMonthAfter(date, 1);
  const same = `${last.slice(0, 8)}${date.slice(8)}`;
  return same > last ? last : same;
};

/** State on a date. Before the first state the first one applies back to the
 * founding, because a profile is usually entered later. */
export function stateOn(
  profiles: readonly DeadlineProfile[],
  date: string,
): { profile: DeadlineProfile; form: LegalForm; tax: TaxProperties } | null {
  const first = profiles.reduce<DeadlineProfile | undefined>(
    (a, b) => (!a || b.valid_from < a.valid_from ? b : a),
    undefined,
  );
  const profile =
    profileAt(profiles, date) ??
    (first?.founded_on && first.founded_on <= date ? first : undefined);
  const form = profileForm(profile);
  const tax = profile && taxProperties(profile);
  if (!profile || !form || !tax) return null;
  if (profile.founded_on && profile.founded_on > date) return null;
  return { profile, form, tax };
}

/** Federal state whose holidays move a date. */
export const holidayState = (
  profiles: readonly (DeadlineProfile & {
    federal_state: CompanyProfile['federal_state'];
  })[],
  today: string,
): string | null => {
  const current = stateOn(profiles, today)?.profile;
  return (
    (profiles.find((p) => p === current) ?? profiles.at(-1))?.federal_state ??
    null
  );
};

/** Dates of one fiscal year for the guided annual closing, taken from the
 * same list as every other date. */
export function closingDates(
  input: Pick<DeadlineInput, 'today' | 'profiles' | 'state'>,
  range: { year: number; to: string },
  /** Calendar year of the VAT return, if it is another one. */
  links?: { vat: { year: number } | null },
) {
  const vatYear = links ? links.vat?.year : range.year;
  // The VAT return of a calendar year that ended before the fiscal year can be
  // due before the last day of the fiscal year.
  const from = `${vatYear ?? range.year}-12-31`;
  const all = computeDeadlines(
    { ...input, recapitulative_quarters: [], distributions: [] },
    from < range.to ? from : range.to,
    `${range.year + 3}-12-31`,
  );
  const pick = (key: string, period: string) => {
    const found = all.find((d) => d.key === key && d.period === period);
    return found
      ? { date: found.due_date, basis: found.basis }
      : { date: null, basis: '' };
  };
  const only = <K extends string>(key: K, found: ReturnType<typeof pick>) =>
    (found.date ? { [key]: found } : {}) as Partial<
      Record<K, ReturnType<typeof pick>>
    >;
  return {
    corporate_tax: pick('corporate_tax_return', String(range.year)),
    ...only(
      'profit_assessment',
      pick('profit_assessment_return', String(range.year)),
    ),
    ...only('owner_tax', pick('income_tax_return', String(range.year))),
    trade_tax: pick('trade_tax_return', String(range.year)),
    vat: pick('vat_annual_return', String(vatYear)),
    publication: pick('closing_publication', range.to),
  };
}
export type ClosingDates = ReturnType<typeof closingDates>;

/** Art. 97 § 36 Abs. 3 EGAO: longer time for the returns of 2023 and 2024.
 * Months without an adviser, and the days with one. */
const LONGER: Record<
  number,
  { months: number; advised: string; advised_farm: string }
> = {
  2023: { months: 8, advised: '2025-05-31', advised_farm: '2025-10-31' },
  2024: { months: 7, advised: '2026-04-30', advised_farm: '2026-09-30' },
};

const PREPAID = 'Nur, wenn ein Bescheid Vorauszahlungen festsetzt.';

/** Every date with a due day in [from, to] and the open-ended tasks of the
 * years that ended before `to`. */
export function computeDeadlines(
  input: DeadlineInput,
  from: string,
  to: string,
): Deadline[] {
  const { profiles } = input;
  const winding = liquidationPeriod(profiles);
  /** Last day of the business once its winding up is over. */
  const ended = winding?.ended_on ?? null;
  const result: Deadline[] = [];
  const add = (
    d: Omit<Deadline, 'due_date' | 'shifted_because' | 'condition' | 'note'> & {
      condition?: string | null;
      note?: string | null;
      /** § 108 Abs. 3 AO covers periods of tax law only. */
      shift?: boolean;
    },
  ) => {
    const { shift = true, condition = null, note = null, ...rest } = d;
    const moved =
      d.statutory_date === null
        ? { date: null, reason: null }
        : shift
          ? nextWorkingDay(d.statutory_date, input.state)
          : { date: d.statutory_date, reason: null };
    if (moved.date !== null && (moved.date < from || moved.date > to)) return;
    // Tasks without a fixed day belong to the last two finished years.
    if (
      moved.date === null &&
      (`${d.period}-12-31` >= input.today ||
        Number(d.period) < Number(input.today.slice(0, 4)) - 2)
    )
      return;
    result.push({
      ...rest,
      due_date: moved.date,
      shifted_because: moved.reason,
      condition,
      note,
    });
  };

  const firstYear = Number(from.slice(0, 4)) - 3;
  const lastYear = Number(to.slice(0, 4)) + 1;
  for (let year = firstYear; year <= lastYear; year++) {
    vatDates(year);
    prepayments(year);
    annualReturns(year);
    closings(year);
    community(year);
  }
  for (const d of input.distributions) {
    const at = stateOn(profiles, d.paid_on);
    if (at?.tax.income_tax !== 'corporate') continue;
    add({
      key: 'capital_gains_tax',
      period: d.id,
      category: 'corporate',
      title: 'Kapitalertragsteuer auf Ausschüttung',
      period_label: `Auszahlung am ${d.paid_on.split('-').reverse().join('.')}`,
      statutory_date: d.paid_on,
      basis: '§ 44 Abs. 1 Satz 5 EStG',
      note: 'Anmelden und zahlen am Tag der Auszahlung.',
      shift: false,
    });
  }
  charityNotice();
  return result.sort(
    (a, b) =>
      (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999') ||
      a.key.localeCompare(b.key) ||
      a.period.localeCompare(b.period),
  );

  function vatDates(year: number) {
    for (let month = 1; month <= 12; month++) {
      const end = endOfMonthAfter(`${year}-${pad(month)}-01`, 0);
      const at = stateOn(profiles, end);
      const over = (months: number) =>
        ended !== null && ended <= endOfMonthAfter(end, -months);
      if (!at || !at.form.vat || at.profile.vat_status !== 'regular') continue;
      const { vat_extension } = at.profile;
      const vat_period = vatPeriodIn(at.profile, end);
      const founders = vat_period !== at.profile.vat_period;
      const quarter = month / 3;
      const quarterly = vat_period === 'quarterly' && month % 3 === 0;
      if (
        (vat_period === 'monthly' || quarterly) &&
        !over(vat_period === 'quarterly' ? 3 : 1)
      )
        add({
          key: 'vat_return',
          period: quarterly ? `${year}-Q${quarter}` : end.slice(0, 7),
          category: 'vat',
          title: 'Umsatzsteuer-Voranmeldung',
          period_label: quarterly
            ? `${quarter}. Quartal ${year}`
            : `${MONTHS[month - 1]} ${year}`,
          statutory_date: addDays(
            endOfMonthAfter(end, vat_extension ? 1 : 0),
            10,
          ),
          basis: vat_extension
            ? '§ 18 Abs. 1 UStG, § 46 UStDV'
            : '§ 18 Abs. 1 UStG',
          note:
            [
              vat_extension && 'Mit Dauerfristverlängerung.',
              founders &&
                'Ab 2027 im Jahr der Gründung und im Jahr danach monatlich. Stelle es in den Unternehmensdaten um.',
            ]
              .filter(Boolean)
              .join(' ') || null,
        });
      if (
        month % 3 === 0 &&
        !over(3) &&
        input.recapitulative_quarters.includes(`${year}-Q${quarter}`)
      )
        add({
          key: 'recapitulative_statement',
          period: `${year}-Q${quarter}`,
          category: 'vat',
          title: 'Zusammenfassende Meldung',
          period_label: `${quarter}. Quartal ${year}`,
          statutory_date: addDays(end, 25),
          basis: '§ 18a Abs. 2 UStG',
          note: 'Leistungen an Unternehmen in anderen EU-Ländern.',
        });
    }
    // § 48 Abs. 2 UStDV: the statutory day of the first return, without the
    // extension.
    const january = stateOn(profiles, `${year}-01-31`);
    if (
      (!ended || ended >= `${year}-01-01`) &&
      january?.form.vat &&
      january.profile.vat_status === 'regular' &&
      vatPeriodIn(january.profile, `${year}-01-31`) === 'monthly' &&
      january.profile.vat_extension
    )
      add({
        key: 'vat_special_prepayment',
        period: String(year),
        category: 'vat',
        title: 'Sondervorauszahlung Umsatzsteuer',
        period_label: String(year),
        statutory_date: `${year}-02-10`,
        basis: '§§ 47, 48 UStDV',
        note: 'Ein Elftel der Vorauszahlungen des Vorjahres.',
      });
  }

  function prepayments(year: number) {
    for (const [i, day] of ['03-10', '06-10', '09-10', '12-10'].entries()) {
      const date = `${year}-${day}`;
      if (ended && ended < date) continue;
      const at = stateOn(profiles, date);
      if (!at) continue;
      const corporate = at.tax.income_tax === 'corporate';
      if (!corporate && at.tax.income_tax !== 'owner') continue;
      if (idealOnly(at)) continue;
      add({
        key: corporate ? 'corporate_tax_prepayment' : 'income_tax_prepayment',
        period: `${year}-Q${i + 1}`,
        category: corporate ? 'corporate' : 'income',
        title: corporate
          ? 'Vorauszahlung Körperschaftsteuer'
          : 'Vorauszahlung Einkommensteuer',
        period_label: `${i + 1}. Quartal ${year}`,
        statutory_date: date,
        basis: corporate
          ? '§ 31 Abs. 1 KStG, § 37 Abs. 1 EStG'
          : '§ 37 Abs. 1 EStG',
        condition: PREPAID,
      });
    }
    for (const [i, day] of ['02-15', '05-15', '08-15', '11-15'].entries()) {
      const date = `${year}-${day}`;
      if (ended && ended < date) continue;
      const at = stateOn(profiles, date);
      if (!at || at.tax.trade_tax === 'no' || idealOnly(at)) continue;
      add({
        key: 'trade_tax_prepayment',
        period: `${year}-Q${i + 1}`,
        category: 'trade',
        title: 'Vorauszahlung Gewerbesteuer',
        period_label: `${i + 1}. Quartal ${year}`,
        statutory_date: date,
        basis: '§ 19 Abs. 1 GewStG',
        condition: PREPAID,
      });
    }
  }

  function annualReturns(year: number) {
    if (ended && ended < `${year}-01-01`) return;
    const at = stateOn(profiles, `${year}-12-31`);
    if (!at) return;
    const { profile, form, tax } = at;
    const longer = LONGER[year];
    const months = longer?.months ?? 7;
    let due = endOfMonthAfter(`${year}-12-31`, months);
    let basis = '§ 149 Abs. 2 AO';
    let note: string | null = null;
    // § 149 Abs. 2 Satz 2 AO: agriculture with its own fiscal year.
    const farmYear =
      profile.activity === 'agriculture'
        ? [year, year + 1]
            .flatMap((y) => fiscalYears(profiles, y))
            .find(
              (f) => f.from.startsWith(`${year}-`) && !f.to.endsWith('-12-31'),
            )
        : undefined;
    if (farmYear) {
      const later = endOfMonthAfter(farmYear.to, months);
      if (later > due) due = later;
    }
    if (profile.tax_advisor) {
      basis = '§ 149 Abs. 3 AO';
      note = 'Frist mit Steuerberatung.';
      due = farmYear
        ? (longer?.advised_farm ?? `${year + 2}-07-31`)
        : (longer?.advised ?? endOfMonthAfter(`${year + 2}-02-01`, 0));
    }
    const annual = (
      key: string,
      category: DeadlineCategory,
      title: string,
      law: string,
      condition: string | null = null,
    ) =>
      add({
        key,
        category,
        title,
        period: String(year),
        period_label: String(year),
        statutory_date: due,
        basis: `${law}, ${basis}`,
        condition,
        note,
      });
    if (form.vat && profile.vat_status === 'regular')
      if (ended && ended < `${year}-12-31`)
        add({
          key: 'vat_annual_return',
          category: 'vat',
          title: 'Letzte Umsatzsteuererklärung',
          period: String(year),
          period_label: `${year} bis ${ended.split('-').reverse().join('.')}`,
          statutory_date: oneMonthAfter(ended),
          basis: '§ 18 Abs. 3 Satz 2, § 16 Abs. 3 UStG',
          note: 'Die Firma ist beendet.',
        });
      else
        annual(
          'vat_annual_return',
          'vat',
          'Umsatzsteuererklärung',
          '§ 18 Abs. 3 UStG',
        );
    if (tax.income_tax === 'owner')
      annual(
        'income_tax_return',
        'income',
        `Einkommensteuererklärung mit Anlage ${ownerAnnex(profile.activity)}${profile.profit_method === 'euer' ? ' und Anlage EÜR' : ' und E-Bilanz'}`,
        '§ 25 Abs. 3 EStG',
      );
    if (tax.income_tax === 'partners')
      annual(
        'profit_assessment_return',
        'income',
        `Feststellungserklärung${profile.profit_method === 'euer' ? ' mit Anlage EÜR' : ' mit E-Bilanz'}`,
        '§§ 180, 181 AO',
      );
    // The winding up of a corporation is taxed at its end, § 11 KStG.
    const assessed =
      !winding?.own_years ||
      fiscalYears(profiles, year).some(
        (y) => assessmentOf(profiles, y).to === y.to,
      );
    if (tax.income_tax === 'corporate' && assessed) {
      if (profile.charitable)
        add({
          key: 'charity_tax_return',
          period: String(year),
          category: 'charity',
          title: 'Steuererklärung für Gemeinnützige',
          period_label: String(year),
          statutory_date: null,
          basis: '§ 149 Abs. 1 Satz 2 AO',
          note: 'Das Finanzamt fordert dazu auf und nennt den Zeitraum.',
        });
      else
        annual(
          'corporate_tax_return',
          'corporate',
          `Körperschaftsteuererklärung${profile.profit_method === 'balance' ? ' mit E-Bilanz' : ''}`,
          '§ 31 Abs. 1 KStG',
        );
    }
    // § 25 GewStDV: who has to file.
    const personal =
      tax.income_tax === 'owner' || tax.income_tax === 'partners';
    if (tax.trade_tax !== 'no' && !idealOnly(at) && assessed)
      annual(
        'trade_tax_return',
        'trade',
        'Gewerbesteuererklärung',
        '§ 14a GewStG, § 25 GewStDV',
        personal
          ? 'Nur bei mehr als 24.500 € Gewerbeertrag, bei festgestelltem Verlustvortrag oder auf Aufforderung.'
          : tax.trade_tax_allowance > 0
            ? 'Nur für einen wirtschaftlichen Betrieb mit mehr als 5.000 € Gewerbeertrag, bei festgestelltem Verlustvortrag oder auf Aufforderung.'
            : null,
      );
  }

  function closings(year: number) {
    for (const range of fiscalYears(profiles, year)) {
      const at = stateOn(profiles, range.to);
      if (!at) continue;
      const { closing } = at.form;
      const size = at.profile.size_class ?? input.size_class ?? null;
      const small = size === 'micro' || size === 'small';
      const label = range.to.endsWith('-12-31')
        ? String(year)
        : `Geschäftsjahr bis ${range.to.split('-').reverse().join('.')}`;
      const unknown =
        size === null &&
        closing.size_classes &&
        closing.preparation_months !== closing.preparation_months_small;
      const step = (
        key: string,
        title: string,
        normal: number | null,
        reduced: number | null,
      ) => {
        const months = small ? reduced : normal;
        if (months === null) return;
        add({
          key,
          period: range.to,
          category: 'closing',
          title,
          period_label: label,
          statutory_date: endOfMonthAfter(range.to, months),
          basis: closing.basis,
          note:
            unknown && reduced !== null && reduced !== normal
              ? `Kleine Gesellschaften haben ${reduced} Monate.`
              : null,
          // § 193 BGB covers declarations and payments, not these duties.
          shift: false,
        });
      };
      step(
        'closing_preparation',
        'Jahresabschluss aufstellen',
        closing.preparation_months,
        closing.preparation_months_small,
      );
      step(
        'closing_adoption',
        'Jahresabschluss feststellen',
        closing.adoption_months,
        closing.adoption_months_small,
      );
      step(
        'closing_publication',
        small && size === 'micro'
          ? 'Bilanz hinterlegen oder offenlegen'
          : 'Jahresabschluss offenlegen',
        closing.publication_months,
        closing.publication_months,
      );
    }
  }

  function community(year: number) {
    const at = stateOn(profiles, `${year}-12-31`);
    if (at?.form.capital !== 'community') return;
    for (const [key, title, basis] of [
      ['community_statement', 'Jahresabrechnung erstellen', '§ 28 Abs. 2 WEG'],
      ['community_assets', 'Vermögensbericht erstellen', '§ 28 Abs. 4 WEG'],
    ])
      add({
        key,
        period: String(year),
        category: 'community',
        title,
        period_label: String(year),
        statutory_date: null,
        basis,
        note: 'Nach Ablauf des Kalenderjahres. Das Gesetz nennt keinen festen Tag.',
      });
  }

  /** § 63 Abs. 5 AO: last day on which donation receipts may be issued. */
  function charityNotice() {
    const at = stateOn(profiles, to) ?? stateOn(profiles, from);
    const date = at?.profile.charitable_notice_date;
    const kind = at?.profile.charitable_notice_kind;
    if (!at?.profile.charitable || !date || !kind) return;
    const years = kind === 'exemption' ? 5 : 3;
    const day = date.slice(5) === '02-29' ? '02-28' : date.slice(5);
    add({
      key: 'charity_notice',
      period: date,
      category: 'charity',
      title:
        kind === 'exemption'
          ? 'Freistellungsbescheid läuft ab'
          : 'Bescheid zur Satzung läuft ab',
      period_label: `Bescheid vom ${date.split('-').reverse().join('.')}`,
      statutory_date: `${Number(date.slice(0, 4)) + years}-${day}`,
      basis: '§ 63 Abs. 5 AO',
      note: 'Danach keine Spendenbescheinigungen mehr ohne neuen Bescheid.',
      shift: false,
    });
  }
}

/** A charitable body without a business of its own has no prepayments. */
const idealOnly = (at: { profile: DeadlineProfile }) =>
  at.profile.charitable && at.profile.activity === 'nonprofit';

const ownerAnnex = (activity: DeadlineProfile['activity']) =>
  activity === 'agriculture' ? 'L' : activity === 'freelance' ? 'S' : 'G';
