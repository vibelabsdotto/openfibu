import positions from './taxonomy-6.9.positions.json';
import { lineTarget, narrowest } from './skr04';

/** SKR04 accounts to positions of the official taxonomy 6.9 (2025-04-01).
 * The JSON file next to this one lists the positions that take an amount for a
 * corporation with the total cost method: no totals, no "davon" positions, no
 * positions that are closed to a tax balance sheet or to other legal forms.
 * The deficit on the asset side is a total without parts for a corporation, so
 * it takes the amount itself. */
export const TAXONOMY_VERSION = '6.9';
export const TAXONOMY_MAPPING_VERSION = 'skr04-2026-taxonomy-6.9-v1';
/** Fiscal years for which 6.9 is accepted for real transmissions. */
export const TAXONOMY_YEARS: readonly number[] = [2025, 2026];

export interface TaxonomyPosition {
  id: string;
  label: string;
  /** Side on which the position is positive. */
  balance: 'debit' | 'credit';
}

export const POSITIONS: ReadonlyMap<string, TaxonomyPosition> = new Map(
  (positions as Array<[string, string, 'debit' | 'credit']>).map(
    ([id, label, balance]) => [id, { id, label, balance }],
  ),
);

const A = 'bs.ass.';
const L = 'bs.eqLiab.';
const OP = 'is.netIncome.regular.operatingTC.';
const FIN = 'is.netIncome.regular.fin.';
const TAX = 'is.netIncome.tax.';
const USE = 'incomeUse.gainLoss.';

const BGA = `${A}fixAss.tan.otherEquipm.`;
const RECEIV = `${A}currAss.receiv.`;
const BANK = `${A}currAss.cashEquiv.bank`;
const RES = `${L}equity.revenueRes.`;
const CARRY = `${L}equity.retainedEarnings`;
const DEBT = `${L}liab.`;
const SALES = `${OP}grossTradingProfit.totalOutput.netSales.grossSales.`;
const SALES_LESS = `${OP}grossTradingProfit.totalOutput.netSales.reductionsFromGrossSales.`;
const INCOME = `${OP}otherOpRevenue.`;
const GOODS = `${OP}grossTradingProfit.materialServices.material.purchased.`;
const STAFF = `${OP}staff.`;
const DEPR = `${OP}deprAmort.fixAss.`;
const COST = `${OP}otherCost.`;

export const VAT_POSITIONS = {
  debit: `${RECEIV}other.vat`,
  credit: `${DEBT}other.theroffTax.vat`,
} as const;
export const EQUITY_POSITIONS = {
  carry_forward: CARRY,
  net_income: `${L}equity.netIncome`,
  balance_profit: `${L}equity.profitLoss`,
  uncalled: `${L}equity.subscribed.unpaidCap`,
  deficit_assets: `${A}deficitNotCoveredByCapital`,
  deficit_equity: `${L}equity.deficitNotCoveredByCapital`,
  use_net_income: `${USE}netIncome`,
  use_profit_brought_forward: `${USE}retainedEarningsPrevYear`,
  use_loss_brought_forward: `${USE}accumLossPrevYear`,
} as const;

type MappingRule = [
  from: number,
  to: number,
  position: string,
  /** Position for a balance on the other side. */
  opposite?: string,
];

const one = (
  number: number,
  position: string,
  opposite?: string,
): MappingRule => [number, number, position, opposite];

const OTHER_RECEIV = `${RECEIV}other.other`;
const OTHER_DEBT = `${DEBT}other.other`;
const BANK_DEBT = `${DEBT}bank.other`;
const PARTNER_RECEIV = `${RECEIV}shareholders.gmbh`;
const PARTNER_DEBT = `${DEBT}shareholders.gmbh`;

