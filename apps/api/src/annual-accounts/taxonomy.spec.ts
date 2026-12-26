import chart from '../seed/chart_of_accounts_skr04.json';
import { INCOME_LINES } from './lines';
import { lineTarget } from './skr04';
import {
  accountPosition,
  belongsToLine,
  mappedPositions,
  overrideProblem,
  POSITIONS,
} from './taxonomy';

const numbers = chart.accounts
  .map((a) => String(a.account_number))
  .sort((a, b) => Number(a) - Number(b));
/** Accounts the delivered chart does not contain: those of the legal forms, and
 * unpaid revenue that only existing books still have. */
const EXTRA =
  '1298 2950 2960 3519 3760 7745 7750 7775 7790 4340 4345 4405'.split(' ');
/** Accounts of a closing: provisions, accruals, tax of earlier years. */
const CLOSING =
  '135 650 690 1435 1450 1900 3020 3030 3035 3040 3070 3095 3096 4830 4930 6200 6264 7603 7604 7607 7609 7633 7640 7642'.split(
    ' ',
  );
/** Booked against the side of their group on purpose. */
const CONTRA = new Set('2910 4720 4736 4855 6885 7604 7607 7642'.split(' '));

describe('taxonomy 6.9 mapping', () => {
  it('reads the delivered chart', () => {
    expect(numbers.length).toBeGreaterThan(170);
    expect(numbers.every((n) => /^\d{3,5}$/.test(n))).toBe(true);
  });

  it('uses only positions of the official list', () => {
    expect(mappedPositions().filter((p) => !POSITIONS.has(p))).toEqual([]);
  });

  it('assigns every account or says why not', () => {
    const none = [...numbers, ...EXTRA, ...CLOSING]
      .map((n) => [n, accountPosition(n)] as const)
      .flatMap(([n, p]) => (p.kind === 'none' ? [`${n}:${p.reason}`] : []));
    expect(none).toEqual([
      '1460:must_be_zero',
      '1461:must_be_zero',
      '2100:must_be_zero',
      '2180:must_be_zero',
      '6845:decision_needed',
      // Additions to the capital reserve are no use of the result.
      '7760:no_position',
      '9000:must_be_zero',
      '9100:must_be_zero',
      '9400:must_be_zero',
      '9500:must_be_zero',
      '9600:must_be_zero',
      '9700:must_be_zero',
      '99100:must_be_zero',
      '4340:must_be_zero',
      '4345:must_be_zero',
      '4405:must_be_zero',
    ]);
  });

  it('agrees with the statutory line and the side of each account', () => {
    const wrong: string[] = [];
    for (const n of [...numbers, ...EXTRA, ...CLOSING]) {
      const p = accountPosition(n);
      const target = lineTarget(n);
      if (p.kind !== 'position' || !target) continue;
      if (target.kind === 'balance' || target.kind === 'income') {
        if (!belongsToLine(p.position, target.line)) wrong.push(`${n}: line`);
        if (
          target.kind === 'balance' &&
          p.opposite &&
          (!target.opposite || !belongsToLine(p.opposite, target.opposite))
        )
          wrong.push(`${n}: opposite line`);
        if (target.kind === 'balance' && target.opposite && !p.opposite)
          wrong.push(`${n}: opposite missing`);
      }
      const side =
        target.kind === 'income'
          ? INCOME_LINES.find((l) => l.key === target.line)!.sign === 1
            ? 'credit'
            : 'debit'
          : target.kind === 'balance'
            ? target.line.startsWith('a.')
              ? 'debit'
              : 'credit'
            : null;
      const balance = POSITIONS.get(p.position)!.balance;
      if (side && (side === balance) === CONTRA.has(n))
        wrong.push(`${n}: side`);
    }
    expect(wrong).toEqual([]);
  });

  it('accepts a chosen position only within the statutory line', () => {
    const marketing =
      'is.netIncome.regular.operatingTC.otherCost.publicRelations';
    expect(overrideProblem('6390', marketing)).toBeNull();
    expect(overrideProblem('6390', 'bs.ass.currAss')).toBe('unknown_position');
    expect(overrideProblem('6390', 'bs.ass.currAss.cashEquiv.bank')).toBe(
      'other_line',
    );
    expect(overrideProblem('6600', marketing)).toBe('not_needed');
    expect(accountPosition('6390')).toEqual({
      kind: 'none',
      reason: 'no_position',
    });
  });

  it('asks for the meaning of account 6845', () => {
    expect(
      accountPosition('6845', { decisions: { '6845': 'not_deductible' } }),
    ).toMatchObject({ kind: 'position' });
  });
});
