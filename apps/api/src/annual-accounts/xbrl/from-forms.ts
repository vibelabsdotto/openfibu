import type { FormStatements } from '../../appropriations/form-statements';
import { splitByWeights } from '../../appropriations/split';
import { partnerAccounts } from '../../legal-forms/accounts';
import { ebilanzStatus } from '../../legal-forms/ebilanz-status';
import type { AccountMovement } from '../../appropriations/capital-development';
import { shareWeights } from '../closing-taxes';
import type { ClosingOwner } from '../closing';
import type { EBilanzFiles, EBilanzIssue, PositionAmount } from '../ebilanz';
import { partnerQuestionKey, textOf, yesNo, type Answers } from '../questions';
import { lineTarget } from '../skr04';
import type { AccountBalance, AccountShare } from '../statements';
import {
  accountPosition,
  EQUITY_POSITIONS,
  TAXONOMY_VERSION,
  VAT_POSITIONS,
  type AccountPosition,
  type MappingOptions,
} from '../taxonomy';
import type { TaxResult } from '../taxes';
import { hasPartners, isDirect, type ClosingTraits } from '../traits';
import { taxonomy, taxonomyFor } from './official';
import type {
  CapitalEntry,
  CapitalMovement,
  EBilanzReport,
  OwnerGroup,
  ReportOwner,
} from './report';

/** Closing of the forms beyond GmbH and UG as input of the E-Bilanz. Same
 * mapping of accounts to positions as for them; only the equity, the loans of
 * the partners and what belongs to a member follow the legal form. */

/** Parts of the report that are no positions. Stored with the closing. */
export type FormReport = Pick<
  EBilanzReport,
  'owners' | 'capital' | 'tax_adjustments' | 'equity'
>;

export interface FormReportInput {
  opening: boolean;
  period: { year: number; from: string; to: string };
  legal_form: string;
  traits: ClosingTraits;
  /** Income is taxed at all, and only for a part of the company. */
  taxable: boolean;
  statements: FormStatements;
  previous: FormStatements | null;
  /** First year: the balance sheet of the opening day. */
  opening_statements: FormStatements | null;
  balances: readonly AccountBalance[];
  owners: readonly ClosingOwner[];
  /** Movements of the capital accounts of the owners. */
  movements: readonly AccountMovement[];
  taxes: TaxResult | null;
  /** Differences between commercial and tax balance sheet are answered. */
  deviations: boolean;
  answers: Answers;
  mapping: MappingOptions;
}

const E = 'bs.eqLiab.equity.';
const RES = `${E}revenueRes.`;
const RECEIV = 'bs.ass.currAss.receiv.';
const DEBT = 'bs.eqLiab.liab.';
const OP = 'is.netIncome.regular.operatingTC.';
const USE = 'incomeUse.gainLoss.';

const within = (number: string, ...ranges: Array<[number, number]>) =>
  ranges.some(([from, to]) => Number(number) >= from && Number(number) <= to);

/** Why no E-Bilanz can be written; null: it can. Chapters of the technical
 * guide 6.10 (08.06.2026). */
export function formReportGap(
  traits: ClosingTraits,
  taxable: boolean,
): string | null {
  if (traits.capital === 'share_capital_with_partners')
    return 'Die E-Bilanz einer KGaA mischt die Felder von Kapital- und Personengesellschaft (Leitfaden B.4.1). Sie wird hier noch nicht erzeugt.';
  if (traits.corporate_tax_option)
    return 'Die E-Bilanz nach der Option zur Körperschaftsteuer braucht eigene Angaben (Leitfaden B.21). Sie wird hier noch nicht erzeugt.';
  if (traits.foreign)
    return 'Die E-Bilanz einer Zweigniederlassung braucht Angaben zum Unternehmen im Ausland. Sie wird hier noch nicht erzeugt.';
  if (traits.capital === 'public' || (traits.charitable && taxable))
    return 'Für einen einzelnen Betrieb der Körperschaft gibt es eigene Übermittlungswege (Leitfaden B.20.1.3). Sie werden hier noch nicht erzeugt.';
  return null;
}