const RULES: MappingRule[] = [
  one(135, `${A}fixAss.intan.concessionBrands.software`),
  one(272, `${BGA}misc`),
  one(280, `${BGA}office`),
  one(416, `${A}fixAss.fin.particip.other`),
  one(470, `${A}fixAss.tan.machinery.installations`),
  one(500, `${BGA}misc`),
  one(520, `${BGA}passengerCars`),
  one(560, `${BGA}otherTransportMeans`),
  one(650, `${BGA}office`),
  one(670, `${BGA}gwg`),
  one(675, `${BGA}gwgsammelposten`),
  one(690, `${BGA}otherbga`),

  one(1200, `${RECEIV}trade.other`, OTHER_DEBT),
  one(1215, `${RECEIV}trade.other`),
  one(1298, `${RECEIV}other.unpaidCapital`),
  one(1300, OTHER_RECEIV, OTHER_DEBT),
  one(1307, PARTNER_RECEIV, PARTNER_DEBT),
  one(1350, OTHER_RECEIV, OTHER_DEBT),
  one(1435, `${RECEIV}other.tradeTaxOverpayment`, OTHER_DEBT),
  one(1450, `${RECEIV}other.corpTaxOverpayment`, OTHER_DEBT),
  [1600, 1629, `${A}currAss.cashEquiv.cash`],
  [1700, 1889, BANK, BANK_DEBT],
  one(1790, `${A}currAss.cashEquiv.centralBank`, BANK_DEBT),
  one(1895, BANK_DEBT, BANK),
  one(1900, `${A}prepaidExp.other`),
  one(1940, `${A}prepaidExp.loadRedempt`),

  one(2900, `${L}equity.subscribed.corp`),
  one(2910, EQUITY_POSITIONS.uncalled),
  one(2920, `${L}equity.capRes`),
  one(2928, `${L}equity.capRes`),
  one(2930, `${RES}legal`),
  one(2950, `${RES}statutory`),
  one(2960, `${RES}other`),
  one(2970, CARRY),
  one(2978, CARRY),

  one(3020, `${L}accruals.tax.other`),
  one(3030, `${L}accruals.tax.gewst`),
  one(3035, `${L}accruals.tax.gewst`),
  one(3040, `${L}accruals.tax.kst`),
  one(3070, `${L}accruals.other.other`),
  one(3095, `${L}accruals.other.uncertainLiab.other`),
  one(3096, `${L}accruals.other.businessRecordsRetension`),
  [3150, 3209, BANK_DEBT, BANK],
  one(3260, `${DEBT}advPaym`),
  one(3272, `${DEBT}advPaym`),
  one(3300, `${DEBT}trade.genOther`, OTHER_RECEIV),
  one(3340, `${DEBT}trade.shareholders`, PARTNER_RECEIV),
  one(3500, OTHER_DEBT, OTHER_RECEIV),
  one(3510, PARTNER_DEBT, PARTNER_RECEIV),
  one(3519, PARTNER_DEBT, PARTNER_RECEIV),
  one(3640, PARTNER_DEBT, PARTNER_RECEIV),
  one(
    3700,
    `${DEBT}other.theroffTax.operatingTaxes`,
    `${RECEIV}other.otherTaxRec`,
  ),
  one(3720, `${DEBT}other.employees`, `${RECEIV}other.employees`),
  one(3725, `${DEBT}other.employees`, `${RECEIV}other.employees`),
  one(3730, `${DEBT}other.theroffTax.otherTaxes`, `${RECEIV}other.otherTaxRec`),
  one(3740, `${DEBT}other.thereoffSocSec`, `${RECEIV}other.socInsur`),
  one(3760, `${DEBT}other.theroffTax.otherTaxes`, `${RECEIV}other.otherTaxRec`),
  one(3790, `${DEBT}other.employees`, `${RECEIV}other.employees`),
  // Tax that is not yet due is a debt of its own, never netted.
  one(3811, VAT_POSITIONS.credit),
  one(3816, VAT_POSITIONS.credit),
  one(3900, `${L}defIncome`),

  one(4100, `${SALES}taxExemptUStG4_8.other`),
  one(4120, `${SALES}taxExemptUStG4_1a`),
  one(4185, `${SALES}taxExemptUStG19_1`),
  one(4200, `${SALES}unknownVAT`),
  one(4300, `${SALES}reducedRateVAT`),
  one(4336, `${SALES}untaxable`),
  one(4400, `${SALES}generalRateVAT`),
  one(4570, `${SALES}generalRateVAT`),
  one(4639, `${INCOME}ownConsumption.otherWithdrawals`),
  one(4640, `${INCOME}ownConsumption.otherWithdrawals`),
  one(4645, `${INCOME}ownConsumption.otherWithdrawals`),
  one(4720, `${SALES_LESS}generalRateVAT`),
  one(4736, `${SALES_LESS}generalRateVAT`),
  one(4830, `${INCOME}miscellaneous`),
  one(4836, `${INCOME}miscellaneous`),
  one(4840, `${INCOME}currGains`),
  one(4845, `${INCOME}disposFixAss.sale.tan.other`),
  one(4849, `${INCOME}disposFixAss.sale.tan.other`),
  one(4855, `${INCOME}disposFixAss.bookValue.tan.other`),
  one(4930, `${INCOME}releaseProv`),
  one(4960, `${INCOME}miscellaneous`),
  one(4970, `${INCOME}insuranceRefunds`),
  one(4975, `${INCOME}subsidies.other`),

  one(5200, `${GOODS}unknownVAT`),
  one(5300, `${GOODS}reducedRateVAT`),
  one(5400, `${GOODS}generalRateVAT`),
  one(5730, `${GOODS}misc`),
  one(5800, `${GOODS}unknownVAT`),
  one(5900, `${OP}grossTradingProfit.materialServices.services.unknownVAT`),
  one(6020, `${STAFF}salaries.misc`),
  // Wages, short-term staff, mini jobs.
  one(6010, `${STAFF}salaries.misc`),
  one(6030, `${STAFF}salaries.misc`),
  one(6035, `${STAFF}salaries.minijobs`),
  one(6024, `${STAFF}salaries.managerPartner`),
  one(6027, `${STAFF}salaries.misc`),
  one(6100, `${STAFF}social.other`),
  one(6110, `${STAFF}social.socExp.other`),
  one(6120, `${STAFF}social.socExp.other`),
  one(6130, `${STAFF}social.welfare`),
  one(6200, `${DEPR}otherIntan`),
  one(6220, `${DEPR}tan.other`),
  one(6222, `${DEPR}tan.other`),
  one(6225, `${DEPR}tan.otherMisc`),
  one(6226, `${DEPR}otherIntan`),
  one(6260, `${DEPR}tan.lowValueAs`),
  one(6264, `${DEPR}tan.lowValueAsCollItem`),

  one(6300, `${COST}miscellaneous`),
  one(6310, `${COST}leaseFix.other`),
  one(6315, `${COST}leaseFix.other`),
  one(6325, `${COST}energyCost`),
  one(6330, `${COST}otherOrdinary`),
  one(6335, `${COST}fixingLandBuildings`),
  one(6450, `${COST}fixingLandBuildings`),
  one(6345, `${COST}otherOrdinary`),
  one(6400, `${COST}insurance`),
  one(6420, `${COST}insurance`),
  one(6430, `${COST}insurance`),
  one(6495, `${COST}fixing`),
  one(6460, `${COST}fixing`),
  one(6470, `${COST}fixing`),
  one(6500, `${COST}vehicles`),
  one(6520, `${COST}vehicles`),
  one(6530, `${COST}vehicles`),
  one(6540, `${COST}vehicles`),
  one(6570, `${COST}vehicles`),
  one(6600, `${COST}marketing`),
  one(6605, `${COST}marketing`),
  one(6610, `${COST}limitedDeductible.gifts.deductible`),
  one(6620, `${COST}limitedDeductible.gifts.nondeductible`),
  one(6630, `${COST}marketing`),
  one(6640, `${COST}limitedDeductible.entertainment.deductible`),
  one(6641, `${COST}limitedDeductible.other.miscellaneous.deductible`),
  one(6643, `${COST}otherOrdinary`),
  one(6644, `${COST}limitedDeductible.entertainment.nonDeductible`),
  // Travel cost of employees and freight.
  [6650, 6664, `${COST}employee`],
  one(6710, `${COST}freight`),
  one(6740, `${COST}freight`),
  one(6770, `${COST}fees`),
  one(6673, `${COST}employee`),
  [6800, 6810, `${COST}communication`],
  one(6815, `${COST}otherOrdinary`),
  one(6820, `${COST}otherOrdinary`),
  one(6821, `${COST}training`),
  one(6825, `${COST}legalConsulting`),
  one(6827, `${COST}legalConsulting`),
  one(6830, `${COST}legalConsulting`),
  one(6835, `${COST}leaseMoveable.other`),
  one(6850, `${COST}otherOrdinary`),
  one(6855, `${COST}otherOrdinary`),
  one(6859, `${COST}otherOrdinary`),
  one(6860, `${COST}otherTaxes.nonDeductibleInputVAT`),
  one(6880, `${COST}currLoss`),
  one(6885, `${COST}disposFixAss.sale.tan.other`),
  one(6895, `${COST}disposFixAss.bookValue.tan.other`),
  one(6930, `${COST}regAllowance`),
  one(6960, `${COST}otherOrdinary`),

  one(7000, `${FIN}netParticipation.earnings.other`),
  one(7100, `${FIN}netInterest.income.other`),
  one(7210, `${FIN}netParticipation.amortFinanc.secCurrAss.other`),
  one(7300, `${FIN}netInterest.expenses.other`),
  // Late filing and dunning fees of the tax office.
  one(
    7302,
    `${FIN}netInterest.expenses.regularInterest.relatedPayments.nondeduct`,
  ),
  one(
    7303,
    `${FIN}netInterest.expenses.regularInterest.relatedPayments.deduct`,
  ),
  one(
    7304,
    `${FIN}netInterest.expenses.regularInterest.relatedPayments.nondeduct`,
  ),
  one(7310, `${FIN}netInterest.expenses.regularInterest.other`),
  one(7316, `${FIN}netInterest.expenses.regularInterest.PartnersLoans.misc`),
  one(7320, `${FIN}netInterest.expenses.regularInterest.other`),
  one(7350, `${FIN}netInterest.expenses.other`),
  one(7355, `${FIN}netInterest.expenses.loanFees`),
  one(7600, `${TAX}kst`),
  one(7603, `${TAX}prevPeriodPaid.kst`),
  one(7604, `${TAX}prevPeriodReceived.kst`),
  one(7607, `${TAX}prevPeriodReceived.soli`),
  one(7608, `${TAX}soli.other`),
  one(7609, `${TAX}prevPeriodPaid.soli`),
  one(7610, `${TAX}gewst`),
  one(7630, `${TAX}kest.other`),
  one(7633, `${TAX}soli.misc`),
  one(7640, `${TAX}prevPeriodPaid.gewst`),
  one(7642, `${TAX}prevPeriodReceived.gewst`),
  one(7680, 'is.netIncome.otherTaxes.other'),
  one(7685, 'is.netIncome.otherTaxes.other'),

  one(7700, CARRY),
  one(7720, CARRY),
  one(7730, `${USE}releaseCapReserves`),
  one(7735, `${USE}releaseRevenReserves.legalRes`),
  one(7745, `${USE}releaseRevenReserves.statRes`),
  one(7750, `${USE}releaseOtherRes`),
  one(7765, `${USE}additionRevenReserves.legalRes`),
  one(7775, `${USE}additionRevenReserves.statRes`),
  one(7780, `${USE}additionOtherRes`),
  one(7790, `${USE}dividensPlanned`),

  [10000, 69999, `${RECEIV}trade.other`, OTHER_DEBT],
  [70000, 98999, `${DEBT}trade.genOther`, OTHER_RECEIV],
];

