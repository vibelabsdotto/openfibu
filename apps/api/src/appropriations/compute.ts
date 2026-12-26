import { legalReserveRequired } from '../annual-accounts/statements';
import {
  partnerAccounts,
  type PartnerAccountFacts,
} from '../legal-forms/accounts';
import { addDays, type FiscalYear } from '../legal-forms/profile';
import type { CapitalKind, ReserveKind } from '../legal-forms/types';
import { CENT, splitByWeights } from './split';

/** Appropriation of the annual result for every legal form. Pure functions,
 * amounts in minor units, profit positive. Nothing here writes. */

export type ReserveKey =
  | 'capital'
  | 'legal'
  | 'statutory'
  | 'board'
  | 'other'
  | 'joint'
  | 'purpose'
  | 'free'
  | 'replacement'
  | 'reallocation';

interface ReserveRule {
  key: ReserveKey;
  label: string;
  account: string;
  /** Appropriation accounts of the SKR04; null: not possible. */
  add: string | null;
  release: string | null;
  /** year_end: part of the annual accounts. resolution: follows later from
   * the resolution and moves the profit brought forward (2970). */
  timing: 'year_end' | 'resolution';
}
const pot = (
  key: ReserveKey,
  label: string,
  account: string,
  add: string | null,
  release: string | null,
  timing: ReserveRule['timing'] = 'year_end',
): ReserveRule => ({ key, label, account, add, release, timing });

const CHARITABLE = (add: string, release: string): ReserveRule[] => [
  pot('purpose', 'Zweckgebundene Rücklage', '2035', add, release),
  pot('free', 'Freie Rücklage', '2036', add, release),
  pot('replacement', 'Wiederbeschaffungsrücklage', '2037', add, release),
];

export function reserveRules(facts: {
  capital: CapitalKind;
  reserve: ReserveKind;
  charitable: boolean;
}): ReserveRule[] {
  switch (facts.capital) {
    case 'share_capital':
    case 'share_capital_with_partners':
      return [
        pot('legal', 'Gesetzliche Rücklage', '2930', '7765', '7735'),
        pot('statutory', 'Satzungsmäßige Rücklage', '2950', '7775', '7745'),
        // § 58 Abs. 2 AktG: board and supervisory board, with the accounts.
        ...(facts.reserve === 'aktg'
          ? [
              pot(
                'board',
                'Andere Gewinnrücklagen durch Vorstand und Aufsichtsrat',
                '2960',
                '7780',
                null,
              ),
            ]
          : []),
        // § 29 Abs. 2 GmbHG, § 58 Abs. 3 AktG: by resolution of the owners.
        pot(
          'other',
          'Andere Gewinnrücklagen',
          '2960',
          '2970',
          '7750',
          'resolution',
        ),
        pot('capital', 'Kapitalrücklage', '2920', null, '7730'),
        ...(facts.charitable ? CHARITABLE('7780', '7750') : []),
      ];
    case 'cooperative':
      return [
        pot('legal', 'Gesetzliche Rücklage', '2930', '7765', '7735'),
        pot('other', 'Andere Ergebnisrücklagen', '2937', '7785', '7744'),
        ...(facts.charitable ? CHARITABLE('7785', '7744') : []),
      ];
    case 'mutual':
      return [
        pot('legal', 'Verlustrücklage', '2950', '7775', '7745'),
        pot('other', 'Andere Ergebnisrücklagen', '2937', '7785', '7744'),
        ...(facts.charitable ? CHARITABLE('7785', '7744') : []),
      ];
    case 'association':
      return CHARITABLE('7785', '7744');
    case 'foundation':
      return [
        ...CHARITABLE('7785', '7744'),
        pot('reallocation', 'Umschichtungsrücklage', '2045', '7785', '7744'),
      ];
    case 'public':
      return [pot('other', 'Rücklagen', '2937', '7785', '7744')];
    case 'partners':
    case 'limited_partners':
      return [
        pot(
          'joint',
          'Gemeinsame Rücklage der Gesellschafter',
          '2959',
          '7781',
          '7751',
        ),
      ];
    default:
      return [];
  }
}

export interface PartnerFacts extends PartnerAccountFacts {
  id: string | null;
  share_parts: number | null;
  /** Minor units. */
  contribution: number;
  contribution_paid: number | null;
  loss_participation: boolean;
  natural_person: boolean;
  joined_on: string | null;
  left_on: string | null;
}

