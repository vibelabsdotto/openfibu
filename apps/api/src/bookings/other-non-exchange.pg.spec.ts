import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';

import { LegalFormsService } from '../legal-forms/legal-forms.service';
import { DatabaseService } from '../database/database.service';
import { loadMigrationLineages } from '../database/migration-lineage';
import { DocumentsService } from '../documents/documents.service';
import { AuthService, hashToken } from '../auth/auth.service';
import type { Auth } from '../auth/auth';
import type { AuthContext } from '../auth/auth.types';
import { AuthGuard } from '../auth/auth.guard';
import { AuthRateLimiter } from '../common/security/auth-rate-limit';
import { TenantInterceptor } from '../common/tenant.interceptor';
import { FlatErrorFilter } from '../common/flat-error.filter';
import { runWithTenant } from '../common/tenant';
import { USTVA_MONEY_FIELDS } from '../common/tax';
import { PeriodsController } from '../periods/periods.controller';
import { PeriodsService } from '../periods/periods.service';
import { UstvaController } from '../ustva/ustva.controller';
import { UstvaService } from '../ustva/ustva.service';
import { ZmController } from '../ustva/zm.controller';
import { BookingsController } from './bookings.controller';
import { BookingsService } from './bookings.service';
import { devTestDatabaseUrl } from '../database/testing/dev-database';

const PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 10 10]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n',
);
const REASON =
  'Testüberweisung zur Verifizierung des Bankkontos im Zahlungsprofil, kein Entgelt für eine Leistung.';

/** A 0,16 EUR account-verification deposit as bank split Soll 1800 an Haben
 * 4830: captured unclassified (period preview blocks with tax_case_unknown),
 * then switched with `booking update` to other-non-exchange. Real routes,
 * guard, DTO pipe, SQL and read-back; synthetic tenant in a test-own schema of
 * the dev database, dropped afterwards. */