export type PositionReason =
  /** Must be zero at the balance sheet date or not used by a corporation. */
  | 'must_be_zero'
  /** The name in this system and in the SKR04 differ; the booking decides. */
  | 'decision_needed'
  /** The taxonomy has no position for it, or it is not mapped yet. */
  | 'no_position';

export type AccountPosition =
  | { kind: 'position'; position: string; opposite?: string }
  /** All VAT accounts together, by the side of their total. */
  | { kind: 'vat' }
  | { kind: 'none'; reason: PositionReason };

const DECISION_ACCOUNTS: Readonly<
  Record<string, Record<'deductible' | 'not_deductible', string>>
> = {
  '6845': {
    deductible: `${COST}otherOrdinary`,
    not_deductible: `${COST}limitedDeductible.other.miscellaneous.nonDeductible`,
  },
};

export interface MappingOptions {
  /** Answers for accounts whose meaning only the booking shows. */
  decisions?: Readonly<Record<string, 'deductible' | 'not_deductible'>>;
  /** Positions chosen by the user for accounts that had no rule. */
  overrides?: Readonly<Record<string, string>>;
}

export function accountPosition(
  number: string,
  options: MappingOptions = {},
): AccountPosition {
  const target = lineTarget(number);
  if (target?.kind === 'must_be_zero')
    return { kind: 'none', reason: 'must_be_zero' };
  if (target?.kind === 'vat') return { kind: 'vat' };
  const decision = DECISION_ACCOUNTS[number];
  if (decision) {
    const answer = options.decisions?.[number];
    return answer
      ? { kind: 'position', position: decision[answer] }
      : { kind: 'none', reason: 'decision_needed' };
  }
  // A saved choice stays when the account gets a rule later.
  const chosen = options.overrides?.[number];
  if (chosen && POSITIONS.has(chosen))
    return { kind: 'position', position: chosen };
  const rule = narrowest(RULES, number);
  if (rule)
    return {
      kind: 'position',
      position: rule[2],
      ...(rule[3] ? { opposite: rule[3] } : {}),
    };
  return { kind: 'none', reason: 'no_position' };
}