/** Position of an account where the legal form differs from a GmbH. */
function formPosition(
  number: string,
  traits: ClosingTraits,
  mapping: MappingOptions,
): AccountPosition {
  const at = (position: string, opposite?: string): AccountPosition => ({
    kind: 'position',
    position,
    ...(opposite ? { opposite } : {}),
  });
  const partners = hasPartners(traits);
  if (isDirect(traits)) {
    if (within(number, [2020, 2029], [3645, 3645]))
      return at(
        `${DEBT}shareholders.unlimitedPartner`,
        `${RECEIV}shareholders.unlimitedLiable`,
      );
    if (within(number, [2070, 2079], [2500, 2799], [3650, 3650]))
      return at(
        `${DEBT}shareholders.limitedPartner`,
        `${RECEIV}shareholders.limitedLiable`,
      );
    if (['1307', '3340', '3510', '3519', '3640'].includes(number))
      return at(`${DEBT}shareholders.misc`, `${RECEIV}shareholders.misc`);
    if (number === '6028' && partners)
      return at(`${OP}staff.salaries.salariedPartnersEStG15`);
    if (number === '6024') return at(`${OP}staff.salaries.misc`);
    if (number === '7316')
      return at(
        'is.netIncome.regular.fin.netInterest.expenses.regularInterest.other',
      );
  }
  if (within(number, [4090, 4095]) && !isDirect(traits))
    return number === '4092'
      ? at(`${OP}otherOpRevenue.subsidies.other`)
      : at(`${OP}otherOpRevenue.miscellaneous`);
  if (traits.capital === 'cooperative') {
    if (within(number, [2901, 2908])) return at(`${E}subscribed.coopPartners`);
    if (within(number, [2937, 2966], [2035, 2037]))
      return at(`${RES}otherCoop`);
    if (number === '3635')
      return at(`${DEBT}shareholders.misc`, `${RECEIV}shareholders.misc`);
  }
  if (number === '2030') return at(`${E}association`);
  if (number === '2040') return at(`${E}foundation.estab`);
  if (number === '2041') return at(`${E}foundation.donation`);
  if (number === '2045') return at(`${E}reallocationSurplus`);
  if (number === '2035') return at(`${RES}charityAppropriated`);
  if (number === '2036') return at(`${RES}unappropriated`);
  if (number === '2037') return at(`${RES}charityAppropriated.replacement`);
  if (within(number, [2937, 2966]) && !['2950', '2960'].includes(number))
    return at(`${RES}other`);
  if (number === '7743')
    return at(`${USE}releaseRevenReserves.sharesParentCompRes`);
  if (number === '7773')
    return at(`${USE}additionRevenReserves.sharesParentCompRes`);
  if (within(number, [7744, 7744], [7750, 7751]))
    return at(`${USE}releaseOtherRes`);
  if (within(number, [7780, 7781], [7785, 7785]))
    return at(`${USE}additionOtherRes`);
  return accountPosition(number, mapping);
}