export interface AppropriationFacts {
  capital: CapitalKind;
  reserve: ReserveKind;
  charitable: boolean;
  fiscal_year: FiscalYear;
  /** Result of the fiscal year. */
  result: number;
  /** Profit (+) or loss (-) carried forward from earlier years. */
  carry: number;
  /** Debit minus credit of the fiscal year on 7730 to 7899. */
  booked: ReadonlyMap<string, number>;
  /** Profit brought forward that was used after the year end (2970). */
  used_after_year_end: number;
  /** Debit minus credit at the year end. */
  balances: ReadonlyMap<string, number>;
  share_capital: number | null;
  reserve_rate: number | null;
  reserve_minimum: number | null;
  reserve_cap_rate: number | null;
  partners: readonly PartnerFacts[];
  /** False when the annual lines of this year are already recorded. */
  annual_open: boolean;
}

export interface AppropriationRequest {
  reserves: { key: ReserveKey; add?: number; release?: number }[];
  /** Agreed remuneration before the split (Vorabvergütung). */
  advances: { partner_id: string; amount: number }[];
  /** Agreed amounts instead of the calculated split. */
  shares: { partner_id: string; amount: number }[];
  /** Share of the general partners of a KGaA, profit positive. */
  general_partners_share: number;
  distribution: number;
  /** § 19 GenG: credit to the cooperative shares instead of paying out. */
  credit_to_shares: boolean;
  resolved_on: string | null;
  payout_on: string | null;
  /** Answers of the Bundeszentralamt für Steuern, § 51a Abs. 2c EStG. */
  church_tax?: ChurchTax[];
}

export interface ChurchTax {
  partner_id: string;
  /** Per cent of the income tax; 0: nothing to withhold. */
  rate: ChurchRate;
  /** Religious community, named in the tax return and the certificate. */
  community: string;
}
/** The two rates the Bundeszentralamt für Steuern answers with (KiStAM). */
export const CHURCH_RATES = [0, 8, 9] as const;
export type ChurchRate = (typeof CHURCH_RATES)[number];

export interface Finding {
  code: string;
  message: string;
}

export interface ReserveLine {
  key: ReserveKey;
  label: string;
  account: string;
  balance: number;
  add: number;
  release: number;
  /** Statutory amount still missing. */
  required: number;
  basis: string | null;
  can_add: boolean;
  can_release: boolean;
}

export interface PartnerLine {
  partner_id: string | null;
  name: string;
  role: string;
  weight: number;
  advance: number;
  exact: number;
  rounding: number;
  share: number;
  /** advance + share */
  total: number;
  bookings: { account: string; amount: number }[];
}

export interface RecipientLine {
  partner_id: string | null;
  name: string;
  gross: number;
  capital_gains_tax: number;
  solidarity: number;
  church_tax: number;
  church_rate: ChurchRate;
  church_community: string;
  net: number;
}

export interface PlannedBooking {
  date: string;
  debit: string;
  credit: string;
  amount: number;
  partner_id: string | null;
  purpose: string;
  text: string;
}

export type ShareBasis = 'agreed' | 'contributions' | 'heads' | 'manual';

export interface Proposal {
  supported: boolean;
  mode: 'owner' | 'partners' | 'corporation' | 'reserves' | 'none';
  figures: {
    result: number;
    carry: number;
    /** Reserve moves and shares that are already booked for this year. */
    booked: number;
    used_after_year_end: number;
    /** Left for this proposal. */
    available: number;
    /** Highest distribution after the reserves of this proposal. */
    max_distribution: number;
    /** Stays as profit or loss brought forward. */
    carry_after: number;
  };
  reserves: ReserveLine[];
  share_basis: ShareBasis | null;
  partners: PartnerLine[];
  /** KGaA: the general partners can take a part of the result. */
  general_partners_share_possible: boolean;
  distribution: {
    possible: boolean;
    /** Cooperative: a dividend can stay as a credit on the shares. */
    credit_to_shares_possible: boolean;
    amount: number;
    capital_gains_tax: number;
    solidarity: number;
    church_tax: number;
    /** § 51a Abs. 2c Satz 1 Nr. 4 EStG: one sum per community. */
    church_communities: { community: string; amount: number }[];
    /** Owners who may owe church tax: natural persons only. */
    church_owners: { partner_id: string; name: string }[];
    net: number;
    recipients: RecipientLine[];
    remittance: { amount: number; due_on: string } | null;
  };
  bookings: PlannedBooking[];
  blockers: Finding[];
  warnings: Finding[];
}

const sum = (values: Iterable<number>): number => {
  let total = 0;
  for (const v of values) total += v;
  if (!Number.isSafeInteger(total)) throw new RangeError('unsafe_money_amount');
  return total;
};
/** Up to the next full cent, so a statutory share is never undercut. */
const upToCent = (value: number) => Math.ceil(value / CENT) * CENT;
const downToCent = (value: number) => Math.floor(value / CENT) * CENT;
const percentOf = (amount: number, percent: number) =>
  (amount * Math.round(percent * 10_000)) / 1_000_000;

