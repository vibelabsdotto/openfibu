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
import { BookingsController } from '../bookings/bookings.controller';
import { BookingsService } from '../bookings/bookings.service';
import { PeriodsController } from './periods.controller';
import { PeriodsService } from './periods.service';

const TARGET = 'postgres://postgres@127.0.0.1:55436/vibeaccounting_dev';
const PERIOD = '2026-11';
const PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 10 10]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n',
);

/** A card payment split into manual 19 % net drafts is fully allocated once
 * net plus the planned input-VAT legs match the bank amount. The bank row,
 * the booking read, the list filter and the period-lock preview all agree;
 * the journal stays unposted. A genuinely partial header stays partial.
 * Real routes, guard, DTO pipe and SQL; synthetic tenant in a test-own schema
 * of the dev database, dropped afterwards. */
describe('bank allocation with draft manual VAT splits on PostgreSQL', () => {
  const schema = 'period_lock_vat_' + randomUUID().replaceAll('-', '');
  const previousEnv = { ...process.env };
  let admin: DatabaseService;
  let db: DatabaseService;
  let app: INestApplication;
  let directory: string;
  let token: string;
  let owner: AuthContext;
  const accounts: Record<string, string> = {};

  const api = (method: 'get' | 'post', path: string) =>
    request(app.getHttpServer())
      [method](path)
      .set('Authorization', 'Bearer ' + token);

  beforeAll(async () => {
    if (process.env.VA_ISO_DB !== TARGET)
      throw new Error('unsafe_test_database');
    admin = new DatabaseService(TARGET);
    await admin.check();
    await admin.pool.query(`CREATE SCHEMA "${schema}"`);
    const url = new URL(TARGET);
    url.searchParams.set('options', `-c search_path=${schema}`);
    db = new DatabaseService(url.toString());
    // The production fresh lineage: baseline plus every journal entry after
    // its cutoff, in journal order. Only this schema is written.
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
    directory = await mkdtemp(join(tmpdir(), 'va-period-lock-vat-'));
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
      ['6850', 'Sonstiger Betriebsbedarf'],
      ['1800', 'Bank'],
      ['1406', 'Abziehbare Vorsteuer 19 %'],
    ]) {
      const id = randomUUID();
      await db.pool.query(
        `INSERT INTO chart_of_accounts(id,tenant_id,framework,number,name) VALUES($1,$2,'04',$3,$4)`,
        [id, tenantId, number, name],
      );
      accounts[number] = id;
    }
    owner = { tenantId, role: 'owner', userId, email, via: 'token' };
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
        ['read', 'write', 'admin'],
      ],
    );

    const authService = new AuthService(
      db,
      new ConfigService({
        BETTER_AUTH_SECRET:
          'synthetic-period-lock-vat-test-secret-at-least-32-bytes',
      }),
      { api: { getSession: () => Promise.resolve(null) } } as unknown as Auth,
    );
    const module = await Test.createTestingModule({
      controllers: [BookingsController, PeriodsController],
      providers: [
        {
          provide: BookingsService,
          useValue: new BookingsService(db, new LegalFormsService(db)),
        },
        { provide: LegalFormsService, useValue: new LegalFormsService(db) },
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

  const original = async (date: string) =>
    (
      await runWithTenant(owner, () =>
        new DocumentsService(db).create(
          { date, number: 'AMZ-' + randomUUID().slice(0, 8), info: 'Original' },
          { filename: 'original.pdf', buffer: PDF },
        ),
      )
    ).id;
  /** Bank header with its linked bank original. */
  const bank = async (amount: string, date: string) =>
    (
      (
        await api('post', '/v1/bookings')
          .send({
            type: 'bank',
            booking_date: date,
            amount_eur: amount,
            coa_id: accounts['1800'],
            currency: 'EUR',
            notes: 'Kartenzahlung Bürobedarf',
            document_id: await original(date),
          })
          .expect(201)
      ).body as { id: string }
    ).id;
  /** Manual net source: debit expense, credit bank; tax is net × 19 %. */
  const netSplit = async (bankId: string, net: string, tax: string) =>
    api('post', `/v1/bookings/${bankId}/entries`)
      .send({
        document_id: await original('2026-11-12'),
        amount_eur: net,
        tax_amount_eur: tax,
        coa_id: accounts['6850'],
        counter_coa_id: accounts['1800'],
        currency: 'EUR',
        notes: 'Bürobedarf',
        tax_category: 'domestic-purchase',
        tax_subcase: 'ordinary',
        tax_rate_status: 'known',
        tax_rate: 19,
        input_tax_deduction: 'deductible',
        posting_kind: 'manual',
      })
      .expect(201);
  const bankRow = async (id: string) =>
    (await api('get', `/v1/bookings/bank-transactions/${id}`).expect(200))
      .body as Record<string, unknown>;
  const listIds = async (allocation: string) =>
    (
      (
        await api(
          'get',
          `/v1/bookings/bank-transactions?allocation=${allocation}&from=2026-10-01&to=2026-11-30&limit=100`,
        ).expect(200)
      ).body as { items: Array<{ id: string }> }
    ).items.map((item) => item.id);
  const lockPreview = async (period: string) =>
    (await api('get', `/v1/periods/${period}/lock-preview`).expect(200))
      .body as {
      fingerprint: string;
      can_lock: boolean;
      blocking_issues: Array<{ id: string; code: string }>;
    };
  const allocationBlockers = async (period: string) =>
    (await lockPreview(period)).blocking_issues
      .filter((issue) => issue.code === 'bank_allocation_incomplete')
      .map((issue) => issue.id);
  const lifecycle = async (id: string) =>
    (
      await db.pool.query(
        `select booking_bank_lifecycle(b) as l from bookings b where id=$1`,
        [id],
      )
    ).rows[0].l as Record<string, string>;

  let complete: string;
  let partial: string;

  beforeAll(async () => {
    // -27.97 = (13.86 + 2.63) + (9.65 + 1.83), entered as net sources.
    complete = await bank('-27.97', '2026-11-12');
    await netSplit(complete, '13.86', '2.63');
    await netSplit(complete, '9.65', '1.83');
    // -50.00 against 13.86 + 2.63: a genuine 33.51 remainder, one month
    // earlier so November itself can be locked below.
    partial = await bank('-50.00', '2026-10-13');
    await netSplit(partial, '13.86', '2.63');
  });

  it('counts the planned input-VAT legs as allocation, not as posting', async () => {
    expect(await bankRow(complete)).toMatchObject({
      allocation_status: 'complete',
      journal_status: 'unposted',
      ledger_allocated: -235100,
      reserved_tax: -44600,
      allocated: -279700,
      remainder: 0,
      allocation_valid: true,
    });
    expect(await lifecycle(complete)).toEqual({
      allocation_status: 'complete',
      journal_status: 'unposted',
    });
    expect(
      (await api('get', `/v1/bookings/${complete}`).expect(200)).body,
    ).toMatchObject({ allocation_status: 'complete', status: 'linked' });
    expect(await listIds('complete')).toContain(complete);
    expect(await listIds('open')).not.toContain(complete);
  });

  it('keeps a genuinely partial header partial', async () => {
    expect(await bankRow(partial)).toMatchObject({
      allocation_status: 'partial',
      journal_status: 'unposted',
      allocated: -164900,
      remainder: -335100,
    });
    expect(await lifecycle(partial)).toEqual({
      allocation_status: 'partial',
      journal_status: 'unposted',
    });
    expect(await listIds('partial')).toContain(partial);
    expect(await listIds('complete')).not.toContain(partial);
  });

  it('blocks the period lock only for the partial header', async () => {
    expect(await allocationBlockers('2026-10')).toEqual([partial]);
    const november = await lockPreview(PERIOD);
    expect(november.blocking_issues).toEqual([]);
    expect(november.can_lock).toBe(true);
  });

  it('locks the month, posts the tax legs and stays complete', async () => {
    const preview = await lockPreview(PERIOD);
    await api('post', `/v1/periods/${PERIOD}/lock-commit`)
      .send({
        version: 'period-lock-v1',
        expected_fingerprint: preview.fingerprint,
        idempotency_key: randomUUID(),
      })
      .expect(201);
    expect(await bankRow(complete)).toMatchObject({
      allocation_status: 'complete',
      journal_status: 'posted',
      ledger_allocated: -279700,
      reserved_tax: 0,
      allocated: -279700,
      remainder: 0,
    });
    expect(await lifecycle(complete)).toEqual({
      allocation_status: 'complete',
      journal_status: 'posted',
    });
  });

  it('answers for a month with more than 100 bank rows', async () => {
    const first = await bank('-1.00', '2026-08-03');
    await db.pool.query(
      `insert into bookings(id,tenant_id,type,booking_date,coa_id,amount,currency,notes,posting_kind,tax_model_version,tax_rule_version)
       select gen_random_uuid(),tenant_id,type,booking_date,coa_id,amount,currency,'Kopie '||n,posting_kind,tax_model_version,tax_rule_version
       from bookings, generate_series(1,100) n where id=$1`,
      [first],
    );
    expect(await allocationBlockers('2026-08')).toHaveLength(101);
    await api('get', '/v1/bookings/controls').expect(200);
  });
});