export function formEBilanz(input: FormReportInput): {
  files: EBilanzFiles;
  report: FormReport;
} {
  const { traits, statements, opening, period } = input;
  const version = taxonomyFor(period.from, period.to) ?? TAXONOMY_VERSION;
  const tax = taxonomy(version);
  const issues: EBilanzIssue[] = [];
  const amounts = new Map<
    string,
    { amount: number; accounts: AccountShare[] }
  >();
  /** Debit positive. */
  const put = (id: string, debit: number, account?: AccountShare) => {
    const entry = amounts.get(id) ?? { amount: 0, accounts: [] };
    entry.amount += tax.positions.get(id)?.balance === 'debit' ? debit : -debit;
    if (account) entry.accounts.push(account);
    amounts.set(id, entry);
  };
  const empty = (): FormReport => ({
    owners: [],
    capital: [],
    tax_adjustments: [],
    equity: null,
  });
  const files = (): EBilanzFiles => ({
    format_version: 'none',
    taxonomy: version,
    ini: '',
    csv: '',
    csv_name: '',
    positions: [...amounts].map(([id, a]): PositionAmount => ({
      id,
      label: tax.positions.get(id)?.label ?? id,
      amount: a.amount || 0,
      accounts: a.accounts,
    })),
    issues,
  });
  const gap = formReportGap(traits, input.taxable);
  if (gap) {
    issues.push({ code: 'legal_form_pending', message: gap });
    return { files: files(), report: empty() };
  }

  const direct = isDirect(traits);
  const partners = hasPartners(traits);
  // Loans and clearing accounts of the partners are debt, not capital.
  const capitalAccounts = new Set(
    input.movements.filter((m) => m.equity).map((m) => m.number),
  );
  const missing: AccountShare[] = [];
  const undecided: AccountShare[] = [];
  const vat: AccountShare[] = [];
  const reserve: AccountShare[] = [];
  let reserveOpening = 0;
  for (const a of input.balances) {
    const target = lineTarget(a.number);
    const income = /^[4-7]/.test(a.number) && a.number.length === 4;
    const amount = income ? a.closing - a.opening : a.closing;
    const account = { number: a.number, name: a.name, amount };
    if (a.number === '2959' && partners) {
      if (a.closing || a.opening) reserve.push(account);
      reserveOpening -= a.opening;
      continue;
    }
    if (!amount || capitalAccounts.has(a.number)) continue;
    // Carry-forward and shares of the partners are part of their capital.
    if (target?.kind === 'carry_forward') continue;
    if (target?.kind === 'must_be_zero' && !within(a.number, [2000, 2999]))
      continue;
    if (direct && within(a.number, [7730, 7899])) continue;
    const at = formPosition(a.number, traits, input.mapping);
    if (at.kind === 'vat') vat.push(account);
    else if (at.kind === 'none')
      (at.reason === 'decision_needed' ? undecided : missing).push(account);
    else {
      const debit = tax.positions.get(at.position)?.balance === 'debit';
      const wrong = debit ? amount < 0 : amount > 0;
      put(wrong && at.opposite ? at.opposite : at.position, amount, account);
    }
  }
  const vatSum = vat.reduce((sum, a) => sum + a.amount, 0);
  for (const a of vat)
    put(vatSum >= 0 ? VAT_POSITIONS.debit : VAT_POSITIONS.credit, a.amount, a);
  if (missing.length)
    issues.push({
      code: 'account_without_position',
      message: 'Diese Konten gehören noch zu keiner Position der E-Bilanz.',
      accounts: missing,
    });
  if (undecided.length)
    issues.push({
      code: 'account_decision',
      message: 'Bei diesen Konten entscheidet die Buchung über die Position.',
      accounts: undecided,
    });
  if (!input.deviations)
    issues.push({
      code: 'deviations_unknown',
      message:
        'Gibt es Abweichungen zwischen Handelsbilanz und Steuerbilanz? Bitte beantworten.',
    });
  if (statements.issues.length)
    issues.push({
      code: 'statements_open',
      message: 'Der Jahresabschluss hat noch offene Punkte.',
    });

  const report = empty();
  const { result, carry, used } = statements.figures;
  if (!direct) {
    const own = (name: string, amount: number) => [
      { number: '', name, amount: -amount },
    ];
    if (!opening && used !== 0) {
      const left = result + carry - used;
      put(EQUITY_POSITIONS.balance_profit, -left, own('Bilanzgewinn', left)[0]);
      put(
        EQUITY_POSITIONS.use_net_income,
        -result,
        own('Jahresergebnis', result)[0],
      );
      if (carry)
        put(
          carry > 0
            ? EQUITY_POSITIONS.use_profit_brought_forward
            : EQUITY_POSITIONS.use_loss_brought_forward,
          -carry,
          own('Vortrag', carry)[0],
        );
    } else {
      if (carry)
        put(EQUITY_POSITIONS.carry_forward, -carry, own('Vortrag', carry)[0]);
      if (!opening)
        put(
          EQUITY_POSITIONS.net_income,
          -result,
          own('Jahresergebnis', result)[0],
        );
    }
    if (statements.equity.deficit) {
      put(EQUITY_POSITIONS.deficit_assets, statements.equity.deficit);
      put(EQUITY_POSITIONS.deficit_equity, -statements.equity.deficit);
    }
    if (!opening) report.equity = equityComparison(input);
  } else {
    ownerCapital(input, report, {
      accounts: reserve,
      opening: reserveOpening,
    });
    if (!opening && input.taxes) report.tax_adjustments = adjustments(input);
  }
  if (partners) report.owners = reportOwners(input);
  return { files: files(), report };
}

