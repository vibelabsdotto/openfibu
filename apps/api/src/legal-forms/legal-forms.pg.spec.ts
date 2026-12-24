import { randomUUID } from 'node:crypto';
import { runWithTenant } from '../common/tenant';
import { DatabaseService } from '../database/database.service';
import { loadMigrationLineages } from '../database/migration-lineage';
import { LegalFormsService } from './legal-forms.service';

const TARGET = 'postgres://postgres@127.0.0.1:55436/vibeaccounting_dev';

/** Tenant separation and account creation through the real service, SQL and
 * migrations, in a test-owned schema. */
describe('company profile on PostgreSQL', () => {
  const schema = 'legal_forms_' + randomUUID().replaceAll('-', '');
  const [a, b] = [randomUUID(), randomUUID()];
  let admin: DatabaseService;
  let db: DatabaseService;
  let service: LegalFormsService;

  const as = <T>(tenantId: string, fn: () => Promise<T>) =>
    runWithTenant(
      { tenantId, email: `${tenantId}@synthetic.invalid`, role: 'owner' },
      fn,
    );
  const accounts = async (tenant: string) =>
    new Map(
      (
        await db.pool.query<{ number: string; name: string }>(
          'SELECT number, name FROM chart_of_accounts WHERE tenant_id=$1',
          [tenant],
        )
      ).rows.map((r) => [r.number, r.name]),
    );
  const code = (promise: Promise<unknown>) =>
    promise.then(
      () => 'ok',
      (e: { getResponse?: () => { error?: string } }) =>
        e.getResponse?.().error ?? 'unexpected',
    );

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
    for (const tenant of [a, b])
      await db.pool.query(
        'INSERT INTO tenants(id,name) VALUES($1::uuid,$1::text)',
        [tenant],
      );
    await db.pool.query(
      "INSERT INTO chart_of_accounts(id,tenant_id,framework,number,name) VALUES($1,$2,'04','2100','Eigener Name')",
      [randomUUID(), a],
    );
    service = new LegalFormsService(db);
  }, 120000);

  afterAll(async () => {
    await db?.onModuleDestroy();
    if (admin) {
      await admin.pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.onModuleDestroy();
    }
  });

  it('keeps profiles, partners and accounts of two tenants apart', async () => {
    const form = { valid_from: '2026-01-01', legal_form: 'gbr' };
    await as(a, () => service.save(form));
    const { partner } = await as(a, () =>
      service.createPartner({ role: 'general_partner', name: 'Anna' }),
    );
    expect(partner.account_digit).toBe(0);
    const second = await as(a, () =>
      service.createPartner({
        role: 'general_partner',
        name: 'Bert',
        contribution: 1234.56,
      }),
    );
    expect(second.partner).toMatchObject({
      account_digit: 1,
      contribution: 1234.56,
    });

    const own = await accounts(a);
    expect(own.get('2100')).toBe('Eigener Name');
    expect(own.get('2011')).toBe('Variables Kapital Bert');
    expect((await accounts(b)).size).toBe(0);

    await as(b, async () => {
      expect((await service.get()).current).toBeNull();
      expect((await service.listPartners()).total).toBe(0);
      expect(
        await code(service.createPartner({ role: 'owner', name: 'X' })),
      ).toBe('profile_required');
      expect(await code(service.updatePartner(partner.id, { name: 'X' }))).toBe(
        'not_found',
      );
      expect(await code(service.removePartner(partner.id))).toBe('not_found');
    });
    const profile = (await as(a, () => service.get())).current!;
    expect(await as(b, () => code(service.removeProfile(profile.id)))).toBe(
      'not_found',
    );
  });

  it('keeps earlier states when the form changes and writes nothing on dry run', async () => {
    await as(b, async () => {
      await service.save({
        valid_from: '2025-06-01',
        founded_on: '2025-06-01',
        legal_form: 'ug',
        share_capital: 1000,
        municipality: 'Teststadt',
      });
      const change = {
        valid_from: '2026-07-01',
        legal_form: 'gmbh',
        share_capital: 25000,
      };
      const preview = await service.save({ ...change, dry_run: true });
      expect(preview.changes.map((c) => c.field).sort()).toEqual([
        'legal_form',
        'share_capital',
      ]);
      expect((await service.get('2026-08-01')).profiles).toHaveLength(1);
      await service.save(change);
      expect((await service.get('2026-06-30')).current?.legal_form).toBe('ug');
      expect((await service.get('2026-07-01')).current).toMatchObject({
        legal_form: 'gmbh',
        municipality: 'Teststadt',
        founded_on: '2025-06-01',
      });
      expect(
        await code(
          service.save({
            ...change,
            expected_updated_at: '2020-01-01T00:00:00.000Z',
          }),
        ),
      ).toBe('stale_record');
      expect(
        await code(
          service.save({
            valid_from: '2026-09-15',
            legal_form: 'gmbh',
            fiscal_year_start_month: 7,
          }),
        ),
      ).toBe('profile_invalid');
    });
    const audit = await db.pool.query<{ n: string }>(
      "SELECT count(*) n FROM audit_events WHERE tenant_id=$1 AND action='company_profile.create'",
      [b],
    );
    expect(Number(audit.rows[0].n)).toBe(2);
  });
});
