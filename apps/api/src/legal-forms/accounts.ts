import type { LegalForm, PartnerRole } from './types';

/** SKR04 2026 accounts a legal form needs, with short names of our own. In
 * the partner blocks the last digit stands for the partner (0 to 9). */

export interface AccountNeed {
  number: string;
  name: string;
}

export type PartnerAccountPurpose =
  | 'fixed'
  | 'variable'
  | 'loan'
  | 'loss'
  | 'withdrawal'
  | 'private_use'
  | 'private_tax'
  | 'contribution';

type Block = Partial<Record<PartnerAccountPurpose, [number, string]>>;

/** Fully liable partners and sole owners: equity. */
const FULL_PARTNER: Block = {
  fixed: [2000, 'Festkapital'],
  variable: [2010, 'Variables Kapital'],
  loan: [2020, 'Gesellschafterdarlehen'],
  withdrawal: [2100, 'Privatentnahmen'],
  private_use: [2130, 'Unentgeltliche Wertabgaben'],
  private_tax: [2150, 'Privatsteuern'],
  contribution: [2180, 'Privateinlagen'],
};
/** Limited partners: capital is equity, current accounts are liabilities. */
const LIMITED_PARTNER: Block = {
  fixed: [2050, 'Kommanditkapital'],
  loss: [2060, 'Verlustausgleich'],
  loan: [2070, 'Gesellschafterdarlehen'],
  withdrawal: [2500, 'Auszahlungen'],
  private_use: [2530, 'Unentgeltliche Wertabgaben'],
  private_tax: [2550, 'Privatsteuern'],
  contribution: [2580, 'Einzahlungen'],
};

/** Series that share the digits 0 to 9; null: no accounts per person. */
export function digitSeries(role: PartnerRole): 'full' | 'limited' | null {
  if (role === 'owner' || role === 'general_partner') return 'full';
  if (role === 'limited_partner') return 'limited';
  return null;
}

export interface PartnerAccountFacts {
  role: PartnerRole;
  name: string;
  account_digit: number | null;
  accounts: Partial<Record<string, string>>;
}

export const PARTNER_ACCOUNT_PURPOSES = [
  'fixed',
  'variable',
  'loan',
  'loss',
  'withdrawal',
  'private_use',
  'private_tax',
  'contribution',
] as const satisfies readonly PartnerAccountPurpose[];

/** Account per purpose: own account first, otherwise block plus digit. */
export function partnerAccounts(
  partner: PartnerAccountFacts,
): Partial<Record<PartnerAccountPurpose, AccountNeed>> {
  const series = digitSeries(partner.role);
  if (!series) return {};
  const block = series === 'full' ? FULL_PARTNER : LIMITED_PARTNER;
  const out: Partial<Record<PartnerAccountPurpose, AccountNeed>> = {};
  for (const purpose of PARTNER_ACCOUNT_PURPOSES) {
    const entry = block[purpose];
    // A sole owner cannot lend money to the own business.
    if (!entry || (partner.role === 'owner' && purpose === 'loan')) continue;
    const number =
      partner.accounts[purpose] ??
      (partner.account_digit === null
        ? null
        : String(entry[0] + partner.account_digit));
    if (number)
      out[purpose] = {
        number,
        name:
          partner.role === 'owner' ? entry[1] : `${entry[1]} ${partner.name}`,
      };
  }
  return out;
}

const need = (number: number, name: string): AccountNeed => ({
  number: String(number),
  name,
});

