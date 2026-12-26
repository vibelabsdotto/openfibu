import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { AuthContext } from '../auth/auth.types';
import { runWithTenant } from '../common/tenant';
import type { DatabaseService } from '../database/database.service';
import { openTestSchema } from '../database/pg-schema.testing';
import { putDocumentOriginal } from '../documents/document-storage';
import { inspectPeriodLock } from '../periods/period-lock';
import { seedInvoiceParty } from './invoice-fixtures.testing';
import { InvoicesService } from './invoices.service';

/** Partial payments and partial refunds through the real services, SQL and
 * migrations in a test-owned schema. Every entry must be postable. */
describe('partial payments and refunds on PostgreSQL', () => {
  let close: () => Promise<void>;
  let db: DatabaseService;
  let invoices: InvoicesService;
  let owner: AuthContext;
  let customer: string;
  let seller: string;

  beforeAll(async () => {
    ({ db, close } = await openTestSchema('partial_payment'));
    invoices = new InvoicesService(db);
    const tenant = randomUUID();
    owner = {
      tenantId: tenant,
      role: 'owner',
      email: 'owner@synthetic.invalid',
      via: 'session',
    };
    await db.pool.query(
      'INSERT INTO tenants(id,name) VALUES($1::uuid,$1::text)',
      [tenant],
    );
    const seed = JSON.parse(
      await readFile(
        join(__dirname, '..', 'seed', 'chart_of_accounts_skr04.json'),
        'utf8',
      ),
    ) as { accounts: { account_number: string | number; name: string }[] };
    for (const account of seed.accounts.filter((a) =>
      ['1300', '1800', '10000', '3500', '3806', '4400'].includes(
        String(a.account_number),
      ),
    ))
      await db.pool.query(
        "INSERT INTO chart_of_accounts(id,tenant_id,framework,number,name,is_default,show_in_menu) VALUES($1,$2,'04',$3,$4,true,true)",
        [randomUUID(), tenant, String(account.account_number), account.name],
      );
    await db.pool.query(
      "INSERT INTO bank_accounts(id,tenant_id,name,holder,iban,bic,bank_name,skr_account,is_cash) VALUES($1,$2,'Bank','','','','','1800',false)",
      [randomUUID(), tenant],
    );
    seller = await seedInvoiceParty(db, tenant, 'own', {
      name: 'Synthetic Seller',
      street: 'Musterstraße 1',
      zip: '10115',
      city: 'Berlin',
      country: 'DE',
      tax_id: 'DE123456789',
      tax_number: '30/123/45678',
      email: 'seller@synthetic.invalid',
      phone: '+49 30 123456',
      iban: 'DE89370400440532013000',
    });
    customer = await seedInvoiceParty(db, tenant, 'customer', {
      name: 'Synthetic Customer',
      street: 'Nebenweg 2',
      zip: '20095',
      city: 'Hamburg',
      country: 'DE',
    });
  }, 120000);

  afterAll(async () => close?.());

  const as = <T>(fn: () => Promise<T>) => runWithTenant(owner, fn);
  const actor = 'owner@synthetic.invalid';
  const input = (net: string, day: string, rate = '0') =>
    ({
      idempotency_key: randomUUID(),
      contact_id: customer,
      seller_contact_id: seller,
      issue_date: '2026-12-01',
      delivery_date: day,
      payment_terms: { kind: 'relative', anchor: 'issue_date', days: 14 },
      items: [
        {
          name: 'Beratung',
          description: 'Beratung im Dezember',
          quantity: '1',
          unit: 'Stk',
          net_price_eur: net,
          tax_rate: rate,
        },
      ],
    }) as never;
  const pdf = {
    format: 'pdf',
    business_case: 'domestic-standard',
    recipient_consent: true,
  } as const;
  const evidence = async () => {
    const id = randomUUID();
    const content = Buffer.from(`agreement ${id}`);
    await db.pool.query(
      `INSERT INTO documents(id,tenant_id,number,date,path,content_sha256,bytes) VALUES($1,$2,$3,'2026-12-01',$4,$5,$6)`,
      [
        id,
        owner.tenantId,
        id,
        await putDocumentOriginal(content, owner.tenantId),
        createHash('sha256').update(content).digest('hex'),
        content.length,
      ],
    );
    return id;
  };
  const entries = async (invoice: string) =>
    (
      await db.pool.query<{ kind: string; amount: string; tax: string }>(
        `SELECT posting_kind kind,amount,tax_amount tax FROM bookings WHERE invoice_id=$1 ORDER BY created_at,id`,
        [invoice],
      )
    ).rows;
  /** What keeps the month of these entries from being locked. */
  const issues = async () =>
    JSON.stringify(
      (
        await as(() =>
          db.db.transaction((tx) =>
            inspectPeriodLock(tx, owner.tenantId, '2026-12'),
          ),
        )
      ).preview,
    );

  it('books both parts and both refunds in whole cents', async () => {
    const created = await as(() =>
      invoices.create(input('100', '2026-12-01', '19'), actor),
    );
    await as(() => invoices.finalize(created.id, actor, pdf));
    const pay = (amount_eur: string, paid_at: string) =>
      as(() => invoices.addPayment(created.id, { amount_eur, paid_at }, actor));
    await pay('50', '2026-12-05');
    const { payment } = await pay('69', '2026-12-06');
    const paid = (await entries(created.id)).filter(
      (e) => e.kind === 'invoice-payment',
    );
    expect(paid.map((e) => [e.amount, e.tax])).toEqual([
      ['500000', '79800'],
      ['690000', '110200'],
    ]);
    expect(await issues()).not.toContain('fraction_of_cent');

    const number = async (account: string) =>
      (
        await db.pool.query<{ id: string }>(
          'SELECT id FROM chart_of_accounts WHERE tenant_id=$1 AND number=$2',
          [owner.tenantId, account],
        )
      ).rows[0].id;
    const document_id = await evidence();
    await as(async () =>
      invoices.createPaidCorrection(
        created.id,
        {
          issue_date: '2026-12-07',
          legal_ground: 'agreed_repayment',
          reason: 'Vereinbarte Rückzahlung',
          document_id,
          vat_pending_account_id: await number('1300'),
        },
        actor,
      ),
    );
    const [correction] = (
      await db.pool.query<{ id: string }>(
        'SELECT id FROM invoice_corrections WHERE original_invoice_id=$1',
        [created.id],
      )
    ).rows;
    const [bank] = (
      await db.pool.query<{ id: string }>('SELECT id FROM bank_accounts')
    ).rows;
    const refund = (amount_eur: string, reference: string) =>
      as(() =>
        invoices.addRefund(
          created.id,
          {
            source_payment_id: payment.id as string,
            kind: 'consideration',
            correction_id: correction.id,
            amount_eur,
            refunded_at: '2026-12-08',
            bank_account_id: bank.id,
            document_id,
            reference,
            reason: 'Rückzahlung',
            idempotency_key: randomUUID(),
          },
          actor,
        ),
      );
    await refund('20', 'R-1');
    await refund('49', 'R-2');
    const refunded = (await entries(created.id)).filter(
      (e) => e.kind === 'invoice-refund',
    );
    // 20 of 69 EUR carry 3.19 of 11.02 EUR tax, the last refund the rest.
    expect(refunded.map((e) => [e.amount, e.tax])).toEqual([
      ['-200000', '-31900'],
      ['-490000', '-78300'],
    ]);
    expect(await issues()).not.toContain('fraction_of_cent');
  }, 60000);
});
