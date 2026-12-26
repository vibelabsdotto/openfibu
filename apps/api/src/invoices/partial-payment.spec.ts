import { allocateProportionally, settledTax } from './invoices.service';

describe('tax of partial payments', () => {
  const gross = 119_0000;
  const tax = 19_0000;

  it('is always whole cents and adds up to the tax of the invoice', () => {
    for (const parts of [
      [50_0000, 69_0000],
      [33_3300, 33_3300, 52_3400],
      [100, 200, 118_9700],
    ]) {
      let settled = 0;
      let booked = 0;
      for (const part of parts) {
        settled += part;
        const share = settledTax(tax, settled, gross) - booked;
        expect(share % 100).toBe(0);
        expect(share).toBeGreaterThanOrEqual(0);
        expect(share).toBeLessThanOrEqual(part);
        booked += share;
      }
      expect(booked).toBe(tax);
    }
    expect(settledTax(tax, 50_0000, gross)).toBe(7_9800);
  });

  it('closes an old amount with a fraction exactly', () => {
    expect(settledTax(7_9832, 50_0000, 50_0000)).toBe(7_9832);
    expect(settledTax(7_9832, 25_0000, 50_0000)).toBe(3_9900);
  });

  it('splits a payment over the tax rates in whole cents', () => {
    const parts = allocateProportionally(50_0000, [119_0000, 107_0000, 1_0000]);
    expect(parts.reduce((a, b) => a + b)).toBe(50_0000);
    expect(parts.every((part) => part % 100 === 0)).toBe(true);
    expect(allocateProportionally(0, [100, 200])).toEqual([0, 0]);
  });

  it('never gives a part more than is still open, with old fractions too', () => {
    const weights = [1_0050, 2_0075, 3_0000];
    const total = weights.reduce((a, b) => a + b);
    expect(allocateProportionally(total, weights)).toEqual(weights);
    const parts = allocateProportionally(6_0100, weights);
    expect(parts.reduce((a, b) => a + b)).toBe(6_0100);
    parts.forEach((part, i) => expect(part).toBeLessThanOrEqual(weights[i]));
    expect(() => allocateProportionally(total + 100, weights)).toThrow();
  });
});
