import { toMinor } from '../money';
import {
  propose,
  type AppropriationFacts,
  type AppropriationRequest,
  type PartnerFacts,
} from './compute';
import { splitByWeights } from './split';

const eur = toMinor;
const YEAR = { year: 2026, from: '2026-01-01', to: '2026-12-31', short: false };

const facts = (
  values: Partial<AppropriationFacts> & Pick<AppropriationFacts, 'capital'>,
): AppropriationFacts => ({
  reserve: 'none',
  charitable: false,
  fiscal_year: YEAR,
  result: 0,
  carry: 0,
  booked: new Map(),
  used_after_year_end: 0,
  balances: new Map(),
  share_capital: null,
  reserve_rate: null,
  reserve_minimum: null,
  reserve_cap_rate: null,
  partners: [],
  annual_open: true,
  ...values,
});
const request = (
  values: Partial<AppropriationRequest> = {},
): AppropriationRequest => ({
  reserves: [],
  advances: [],
  shares: [],
  general_partners_share: 0,
  distribution: 0,
  credit_to_shares: false,
  resolved_on: null,
  payout_on: null,
  ...values,
});
const partner = (
  id: string,
  role: PartnerFacts['role'],
  digit: number,
  values: Partial<PartnerFacts> = {},
): PartnerFacts => ({
  id,
  role,
  name: id,
  account_digit: digit,
  accounts: {},
  share_parts: null,
  contribution: 0,
  contribution_paid: null,
  loss_participation: true,
  natural_person: true,
  joined_on: null,
  left_on: null,
  ...values,
});
const entries = (p: ReturnType<typeof propose>) =>
  p.bookings.map(
    (b) => `${b.date} ${b.debit}/${b.credit} ${b.amount / 10_000}`,
  );
const codes = (p: ReturnType<typeof propose>) => p.blockers.map((b) => b.code);

describe('splitByWeights', () => {
  it('gives the open cents to the largest remainders', () => {
    expect(splitByWeights(eur(0.05), [1, 1, 1]).map((s) => s.amount)).toEqual([
      eur(0.02),
      eur(0.02),
      eur(0.01),
    ]);
    expect(splitByWeights(eur(-100), [1, 2]).map((s) => s.amount)).toEqual([
      eur(-33.33),
      eur(-66.67),
    ]);
  });
});

describe('appropriation of partnerships', () => {
  const three = ['Anna', 'Bert', 'Cem'].map((name, i) =>
    partner(name, 'general_partner', i, { share_parts: 1 }),
  );

  it('splits 100.00 by thirds and shows the rounding', () => {
    // 100 / 3 = 33.3333; one cent is left for the first partner.
    const p = propose(
      facts({ capital: 'partners', result: eur(100), partners: three }),
      request(),
    );
    expect(codes(p)).toEqual([]);
    expect(p.share_basis).toBe('agreed');
    expect(p.partners.map((l) => [l.share, l.exact, l.rounding])).toEqual([
      [eur(33.34), 333333, 67],
      [eur(33.33), 333333, -33],
      [eur(33.33), 333333, -33],
    ]);
    expect(entries(p)).toEqual([
      '2026-12-31 7800/2010 33.34',
      '2026-12-31 7800/2011 33.33',
      '2026-12-31 7800/2012 33.33',
    ]);
    expect(p.figures.carry_after).toBe(0);
  });

  it('takes the agreed remuneration off first', () => {
    // 1,000 - 400 for Anna = 600, 200 each: Anna 600, Bert and Cem 200.
    const p = propose(
      facts({ capital: 'partners', result: eur(1000), partners: three }),
      request({ advances: [{ partner_id: 'Anna', amount: eur(400) }] }),
    );
    expect(p.partners.map((l) => l.total)).toEqual([
      eur(600),
      eur(200),
      eur(200),
    ]);
  });

  it('lets a loss of the limited partner exceed the contribution', () => {
    // Loss 30,000, half each. Kim paid in 10,000: capital falls to -5,000.
    const kg = [
      partner('Vera', 'general_partner', 0, { share_parts: 50 }),
      partner('Kim', 'limited_partner', 0, {
        share_parts: 50,
        contribution: eur(10000),
      }),
    ];
    const loss = propose(
      facts({ capital: 'limited_partners', result: eur(-30000), partners: kg }),
      request(),
    );
    expect(entries(loss)).toEqual([
      '2026-12-31 2010/7800 15000',
      '2026-12-31 2060/7800 15000',
    ]);
    // Next year 40,000: 15,000 refill the loss, 5,000 become payable.
    const profit = propose(
      facts({
        capital: 'limited_partners',
        result: eur(40000),
        partners: kg,
        balances: new Map([['2060', eur(15000)]]),
      }),
      request(),
    );
    expect(entries(profit)).toEqual([
      '2026-12-31 7800/2010 20000',
      '2026-12-31 7800/2060 15000',
      '2026-12-31 7800/2500 5000',
    ]);
  });

  it('leaves the loss to those who bear it', () => {
    const p = propose(
      facts({
        capital: 'partners',
        result: eur(-90),
        partners: [three[0], { ...three[1], loss_participation: false }],
      }),
      request(),
    );
    expect(p.partners.map((l) => l.total)).toEqual([eur(-90), 0]);
  });

  it('refuses half-entered shares and agreed amounts that do not add up', () => {
    expect(
      codes(
        propose(
          facts({
            capital: 'partners',
            result: eur(100),
            partners: [three[0], { ...three[1], share_parts: null }],
          }),
          request(),
        ),
      ),
    ).toEqual(['shares_incomplete']);
    expect(
      codes(
        propose(
          facts({ capital: 'partners', result: eur(100), partners: three }),
          request({ shares: [{ partner_id: 'Anna', amount: eur(99) }] }),
        ),
      ),
    ).toEqual(['shares_do_not_match']);
  });
});

