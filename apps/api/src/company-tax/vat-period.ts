import type { CompanyProfile } from '../legal-forms/legal-forms.service';

/** § 18 Abs. 2 UStG: which period applies to a year. Only a hint; the stored
 * period is never changed by itself. Amounts in EUR. */

export type VatPeriod = CompanyProfile['vat_period'];
const MONTHLY_ABOVE = 9_000;
const EXEMPT_UP_TO = 2_000;
/** Satz 6: founders follow the tax amount in these years only. */
const FOUNDER_EXCEPTION = { from: 2021, to: 2026 };

export interface VatPeriodCheck {
  year: number;
  stored: VatPeriod;
  /** null: depends on a tax amount that is not known here. */
  required: VatPeriod | null;
  /** The tax office may waive the returns. */
  exemption_possible: boolean;
  reason: string;
  /** Text for the user when the stored period does not fit. */
  hint: string | null;
  basis: string;
}

/** Whole months of activity in the year before, started months count. */
export function activeMonths(foundedOn: string | null, year: number): number {
  if (!foundedOn || Number(foundedOn.slice(0, 4)) < year) return 12;
  if (Number(foundedOn.slice(0, 4)) > year) return 0;
  return 13 - Number(foundedOn.slice(5, 7));
}

export function vatPeriodCheck(input: {
  year: number;
  stored: VatPeriod;
  founded_on: string | null;
  /** VAT of the year before; null: not known. */
  previous_tax: number | null;
}): VatPeriodCheck {
  const { year, stored } = input;
  const foundedYear = input.founded_on
    ? Number(input.founded_on.slice(0, 4))
    : null;
  const founder = foundedYear === year || foundedYear === year - 1;
  const result = (
    required: VatPeriod | null,
    reason: string,
    exemption = false,
  ): VatPeriodCheck => {
    const fits =
      required === null ||
      required === stored ||
      (exemption && stored === 'yearly');
    return {
      year,
      stored,
      required,
      exemption_possible: exemption,
      reason,
      hint: fits
        ? null
        : `Für ${year} gilt die Voranmeldung ${WORDS[required]}. Eingestellt ist ${WORDS[stored]}. ${reason}`,
      basis: '§ 18 Abs. 2 UStG',
    };
  };
  const exception =
    year >= FOUNDER_EXCEPTION.from && year <= FOUNDER_EXCEPTION.to;
  if (founder && !exception)
    return result(
      'monthly',
      year > FOUNDER_EXCEPTION.to
        ? `Für Gründer war die monatliche Pflicht bis ${FOUNDER_EXCEPTION.to} ausgesetzt. Ab ${FOUNDER_EXCEPTION.to + 1} gilt sie wieder, im Gründungsjahr und im Jahr danach.`
        : 'Im Jahr der Gründung und im Jahr danach ist es immer der Monat.',
    );
  if (foundedYear === year)
    return result(
      null,
      `Im Gründungsjahr zählt die voraussichtliche Steuer: über ${eur(MONTHLY_ABOVE)} monatlich, sonst vierteljährlich.`,
    );
  if (input.previous_tax === null)
    return result(
      null,
      `Es zählt die Umsatzsteuer für ${year - 1}: über ${eur(MONTHLY_ABOVE)} monatlich, sonst vierteljährlich.`,
    );
  // Satz 6: a partial first year is converted to a full one.
  const months =
    foundedYear === year - 1 ? activeMonths(input.founded_on, year - 1) : 12;
  const tax = (input.previous_tax * 12) / months;
  if (tax > MONTHLY_ABOVE)
    return result(
      'monthly',
      `Die Umsatzsteuer für ${year - 1} liegt über ${eur(MONTHLY_ABOVE)}.`,
    );
  return result(
    'quarterly',
    `Die Umsatzsteuer für ${year - 1} liegt bei höchstens ${eur(MONTHLY_ABOVE)}.`,
    tax <= EXEMPT_UP_TO,
  );
}

const WORDS: Record<VatPeriod, string> = {
  monthly: 'monatlich',
  quarterly: 'vierteljährlich',
  yearly: 'nur jährlich',
};
const eur = (n: number) => `${n.toLocaleString('de-DE')} €`;
