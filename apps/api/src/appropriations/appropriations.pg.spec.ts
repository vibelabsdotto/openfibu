import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BilanzService } from '../bilanz/bilanz.service';
import { BookingsService } from '../bookings/bookings.service';
import { runWithTenant, type TenantContext } from '../common/tenant';
import { DatabaseService } from '../database/database.service';
import { loadMigrationLineages } from '../database/migration-lineage';
import { DocumentsService } from '../documents/documents.service';
import { LegalFormsService } from '../legal-forms/legal-forms.service';
import { toMinor } from '../money';
import { commitPeriodLock, inspectPeriodLock } from '../periods/period-lock';
import { PeriodsService } from '../periods/periods.service';
import { AppropriationsService } from './appropriations.service';
import type { AppropriationPreviewDto } from './dto';

const TARGET = 'postgres://postgres@127.0.0.1:55436/vibeaccounting_dev';
const PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 10 10]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n',
);

/** Proposal, booking, month lock and reversal through the real services and
 * SQL, in a test-owned schema. The fiscal year ends in November 2026, so its
 * last month can be locked. */
describe('appropriation of the result on PostgreSQL', () => {
  const schema = 'appropriation_' + randomUUID().replaceAll('-', '');
  const previousEnv = { ...process.env };
  const [kg, ug] = [randomUUID(), randomUUID()];
  let admin: DatabaseService;
  let db: DatabaseService;
  let directory: string;
  let forms: LegalFormsService;
  let bookings: BookingsService;
  let service: AppropriationsService;

  const context = (tenantId: string): TenantContext => ({
    tenantId,
    email: `${tenantId}@synthetic.invalid`,
    role: 'owner',
  });
  const as = <T>(tenant: string, fn: () => Promise<T>) =>
    runWithTenant(context(tenant), fn);
  const code = (promise: Promise<unknown>) =>
    promise.then(
      () => 'ok',
      (e: Error & { getResponse?: () => { error?: string } }) =>
        e.getResponse?.().error ?? e.message,
    );
  const account = async (tenant: string, number: string) => {
    const id = randomUUID();
    await db.pool.query(
      `INSERT INTO chart_of_accounts(id,tenant_id,framework,number,name) VALUES($1,$2,'04',$3,$3)
       ON CONFLICT (tenant_id,framework,number) DO NOTHING`,
      [id, tenant, number],
    );
    const found = await db.pool.query<{ id: string }>(
      'SELECT id FROM chart_of_accounts WHERE tenant_id=$1 AND number=$2',
      [tenant, number],
    );
    return found.rows[0].id;
  };
  /** A bank receipt or payment without tax, with its original. */
  const move = async (
    tenant: string,
    date: string,
    debit: string,
    credit: string,
    amount: number,
    reason = 'Synthetischer Vorgang ohne Leistungsaustausch',
  ) =>
    as(tenant, async () => {
      const document = await new DocumentsService(db).create(
        { date, number: randomUUID().slice(0, 8), info: 'Testbeleg' },
        {
          filename: `${randomUUID()}.pdf`,
          buffer: Buffer.concat([PDF, Buffer.from(`%${randomUUID()}\n`)]),
        },
      );
      return bookings.create(
        {
          type: 'entry',
          booking_date: date,
          coa_id: await account(tenant, debit),
          counter_coa_id: await account(tenant, credit),
          amount_eur: amount,
          currency: 'EUR',
          posting_kind: 'manual',
          document_id: document.id,
          tax_category: 'non-taxable-outside-exchange',
          tax_subcase: 'other-non-exchange',
          tax_rate_status: 'not-applicable',
          tax_rate: null,
          input_tax_deduction: 'not-applicable',
          tax_context: { reason },
        },
        context(tenant).email,
      );
    });
  const lock = (tenant: string, period: string) =>
    as(tenant, () =>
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
          context(tenant).email,
        );
      }),
    );
  const commit = async (
    input: AppropriationPreviewDto,
    document_id?: string,
    key = randomUUID(),
  ) => {
    const preview = await service.preview(input);
    expect(preview.blockers).toEqual([]);
    return service.create({
      ...input,
      expected_fingerprint: preview.fingerprint,
      idempotency_key: key,
      document_id,
    });
  };

  beforeAll(async () => {
    if (process.env.VA_ISO_DB !== TARGET)
      throw new Error('unsafe_test_database');
    admin = new DatabaseService(TARGET);
    await admin.check();
    await admin.pool.query(`CREATE SCHEMA "${schema}"`);
    const url = new URL(TARGET);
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
    directory = await mkdtemp(join(tmpdir(), 'va-appropriation-'));
    process.env.DOCUMENT_STORAGE = 'local';
    process.env.UPLOAD_DIR = directory;
    for (const tenant of [kg, ug])
      await db.pool.query(
        'INSERT INTO tenants(id,name) VALUES($1::uuid,$1::text)',
        [tenant],
      );
    forms = new LegalFormsService(db);
    bookings = new BookingsService(db, forms);
    service = new AppropriationsService(
      db,
      forms,
      new BilanzService(db),
      bookings,
    );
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

  it('KG: books the shares, undoes drafts and starts again', async () => {
    await as(kg, async () => {
      await forms.save({
        valid_from: '2025-12-01',
        legal_form: 'kg',
        fiscal_year_start_month: 12,
      });
      await forms.createPartner({
        role: 'general_partner',
        name: 'Vera',
        share_parts: 2,
      });
      await forms.createPartner({
        role: 'limited_partner',
        name: 'Kim',
        share_parts: 1,
        contribution: 10,
      });
    });
    await move(kg, '2026-11-10', '1800', '4970', 100);
    await as(kg, async () => {
      const first = await commit({ year: 2026 });
      expect(first.bookings.map((b) => [b.debit, b.credit, b.amount])).toEqual([
        ['7800', '2010', toMinor(66.67)],
        ['7800', '2500', toMinor(33.33)],
      ]);
      expect(first).toMatchObject({
        journal_status: 'pending',
        evidence_missing: true,
      });
      // The lines only change as a whole.
      expect(
        await code(
          bookings.delete(first.bookings[0].id, 'x@synthetic.invalid'),
        ),
      ).toBe('generated_draft_immutable');
      expect((await service.preview({ year: 2026 })).can_book).toBe(false);
      const undone = await service.reverse(first.id, 'Falscher Schlüssel');
      expect(undone).toMatchObject({ status: 'reversed', bookings: [] });
      expect(await code(service.reverse(first.id, 'Falscher Schlüssel'))).toBe(
        'already_reversed',
      );
      await commit({ year: 2026 });
      const report = await service.capitalAccounts({ year: 2026 }, true);
      expect(report.partners.map((p) => p.result_share)).toEqual([
        toMinor(66.67),
        toMinor(33.33),
      ]);
      expect(report.undistributed).toBe(0);
      // Nothing is posted yet, so the official report is still empty.
      expect((await service.capitalAccounts({ year: 2026 })).result).toBe(0);
    });
  });

  it('UG: reserve with the year, payout later, no double count, reversal', async () => {
    await as(ug, () =>
      forms.save({
        valid_from: '2025-12-01',
        legal_form: 'ug',
        share_capital: 1000,
        fiscal_year_start_month: 12,
      }),
    );
    await move(ug, '2026-11-10', '1800', '4970', 1000);
    const document = await as(ug, () =>
      new DocumentsService(db).create(
        { date: '2026-12-01', number: 'B-1', info: 'Beschluss' },
        { filename: 'beschluss.pdf', buffer: PDF },
      ),
    );
    const key = randomUUID();
    const annual = await as(ug, async () => {
      expect(
        await code(service.statements({ year: 2025 }, { full: false })),
      ).toBe('profile_missing_for_year');
      const preview = await service.preview({ year: 2026 });
      expect(preview.figures.max_distribution).toBe(toMinor(750));
      expect(
        await code(
          service.create({
            year: 2026,
            expected_fingerprint: '0'.repeat(64),
            idempotency_key: key,
          }),
        ),
      ).toBe('appropriation_changed');
      const record = await commit({ year: 2026 }, document.id, key);
      // The same key again returns the same record and books nothing.
      const again = await service.create({
        year: 2026,
        expected_fingerprint: preview.fingerprint,
        idempotency_key: key,
        document_id: document.id,
      });
      expect(again).toEqual(record);
      return record;
    });
    await lock(ug, '2026-11');
    await as(ug, async () => {
      expect((await service.record(annual.id)).journal_status).toBe('posted');
      const report = await service.statements({ year: 2026 });
      expect(report.issues).toEqual([]);
      expect(report.size_class.applied).toBe('micro');
      expect(report.liabilities.find((l) => l.key === 'l.A')).toMatchObject({
        amount: toMinor(1000),
        memos: [{ label: 'davon gesetzliche Rücklage', amount: toMinor(250) }],
      });
      // Next year starts with what is left, without any closing booking.
      expect((await service.statements({ year: 2027 })).figures).toMatchObject({
        result: 0,
        carry: toMinor(750),
      });

      const payout = await commit(
        {
          year: 2026,
          distribution: 400,
          resolved_on: '2026-12-15',
          payout_on: '2026-12-20',
        },
        document.id,
      );
      expect(payout.kind).toBe('distribution');
      expect(payout.bookings.map((b) => [b.credit, b.amount])).toEqual([
        ['3519', toMinor(294.5)],
        ['3760', toMinor(105.5)],
      ]);
      expect(
        (await service.preview({ year: 2026 })).figures.max_distribution,
      ).toBe(toMinor(350));
      expect((await service.preview({ year: 2027 })).figures.carry).toBe(
        toMinor(350),
      );

      expect(
        await code(service.reverse(annual.id, 'Beschluss aufgehoben')),
      ).toBe('later_appropriation');
      await service.reverse(payout.id, 'Beschluss aufgehoben');
      expect(
        await code(
          bookings.reverse(
            annual.bookings[0].id,
            'x@synthetic.invalid',
            'Beschluss aufgehoben',
          ),
        ),
      ).toBe('use_appropriation_reversal');
      // Posted lines stay. Their reversal belongs to the same fiscal year, so
      // the locked month has to be opened first.
      expect(
        await code(service.reverse(annual.id, 'Beschluss aufgehoben')),
      ).toBe('appropriation_month_locked');
      await new PeriodsService(db).unlock(
        '2026-11',
        'x@synthetic.invalid',
        'Beschluss aufgehoben',
      );
      const reversed = await service.reverse(annual.id, 'Beschluss aufgehoben');
      expect(reversed.bookings.map((b) => [b.status, b.amount])).toEqual([
        ['posted', toMinor(250)],
        ['draft', toMinor(-250)],
      ]);
      expect((await service.preview({ year: 2026 })).reserves[0].add).toBe(
        toMinor(250),
      );
      expect((await service.list({ year: 2026 })).data).toHaveLength(2);
    });
  });
});
