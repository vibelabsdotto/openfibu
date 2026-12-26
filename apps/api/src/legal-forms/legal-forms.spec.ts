import { classifyAccount } from '../common/account-class';
import { partnerAccounts, requiredAccounts } from './accounts';
import { LEGAL_FORMS } from './catalogue';
import {
  defaultVatPeriod,
  fiscalYearAt,
  fiscalYearRange,
  fiscalYears,
  profileIssues,
  profitMethodRule,
  suggestLegalForm,
  taxProperties,
  vatPeriodIn,
} from './profile';

/** Official list of legal forms (GewAn, Bavarian tax administration, 2026). */
const OFFICIAL_KEYS =
  '111100 111211 111212 111221 111230 112100 112211 112212 112221 112222 112230 112310 112500 113000 121000 123000 138100 191000 192000 211000 213000 221100 221200 222110 222200 223100 223211 223212 223221 223222 230000 251000 252000 268100 294000 295000 340000 350000 360000 411000 412000 491000 492000 540000'.split(
    ' ',
  );

const state = (
  valid_from: string,
  fiscal_year_start_month = 1,
  founded_on: string | null = null,
) => ({ valid_from, fiscal_year_start_month, founded_on });

describe('legal form catalogue', () => {
  it('assigns every official key to exactly one form', () => {
    const assigned = LEGAL_FORMS.flatMap((f) => f.official_keys).sort();
    expect(assigned).toEqual([...OFFICIAL_KEYS].sort());
  });

  it('is complete and consistent per form', () => {
    expect(new Set(LEGAL_FORMS.map((f) => f.key)).size).toBe(
      LEGAL_FORMS.length,
    );
    for (const form of LEGAL_FORMS) {
      expect(form.explanation.length).toBeGreaterThan(10);
      expect(form.letterhead.basis).not.toBe('');
      for (const activity of form.activities) {
        const rule = profitMethodRule(form, activity);
        expect(rule?.allowed).toContain(rule?.default);
        expect(rule?.basis).toMatch(/§/);
      }
      // Only corporations and associations of § 51 AO can be charitable.
      if (form.charitable_possible) expect(form.income_tax).toBe('corporate');
    }
  });
});

describe('fiscalYearRange', () => {
  it('uses the calendar year and a stub year at the founding', () => {
    const profile = state('2025-11-14', 1, '2025-11-14');
    expect(fiscalYearRange(profile, 2024)).toBeNull();
    expect(fiscalYearRange(profile, 2025)).toEqual({
      year: 2025,
      from: '2025-11-14',
      to: '2025-12-31',
      short: true,
    });
    expect(fiscalYearRange(profile, 2026)).toEqual({
      year: 2026,
      from: '2026-01-01',
      to: '2026-12-31',
      short: false,
    });
  });

  it('names a deviating year after the year in which it ends', () => {
    expect(fiscalYearRange(state('2020-01-01', 7), 2026)).toEqual({
      year: 2026,
      from: '2025-07-01',
      to: '2026-06-30',
      short: false,
    });
    expect(fiscalYearAt(state('2020-01-01', 7), '2026-07-01')?.year).toBe(2027);
  });

  it('keeps a full first year when founded on its first day', () => {
    expect(
      fiscalYearRange(state('2026-01-01', 1, '2026-01-01'), 2026)?.short,
    ).toBe(false);
  });

  it('inserts a stub year when the start month changes', () => {
    const toJuly = [state('2020-01-01', 1), state('2026-07-01', 7)];
    expect(fiscalYears(toJuly, 2026)).toEqual([
      { year: 2026, from: '2026-01-01', to: '2026-06-30', short: true },
    ]);
    expect(fiscalYearRange(toJuly, 2027)?.from).toBe('2026-07-01');
    const toJanuary = [state('2020-01-01', 7), state('2027-01-01', 1)];
    expect(fiscalYears(toJanuary, 2026)).toEqual([
      {
        year: 2026,
        from: '2025-07-01',
        to: '2026-06-30',
        short: false,
        part: 0,
      },
      {
        year: 2026,
        from: '2026-07-01',
        to: '2026-12-31',
        short: true,
        part: 1,
      },
    ]);
  });

  it('covers a leap year without a gap', () => {
    expect(fiscalYearRange(state('2020-01-01', 3), 2028)?.to).toBe(
      '2028-02-29',
    );
  });
});

describe('tax properties', () => {
  it('derives trade tax from form, activity and option', () => {
    expect(
      taxProperties({ legal_form: 'gbr', activity: 'freelance' })?.trade_tax,
    ).toBe('no');
    expect(
      taxProperties({ legal_form: 'gbr', activity: 'commercial' }),
    ).toMatchObject({ trade_tax: 'yes', trade_tax_allowance: 24_500 });
    // § 1a KStG, § 2 Abs. 8 GewStG
    expect(
      taxProperties({
        legal_form: 'ohg',
        activity: 'commercial',
        corporate_tax_option: true,
      }),
    ).toMatchObject({
      income_tax: 'corporate',
      trade_tax: 'yes',
      trade_tax_allowance: 0,
    });
    // § 11 Abs. 1 Satz 3 Nr. 2 with § 3 Nr. 6 GewStG
    expect(
      taxProperties({
        legal_form: 'gmbh',
        activity: 'commercial',
        charitable: true,
      })?.trade_tax_allowance,
    ).toBe(5_000);
  });
});

