import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { AuthContext } from '../auth/auth.types';
import { runWithTenant } from '../common/tenant';
import { DatabaseService } from '../database/database.service';
import { loadMigrationLineages } from '../database/migration-lineage';
import { UstvaService } from '../ustva/ustva.service';
import { LegalFormsService } from '../legal-forms/legal-forms.service';
import { EuerService } from '../euer/euer.service';
import { seedInvoiceParty } from './invoice-fixtures.testing';
import { InvoiceTemplatesService } from './invoice-templates.service';
import { InvoicesService } from './invoices.service';

const TARGET = 'postgres://postgres@127.0.0.1:55436/vibeaccounting_dev';

/** Quote, invoice, payment and cancellation of a small business (§ 19 UStG)
 * through the real services, SQL and migrations in a test-owned schema. */
describe('small business invoice on PostgreSQL', () => {
  const schema = 'small_biz_' + randomUUID().replaceAll('-', '');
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
      ['1800', '10000', '4185', '4400'].includes(String(a.account_number)),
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

  afterAll(async () => {
    await db?.onModuleDestroy();
    if (admin) {
      await admin.pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.onModuleDestroy();
    }
  });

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
  const setting = async (id: string) =>
    (
      await db.pool.query(
        'SELECT document_settings, seller_snapshot FROM invoices WHERE id=$1',
        [id],
      )
    ).rows[0] as {
      document_settings: { tax_regime?: string } | null;
      seller_snapshot: Record<string, unknown>;
    };
  const profile = (valid_from: string, vat: string, method = 'ist') =>
    db.pool.query(
      `INSERT INTO company_profiles(id,tenant_id,valid_from,legal_form,activity,profit_method,vat_status,vat_method,vat_period,created_by,updated_by)
       VALUES($1,$2,$3,'sole_trader','commercial','euer',$4,$5,'quarterly','t','t')`,
      [randomUUID(), owner.tenantId, valid_from, vat, method],
    );

  it('bleibt ohne Profil gesperrt und unverändert', async () => {
    const created = await as(() =>
      invoices.create(input('100', '2026-12-01'), actor),
    );
    const stored = await setting(created.id);
    expect(stored.document_settings).toBeNull();
    expect(stored.seller_snapshot.tax_method).toBe('soll');
    await expect(
      as(() => invoices.finalize(created.id, actor, { format: 'zugferd' })),
    ).rejects.toMatchObject({ status: 422 });
  });

  it('stellt aus, bucht 4185, zählt nicht in die Voranmeldung und in die EÜR', async () => {
    await profile('2026-01-01', 'small_business');
    // Paid before the service: no advance account with a tax rate is touched.
    const created = await as(() =>
      invoices.create(input('300', '2026-12-20'), actor),
    );
    expect((await setting(created.id)).document_settings).toMatchObject({
      tax_regime: 'small_business',
      tax_exemption_reason: 'Steuerfrei nach § 19 UStG (Kleinunternehmer).',
    });
    const issued = await as(() => invoices.finalize(created.id, actor, pdf));
    expect(issued).toMatchObject({ status: 'final', gross_total: 3000000 });
    await as(() =>
      invoices.addPayment(
        created.id,
        { amount_eur: '300', paid_at: '2026-12-05' },
        actor,
      ),
    );
    const legs = await db.pool.query(
      `SELECT b.posting_kind,d.number debit,c.number credit,b.tax_category,b.tax_rate
       FROM bookings b JOIN chart_of_accounts d ON d.id=b.coa_id JOIN chart_of_accounts c ON c.id=b.counter_coa_id
       WHERE b.invoice_id=$1 ORDER BY b.posting_kind`,
      [created.id],
    );
    expect(legs.rows).toEqual([
      {
        posting_kind: 'invoice-payment',
        debit: '1800',
        credit: '10000',
        tax_category: 'small-business-sale',
        tax_rate: null,
      },
      {
        posting_kind: 'invoice-revenue',
        debit: '10000',
        credit: '4185',
        tax_category: 'small-business-sale',
        tax_rate: null,
      },
    ]);
    const sums = await as(() => ustva.preview('2026-Q4', 'ist', true));
    expect(sums.blocking_issues).toEqual([]);
    expect(sums).toMatchObject({ kz83_balance: 0, exempt_review_sum: 0 });

    await db.pool.query(
      "UPDATE bookings SET status='posted', posted_at=now() WHERE invoice_id=$1",
      [created.id],
    );
    const euer = await as(() =>
      new EuerService(db, new LegalFormsService(db)).getEuer(2026),
    );
    expect(euer.blocking_issues).toEqual([]);
    expect(euer.einnahmen).toEqual([
      expect.objectContaining({ account: '4185', amount: 3000000 }),
    ]);
    expect(euer.form?.lines).toEqual([
      expect.objectContaining({ line: 12, amount: 3000000 }),
    ]);
    expect(euer.ten_day_rule).toEqual([]);
  });

  it('weist keine Steuer aus, auch nicht aus einer alten Vorlage', async () => {
    const taxed = await as(() =>
      invoices.create(input('100', '2026-12-01', '19'), actor),
    );
    await expect(
      as(() => invoices.finalize(taxed.id, actor, { format: 'zugferd' })),
    ).rejects.toMatchObject({
      response: { error: 'small_business_taxed_line' },
    });
    const templates = new InvoiceTemplatesService(db, invoices);
    const template = await as(() =>
      templates.create(
        {
          idempotency_key: randomUUID(),
          name: 'Beratung',
          contact_id: customer,
          payment_terms: {
            kind: 'relative',
            anchor: 'issue_date',
            days: 14,
          },
          items: [
            {
              name: 'Beratung',
              description: 'Beratung im Monat',
              quantity: '1',
              unit: 'Stk',
              net_price_eur: '100',
              tax_rate: '19',
              service_period: { kind: 'month', offset: 0 },
            },
          ],
        } as never,
        actor,
      ),
    );
    const copy = await as(() =>
      templates.createDraft(
        template.id,
        {
          idempotency_key: randomUUID(),
          expected_version: template.version,
          month: '2026-12',
          seller_contact_id: seller,
          issue_date: '2026-12-01',
          delivery_date: '2026-12-01',
        },
        actor,
      ),
    );
    expect(copy).toMatchObject({ tax_total: 0, gross_total: 1000000 });
    expect((await setting(copy.id)).document_settings?.tax_regime).toBe(
      'small_business',
    );
    // The company is completed before the invoice goes out.
    await db.pool.query(
      "UPDATE company_profiles SET legal_form='registered_merchant', registered_office='Potsdam' WHERE tenant_id=$1",
      [owner.tenantId],
    );
    await as(() => invoices.finalize(copy.id, actor, pdf));
    expect((await setting(copy.id)).seller_snapshot.letterhead).toContain(
      'Sitz: Potsdam',
    );
    await db.pool.query(
      "UPDATE company_profiles SET legal_form='sole_trader', registered_office='' WHERE tenant_id=$1",
      [owner.tenantId],
    );
  });

  it('rechnet eine Leistung vor dem ersten Stand des Profils ab', async () => {
    const start = (day: string) =>
      db.pool.query(
        'UPDATE company_profiles SET valid_from=$2 WHERE tenant_id=$1',
        [owner.tenantId, day],
      );
    await start('2026-12-02');
    const created = await as(() =>
      invoices.create(input('40', '2026-12-01'), actor),
    );
    expect(
      await as(() => invoices.finalize(created.id, actor, pdf)),
    ).toMatchObject({ status: 'final' });
    await start('2026-01-01');
  });

  it('storniert eine unbezahlte Rechnung und erlaubt PDF über 250 €', async () => {
    const created = await as(() =>
      invoices.create(input('800', '2026-12-01'), actor),
    );
    await as(() => invoices.finalize(created.id, actor, pdf));
    await as(() => invoices.update(created.id, { status: 'cancelled' }, actor));
    const sum = await db.pool.query(
      'SELECT sum(amount)::int s, count(*)::int n FROM bookings WHERE invoice_id=$1',
      [created.id],
    );
    expect(sum.rows[0]).toEqual({ s: 0, n: 2 });
  });

  it('nennt die Befreiung im Angebot und in der Rechnung daraus', async () => {
    const quote = await as(() =>
      invoices.create(input('50', '2026-12-01'), actor, 'quote'),
    );
    expect((await setting(quote.id)).document_settings?.tax_regime).toBe(
      'small_business',
    );
    const converted = await as(() =>
      invoices.convertToInvoice(quote.id, actor),
    );
    expect((await setting(converted.id)).document_settings?.tax_regime).toBe(
      'small_business',
    );
  });

  it('nimmt nach dem Wechsel die Methode des Profils und sperrt die alte Regel', async () => {
    await profile('2026-12-10', 'regular');
    const taxed = input('10', '2026-12-12', '19') as { issue_date: string };
    taxed.issue_date = '2026-12-12';
    const created = await as(() => invoices.create(taxed as never, actor));
    const stored = await setting(created.id);
    expect(stored.seller_snapshot.tax_method).toBe('ist');
    expect(stored.document_settings).toBeNull();
    const late = await as(() =>
      invoices.create(input('10', '2026-12-12'), actor),
    );
    await expect(
      as(() => invoices.finalize(late.id, actor, { format: 'zugferd' })),
    ).rejects.toMatchObject({
      response: { error: 'small_business_profile_required' },
    });
  });
});
