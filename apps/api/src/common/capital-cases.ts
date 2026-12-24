import type { CapitalKind } from '../legal-forms/types';

/** Money between a company and its owners is no supply (§ 1 Abs. 1 Nr. 1
 * UStG). Subcases of `non-taxable-outside-exchange` and the remuneration of a
 * partner (§ 15 Abs. 1 Satz 1 Nr. 2 EStG), with the SKR04 pairs they allow.
 * Partner blocks of the SKR04 end in the digit of the partner. */

export interface CapitalCase {
  id: string;
  label: string;
  /** Legal forms by their kind of capital; empty: never offered to pick. */
  capital: readonly CapitalKind[];
  pair: (debit: string, credit: string) => boolean;
  message: string;
}

const between = (number: string, from: number, to: number) =>
  /^\d{4}$/.test(number) && Number(number) >= from && Number(number) <= to;
/** Bank, cash, transit and clearing, or a bill somebody else paid. */
const money = (n: string) =>
  between(n, 1600, 1629) ||
  between(n, 1700, 1889) ||
  ['1360', '1460', '3300'].includes(n) ||
  /^[1-9]\d{4}$/.test(n);

const WITH_PARTNERS: readonly CapitalKind[] = [
  'owner',
  'partners',
  'limited_partners',
  'share_capital_with_partners',
];
const SHARES: readonly CapitalKind[] = [
  'share_capital',
  'share_capital_with_partners',
];

const partnerDeposit = (n: string) =>
  between(n, 2000, 2019) || between(n, 2180, 2199);
const partnerWithdrawal = (n: string) =>
  between(n, 2010, 2019) ||
  between(n, 2100, 2179) ||
  between(n, 2200, 2349) ||
  between(n, 2500, 2579);
const appropriation = (n: string) => between(n, 7700, 7899);
const equity = (n: string) =>
  between(n, 2000, 2019) ||
  between(n, 2035, 2045) ||
  between(n, 2060, 2069) ||
  between(n, 2500, 2509) ||
  between(n, 2900, 2979);

export const CAPITAL_CASES: readonly CapitalCase[] = [
  {
    id: 'partner-contribution',
    label: 'Einlage von Inhaber oder Gesellschafter',
    capital: WITH_PARTNERS,
    pair: (debit, credit) => money(debit) && partnerDeposit(credit),
    message:
      'Eine Einlage bucht Geld (Bank, Kasse, Verbindlichkeit) an das Kapitalkonto 2000 bis 2019 oder das Einlagenkonto 2180 bis 2199.',
  },
  {
    id: 'partner-withdrawal',
    label: 'Entnahme von Inhaber oder Gesellschafter',
    capital: WITH_PARTNERS,
    pair: (debit, credit) => partnerWithdrawal(debit) && money(credit),
    message:
      'Eine Entnahme bucht ein Privatkonto (2100 bis 2179, 2200 bis 2349), das variable Kapital 2010 bis 2019 oder bei Kommanditisten 2500 bis 2579 an Geld.',
  },
  {
    id: 'limited-partner-contribution',
    label: 'Einlage eines Kommanditisten',
    capital: ['limited_partners'],
    pair: (debit, credit) =>
      money(debit) &&
      (between(credit, 2050, 2059) || between(credit, 2580, 2589)),
    message:
      'Die Kommanditeinlage bucht Geld an 2050 bis 2059, weitere Einzahlungen an 2580 bis 2589.',
  },
  {
    id: 'capital-reserve-contribution',
    label: 'Zuzahlung in die Kapitalrücklage',
    capital: SHARES,
    pair: (debit, credit) =>
      (money(debit) || debit === '1298') && between(credit, 2920, 2928),
    message:
      'Eine Zuzahlung bucht Geld oder die Einlageforderung 1298 an die Kapitalrücklage 2920 bis 2928.',
  },
  {
    id: 'cooperative-share',
    label: 'Geschäftsanteil eines Mitglieds',
    capital: ['cooperative'],
    pair: (debit, credit) => {
      const share = (n: string) => between(n, 2901, 2903);
      return (
        (money(debit) && share(credit)) ||
        (share(debit) && (money(credit) || share(credit)))
      );
    },
    message:
      'Geschäftsguthaben werden mit Geld an 2901 bis 2903 gebucht, eine Auszahlung oder Umgliederung umgekehrt.',
  },
  {
    id: 'endowment',
    label: 'Zustiftung in das Grundstockvermögen',
    capital: ['foundation'],
    pair: (debit, credit) => money(debit) && ['2040', '2041'].includes(credit),
    message: 'Eine Zustiftung bucht Geld an 2040 oder 2041.',
  },
  {
    // Written by the appropriation of the annual result only.
    id: 'profit-appropriation',
    label: 'Ergebnisverwendung',
    capital: [],
    pair: (debit, credit) =>
      (appropriation(debit) && equity(credit)) ||
      (equity(debit) && appropriation(credit)) ||
      (debit === '2970' &&
        (equity(credit) || ['3519', '3760'].includes(credit))),
    message:
      'Die Ergebnisverwendung bucht 7700 bis 7899 gegen Eigenkapital oder 2970 an Rücklagen, 3519 und 3760.',
  },
];
export const capitalCase = (id: string | null) =>
  CAPITAL_CASES.find((c) => c.id === id);

