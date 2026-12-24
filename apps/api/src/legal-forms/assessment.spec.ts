import {
  assessmentOf,
  isPlainYear,
  monthsPerYear,
  yearLinks,
} from './assessment';
import { fiscalYears, type YearFacts } from './profile';

const state = (
  valid_from: string,
  more: Partial<YearFacts> = {},
): YearFacts => ({
  valid_from,
  founded_on: '2020-01-01',
  fiscal_year_start_month: 1,
  legal_form: 'gmbh',
  ...more,
});
const spans = (profiles: YearFacts[], year: number, place = 0) =>
  assessmentOf(profiles, fiscalYears(profiles, year)[place]).years.map(
    (y) => `${y.from} ${y.to}`,
  );

describe('assessment', () => {
  it('leaves a calendar year alone', () => {
    const profiles = [state('2020-01-01')];
    const [range] = fiscalYears(profiles, 2026);
    expect(isPlainYear(yearLinks(profiles, range), range)).toBe(true);
  });

  it('takes the winding up as one assessment of up to three years', () => {
    const open = [
      state('2020-01-01'),
      state('2026-05-15', { in_liquidation: true }),
    ];
    // The short year before the dissolution is taxed on its own.
    expect(spans(open, 2026)).toEqual(['2026-01-01 2026-05-14']);
    expect(spans(open, 2028)).toEqual([
      '2026-05-15 2027-05-14',
      '2027-05-15 2028-05-14',
      '2028-05-15 2029-05-14',
    ]);
    expect(spans(open, 2030)).toEqual(['2029-05-15 2030-05-14']);
    const [middle] = fiscalYears(open, 2028);
    expect(yearLinks(open, middle)).toMatchObject({
      vat: { year: 2027 },
      assessment: { year: 2029, final: false, liquidation: true },
      liquidation: { begins: false, ends: false },
    });
  });

  it('keeps the years of a partnership that is wound up', () => {
    const profiles = [
      state('2020-01-01', { legal_form: 'ohg' }),
      state('2026-05-15', { legal_form: 'ohg', in_liquidation: true }),
    ];
    const [range] = fiscalYears(profiles, 2026);
    expect(range).toMatchObject({ from: '2026-01-01', to: '2026-12-31' });
    expect(yearLinks(profiles, range)).toMatchObject({
      assessment: { liquidation: false, final: true },
      liquidation: { begins: true, own_years: false },
    });
  });

  it('counts a month that has begun in full', () => {
    expect(monthsPerYear('2026-05-15', '2028-02-01')).toEqual([
      { year: 2026, months: 8 },
      { year: 2027, months: 12 },
      { year: 2028, months: 2 },
    ]);
  });
});