const euro = (minor: number) =>
  new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(
    minor / 10_000,
  );

export const activeInYear = (
  p: { joined_on: string | null; left_on: string | null },
  year: FiscalYear,
) =>
  (!p.joined_on || p.joined_on <= year.to) &&
  (!p.left_on || p.left_on >= year.from);

/** § 709 Abs. 3 BGB (also § 120 HGB): agreed shares, else the value of the
 * contributions, else equal parts. */
function shareWeights(
  partners: readonly PartnerFacts[],
  block: (code: string, message: string) => void,
): { basis: ShareBasis; weights: number[] } {
  const set = partners.filter((p) => p.share_parts !== null);
  if (set.length === partners.length && set.some((p) => p.share_parts! > 0))
    return { basis: 'agreed', weights: set.map((p) => p.share_parts!) };
  if (set.length > 0)
    block(
      'shares_incomplete',
      'Nur ein Teil der Gesellschafter hat einen Anteil am Gewinn. Trage ihn bei allen ein.',
    );
  if (partners.some((p) => p.contribution > 0))
    return {
      basis: 'contributions',
      weights: partners.map((p) => p.contribution),
    };
  return { basis: 'heads', weights: partners.map(() => 1) };
}

/** Accounts that take the share of one partner. */
function partnerBookings(
  partner: PartnerFacts,
  amount: number,
  balances: ReadonlyMap<string, number>,
): { account: string; amount: number }[] | null {
  if (amount === 0) return [];
  const accounts = partnerAccounts(partner);
  if (partner.role !== 'limited_partner')
    return accounts.variable
      ? [{ account: accounts.variable.number, amount }]
      : null;
  if (!accounts.loss || !accounts.withdrawal) return null;
  if (amount < 0) return [{ account: accounts.loss.number, amount }];
  // § 169 Abs. 1 HGB: earlier losses are refilled before profit is payable.
  const open = Math.max(0, balances.get(accounts.loss.number) ?? 0);
  const refill = Math.min(open, amount);
  return [
    { account: accounts.loss.number, amount: refill },
    { account: accounts.withdrawal.number, amount: amount - refill },
  ].filter((b) => b.amount !== 0);
}

const RESULT_SHARES = '7800';