const SHARE_CAPITAL = [
  need(1298, 'Ausstehende Einlagen, eingefordert'),
  need(1307, 'Forderungen gegen GmbH-Gesellschafter'),
  need(2900, 'Gezeichnetes Kapital'),
  need(2910, 'Ausstehende Einlagen, nicht eingefordert'),
  need(2920, 'Kapitalrücklage'),
  need(2930, 'Gesetzliche Rücklage'),
  need(2950, 'Satzungsmäßige Rücklagen'),
  need(2960, 'Andere Gewinnrücklagen'),
  need(2970, 'Gewinnvortrag vor Verwendung'),
  need(2978, 'Verlustvortrag vor Verwendung'),
  need(3510, 'Verbindlichkeiten gegenüber Gesellschaftern'),
  need(3519, 'Offene Ausschüttungen an Gesellschafter'),
  need(3760, 'Einbehaltene Kapitalertragsteuer und Solidaritätszuschlag'),
  need(7700, 'Gewinnvortrag nach Verwendung'),
  need(7720, 'Verlustvortrag nach Verwendung'),
  need(7730, 'Entnahmen aus der Kapitalrücklage'),
  need(7735, 'Entnahmen aus der gesetzlichen Rücklage'),
  need(7745, 'Entnahmen aus satzungsmäßigen Rücklagen'),
  need(7750, 'Entnahmen aus anderen Gewinnrücklagen'),
  need(7765, 'Einstellungen in die gesetzliche Rücklage'),
  need(7775, 'Einstellungen in satzungsmäßige Rücklagen'),
  need(7780, 'Einstellungen in andere Gewinnrücklagen'),
  need(7790, 'Vorabausschüttung'),
];
const CARRY_FORWARD = [
  need(2970, 'Gewinnvortrag vor Verwendung'),
  need(2978, 'Verlustvortrag vor Verwendung'),
  need(7700, 'Gewinnvortrag nach Verwendung'),
  need(7720, 'Verlustvortrag nach Verwendung'),
];
const OTHER_RESERVES = [
  need(7744, 'Entnahmen aus anderen Ergebnisrücklagen'),
  need(7785, 'Einstellungen in andere Ergebnisrücklagen'),
];
const FULL_PARTNER_LOANS = need(
  3645,
  'Verbindlichkeiten gegenüber persönlich haftenden Gesellschaftern',
);
/** 7800 to 7899 and 2030 to 2049 are free accounts of the SKR04. */
const PARTNER_APPROPRIATION = [
  need(2959, 'Gesamthänderisch gebundene Rücklagen'),
  need(7751, 'Entnahmen aus gesamthänderisch gebundenen Rücklagen'),
  need(7781, 'Einstellungen in gesamthänderisch gebundene Rücklagen'),
  need(7800, 'Ergebnisanteile der Gesellschafter'),
  need(6028, 'Vergütungen an Mitunternehmer'),
];
const CHARITABLE_RESERVES = [
  need(2035, 'Zweckgebundene Rücklagen'),
  need(2036, 'Freie Rücklage'),
  need(2037, 'Wiederbeschaffungsrücklage'),
];

/** Interest, rent and withheld tax are told apart by their account. */
const SEPARATE_INCOME = [
  need(4860, 'Einnahmen aus Vermietung und Verpachtung'),
  need(7100, 'Sonstige Zinsen und ähnliche Erträge'),
  need(7630, 'Kapitalertragsteuer 25 %'),
  need(7633, 'Solidaritätszuschlag auf Kapitalertragsteuer'),
];

