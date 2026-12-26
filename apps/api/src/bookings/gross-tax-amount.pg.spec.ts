import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database/database.service';
import { openTestSchema } from '../database/pg-schema.testing';
import { taxCaseIssues, type TaxCaseRow } from '../common/tax-cases';
import { taxCentsFromGross } from '../money';

const run = process.env.VA_ISO_DB ? describe : describe.skip;

const CENT = 100; // SCALE=4
const source = (
  gross: number,
  rate: number,
  over: Record<string, unknown> = {},
) => {
  const tax = taxCentsFromGross(gross, rate);
  return {
    type: 'entry',
    status: 'draft',
    booking_date: '2026-12-01',
    tax_date: '2026-12-01',
    amount: gross - tax,
    tax_amount: tax,
    currency: 'EUR',
    posting_kind: 'manual',
    tax_category: 'domestic-purchase',
    tax_subcase: null,
    tax_rate_status: 'known',
    tax_rate: rate,
    input_tax_deduction: 'deductible',
    input_tax_deduction_percent: null,
    input_tax_deduction_basis: null,
    input_tax_deduction_reason: null,
    tax_context: {},
    tax_model_version: 'datev-v1',
    tax_rule_version: 'datev-v1-2026.1',
    ...over,
  };
};
const rejected = (row: ReturnType<typeof source>) =>
  taxCaseIssues(row as unknown as TaxCaseRow, 'posting').some(
    (issue) => issue.code === 'tax_amount_inconsistent',
  );

describe('tax taken from the gross amount', () => {
  it('books 9.99 EUR as 8.39 plus 1.60, on receipt and reversal', () => {
    const row = source(999 * CENT, 19);
    expect([row.amount, row.tax_amount]).toEqual([839 * CENT, 160 * CENT]);
    expect(rejected(row)).toBe(false);
    expect(
      rejected({
        ...row,
        amount: -row.amount,
        tax_amount: -row.tax_amount,
      }),
    ).toBe(false);
  });

  it('rounds the tax in 0.72 EUR once and keeps bookings rounded twice', () => {
    const row = source(72 * CENT, 19);
    expect([row.amount, row.tax_amount]).toEqual([61 * CENT, 11 * CENT]);
    expect(rejected(row)).toBe(false);
    expect(rejected({ ...row, amount: 60 * CENT, tax_amount: 12 * CENT })).toBe(
      false,
    );
  });

  it('still rejects any other tax amount and leaves reverse charge alone', () => {
    const row = source(999 * CENT, 19);
    expect(rejected({ ...row, tax_amount: 161 * CENT })).toBe(true);
    expect(rejected({ ...row, tax_amount: 158 * CENT })).toBe(true);
    expect(rejected({ ...row, tax_category: 'rc-incoming-eu-service' })).toBe(
      true,
    );
  });
});

run('tax taken from the gross amount in the component plan', () => {
  jest.setTimeout(120000);
  let db: DatabaseService;
  let close: () => Promise<void>;
  const tenantId = randomUUID();
  const accounts: Record<string, string> = {};

  beforeAll(async () => {
    ({ db, close } = await openTestSchema('gross_tax'));
    await db.pool.query(
      'INSERT INTO tenants(id,name) VALUES($1::uuid,$1::text)',
      [tenantId],
    );
    for (const number of ['1401', '1406', '1407', '3300', '3837', '6815']) {
      accounts[number] = randomUUID();
      await db.pool.query(
        `INSERT INTO chart_of_accounts(id,tenant_id,framework,number,name) VALUES($1,$2,'04',$3,$3)`,
        [accounts[number], tenantId, number],
      );
    }
  }, 120000);
  afterAll(async () => close?.());

  const plans = async (rows: Array<ReturnType<typeof source>>) => {
    const result = await db.pool.query<{ code: string | null; tax: string }>(
      `select plan->'blocking_issues'->0->>'code' as code,
         (select sum((c->>'amount')::numeric) from jsonb_array_elements(plan->'components') c) as tax
       from jsonb_array_elements($1::jsonb) with ordinality as input(value, position),
       lateral (select booking_tax_component_plan(jsonb_populate_record(null::bookings, value)) as plan) p
       order by position`,
      [
        JSON.stringify(
          rows.map((row) => ({
            ...row,
            tenant_id: tenantId,
            coa_id: accounts['6815'],
            counter_coa_id: accounts['3300'],
          })),
        ),
      ],
    );
    return result.rows;
  };

  it('accepts every gross cent amount up to 120 EUR with the same rule as the API', async () => {
    const rows = [7, 19].flatMap((rate) =>
      Array.from({ length: 12000 }, (_, index) =>
        source((index + 1) * CENT, rate),
      ),
    );
    const planned = await plans(rows);
    const wrong = rows.filter(
      (row, index) =>
        planned[index].code !== null ||
        rejected(row) ||
        Number(planned[index].tax ?? 0) !== row.tax_amount,
    );
    expect(wrong).toEqual([]);
  });

  it('rejects a cent more and keeps the net rule for reverse charge', async () => {
    const row = source(999 * CENT, 19);
    const planned = await plans([
      row,
      { ...source(72 * CENT, 19), amount: 60 * CENT, tax_amount: 12 * CENT },
      { ...row, tax_amount: 161 * CENT },
      { ...row, tax_category: 'rc-incoming-eu-service' },
    ]);
    expect(planned.map((item) => item.code)).toEqual([
      null,
      null,
      'tax_amount_inconsistent',
      'tax_amount_inconsistent',
    ]);
  });
});