export function propose(
  facts: AppropriationFacts,
  request: AppropriationRequest,
): Proposal {
  const blockers: Finding[] = [];
  const warnings: Finding[] = [];
  const block = (code: string, message: string) =>
    void (
      blockers.some((b) => b.code === code && b.message === message) ||
      blockers.push({ code, message })
    );
  const warn = (code: string, message: string) =>
    void warnings.push({ code, message });

  const { fiscal_year: year, result, carry } = facts;
  const mode: Proposal['mode'] =
    facts.capital === 'owner'
      ? 'owner'
      : facts.capital === 'partners' || facts.capital === 'limited_partners'
        ? 'partners'
        : [
              'share_capital',
              'share_capital_with_partners',
              'cooperative',
            ].includes(facts.capital)
          ? 'corporation'
          : facts.capital === 'community'
            ? 'none'
            : 'reserves';
  const bookings: PlannedBooking[] = [];
  const book = (
    date: string | null,
    debit: string,
    credit: string,
    amount: number,
    purpose: string,
    text: string,
    partner_id: string | null = null,
  ) => {
    if (amount === 0) return;
    // A negative share is a loss: the accounts swap sides.
    bookings.push({
      date: date ?? year.to,
      debit: amount > 0 ? debit : credit,
      credit: amount > 0 ? credit : debit,
      amount: Math.abs(amount),
      partner_id,
      purpose,
      text: `${text} ${year.year}`,
    });
  };

  const booked = sum(facts.booked.values());
  const available = result + carry - booked - facts.used_after_year_end;
  if (mode === 'none')
    block(
      'form_not_supported',
      'Die Gemeinschaft der Eigentümer verwendet ihr Ergebnis über die Jahresabrechnung, nicht hier.',
    );
  if ([result, carry, booked].some((v) => v % CENT !== 0))
    block(
      'fraction_of_cent',
      'Das Ergebnis enthält Bruchteile eines Cents. Gleiche sie zuerst aus.',
    );

  // -- reserves ------------------------------------------------------------
  const rules = reserveRules(facts);
  const stock = (number: string) => -(facts.balances.get(number) ?? 0) || 0;
  const wanted = (key: ReserveKey) =>
    request.reserves.find((r) => r.key === key);
  for (const r of request.reserves)
    if (!rules.some((rule) => rule.key === r.key))
      block(
        'reserve_not_available',
        'Diese Rücklage gibt es bei dieser Unternehmensform nicht.',
      );

  const gpShare =
    facts.capital === 'share_capital_with_partners'
      ? request.general_partners_share
      : 0;
  if (!gpShare !== !request.general_partners_share)
    block(
      'general_partners_share_not_available',
      'Einen Anteil persönlich haftender Gesellschafter gibt es hier nicht.',
    );
  /** What belongs to the shareholders. */
  const net = result - gpShare;
  const lossCarry = Math.max(0, -carry);
  const legal = requiredReserve(facts, net, stock, block);
  const alreadyLegal = Math.max(
    0,
    (facts.booked.get('7765') ?? 0) +
      (facts.capital === 'mutual' ? (facts.booked.get('7775') ?? 0) : 0),
  );
  const missingLegal = facts.annual_open
    ? Math.max(0, legal.amount - alreadyLegal)
    : 0;
  const statutory = facts.reserve !== 'none';

  const reserves: ReserveLine[] = [];
  for (const rule of rules) {
    const input = wanted(rule.key);
    const required = rule.key === 'legal' ? missingLegal : 0;
    const line: ReserveLine = {
      key: rule.key,
      label: rule.label,
      account: rule.account,
      balance: stock(rule.account),
      add: input?.add ?? required,
      release: input?.release ?? 0,
      required,
      basis: rule.key === 'legal' ? legal.basis : null,
      can_add:
        rule.add !== null &&
        (facts.annual_open || rule.timing === 'resolution') &&
        // Without a statutory reserve the account is only ever released,
        // e.g. after a UG became a GmbH (§ 5a Abs. 5 GmbHG).
        (rule.key !== 'legal' || statutory),
      can_release: rule.release !== null && facts.annual_open,
    };
    // Accounts without any use for this form stay out of the way.
    if (rule.key === 'legal' && !statutory && line.balance <= 0) continue;
    reserves.push(line);
    if (line.add < 0 || line.release < 0)
      block('negative_amount', 'Beträge müssen positiv sein.');
    if (line.add > 0 && line.release > 0)
      block(
        'reserve_both_ways',
        `${rule.label}: Einstellen und Entnehmen geht nicht zugleich.`,
      );
    if (line.add > 0 && !line.can_add)
      block(
        'reserve_add_not_possible',
        `${rule.label}: Einstellen geht hier nicht.`,
      );
    if (line.release > 0 && !line.can_release)
      block(
        'reserve_release_not_possible',
        `${rule.label}: Entnehmen geht hier nicht.`,
      );
    if (line.add < required)
      block(
        'legal_reserve_too_low',
        `${rule.label}: mindestens ${euro(required)} (${legal.basis}).`,
      );
    if (line.release > line.balance)
      block(
        'reserve_exceeded',
        `${rule.label}: Es sind nur ${euro(line.balance)} vorhanden.`,
      );
  }
  const line = (key: ReserveKey) => reserves.find((r) => r.key === key);
  checkReleases(facts, net, reserves, block);
  const board = line('board')?.add ?? 0;
  if (board > 0) {
    // § 58 Abs. 2 Satz 1 and 4, Abs. 1 Satz 3 AktG.
    const half = Math.max(0, net - (line('legal')?.add ?? 0) - lossCarry) / 2;
    if (board > half)
      warn(
        'board_reserve_over_half',
        `Vorstand und Aufsichtsrat dürfen ohne Satzungsregel höchstens ${euro(downToCent(half))} einstellen (§ 58 Abs. 2 AktG).`,
      );
  }
  const ruleOf = new Map(rules.map((r) => [r.key, r]));
  const yearEnd = (r: ReserveLine) => ruleOf.get(r.key)!.timing === 'year_end';
  const addNow = sum(reserves.filter(yearEnd).map((r) => r.add));
  const addLater = sum(reserves.filter((r) => !yearEnd(r)).map((r) => r.add));
  const released = sum(reserves.map((r) => r.release));
  for (const r of reserves) {
    const rule = ruleOf.get(r.key)!;
    if (yearEnd(r) && rule.add)
      book(
        null,
        rule.add,
        rule.account,
        r.add,
        `reserve_${r.key}`,
        `Einstellung ${r.label}`,
      );
    if (rule.release)
      book(
        null,
        rule.account,
        rule.release,
        r.release,
        `release_${r.key}`,
        `Entnahme ${r.label}`,
      );
  }

  // -- shares of owners and partners ----------------------------------------
  let shareBasis: ShareBasis | null = null;
  let lines: PartnerLine[] = [];
  const gives = mode === 'owner' || mode === 'partners' || gpShare !== 0;
  if (gives && !facts.annual_open)
    block(
      'already_appropriated',
      'Das Ergebnis dieses Jahres ist schon verteilt. Storniere die Verteilung, um sie zu ändern.',
    );
  if (gives && facts.annual_open) {
    const candidates = facts.partners.filter(
      (p) =>
        activeInYear(p, year) &&
        (mode === 'owner'
          ? p.role === 'owner'
          : mode === 'partners'
            ? ['general_partner', 'limited_partner'].includes(p.role)
            : p.role === 'general_partner'),
    );
    if (candidates.length === 0)
      block(
        'partners_required',
        'Lege zuerst die Gesellschafter in den Einstellungen an.',
      );
    else {
      // Earlier bookings to 7800 already gave a part of the result away.
      const given = facts.booked.get(RESULT_SHARES) ?? 0;
      const pool =
        (mode === 'corporation' ? gpShare : result - addNow + released) - given;
      const split = splitPool(pool, candidates, request, block);
      shareBasis = split.basis;
      lines = split.lines.map((l, i) => {
        const targets = partnerBookings(candidates[i], l.total, facts.balances);
        if (!targets)
          block(
            'partner_account_missing',
            `${candidates[i].name} hat noch kein Kapitalkonto. Trage es bei den Gesellschaftern ein.`,
          );
        for (const t of targets ?? [])
          book(
            null,
            RESULT_SHARES,
            t.account,
            t.amount,
            'partner_share',
            `Ergebnisanteil ${candidates[i].name}`.trim(),
            candidates[i].id,
          );
        return { ...l, bookings: targets ?? [] };
      });
      if (
        candidates.some(
          (p) =>
            (p.joined_on && p.joined_on > year.from) ||
            (p.left_on && p.left_on < year.to),
        )
      )
        warn(
          'partner_change_in_year',
          'Im Laufe des Jahres kam oder ging ein Gesellschafter. Trage bei Bedarf die vereinbarten Beträge ein.',
        );
    }
    if (mode !== 'corporation' && carry !== 0)
      warn(
        'earlier_result_open',
        `Aus früheren Jahren sind ${euro(carry)} noch nicht verteilt.`,
      );
  } else if (request.advances.length || request.shares.length)
    block(
      'partner_shares_not_available',
      'Anteile einzelner Personen gibt es hier nicht.',
    );

  // -- distribution --------------------------------------------------------
  const possible = mode === 'corporation' && !facts.charitable;
  const shared = sum(lines.map((l) => l.total));
  const pool = available - addNow + released - shared;
  const maxDistribution = possible ? Math.max(0, pool - addLater) : 0;
  const gross = request.distribution;
  if (gross < 0) block('negative_amount', 'Beträge müssen positiv sein.');
  if (gross > 0 && facts.charitable)
    block(
      'distribution_charitable',
      'Eine gemeinnützige Gesellschaft darf keinen Gewinn ausschütten (§ 55 Abs. 1 Nr. 1 AO).',
    );
  else if (gross > 0 && !possible)
    block(
      'distribution_not_available',
      'Eine Ausschüttung gibt es bei dieser Unternehmensform nicht.',
    );
  else if (gross > maxDistribution)
    block(
      'distribution_too_high',
      `Höchstens ${euro(maxDistribution)} können ausgeschüttet werden.`,
    );
  if (addLater > Math.max(0, pool))
    block(
      'reserve_too_high',
      `Für Rücklagen sind höchstens ${euro(Math.max(0, pool))} verfügbar.`,
    );
  if (
    (mode === 'reserves' || mode === 'corporation') &&
    addNow - missingLegal > 0 &&
    pool < 0
  )
    block(
      'reserve_too_high',
      `Für Rücklagen sind höchstens ${euro(Math.max(0, available + released - shared))} verfügbar.`,
    );
  const later = gross > 0 || addLater > 0;
  if (later && !request.resolved_on)
    block('resolved_on_required', 'Trage den Tag des Beschlusses ein.');
  if (request.resolved_on && request.resolved_on <= year.to)
    block(
      'resolved_on_too_early',
      'Der Beschluss über das Ergebnis liegt nach dem Ende des Geschäftsjahres.',
    );
  if (
    request.payout_on &&
    request.resolved_on &&
    request.payout_on < request.resolved_on
  )
    block(
      'payout_too_early',
      'Die Auszahlung kann nicht vor dem Beschluss liegen.',
    );
  // § 58 Abs. 4 AktG sets the due date by business days, and § 44 Abs. 2
  // Satz 2 EStG follows it: the day has to be stated.
  if (gross > 0 && facts.reserve === 'aktg' && !request.payout_on)
    block('payout_required', 'Trage den Tag der Auszahlung ein.');
  const other = line('other');
  if (other && !yearEnd(other))
    book(
      request.resolved_on,
      '2970',
      other.account,
      other.add,
      'reserve_other',
      `Einstellung ${other.label}`,
    );
  if (request.credit_to_shares && facts.capital !== 'cooperative')
    block(
      'credit_to_shares_not_available',
      'Geschäftsguthaben gibt es nur bei einer Genossenschaft.',
    );
  const recipients =
    gross > 0 && gross <= maxDistribution
      ? distribute(facts, request, warn, block)
      : [];
  for (const r of recipients) {
    const of = r.name ? ` ${r.name}` : '';
    book(
      request.resolved_on,
      '2970',
      request.credit_to_shares ? '2901' : '3519',
      r.net,
      'distribution',
      `Ausschüttung${of}`,
      r.partner_id,
    );
    book(
      request.resolved_on,
      '2970',
      '3760',
      r.capital_gains_tax + r.solidarity + r.church_tax,
      'withheld_tax',
      r.church_tax > 0
        ? `Kapitalertragsteuer, Soli und Kirchensteuer${of}`
        : `Kapitalertragsteuer und Soli${of}`,
      r.partner_id,
    );
  }
  const tax = sum(recipients.map((r) => r.capital_gains_tax));
  const solidarity = sum(recipients.map((r) => r.solidarity));
  const churchTax = sum(recipients.map((r) => r.church_tax));
  const communities = new Map<string, number>();
  for (const r of recipients)
    if (r.church_tax > 0)
      communities.set(
        r.church_community,
        (communities.get(r.church_community) ?? 0) + r.church_tax,
      );

  return {
    supported: mode !== 'none',
    mode,
    figures: {
      result,
      carry,
      booked,
      used_after_year_end: facts.used_after_year_end,
      available,
      max_distribution: maxDistribution,
      carry_after: pool - addLater - gross || 0,
    },
    reserves,
    share_basis: shareBasis,
    partners: lines,
    general_partners_share_possible:
      facts.capital === 'share_capital_with_partners' && facts.annual_open,
    distribution: {
      possible,
      credit_to_shares_possible: possible && facts.capital === 'cooperative',
      amount: gross,
      capital_gains_tax: tax,
      solidarity,
      church_tax: churchTax,
      church_communities: [...communities].map(([community, amount]) => ({
        community,
        amount,
      })),
      church_owners: possible
        ? shareOwners(facts, request.resolved_on).flatMap((p) =>
            p.natural_person && p.id
              ? [{ partner_id: p.id, name: p.name }]
              : [],
          )
        : [],
      net: recipients.length ? gross - tax - solidarity - churchTax : 0,
      recipients,
      remittance:
        recipients.length && request.resolved_on
          ? {
              // § 44 Abs. 1 Satz 6 EStG: the tax down to the full euro.
              amount:
                Math.floor(tax / 10_000) * 10_000 + solidarity + churchTax,
              // § 44 Abs. 1 Satz 5, Abs. 2 EStG: on the day of the payment;
              // without a day in the resolution, the day after it.
              due_on: request.payout_on ?? addDays(request.resolved_on, 1),
            }
          : null,
    },
    bookings,
    blockers,
    warnings,
  };
}

