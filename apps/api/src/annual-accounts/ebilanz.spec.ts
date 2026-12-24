import { toMinor } from '../money';
import { assetSchedule } from './asset-schedule';
import {
  annualEBilanz,
  encodeWindows1252,
  openingEBilanz,
  plainText,
  type EBilanzCompany,
  type EBilanzInput,
  type EBilanzPerson,
} from './ebilanz';
import { annualStatements, type AccountBalance } from './statements';

const eur = (value: number) => toMinor(value);
const account = (
  number: string,
  closing: number,
  opening = 0,
  name = `Konto ${number}`,
): AccountBalance => ({
  number,
  name,
  opening: eur(opening),
  closing: eur(closing),
});
const company: EBilanzCompany = {
  name: 'Muster UG (haftungsbeschränkt)',
  street: 'Hauptstraße',
  house_no: '1',
  zip_code: '12345',
  city: 'Musterstadt',
  country: 'Deutschland',
  tax_number: '9189081504711',
  tax_office_number: '9189',
  economic_id: '',
  business: 'Software',
};
const sender: EBilanzPerson = {
  name: 'Kim Beispiel',
  street: 'Hauptstraße',
  house_no: '1',
  zip_code: '12345',
  city: 'Musterstadt',
  country: 'Deutschland',
  phone: '0123 456',
  email: 'kim@example.com',
};
const base = (
  balances: AccountBalance[],
  more: Partial<EBilanzInput> = {},
): EBilanzInput => ({
  statements: annualStatements(balances),
  balances,
  period: { year: 2025, from: '2025-09-01', to: '2025-12-31', previous: null },
  company,
  sender,
  asset_schedule: [],
  previous_equity: eur(1000),
  contributions: 0,
  deviations: 0,
  mapping: {},
  corrected: false,
  ...more,
});
const lines = (text: string) => text.split('\r\n');

