import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BilanzService } from '../bilanz/bilanz.service';
import { BookingsService } from '../bookings/bookings.service';
import { runWithTenant } from '../common/tenant';
import { DatabaseService } from '../database/database.service';
import { loadMigrationLineages } from '../database/migration-lineage';
import { DocumentsService } from '../documents/documents.service';
import { EuerService } from '../euer/euer.service';
import { LegalFormsService } from '../legal-forms/legal-forms.service';
import { ReceiptsService } from '../nonprofit/receipts.service';
import { ReservesService } from '../nonprofit/reserves.service';
import { SpheresService } from '../nonprofit/spheres.service';
import { NumberRangesService } from '../number-ranges/number-ranges.service';
import { CommunityService } from './community.service';
import { FeesService } from './fees.service';

const TARGET = 'postgres://postgres@127.0.0.1:55436/vibeaccounting_dev';

/** Association, cooperative and community of owners through the real services
 * and SQL, in a test-owned schema. */
describe('nonprofit and members on PostgreSQL', () => {
  const schema = 'members_' + randomUUID().replaceAll('-', '');
  const [club, coop, weg, city] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ];
  let admin: DatabaseService;
  let db: DatabaseService;
  let forms: LegalFormsService;
  let bookings: BookingsService;
  let spheres: SpheresService;
  let reserves: ReservesService;
  let receipts: ReceiptsService;
  let community: CommunityService;
  let fees: FeesService;
  let directory: string;
  const uploads = process.env.UPLOAD_DIR;

  const as = <T>(tenantId: string, fn: () => Promise<T>) =>
    runWithTenant(
      { tenantId, email: `${tenantId}@synthetic.invalid`, role: 'owner' },
      fn,
    );
  const code = (promise: Promise<unknown>) =>
    promise.then(
      () => 'ok',
      (e: { getResponse?: () => { error?: string } }) =>
        e.getResponse?.().error ?? 'unexpected',
    );
  const account = async (tenant: string, number: string, name = number) => {
    await db.pool.query(
      "INSERT INTO chart_of_accounts(id,tenant_id,framework,number,name) VALUES($1,$2,'04',$3,$4) ON CONFLICT DO NOTHING",
      [randomUUID(), tenant, number, name],
    );
    return (
      await db.pool.query<{ id: string }>(
        'SELECT id FROM chart_of_accounts WHERE tenant_id=$1 AND number=$2',
        [tenant, number],
      )
    ).rows[0].id;
  };
  const credits = async (tenant: string) =>
    (
      await db.pool.query<{ number: string; amount: string }>(
        `SELECT a.number, sum(b.amount) AS amount FROM bookings b
          JOIN chart_of_accounts a ON a.tenant_id=b.tenant_id AND a.id=b.counter_coa_id
          WHERE b.tenant_id=$1 GROUP BY a.number ORDER BY a.number`,
        [tenant],
      )
    ).rows.map((r) => [r.number, Number(r.amount) / 10_000]);

  beforeAll(async () => {
    if (process.env.VA_ISO_DB !== TARGET)
      throw new Error('unsafe_test_database');
    directory = await mkdtemp(join(tmpdir(), 'members-'));
    process.env.UPLOAD_DIR = directory;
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
    for (const tenant of [club, coop, weg, city])
      await db.pool.query(
        'INSERT INTO tenants(id,name) VALUES($1::uuid,$1::text)',
        [tenant],
      );
    forms = new LegalFormsService(db);
    bookings = new BookingsService(db, forms);
    const bilanz = new BilanzService(db);
    spheres = new SpheresService(db, forms, bilanz);
    reserves = new ReservesService(db, spheres);
    receipts = new ReceiptsService(db, forms, new NumberRangesService(db));
    community = new CommunityService(db, forms, spheres);
    fees = new FeesService(
      db,
      forms,
      community,
      bookings,
      new DocumentsService(db),
      new EuerService(db, forms),
      bilanz,
    );
  }, 120000);

  afterAll(async () => {
    if (uploads === undefined) delete process.env.UPLOAD_DIR;
    else process.env.UPLOAD_DIR = uploads;
    if (directory) await rm(directory, { recursive: true, force: true });
    await db?.onModuleDestroy();
    if (admin) {
      await admin.pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.onModuleDestroy();
    }
  });

  it('collects membership fees on the cash principle and keeps them in the ideal sphere', async () => {
    const bank = await account(club, '1800', 'Bank');
    await as(club, async () => {
      expect(await code(spheres.report(2026))).toBe('charitable_required');
      await forms.save({
        valid_from: '2026-01-01',
        legal_form: 'ev',
        vat_status: 'small_business',
        charitable: true,
        charitable_notice_kind: 'exemption',
        charitable_notice_date: '2024-05-02',
        charitable_purposes: 'des Sports',
        tax_office: 'Musterstadt',
      });
      const anna = await forms.createPartner({
        role: 'member',
        name: 'Anna',
        fee_amount: 10,
        fee_interval: 'monthly',
      });
      await forms.createPartner({ role: 'member', name: 'Bert' });
      const run = await fees.create({
        kind: 'membership',
        period_from: '2026-01-01',
        period_to: '2026-06-30',
        due_on: '2026-01-15',
      });
      expect(run).toMatchObject({ count: 1, total: 60, open_total: 0 });
      await fees.post(run.id);
      // Nothing is booked before the money arrives.
      expect(await credits(club)).toEqual([]);
      expect((await fees.overview()).totals.open).toBe(60);
      const paid = await fees.pay(run.id, {
        item_ids: [run.items[0].id],
        coa_id: bank,
        paid_on: '2026-01-20',
      });
      expect(paid).toMatchObject({ paid_total: 60, open_total: 0 });
      expect(await credits(club)).toEqual([['4090', 60]]);
      expect(await code(fees.reverse(run.id, 'Falscher Zeitraum'))).toBe(
        'fee_run_paid',
      );
      const report = await spheres.report(2026);
      expect(report.spheres.find((s) => s.key === 'ideal')).toMatchObject({
        income: 60,
      });
      const back = await fees.undoPayment(
        run.id,
        run.items[0].id,
        'Doppelt erfasst',
      );
      expect(back.open_total).toBe(60);
      expect(await credits(club)).toEqual([]);
      expect((await fees.reverse(run.id, 'Falscher Zeitraum')).status).toBe(
        'reversed',
      );
      expect(anna.partner.name).toBe('Anna');
    });
  });

  it('writes the sphere with the booking and counts sales gross', async () => {
    const [bank, sales] = [
      await account(club, '1800'),
      await account(club, '4400', 'Erlöse'),
    ];
    await as(club, async () => {
      await bookings.create(
        {
          type: 'entry',
          booking_date: '2026-03-01',
          coa_id: bank,
          counter_coa_id: sales,
          amount_eur: 1000,
          tax_amount_eur: 190,
          tax_category: 'domestic-sale',
          tax_rate_status: 'known',
          tax_rate: 19,
          input_tax_deduction: 'not-applicable',
          sphere: 'business',
        },
        'test',
      );
      const report = await spheres.report(2026);
      expect(report.spheres.find((s) => s.key === 'business')).toMatchObject({
        income: 1190,
      });
      expect((await reserves.overview(2026)).year).toBe(2026);
    });
  });

  it('issues, keeps and voids a donation receipt', async () => {
    const own = randomUUID();
    await db.pool.query(
      "INSERT INTO contacts(id,tenant_id,display_name) VALUES($1,$2,'Testverein')",
      [own, club],
    );
    await db.pool.query(
      "INSERT INTO contact_type_links(tenant_id,contact_id,type) VALUES($1,$2,'own')",
      [club, own],
    );
    await as(club, async () => {
      const draft = {
        kind: 'money' as const,
        donor_name: 'Clara Beispiel',
        donor_address: 'Weg 1\n12345 Musterstadt',
        purpose: 'des Sports',
        assessment_period: '2023',
        items: [{ date: '2026-02-03', amount: 1234.5 }],
      };
      const receipt = await receipts.save(draft);
      expect(receipt.content.amount_words).toMatch(
        /eintausendzweihundertvierunddreißig/i,
      );
      expect(await code(receipts.issue(receipt.id, {}))).toBe(
        'receipt_incomplete',
      );
      await db.pool.query(
        "INSERT INTO contact_addresses(id,tenant_id,contact_id,street,zip,city) VALUES($1,$2,$3,'Platz 2','12345','Musterstadt')",
        [randomUUID(), club, own],
      );
      await db.pool.query(
        "INSERT INTO company_details(tenant_id,contact_id,legal_name,tax_number) VALUES($1,$2,'Testverein e. V.','12/345/67890')",
        [club, own],
      );
      const issued = await receipts.issue(receipt.id, {});
      expect(issued.number).toMatch(/Z001$/);
      const copy = await receipts.pdf(receipt.id);
      expect(copy.bytes.subarray(0, 5).toString()).toBe('%PDF-');
      expect(await code(receipts.save(draft, receipt.id))).toBe(
        'receipt_not_draft',
      );
      expect(await code(receipts.remove(receipt.id))).toBe('receipt_not_draft');
      const voided = await receipts.void(receipt.id, 'Falscher Name');
      expect(voided).toMatchObject({ status: 'void', number: issued.number });
      expect((await receipts.pdf(receipt.id)).bytes).toEqual(copy.bytes);

      // § 63 Abs. 5 AO: more than five years after the notice.
      const profile = (await forms.get()).current!;
      await forms.save({
        valid_from: profile.valid_from,
        legal_form: profile.legal_form,
        charitable_notice_date: '2019-01-10',
      });
      const late = await receipts.save(draft);
      expect(await code(receipts.issue(late.id, {}))).toBe('notice_expired');
    });
  });

  it('books receivables for a cooperative and settles them', async () => {
    const bank = await account(coop, '1800', 'Bank');
    await as(coop, async () => {
      await forms.save({
        valid_from: '2026-01-01',
        legal_form: 'eg',
        profit_method: 'balance',
      });
      await forms.createPartner({
        role: 'member',
        name: 'Dora',
        fee_amount: 100,
        fee_interval: 'yearly',
        share_count: 2,
        contribution: 500,
        contribution_paid: 300,
      });
      const run = await fees.create({
        kind: 'membership',
        period_from: '2026-01-01',
        period_to: '2026-12-31',
        due_on: '2026-01-31',
      });
      await fees.post(run.id);
      expect(await credits(coop)).toEqual([['4090', 100]]);
      await fees.pay(run.id, {
        item_ids: [run.items[0].id],
        coa_id: bank,
        paid_on: '2026-02-01',
      });
      expect(await credits(coop)).toEqual([
        ['10000', 100],
        ['4090', 100],
      ]);
      expect((await fees.overview()).totals).toMatchObject({
        shares: 2,
        contribution: 500,
        contribution_paid: 300,
        open: 0,
      });
    });
  });

  it('settles Hausgeld against the resolved plan to the cent', async () => {
    const [bank, repair] = [
      await account(weg, '1800', 'Bank'),
      await account(weg, '6335', 'Instandhaltung'),
    ];
    await as(weg, async () => {
      await forms.save({ valid_from: '2025-01-01', legal_form: 'weg' });
      for (const [name, unit, shares] of [
        ['Emil', 'WE 1', 333],
        ['Fine', 'WE 2', 333],
        ['Gerd', 'WE 3', 334],
      ] as const)
        await forms.createPartner({
          role: 'unit_owner',
          name,
          unit_label: unit,
          share_parts: shares,
          unit_count: 1,
        });
      const position = {
        cost_type: 'Instandhaltung',
        distribution_key: 'shares' as const,
      };
      const budget = await community.save({
        kind: 'budget',
        year: 2025,
        positions: [{ ...position, amount: 1000 }],
        reserve_amount: 100,
      });
      expect(
        await code(
          fees.preview({
            kind: 'housing',
            period_from: '2025-01-01',
            period_to: '2025-12-31',
            plan_id: budget.id,
          }),
        ),
      ).toBe('plan_not_resolved');
      await community.resolve(budget.id, '2024-11-20');
      const run = await fees.create({
        kind: 'housing',
        period_from: '2025-01-01',
        period_to: '2025-12-31',
        due_on: '2025-01-03',
        plan_id: budget.id,
      });
      expect(run.total).toBe(1100);
      await fees.post(run.id);
      await fees.pay(run.id, {
        item_ids: run.items.slice(0, 2).map((i) => i.id),
        coa_id: bank,
        paid_on: '2025-01-05',
      });
      expect(await credits(weg)).toEqual([
        ['4093', 666],
        ['4094', 66.6],
      ]);
      await bookings.create(
        {
          type: 'entry',
          booking_date: '2025-06-01',
          coa_id: repair,
          counter_coa_id: bank,
          amount_eur: 1100.01,
        },
        'test',
      );
      await bookings.create(
        {
          type: 'entry',
          booking_date: '2025-12-30',
          coa_id: bank,
          counter_coa_id: await account(weg, '7100', 'Zinsen'),
          amount_eur: 12.5,
        },
        'test',
      );
      const proposal = await community.proposal('statement', 2025);
      // § 28 Abs. 2 Satz 2 WEG: income belongs into the statement as well, the
      // advances of the owners do not lower the costs.
      expect(proposal.positions).toMatchObject([
        { cost_type: 'Instandhaltung', amount: 1100.01 },
        { cost_type: 'Zinsen', amount: -12.5 },
      ]);
      const statement = await community.save({
        kind: 'statement',
        year: 2025,
        positions: proposal.positions,
        reserve_amount: proposal.reserve_amount,
        reserve_opening: 50,
      });
      const cents = (
        pick: (a: (typeof statement.allocations)[number]) => number,
      ) =>
        statement.allocations.reduce(
          (n, a) => n + Math.round(pick(a) * 100),
          0,
        );
      expect(cents((a) => a.cost_total)).toBe(108751);
      expect(cents((a) => a.adjustment!)).toBe(8751);
      expect(cents((a) => a.reserve)).toBe(10000);
      expect(statement.allocations.map((a) => a.arrears)).toEqual([
        0, 0, 367.4,
      ]);
      expect(statement.assets).toMatchObject({
        reserve_opening: 50,
        reserve_added: 66.6,
        reserve_closing: 116.6,
      });
      expect(await code(community.resolve(statement.id, '2025-12-01'))).toBe(
        'year_not_over',
      );
      const resolved = await community.resolve(statement.id, '2026-04-01');
      expect(resolved.allocations).toEqual(statement.allocations);
      expect(
        (await community.document(statement.id, 'WE 1')).sections.length,
      ).toBe(2);
      expect(await code(community.void(budget.id, 'Neuer Beschluss'))).toBe(
        'plan_in_use',
      );
    });
  });

  it('subtracts the expenses of a public business', async () => {
    await as(city, async () => {
      await forms.save({
        valid_from: '2026-01-01',
        legal_form: 'public_foundation',
        profit_method: 'euer',
      });
      const cent = (euros: number) => euros * 10_000;
      jest.spyOn(EuerService.prototype, 'getEuer').mockResolvedValueOnce({
        totals: { einnahmen: cent(10_000), ausgaben: cent(-6000) },
        sonstige: [{ amount: cent(1900) }, { amount: cent(-1000) }],
      } as Awaited<ReturnType<EuerService['getEuer']>>);
      expect(await fees.publicBusiness(2026)).toMatchObject({
        income: 11_900,
        expenses: 7000,
        result: 4900,
        allowance_used: 4900,
        remaining: 0,
      });
    });
  });
});