/** Statutory addition to the legal reserve for the whole year. */
export function requiredReserve(
  facts: Pick<
    AppropriationFacts,
    | 'capital'
    | 'reserve'
    | 'carry'
    | 'booked'
    | 'share_capital'
    | 'reserve_rate'
    | 'reserve_minimum'
    | 'reserve_cap_rate'
  >,
  net: number,
  stock: (number: string) => number,
  block: (code: string, message: string) => void,
): { amount: number; basis: string | null } {
  if (facts.reserve === 'ug')
    return {
      amount: legalReserveRequired(net, facts.carry),
      basis: '§ 5a Abs. 3 GmbHG',
    };
  if (facts.reserve === 'aktg') {
    if (!facts.share_capital) {
      block(
        'share_capital_required',
        'Trage das Grundkapital in den Einstellungen ein.',
      );
      return { amount: 0, basis: '§ 150 Abs. 2 AktG' };
    }
    const limit = upToCent(
      percentOf(facts.share_capital, facts.reserve_cap_rate ?? 10),
    );
    const base = Math.max(0, net - Math.max(0, -facts.carry));
    // What this year already added does not reduce this year's duty.
    const before = aktgReserves(stock) - (facts.booked.get('7765') ?? 0);
    return {
      amount: Math.min(upToCent(base / 20), Math.max(0, limit - before)),
      basis: '§ 150 Abs. 2 AktG',
    };
  }
  if (facts.reserve === 'statute') {
    const mutual = facts.capital === 'mutual';
    const basis = mutual ? '§ 193 VAG, Satzung' : '§ 7 Nr. 2 GenG, Satzung';
    if (facts.reserve_rate === null || facts.reserve_minimum === null) {
      block(
        'reserve_rule_required',
        'Trage Anteil und Mindestbetrag der Rücklage laut Satzung in den Einstellungen ein.',
      );
      return { amount: 0, basis };
    }
    const before =
      stock(mutual ? '2950' : '2930') -
      (facts.booked.get(mutual ? '7775' : '7765') ?? 0);
    return {
      amount: Math.min(
        upToCent(percentOf(Math.max(0, net), facts.reserve_rate)),
        Math.max(0, facts.reserve_minimum - before),
      ),
      basis,
    };
  }
  return { amount: 0, basis: null };
}

