import { randomUUID } from 'node:crypto';
import { runWithTenant } from '../common/tenant';
import { DatabaseService } from '../database/database.service';
import { openTestSchema } from '../database/pg-schema.testing';
import { LegalFormsService } from '../legal-forms/legal-forms.service';
import { BookingsService } from './bookings.service';
import type { KontierungDto } from './dto';

const run = process.env.VA_ISO_DB ? describe : describe.skip;
const CENT = 100; // SCALE=4

/** A bank transaction states gross. The month lock needs net plus tax to cover
 * it exactly, so no fraction of a cent may stay open. */
run('booking a bank transaction from its gross amount', () => {
  jest.setTimeout(120000);
  let db: DatabaseService;
  let close: () => Promise<void>;
  let bookings: BookingsService;
  const tenantId = randomUUID();
  const accounts: Record<string, string> = {};
  const as = <T>(fn: () => T) =>
    runWithTenant(
      { tenantId, email: 'owner@synthetic.invalid', role: 'owner' },
      fn,
    );
  const bank = async (cents: number) => {
    const id = randomUUID();
    await db.pool.query(
      `INSERT INTO bookings(id,tenant_id,type,status,booking_date,amount,currency,coa_id,tax_model_version,tax_rule_version)
       VALUES($1,$2,'bank','draft','2026-12-01',$3,'EUR',$4,'datev-v1','datev-v1-2026.1')`,
      [id, tenantId, cents * CENT, accounts['1800']],
    );
    return id;
  };
  const purchase = (bank_id: string, over: Record<string, unknown> = {}) =>
    ({
      bank_id,
      coa_id: accounts['6815'],
      counter_coa_id: accounts['1800'],
      booking_date: '2026-12-01',
      tax_date: '2026-12-01',
      tax_category: 'domestic-purchase',
      tax_subcase: 'ordinary',
      tax_rate_status: 'known',
      tax_rate: 19,
      input_tax_deduction: 'deductible',
      ...over,
    }) as unknown as KontierungDto;
  const preview = (input: KontierungDto) =>
    as(() => bookings.kontierungPreview(input));

  beforeAll(async () => {
    ({ db, close } = await openTestSchema('kontierung_gross'));
    bookings = new BookingsService(db, new LegalFormsService(db));
    await db.pool.query(
      'INSERT INTO tenants(id,name) VALUES($1::uuid,$1::text)',
      [tenantId],
    );
    for (const number of [
      '1401',
      '1406',
      '1407',
      '1800',
      '3801',
      '3806',
      '3837',
      '4400',
      '6815',
    ]) {
      accounts[number] = randomUUID();
      await db.pool.query(
        `INSERT INTO chart_of_accounts(id,tenant_id,framework,number,name) VALUES($1,$2,'04',$3,$3)`,
        [accounts[number], tenantId, number],
      );
    }
  }, 120000);
  afterAll(async () => close?.());

  it('covers every outgoing and incoming amount without a rest', async () => {
    const amounts = [1, 2, 3, 13, 499, 999, 1000, 1999, 2380, 5950, 123457];
    for (const cents of amounts)
      for (const tax_rate of [7, 19]) {
        const gross_amount_eur = (cents / 100).toFixed(2);
        const paid = await preview(
          purchase(await bank(-cents), { tax_rate, gross_amount_eur }),
        );
        const received = await preview(
          purchase(await bank(cents), {
            tax_rate,
            gross_amount_eur,
            coa_id: accounts['1800'],
            counter_coa_id: accounts['4400'],
            tax_category: 'domestic-sale',
            input_tax_deduction: 'not-applicable',
          }),
        );
        for (const [result, sign] of [
          [paid, -1],
          [received, 1],
        ] as const) {
          expect(result.blocking_issues).toEqual([]);
          expect(result.effect.bank_effect).toBe(sign * cents * CENT);
          expect(result.effect.tax_amount % CENT).toBe(0);
        }
      }
  });

  it('saves 9.99 EUR as 8.39 plus 1.60 and completes the bank transaction', async () => {
    const id = await bank(-999);
    const input = purchase(id, { gross_amount_eur: '9.99' });
    const checked = await preview(input);
    expect([checked.draft.amount, checked.draft.tax_amount]).toEqual([
      839 * CENT,
      160 * CENT,
    ]);
    await as(() =>
      bookings.kontierung(
        {
          ...input,
          expected_fingerprint: checked.fingerprint,
          idempotency_key: randomUUID(),
        },
        'owner@synthetic.invalid',
      ),
    );
    const saved = await as(() => bookings.bankTransaction(id));
    expect([saved.remainder, saved.allocation_status]).toEqual([0, 'complete']);
  });

  it('takes the bank amount as net where no tax is paid with it', async () => {
    const id = await bank(-999);
    const reverseCharge = await preview(
      purchase(id, {
        gross_amount_eur: '9.99',
        tax_category: 'rc-incoming-eu-service',
      }),
    );
    expect(reverseCharge.draft.amount).toBe(999 * CENT);
    const withoutVat = await preview(
      purchase(id, {
        gross_amount_eur: '9.99',
        tax_rate_status: 'not-applicable',
        tax_rate: null,
        input_tax_deduction: 'not-deductible',
      }),
    );
    expect(withoutVat.can_save).toBe(true);
    expect([withoutVat.draft.amount, withoutVat.draft.tax_amount]).toEqual([
      999 * CENT,
      0,
    ]);
  });

  it('refuses a net amount next to the bank amount', async () => {
    const id = await bank(-999);
    await expect(
      preview(purchase(id, { gross_amount_eur: '9.99', amount_eur: '8.39' })),
    ).rejects.toMatchObject({ response: { error: 'gross_amount_conflict' } });
  });
});
