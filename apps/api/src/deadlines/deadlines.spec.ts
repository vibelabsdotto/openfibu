import { easterSunday, holidayName, nextWorkingDay } from './holidays';
import {
  closingDates,
  computeDeadlines,
  type DeadlineInput,
  type DeadlineProfile,
} from './rules';

const profile = (over: Partial<DeadlineProfile> = {}): DeadlineProfile => ({
  valid_from: '2026-01-01',
  legal_form: 'gmbh',
  activity: 'commercial',
  profit_method: 'balance',
  founded_on: '2020-03-01',
  fiscal_year_start_month: 1,
  vat_status: 'regular',
  vat_period: 'quarterly',
  vat_extension: false,
  tax_advisor: false,
  charitable: false,
  charitable_notice_kind: null,
  charitable_notice_date: null,
  corporate_tax_option: false,
  size_class: null,
  ...over,
});
const compute = (
  over: Partial<DeadlineProfile>,
  from: string,
  to: string,
  input: Partial<DeadlineInput> = {},
) =>
  computeDeadlines(
    {
      today: '2027-01-15',
      profiles: [profile(over)],
      state: 'NW',
      recapitulative_quarters: [],
      distributions: [],
      ...input,
    },
    from,
    to,
  );
const dates = (list: ReturnType<typeof compute>, key: string) =>
  list
    .filter((d) => d.key === key)
    .map((d) => [d.period, d.statutory_date, d.due_date]);

describe('working days', () => {
  it('knows movable and regional holidays', () => {
    expect([2025, 2026, 2027, 2028, 2029].map(easterSunday)).toEqual([
      '2025-04-20',
      '2026-04-05',
      '2027-03-28',
      '2028-04-16',
      '2029-04-01',
    ]);
    expect(holidayName('2027-05-27', 'NW')).toBe('Fronleichnam');
    expect(holidayName('2027-05-27', 'BE')).toBeNull();
    expect(holidayName('2027-11-17', 'SN')).toBe('Buß- und Bettag');
    expect(holidayName('2027-11-17', 'BY')).toBeNull();
  });

  it('moves over a weekend and the holidays behind it', () => {
    // 10 April 2028 is a Monday; Good Friday 14 April to Easter Monday.
    expect(nextWorkingDay('2028-04-14', null).date).toBe('2028-04-18');
    // Saturday 31 October 2026, Sunday, All Saints' Day is a Sunday.
    expect(nextWorkingDay('2026-10-31', 'NW').date).toBe('2026-11-02');
    // Friday 31 October 2025 is a holiday in Lower Saxony only.
    expect(nextWorkingDay('2025-10-31', 'NI').date).toBe('2025-11-03');
    expect(nextWorkingDay('2025-10-31', 'NW').date).toBe('2025-10-31');
  });
});