/** § 150 Abs. 2 AktG counts the capital reserves of § 272 Abs. 2 Nr. 1 to 3
 * HGB; 2928 holds other payments (Nr. 4) and stays out. */
const aktgReserves = (stock: (number: string) => number) =>
  sum(['2930', '2920', '2925', '2926', '2927'].map(stock));

/** § 5a Abs. 3 Satz 2 Nr. 2 and 3 GmbHG, § 150 Abs. 3 and 4 AktG, § 7 Nr. 2
 * GenG: the reserve only covers a loss that nothing else covers. */
function checkReleases(
  facts: AppropriationFacts,
  net: number,
  reserves: readonly ReserveLine[],
  block: (code: string, message: string) => void,
) {
  if (facts.reserve === 'none') return;
  const of = (key: ReserveKey) =>
    reserves.find((r) => r.key === key)?.release ?? 0;
  const bound = of('legal') + (facts.reserve === 'aktg' ? of('capital') : 0);
  if (bound === 0) return;
  const free = sum(
    reserves
      .filter((r) => !['legal', 'capital'].includes(r.key))
      .map((r) => r.release),
  );
  const uncovered = Math.max(0, -(net + facts.carry) - free);
  if (bound > uncovered)
    block(
      'legal_reserve_bound',
      `Diese Rücklage darf nur einen ungedeckten Verlust ausgleichen, hier höchstens ${euro(uncovered)}.`,
    );
  if (facts.reserve !== 'aktg' || !facts.share_capital) return;
  const stock = (number: string) => -(facts.balances.get(number) ?? 0) || 0;
  const limit = percentOf(facts.share_capital, facts.reserve_cap_rate ?? 10);
  // § 150 Abs. 3: up to the limit, other revenue reserves are used first.
  const left = sum(
    reserves
      .filter((r) => ['statutory', 'other'].includes(r.key))
      .map((r) => r.balance - r.release),
  );
  if (aktgReserves(stock) - bound < limit && left > 0)
    block(
      'other_reserves_first',
      'Löse zuerst die anderen Gewinnrücklagen auf (§ 150 Abs. 3 AktG).',
    );
}

