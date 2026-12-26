import { yearLinks } from '../legal-forms/assessment';
import { toMinor } from '../money';
import {
  corporateTaxForm,
  registerForm,
  tradeTaxForm,
  vatForm,
  type FormInput,
  type FormSet,
  type VatYear,
} from './forms';
import type { Answers } from './questions';
import { annualStatements, type AccountBalance } from './statements';
import { corporateTaxes } from './taxes';
import { firstTraits } from './traits';

const eur = (value: number) => toMinor(value);
const account = (
  number: string,
  closing: number,
  opening = 0,
): AccountBalance => ({
  number,
  name: `Konto ${number}`,
  opening: eur(opening),
  closing: eur(closing),
});
const value = (form: FormSet, line: string, part?: string) =>
  form.sheets
    .filter((s) => !part || s.part === part)
    .flatMap((s) => s.lines)
    .find((l) => l.line === line)?.value;

const ANSWERS: Answers = {
  business: 'Entwicklung von Software',
  shareholders_changed: false,
  voting_rights_differ: false,
  shareholder_contracts: false,
  hidden_distributions: 0,
  relocation: false,
  tax_statement: false,
  cross_border_arrangement: false,
};
const company = {
  name: 'Muster UG (haftungsbeschränkt)',
  street: 'Testweg 1',
  zip: '10115',
  city: 'Berlin',
  registered_office: 'Berlin',
  register_court: 'Berlin (Charlottenburg)',
  register_number: 'HRB 1',
  legal_form: 'UG (haftungsbeschränkt)',
  tax_office: 'Berlin',
  municipality: 'Berlin',
};
const second = (answers: Answers): FormInput => {
  // Second year: revenue 5,000, costs 3,000, result 2,000. Loss of the first
  // year 1,200 is deducted in full, 800 are left: tax 120 and 6.60.
  const statements = annualStatements([
    account('1800', 1_800, -200),
    account('2900', -1_000, -1_000),
    account('6300', 4_200, 1_200),
    account('4400', -5_000),
  ]);
  return {
    period: {
      year: 2026,
      from: '2026-01-01',
      to: '2026-12-31',
      short: false,
      founding_year: false,
    },
    links: yearLinks(
      [
        {
          valid_from: '2025-07-01',
          founded_on: '2025-07-01',
          fiscal_year_start_month: 1,
        },
      ],
      { year: 2026, from: '2026-01-01', to: '2026-12-31', short: false },
    ),
    opening_equity: null,
    company,
    partners: [
      {
        name: 'Erika Muster',
        address: 'Testweg 1, 10115 Berlin',
        contribution: eur(1_000),
        share_percent: '100',
        joined_on: '2025-07-01',
      },
    ],
    statements,
    taxes: corporateTaxes({
      year: 2026,
      founding_year: false,
      statements,
      trade_tax_rate: 410,
      corporate_tax_allowance: 0,
      trade_tax_allowance: 0,
      corporate_loss_carryforward: eur(1_200),
      trade_loss_carryforward: eur(1_200),
      corporate_loss_carryback: null,
      hidden_distributions: 0,
      balance_adjustments: [],
      confirmed_donations: null,
      corporate_donation_carryforward: 0,
      trade_donation_carryforward: 0,
      creditable_capital_yields_tax: null,
      creditable_capital_yields_solidarity: null,
      ambiguous_accounts: {},
      electric_rent: null,
      own_property_tax: null,
    }),
    answers,
    traits: firstTraits(true),
    taxable: true,
    charity: null,
    partner_income: [],
  };
};
const LATER: Answers = {
  ...ANSWERS,
  corporate_loss_carryforward: 1_200,
  trade_loss_carryforward: 1_200,
  corporate_donation_carryforward: 0,
  trade_donation_carryforward: 0,
  contribution_account: 0,
  loss_lost: 0,
};