describe('E-Bilanz files', () => {
  // Founding year: capital 1,000, sales 10,000 + 1,900 VAT, office rent 4,000
  // + 760 input tax, everything paid. Result 6,000.
  const founding = [
    account('1800', 8140, 0, 'Bank – „Haupt“; 1'),
    account('1406', 760),
    account('2900', -1000),
    account('3806', -1900),
    account('4400', -10000),
    account('6310', 4000),
  ];

  it('writes account list and positions of a founding year', () => {
    const files = annualEBilanz(base(founding));
    expect(files.issues).toEqual([]);
    expect(lines(files.csv)).toEqual([
      '1406;760,00;"Konto 1406"',
      `1800;8140,00;"Bank - 'Haupt', 1"`,
      '2900;-1000,00;"Konto 2900"',
      '3806;-1900,00;"Konto 3806"',
      '4400;-10000,00;"Konto 4400"',
      '6310;4000,00;"Konto 6310"',
      '',
    ]);
    const ini = lines(files.ini);
    for (const line of [
      'balSheetClosingDate=2025-12-31',
      'fiscalYearBegin=2025-09-01',
      'fiscalPreviousYearEnd=nil',
      'incomeStatementendswithBalProfit=false',
      'reportElements=GuV,-GuVMicroBilG,B,-SGE,KS,-STU,-EB,-EV,-SGEP,-KKE,-BAL,-SGEB,BVV,-SA,-AV',
      'de-gaap-ci:bs.ass.currAss.cashEquiv.bank=1800',
      // VAT 1,900 less input tax 760 is one debt of 1,140.
      'de-gaap-ci:bs.eqLiab.liab.other.theroffTax.vat=1406,3806',
      'de-gaap-ci:bs.eqLiab.equity.netIncome=0',
      'de-gaap-ci:BVV.profitLoss.assetsCurrentYear="[7000,00]"',
      'de-gaap-ci:BVV.profitLoss.assetsPreviousYear.assets="[1000,00]"',
    ])
      expect(ini).toContain(line);
    expect(files.ini).not.toMatch(/pin=|legalStatus=/);
    const vat = files.positions.find((p) => p.id.endsWith('theroffTax.vat'));
    expect(vat?.amount).toBe(eur(1140));
  });

  it('shows the balance profit after an addition to the reserve', () => {
    const files = annualEBilanz(
      base([
        ...founding,
        account('2930', -1500),
        account('7765', 1500, 0, 'Einstellungen gesetzliche Rücklage'),
      ]),
    );
    expect(files.issues).toEqual([]);
    const ini = lines(files.ini);
    for (const line of [
      'incomeStatementendswithBalProfit=true',
      'de-gaap-ci:bs.eqLiab.equity.revenueRes.legal=2930',
      'de-gaap-ci:bs.eqLiab.equity.profitLoss=0,7765',
      'de-gaap-ci:incomeUse.gainLoss.netIncome=0',
      'de-gaap-ci:incomeUse.gainLoss.additionRevenReserves.legalRes=7765',
    ])
      expect(ini).toContain(line);
    expect(ini.find((l) => l.startsWith('reportElements'))).toContain(',EV,');
    expect(files.ini).not.toContain('equity.netIncome=0');
  });

  it('carries results of earlier years forward on the carry account', () => {
    // Loss of 2,000 in the first year (capital 1,000: equity -1,000), profit
    // of 500 in the second. Equity -500 stands on the asset side.
    const files = annualEBilanz(
      base(
        [
          account('1800', 500, 0),
          account('3510', -1000, -1000),
          account('2900', -1000, -1000),
          account('6300', 2000, 2000),
          account('4400', -500),
        ],
        {
          period: {
            year: 2026,
            from: '2026-01-01',
            to: '2026-12-31',
            previous: { from: '2025-09-01', to: '2025-12-31' },
          },
          previous_equity: eur(-1000),
        },
      ),
    );
    expect(files.issues).toEqual([]);
    expect(lines(files.csv)).toContain(
      '2978;2000,00;"Verlustvortrag vor Verwendung"',
    );
    expect(files.csv).not.toContain('6300;');
    const ini = lines(files.ini);
    expect(ini).toContain('de-gaap-ci:bs.eqLiab.equity.retainedEarnings=2978');
    expect(ini).toContain(
      'de-gaap-ci:bs.ass.deficitNotCoveredByCapital="[500,00]"',
    );
    expect(ini).toContain(
      'de-gaap-ci:bs.eqLiab.equity.deficitNotCoveredByCapital="[500,00]"',
    );
  });

  it('lists the asset schedule per position', () => {
    // 1,200 bought in October 2025, 36 months: 3 months = 100.
    const schedule = assetSchedule(
      [
        {
          account: '650',
          cost: eur(1200),
          acquired_at: '2025-10-05',
          disposed_at: null,
          depreciation_year: eur(100),
          depreciation_total: eur(100),
        },
      ],
      { from: '2025-09-01', to: '2025-12-31' },
      new Map([['650', 'Büroeinrichtung']]),
    );
    expect(schedule.total).toMatchObject({
      additions: eur(1200),
      depreciation_year: eur(100),
      book_value_end: eur(1100),
    });
    const files = annualEBilanz(
      base(
        [
          account('650', 1100),
          account('1800', -200),
          account('2900', -1000),
          account('6220', 100),
        ],
        { asset_schedule: schedule.rows },
      ),
    );
    expect(files.issues).toEqual([]);
    const ini = lines(files.ini);
    expect(ini).toContain('de-gaap-ci:bs.eqLiab.liab.bank.other=1800');
    expect(ini).toContain(
      'de-gaap-ci:bs.ass.fixAss.tan.otherEquipm.office!de-gaap-ci:gross.addition="[1200,00]"',
    );
  });

  it('removes a sold asset from cost and depreciation', () => {
    const { rows } = assetSchedule(
      [
        {
          account: '520',
          cost: eur(6000),
          acquired_at: '2024-01-10',
          disposed_at: '2026-06-30',
          depreciation_year: eur(500),
          depreciation_total: eur(2500),
        },
      ],
      { from: '2026-01-01', to: '2026-12-31' },
      new Map(),
    );
    expect(rows[0]).toMatchObject({
      cost_start: eur(6000),
      disposals: eur(6000),
      cost_end: 0,
      depreciation_start: eur(2000),
      depreciation_disposals: eur(2500),
      depreciation_end: 0,
      book_value_start: eur(4000),
      book_value_end: 0,
    });
  });

  it('stops at accounts without a position and missing facts', () => {
    const files = annualEBilanz(
      base(
        [
          account('1800', 900),
          account('2900', -1000),
          account('6605', 60),
          account('6845', 40),
        ],
        {
          sender: null,
          company: { ...company, tax_number: '', zip_code: '' },
          deviations: null,
          previous_equity: null,
        },
      ),
    );
    expect(files.issues.map((i) => i.code)).toEqual(
      expect.arrayContaining([
        'company_address',
        'tax_number_13',
        'sender',
        'deviations_unknown',
        'opening_equity',
        'account_without_position',
        'account_decision',
      ]),
    );
  });

  it('writes the opening balance sheet as a report of its own', () => {
    const files = openingEBilanz({
      date: '2025-09-01',
      year: 2025,
      balances: [
        { number: '1298', name: 'Einlagen', balance: eur(1000) },
        { number: '2900', name: 'Stammkapital', balance: eur(-1000) },
      ],
      company: { ...company, tax_number: '' },
      sender,
      mapping: {},
    });
    expect(files.issues).toEqual([]);
    const ini = lines(files.ini);
    expect(ini).toContain('statementType=EB');
    expect(ini).toContain('reportType=S');
    expect(ini).toContain(
      'de-gaap-ci:bs.ass.currAss.receiv.other.unpaidCapital=1298',
    );
  });

  it('keeps umlauts and drops characters the program rejects', () => {
    expect(plainText('Miete „Büro“ – 5 €\n')).toBe("Miete 'Büro' - 5 EUR");
    expect([...encodeWindows1252('ü')]).toEqual([0xfc]);
  });
});