/** Every position used by a rule, for the check against the official list. */
export const mappedPositions = (): string[] => [
  ...new Set([
    ...RULES.flatMap((r) => (r[3] ? [r[2], r[3]] : [r[2]])),
    ...Object.values(DECISION_ACCOUNTS).flatMap((d) => Object.values(d)),
    ...Object.values(VAT_POSITIONS),
    ...Object.values(EQUITY_POSITIONS),
  ]),
];

/** Beginning of the taxonomy path that belongs to each statutory line. */
export const LINE_PREFIXES: Readonly<Record<string, readonly string[]>> = {
  'a.A.I.1': [`${A}fixAss.intan.selfmade`],
  'a.A.I.2': [`${A}fixAss.intan.concessionBrands`],
  'a.A.I.3': [`${A}fixAss.intan.goodwill`],
  'a.A.I.4': [`${A}fixAss.intan.advPaym`],
  'a.A.II.1': [`${A}fixAss.tan.landBuildings`],
  'a.A.II.2': [`${A}fixAss.tan.machinery`],
  'a.A.II.3': [`${A}fixAss.tan.otherEquipm`, `${A}fixAss.tan.other`],
  'a.A.II.4': [`${A}fixAss.tan.inConstrAdvPaym`],
  'a.A.III.1': [`${A}fixAss.fin.sharesInAffil`],
  'a.A.III.2': [`${A}fixAss.fin.loansToAffil`],
  'a.A.III.3': [`${A}fixAss.fin.particip`],
  'a.A.III.4': [`${A}fixAss.fin.loansToParticip`],
  'a.A.III.5': [`${A}fixAss.fin.securities`],
  'a.A.III.6': [
    `${A}fixAss.fin.otherLoans`,
    `${A}fixAss.fin.loansToSharehold`,
    `${A}fixAss.fin.otherFinAss`,
  ],
  'a.B.I.1': [`${A}currAss.inventory.material`],
  'a.B.I.2': [`${A}currAss.inventory.inProgress`],
  'a.B.I.3': [`${A}currAss.inventory.finishedAndMerch`],
  'a.B.I.4': [`${A}currAss.inventory.advPaymPaid`],
  'a.B.II.1': [`${RECEIV}trade`],
  'a.B.II.2': [`${RECEIV}affil`],
  'a.B.II.3': [`${RECEIV}particip`],
  'a.B.II.capital': [`${RECEIV}other.unpaidCapital`],
  'a.B.II.4': [`${RECEIV}other`, `${RECEIV}shareholders`],
  'a.B.III.1': [`${A}currAss.securities.affil`],
  'a.B.III.2': [`${A}currAss.securities.other`],
  'a.B.IV': [`${A}currAss.cashEquiv`],
  'a.C': [`${A}prepaidExp`],
  'a.D': [`${A}defTax`],
  'l.A.I': [`${L}equity.subscribed`],
  'l.A.II': [`${L}equity.capRes`],
  'l.A.III.1': [`${RES}legal`],
  'l.A.III.2': [`${RES}sharesParentComp`],
  'l.A.III.3': [`${RES}statutory`],
  'l.A.III.4': [`${RES}other`],
  'l.B.1': [`${L}accruals.pensions`],
  'l.B.2': [`${L}accruals.tax`],
  'l.B.3': [`${L}accruals.other`],
  'l.C.1': [`${DEBT}securities`],
  'l.C.2': [`${DEBT}bank`],
  'l.C.3': [`${DEBT}advPaym`],
  'l.C.4': [`${DEBT}trade`],
  'l.C.5': [`${DEBT}notes`],
  'l.C.6': [`${DEBT}assocComp`],
  'l.C.7': [`${DEBT}particip`],
  'l.C.8': [`${DEBT}other`, `${DEBT}shareholders`],
  'l.D': [`${L}defIncome`],
  'l.E': [`${L}defTax`],
  '1': [`${OP}grossTradingProfit.totalOutput.netSales`],
  '2': [`${OP}grossTradingProfit.totalOutput.inventoryChange`],
  '3': [`${OP}grossTradingProfit.totalOutput.ownWork`],
  '4': [`${OP}otherOpRevenue`],
  '5a': [`${OP}grossTradingProfit.materialServices.material`],
  '5b': [`${OP}grossTradingProfit.materialServices.services`],
  '6a': [`${OP}staff.salaries`],
  '6b': [`${OP}staff.social`],
  '7a': [`${OP}deprAmort.fixAss`],
  '7b': [`${OP}deprAmort`],
  '8': [`${OP}otherCost`],
  '9': [`${FIN}netParticipation.earnings`],
  '10': [`${FIN}netParticipation.earningSecurities`],
  '11': [`${FIN}netInterest.income`],
  '12': [`${FIN}netParticipation.amortFinanc`],
  '13': [`${FIN}netInterest.expenses`],
  '14': ['is.netIncome.tax'],
  '16': ['is.netIncome.otherTaxes'],
};