function splitPool(
  pool: number,
  partners: readonly PartnerFacts[],
  request: AppropriationRequest,
  block: (code: string, message: string) => void,
): { basis: ShareBasis; lines: Omit<PartnerLine, 'bookings'>[] } {
  const ids = new Set(partners.map((p) => p.id));
  for (const entry of [...request.advances, ...request.shares])
    if (!ids.has(entry.partner_id))
      block(
        'partner_unknown',
        'Ein Betrag gehört zu keinem Gesellschafter dieses Jahres.',
      );
  const amountOf = (list: AppropriationRequest['shares'], id: string | null) =>
    sum(list.filter((e) => e.partner_id === id).map((e) => e.amount));
  const advances = partners.map((p) => amountOf(request.advances, p.id));
  if (advances.some((a) => a < 0))
    block('negative_amount', 'Beträge müssen positiv sein.');
  const rest = pool - sum(advances);
  const agreed = shareWeights(partners, block);
  let basis = agreed.basis;
  let weights = agreed.weights;
  // Partners who do not bear losses keep their profit share only.
  if (rest < 0) {
    weights = weights.map((w, i) => (partners[i].loss_participation ? w : 0));
    if (weights.every((w) => w === 0)) {
      block(
        'loss_without_partner',
        'Kein Gesellschafter trägt den Verlust. Prüfe die Angaben bei den Gesellschaftern.',
      );
      weights = partners.map(() => 1);
    }
  }
  let shares =
    rest % CENT === 0
      ? splitByWeights(rest, weights)
      : partners.map(() => ({ exact: 0, amount: 0, rounding: 0 }));
  if (request.shares.length > 0) {
    basis = 'manual';
    shares = partners.map((p) => {
      const amount = amountOf(request.shares, p.id);
      return { exact: amount, amount, rounding: 0 };
    });
    const total = sum(shares.map((s) => s.amount));
    if (total !== rest)
      block(
        'shares_do_not_match',
        `Die Anteile ergeben ${euro(total)}, zu verteilen sind ${euro(rest)}.`,
      );
  }
  return {
    basis,
    lines: partners.map((p, i) => ({
      partner_id: p.id,
      name: p.name,
      role: p.role,
      weight: weights[i],
      advance: advances[i],
      exact: shares[i].exact,
      rounding: shares[i].rounding,
      share: shares[i].amount,
      total: advances[i] + shares[i].amount,
    })),
  };
}

