import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AnnualClosing } from '../annual-accounts/closing';
import { AssetsService } from '../assets/assets.service';
import { BilanzService } from '../bilanz/bilanz.service';
import { BookingsService } from '../bookings/bookings.service';
import { runWithTenant, type TenantContext } from '../common/tenant';
import { DatabaseService } from '../database/database.service';
import { loadMigrationLineages } from '../database/migration-lineage';
import { devTestDatabaseUrl } from '../database/testing/dev-database';
import { DocumentsService } from '../documents/documents.service';
import { LegalFormsService } from '../legal-forms/legal-forms.service';
import { toMinor } from '../money';
import { commitPeriodLock, inspectPeriodLock } from '../periods/period-lock';
import { PeriodsService } from '../periods/periods.service';
import { SkrService } from '../skr/skr.service';
import { AnnualBookingsService } from './annual-bookings.service';
import { AnnualService } from './annual.service';
import { ClosingsService } from './closings.service';

const PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 10 10]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n',
);
const EXCHANGE = {
  tax_category: 'non-taxable-outside-exchange',
  tax_subcase: 'other-non-exchange',
  tax_rate_status: 'not-applicable',
  tax_rate: null,
  input_tax_deduction: 'not-applicable',
  tax_context: { reason: 'Synthetischer Vorgang ohne Leistungsaustausch' },
} as const;
const SHARES = {
  ...EXCHANGE,
  tax_subcase: 'share-capital-contribution',
  tax_context: {},
} as const;
const NO_VAT = {
  tax_category: 'domestic-purchase',
  tax_rate_status: 'not-applicable',
  tax_rate: null,
  tax_amount_eur: 0,
  input_tax_deduction: 'not-deductible',
} as const;

/** One year of a small UG from the first entry to the last submission,
 * through the real services and SQL in a test-owned schema. The fiscal year
 * ends in November 2026, so its last month can be locked. */