describe('Other non-exchange receipt on PostgreSQL', () => {
  const schema = 'other_nonx_' + randomUUID().replaceAll('-', '');
  const previousEnv = { ...process.env };
  let admin: DatabaseService;
  let db: DatabaseService;
  let app: INestApplication;
  let directory: string;
  let owner: AuthContext;
  let token: string;
  const accounts: Record<string, string> = {};

  const api = (method: 'get' | 'post' | 'put', path: string) =>
    request(app.getHttpServer())
      [method](path)
      .set('Authorization', 'Bearer ' + token);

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
    )!;
    for (const file of fresh.files)
      await db.pool.query(
        file.sql
          .replaceAll('"public".', `"${schema}".`)
          .replace(/(?<![\w"])public\./g, `"${schema}".`)
          .replaceAll("search_path TO 'public'", `search_path TO '${schema}'`),
      );
    directory = await mkdtemp(join(tmpdir(), 'va-other-nonx-'));
    process.env.DOCUMENT_STORAGE = 'local';
    process.env.UPLOAD_DIR = directory;

    const tenantId = randomUUID();
    const userId = randomUUID();
    const email = userId + '@synthetic.invalid';
    await db.pool.query(
      'INSERT INTO tenants(id,name) VALUES($1::uuid,$1::text)',
      [tenantId],
    );
    await db.pool.query(
      `INSERT INTO "user"(id,tenant_id,name,email,role,created_at,updated_at) VALUES($1,$2,'Synthetic owner',$3,'owner',now(),now())`,
      [userId, tenantId, email],
    );
    for (const [number, name] of [
      ['1800', 'Bank'],
      ['4830', 'Sonstige betriebliche Erträge'],
      ['4400', 'Erlöse 19 % USt'],
    ]) {
      const id = randomUUID();
      await db.pool.query(
        `INSERT INTO chart_of_accounts(id,tenant_id,framework,number,name) VALUES($1,$2,'04',$3,$4)`,
        [id, tenantId, number, name],
      );
      accounts[number] = id;
    }
    token = `va_${randomBytes(24).toString('hex')}`;
    await db.pool.query(
      `INSERT INTO api_tokens(id,tenant_id,owner_user_id,owner_email,name,token_hash,prefix,scopes,expires_at)
       VALUES($1,$2,$3,$4,'agent',$5,$6,$7,now()+interval '1 day')`,
      [
        randomUUID(),
        tenantId,
        userId,
        email,
        hashToken(token),
        token.slice(0, 12),
        // The period lock preview is an owner route that needs admin.
        ['read', 'write', 'admin'],
      ],
    );
    owner = { tenantId, role: 'owner', userId, email, via: 'token' };

    const authService = new AuthService(
      db,
      new ConfigService({
        BETTER_AUTH_SECRET:
          'synthetic-other-nonx-test-secret-at-least-32-bytes',
      }),
      { api: { getSession: () => Promise.resolve(null) } } as unknown as Auth,
    );
    const ustva = new UstvaService(db);
    const module = await Test.createTestingModule({
      controllers: [
        BookingsController,
        UstvaController,
        ZmController,
        PeriodsController,
      ],
      providers: [
        {
          provide: BookingsService,
          useValue: new BookingsService(db, new LegalFormsService(db)),
        },
        { provide: LegalFormsService, useValue: new LegalFormsService(db) },
        { provide: UstvaService, useValue: ustva },
        { provide: PeriodsService, useValue: new PeriodsService(db) },
        { provide: AuthService, useValue: authService },
        AuthRateLimiter,
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_INTERCEPTOR, useClass: TenantInterceptor },
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    app.useGlobalFilters(new FlatErrorFilter());
    await app.init();
  }, 120000);

  afterAll(async () => {
    await app?.close();
    await db?.onModuleDestroy();
    if (admin) {
      await admin.pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.onModuleDestroy();
    }
    if (directory) await rm(directory, { recursive: true, force: true });
    process.env = previousEnv;
  });

  const read = async (id: string) =>
    (await api('get', `/v1/bookings/${id}`).expect(200)).body as Record<
      string,
      unknown
    >;
  const periodIssues = async (id: string) =>
    (
      (await api('get', '/v1/periods/2026-11/lock-preview').expect(200))
        .body as { blocking_issues: Array<{ id: string; code: string }> }
    ).blocking_issues
      .filter((issue) => issue.id === id)
      .map((issue) => issue.code);
  const otherNonExchange = (reason?: string) => ({
    tax_category: 'non-taxable-outside-exchange',
    tax_subcase: 'other-non-exchange',
    tax_rate_status: 'not-applicable',
    tax_rate: null,
    tax_amount_eur: '0',
    input_tax_deduction: 'not-applicable',
    input_tax_deduction_percent: null,
    input_tax_deduction_basis: null,
    input_tax_deduction_reason: null,
    tax_context: reason === undefined ? {} : { reason },
    posting_kind: 'manual',
  });
  const bankHead = async () =>
    (
      await api('post', '/v1/bookings')
        .send({
          type: 'bank',
          booking_date: '2026-11-05',
          amount_eur: '0.16',
          coa_id: accounts['1800'],
          currency: 'EUR',
          notes: 'Google Payment Ireland Ltd Testüberweisung',
        })
        .expect(201)
    ).body as { id: string };

  it('lists the subcase with its required reason in the catalog', async () => {
    const catalog = (await api('get', '/v1/bookings/tax-cases').expect(200))
      .body as {
      cases: Array<{
        id: string;
        subcases: Array<{ id: string; required_fields?: string[] }>;
        support: Record<string, boolean>;
      }>;
    };
    const item = catalog.cases.find(
      (c) => c.id === 'non-taxable-outside-exchange',
    );
    expect(item?.support).toMatchObject({ posting: true, datev: false });
    expect(
      item?.subcases.find((s) => s.id === 'other-non-exchange')
        ?.required_fields,
    ).toEqual(['tax_context.reason']);
  });

  it('switches an unclassified bank split with booking update and clears the period blocker', async () => {
    const bank = await bankHead();
    const document = await runWithTenant(owner, () =>
      new DocumentsService(db).create(
        {
          date: '2026-11-05',
          number: 'EB-2026-11-001',
          info: 'Eigenbeleg Testüberweisung Kontoverifizierung',
        },
        { filename: 'eigenbeleg.pdf', buffer: PDF },
      ),
    );
    // As captured live: split without a tax case.
    const entry = (
      await api('post', `/v1/bookings/${bank.id}/entries`)
        .send({
          amount_eur: '0.16',
          coa_id: accounts['1800'],
          counter_coa_id: accounts['4830'],
          document_id: document.id,
          notes: 'Testüberweisung Kontoverifizierung',
          tax_category: null,
          tax_subcase: null,
          tax_rate_status: 'not-applicable',
          tax_rate: null,
          tax_amount_eur: '0',
          input_tax_deduction: 'not-applicable',
          tax_context: {},
          posting_kind: 'manual',
        })
        .expect(201)
    ).body as { id: string };
    expect(await periodIssues(entry.id)).toContain('tax_case_unknown');

    // Without a reason the update is refused and nothing changes.
    const refused = (
      await api('put', `/v1/bookings/${entry.id}`)
        .send(otherNonExchange())
        .expect(422)
    ).body as Record<string, unknown>;
    expect(refused).toMatchObject({
      error: 'other_non_exchange_reason_required',
      field: 'tax_context.reason',
    });
    await api('put', `/v1/bookings/${entry.id}`)
      .send(otherNonExchange('Test'))
      .expect(422);
    expect((await read(entry.id)).tax_category).toBeNull();

    // The documented update: only tax facts, accounts stay 1800 an 4830.
    await api('put', `/v1/bookings/${entry.id}`)
      .send(otherNonExchange(REASON))
      .expect(200);
    const saved = await read(entry.id);
    expect(saved).toMatchObject({
      id: entry.id,
      parent_booking_id: bank.id,
      lifecycle: 'draft',
      coa_id: accounts['1800'],
      counter_coa_id: accounts['4830'],
      tax_category: 'non-taxable-outside-exchange',
      tax_subcase: 'other-non-exchange',
      tax_rate_status: 'not-applicable',
      tax_rate: null,
      input_tax_deduction: 'not-applicable',
      input_tax_deduction_percent: null,
      tax_context: { reason: REASON },
      posting_kind: 'manual',
      tax_model_version: 'datev-v1',
      tax_rule_version: 'datev-v1-2026.1',
    });
    expect(Number(saved.amount)).toBe(1600); // SCALE=4
    expect(Number(saved.tax_amount)).toBe(0);

    // The period preview no longer reports any issue for the split.
    expect(await periodIssues(entry.id)).toEqual([]);
    const posting = (
      await api('post', '/v1/bookings/posting-preview')
        .send({ ids: [entry.id] })
        .expect(200)
    ).body as { tax_components: unknown[]; blocking_issues: unknown[] };
    expect(posting.tax_components).toEqual([]);
    expect(posting.blocking_issues).toEqual([]);

    // UStVA and ZM for November count nothing and are not blocked by it.
    const ustva = (
      await api('get', '/v1/ustva/preview?month=2026-11').expect(200)
    ).body as Record<string, unknown> & {
      blocking_issues: unknown[];
      draft_ids: string[];
      source_rows: Array<{ id: string }>;
    };
    for (const field of USTVA_MONEY_FIELDS) expect(ustva[field]).toBe(0);
    expect(ustva.booking_count).toBe(0);
    expect(ustva.draft_ids).toEqual([]);
    expect(ustva.blocking_issues).toEqual([]);
    expect(ustva.source_rows.map((row) => row.id)).toContain(entry.id);
    const zm = (await api('get', '/v1/zm/preview?period=2026-11').expect(200))
      .body as { lines: unknown[]; blocking_issues: unknown[] };
    expect(zm.lines).toEqual([]);
    expect(zm.blocking_issues).toEqual([]);
  });

  it('refuses booking add without a reason and stores nothing', async () => {
    const before = await db.pool.query('select count(*)::int n from bookings');
    const bank = await bankHead();
    const response = (
      await api('post', `/v1/bookings/${bank.id}/entries`)
        .send({
          amount_eur: '0.16',
          coa_id: accounts['1800'],
          counter_coa_id: accounts['4830'],
          ...otherNonExchange(),
        })
        .expect(422)
    ).body as Record<string, unknown>;
    expect(response.error).toBe('other_non_exchange_reason_required');
    const after = await db.pool.query('select count(*)::int n from bookings');
    // Only the bank head was written.
    expect(after.rows[0].n).toBe(before.rows[0].n + 1);
  });

  it('refuses a revenue account and blocks a stored one in the previews', async () => {
    const bank = await bankHead();
    const entry = (
      await api('post', `/v1/bookings/${bank.id}/entries`)
        .send({
          amount_eur: '0.16',
          coa_id: accounts['1800'],
          counter_coa_id: accounts['4830'],
          ...otherNonExchange(REASON),
        })
        .expect(201)
    ).body as { id: string };
    const revenue = { counter_coa_id: accounts['4400'] };
    const refused = await api('put', `/v1/bookings/${entry.id}`)
      .send(revenue)
      .expect(422);
    expect((refused.body as { error: string }).error).toBe(
      'invalid_other_non_exchange',
    );
    // A draft stored before this check.
    await db.pool.query('update bookings set counter_coa_id=$2 where id=$1', [
      entry.id,
      accounts['4400'],
    ]);
    const posting = (
      await api('post', '/v1/bookings/posting-preview')
        .send({ ids: [entry.id] })
        .expect(200)
    ).body as { blocking_issues: Array<{ code: string }> };
    expect(posting.blocking_issues.map((issue) => issue.code)).toContain(
      'invalid_other_non_exchange',
    );
    expect(await periodIssues(entry.id)).toContain(
      'invalid_other_non_exchange',
    );
  });
});
