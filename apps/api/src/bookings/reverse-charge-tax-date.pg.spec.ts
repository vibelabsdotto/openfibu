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
import { AuthService, hashToken } from '../auth/auth.service';
import type { Auth } from '../auth/auth';
import { AuthGuard } from '../auth/auth.guard';
import { AuthRateLimiter } from '../common/security/auth-rate-limit';
import { TenantInterceptor } from '../common/tenant.interceptor';
import { FlatErrorFilter } from '../common/flat-error.filter';
import { UstvaController } from '../ustva/ustva.controller';
import { UstvaService } from '../ustva/ustva.service';
import { BookingsController } from './bookings.controller';
import { BookingsService } from './bookings.service';

const TARGET = 'postgres://postgres@127.0.0.1:55436/vibeaccounting_dev';

/** Reverse charge (§ 13b) needs an explicitly stored tax date. Create, split
 * and update fail fast with 422 instead of the period preview weeks later;
 * the read-back shows the stored date (null stays null) next to the date the
 * rules apply to. Real routes, guard, DTO pipe and SQL; synthetic tenant in a
 * test-own schema of the dev database, dropped afterwards. */
describe('reverse-charge tax date on PostgreSQL', () => {
  const schema = 'rc_tax_date_' + randomUUID().replaceAll('-', '');
  const previousEnv = { ...process.env };
  let admin: DatabaseService;
  let db: DatabaseService;
  let app: INestApplication;
  let directory: string;
  let token: string;
  const accounts: Record<string, string> = {};

  const api = (method: 'get' | 'post' | 'put', path: string) =>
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
    directory = await mkdtemp(join(tmpdir(), 'va-rc-tax-date-'));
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
      ['6300', 'Sonstige betriebliche Aufwendungen'],
      ['3300', 'Verbindlichkeiten aus Lieferungen und Leistungen'],
      ['1800', 'Bank'],
      ['1407', 'Abziehbare Vorsteuer nach § 13b UStG 19 %'],
      ['3837', 'Umsatzsteuer nach § 13b UStG 19 %'],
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

    const authService = new AuthService(
      db,
      new ConfigService({
        BETTER_AUTH_SECRET:
          'synthetic-rc-tax-date-test-secret-at-least-32-bytes',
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

  const rc = (extra: Record<string, unknown> = {}) => ({
    type: 'entry',
    booking_date: '2026-12-02',
    amount_eur: '100.00',
    coa_id: accounts['6300'],
    counter_coa_id: accounts['3300'],
    currency: 'EUR',
    notes: 'Cloud-Dienst November',
    tax_category: 'rc-incoming-eu-service',
    tax_subcase: null,
    tax_rate_status: 'known',
    tax_rate: 19,
    input_tax_deduction: 'deductible',
    tax_context: {
      legal_basis: '§ 13b Abs. 1 UStG',
      supplier_country: 'IE',
      tax_country: 'DE',
      reporting_scheme: 'ustva',
    },
    posting_kind: 'manual',
    ...extra,
  });
  const read = async (id: string) =>
    (await api('get', `/v1/bookings/${id}`).expect(200)).body as Record<
      string,
      unknown
    >;
  const expectTaxDateRequired = (body: Record<string, unknown>) =>
    expect(body).toMatchObject({
      error: 'reverse_charge_tax_date_required',
      field: 'tax_date',
      message: expect.stringContaining('Steuerdatum') as unknown,
    });

  it('rejects booking add without tax_date with 422 and stores nothing', async () => {
    const before = await db.pool.query('select count(*)::int n from bookings');
    for (const category of [
      'rc-incoming-eu-service',
      'rc-incoming-foreign-service',
    ]) {
      const response = await api('post', '/v1/bookings')
        .send(
          rc({
            tax_category: category,
            ...(category === 'rc-incoming-foreign-service'
              ? {
                  tax_context: {
                    legal_basis: '§ 13b Abs. 2 Nr. 1 UStG',
                    supplier_country: 'US',
                    tax_country: 'DE',
                    reporting_scheme: 'ustva',
                  },
                }
              : {}),
          }),
        )
        .expect(422);
      expectTaxDateRequired(response.body as Record<string, unknown>);
      expect(response.body).toMatchObject({ tax_category: category });
    }
    const after = await db.pool.query('select count(*)::int n from bookings');
    expect(after.rows[0]).toEqual(before.rows[0]);
  });

  it('stores an explicit tax_date and reads back stored and effective date', async () => {
    const created = (
      await api('post', '/v1/bookings')
        .send(rc({ tax_date: '2026-11-30' }))
        .expect(201)
    ).body as Record<string, unknown> & { id: string };
    expect(created).toMatchObject({
      booking_date: '2026-12-02',
      tax_date: '2026-11-30',
      effective_tax_date: '2026-11-30',
    });
    expect(await read(created.id)).toMatchObject({
      tax_date: '2026-11-30',
      effective_tax_date: '2026-11-30',
      tax_category: 'rc-incoming-eu-service',
    });
    // Setting the date to null on an RC draft is refused; the row is unchanged.
    expectTaxDateRequired(
      (
        await api('put', `/v1/bookings/${created.id}`)
          .send({ tax_date: null })
          .expect(422)
      ).body as Record<string, unknown>,
    );
    expect((await read(created.id)).tax_date).toBe('2026-11-30');
  });

  it('reads a booking without tax_date honestly as null', async () => {
    const created = (
      await api('post', '/v1/bookings')
        .send({
          type: 'entry',
          booking_date: '2026-12-03',
          amount_eur: '10.00',
          coa_id: accounts['6300'],
          counter_coa_id: accounts['3300'],
          currency: 'EUR',
          tax_category: 'domestic-purchase',
          tax_rate_status: 'known',
          tax_rate: 19,
          input_tax_deduction: 'deductible',
          posting_kind: 'manual',
        })
        .expect(201)
    ).body as Record<string, unknown> & { id: string };
    expect(created).toMatchObject({
      tax_date: null,
      effective_tax_date: '2026-12-03',
    });
    expect(await read(created.id)).toMatchObject({
      tax_date: null,
      effective_tax_date: '2026-12-03',
    });
    // Switching the category to RC without a date fails; with a date it works.
    expectTaxDateRequired(
      (
        await api('put', `/v1/bookings/${created.id}`)
          .send({
            tax_category: 'rc-incoming-eu-service',
            tax_context: rc().tax_context,
          })
          .expect(422)
      ).body as Record<string, unknown>,
    );
    expect((await read(created.id)).tax_category).toBe('domestic-purchase');
    await api('put', `/v1/bookings/${created.id}`)
      .send({
        tax_category: 'rc-incoming-eu-service',
        tax_context: rc().tax_context,
        tax_date: '2026-11-28',
      })
      .expect(200);
    expect(await read(created.id)).toMatchObject({
      tax_category: 'rc-incoming-eu-service',
      tax_date: '2026-11-28',
      effective_tax_date: '2026-11-28',
    });
  });

  it('rejects a split without tax_date and accepts it with one', async () => {
    const bank = (
      await api('post', '/v1/bookings')
        .send({
          type: 'bank',
          booking_date: '2026-12-04',
          amount_eur: '-100.00',
          coa_id: accounts['1800'],
          currency: 'EUR',
          notes: 'Lastschrift Cloud-Dienst',
        })
        .expect(201)
    ).body as { id: string };
    const split = rc({ type: undefined, counter_coa_id: accounts['1800'] });
    delete (split as Record<string, unknown>).type;
    delete (split as Record<string, unknown>).booking_date;
    expectTaxDateRequired(
      (
        await api('post', `/v1/bookings/${bank.id}/entries`)
          .send(split)
          .expect(422)
      ).body as Record<string, unknown>,
    );
    const entry = (
      await api('post', `/v1/bookings/${bank.id}/entries`)
        .send({ ...split, tax_date: '2026-11-30' })
        .expect(201)
    ).body as { id: string };
    expect(await read(entry.id)).toMatchObject({
      parent_booking_id: bank.id,
      booking_date: '2026-12-04',
      tax_date: '2026-11-30',
      effective_tax_date: '2026-11-30',
    });
  });

  it('keeps legacy drafts without a date editable and lets the date be added', async () => {
    const created = (
      await api('post', '/v1/bookings')
        .send(rc({ tax_date: '2026-11-30' }))
        .expect(201)
    ).body as { id: string };
    // A draft written before this check: RC category, no stored tax date.
    await db.pool.query('update bookings set tax_date=null where id=$1', [
      created.id,
    ]);
    const preview = async () =>
      (
        (
          await api('post', '/v1/bookings/posting-preview')
            .send({ ids: [created.id] })
            .expect(200)
        ).body as { blocking_issues: Array<{ code: string }> }
      ).blocking_issues.map((issue) => issue.code);
    expect(await preview()).toContain('reverse_charge_tax_date_required');
    expect(await read(created.id)).toMatchObject({
      tax_date: null,
      effective_tax_date: '2026-12-02',
    });

    // Text-only edits stay possible; the period gate still blocks.
    await api('put', `/v1/bookings/${created.id}`)
      .send({ notes: 'Cloud-Dienst November 2026' })
      .expect(200);
    expect(await read(created.id)).toMatchObject({
      notes: 'Cloud-Dienst November 2026',
      tax_date: null,
    });
    // Editing tax facts or dates without supplying the date is refused.
    expectTaxDateRequired(
      (
        await api('put', `/v1/bookings/${created.id}`)
          .send({ tax_rate: 19, booking_date: '2026-12-01' })
          .expect(422)
      ).body as Record<string, unknown>,
    );
    // Adding the missing date is never blocked.
    await api('put', `/v1/bookings/${created.id}`)
      .send({ tax_date: '2026-11-30' })
      .expect(200);
    expect(await read(created.id)).toMatchObject({
      tax_date: '2026-11-30',
      effective_tax_date: '2026-11-30',
    });
    expect(await preview()).not.toContain('reverse_charge_tax_date_required');
  });
});