describe('deadlines', () => {
  it('gives the longer time for the returns of 2023 and 2024', () => {
    const due = (year: number, over: Partial<DeadlineProfile>) =>
      dates(
        compute(over, `${year + 1}-01-01`, `${year + 3}-01-01`, {
          today: '2026-01-15',
        }),
        'corporate_tax_return',
      ).find((d) => d[0] === String(year));
    expect(due(2023, {})?.[1]).toBe('2024-08-31');
    expect(due(2024, {})?.[1]).toBe('2025-07-31');
    expect(due(2023, { tax_advisor: true })?.[1]).toBe('2025-05-31');
    expect(due(2024, { tax_advisor: true })?.[1]).toBe('2026-04-30');
    expect(due(2025, { tax_advisor: true })?.[1]).toBe('2027-02-28');
  });

  it('finds the VAT return due before a late fiscal year ends', () => {
    const found = closingDates(
      {
        today: '2027-01-15',
        profiles: [profile({ fiscal_year_start_month: 12 })],
        state: 'NW',
      },
      { year: 2026, to: '2026-11-30' },
      { vat: { year: 2025 } },
    );
    expect(found.vat.date).toBe('2026-07-31');
  });

  it('moves the VAT return and keeps the special prepayment on the statutory day', () => {
    const list = compute(
      { vat_period: 'monthly', vat_extension: true },
      '2027-01-01',
      '2027-03-31',
    );
    // 10 January 2027 is a Sunday, 10 March a Wednesday.
    expect(dates(list, 'vat_return')).toEqual([
      ['2026-11', '2027-01-10', '2027-01-11'],
      ['2026-12', '2027-02-10', '2027-02-10'],
      ['2027-01', '2027-03-10', '2027-03-10'],
    ]);
    expect(dates(list, 'vat_special_prepayment')).toEqual([
      ['2027', '2027-02-10', '2027-02-10'],
    ]);
  });

  it('takes the turn of the year with a monthly return in February', () => {
    const list = compute({ vat_period: 'monthly' }, '2028-02-01', '2028-03-31');
    expect(dates(list, 'vat_return')).toEqual([
      ['2028-01', '2028-02-10', '2028-02-10'],
      ['2028-02', '2028-03-10', '2028-03-10'],
    ]);
  });

  it('gives no VAT dates to small businesses and none without sales abroad', () => {
    const small = compute(
      { vat_status: 'small_business' },
      '2027-01-01',
      '2027-12-31',
      { recapitulative_quarters: ['2026-Q4'] },
    );
    expect(small.filter((d) => d.category === 'vat')).toEqual([]);
    const regular = compute({}, '2027-01-01', '2027-02-28', {
      recapitulative_quarters: ['2026-Q4'],
    });
    expect(dates(regular, 'recapitulative_statement')).toEqual([
      ['2026-Q4', '2027-01-25', '2027-01-25'],
    ]);
  });

  it('files returns seven months later, or with an adviser in February', () => {
    // 31 July 2027 is a Saturday.
    expect(
      dates(compute({}, '2027-07-01', '2027-08-31'), 'corporate_tax_return'),
    ).toEqual([['2026', '2027-07-31', '2027-08-02']]);
    // 29 February 2028 is a Tuesday.
    expect(
      dates(
        compute({ tax_advisor: true }, '2028-02-01', '2028-03-31'),
        'corporate_tax_return',
      ),
    ).toEqual([['2026', '2028-02-29', '2028-02-29']]);
  });

  it('extends the returns of farmers with a year from July to June', () => {
    const farmer = {
      legal_form: 'farmer',
      activity: 'agriculture' as const,
      profit_method: 'euer' as const,
      fiscal_year_start_month: 7,
    };
    expect(
      dates(compute(farmer, '2027-07-01', '2028-03-31'), 'income_tax_return'),
    ).toEqual([['2026', '2028-01-31', '2028-01-31']]);
    expect(
      dates(
        compute({ ...farmer, tax_advisor: true }, '2028-02-01', '2028-12-31'),
        'income_tax_return',
      ),
    ).toEqual([['2026', '2028-07-31', '2028-07-31']]);
  });

  it('does not move the dates of commercial law', () => {
    const list = compute({ size_class: 'micro' }, '2027-01-01', '2028-01-31');
    expect(dates(list, 'closing_preparation')).toEqual([
      ['2026-12-31', '2027-06-30', '2027-06-30'],
    ]);
    // 30 November 2027 for small, 31 December 2027 for the publication.
    expect(dates(list, 'closing_adoption')).toEqual([
      ['2026-12-31', '2027-11-30', '2027-11-30'],
    ]);
    expect(dates(list, 'closing_publication')).toEqual([
      ['2026-12-31', '2027-12-31', '2027-12-31'],
    ]);
  });

  it('moves the closing with a different fiscal year', () => {
    const list = compute(
      { fiscal_year_start_month: 4, size_class: 'large' },
      '2027-04-01',
      '2027-12-31',
    );
    expect(dates(list, 'closing_preparation')).toEqual([
      ['2027-03-31', '2027-06-30', '2027-06-30'],
    ]);
  });

  it('shows tasks of an owner community without inventing a day', () => {
    const list = compute(
      {
        legal_form: 'weg',
        activity: 'community',
        profit_method: 'records',
        vat_status: 'exempt',
      },
      '2027-01-01',
      '2027-12-31',
    );
    expect(list.map((d) => [d.key, d.period, d.due_date])).toEqual([
      ['community_assets', '2025', null],
      ['community_assets', '2026', null],
      ['community_statement', '2025', null],
      ['community_statement', '2026', null],
    ]);
  });

  it('has the capital gains tax due on the day of the payment', () => {
    // A Saturday stays: the tax is due when the money arrives.
    expect(
      dates(
        compute({}, '2027-01-01', '2027-12-31', {
          distributions: [{ id: 'x', paid_on: '2027-05-01' }],
        }),
        'capital_gains_tax',
      ),
    ).toEqual([['x', '2027-05-01', '2027-05-01']]);
  });

  it('starts with the founding', () => {
    const list = compute(
      { founded_on: '2026-11-15', vat_period: 'monthly' },
      '2026-01-01',
      '2027-01-31',
    );
    expect(dates(list, 'vat_return').map((d) => d[0])).toEqual([
      '2026-11',
      '2026-12',
    ]);
  });

  it('lists monthly returns from 2027 for a company founded the year before', () => {
    const first = (valid_from: string, founded_on = '2026-08-24') =>
      dates(
        compute({ valid_from, founded_on }, '2026-10-01', '2027-04-30'),
        'vat_return',
      ).map((d) => d[0]);
    expect(first('2026-08-24')).toEqual([
      '2026-Q3',
      '2026-Q4',
      '2027-01',
      '2027-02',
      '2027-03',
    ]);
    // A state of 2027 says it itself, and older companies stay quarterly.
    expect(first('2026-08-24', '2024-05-01')).toEqual([
      '2026-Q3',
      '2026-Q4',
      '2027-Q1',
    ]);
    expect(first('2027-01-01')).toContain('2027-Q1');
  });

  it('taxes the winding up once and stops when the company is gone', () => {
    // Dissolved on 15 May 2026, closed on 31 January 2028.
    const list = compute({}, '2026-01-01', '2029-12-31', {
      profiles: [
        profile({ valid_from: '2020-03-01' }),
        profile({
          valid_from: '2026-05-15',
          in_liquidation: true,
          extras: { liquidation_ended_on: '2028-01-31' },
        }),
      ],
    });
    // 2026: the short year up to 14 May. No return for the open winding up.
    expect(
      dates(list, 'corporate_tax_return').map(([period, day]) => [period, day]),
    ).toEqual([
      ['2025', '2026-07-31'],
      ['2026', '2027-07-31'],
      ['2028', '2029-07-31'],
    ]);
    expect(dates(list, 'vat_annual_return')).toContainEqual([
      '2028',
      '2028-02-29',
      '2028-02-29',
    ]);
    expect(dates(list, 'vat_return').at(-1)?.[0]).toBe('2028-Q1');
    expect(dates(list, 'trade_tax_prepayment').at(-1)?.[0]).toBe('2027-Q4');
  });
});