describe('defaultVatPeriod', () => {
  it('asks founders monthly except in 2021 to 2026 (§ 18 Abs. 2 UStG)', () => {
    expect(defaultVatPeriod('2026-03-01', '2026-12-24')).toBe('quarterly');
    expect(defaultVatPeriod('2026-03-01', '2027-01-01')).toBe('monthly');
    expect(defaultVatPeriod('2026-03-01', '2028-01-01')).toBe('quarterly');
    expect(defaultVatPeriod(null, '2027-01-01')).toBe('quarterly');
    // A state of 2026 does not carry its quarterly period into 2027.
    const state = {
      valid_from: '2026-08-24',
      vat_period: 'quarterly' as const,
      founded_on: '2026-08-24',
    };
    expect(vatPeriodIn(state, '2026-12-31')).toBe('quarterly');
    expect(vatPeriodIn(state, '2027-01-01')).toBe('monthly');
    expect(
      vatPeriodIn({ ...state, valid_from: '2027-01-01' }, '2027-06-01'),
    ).toBe('quarterly');
    expect(vatPeriodIn({ ...state, vat_period: 'yearly' }, '2027-06-01')).toBe(
      'yearly',
    );
  });
});

describe('profileIssues', () => {
  const ug = {
    valid_from: '2026-01-01',
    legal_form: 'ug',
    activity: 'commercial' as const,
    profit_method: 'balance',
    founded_on: null,
    fiscal_year_start_month: 1,
    vat_status: 'regular',
    vat_method: 'soll',
    vat_period: 'quarterly',
    vat_extension: false,
    charitable: false,
    corporate_tax_option: false,
    in_formation: false,
    in_liquidation: false,
    register_type: 'HRB',
    share_capital: 24_999,
  };
  const codes = (change: Partial<typeof ug>) =>
    profileIssues({ ...ug, ...change }).map((i) => i.code);
  it('checks capital limits and profit method', () => {
    expect(codes({})).toEqual([]);
    expect(codes({ share_capital: 25_000 })).toEqual(['above_maximum']);
    expect(codes({ legal_form: 'gmbh' })).toEqual(['below_minimum']);
    expect(codes({ profit_method: 'euer' })).toEqual([
      'profit_method_not_allowed',
    ]);
  });
});

describe('accounts', () => {
  it('uses the partner digit and keeps every account in its class', () => {
    const full = partnerAccounts({
      role: 'general_partner',
      name: 'A',
      account_digit: 3,
      accounts: {},
    });
    expect(full.variable?.number).toBe('2013');
    expect(classifyAccount(full.variable?.number).gruppe).toBe('eigenkapital');
    expect(classifyAccount(full.loan?.number, true).gruppe).toBe(
      'fremdkapital',
    );
    const limited = partnerAccounts({
      role: 'limited_partner',
      name: 'B',
      account_digit: 1,
      accounts: { fixed: '2085' },
    });
    expect(limited.fixed?.number).toBe('2085');
    for (const purpose of ['loan', 'withdrawal', 'contribution'] as const)
      expect(classifyAccount(limited[purpose]?.number, true).gruppe).toBe(
        'fremdkapital',
      );
    expect(classifyAccount('2061').gruppe).toBe('eigenkapital');
  });

  it('never asks twice for an account', () => {
    for (const form of LEGAL_FORMS) {
      const numbers = requiredAccounts(form, [], { charitable: true }).map(
        (a) => a.number,
      );
      expect(new Set(numbers).size).toBe(numbers.length);
      expect(numbers.length).toBeGreaterThan(0);
    }
  });
});

describe('suggestLegalForm', () => {
  it.each([
    ['Muster UG (haftungsbeschränkt)', 'ug'],
    ['Muster UG', 'ug'],
    ['Muster GmbH', 'gmbh'],
    ['Muster GmbH & Co. KG', 'gmbh_co_kg'],
    ['Muster KG', 'kg'],
    ['Sportfreunde e.V.', 'ev'],
    ['Tischlerei Muster e. K.', 'registered_merchant'],
    ['Kanzlei PartG mbB', 'partg_mbb'],
  ])('%s → %s', (name, key) => {
    expect(suggestLegalForm(name, LEGAL_FORMS)?.legal_form).toBe(key);
  });
  it('recognises additions and leaves other names open', () => {
    expect(suggestLegalForm('Hilfe gGmbH i. G.', LEGAL_FORMS)).toEqual({
      legal_form: 'gmbh',
      charitable: true,
      in_formation: true,
      in_liquidation: false,
    });
    expect(suggestLegalForm('Max Muster Design', LEGAL_FORMS)).toBeNull();
  });
});
