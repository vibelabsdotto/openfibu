import {
  addDays,
  fiscalYearAt,
  fiscalYears,
  liquidationPeriod,
  type FiscalYear,
  type YearFacts,
} from './profile';

/** Which fiscal years are taxed together, and what the winding up of a company
 * changes. Pure. */

/** Fiscal years whose results make up one assessment. */
export interface Assessment {
  /** Calendar year in which it ends; its tax forms carry this year. */
  year: number;
  from: string;
  to: string;
  years: FiscalYear[];
  /** Winding up of a corporation, § 11 KStG. */
  liquidation: boolean;
}

const plusYears = (date: string, years: number): string => {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y + years, m - 1, d)).toISOString().slice(0, 10);
};

const group = (years: FiscalYear[], liquidation: boolean): Assessment => {
  const last = years.at(-1)!;
  return {
    year: last.year,
    from: years[0].from,
    to: last.to,
    years,
    liquidation,
  };
};

/** The assessment a fiscal year belongs to. Normally all fiscal years that end
 * in the same calendar year (§ 7 Abs. 4 KStG, § 4a Abs. 2 Nr. 2 EStG, § 10 Abs.
 * 2 GewStG). The winding up of a corporation is one assessment of up to three
 * years (§ 11 Abs. 1 KStG); after that every fiscal year stands alone (R 11
 * Abs. 1 Satz 7 KStR). The year before the dissolution is never part of it. */
export function assessmentOf(
  profiles: readonly YearFacts[],
  range: FiscalYear,
): Assessment {
  const winding = liquidationPeriod(profiles);
  if (winding?.own_years && range.from >= winding.from) {
    const limit = addDays(plusYears(winding.from, 3), -1);
    if (range.to > limit) return group([range], true);
    const years: FiscalYear[] = [];
    let next = fiscalYearAt(profiles, winding.from);
    while (next && next.to <= limit) {
      years.push(next);
      next = fiscalYearAt(profiles, addDays(next.to, 1));
    }
    return group(years, true);
  }
  const years = fiscalYears(profiles, range.year).filter(
    (y) => !winding?.own_years || y.from < winding.from,
  );
  return group(years.length ? years : [range], false);
}

/** § 16 GewStDV, R 7.1 Abs. 8 GewStR: months per calendar year, a month that
 * has begun counts in full. */
export function monthsPerYear(
  from: string,
  to: string,
): Array<{ year: number; months: number }> {
  const first = Number(from.slice(0, 4));
  const last = Number(to.slice(0, 4));
  return Array.from({ length: last - first + 1 }, (_, i) => {
    const year = first + i;
    const start = year === first ? Number(from.slice(5, 7)) : 1;
    const end = year === last ? Number(to.slice(5, 7)) : 12;
    return { year, months: end - start + 1 };
  });
}

/** Everything about a fiscal year that a plain calendar year does not need. */
export interface YearLinks {
  /** Calendar year of the VAT return that belongs to this closing (§ 16 Abs. 1
   * and 3 UStG); null: its 31 December lies in another fiscal year. */
  vat: { year: number; from: string; to: string; founding: boolean } | null;
  assessment: Omit<Assessment, 'years'> & {
    fiscal_years: Array<{ from: string; to: string }>;
    /** Last fiscal year of the assessment: the tax forms belong here. */
    final: boolean;
  };
  liquidation: {
    from: string;
    ended_on: string | null;
    /** The winding up began or ended with this fiscal year. */
    begins: boolean;
    ends: boolean;
    /** Opening balance sheet and years of its own, § 71 GmbHG. */
    own_years: boolean;
  } | null;
}

export function yearLinks(
  profiles: readonly YearFacts[],
  range: FiscalYear,
): YearLinks {
  const founded = profiles.reduce<string | null>(
    (found, p) => p.founded_on ?? found,
    null,
  );
  const winding = liquidationPeriod(profiles);
  const ended = winding?.ended_on ?? null;
  const { years, ...assessment } = assessmentOf(profiles, range);
  const calendar = [range.from, range.to]
    .map((d) => Number(d.slice(0, 4)))
    .find((y) => range.from <= `${y}-12-31` && `${y}-12-31` <= range.to);
  const vatYear = calendar ?? (ended === range.to ? range.year : null);
  const inside = winding !== null && winding.from <= range.to;
  return {
    vat:
      vatYear === null
        ? null
        : {
            year: vatYear,
            from:
              founded && founded > `${vatYear}-01-01`
                ? founded
                : `${vatYear}-01-01`,
            to:
              ended && ended < `${vatYear}-12-31` ? ended : `${vatYear}-12-31`,
            founding:
              founded !== null && Number(founded.slice(0, 4)) === vatYear,
          },
    assessment: {
      ...assessment,
      fiscal_years: years.map(({ from, to }) => ({ from, to })),
      final: years.at(-1)!.to === range.to,
    },
    liquidation: inside
      ? {
          from: winding.from,
          ended_on: ended,
          begins: winding.from >= range.from,
          ends: ended === range.to,
          own_years: winding.own_years,
        }
      : null,
  };
}

/** Nothing differs from a fiscal year that stands alone. */
export const isPlainYear = (
  links: YearLinks,
  range: Pick<FiscalYear, 'year' | 'from' | 'to'>,
): boolean =>
  !links.liquidation &&
  !links.assessment.liquidation &&
  links.assessment.from === range.from &&
  links.assessment.final &&
  links.vat?.year === range.year &&
  range.to.endsWith('-12-31');
