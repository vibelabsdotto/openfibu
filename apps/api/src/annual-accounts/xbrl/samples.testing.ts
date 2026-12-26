import { toMinor } from '../../money';
import type { AccountShare } from '../statements';
import type {
  CapitalEntry,
  EBilanzReport,
  ReportAssetRow,
  ReportOwner,
  ReportPosition,
  TaxonomyVersion,
} from './report';

/** Invented companies, one per group of legal forms and special case. The
 * tests use them, and scripts/ebilanz-samples.ts writes their files for a
 * check with an independent XBRL validator. */

const eur = (value: number) => toMinor(value);
const BGA = 'bs.ass.fixAss.tan.otherEquipm';
const CURRENT = 'bs.ass.currAss';
const DEBT = 'bs.eqLiab.liab';
const EQUITY = 'bs.eqLiab.equity';
const OP = 'is.netIncome.regular.operatingTC';

/** One account per position; the side follows from the kind of position. */
const position = (
  id: string,
  number: string,
  name: string,
  euro: number,
  debit = /^bs\.ass|^is\.netIncome\.(tax|regular\.operatingTC\.(staff|deprAmort|otherCost))/.test(
    id,
  ),
): ReportPosition => ({
  id,
  amount: eur(euro),
  accounts: [{ number, name, amount: eur(debit ? euro : -euro) }],
});

/** Profit before taxes 40,000. Assets 78,000, debts 10,000. */
const business = (): ReportPosition[] => [
  position(`${BGA}.passengerCars`, '520', 'Pkw', 18_000),
  position(`${BGA}.office`, '650', 'Büroeinrichtung', 6_000.5),
  position(`${CURRENT}.cashEquiv.bank`, '1800', 'Bank', 41_499.5),
  position(`${CURRENT}.cashEquiv.cash`, '1600', 'Kasse', 250),
  position(`${CURRENT}.receiv.trade.other`, '1200', 'Forderungen', 11_900),
  position('bs.ass.prepaidExp.other', '1900', 'Rechnungsabgrenzung', 350),
  position(`${DEBT}.trade.genOther`, '3300', 'Verbindlichkeiten', 3_000),
  position(`${DEBT}.other.theroffTax.vat`, '3806', 'Umsatzsteuer', 5_000),
  position(
    'bs.eqLiab.accruals.other.other',
    '3070',
    'Sonstige Rückstellungen',
    2_000,
  ),
  position(
    `${OP}.grossTradingProfit.totalOutput.netSales.grossSales.generalRateVAT`,
    '4400',
    'Erlöse 19 % USt',
    120_000,
  ),
  position(`${OP}.staff.salaries.misc`, '6020', 'Gehälter', 45_000),
  position(
    `${OP}.staff.social.socExp.other`,
    '6110',
    'Soziale Aufwendungen',
    9_000,
  ),
  position(`${OP}.otherCost.leaseFix.other`, '6310', 'Miete', 12_000),
  position(`${OP}.deprAmort.fixAss.tan.other`, '6220', 'Abschreibungen', 7_500),
  position(
    `${OP}.deprAmort.fixAss.tan.lowValueAs`,
    '6260',
    'Sofortabschreibung',
    500,
  ),
  position(
    `${OP}.otherCost.legalConsulting`,
    '6825',
    'Rechts- und Beratungskosten <Müller & Söhne>',
    6_000,
  ),
];

const asset = (
  id: string,
  start: number,
  additions: number,
  before: number,
  year: number,
): ReportAssetRow => ({
  id,
  cost_start: eur(start),
  additions: eur(additions),
  disposals: 0,
  transfers: 0,
  depreciation_start: eur(before),
  depreciation_year: eur(year),
  depreciation_extraordinary: 0,
  depreciation_special: 0,
  depreciation_disposals: 0,
  depreciation_transfers: 0,
  write_ups: 0,
});
const assets = () => [
  asset(`${BGA}.passengerCars`, 30_000, 0, 6_000, 6_000),
  asset(`${BGA}.office`, 7_000.5, 2_000, 1_500, 1_500),
  // Written down to zero: the position must appear all the same.
  asset(`${BGA}.gwg`, 0, 500, 0, 500),
];