const BY_CAPITAL: Record<LegalForm['capital'], AccountNeed[]> = {
  owner: [need(7800, 'Ergebnis des Inhabers')],
  partners: PARTNER_APPROPRIATION,
  limited_partners: [
    ...PARTNER_APPROPRIATION,
    FULL_PARTNER_LOANS,
    need(3650, 'Verbindlichkeiten gegenüber Kommanditisten'),
  ],
  share_capital: SHARE_CAPITAL,
  share_capital_with_partners: [
    ...SHARE_CAPITAL,
    FULL_PARTNER_LOANS,
    need(7800, 'Ergebnisanteile der persönlich haftenden Gesellschafter'),
  ],
  cooperative: [
    need(2901, 'Geschäftsguthaben der verbleibenden Mitglieder'),
    need(2902, 'Geschäftsguthaben der ausscheidenden Mitglieder'),
    need(2903, 'Geschäftsguthaben aus gekündigten Anteilen'),
    need(2906, 'Rückständige fällige Einzahlungen auf Anteile'),
    need(2907, 'Gegenkonto rückständige Einzahlungen auf Anteile'),
    need(2920, 'Kapitalrücklage'),
    need(2930, 'Gesetzliche Rücklage'),
    need(2937, 'Andere Ergebnisrücklagen'),
    need(3519, 'Offene Dividenden an Mitglieder'),
    need(3635, 'Verbindlichkeiten aus Rückvergütung'),
    need(3760, 'Einbehaltene Kapitalertragsteuer und Solidaritätszuschlag'),
    need(4090, 'Mitgliedsbeiträge und Eintrittsgelder'),
    need(7735, 'Entnahmen aus der gesetzlichen Rücklage'),
    need(7765, 'Einstellungen in die gesetzliche Rücklage'),
    ...OTHER_RESERVES,
    ...CARRY_FORWARD,
  ],
  association: [
    need(2030, 'Vereinsvermögen'),
    ...CHARITABLE_RESERVES,
    need(4090, 'Mitgliedsbeiträge'),
    need(4091, 'Spenden und Zuwendungen'),
    need(4092, 'Zuschüsse'),
    ...OTHER_RESERVES,
    ...CARRY_FORWARD,
  ],
  foundation: [
    need(2040, 'Grundstockvermögen'),
    need(2041, 'Zustiftungen'),
    need(2045, 'Umschichtungsrücklage'),
    ...CHARITABLE_RESERVES,
    need(4091, 'Spenden und Zuwendungen'),
    need(4092, 'Zuschüsse'),
    ...OTHER_RESERVES,
    ...CARRY_FORWARD,
  ],
  mutual: [
    need(2031, 'Gründungsstock'),
    need(2950, 'Verlustrücklage'),
    need(2937, 'Andere Ergebnisrücklagen'),
    need(4090, 'Beiträge der Mitglieder'),
    need(7745, 'Entnahmen aus der Verlustrücklage'),
    need(7775, 'Einstellungen in die Verlustrücklage'),
    ...OTHER_RESERVES,
    ...CARRY_FORWARD,
  ],
  community: [
    need(2048, 'Erhaltungsrücklage'),
    need(2049, 'Vermögen der Gemeinschaft'),
    need(4093, 'Hausgeld'),
    need(4094, 'Beiträge zur Erhaltungsrücklage'),
    need(4095, 'Sonderumlagen'),
    ...OTHER_RESERVES,
  ],
  public: [
    need(2032, 'Eigenkapital des Betriebs'),
    need(2937, 'Andere Ergebnisrücklagen'),
    need(4092, 'Zuschüsse'),
    ...OTHER_RESERVES,
    ...CARRY_FORWARD,
  ],
};
const SILENT = [
  need(3520, 'Einlagen typisch stiller Gesellschafter'),
  need(3530, 'Einlagen atypisch stiller Gesellschafter'),
  need(3620, 'Gewinnanteile stiller Gesellschafter'),
];

/** Every account the form and its partners need, without duplicates. */
export function requiredAccounts(
  form: LegalForm,
  partners: readonly PartnerAccountFacts[],
  options: { charitable?: boolean; separate_income?: boolean } = {},
): AccountNeed[] {
  const needs = [...BY_CAPITAL[form.capital]];
  if (options.separate_income) needs.push(...SEPARATE_INCOME);
  if (
    options.charitable &&
    !['association', 'foundation'].includes(form.capital)
  )
    needs.push(...CHARITABLE_RESERVES, need(4091, 'Spenden und Zuwendungen'));
  if (form.capital === 'owner' && !partners.some((p) => p.role === 'owner'))
    needs.push(
      ...Object.values(
        partnerAccounts({
          role: 'owner',
          name: '',
          account_digit: 0,
          accounts: {},
        }),
      ),
    );
  for (const p of partners) {
    needs.push(...Object.values(partnerAccounts(p)));
    if (p.role === 'silent') needs.push(...SILENT);
  }
  const seen = new Set<string>();
  return needs.filter((n) => !seen.has(n.number) && seen.add(n.number));
}
