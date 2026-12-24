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
import { UstvaController } from '../ustva/ustva.controller';
import { UstvaService } from '../ustva/ustva.service';
import { BookingsController } from './bookings.controller';
import { BookingsService } from './bookings.service';

const TARGET = 'postgres://postgres@127.0.0.1:55436/vibeaccounting_dev';
const PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 10 10]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n',
);

/** `booking add` for an EU margin-scheme purchase (§ 25a Abs. 7 Nr. 2 UStG)
 * through the real routes, guard, DTO pipe, SQL and read-back. Synthetic
 * tenant in a test-own schema of the dev database; dropped afterwards. */
describe('EU purchase under the margin scheme on PostgreSQL', () => {
  const schema = 'eu_margin_' + randomUUID().replaceAll('-', '');
  const previousEnv = { ...process.env };
  let admin: DatabaseService;
  let db: DatabaseService;
  let app: INestApplication;
  let directory: string;
  let owner: AuthContext;
  let token: string;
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
    directory = await mkdtemp(join(tmpdir(), 'va-eu-margin-'));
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
      ['6260', 'Sofortabschreibung geringwertiger Wirtschaftsgüter'],
      ['3300', 'Verbindlichkeiten aus Lieferungen und Leistungen'],
      ['1800', 'Bank'],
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
        ['read', 'write'],
      ],
    );
    owner = { tenantId, role: 'owner', userId, email, via: 'token' };

    const authService = new AuthService(
      db,
      new ConfigService({
        BETTER_AUTH_SECRET: 'synthetic-eu-margin-test-secret-at-least-32-bytes',
      }),
      { api: { getSession: () => Promise.resolve(null) } } as unknown as Auth,
    );
    const module = await Test.createTestingModule({
      controllers: [BookingsController, UstvaController],
      providers: [
        {
          provide: BookingsService,
          useValue: new BookingsService(db, new LegalFormsService(db)),
        },
        { provide: LegalFormsService, useValue: new LegalFormsService(db) },
        { provide: UstvaService, useValue: new UstvaService(db) },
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

  it('lists the case in the catalog with posting support', async () => {
    const catalog = (await api('get', '/v1/bookings/tax-cases').expect(200))
      .body as {
      cases: Array<{
        id: string;
        support: Record<string, boolean>;
        context_defaults?: Record<string, string>;
      }>;
    };
    const item = catalog.cases.find(
      (c) => c.id === 'eu-purchase-margin-scheme',
    );
    expect(item?.support).toMatchObject({ posting: true, ustva: true });
    expect(item?.context_defaults?.legal_basis).toBe('§ 25a Abs. 7 Nr. 2 UStG');
  });

  it('accepts booking add against 6260 with an original and reads it back as draft', async () => {
    const document = await runWithTenant(owner, () =>
      new DocumentsService(db).create(
        {
          date: '2026-11-01',
          number: '26B007',
          info: 'RE-2026-1042, Special Scheme - second hand goods',
        },
        { filename: 'RE-2026-1042.pdf', buffer: PDF },
      ),
    );
    // The body `openfibu booking add` sends for the documented flags.
    const body = {
      type: 'entry',
      booking_date: '2026-11-01',
      amount_eur: '700.99',
      coa_id: accounts['6260'],
      counter_coa_id: accounts['3300'],
      document_id: document.id,
      currency: 'EUR',
      notes: 'iPad Air (2025), refurbed / BLUESKY RO',
      tax_category: 'eu-purchase-margin-scheme',
      tax_subcase: null,
      tax_rate_status: 'not-applicable',
      tax_rate: null,
      tax_amount_eur: '0',
      input_tax_deduction: 'not-deductible',
      tax_context: {
        legal_basis: '§ 25a Abs. 7 Nr. 2 UStG',
        supplier_country: 'RO',
      },
      posting_kind: 'manual',
      status: 'draft',
    };
    const created = (await api('post', '/v1/bookings').send(body).expect(201))
      .body as { id: string };
    const saved = (await api('get', `/v1/bookings/${created.id}`).expect(200))
      .body as Record<string, unknown> & {
      documents: Array<{ id: string }>;
    };
    expect(saved).toMatchObject({
      id: created.id,
      lifecycle: 'draft',
      type: 'entry',
      booking_date: '2026-11-01',
      coa_id: accounts['6260'],
      counter_coa_id: accounts['3300'],
      tax_category: 'eu-purchase-margin-scheme',
      tax_subcase: null,
      tax_rate_status: 'not-applicable',
      tax_rate: null,
      input_tax_deduction: 'not-deductible',
      input_tax_deduction_percent: null,
      tax_context: body.tax_context,
      posting_kind: 'manual',
      tax_model_version: 'datev-v1',
      tax_rule_version: 'datev-v1-2026.1',
    });
    expect(Number(saved.amount)).toBe(7009900); // SCALE=4
    expect(Number(saved.tax_amount)).toBe(0);
    expect(saved.documents.map((d) => d.id)).toEqual([document.id]);

    // The posting gate raises no tax-case blocker: no tax legs are planned.
    const preview = (
      await api('post', '/v1/bookings/posting-preview')
        .send({ ids: [created.id] })
        .expect(200)
    ).body as {
      tax_components: unknown[];
      blocking_issues: Array<{ code: string }>;
    };
    expect(preview.tax_components).toEqual([]);
    expect(preview.blocking_issues).toEqual([]);

    // The UStVA preview for November counts nothing for it and is not blocked.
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
    expect(ustva.source_rows.map((row) => row.id)).toContain(created.id);
  });

  it('rejects VAT on the case at capture', async () => {
    await api('post', '/v1/bookings')
      .send({
        type: 'entry',
        booking_date: '2026-11-01',
        amount_eur: '700.99',
        coa_id: accounts['6260'],
        counter_coa_id: accounts['3300'],
        currency: 'EUR',
        tax_category: 'eu-purchase-margin-scheme',
        tax_rate_status: 'known',
        tax_rate: 19,
        input_tax_deduction: 'deductible',
        tax_context: {
          legal_basis: '§ 25a Abs. 7 Nr. 2 UStG',
          supplier_country: 'RO',
        },
        posting_kind: 'manual',
      })
      .expect(400);
  });
});