const base = (taxonomy: TaxonomyVersion): EBilanzReport => {
  const year = taxonomy === '6.9' ? 2026 : 2027;
  return {
    taxonomy,
    form_group: 'corporation',
    kind: 'annual',
    revision: 'first',
    standard: 'uniform',
    balance_profit: false,
    income_format: 'GKV',
    generated_on: `${year + 1}-05-31`,
    period: {
      from: `${year}-01-01`,
      to: `${year}-12-31`,
      previous: { from: `${year - 1}-01-01`, to: `${year - 1}-12-31` },
    },
    company: {
      name: 'Beispiel Software GmbH',
      legal_status: 'GMBH',
      street: 'Musterweg',
      house_no: '1a',
      zip_code: '50667',
      city: 'Köln',
      country: 'Deutschland',
      tax_number: '5215012345678',
      tax_office_number: '5215',
      personal_tax_id: '',
      economic_id: '',
      business: 'Entwicklung von Software',
      income: 'trade',
    },
    sender: null,
    owners: [],
    positions: business(),
    previous_positions: [],
    capital: [],
    asset_schedule: assets(),
    equity: {
      opening: eur(38_000),
      adjustments: 0,
      contributions: 0,
      withdrawals: eur(10_000),
    },
    tax_adjustments: [],
    transfers: [],
  };
};

/** Taxes 12,000, result 28,000, equity 56,000. */
function corporation(taxonomy: TaxonomyVersion): EBilanzReport {
  const r = base(taxonomy);
  r.positions.push(
    position('is.netIncome.tax.kst', '7600', 'Körperschaftsteuer', 6_000),
    position(
      'is.netIncome.tax.soli.other',
      '7608',
      'Solidaritätszuschlag',
      330,
    ),
    position('is.netIncome.tax.gewst', '7610', 'Gewerbesteuer', 5_670),
    position(
      'bs.eqLiab.accruals.tax.gewst',
      '3035',
      'Gewerbesteuerrückstellung',
      5_670,
    ),
    position(
      'bs.eqLiab.accruals.tax.kst',
      '3040',
      'Körperschaftsteuerrückstellung',
      6_330,
    ),
    position(`${EQUITY}.subscribed.corp`, '2900', 'Stammkapital', 25_000),
    position(`${EQUITY}.retainedEarnings`, '2970', 'Gewinnvortrag', 3_000),
    {
      id: `${EQUITY}.netIncome`,
      amount: eur(28_000),
      accounts: [{ number: '0', name: 'Jahresergebnis', amount: eur(-28_000) }],
    },
  );
  return r;
}

function withProfitUsed(r: EBilanzReport): EBilanzReport {
  const result: AccountShare = {
    number: '0',
    name: 'Jahresergebnis',
    amount: eur(-28_000),
  };
  const carry: AccountShare = {
    number: '2970',
    name: 'Gewinnvortrag',
    amount: eur(-3_000),
  };
  const reserve: AccountShare = {
    number: '7780',
    name: 'Einstellung in andere Rücklagen',
    amount: eur(6_000),
  };
  r.balance_profit = true;
  r.positions = [
    ...r.positions.filter(
      (p) =>
        ![`${EQUITY}.retainedEarnings`, `${EQUITY}.netIncome`].includes(p.id),
    ),
    position(
      `${EQUITY}.revenueRes.other`,
      '2960',
      'Andere Gewinnrücklagen',
      6_000,
    ),
    {
      id: `${EQUITY}.profitLoss`,
      amount: eur(25_000),
      accounts: [result, carry, reserve],
    },
    {
      id: 'incomeUse.gainLoss.netIncome',
      amount: eur(28_000),
      accounts: [result],
    },
    {
      id: 'incomeUse.gainLoss.retainedEarningsPrevYear',
      amount: eur(3_000),
      accounts: [carry],
    },
    {
      id: 'incomeUse.gainLoss.additionOtherRes',
      amount: eur(6_000),
      accounts: [reserve],
    },
  ];
  return r;
}

