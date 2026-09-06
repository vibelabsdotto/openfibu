/**
 * Geld-Arithmetik (nach uBuchhaltung (MIT), money.py).
 * Alle Betraege als BIGINT Minor Units, SCALE=4 (1 Unit = 0,0001 EUR), ROUND_HALF_UP.
 * Absichtlich ohne Nest-Imports (reine Lib, unit-testbar).
 *
 * Port-Notizen (geprueft gegen money.py):
 * - to_minor: Decimal(str|float) quantize HALF_UP auf SCALE -> hier exakt mit
 *   BigInt-Bruchrechnung (beliebig viele Nachkommastellen, kein Abschneiden).
 * - multiply: Python multipliziert Decimal(minor) * Decimal(factor) in voller
 *   Praezision -> hier exakt als minor * zaehler/nenner (kein Runden des
 *   Faktors auf 4 Stellen).
 * - round_minor/tax_from_net/tax_from_gross/gross_from_net: identische Formeln.
 * - rateToPct: Zusatz-Helper (Original kennt nur Prozentzahlen); akzeptiert
 *   zusaetzlich Bruchform (0.19 -> 19), z. B. fuer tax_keys-Seed (fraktional).
 */
export const SCALE = 4;
export const FACTOR = 10 ** SCALE; // 10000

export class MoneyParseError extends Error {
  readonly status = 400;
  readonly code = 'bad_request';
  constructor(message = 'bad_request') {
    super(message);
    this.name = 'MoneyParseError';
  }
}

function minorInteger(value: number | bigint): bigint {
  if (typeof value === 'bigint') return value;
  if (!Number.isSafeInteger(value)) throw new MoneyParseError();
  return BigInt(value);
}

function safeNumber(value: bigint): number {
  const result = Number(value);
  if (!Number.isSafeInteger(result)) throw new MoneyParseError();
  return result;
}

function assertDecimalPlaces(dp: number): void {
  if (!Number.isInteger(dp) || dp < 0 || dp > 20) {
    throw new MoneyParseError();
  }
}

function taxRateHundredths(rate: number): bigint {
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
    throw new MoneyParseError();
  }
  return BigInt(Math.round(rate * 100));
}

function divHalfUp(a: bigint, b: bigint): bigint {
  // Ganzzahldivision, kaufmaennisch (half away from zero).
  if (b === 0n) throw new MoneyParseError();
  const q = a / b;
  const r = a % b;
  const absR = r < 0n ? -r : r;
  const absB = b < 0n ? -b : b;
  if (absR * 2n >= absB) {
    const sign = a * b < 0n ? -1n : 1n;
    return q + sign;
  }
  return q;
}

interface ParsedDecimal {
  intPart: bigint;
  fracNum: bigint;
  fracDen: bigint;
  sign: 1 | -1;
}

function parseDecimalString(s: string): ParsedDecimal {
  if (s.length > 128) throw new MoneyParseError();
  let t = s.trim();
  if (t === '') throw new MoneyParseError();
  if (t.includes(',') && t.includes('.')) {
    // Validate German grouping before normalization; never reinterpret malformed input.
    if (!/^[+-]?\d{1,3}(?:\.\d{3})+,\d+$/.test(t)) {
      throw new MoneyParseError();
    }
    t = t.replace(/\./g, '').replace(',', '.');
  } else if (t.includes(',')) {
    t = t.replace(',', '.');
  }
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(t)) throw new MoneyParseError();
  let sign: 1 | -1 = 1;
  if (t.startsWith('-')) {
    sign = -1;
    t = t.slice(1);
  } else if (t.startsWith('+')) {
    t = t.slice(1);
  }
  const dot = t.indexOf('.');
  const intStr = dot === -1 ? t : t.slice(0, dot);
  const fracStr = dot === -1 ? '' : t.slice(dot + 1);
  const intPart = BigInt(intStr === '' ? '0' : intStr);
  const fracDen = 10n ** BigInt(fracStr.length);
  const fracNum = fracStr === '' ? 0n : BigInt(fracStr);
  return { intPart, fracNum, fracDen, sign };
}

/** Euro-Wert (String/Number, deutsches Format ok) -> Minor Units, HALF_UP. */
export function toMinor(value: string | number): number {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new MoneyParseError();
    return toMinor(String(value));
  }
  if (typeof value !== 'string') throw new MoneyParseError();
  const { intPart, fracNum, fracDen, sign } = parseDecimalString(value);
  const numerator = (intPart * fracDen + fracNum) * BigInt(FACTOR);
  const minor = divHalfUp(numerator, fracDen);
  const signed = sign === -1 ? -minor : minor;
  const asNumber = Number(signed);
  if (!Number.isSafeInteger(asNumber)) throw new MoneyParseError();
  return asNumber;
}

/** Minor Units -> Euro-Zahl (exakt / FACTOR). Port von money.py:from_minor. */
export function fromMinor(minor: number | bigint): number {
  return Number(minor) / FACTOR;
}

