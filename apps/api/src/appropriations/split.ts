/** Splits money without losing a cent. Amounts in minor units. */
export const CENT = 100;

export interface SplitShare {
  /** Exact share, rounded to one minor unit (0.0001 EUR), for review. */
  exact: number;
  /** Booked share, full cents. */
  amount: number;
  /** amount - exact: what the rounding gave or took. */
  rounding: number;
}

/** Largest remainder at cent level; ties go to the earlier entry. The parts
 * always add up to `total`, which must be a full cent amount. */
export function splitByWeights(
  total: number,
  weights: readonly number[],
): SplitShare[] {
  if (!Number.isSafeInteger(total) || total % CENT !== 0)
    throw new RangeError('full_cents_required');
  const parts = weights.map((w) => {
    if (!Number.isSafeInteger(w) || w < 0) throw new RangeError('bad_weight');
    return BigInt(w);
  });
  const sum = parts.reduce((a, b) => a + b, 0n);
  if (sum === 0n) throw new RangeError('weights_required');
  const sign = total < 0 ? -1 : 1;
  const cents = BigInt(Math.abs(total) / CENT);
  const rows = parts.map((w, index) => ({
    index,
    cents: (cents * w) / sum,
    remainder: (cents * w) % sum,
    exact: Number((BigInt(Math.abs(total)) * w * 2n + sum) / (2n * sum)),
  }));
  let open = Number(cents - rows.reduce((a, r) => a + r.cents, 0n));
  for (const row of [...rows].sort((a, b) =>
    a.remainder === b.remainder
      ? a.index - b.index
      : a.remainder > b.remainder
        ? -1
        : 1,
  )) {
    if (open === 0) break;
    row.cents += 1n;
    open -= 1;
  }
  return rows.map((r) => {
    const amount = sign * Number(r.cents) * CENT || 0;
    const exact = sign * r.exact || 0;
    return { exact, amount, rounding: amount - exact || 0 };
  });
}
