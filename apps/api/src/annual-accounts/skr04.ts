import type { IncomeKey } from './lines';

/** SKR04 (edition 2026) to the statutory lines. The chart follows the order of
 * the closing, so ranges are enough. A number without a rule stays unassigned
 * and blocks the closing: nothing is guessed. */
export const SKR04_LINES_VERSION = 'skr04-2026-hgb-v1';

export type AppropriationKind =
  | 'release_capital'
  | 'release_legal'
  | 'release_parent'
  | 'release_statutory'
  | 'release_other'
  | 'add_capital'
  | 'add_legal'
  | 'add_parent'
  | 'add_statutory'
  | 'add_other'
  | 'advance_dividend';

export type LineTarget =
  | {
      kind: 'balance';
      line: string;
      /** Line for a balance on the other side (§ 246 Abs. 2 HGB: no netting).
       * Without it the account is a deduction within its line. */
      opposite?: string;
      /** § 42 Abs. 3 GmbHG. */
      shareholder?: true;
      /** § 266 Abs. 3 C. 8 HGB. */
      memo?: 'tax' | 'social';
    }
  /** Input and output tax: one claim or debt towards the tax office. */
  | { kind: 'vat' }
  | { kind: 'uncalled_capital' }
  | { kind: 'carry_forward' }
  | { kind: 'income'; line: Exclude<IncomeKey, '15' | '17'> }
  | { kind: 'appropriation'; use: AppropriationKind }
  /** Must be zero at the balance sheet date; the reason says why. */
  | { kind: 'must_be_zero'; reason: ZeroReason };

export type ZeroReason =
  | 'transit'
  | 'unearned_revenue'
  | 'private'
  | 'carry_accounts'
  | 'cash_accounting';

type Rule = [from: number, to: number, target: LineTarget];

const asset = (key: string, opposite?: string): LineTarget => ({
  kind: 'balance',
  line: `a.${key}`,
  ...(opposite ? { opposite: `l.${opposite}` } : {}),
});
const debt = (key: string, opposite?: string): LineTarget => ({
  kind: 'balance',
  line: `l.${key}`,
  ...(opposite ? { opposite: `a.${opposite}` } : {}),
});
const shareholder = (target: LineTarget): LineTarget =>
  target.kind === 'balance' ? { ...target, shareholder: true } : target;
const memo = (target: LineTarget, value: 'tax' | 'social'): LineTarget =>
  target.kind === 'balance' ? { ...target, memo: value } : target;
const income = (key: Exclude<IncomeKey, '15' | '17'>): LineTarget => ({
  kind: 'income',
  line: key,
});
const use = (kind: AppropriationKind): LineTarget => ({
  kind: 'appropriation',
  use: kind,
});
const zero = (reason: ZeroReason): LineTarget => ({
  kind: 'must_be_zero',
  reason,
});
const VAT: LineTarget = { kind: 'vat' };
const CARRY: LineTarget = { kind: 'carry_forward' };