/** Minor Units -> Euro-String mit 2 Dezimalen (Response-Form). */
export function toEur(minor: number | bigint): string {
  const m = minorInteger(minor);
  const neg = m < 0n;
  const abs = neg ? -m : m;
  let cents = abs / 100n;
  if (abs % 100n >= 50n) cents += 1n;
  const euros = cents / 100n;
  const rest = (cents % 100n).toString().padStart(2, '0');
  return `${neg ? '-' : ''}${euros.toString()}.${rest}`;
}

/** Maschinenformat mit '.' als Dezimaltrenner ('1234.56', fuer XML/CSV). */
export function formatPlain(minor: number | bigint, dp = 2): string {
  return toFixedHalfUp(minorInteger(minor), dp);
}

/** Deutsches Anzeigeformat mit Tausenderpunkt und Dezimalkomma ('1.234,56'). */
export function formatDe(minor: number | bigint, dp = 2): string {
  const plain = toFixedHalfUp(minorInteger(minor), dp);
  const neg = plain.startsWith('-');
  const body = neg ? plain.slice(1) : plain;
  const [intPart, fracPart = ''] = body.split('.');
  const groups: string[] = [];
  let rest = intPart;
  while (rest.length > 3) {
    groups.unshift(rest.slice(-3));
    rest = rest.slice(0, -3);
  }
  groups.unshift(rest);
  const grouped = groups.join('.');
  if (dp === 0) return `${neg ? '-' : ''}${grouped}`;
  return `${neg ? '-' : ''}${grouped},${fracPart}`;
}

function toFixedHalfUp(m: bigint, dp: number): string {
  assertDecimalPlaces(dp);
  const scaleDiff = SCALE - dp;
  let rounded: bigint;
  if (scaleDiff <= 0) {
    rounded = m * 10n ** BigInt(-scaleDiff);
  } else {
    const step = 10n ** BigInt(scaleDiff);
    rounded = divHalfUp(m, step);
  }
  const neg = rounded < 0n;
  const abs = neg ? -rounded : rounded;
  const unit = 10n ** BigInt(dp);
  const intPart = abs / unit;
  const fracPart = dp > 0 ? (abs % unit).toString().padStart(dp, '0') : '';
  return `${neg ? '-' : ''}${intPart.toString()}${dp > 0 ? '.' + fracPart : ''}`;
}

/** Minor Units * Faktor (Menge als String/Number, volle Praezision) -> Minor Units, HALF_UP. */
export function multiply(minor: number, factor: string | number): number {
  const f = typeof factor === 'number' ? String(factor) : factor;
  if (typeof f !== 'string') throw new MoneyParseError();
  if (typeof factor === 'number' && !Number.isFinite(factor)) {
    throw new MoneyParseError();
  }
  const { intPart, fracNum, fracDen, sign } = parseDecimalString(f);
  const num = (intPart * fracDen + fracNum) * (sign === -1 ? -1n : 1n);
  const result = divHalfUp(minorInteger(minor) * num, fracDen);
  const asNumber = Number(result);
  if (!Number.isSafeInteger(asNumber)) throw new MoneyParseError();
  return asNumber;
}

/** Minor-Wert kaufmaennisch auf dp Nachkommastellen runden (bleibt Minor Units). */
export function roundMinor(minor: number, dp = 2): number {
  assertDecimalPlaces(dp);
  const value = minorInteger(minor);
  if (dp >= SCALE) return safeNumber(value);
  const step = 10n ** BigInt(SCALE - dp);
  return safeNumber(divHalfUp(value, step) * step);
}

/** Prozent-Satz normalisieren: 0<r<1 (Bruch, z. B. tax_keys-Seed) -> Prozent. */
export function rateToPct(rate: string | number | null | undefined): number {
  const r =
    rate === null || rate === undefined || rate === '' ? 0 : Number(rate);
  if (!Number.isFinite(r)) return 0;
  if (r > 0 && r < 1) return r * 100;
  return r;
}

/** Steuerbetrag aus Netto. rate in Prozent (19, 7). */
export function taxFromNet(netMinor: number, ratePct: number): number {
  const rateHundredths = taxRateHundredths(ratePct);
  return safeNumber(divHalfUp(minorInteger(netMinor) * rateHundredths, 10000n));
}

/** Im Brutto enthaltener Steueranteil. rate in Prozent. */
export function taxFromGross(grossMinor: number, ratePct: number): number {
  const rateHundredths = taxRateHundredths(ratePct);
  const g = minorInteger(grossMinor);
  const net = divHalfUp(g * 10000n, 10000n + rateHundredths);
  return safeNumber(g - net);
}

/** Brutto = Netto + Steuer (auf Netto). */
export function grossFromNet(netMinor: number, ratePct: number): number {
  return safeNumber(
    minorInteger(netMinor) + BigInt(taxFromNet(netMinor, ratePct)),
  );
}

/** Response-Helfer: { amount, amount_eur } aus Minor Units. */
export function moneyPair(
  minor: number | bigint,
  amountKey = 'amount',
  eurKey = 'amount_eur',
): Record<string, number | string> {
  const m = safeNumber(minorInteger(minor));
  return { [amountKey]: m, [eurKey]: toEur(m) };
}