export const PARTNER_REMUNERATION = {
  id: 'partner-remuneration',
  label: 'Vergütung an einen Mitunternehmer',
  capital: ['partners', 'limited_partners'] as readonly CapitalKind[],
  pair: (debit: string, credit: string) =>
    debit === '6028' &&
    (partnerDeposit(credit) ||
      between(credit, 2500, 2589) ||
      ['3645', '3650', '3720', '3730', '3740'].includes(credit) ||
      money(credit)),
};

/** Loans, dividends and settlements with owners, paid by bank. Booking the
 * debt is the taxable question, paying it never is. */
export function isOwnerSettlementAccount(number: string): boolean {
  return (
    between(number, 2020, 2029) ||
    between(number, 2070, 2079) ||
    ['3519', '3635', '3645', '3650', '3760'].includes(number)
  );
}

const PRIVATE_USE_CASES = [
  'deemed-goods-withdrawal',
  'deemed-goods-use',
  'deemed-other-service',
];
/** Cases that need a certain kind of capital. */
const FORM_CASES: Record<string, readonly CapitalKind[]> = {
  'share-capital-contribution': SHARES,
  'shareholder-clearing': SHARES,
  [PARTNER_REMUNERATION.id]: PARTNER_REMUNERATION.capital,
  ...Object.fromEntries(CAPITAL_CASES.map((c) => [c.id, c.capital])),
};
/** Fees, donations and grants: bodies with members, and every charitable one. */
const MEMBER_CONTRIBUTION = 'member-contribution';
const WITH_MEMBERS: readonly CapitalKind[] = [
  'association',
  'foundation',
  'cooperative',
  'mutual',
  'community',
];
const NEW_CASES = new Set([
  PARTNER_REMUNERATION.id,
  MEMBER_CONTRIBUTION,
  'closing-entry',
  ...CAPITAL_CASES.map((c) => c.id),
]);

/** The form of a company as far as it decides about cases. */
export interface CaseProfile {
  capital: CapitalKind;
  private_accounts: boolean;
  charitable: boolean;
}
/** Does a case fit the legal form? */
function fits(id: string, profile: CaseProfile): boolean {
  if (PRIVATE_USE_CASES.includes(id)) return profile.private_accounts;
  if (id === MEMBER_CONTRIBUTION)
    return profile.charitable || WITH_MEMBERS.includes(profile.capital);
  return FORM_CASES[id]?.includes(profile.capital) ?? true;
}

/** Why a booking may not use its case, or null. Without a profile no case is
 * refused. Written appropriations do not come through here. */
export function caseIssue(
  fields: { tax_category?: string | null; tax_subcase?: string | null },
  profile: (CaseProfile & { label: string }) | null,
): { code: string; message: string } | null {
  if (!profile) return null;
  const refused = [fields.tax_category, fields.tax_subcase].find(
    (id) => id && !fits(id, profile),
  );
  if (!refused) return null;
  return {
    code: 'tax_case_not_available',
    message:
      refused === 'profit-appropriation'
        ? 'Eine Ergebnisverwendung wird nur unter Steuern, Ergebnis verwenden gebucht.'
        : `Dieser Buchungsfall passt nicht zur Unternehmensform ${profile.label}.`,
  };
}

/** Which cases a new booking may pick. Without a profile the list of today;
 * stored bookings always keep their case and its label. */
export function offeredCases<
  T extends { id: string; subcases: readonly { id: string }[] },
>(cases: readonly T[], profile: CaseProfile | null) {
  const offered = (id: string) =>
    profile ? fits(id, profile) : !NEW_CASES.has(id);
  return cases.map((item) => {
    const { subcases, ...rest } = item;
    return {
      ...rest,
      offered: offered(item.id),
      subcases: subcases.map((s: T['subcases'][number]) => ({
        ...s,
        offered: offered(s.id),
      })),
    };
  });
}