/** § 43a Abs. 1 Satz 1 Nr. 1 EStG: 25 percent. § 4 SolzG: 5.5 percent of it,
 * fractions of a cent are dropped. With church tax the income tax is
 * e / (4 + k), § 43a Abs. 1 Satz 2 and 3 with § 32d Abs. 1 Satz 4 EStG, and
 * the church tax k of it, § 51a Abs. 2b EStG. Exemptions are not known. */
export function withholding(gross: number, church?: ChurchTax) {
  const rate = church?.rate ?? 0;
  const capital_gains_tax = downToCent((gross * 100) / (400 + rate));
  const solidarity = downToCent((capital_gains_tax * 55) / 1000);
  const church_tax = downToCent((capital_gains_tax * rate) / 100);
  return {
    capital_gains_tax,
    solidarity,
    church_tax,
    church_rate: rate,
    church_community: rate ? church!.community : '',
    net: gross - capital_gains_tax - solidarity - church_tax,
  };
}

/** Who takes part in a payout: with shares, whoever holds them on the day of
 * the resolution, § 20 Abs. 5 EStG. */
const shareOwners = (
  facts: Pick<AppropriationFacts, 'capital' | 'partners' | 'fiscal_year'>,
  resolvedOn: string | null,
) => {
  const day =
    (facts.capital !== 'cooperative' && resolvedOn) || facts.fiscal_year.to;
  return facts.partners.filter(
    (p) =>
      ['shareholder', 'member'].includes(p.role) &&
      (!p.joined_on || p.joined_on <= day) &&
      (!p.left_on || p.left_on >= day),
  );
};

/** § 29 Abs. 3 GmbHG by shares; § 19 Abs. 1 GenG by the paid amounts. */
function distribute(
  facts: AppropriationFacts,
  request: AppropriationRequest,
  warn: (code: string, message: string) => void,
  block: (code: string, message: string) => void,
): RecipientLine[] {
  const gross = request.distribution;
  const owners = shareOwners(facts, request.resolved_on);
  const church = new Map(
    (request.church_tax ?? []).map((c) => [c.partner_id, c]),
  );
  for (const c of church.values()) {
    const owner = owners.find((p) => p.id === c.partner_id);
    if (!owner?.natural_person)
      block(
        'church_tax_partner',
        'Kirchensteuer gibt es nur bei Beteiligten, die Menschen sind und an dieser Ausschüttung teilnehmen.',
      );
    else if (c.rate > 0 && !c.community)
      block(
        'church_tax_community',
        `Trage die Religionsgemeinschaft von ${owner.name} ein.`,
      );
  }
  const cooperative = facts.capital === 'cooperative';
  const paid = owners.map((p) => p.contribution_paid ?? p.contribution);
  const weights = cooperative
    ? paid
    : owners.every((p) => p.share_parts !== null)
      ? owners.map((p) => p.share_parts!)
      : owners.map((p) => p.contribution);
  if (owners.length === 0 || weights.every((w) => w === 0)) {
    warn(
      'recipients_unknown',
      'Ohne Anteile der Gesellschafter wird die Ausschüttung in einer Summe gebucht.',
    );
    return [{ partner_id: null, name: '', gross, ...withholding(gross) }];
  }
  const lines = splitByWeights(gross, weights)
    .map((s, i) => ({
      partner_id: owners[i].id,
      name: owners[i].name,
      gross: s.amount,
      ...withholding(s.amount, church.get(owners[i].id ?? '')),
    }))
    .filter((r) => r.gross > 0);
  const open = lines.filter(
    (r) =>
      !church.has(r.partner_id ?? '') &&
      owners.find((p) => p.id === r.partner_id)?.natural_person,
  );
  if (open.length)
    warn(
      'church_tax_open',
      `Kirchensteuer noch offen: ${open.map((r) => r.name).join(', ')}. Frage den Satz beim Bundeszentralamt für Steuern ab (§ 51a Abs. 2c EStG).`,
    );
  return lines;
}