/** Is the position part of the statutory line the account is shown in? */
export const belongsToLine = (position: string, line: string): boolean =>
  (LINE_PREFIXES[line] ?? []).some(
    (prefix) => position === prefix || position.startsWith(`${prefix}.`),
  );

export type OverrideProblem = 'unknown_position' | 'other_line' | 'not_needed';

/** Check of a position chosen by hand: it must exist in the official list and
 * lie in the statutory line the account is shown in. */
export function overrideProblem(
  number: string,
  position: string,
): OverrideProblem | null {
  if (!POSITIONS.has(position)) return 'unknown_position';
  const current = accountPosition(number);
  if (current.kind !== 'none' || current.reason !== 'no_position')
    return 'not_needed';
  const target = lineTarget(number);
  if (target?.kind === 'appropriation')
    return position.startsWith(USE) ? null : 'other_line';
  if (target?.kind === 'carry_forward')
    return position === CARRY ? null : 'other_line';
  if (target?.kind !== 'balance' && target?.kind !== 'income')
    return 'other_line';
  return belongsToLine(position, target.line) ? null : 'other_line';
}

/** Position of the balance sheet that can differ between the commercial and
 * the tax balance sheet. The equity follows from the others. */
export const canBeAdjusted = (id: string): boolean =>
  POSITIONS.has(id) &&
  id.startsWith('bs.') &&
  !id.startsWith('bs.eqLiab.equity');