/** Paid-in capital of a corporation: members, association, foundation. */
const paidIn = (s: FormStatements): number =>
  s.liabilities
    .filter((l) => l.key === 'l.A.I' || l.key === 'l.A.II')
    .reduce((sum, l) => sum + l.amount, 0);

function equityComparison(input: FormReportInput): FormReport['equity'] {
  const { statements: s, previous, opening_statements: first } = input;
  const start = previous ?? first;
  if (!start)
    return { opening: null, adjustments: 0, contributions: 0, withdrawals: 0 };
  const opening = start.equity.total - (previous ? 0 : first!.figures.result);
  const contributions = Math.max(0, paidIn(s) - paidIn(start));
  return {
    opening,
    adjustments: 0,
    contributions,
    withdrawals: opening + s.figures.result + contributions - s.equity.total,
  };
}

const LIMITED = 'limited_partner';

/** Development of the capital, B.14.3.2.12 and B.19: per owner and kind of
 * account. The result no one booked yet is split by the agreed shares. */
function ownerCapital(
  input: FormReportInput,
  report: FormReport,
  reserve: { accounts: AccountShare[]; opening: number },
) {
  const { owners, movements, statements, opening } = input;
  const { result, carry } = statements.figures;
  const partners = hasPartners(input.traits);
  const fullCents = (value: number) => Math.round(value / 100) * 100 || 0;
  const weights = shareWeights(owners);
  const split = (amount: number, bearLoss: boolean) => {
    if (!owners.length || !amount) return owners.map(() => 0);
    const own = weights.map((w, i) =>
      bearLoss && amount < 0 && !owners[i].loss_participation ? 0 : w,
    );
    return splitByWeights(
      fullCents(amount),
      own.some((w) => w > 0) ? own : weights,
    ).map((p) => p.amount);
  };
  const add = (
    owner: number | null,
    kind: CapitalEntry['account_kind'],
    movement: CapitalMovement,
    amount: number,
    accounts: AccountShare[] = [],
  ) => {
    if (amount !== 0)
      report.capital.push({
        owner,
        account_kind: kind,
        movement,
        amount,
        accounts,
      });
  };
  const share = (m: AccountMovement, amount: number): AccountShare[] => [
    { number: m.number, name: m.name, amount: -amount },
  ];
  const booked = (o: ClosingOwner, equity: boolean) =>
    movements
      .filter((m) => m.owner === o.id && m.equity === equity)
      .reduce((sum, m) => sum + m.result, 0);
  // Results of earlier years that nobody has booked stay with the owners.
  const early = split(carry, true);
  const rest = split(
    result - owners.reduce((s, o) => s + booked(o, true) + booked(o, false), 0),
    true,
  );
  const reserveBefore = split(reserve.opening, false);
  const reserveChange = split(
    -reserve.accounts.reduce((sum, a) => sum + a.amount, 0) - reserve.opening,
    false,
  );
  owners.forEach((o, i) => {
    const number = partners ? o.number : null;
    const limited = o.role === LIMITED;
    const main: CapitalEntry['account_kind'] = partners
      ? limited
        ? 'KK'
        : 'VK'
      : null;
    const fixed = partnerAccounts(o).fixed?.number;
    const lost = partnerAccounts(o).loss?.number;
    for (const m of movements.filter((x) => x.owner === o.id && x.equity)) {
      const kind = !partners
        ? null
        : m.number === lost
          ? 'VVK'
          : m.number === fixed && !limited
            ? 'FK'
            : main;
      const entry = (movement: CapitalMovement, amount: number) =>
        add(number, kind, movement, amount, share(m, amount));
      entry('opening', m.opening);
      if (opening) continue;
      entry('contribution', m.contributions + m.remuneration);
      entry('withdrawal', -m.withdrawals);
      entry('transfer', m.transfers);
      // The generator adds the result of a sole proprietor itself.
      if (partners) entry('result_share', m.result);
    }
    // A partner without capital is named with zero.
    if (partners && !report.capital.some((c) => c.owner === number))
      report.capital.push({
        owner: number,
        account_kind: main,
        movement: 'opening',
        amount: 0,
        accounts: [],
      });
    add(number, main, 'opening', early[i]);
    if (opening) return;
    if (partners) {
      const owed = booked(o, false);
      add(number, main, 'result_share', rest[i] + owed);
      // Shares credited to an account that is a debt leave the capital.
      add(number, main, 'withdrawal', -owed);
      add(number, 'reserve', 'opening', reserveBefore[i]);
      if (reserveChange[i]) {
        add(number, 'reserve', 'transfer', reserveChange[i]);
        add(number, main, 'transfer', -reserveChange[i]);
      }
    }
  });
}