const RULES: Rule[] = [
  // Class 0
  [100, 140, asset('A.I.2')],
  [143, 148, asset('A.I.1')],
  [150, 160, asset('A.I.3')],
  [170, 179, asset('A.I.4')],
  [200, 398, asset('A.II.1')],
  // Two accounts of our chart that differ from the SKR04 numbering.
  [272, 272, asset('A.II.3')],
  [280, 280, asset('A.II.3')],
  [400, 470, asset('A.II.2')],
  [416, 416, asset('A.III.3')],
  [500, 690, asset('A.II.3')],
  [700, 795, asset('A.II.4')],
  [800, 809, asset('A.III.1')],
  [810, 815, asset('A.III.2')],
  [820, 860, asset('A.III.3')],
  [880, 885, asset('A.III.4')],
  [900, 920, asset('A.III.5')],
  [930, 940, asset('A.III.6')],
  [960, 963, shareholder(asset('A.III.6'))],
  // Class 1
  [1000, 1039, asset('B.I.1')],
  [1040, 1099, asset('B.I.2')],
  [1100, 1179, asset('B.I.3')],
  [1180, 1186, asset('B.I.4')],
  [1200, 1249, asset('B.II.1', 'C.8')],
  // Allowances reduce the receivables they belong to.
  [1215, 1215, asset('B.II.1')],
  [1246, 1249, asset('B.II.1')],
  [1250, 1257, shareholder(asset('B.II.1', 'C.8'))],
  [1260, 1275, asset('B.II.2', 'C.6')],
  [1276, 1277, asset('B.II.2')],
  [1280, 1295, asset('B.II.3', 'C.7')],
  [1296, 1297, asset('B.II.3')],
  [1298, 1298, asset('B.II.capital')],
  [1300, 1306, asset('B.II.4', 'C.8')],
  [1307, 1309, shareholder(asset('B.II.4', 'C.8'))],
  [1310, 1315, asset('B.II.4', 'C.8')],
  [1320, 1325, asset('B.II.4', 'C.8')],
  [1330, 1339, shareholder(asset('B.II.4', 'C.8'))],
  [1340, 1375, asset('B.II.4', 'C.8')],
  [1376, 1377, VAT],
  [1390, 1395, asset('B.II.4', 'C.8')],
  [1396, 1399, VAT],
  [1400, 1426, VAT],
  [1427, 1427, asset('B.II.4', 'C.8')],
  [1431, 1433, VAT],
  [1434, 1435, asset('B.II.4', 'C.8')],
  [1436, 1436, VAT],
  [1440, 1457, asset('B.II.4', 'C.8')],
  [1460, 1461, zero('transit')],
  [1480, 1498, zero('cash_accounting')],
  [1500, 1504, asset('B.III.1')],
  [1510, 1530, asset('B.III.2')],
  [1550, 1550, asset('B.IV')],
  [1600, 1629, asset('B.IV')],
  [1700, 1889, asset('B.IV', 'C.2')],
  [1895, 1895, debt('C.2', 'B.IV')],
  [1900, 1940, asset('C')],
  [1950, 1950, asset('D')],
  // Class 2: accounts of a corporation. The rest belongs to owners who are
  // liable in person.
  [2000, 2899, zero('private')],
  [2900, 2908, debt('A.I')],
  [2910, 2910, { kind: 'uncalled_capital' }],
  [2920, 2928, debt('A.II')],
  [2930, 2930, debt('A.III.1')],
  [2935, 2935, debt('A.III.2')],
  [2950, 2950, debt('A.III.3')],
  [2960, 2966, debt('A.III.4')],
  [2970, 2979, CARRY],
  // Class 3
  [3000, 3015, debt('B.1')],
  [3020, 3060, debt('B.2')],
  [3065, 3065, debt('E')],
  [3070, 3075, debt('B.3')],
  [3078, 3099, debt('B.3')],
  [3100, 3130, debt('C.1')],
  [3150, 3209, debt('C.2', 'B.IV')],
  [3250, 3285, debt('C.3')],
  [3300, 3338, debt('C.4', 'B.II.4')],
  [3340, 3348, shareholder(debt('C.4', 'B.II.4'))],
  [3350, 3390, debt('C.5')],
  [3400, 3430, debt('C.6', 'B.II.2')],
  [3450, 3480, debt('C.7', 'B.II.3')],
  [3500, 3507, debt('C.8', 'B.II.4')],
  [3510, 3519, shareholder(debt('C.8', 'B.II.4'))],
  [3520, 3569, debt('C.8', 'B.II.4')],
  [3600, 3630, debt('C.8', 'B.II.4')],
  [3640, 3643, shareholder(debt('C.8', 'B.II.4'))],
  [3655, 3658, debt('C.8', 'B.II.4')],
  [3700, 3715, memo(debt('C.8', 'B.II.4'), 'tax')],
  [3720, 3725, debt('C.8', 'B.II.4')],
  [3726, 3730, memo(debt('C.8', 'B.II.4'), 'tax')],
  [3740, 3759, memo(debt('C.8', 'B.II.4'), 'social')],
  [3760, 3761, memo(debt('C.8', 'B.II.4'), 'tax')],
  [3770, 3790, debt('C.8', 'B.II.4')],
  [3800, 3809, VAT],
  // Tax that is not yet due is a debt of its own.
  [3810, 3816, memo(debt('C.8'), 'tax')],
  [3817, 3818, memo(debt('C.8', 'B.II.4'), 'tax')],
  [3819, 3830, VAT],
  [3831, 3831, memo(debt('C.8', 'B.II.4'), 'tax')],
  [3832, 3851, VAT],
  [3854, 3865, memo(debt('C.8', 'B.II.4'), 'tax')],
  [3900, 3900, debt('D')],
  // Class 4
  [4000, 4339, income('1')],
  [4340, 4340, zero('unearned_revenue')],
  [4345, 4345, zero('unearned_revenue')],
  [4400, 4404, income('1')],
  [4405, 4405, zero('unearned_revenue')],
  [4406, 4499, income('1')],
  [4510, 4579, income('1')],
  [4600, 4689, income('4')],
  [4690, 4799, income('1')],
  [4800, 4819, income('2')],
  [4820, 4829, income('3')],
  [4830, 4999, income('4')],
  // Classes 5 and 6
  [5000, 5899, income('5a')],
  [5900, 5999, income('5b')],
  [6000, 6099, income('6a')],
  [6100, 6199, income('6b')],
  [6200, 6269, income('7a')],
  [6270, 6299, income('7b')],
  [6300, 6969, income('8')],
  // Class 7
  [7000, 7009, income('9')],
  [7010, 7099, income('10')],
  [7100, 7189, income('11')],
  [7200, 7207, income('12')],
  [7210, 7259, income('12')],
  [7300, 7389, income('13')],
  [7600, 7649, income('14')],
  [7650, 7699, income('16')],
  [7700, 7729, CARRY],
  [7730, 7734, use('release_capital')],
  [7735, 7739, use('release_legal')],
  [7743, 7743, use('release_parent')],
  [7745, 7745, use('release_statutory')],
  [7750, 7750, use('release_other')],
  [7760, 7760, use('add_capital')],
  [7765, 7765, use('add_legal')],
  [7773, 7773, use('add_parent')],
  [7775, 7775, use('add_statutory')],
  [7780, 7780, use('add_other')],
  [7790, 7790, use('advance_dividend')],
  [7795, 7795, CARRY],
  [9000, 9999, zero('carry_accounts')],
  // Personal accounts, four-digit SKR04 with five digits.
  [10000, 69999, asset('B.II.1', 'C.8')],
  [70000, 98999, debt('C.4', 'B.II.4')],
  [99100, 99100, zero('transit')],
];

/** The narrowest rule wins, so single accounts can differ from their range. */
export function narrowest<T extends [number, number, ...unknown[]]>(
  rules: readonly T[],
  number: string,
): T | undefined {
  if (!/^\d{1,5}$/.test(number)) return undefined;
  const n = Number(number);
  let found: T | undefined;
  for (const rule of rules)
    if (
      n >= rule[0] &&
      n <= rule[1] &&
      (!found || rule[1] - rule[0] < found[1] - found[0])
    )
      found = rule;
  return found;
}

export function lineTarget(number: string): LineTarget | undefined {
  return narrowest(RULES, number)?.[2];
}
