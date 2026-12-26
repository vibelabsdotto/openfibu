import { euerForm, tenDayNotes } from './form';

const eur = (n: number) => n * 10000;
const acc = (account: string, amount: number) => ({
  account,
  name: account,
  amount: eur(amount),
});

describe('Anlage EÜR 2026', () => {
  it('puts accounts on official lines and keeps the rest open', () => {
    const form = euerForm({
      year: 2026,
      small_business: false,
      vat_office: { refunded: eur(50), paid: eur(300) },
      accounts: [
        acc('4400', 10000),
        acc('4720', -100),
        acc('vat-received', 1900),
        acc('3820', -250),
        acc('6310', -1000),
        acc('1406', -190),
        acc('6640', -70),
        acc('6644', -30),
        acc('4200', 500),
      ],
    })!;
    const line = (n: number) => form.lines.find((l) => l.line === n);
    expect(line(15)?.amount).toBe(eur(9900));
    expect(line(17)?.amount).toBe(eur(1900));
    expect(line(18)?.amount).toBe(eur(50));
    expect(line(59)?.amount).toBe(eur(300));
    expect(line(58)?.amount).toBe(eur(190));
    // § 4 Abs. 5 Nr. 2 EStG: the 30 per cent do not lower the profit.
    expect(line(64)).toMatchObject({
      amount: eur(70),
      not_deductible: eur(30),
    });
    expect(form.result).toBe(eur(11850 - 1560));
    expect(form.open.map((a) => a.account)).toEqual(['4200']);
    expect(form.notes).toEqual([]);
  });

  it('puts all receipts of a small business on line 12', () => {
    const form = euerForm({
      year: 2026,
      small_business: true,
      vat_office: { refunded: 0, paid: 0 },
      accounts: [acc('4185', 900), acc('4100', 100), acc('1406', -19)],
    })!;
    expect(form.lines.map((l) => [l.line, l.amount])).toEqual([
      [12, eur(1000)],
    ]);
    expect(form.open.map((a) => a.account)).toEqual(['1406']);
  });

  it('has no lines for a year without a checked form', () => {
    expect(
      euerForm({
        year: 2027,
        small_business: false,
        vat_office: { refunded: 0, paid: 0 },
        accounts: [],
      }),
    ).toBeNull();
  });

  it('notes VAT payments of the first ten days of both years', () => {
    const at = (date: string) => ({ id: date, date, amount: eur(-100) });
    expect(
      tenDayNotes(
        2026,
        ['2026-01-10', '2026-01-11', '2026-12-31', '2027-01-08'].map(at),
      ).map((n) => [n.date, n.belongs_to]),
    ).toEqual([
      ['2026-01-10', 2025],
      ['2027-01-08', 2026],
    ]);
  });
});
