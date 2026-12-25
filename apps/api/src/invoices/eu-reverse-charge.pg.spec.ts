import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { AuthContext } from '../auth/auth.types';
import { runWithTenant } from '../common/tenant';
import { DatabaseService } from '../database/database.service';
import { loadMigrationLineages } from '../database/migration-lineage';
import { EuerService } from '../euer/euer.service';
import { LegalFormsService } from '../legal-forms/legal-forms.service';
import { UstvaService } from '../ustva/ustva.service';
import { zmReport } from '../ustva/zm';
import { REVERSE_CHARGE_STATEMENT } from './eu-reverse-charge';
import { seedInvoiceParty } from './invoice-fixtures.testing';
import { InvoicesService } from './invoices.service';

const TARGET = 'postgres://postgres@127.0.0.1:55436/vibeaccounting_dev';
const GOOGLE_VAT = 'IE9825613N';

/** Issuance of an EU reverse-charge invoice through the real service, SQL and
 * migrations (including the PDF format check), in a test-owned schema. */
describe('EU reverse-charge invoice on PostgreSQL', () => {
  const schema = 'eu_rc_' + randomUUID().replaceAll('-', '');
  let admin: DatabaseService;
  let db: DatabaseService;
  let invoices: InvoicesService;
  let ustva: UstvaService;
  let owner: AuthContext;
  let customer: string;
  let seller: string;

  beforeAll(async () => {
    if (process.env.VA_ISO_DB !== TARGET)
      throw new Error('unsafe_test_database');
    admin = new DatabaseService(TARGET);
    await admin.check();
    await admin.pool.query(`CREATE SCHEMA "${schema}"`);
    const url = new URL(TARGET);
    url.searchParams.set('options', `-c search_path=${schema}`);
    db = new DatabaseService(url.toString());
    // The fresh lineage in journal order, exactly as the migrator applies it
    // to an empty database. Only this schema is written.
    const fresh = loadMigrationLineages(db.resolveMigrationDirectory()).find(
      (lineage) => lineage.name === 'fresh',
    );
    for (const file of fresh!.files)
      await db.pool.query(
        file.sql
          .replaceAll('"public".', `"${schema}".`)
          .replace(/(?<![\w"])public\./g, `"${schema}".`)
          .replaceAll("search_path TO 'public'", `search_path TO '${schema}'`),
      );
    invoices = new InvoicesService(db);
    ustva = new UstvaService(db);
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
      ['1800', '10000', '4336', '4400'].includes(String(a.account_number)),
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
      name: 'Synthetic Seller UG',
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
      name: 'Synthetic Commerce Limited',
      street: 'Barrow Street 1',
      zip: 'D04 E5W5',
      city: 'Dublin',
      country: 'IE',
      tax_id: GOOGLE_VAT,
    });
  }, 120000);

  afterAll(async () => {
    await db?.onModuleDestroy();
    if (admin) {
      await admin.pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.onModuleDestroy();
    }
  });

  const as = <T>(fn: () => Promise<T>) => runWithTenant(owner, fn);
  const draft = (net: string, month: string) =>
    as(() =>
      invoices.create(
        {
          idempotency_key: randomUUID(),
          contact_id: customer,
          seller_contact_id: seller,
          issue_date: '2026-12-01',
          payment_terms: { kind: 'relative', anchor: 'issue_date', days: 14 },
          document_settings: {
            service_timing: { mode: 'month', month },
          },
          items: [
            {
              name: `App-Verkäufe ${month}`,
              description: 'Vermittelte App-Verkäufe',
              quantity: '1',
              unit: 'Stk',
              net_price_eur: net,
              tax_rate: '0',
              tax_exemption_reason:
                'Reverse Charge: Steuerschuldnerschaft des Leistungsempfängers',
            },
          ],
        } as never,
        'owner@synthetic.invalid',
      ),
    ).catch((e: { fields?: unknown }) => {
      throw new Error(JSON.stringify(e.fields ?? e));
    });
  const error = async (promise: Promise<unknown>) => {
    try {
      await promise;
    } catch (e) {
      return (e as { getResponse?: () => unknown }).getResponse?.() ?? e;
    }
    throw new Error('expected rejection');
  };

  it('stellt die Rechnung als PDF aus und bucht 10000 an 4336 im Fall eu-b2b-service', async () => {
    const created = await draft('310.25', '2026-11');
    expect(
      await error(
        as(() =>
          invoices.finalize(created.id, 'owner@synthetic.invalid', {
            format: 'pdf',
            business_case: 'domestic-standard',
            recipient_consent: true,
          }),
        ),
      ),
    ).toMatchObject({ error: expect.any(String) });
    expect(
      await error(
        as(() =>
          invoices.finalize(created.id, 'owner@synthetic.invalid', {
            format: 'xrechnung',
            business_case: 'eu-reverse-charge',
          }),
        ),
      ),
    ).toMatchObject({ error: 'invalid_invoice_format_options' });

    const issued = await as(() =>
      invoices.finalize(created.id, 'owner@synthetic.invalid', {
        format: 'pdf',
        business_case: 'eu-reverse-charge',
      }),
    );
    expect(issued).toMatchObject({
      status: 'final',
      invoice_format: 'pdf',
      pdf_business_case: 'eu-reverse-charge',
      pdf_recipient_consent: false,
      tax_total: 0,
      gross_total: 3102500,
      document_settings: {
        tax_regime: 'reverse_charge_eu',
        tax_exemption_reason: REVERSE_CHARGE_STATEMENT,
      },
    });
    const pdf = await as(() => invoices.getPdf(created.id));
    expect(pdf.buffer.subarray(0, 5).toString()).toBe('%PDF-');

    const legs = await db.pool.query(
      `SELECT b.posting_kind,d.number debit,c.number credit,b.amount::bigint amount,b.tax_amount::bigint tax,b.tax_category,b.tax_subcase,b.tax_rate,b.tax_context,b.booking_date::text
       FROM bookings b JOIN chart_of_accounts d ON d.id=b.coa_id JOIN chart_of_accounts c ON c.id=b.counter_coa_id
       WHERE b.invoice_id=$1 ORDER BY b.posting_kind`,
      [created.id],
    );
    expect(legs.rows).toEqual([
      expect.objectContaining({
        posting_kind: 'invoice-revenue',
        debit: '10000',
        credit: '4336',
        amount: '3102500',
        tax: '0',
        tax_category: 'eu-b2b-service',
        tax_subcase: 'section-18b-no-2',
        tax_rate: null,
        booking_date: '2026-11-30',
        tax_context: expect.objectContaining({
          vat_id: GOOGLE_VAT,
          customer_country: 'IE',
          tax_country: 'IE',
          reporting_scheme: 'ustva-zm',
        }),
      }),
    ]);

    const sums = await as(() => ustva.preview('2026-Q4', 'soll', true));
    expect(sums.blocking_issues).toEqual([]);
    expect(sums.kz21_eu_b2b_service_basis).toBe(3102500);
    const zm = zmReport(sums);
    expect(zm.blocked).toBe(false);
    expect(zm.lines).toEqual([
      expect.objectContaining({
        vat_id: GOOGLE_VAT,
        value: '310',
        kennzeichen_sonstige_leistung: '1',
      }),
    ]);

    // Payment settles the receivable only: Kz 21 and ZM stay unchanged.
    await as(() =>
      invoices.addPayment(
        created.id,
        { amount_eur: '310.25', paid_at: '2026-12-05' },
        'owner@synthetic.invalid',
      ),
    );
    const payment = await db.pool.query(
      `SELECT d.number debit,c.number credit,b.tax_category,b.tax_amount::bigint tax FROM bookings b
       JOIN chart_of_accounts d ON d.id=b.coa_id JOIN chart_of_accounts c ON c.id=b.counter_coa_id
       WHERE b.invoice_id=$1 AND b.posting_kind='invoice-payment'`,
      [created.id],
    );
    expect(payment.rows).toEqual([
      {
        debit: '1800',
        credit: '10000',
        tax_category: 'eu-b2b-service',
        tax: '0',
      },
    ]);
    const after = await as(() => ustva.preview('2026-Q4', 'soll', true));
    expect(after.blocking_issues).toEqual([]);
    expect(after.kz21_eu_b2b_service_basis).toBe(3102500);
    const ist = await as(() => ustva.preview('2026-Q4', 'ist', true));
    expect(ist.blocking_issues).toEqual([]);
    expect(ist.kz21_eu_b2b_service_basis).toBe(3102500);

    // The cash statement takes the payment on the revenue account.
    await db.pool.query(
      "UPDATE bookings SET status='posted' WHERE invoice_id=$1",
      [created.id],
    );
    const euer = await as(() =>
      new EuerService(db, new LegalFormsService(db)).getEuer(2026),
    );
    expect(euer.blocking_issues).toEqual([]);
    expect(euer.einnahmen).toEqual([
      expect.objectContaining({ account: '4336', amount: 3102500 }),
    ]);
  });

  it('sperrt Storno und Gutschrift einer Reverse-Charge-Rechnung ausdrücklich', async () => {
    const created = await draft('4.56', '2026-10');
    await as(() =>
      invoices.finalize(created.id, 'owner@synthetic.invalid', {
        format: 'pdf',
        business_case: 'eu-reverse-charge',
      }),
    );
    expect(
      await error(
        as(() =>
          invoices.update(
            created.id,
            { status: 'cancelled', cancel_reason: 'Testfall' },
            'owner@synthetic.invalid',
          ),
        ),
      ),
    ).toMatchObject({ error: 'eu_reverse_charge_correction_unsupported' });
    const legs = await db.pool.query(
      'SELECT count(*)::int n FROM bookings WHERE invoice_id=$1',
      [created.id],
    );
    expect(legs.rows[0]).toEqual({ n: 1 });
  });

  it('sperrt eine Reverse-Charge-Rechnung ohne USt-IdNr. des Empfängers', async () => {
    await db.pool.query(
      "UPDATE company_details SET tax_id='' WHERE contact_id=$1",
      [customer],
    );
    try {
      const created = await draft('4.56', '2026-10');
      expect(
        await error(
          as(() =>
            invoices.finalize(created.id, 'owner@synthetic.invalid', {
              format: 'pdf',
              business_case: 'eu-reverse-charge',
            }),
          ),
        ),
      ).toMatchObject({
        error: 'eu_reverse_charge_requirements',
        issues: [expect.objectContaining({ path: 'buyer_snapshot.tax_id' })],
      });
      const row = await db.pool.query(
        'SELECT status,number FROM invoices WHERE id=$1',
        [created.id],
      );
      expect(row.rows[0]).toMatchObject({ status: 'draft' });
    } finally {
      await db.pool.query(
        'UPDATE company_details SET tax_id=$2 WHERE contact_id=$1',
        [customer, GOOGLE_VAT],
      );
    }
  });
});