/** Every position a person may choose for an account without one. */
export const positionOptions = (
  number: string,
): Array<{ position: string; label: string }> =>
  [...POSITIONS.values()]
    .filter((p) => overrideProblem(number, p.id) === null)
    .map((p) => ({ position: p.id, label: p.label }));

/** Words that stand in almost every label. */
const COMMON = /^(sonsti|andere|übrige|zuorde|aufwen|erträg|nicht)/;
const words = (text: string): string[] =>
  (text.toLowerCase().match(/[a-zäöüß]{4,}|\d{2,}[a-z]?/g) ?? [])
    .map((w) => w.slice(0, 6))
    .filter((w) => !COMMON.test(w));

/** The few positions that probably fit: those of the neighbouring accounts,
 * those that share words with the account name, then the general one of the
 * line. Only a suggestion, a person decides. */
export function positionSuggestions(
  number: string,
  name: string,
  options: ReadonlyArray<{ position: string; label: string }>,
): Array<{ position: string; label: string }> {
  const n = Number(number);
  const named = new Set(words(name));
  const near = new Map<string, number>();
  for (const [from, to, position] of RULES) {
    const distance = Math.max(from - n, n - to, 0);
    if (distance < 10)
      near.set(position, Math.min(near.get(position) ?? 10, distance));
  }
  // Labels begin with the line of the statement, which says nothing here.
  const short = (label: string) =>
    label.includes(', ') ? label.slice(label.indexOf(', ') + 2) : label;
  const depth = (position: string) => position.split('.').length;
  const top = Math.min(...options.map((o) => depth(o.position)));
  return options
    .map((option) => {
      const label = short(option.label);
      const hits = new Set(words(label).filter((w) => named.has(w))).size;
      const distance = near.get(option.position);
      const general = /\.(other|otherOrdinary|miscellaneous)$/.test(
        option.position,
      );
      const score =
        hits * 4 +
        (distance === undefined ? 0 : 3 - distance / 10) +
        (general && depth(option.position) === top ? 1 : 0);
      return { position: option.position, label, score };
    })
    .filter((o) => o.score > 0)
    .sort((a, b) => b.score - a.score || a.label.length - b.label.length)
    .slice(0, 5)
    .map(({ position, label }) => ({ position, label }));
}
