import { type ReceiptContent, receiptLayout } from './receipt-content';
import {
  amountInWords,
  businessLimit,
  businessReceipts,
  freeReserve,
  limitState,
  noticeValidUntil,
  type ReserveYear,
  type Sphere,
  sphereTotals,
  type SphereFact,
  useOfFunds,
} from './rules';

const eur = (n: number) => Math.round(n * 100) * 100;
const fact = (
  sphere: Sphere | null,
  direction: SphereFact['direction'],
  amount: number,
): SphereFact => ({ sphere, direction, gross: eur(amount) });

function reserveYear(
  year: number,
  facts: SphereFact[],
  free = 0,
  shareholding = 0,
): ReserveYear {
  return {
    year,
    totals: sphereTotals(facts),
    free: eur(free),
    shareholding: eur(shareholding),
  };
}

describe('free reserve (§ 62 Abs. 1 Nr. 3 AO)', () => {
  it('follows the official example with shareholdings', () => {
    // AEAO zu § 62 Nr. 13, Beispiel, VZ 01 and 02.
    const [first, second] = freeReserve([
      reserveYear(
        2024,
        [
          fact('ideal', 'income', 10000),
          fact('assets', 'income', 12000),
          fact('assets', 'expense', 9000),
          fact('purpose', 'income', 2500),
          fact('business', 'income', 3000),
        ],
        0,
        3000,
      ),
      reserveYear(
        2025,
        [
          fact('ideal', 'income', 20000),
          fact('assets', 'income', 16000),
          fact('assets', 'expense', 10000),
          fact('purpose', 'income', 1000),
          fact('business', 'income', 5000),
        ],
        3150,
        1000,
      ),
    ]);
    expect(first.own).toBe(eur(2550));
    expect(first.maximum).toBe(0);
    expect(first.overhang_after).toBe(eur(450));
    expect(second.own).toBe(eur(4600));
    expect(second.overhang_before).toBe(eur(450));
    // 4,150 EUR potential, 1,000 of it used for shareholdings.
    expect(second.maximum).toBe(eur(3150));
    expect(second).toMatchObject({ available: 0, exceeded: 0 });
  });

  it('carries unused amounts for exactly two years', () => {
    const income = [fact('ideal', 'income', 300000)];
    // Own maximum 30,000 EUR a year; 5,000 left in the first year.
    const years = freeReserve([
      reserveYear(2023, income, 25000),
      reserveYear(2024, income, 33000),
      reserveYear(2025, income, 32000),
      reserveYear(2026, [], 0),
    ]);
    expect(years.map((y) => y.maximum)).toEqual([
      eur(30000),
      eur(35000),
      eur(32000),
      0,
    ]);
    expect(years.every((y) => y.exceeded === 0)).toBe(true);

    const expired = freeReserve([
      reserveYear(2023, income, 0),
      reserveYear(2024, [], 0),
      reserveYear(2025, [], 0),
      reserveYear(2026, [], 1),
    ]);
    expect(expired.map((y) => y.maximum)).toEqual([
      eur(30000),
      eur(30000),
      eur(30000),
      0,
    ]);
    expect(expired[3].exceeded).toBe(eur(1));
  });

  it('ignores losses and counts gross receipts only in the ideal sphere', () => {
    const [year] = freeReserve([
      reserveYear(2026, [
        fact('ideal', 'income', 1000),
        fact('ideal', 'expense', 900),
        fact('assets', 'expense', 500),
        fact('purpose', 'income', 100),
        fact('purpose', 'expense', 700),
        fact('business', 'income', 500),
        fact('business', 'expense', 300),
      ]),
    ]);
    expect(year.other_funds).toBe(eur(1200));
    expect(year.own).toBe(eur(120));
  });
});

describe('limit of the taxable business (§ 64 Abs. 3 AO)', () => {
  it('counts gross receipts, refunds included, and allows the exact amount', () => {
    const net = 42016.81;
    const vat = 7983.19;
    const totals = sphereTotals([
      fact('business', 'income', net + vat),
      fact('business', 'income', 119),
      fact('business', 'income', -119),
      fact('business', 'expense', 20000),
      fact('purpose', 'income', 40000),
      fact(null, 'income', 500),
    ]);
    const exact = limitState(totals.business.income, businessLimit(2026));
    expect(exact).toMatchObject({
      amount: eur(50000),
      remaining: 0,
      exceeded: false,
    });
    expect(
      limitState(totals.business.income + 100, businessLimit(2026)).exceeded,
    ).toBe(true);
    expect(
      limitState(totals.business.income, businessLimit(2025)),
    ).toMatchObject({ limit: eur(45000), exceeded: true });
    expect(totals.total.income).toBe(eur(90500));
    expect(totals.unassigned.income).toBe(eur(500));
  });
});

describe('receipts of the taxable business (AEAO zu § 64)', () => {
  it('leaves out refunds, grants and sold assets', () => {
    const income = (account: string, amount: number) => ({
      ...fact('business', 'income', amount),
      account,
    });
    expect(
      businessReceipts([
        income('4400', 49000),
        income('3820', 2000),
        income('4845', 3000),
        income('4975', 4000),
      ]),
    ).toBe(eur(49000));
  });
});

