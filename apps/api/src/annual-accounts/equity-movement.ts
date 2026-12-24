import type { AnnualStatements } from './statements';

/** Street and house number, "Am Ring 12 a" -> ["Am Ring", "12 a"]. */
export const addressParts = (street: string): [string, string] => {
  const match =
    /^(.*\S)\s+(\d+\s*[a-zA-Z]?(?:\s*[-/]\s*\d+\s*[a-zA-Z]?)?)$/.exec(
      street.trim(),
    );
  return match ? [match[1], match[2]] : [street.trim(), ''];
};

/** Capital called in but not paid yet, shown as a claim. */
const CALLED_CAPITAL = '1298';

export interface EquityMovement {
  /** Equity at the end of the previous year, in the first year the paid-in
   * capital of the opening day; null: not known. */
  opening: number | null;
  contributions: number;
  /** Distributions; negative if the figures do not fit together. */
  withdrawals: number;
}

/** Comparison of the business assets of a corporation. */
export function equityMovement(
  statements: AnnualStatements,
  previous: AnnualStatements | null,
  /** Statements of the opening day, first year only. */
  opening: AnnualStatements | null,
): EquityMovement {
  const capital = (s: AnnualStatements) =>
    s.equity.subscribed - s.equity.uncalled + s.equity.capital_reserve;
  let start: number | null = null;
  if (previous) start = previous.equity.total;
  else if (opening)
    start =
      opening.equity.total -
      opening.equity.net_income -
      opening.assets
        .flatMap((l) => l.accounts)
        .filter((a) => a.number === CALLED_CAPITAL)
        .reduce((sum, a) => sum + a.amount, 0);
  if (start === null)
    return { opening: null, contributions: 0, withdrawals: 0 };
  const contributions =
    capital(statements) - (previous ? capital(previous) : start);
  return {
    opening: start,
    contributions,
    withdrawals:
      start +
      statements.equity.net_income +
      contributions -
      statements.equity.total,
  };
}
