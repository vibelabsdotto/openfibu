import {
  formatDe,
  formatPlain,
  grossFromNet,
  MoneyParseError,
  moneyPair,
  multiply,
  roundMinor,
  taxFromGross,
  taxFromNet,
  toEur,
  toMinor,
} from './money';

describe('exact and bounded financial values', () => {
  it('preserves bigint minor units during formatting without a Number round-trip', () => {
    expect(formatPlain(9007199254740993n, 4)).toBe('900719925474.0993');
    expect(formatDe(9007199254740993n, 4)).toBe('900.719.925.474,0993');
    expect(toEur(18014398509482050n)).toBe('1801439850948.21');
  });

  it.each(['12.34,56', '1,234.56', '1..234,56', '1.234.5,67'])(
    'rejects malformed or unsupported mixed separators: %s',
    (input) => expect(() => toMinor(input)).toThrow(MoneyParseError),
  );

  it('accepts documented decimal formats and rounds half away from zero', () => {
    expect(toMinor('1.234,56')).toBe(12345600);
    expect(toMinor('1234.56')).toBe(12345600);
    expect(toMinor('1,23456')).toBe(12346);
    expect(toMinor('-0.00005')).toBe(-1);
    expect(multiply(10000, '0.00005')).toBe(1);
    expect(roundMinor(-150, 2)).toBe(-200);
  });

  it('bounds decimal precision before constructing arbitrary-size integers', () => {
    expect(() => toMinor(`0.${'0'.repeat(10000)}1`)).toThrow(MoneyParseError);
    expect(() => multiply(1, `0.${'0'.repeat(10000)}1`)).toThrow(
      MoneyParseError,
    );
    expect(() => formatPlain(1, 10000)).toThrow(MoneyParseError);
    expect(() => roundMinor(1, 1.5)).toThrow(MoneyParseError);
  });

  it('rejects unsafe or fractional minor-unit inputs instead of silently truncating', () => {
    expect(() => multiply(1.5, 2)).toThrow(MoneyParseError);
    expect(() => taxFromNet(1.5, 19)).toThrow(MoneyParseError);
    expect(() => taxFromGross(1.5, 19)).toThrow(MoneyParseError);
    expect(() => moneyPair(9007199254740993n)).toThrow(MoneyParseError);
    expect(() => grossFromNet(Number.MAX_SAFE_INTEGER, 19)).toThrow(
      MoneyParseError,
    );
  });

  it.each([NaN, Infinity, -19, 100.001])(
    'rejects invalid percentage %s',
    (rate) => {
      expect(() => taxFromNet(10000, rate)).toThrow(MoneyParseError);
      expect(() => taxFromGross(10000, rate)).toThrow(MoneyParseError);
    },
  );
});