describe('forms of a corporation', () => {
  it('fills the corporate tax form of a year with a loss carried forward', () => {
    const form = corporateTaxForm(second(LATER));
    expect(form.issues).toEqual([]);
    expect(value(form, '11', 'Anlage GK')).toBe(eur(2_000));
    expect(value(form, '300')).toBe(eur(2_000));
    expect(value(form, '56')).toBe(eur(1_200));
    expect(value(form, '70')).toBe(eur(800));
    expect(value(form, '71')).toBe(eur(120));
    expect(value(form, '28')).toBe(0);
    expect(form.notes[0]).toContain('2025');
    expect(form.sheets.filter((s) => s.needed).map((s) => s.part)).toEqual([
      'KSt 1',
      'Anlage GK',
      'Anlage ZVE',
      'Anlage Verluste',
      'KSt 1 F',
    ]);
  });

  it('names every open fact instead of entering zero', () => {
    const { contribution_account, shareholder_contracts, ...rest } = LATER;
    void contribution_account;
    void shareholder_contracts;
    const form = corporateTaxForm(second(rest));
    expect(form.issues.map((i) => i.message)).toEqual([
      expect.stringContaining('Anlage WA, Zeile 15'),
      expect.stringContaining('KSt 1 F, Zeile 42, 43'),
      expect.stringContaining('KSt 1 F, Zeile 152'),
    ]);
    expect(value(form, '152')).toBeNull();
  });

  it('starts trade tax with the income, not with the result', () => {
    const form = tradeTaxForm(second(LATER));
    expect(form.issues).toEqual([]);
    expect(value(form, '39')).toBe(eur(2_000));
    // 800 x 3.5 % = 28; x 410 % = 114.80
    const check = form.sheets[1].lines;
    expect(check.find((l) => l.label === 'Gewerbesteuer')?.value).toBe(
      eur(114.8),
    );
  });

  it('stops when the trade tax has to be split between municipalities', () => {
    const form = tradeTaxForm(
      second({ ...LATER, relocation: true, relocation_detail: 'Potsdam' }),
    );
    expect(form.issues.map((i) => i.code)).toEqual(['allocation_unsupported']);
  });

  it('computes the VAT return on full euros and against the advances', () => {
    const vat: VatYear = {
      basis_19: eur(10_000.99),
      tax_19: eur(1_900.19),
      basis_7: 0,
      tax_7: 0,
      eu_b2b_services: eur(500.5),
      eu_services_basis: eur(100),
      eu_services_tax: eur(19),
      other_reverse_charge_basis: 0,
      other_reverse_charge_tax: 0,
      input_invoices: eur(400),
      input_reverse_charge: eur(19),
      advance: eur(1_450),
      advance_missing: [],
    };
    const period = second(LATER).period;
    const input = {
      period,
      method: 'soll' as const,
      status: 'regular' as const,
      vat,
      issues: [],
    };
    const form = vatForm(input);
    // 10,000 x 19 % = 1,900 + 19 - 400 - 19 = 1,500; less 1,450 = 50.
    expect(value(form, '24')).toBe(eur(10_000));
    expect(value(form, '80')).toBe(eur(500));
    expect(value(form, '124')).toBe(eur(1_500));
    expect(value(form, '126')).toBe(eur(50));
    expect(form.issues).toEqual([]);
    const open = vatForm({
      ...input,
      vat: { ...vat, advance: null, advance_missing: ['2026-Q4'] },
    });
    expect(open.issues).toHaveLength(2);
    expect(
      value(vatForm({ ...input, period: { ...period, year: 2025 } }), '118'),
    ).toBe(eur(1_500));
  });

  it('keeps the register form open until the balance sheet is adopted', () => {
    const { period, statements } = second(LATER);
    const input = {
      period,
      company,
      statements,
      previous: null,
      basis: '',
      appendix_ready: null,
      notes: ['Keine Haftungsverhältnisse.'],
      size_class: 'micro' as const,
      adopted_on: null,
      signed_on: '2027-03-01',
      signatories: ['Erika Muster'],
    };
    expect(registerForm(input).issues).toHaveLength(1);
    expect(registerForm({ ...input, adopted_on: '2027-03-02' }).issues).toEqual(
      [],
    );
    expect(
      registerForm({ ...input, adopted_on: '2027-03-02', size_class: 'small' })
        .issues[0].code,
    ).toBe('appendix_missing');
  });
});