const amend = (r: EBilanzReport, id: string, euro: number) => {
  const p = r.positions.find((x) => x.id === id)!;
  const sign = Math.sign(p.accounts[0].amount) * Math.sign(p.amount);
  p.amount = eur(euro);
  p.accounts = [{ ...p.accounts[0], amount: sign * eur(euro) }];
};

/** Loss carried forward 60,000: deficit of 7,000. */
function overIndebted(r: EBilanzReport): EBilanzReport {
  amend(r, `${EQUITY}.retainedEarnings`, -60_000);
  r.positions.push(
    position(`${DEBT}.bank.other`, '3150', 'Bankdarlehen', 63_000),
    {
      id: 'bs.ass.deficitNotCoveredByCapital',
      amount: eur(7_000),
      accounts: [],
    },
    {
      id: `${EQUITY}.deficitNotCoveredByCapital`,
      amount: eur(7_000),
      accounts: [],
    },
  );
  r.equity = {
    opening: eur(-35_000),
    adjustments: 0,
    contributions: 0,
    withdrawals: 0,
  };
  return r;
}

/** Commercial balance sheet: a provision of 2,000 that is not allowed for tax
 * purposes, half of it from the year before, and a car worth 1,000 more. */
function commercial(r: EBilanzReport): EBilanzReport {
  r.standard = 'commercial';
  r.previous_positions = [
    { id: `${CURRENT}.cashEquiv.bank`, amount: eur(38_000) },
    { id: `${EQUITY}.subscribed.corp`, amount: eur(25_000) },
    { id: `${EQUITY}.retainedEarnings`, amount: eur(3_000) },
    { id: `${EQUITY}.netIncome`, amount: eur(10_000) },
    {
      id: `${OP}.grossTradingProfit.totalOutput.netSales.grossSales.generalRateVAT`,
      amount: eur(10_000),
    },
  ];
  r.transfers = [
    {
      id: 'bs.eqLiab.accruals.other.other',
      current: eur(-1_000),
      earlier: eur(-1_000),
    },
    { id: `${BGA}.passengerCars`, current: eur(1_000), earlier: 0 },
  ];
  return r;
}

const opening = (r: EBilanzReport): EBilanzReport => ({
  ...r,
  kind: 'opening',
  period: { from: r.period.from, to: r.period.from, previous: null },
  company: { ...r.company, tax_number: '' },
  positions: [
    position(`${CURRENT}.cashEquiv.bank`, '1800', 'Bank', 25_000),
    position(`${EQUITY}.subscribed.corp`, '2900', 'Stammkapital', 25_000),
  ],
  asset_schedule: [],
  equity: null,
});

const capital = (
  owner: number | null,
  account_kind: CapitalEntry['account_kind'],
  movement: CapitalEntry['movement'],
  number: string,
  name: string,
  euro: number,
): CapitalEntry => ({
  owner,
  account_kind,
  movement,
  amount: eur(euro),
  accounts: number ? [{ number, name, amount: eur(-euro) }] : [],
});

const tradeTax = (r: EBilanzReport) =>
  r.positions.push(
    position('is.netIncome.tax.gewst', '7610', 'Gewerbesteuer', 2_000),
    position(
      'bs.eqLiab.accruals.tax.gewst',
      '3035',
      'Gewerbesteuerrückstellung',
      2_000,
    ),
  );

/** Result 38,000, capital 66,000. */
function soleProprietor(taxonomy: TaxonomyVersion): EBilanzReport {
  const r = base(taxonomy);
  tradeTax(r);
  return {
    ...r,
    form_group: 'sole_proprietor',
    company: {
      ...r.company,
      name: 'Muster Softwareentwicklung e. K.',
      legal_status: 'EU',
      personal_tax_id: '86095742719',
    },
    equity: null,
    capital: [
      capital(null, null, 'opening', '2010', 'Variables Kapital', 50_000),
      capital(null, null, 'withdrawal', '2100', 'Privatentnahmen', -25_000),
      capital(null, null, 'contribution', '2180', 'Privateinlagen', 3_000),
    ],
    tax_adjustments: [
      { id: 'fpl.additions.tradeTaxEStG4_5b', amount: eur(2_000) },
      {
        id: 'fpl.additions.nonDeductableExpEStG4_5EStG4_7',
        amount: eur(123.45),
      },
      {
        id: 'fpl.deductions.InvestmentDeductionEStG7g.currYear',
        amount: eur(5_000),
      },
    ],
  };
}

