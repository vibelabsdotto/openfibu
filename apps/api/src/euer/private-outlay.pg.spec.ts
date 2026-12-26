import { randomUUID } from 'node:crypto';
import { BookingsService } from '../bookings/bookings.service';
import type { CreateBookingDto } from '../bookings/dto';
import { runWithTenant } from '../common/tenant';
import { DatabaseService } from '../database/database.service';
import { openTestSchema } from '../database/pg-schema.testing';
import { LegalFormsService } from '../legal-forms/legal-forms.service';
import { EuerService } from './euer.service';

const run = process.env.VA_ISO_DB ? describe : describe.skip;
const CENT = 100; // SCALE=4

/** An expense paid from private money counts once in cash accounting, also
 * after the owner took the money back. */
run('private outlay in cash accounting', () => {
  jest.setTimeout(120000);
  let db: DatabaseService;
  let close: () => Promise<void>;
  let bookings: BookingsService;
  let euer: EuerService;
  beforeAll(async () => {
    ({ db, close } = await openTestSchema('private_outlay'));
    const forms = new LegalFormsService(db);
    bookings = new BookingsService(db, forms);
    euer = new EuerService(db, forms);
  }, 120000);
  afterAll(async () => close?.());

  const company = async (legal_form: string, profit: string, vat: string) => {
    const tenantId = randomUUID();
    const as = <T>(fn: () => T) =>
      runWithTenant(
        { tenantId, email: 'owner@synthetic.invalid', role: 'owner' },
        fn,
      );
    await db.pool.query(
      'INSERT INTO tenants(id,name) VALUES($1::uuid,$1::text)',
      [tenantId],
    );
    const accounts: Record<string, string> = {};
    for (const number of [
      '1401',
      '1406',
      '1407',
      '1460',
      '1800',
      '2010',
      '2100',
      '2130',
      '2180',
      '3300',
      '3510',
      '3801',
      '3806',
      '3837',
      '4400',
      '4640',
      '6815',
      '10001',
    ]) {
      accounts[number] = randomUUID();
      await db.pool.query(
        `INSERT INTO chart_of_accounts(id,tenant_id,framework,number,name) VALUES($1,$2,'04',$3,$3)`,
        [accounts[number], tenantId, number],
      );
    }
    await db.pool.query(
      `INSERT INTO company_profiles(id,tenant_id,valid_from,legal_form,activity,profit_method,vat_status,vat_method,vat_period,created_by,updated_by)
       VALUES($1,$2,'2026-01-01',$3,'commercial',$4,$5,'ist','quarterly','t','t')`,
      [randomUUID(), tenantId, legal_form, profit, vat],
    );
    // What the month lock writes: posted rows, tax components and the mark on
    // a reversed original.
    const settle = async () => {
      await db.pool.query(
        `UPDATE bookings SET status='posted', posted_at=now(), booking_date=CASE WHEN reversal_of IS NULL THEN booking_date ELSE date '2026-12-01' END,
           tax_date=CASE WHEN reversal_of IS NULL THEN tax_date ELSE date '2026-12-01' END
         WHERE tenant_id=$1 AND status='draft'`,
        [tenantId],
      );
      await db.pool.query(
        `UPDATE bookings o SET status='reversed', reversed_by=r.id FROM bookings r
         WHERE r.tenant_id=$1 AND o.tenant_id=$1 AND r.reversal_of=o.id`,
        [tenantId],
      );
      await db.pool.query(
        `INSERT INTO bookings(id,tenant_id,type,status,posted_at,posting_kind,booking_date,tax_date,currency,document_number,foreign_iban,notes,
           coa_id,counter_coa_id,amount,parent_booking_id,tax_source_booking_id,tax_model_version,tax_rule_version,tax_rate_status,input_tax_deduction)
         SELECT gen_random_uuid(),s.tenant_id,'entry','posted',now(),'manual-tax',s.booking_date,s.tax_date,s.currency,s.document_number,s.foreign_iban,'Steuer',
           p.coa_id,p.counter_coa_id,p.amount,p.parent_booking_id,s.id,s.tax_model_version,s.tax_rule_version,'not-applicable','not-applicable'
         FROM bookings s, jsonb_to_recordset(booking_tax_component_plan(s)->'components')
           AS p(coa_id uuid,counter_coa_id uuid,amount bigint,parent_booking_id uuid)
         WHERE s.tenant_id=$1 AND s.posting_kind='manual' AND s.status='posted'
           AND NOT EXISTS(SELECT 1 FROM bookings c WHERE c.tax_source_booking_id=s.id)`,
        [tenantId],
      );
    };
    const post = async (
      debit: string,
      credit: string,
      amount_eur: string,
      over: Record<string, unknown> = {},
    ) => {
      const { id } = await as(() =>
        bookings.create(
          {
            type: 'entry',
            posting_kind: 'manual',
            coa_id: accounts[debit],
            counter_coa_id: accounts[credit],
            booking_date: '2026-12-01',
            tax_date: '2026-12-01',
            amount_eur,
            notes: 'Test',
            ...over,
          } as unknown as CreateBookingDto,
          'owner@synthetic.invalid',
        ),
      );
      await settle();
      return id;
    };
    const totals = async () => {
      const report = await as(() => euer.getEuer(2026));
      expect(report.blocking_issues).toEqual([]);
      return {
        report,
        lines: Object.fromEntries(
          [...report.einnahmen, ...report.ausgaben, ...report.sonstige].map(
            (line) => [line.account, line.amount / CENT],
          ),
        ),
      };
    };
    return { as, post, settle, totals };
  };
  const purchase = {
    tax_category: 'domestic-purchase',
    tax_subcase: 'ordinary',
    tax_rate_status: 'known',
    tax_rate: 19,
    tax_amount_eur: '1.60',
    input_tax_deduction: 'deductible',
  };
  const sale = {
    tax_category: 'domestic-sale',
    tax_subcase: 'ordinary',
    tax_rate_status: 'known',
    tax_rate: 19,
    tax_amount_eur: '19.00',
    input_tax_deduction: 'not-applicable',
  };
  const payment = {
    posting_kind: 'payment',
    tax_rate_status: 'not-applicable',
    input_tax_deduction: 'not-applicable',
  };
  const capital = (tax_subcase: string) => ({
    tax_category: 'non-taxable-outside-exchange',
    tax_subcase,
    tax_rate_status: 'not-applicable',
    input_tax_deduction: 'not-applicable',
  });

  it('counts net and input tax once, also after the money was taken back', async () => {
    const { as, post, settle, totals } = await company(
      'sole_trader',
      'euer',
      'regular',
    );
    const outlay = await post('6815', '2180', '8.39', purchase);
    const paid = { '6815': -839, '1406': -160 };
    expect((await totals()).lines).toEqual(paid);
    await post('2100', '1800', '9.99', capital('partner-withdrawal'));
    await post('1800', '2180', '500.00', capital('partner-contribution'));
    expect((await totals()).lines).toEqual(paid);

    await as(() =>
      bookings.reverse(outlay, 'owner@synthetic.invalid', 'Doppelt gebucht'),
    );
    await settle();
    expect((await totals()).lines).toEqual({});
  });

  it('counts the full price of a small business as expense', async () => {
    const { post, totals } = await company(
      'sole_trader',
      'euer',
      'small_business',
    );
    await post('6815', '2180', '8.39', {
      ...purchase,
      input_tax_deduction: 'not-deductible',
    });
    const { report, lines } = await totals();
    expect(lines).toEqual({ '6815': -999 });
    expect(report.totals.ergebnis).toBe(-999 * CENT);
  });

  it('counts bookings on other accounts of the owner and in transit once', async () => {
    const { post, totals } = await company('sole_trader', 'euer', 'regular');
    await post('6815', '2010', '8.39', purchase);
    await post('6815', '1460', '8.39', purchase);
    await post('1460', '1800', '9.99', payment);
    await post('2100', '4400', '100.00', sale);
    // Private use has its own entry in the closing and is no payment.
    await post('2130', '4640', '100.00', sale);
    expect((await totals()).lines).toEqual({
      '6815': -1678,
      '1406': -320,
      '4400': 10000,
      '3806': 1900,
    });
  });

  it('names a payment whose income or expense was booked without money', async () => {
    const { as, post } = await company('sole_trader', 'euer', 'regular');
    await post('6815', '3300', '8.39', purchase);
    await post('6815', '3510', '8.39', purchase);
    await post('10001', '4400', '100.00', sale);
    const ids = [
      await post('3300', '1800', '9.99', payment),
      await post('3510', '1800', '9.99', payment),
      await post('1800', '10001', '119.00', payment),
    ];
    const report = await as(() => euer.getEuer(2026));
    expect(report.blocking_issues.map((i) => i.id).sort()).toEqual(ids.sort());
    expect(new Set(report.blocking_issues.map((i) => i.reason))).toEqual(
      new Set(['euer_payable_payment']),
    );
  });

  it('leaves a company with a balance sheet unchanged', async () => {
    const { post, totals } = await company('sole_trader', 'balance', 'regular');
    await post('6815', '2180', '8.39', purchase);
    expect((await totals()).lines).toEqual({});
  });
});