describe('annual closing on PostgreSQL', () => {
  const schema = 'annual_' + randomUUID().replaceAll('-', '');
  const previousEnv = { ...process.env };
  const tenant = randomUUID();
  const context: TenantContext = {
    tenantId: tenant,
    email: 'closing@synthetic.invalid',
    role: 'owner',
  };
  const year = { year: 2026 };
  let admin: DatabaseService;
  let db: DatabaseService;
  let directory: string;
  let forms: LegalFormsService;
  let bookings: BookingsService;
  let documents: DocumentsService;
  let assets: AssetsService;
  let closings: ClosingsService;
  let entries: AnnualBookingsService;

  const as = <T>(fn: () => Promise<T>) => runWithTenant(context, fn);
  const failure = (promise: Promise<unknown>) =>
    promise.then(
      () => ({ error: 'ok' }),
      (e: Error & { getResponse?: () => Record<string, unknown> }) =>
        e.getResponse?.() ?? { error: e.message },
    ) as Promise<Record<string, unknown>>;
  const account = async (number: string) => {
    await db.pool.query(
      `INSERT INTO chart_of_accounts(id,tenant_id,framework,number,name) VALUES($1,$2,'04',$3,$3)
       ON CONFLICT (tenant_id,framework,number) DO NOTHING`,
      [randomUUID(), tenant, number],
    );
    const { rows } = await db.pool.query<{ id: string }>(
      'SELECT id FROM chart_of_accounts WHERE tenant_id=$1 AND number=$2',
      [tenant, number],
    );
    return rows[0].id;
  };
  const contact = async (name: string) => {
    const id = randomUUID();
    await db.pool.query(
      `INSERT INTO contacts(id,tenant_id,display_name) VALUES($1,$2,$3)`,
      [id, tenant, name],
    );
    return id;
  };
  const document = (date: string) =>
    documents.create(
      { date, number: randomUUID().slice(0, 8), info: 'Testbeleg' },
      {
        filename: `${randomUUID()}.pdf`,
        buffer: Buffer.concat([PDF, Buffer.from(`%${randomUUID()}\n`)]),
      },
    );
  const book = async (
    date: string,
    debit: string,
    credit: string,
    amount: number,
    more: object = EXCHANGE,
  ) =>
    bookings.create(
      {
        type: 'entry',
        booking_date: date,
        coa_id: await account(debit),
        counter_coa_id: await account(credit),
        amount_eur: amount,
        currency: 'EUR',
        posting_kind: 'manual',
        document_id: (await document(date)).id,
        ...more,
      },
      context.email,
    );
  const lock = (period: string) =>
    db.transaction(async (tx) => {
      const { preview } = await inspectPeriodLock(tx, tenant, period);
      expect(preview.blocking_issues).toEqual([]);
      return commitPeriodLock(
        tx,
        tenant,
        period,
        {
          version: 'period-lock-v1',
          expected_fingerprint: preview.fingerprint,
          idempotency_key: randomUUID(),
        },
        context.email,
      );
    });
  const state = async () => {
    const data = await closings.year(year);
    if (!data.supported || !('taxes' in data)) throw new Error('unsupported');
    return data;
  };

  const confirm = async (
    which: (item: { before_taxes: boolean }) => boolean,
  ) => {
    for (const item of (await state()).items)
      if (item.check === 'person' && item.status === 'open' && which(item))
        await closings.saveItem(year, {
          key: item.key,
          status: 'done',
          fingerprint: item.fingerprint,
        });
  };
  const count = async () => {
    const { rows } = await db.pool.query<Record<string, number>>(
      `SELECT (SELECT count(*)::int FROM bookings) AS bookings,
        (SELECT count(*)::int FROM documents) AS documents,
        (SELECT count(*)::int FROM accounting_periods WHERE locked) AS locked`,
    );
    return { ...rows[0], files: (await readdir(directory)).length };
  };

  beforeAll(async () => {
    const target = devTestDatabaseUrl();
    admin = new DatabaseService(target);
    await admin.check();
    await admin.pool.query(`CREATE SCHEMA "${schema}"`);
    const url = new URL(target);
    url.searchParams.set('options', `-c search_path=${schema}`);
    db = new DatabaseService(url.toString());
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
    directory = await mkdtemp(join(tmpdir(), 'va-closing-'));
    process.env.DOCUMENT_STORAGE = 'local';
    process.env.UPLOAD_DIR = directory;
    await db.pool.query('INSERT INTO tenants(id,name) VALUES($1,$2)', [
      tenant,
      'TEST Abschluss UG',
    ]);
    forms = new LegalFormsService(db);
    bookings = new BookingsService(db, forms);
    documents = new DocumentsService(db);
    assets = new AssetsService(db, new BilanzService(db));
    const annual = new AnnualService(db, forms);
    closings = new ClosingsService(db, annual);
    entries = new AnnualBookingsService(
      db,
      annual,
      documents,
      new SkrService(db),
      bookings,
    );
    const own = await contact('TEST Abschluss UG');
    const holder = await contact('Kim Beispiel');
    await db.pool.query(
      `INSERT INTO contact_type_links(tenant_id,contact_id,type) VALUES($1,$2,'own')`,
      [tenant, own],
    );
    for (const id of [own, holder])
      await db.pool.query(
        `INSERT INTO contact_addresses(id,tenant_id,contact_id,kind,street,zip,city,country)
         VALUES($1,$2,$3,'billing','Testweg 1','10115','Berlin','DE')`,
        [randomUUID(), tenant, id],
      );
    await as(async () => {
      await forms.save({
        valid_from: '2026-01-05',
        legal_form: 'ug',
        founded_on: '2026-01-05',
        fiscal_year_start_month: 12,
        share_capital: 1000,
        vat_status: 'regular',
        vat_method: 'soll',
        vat_period: 'yearly',
        registered_office: 'Berlin',
        register_court: 'Berlin',
        register_type: 'HRB',
        register_number: '1',
        tax_office: 'Berlin',
        municipality: 'Berlin',
        federal_state: 'BE',
        trade_tax_rate: 410,
        management: [{ name: 'Kim Beispiel' }],
      } as never);
      await forms.createPartner({
        role: 'shareholder',
        name: 'Kim Beispiel',
        contact_id: holder,
        contribution: 1000,
        joined_on: '2026-01-05',
      } as never);
    });
  }, 120000);

  afterAll(async () => {
    await db?.onModuleDestroy();
    if (admin) {
      await admin.pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.onModuleDestroy();
    }
    if (directory) await rm(directory, { recursive: true, force: true });
    process.env = previousEnv;
  });

  it('books an asset without VAT from two entries and names a wrong amount', async () => {
    await as(async () => {
      await book('2026-01-05', '1298', '2900', 1000, SHARES);
      await book('2026-01-05', '1800', '1298', 1000, {
        ...SHARES,
        posting_kind: 'payment',
      });
      await book('2026-11-02', '1800', '4970', 20000);
      const device = await book('2026-11-05', '670', '1800', 300, NO_VAT);
      const shipping = await book('2026-11-06', '670', '1800', 15.5, NO_VAT);
      await lock('2026-01');
      await lock('2026-11');
      const empty = (await state()).items.find(
        (i) => i.key === 'asset_additions',
      );
      expect(empty?.missing[0]).toMatch(
        /^Auf 670 stehen 315,50\s€, im Anlagenverzeichnis 0,00\s€\./,
      );
      await new PeriodsService(db).unlock(
        '2026-11',
        context.email,
        'Anlage erfassen',
      );
      const item = {
        name: 'Gebrauchtes Gerät',
        acquired_at: '2026-11-05',
        method: 'gwg',
        booking_id: device.id,
        fixed_asset_coa_id: await account('670'),
        depreciation_coa_id: await account('6260'),
        movable_asset: true,
        independently_usable: true,
      };
      expect(
        await failure(assets.preview({ ...item, cost_eur: 315.5 })),
      ).toMatchObject({
        error: 'asset_acquisition_mismatch',
        booked_eur: '300.00',
        expected_eur: '315.50',
        difference_eur: '-15.50',
      });
      const whole = {
        ...item,
        cost_eur: 315.5,
        extra_booking_ids: [shipping.id],
      };
      const { schedule } = await assets.preview(whole);
      expect(schedule.map((r) => r.amount)).toEqual([toMinor(315.5)]);
      const asset = await assets.create(whole);
      expect(asset.extra_booking_ids).toEqual([shipping.id]);
      await assets.runDepreciation(asset.id, 2026);
    });
  }, 60000);

  it('books costs, taxes and reserve into the locked month in one step', async () => {
    await as(async () => {
      const { questions } = await state();
      const answers: Record<string, unknown> = {
        tax_number: '1121081508150',
        tax_office_number: '1121',
        business: 'Entwicklung von Software',
        closing_costs: 500,
      };
      for (const q of questions)
        if (q.type === 'yes_no') answers[q.key] = false;
        else if (q.type !== 'text') answers[q.key] ??= 0;
      await closings.saveInput(year, { kind: 'answers', data: answers });
      for (const kind of ['deferrals', 'adjustments'] as const)
        await closings.saveInput(year, { kind, data: { items: [] } });
      await lock('2026-11');
      await confirm((i) => i.before_taxes);

      const before = await count();
      expect(await failure(entries.bookAll(year, ''))).toMatchObject({
        error: 'period_reason_required',
      });
      expect(await count()).toEqual(before);

      const shown = (await state()).proposals!.map(
        (p) => `${p.key}:${p.amount}`,
      );
      expect(
        await failure(entries.bookAll(year, 'Abschluss', ['costs:1'])),
      ).toMatchObject({ error: 'closing_proposals_changed' });
      expect(await count()).toEqual(before);

      const { booked, months } = await entries.bookAll(
        year,
        'Abschluss',
        shown.slice(0, 1),
      );
      expect(months).toEqual(['2026-11']);
      expect(booked.map((b) => `${b.debit}/${b.credit}`)).toEqual([
        '6827/3095',
        '7610/3035',
        '7600/3040',
        '7608/3040',
        '7765/2930',
      ]);
      const after = await state();
      expect(after.proposals).toEqual([]);
      expect(
        after.items.filter((i) => i.before_taxes && i.status === 'open'),
      ).toEqual([]);
      const { rows } = await db.pool.query<{ reason: string }>(
        `SELECT reason FROM audit_events WHERE tenant_id=$1 AND action='closing.book'`,
        [tenant],
      );
      expect(rows).toEqual([{ reason: 'Abschluss' }]);
      expect(
        (await new PeriodsService(db).list()).find(
          (p) => p.period === '2026-11',
        ),
      ).toMatchObject({ locked: true, note: 'Abschluss' });
      expect(await failure(entries.bookAll(year, 'Noch einmal'))).toMatchObject(
        { error: 'closing_nothing_to_book' },
      );

      // A later correction replaces what is booked, in the same single step.
      const equity = async () =>
        ((await state()) as Pick<AnnualClosing, 'statements'>).statements
          .equity;
      const figures = await equity();
      const answer = async (closing_costs: number) => {
        await closings.saveInput(year, {
          kind: 'answers',
          data: { ...answers, closing_costs },
        });
        await confirm((i) => i.before_taxes);
        return (await entries.bookAll(year, 'Korrektur')).booked.map(
          (b) => `${b.debit}/${b.credit}`,
        );
      };
      expect(await answer(700)).toEqual([
        '6827/3095',
        '7610/3035',
        '7600/3040',
        '7608/3040',
        '7765/2930',
      ]);
      expect((await state()).proposals).toEqual([]);
      expect(await equity()).not.toEqual(figures);
      await answer(500);
      expect(await equity()).toEqual(figures);
    });
  }, 60000);

  it('freezes only what can be signed and hands everything in', async () => {
    await as(async () => {
      await closings.saveInput(year, {
        kind: 'resolution',
        data: {
          prepared_on: '2026-12-10',
          adopted_on: '2026-12-12',
          place: 'Berlin',
          other_reserves: 0,
          distribution: 0,
        },
      });
      await confirm(() => true);
      const ready = await state();
      expect(ready.items.filter((i) => i.status === 'open')).toEqual([]);

      // An original that is gone blocks the version, so the list names it.
      const { rows } = await db.pool.query<{ id: string; path: string }>(
        `SELECT d.id, d.path FROM documents d JOIN booking_documents l
           ON l.tenant_id=d.tenant_id AND l.document_id=d.id
         WHERE d.tenant_id=$1 ORDER BY d.created_at LIMIT 1`,
        [tenant],
      );
      await db.pool.query(`UPDATE documents SET path='' WHERE id=$1`, [
        rows[0].id,
      ]);
      const broken = await state();
      expect(broken.accounts_ready).toBe(false);
      expect(broken.items.find((i) => i.key === 'bookings')).toMatchObject({
        status: 'open',
      });
      await db.pool.query(`UPDATE documents SET path=$2 WHERE id=$1`, [
        rows[0].id,
        rows[0].path,
      ]);

      const frozen = await closings.create({
        ...year,
        reason: 'Jahresabschluss 2026',
        decisions: [],
      });
      expect(frozen.snapshot.blocking_issues).toEqual([]);
      await closings.addEvent(frozen.id, {
        type: 'approved_preparation',
        document_id: (await document('2026-12-12')).id,
        reference: 'Test',
        note: 'Unterschrieben',
      });
      const signed = await state();
      const packages = signed.closing!.packages.filter((p) => p.needed);
      expect(packages.map((p) => [p.key, p.missing])).toEqual(
        packages.map((p) => [p.key, []]),
      );
      expect(signed.submission_ready).toBe(true);
      // Nothing is sent once the books no longer say what was signed.
      const send = () =>
        db.db.transaction((tx) =>
          closings.assertSubmittable(tx, frozen.id, packages[0].key),
        );
      await send();
      const [entry] = (
        await db.pool.query<{ id: string; path: string }>(
          `SELECT id, path FROM documents WHERE id=$1`,
          [rows[0].id],
        )
      ).rows;
      await db.pool.query(`UPDATE documents SET path='' WHERE id=$1`, [
        entry.id,
      ]);
      expect(await failure(send())).toMatchObject({ error: 'closing_stale' });
      await db.pool.query(`UPDATE documents SET path=$2 WHERE id=$1`, [
        entry.id,
        entry.path,
      ]);
      await send();
      for (const pack of packages) {
        await closings.submit(frozen.id, {
          package: pack.key,
          submitted_on: '2026-12-15',
          document_id: (await document('2026-12-15')).id,
        });
      }
      expect((await state()).next).toBeNull();
    });
  }, 60000);
});
