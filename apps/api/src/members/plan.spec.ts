import {
  allocate,
  distribute,
  feeFor,
  monthsPart,
  settle,
  vatMonths,
} from './plan';

const eur = (n: number) => Math.round(n * 100) * 100;
const unit = (key: string, shares: number, units = 1) => ({
  key,
  partner_id: `p-${key}`,
  name: `Eigentümer ${key}`,
  unit_label: key,
  shares,
  units,
});
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

describe('WEG distribution', () => {
  it('always adds up to the amount, in whole cents', () => {
    expect(distribute(eur(100), [1, 1, 1])).toEqual([
      eur(33.34),
      eur(33.33),
      eur(33.33),
    ]);
    expect(distribute(-eur(0.05), [1, 1, 1])).toEqual([
      -eur(0.02),
      -eur(0.02),
      -eur(0.01),
    ]);
    // 1000ths with fractions, many owners, awkward amounts.
    const weights = Array.from({ length: 37 }, (_, i) => 3.1234 + (i % 7));
    for (const cents of [1, 7, 99, 12345, 9999999]) {
      const parts = distribute(cents * 100, weights);
      expect(sum(parts)).toBe(cents * 100);
      expect(parts.every((p) => p % 100 === 0 && p >= 0)).toBe(true);
    }
    expect(() => distribute(eur(1), [0, 0])).toThrow();
  });

  it('charges an owner with VAT net of input tax; the community stays even', () => {
    const units = [unit('Laden', 400), unit('W1', 350), unit('W2', 250)].map(
      (u) => (u.key === 'Laden' ? { ...u, vat_option: true as const } : u),
    );
    const positions = [
      {
        cost_type: 'Hausmeister',
        amount: eur(1190),
        input_tax: eur(190),
        distribution_key: 'shares' as const,
      },
      {
        cost_type: 'Versicherung',
        amount: eur(500),
        distribution_key: 'shares' as const,
      },
      {
        cost_type: 'Wasser',
        amount: eur(214),
        input_tax: eur(14),
        tax_rate: 7 as const,
        distribution_key: 'shares' as const,
      },
    ];
    const [shop, ...flats] = allocate(positions, eur(1000), units);
    // 40 %: (1000 + 500) x 0.4 = 600 with 19 %, 200 x 0.4 = 80 with 7 %.
    expect(shop.vat).toEqual([
      { rate: 19, net: eur(600), tax: eur(114) },
      { rate: 7, net: eur(80), tax: eur(5.6) },
    ]);
    expect(shop.cost_total).toBe(eur(799.6));
    expect(shop.total).toBe(eur(1199.6));
    expect(flats.every((f) => !('vat' in f))).toBe(true);
    // Receipts less VAT due plus input tax of the shop cover all costs.
    const input = sum(shop.costs.map((c) => c.input_tax ?? 0));
    expect(input).toBe(eur(81.6));
    expect(
      sum([shop, ...flats].map((a) => a.cost_total)) - eur(119.6) + input,
    ).toBe(eur(1190 + 500 + 214));
    // Twelve months add up; the statement shows the difference per rate.
    const months = Array.from({ length: 12 }, (_, i) =>
      vatMonths(shop.vat!, i + 1, i + 1),
    ).flat();
    expect(sum(months.map((v) => v.net + v.tax))).toBe(shop.cost_total);
    const [settled] = settle(
      [shop],
      new Map([
        [
          'Laden',
          {
            costs: eur(565),
            reserve: 0,
            paid: 0,
            vat: [
              { rate: 19 as const, net: eur(400), tax: eur(76) },
              { rate: 7 as const, net: eur(83.18), tax: eur(5.82) },
            ],
          },
        ],
      ]),
    );
    expect(settled.adjustment).toBe(eur(234.6));
    expect(settled.adjustment_vat).toEqual([
      { rate: 19, net: eur(200), tax: eur(38) },
      { rate: 7, net: -eur(3.18), tax: -eur(0.22) },
    ]);
  });

  it('settles a year: sum of the owners equals the total per cost type', () => {
    const units = [unit('W1', 333), unit('W2', 333), unit('W3', 334, 2)];
    const positions = [
      {
        cost_type: 'Versicherung',
        amount: eur(1000.01),
        distribution_key: 'shares' as const,
      },
      {
        cost_type: 'Kabel',
        amount: eur(100),
        distribution_key: 'units' as const,
      },
      {
        cost_type: 'Wasser',
        amount: eur(777.77),
        distribution_key: 'usage' as const,
        values: { W1: 12.5, W2: 0, W3: 31.7 },
      },
      {
        cost_type: 'Dach',
        amount: eur(5000),
        distribution_key: 'shares' as const,
        from_reserve: true,
      },
    ];
    const allocations = allocate(positions, eur(1200.5), units);
    for (const [i, position] of positions.slice(0, 3).entries())
      expect(sum(allocations.map((a) => a.costs[i].amount))).toBe(
        position.amount,
      );
    expect(allocations.every((a) => a.costs.length === 3)).toBe(true);
    expect(allocations[1].costs[2].amount).toBe(0);
    expect(sum(allocations.map((a) => a.reserve))).toBe(eur(1200.5));
    expect(sum(allocations.map((a) => a.cost_total))).toBe(eur(1877.78));

    const settled = settle(
      allocations,
      new Map([
        ['W1', { costs: eur(600), reserve: eur(400), paid: eur(900) }],
        ['W2', { costs: eur(100), reserve: eur(400), paid: eur(500) }],
        ['W3', { costs: eur(1300), reserve: eur(400.5), paid: eur(1700.5) }],
      ]),
    );
    // Costs minus resolved advances, no matter what was actually paid.
    expect(sum(settled.map((a) => a.adjustment))).toBe(
      eur(1877.78) - eur(2000),
    );
    expect(settled.map((a) => a.arrears)).toEqual([eur(100), 0, 0]);
  });

  it('splits a yearly advance into months without losing a cent', () => {
    const yearly = eur(1000.01);
    const months = Array.from({ length: 12 }, (_, i) =>
      monthsPart(yearly, i + 1, i + 1),
    );
    expect(sum(months)).toBe(yearly);
    expect(monthsPart(yearly, 1, 12)).toBe(yearly);
  });
});