const owner = (
  number: number,
  name: string,
  data: Partial<ReportOwner>,
): ReportOwner => ({
  number,
  name,
  first_name: '',
  tax_number: '',
  personal_tax_id: '',
  economic_id: '',
  legal_status: 'NPP',
  group: 'limPartner',
  share: null,
  special_balance_sheet: false,
  supplementary_balance_sheet: false,
  ...data,
});

/** GmbH & Co. KG with a limited partner whose capital is negative. */
function partnership(taxonomy: TaxonomyVersion): EBilanzReport {
  const r = base(taxonomy);
  tradeTax(r);
  return {
    ...r,
    form_group: 'partnership',
    company: {
      ...r.company,
      name: 'Beispiel Handel GmbH & Co. KG',
      legal_status: 'GKG',
    },
    equity: null,
    owners: [
      owner(1, 'Beispiel Verwaltungs GmbH', {
        tax_number: '5215012345686',
        legal_status: 'KOER',
        group: 'genPartnerFullyLiable',
        share: { numerator: 0, denominator: 1 },
      }),
      owner(2, 'Muster', {
        first_name: 'Alex',
        personal_tax_id: '86095742719',
        share: { numerator: 4, denominator: 5 },
        special_balance_sheet: true,
      }),
      owner(3, 'Probe', {
        first_name: 'Sascha',
        personal_tax_id: '65929970489',
        share: { numerator: 1, denominator: 5 },
      }),
    ],
    capital: [
      capital(1, 'FK', 'opening', '', '', 0),
      capital(2, 'KK', 'opening', '2050', 'Kommanditkapital A', 40_000),
      capital(2, 'VK', 'opening', '2060', 'Verrechnungskonto A', 20_000),
      capital(2, 'VK', 'withdrawal', '2500', 'Entnahmen A', -15_000),
      capital(2, 'VK', 'result_share', '', '', 30_400),
      capital(3, 'KK', 'opening', '2051', 'Kommanditkapital B', 10_000),
      capital(3, 'VK', 'opening', '2061', 'Verrechnungskonto B', -20_000),
      capital(3, 'VK', 'withdrawal', '2501', 'Entnahmen B', -10_000),
      capital(3, 'VK', 'contribution', '2581', 'Einlagen B', 3_000),
      capital(3, 'VK', 'result_share', '', '', 7_600),
    ],
    tax_adjustments: [
      { id: 'fpl.additions.tradeTaxEStG4_5b', amount: eur(2_000) },
    ],
  };
}

export const SAMPLES: Record<string, (t: TaxonomyVersion) => EBilanzReport> = {
  gmbh: corporation,
  'gmbh-korrektur': (t) => ({ ...corporation(t), revision: 'corrected' }),
  'gmbh-bilanzgewinn': (t) => withProfitUsed(corporation(t)),
  'gmbh-fehlbetrag': (t) => overIndebted(corporation(t)),
  'gmbh-handelsbilanz': (t) => commercial(corporation(t)),
  'gmbh-eroeffnung': (t) => opening(corporation(t)),
  'gmbh-liquidation-beginn': (t) => ({
    ...opening(corporation(t)),
    kind: 'liquidation_opening',
    company: corporation(t).company,
  }),
  'gmbh-liquidation-zwischen': (t) => ({
    ...corporation(t),
    kind: 'liquidation_interim',
  }),
  'gmbh-liquidation-ende': (t) => ({
    ...corporation(t),
    kind: 'liquidation_closing',
  }),
  einzelunternehmen: soleProprietor,
  'einzelunternehmen-negativ': (t) => {
    const r = soleProprietor(t);
    r.capital[0] = capital(null, null, 'opening', '2010', 'Kapital', -60_000);
    r.positions.push(
      position(`${DEBT}.bank.other`, '3150', 'Bankdarlehen', 110_000),
    );
    return r;
  },
  'einzelunternehmen-aufgabe': (t) => ({
    ...soleProprietor(t),
    kind: 'cessation',
  }),
  kg: partnership,
};