describe('appropriation of corporations', () => {
  it('UG: a quarter after the loss carried forward', () => {
    // (1,000 - 500) / 4 = 125, left 375.
    const p = propose(
      facts({
        capital: 'share_capital',
        reserve: 'ug',
        result: eur(1000),
        carry: eur(-500),
      }),
      request(),
    );
    expect(entries(p)).toEqual(['2026-12-31 7765/2930 125']);
    expect(p.figures.max_distribution).toBe(eur(375));
    expect(
      codes(
        propose(
          facts({
            capital: 'share_capital',
            reserve: 'ug',
            result: eur(1000),
          }),
          request({ reserves: [{ key: 'legal', add: eur(249.99) }] }),
        ),
      ),
    ).toEqual(['legal_reserve_too_low']);
  });

  it('UG: the reserve only covers a loss', () => {
    const base = facts({
      capital: 'share_capital',
      reserve: 'ug',
      result: eur(-300),
      carry: eur(100),
      balances: new Map([['2930', eur(-500)]]),
    });
    const release = (amount: number) =>
      propose(base, request({ reserves: [{ key: 'legal', release: amount }] }));
    // Loss 300, profit carried forward 100: 200 uncovered.
    expect(entries(release(eur(200)))).toEqual(['2026-12-31 2930/7735 200']);
    expect(codes(release(eur(200.01)))).toEqual(['legal_reserve_bound']);
  });

  it('AG: stops at ten percent of the share capital', () => {
    // Limit 5,000, reached 4,800. 5 percent of 100,000 = 5,000, missing 200.
    const p = propose(
      facts({
        capital: 'share_capital',
        reserve: 'aktg',
        share_capital: eur(50000),
        result: eur(100000),
        balances: new Map([
          ['2930', eur(-3800)],
          ['2920', eur(-1000)],
          ['2928', eur(-9000)],
        ]),
      }),
      request({
        // Half of 99,800 = 49,900.
        reserves: [{ key: 'board', add: eur(49900) }],
      }),
    );
    expect(p.warnings).toEqual([]);
    expect(entries(p)).toEqual([
      '2026-12-31 7765/2930 200',
      '2026-12-31 7780/2960 49900',
    ]);
    expect(p.figures.max_distribution).toBe(eur(49900));
  });

  it('eG: the statute sets rate and minimum', () => {
    const eg = facts({
      capital: 'cooperative',
      reserve: 'statute',
      result: eur(10000),
      reserve_rate: 20,
      reserve_minimum: eur(25000),
      balances: new Map([['2930', eur(-23500)]]),
    });
    // 20 percent = 2,000, but only 1,500 are missing.
    expect(entries(propose(eg, request()))).toEqual([
      '2026-12-31 7765/2930 1500',
    ]);
    expect(codes(propose({ ...eg, reserve_minimum: null }, request()))).toEqual(
      ['reserve_rule_required'],
    );
  });

  const gmbh = facts({
    capital: 'share_capital',
    result: eur(20000),
    carry: eur(1000),
    partners: [
      partner('Ada', 'shareholder', 0, { contribution: eur(12500) }),
      partner('Ben', 'shareholder', 0, { contribution: eur(12500) }),
    ],
  });

  it('GmbH: withholds 25 percent and 5.5 percent on top', () => {
    // 10,000.01 = 5,000.01 + 5,000.00. Tax 1,250.00 each (fraction dropped),
    // solidarity 68.75 each. Net 3,681.26 and 3,681.25.
    const p = propose(
      gmbh,
      request({
        distribution: eur(10000.01),
        resolved_on: '2027-04-10',
        payout_on: '2027-04-20',
      }),
    );
    expect(codes(p)).toEqual([]);
    expect(entries(p)).toEqual([
      '2027-04-10 2970/3519 3681.26',
      '2027-04-10 2970/3760 1318.75',
      '2027-04-10 2970/3519 3681.25',
      '2027-04-10 2970/3760 1318.75',
    ]);
    // 2,500 tax plus 137.50 solidarity.
    expect(p.distribution.remittance).toEqual({
      amount: eur(2637.5),
      due_on: '2027-04-20',
    });
    expect(p.figures.carry_after).toBe(eur(10999.99));
  });

  it('pays the holders of the shares on the day of the resolution', () => {
    const p = propose(
      facts({
        capital: 'share_capital',
        result: eur(1000),
        partners: [
          partner('Alt', 'shareholder', 0, {
            share_parts: 25_000,
            left_on: '2027-02-28',
          }),
          partner('Neu', 'shareholder', 1, {
            share_parts: 25_000,
            joined_on: '2027-03-01',
          }),
        ],
      }),
      request({ distribution: eur(1000), resolved_on: '2027-06-30' }),
    );
    expect(p.distribution.recipients.map((r) => [r.name, r.gross])).toEqual([
      ['Neu', eur(1000)],
    ]);
  });

  it('withholds church tax and lowers the capital gains tax with it', () => {
    const ask = (church_tax: AppropriationRequest['church_tax']) =>
      propose(
        gmbh,
        request({
          distribution: eur(10000),
          resolved_on: '2027-04-10',
          church_tax,
        }),
      );
    const [first, second] = ask([]).distribution.church_owners;
    const p = ask([
      { partner_id: first.partner_id, rate: 9, community: 'Bistum' },
      { partner_id: second.partner_id, rate: 0, community: '' },
    ]);
    expect(codes(p)).toEqual([]);
    expect(p.warnings.map((w) => w.code)).not.toContain('church_tax_open');
    // 5,000.00 / 4.09 = 1,222.4938; x 5.5 % = 67.23; x 9 % = 110.02.
    expect(p.distribution.recipients[0]).toMatchObject({
      gross: eur(5000),
      capital_gains_tax: eur(1222.49),
      solidarity: eur(67.23),
      church_tax: eur(110.02),
      net: eur(3600.26),
    });
    expect(p.distribution.church_communities).toEqual([
      { community: 'Bistum', amount: eur(110.02) },
    ]);
    expect(ask([]).warnings.map((w) => w.code)).toContain('church_tax_open');
    expect(
      codes(ask([{ partner_id: first.partner_id, rate: 8, community: '' }])),
    ).toEqual(['church_tax_community']);
  });

  it('GmbH: never pays out more than reserves and earlier payouts leave', () => {
    const p = propose(
      { ...gmbh, annual_open: false, used_after_year_end: eur(15000) },
      request({
        reserves: [{ key: 'other', add: eur(2000) }],
        distribution: eur(4000.01),
        resolved_on: '2027-06-01',
      }),
    );
    // 20,000 + 1,000 - 15,000 - 2,000 = 4,000.
    expect(p.figures.max_distribution).toBe(eur(4000));
    expect(codes(p)).toEqual(['distribution_too_high']);
  });

  it('keeps the profit of a charitable company inside', () => {
    const p = propose(
      { ...gmbh, charitable: true },
      request({ distribution: eur(1), resolved_on: '2027-04-10' }),
    );
    expect(codes(p)).toEqual(['distribution_charitable']);
  });

  it('KGaA: gives the general partners their share before the reserve', () => {
    const p = propose(
      facts({
        capital: 'share_capital_with_partners',
        reserve: 'aktg',
        share_capital: eur(50000),
        result: eur(50000),
        partners: [partner('Pia', 'general_partner', 0)],
      }),
      request({ general_partners_share: eur(10000) }),
    );
    // 5 percent of 40,000 = 2,000.
    expect(entries(p)).toEqual([
      '2026-12-31 7765/2930 2000',
      '2026-12-31 7800/2010 10000',
    ]);
    expect(p.figures.max_distribution).toBe(eur(38000));
  });
});

it('association: reserves come out of result and carry forward', () => {
  const verein = facts({
    capital: 'association',
    result: eur(1500),
    carry: eur(500),
  });
  const add = (amount: number) =>
    propose(verein, request({ reserves: [{ key: 'purpose', add: amount }] }));
  expect(entries(add(eur(2000)))).toEqual(['2026-12-31 7785/2035 2000']);
  expect(codes(add(eur(2000.01)))).toEqual(['reserve_too_high']);
});