describe('use of funds (§ 55 Abs. 1 Nr. 5 AO)', () => {
  it('spends the oldest funds first and keeps early spending', () => {
    const year = (y: number, income: number, spent: number, reserved = 0) => ({
      year: y,
      totals: sphereTotals([
        fact('ideal', 'income', income),
        fact('purpose', 'expense', spent),
      ]),
      reserved: eur(reserved),
      released: 0,
    });
    const result = useOfFunds([
      year(2022, 120000, 50000, 10000),
      year(2023, 100000, 30000),
      year(2024, 90000, 20000),
      year(2025, 0, 300000),
      year(2026, 50000, 0),
    ]);
    expect(result[0]).toMatchObject({ open_total: eur(60000), exempt: false });
    expect(result.map((r) => r.exempt)).toEqual([
      false,
      false,
      false,
      true,
      true,
    ]);
    expect(result[2].open).toEqual([
      { year: 2022, amount: eur(10000), use_by: 2024, overdue: true },
      { year: 2023, amount: eur(100000), use_by: 2025, overdue: false },
      { year: 2024, amount: eur(90000), use_by: 2026, overdue: false },
    ]);
    expect(result[3]).toMatchObject({ open_total: 0, advance: eur(100000) });
    expect(result[4]).toMatchObject({ open_total: 0, advance: eur(50000) });
  });
});

describe('receipts', () => {
  it('ends the validity of a notice to the day (§ 63 Abs. 5 AO)', () => {
    expect(noticeValidUntil('exemption', '2021-12-24')).toBe('2026-12-24');
    expect(noticeValidUntil('determination', '2024-02-29')).toBe('2027-02-28');
  });
  it('writes amounts in words', () => {
    expect(amountInWords(eur(1322))).toBe(
      'eintausenddreihundertzweiundzwanzig Euro',
    );
    expect(amountInWords(eur(1))).toBe('ein Euro');
    expect(amountInWords(eur(101.05))).toBe('einhunderteins Euro und 05 Cent');
    expect(amountInWords(eur(21000))).toBe('einundzwanzigtausend Euro');
    expect(amountInWords(eur(1000016))).toBe('eine Million sechzehn Euro');
    expect(amountInWords(eur(0.5))).toBe('null Euro und 50 Cent');
  });
});

describe('samples of the BMF letter of 7 November 2013', () => {
  const content: ReceiptContent = {
    issuer_type: 'party',
    kind: 'money',
    collective: false,
    issuer: { name: 'A', street: '', zip: '', city: '' },
    donor: { name: 'B', address: 'C' },
    amount: eur(50),
    amount_words: 'fünfzig Euro',
    period_from: null,
    period_to: null,
    items: [
      {
        date: '2026-03-01',
        amount: eur(50),
        fee: true,
        waiver: false,
        endowment: true,
      },
    ],
    purpose: 'der Bildung',
    notice: null,
    no_excluded_fee: false,
    not_consumable: true,
    goods: null,
    records: { value_basis: '', waiver_basis: '' },
    place: 'Leipzig',
    issued_on: null,
  };
  const texts = (c: ReceiptContent) =>
    receiptLayout(c).blocks.map((b) => ('text' in b ? b.text : b.type));

  it('a party confirms its statutes only, samples 5, 6 and 15', () => {
    expect(texts(content)).toEqual([
      'field',
      'fields',
      'Es handelt sich um den Verzicht auf die Erstattung von Aufwendungen',
      'Es wird bestätigt, dass diese Zuwendung ausschließlich für die satzungsgemäßen Zwecke verwendet wird.',
    ]);
    expect(receiptLayout(content)).toMatchObject({
      sample: 5,
      signature: '(Ort, Datum, Unterschrift(en) und Funktion(en))',
      notes: [expect.stringContaining('(§ 34g Satz 3, § 10b Abs. 4 EStG)')],
    });
    const all = receiptLayout({ ...content, collective: true });
    expect(all.sample).toBe(15);
    expect(all.annex?.rows[0][1]).toBe('Mitgliedsbeitrag');
  });

  it('a public foundation names its stock and the use, samples 9, 10 and 17', () => {
    const c: ReceiptContent = { ...content, issuer_type: 'public_foundation' };
    expect(receiptLayout(c).sample).toBe(9);
    expect(texts(c).slice(2)).toEqual([
      'Es wird bestätigt, dass die Zuwendung nur zur Förderung der Bildung verwendet wird.',
      'Es handelt sich um den Verzicht auf Erstattung von Aufwendungen',
      'Die Zuwendung erfolgte in das zu erhaltende Vermögen (Vermögensstock).',
      'Es handelt sich nicht um Zuwendungen in das verbrauchbare Vermögen einer Stiftung.',
      'Die Zuwendung wird',
      'von uns unmittelbar für den angegebenen Zweck verwendet.',
    ]);
    const all = receiptLayout({ ...c, collective: true });
    expect(all.sample).toBe(17);
    expect(all.annex?.rows[0][1]).toBe('ja');
  });
});