/** From the result to the taxable profit of the company, "fpl". */
function adjustments(input: FormReportInput): FormReport['tax_adjustments'] {
  const ids: Record<string, string> = {
    trade_tax: 'fpl.additions.tradeTaxEStG4_5b',
    limited: 'fpl.additions.nonDeductableExpEStG4_5EStG4_7',
    tax_penalty: 'fpl.additions.OtherEgAO160',
    donations: 'fpl.additions.OtherEgAO160',
    corporate_tax: 'fpl.additions.otherPersonalTax',
    solidarity: 'fpl.additions.otherPersonalTax',
    capital_yields_tax: 'fpl.additions.otherPersonalTax',
  };
  return input.taxes!.bridge.flatMap((s) =>
    ids[s.key] && s.amount ? [{ id: ids[s.key], amount: s.amount }] : [],
  );
}

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

/** The surname is the last word, with "von", "zu" or "de" in front of it. */
function personName(full: string) {
  const words = full.trim().split(/\s+/);
  const particle = words.findIndex((w, i) => i > 0 && /^\p{Ll}/u.test(w));
  const at = particle > 0 ? particle : words.length - 1;
  return {
    name: words.slice(at).join(' '),
    first_name: words.slice(0, at).join(' '),
  };
}

function reportOwners(input: FormReportInput): ReportOwner[] {
  const { owners, answers } = input;
  const status = ebilanzStatus(input.legal_form)?.legal_status ?? '';
  const weights = shareWeights(owners);
  const all = weights.reduce((a, b) => a + b, 0);
  const group = (o: ClosingOwner): OwnerGroup => {
    if (o.role === LIMITED) return 'limPartner';
    // B.14.3.1.22: the general partner of a KG, a partner of an OHG.
    if (['KG', 'GKG', 'AGKG'].includes(status)) return 'genPartnerFullyLiable';
    return ['OHG', 'GOHG', 'AGOHG'].includes(status)
      ? 'genPartnerPersLiableOHG'
      : 'genPartnerOther';
  };
  return owners.map((o, i) => {
    const id = textOf(answers, partnerQuestionKey('tax_id', o.id));
    const divisor = gcd(Math.round(weights[i]), Math.round(all)) || 1;
    return {
      number: o.number,
      ...(o.natural_person
        ? personName(o.name)
        : { name: o.name, first_name: '' }),
      tax_number: /^\d{13}$/.test(id) ? id : '',
      personal_tax_id: /^\d{11}$/.test(id) ? id : '',
      economic_id: id.startsWith('DE') ? id : '',
      legal_status: o.natural_person ? 'NPP' : 'KOER',
      group: group(o),
      share: {
        numerator: Math.round(weights[i]) / divisor,
        denominator: Math.round(all) / divisor || 1,
      },
      special_balance_sheet: yesNo(answers, 'special_assets') === true,
      supplementary_balance_sheet:
        yesNo(answers, 'supplementary_balance') === true,
    };
  });
}