describe('membership fee', () => {
  const member = {
    fee_amount: eur(10),
    fee_interval: 'monthly',
    joined_on: null as string | null,
    left_on: null as string | null,
  };
  it('counts the intervals of the membership', () => {
    const year = ['2026-01-01', '2026-12-31'] as const;
    expect(feeFor(member, ...year)).toBe(eur(120));
    expect(feeFor({ ...member, joined_on: '2026-11-15' }, ...year)).toBe(
      eur(20),
    );
    expect(feeFor({ ...member, left_on: '2026-01-31' }, ...year)).toBe(eur(10));
    expect(
      feeFor(
        { ...member, fee_interval: 'quarterly', joined_on: '2026-05-01' },
        ...year,
      ),
    ).toBe(eur(30));
    expect(
      feeFor(
        { ...member, fee_interval: 'yearly', joined_on: '2026-05-01' },
        ...year,
      ),
    ).toBe(eur(10));
    expect(feeFor({ ...member, left_on: '2025-12-31' }, ...year)).toBe(0);
  });
  it('charges a yearly fee once over twelve monthly runs', () => {
    const runs = (joined_on: string | null) =>
      Array.from({ length: 12 }, (_, i) => {
        const day = `2026-${String(i + 1).padStart(2, '0')}`;
        return feeFor(
          { ...member, fee_interval: 'yearly', joined_on },
          `${day}-01`,
          `${day}-28`,
        );
      });
    expect(sum(runs(null))).toBe(eur(10));
    expect(runs('2026-05-10').indexOf(eur(10))).toBe(4);
    expect(sum(runs('2026-05-10'))).toBe(eur(10));
  });
});
