import { INestApplication, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';

import { DatabaseService } from '../database/database.service';
import { loadMigrationLineages } from '../database/migration-lineage';
import { DocumentsService } from '../documents/documents.service';
import { AuthService, hashToken } from '../auth/auth.service';
import type { Auth } from '../auth/auth';
import type { AuthContext, TokenScope } from '../auth/auth.types';
import { AuthGuard } from '../auth/auth.guard';
import { AuthRateLimiter } from '../common/security/auth-rate-limit';
import { TenantInterceptor } from '../common/tenant.interceptor';
import { FlatErrorFilter } from '../common/flat-error.filter';
import { runWithTenant } from '../common/tenant';
import type { InvoicesService } from '../invoices/invoices.service';
import { BankingStore } from './banking.store';
import { BankingService } from './banking.service';
import { BankingController } from './banking.controller';
import type { BankingAdapter, Operation } from './banking.types';
import type { FintsAccount, FintsStep, FintsTransaction } from './fints/types';

const TARGET = 'postgres://postgres@127.0.0.1:55436/vibeaccounting_dev';
// Sentinels: none of these may appear in any response, row, audit or log.
const LOGIN = 'Sentinel-Login-7Q4';
const PIN = 'Sentinel-Pin-93X';

const account: FintsAccount = {
  account_key: 'synthetic-account-key',
  account_number: '202051',
  sub_account: '',
  iban: 'DE02120300000000202051',
  bic: 'BYLADEM1001',
  name: 'Synthetic bank account',
  holder: 'Fixture owner',
  currency: 'EUR',
  can_sync: true,
  can_balance: true,
};
const mt940 = Buffer.from(
  ':20:SYNTHETIC\r\n:25:DE02120300000000202051\r\n:28C:00001/001\r\n:60F:C260901EUR0,00\r\n:61:2609020902C1,00NTRFREFERENCE\r\n:86:Explicit synthetic fixture\r\n:62F:C260902EUR1,00\r\n',
);
const transaction: FintsTransaction = {
  account_key: account.account_key,
  booking_date: '2026-09-02',
  value_date: '2026-09-02',
  amount_eur: '1.00',
  currency: 'EUR',
  counterparty_name: 'Synthetic sender',
  counterparty_iban: 'DE02120300000000202051',
  purpose: 'Explicitly synthetic test transfer',
  bank_reference: 'SYNTHETIC-REF-1',
  end_to_end_id: 'NOTPROVIDED',
  source_key: 'page-one',
  source_index: 0,
  booked: true,
};
const preview = (): FintsStep => ({
  state: 'preview_ready',
  sources: [
    {
      source_key: 'page-one',
      account_key: account.account_key,
      format: 'mt940',
      bytes: mt940,
    },
  ],
  transactions: [transaction],
  balances: [
    {
      account_key: account.account_key,
      amount_eur: '1.00',
      currency: 'EUR',
      as_of: '2026-09-02T12:00:00Z',
    },
  ],
});
const approval: FintsStep = {
  state: 'approval_pending',
  challenge: {
    text: 'Bitte den Umsatzabruf in der App freigeben.',
    decoupled: true,
    retry_after_ms: 1000,
  },
};

/** Offline adapter and cookie verifier fixtures. Routes, guard, token lookup,
 * SQL, migrations, encryption, evidence and audit run against PostgreSQL. */
describe('Stored FinTS credentials and agent-triggered sync on PostgreSQL', () => {
  const schema = 'bank_cred_' + randomUUID().replaceAll('-', '');
  const previousEnv = { ...process.env };
  let admin: DatabaseService;
  let db: DatabaseService;
  let service: BankingService;
  let app: INestApplication;
  let directory: string;
  let owner: AuthContext;
  let token: string;
  const logs: string[] = [];
  const cookies = new Map<string, AuthContext>();
  let nextSync: FintsStep;
  let nextContinue: FintsStep;
  const sync = jest.fn<Promise<FintsStep>, []>();
  const connect = jest.fn<Promise<FintsStep>, []>();
  const continuation = jest.fn<Promise<FintsStep>, []>();
  const close = jest.fn<Promise<void>, []>();
  const create = jest.fn<
    ReturnType<BankingAdapter['create']>,
    Parameters<BankingAdapter['create']>
  >();
  const adapter: BankingAdapter = {
    create,
    validateEndpoint: jest.fn((url) => Promise.resolve(url)),
  };
  const config = new ConfigService({
    FINTS_PRODUCT_ID: 'SYNTHETICOFFLINEONLY',
    FINTS_API_REPLICAS: '1',
    FINTS_CREDENTIALS_KEY: randomBytes(32).toString('base64'),
  });
  const invoices = {
    applyImportedPaymentMatches: jest.fn(() => Promise.resolve([])),
  } as unknown as InvoicesService;

  const asSession = (
    method: 'get' | 'post' | 'put' | 'patch' | 'delete',
    path: string,
  ) =>
    request(app.getHttpServer())
      [method]('/v1/banking' + path)
      .set('Cookie', 'fixture=' + owner.sessionId);
  const asToken = (
    method: 'get' | 'post' | 'put' | 'patch' | 'delete',
    path: string,
    value = token,
  ) =>
    request(app.getHttpServer())
      [method]('/v1/banking' + path)
      .set('Authorization', 'Bearer ' + value);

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
    directory = await mkdtemp(join(tmpdir(), 'va-bank-cred-'));
    process.env.DOCUMENT_STORAGE = 'local';
    process.env.UPLOAD_DIR = directory;
    const docs = new DocumentsService(db);
    const store = new BankingStore(db, docs);
    service = new BankingService(store, config, adapter, invoices);
    const provider = {
      api: {
        getSession: async ({
          headers,
        }: {
          headers: Record<string, string>;
        }) => {
          const cookie = headers.cookie ?? '';
          const id = cookie.startsWith('fixture=') ? cookie.slice(8) : '';
          const a = cookies.get(id);
          if (!a) return null;
          const s = (
            await db.pool.query(
              'SELECT * FROM session WHERE id=$1 AND expires_at>now()',
              [id],
            )
          ).rows[0] as { created_at: Date } | undefined;
          if (!s) return null;
          return {
            user: { id: a.userId },
            session: { id, createdAt: s.created_at },
          };
        },
      },
    } as unknown as Auth;
    const authService = new AuthService(
      db,
      new ConfigService({
        BETTER_AUTH_SECRET: 'synthetic-banking-test-secret-at-least-32-bytes',
      }),
      provider,
    );
    const module = await Test.createTestingModule({
      controllers: [BankingController],
      providers: [
        { provide: BankingService, useValue: service },
        { provide: AuthService, useValue: authService },
        AuthRateLimiter,
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_INTERCEPTOR, useClass: TenantInterceptor },
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.useGlobalFilters(new FlatErrorFilter());
    await app.init();
    for (const level of ['log', 'warn', 'error', 'debug'] as const)
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation((...args: unknown[]) => {
          logs.push(JSON.stringify(args));
        });
  }, 120000);

  afterAll(async () => {
    jest.restoreAllMocks();
    await app?.close();
    service?.onModuleDestroy();
    await db?.onModuleDestroy();
    if (admin) {
      await admin.pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.onModuleDestroy();
    }
    if (directory) await rm(directory, { recursive: true, force: true });
    process.env = previousEnv;
  });

  async function identity(): Promise<AuthContext> {
    const tenantId = randomUUID();
    const userId = randomUUID();
    const sessionId = randomUUID();
    const email = userId + '@synthetic.invalid';
    await db.pool.query(
      'INSERT INTO tenants(id,name) VALUES($1::uuid,$1::text)',
      [tenantId],
    );
    await db.pool.query(
      `INSERT INTO "user"(id,tenant_id,name,email,role,created_at,updated_at) VALUES($1,$2,'Synthetic owner',$3,'owner',now(),now())`,
      [userId, tenantId, email],
    );
    await db.pool.query(
      "INSERT INTO session(id,user_id,token,expires_at,created_at,updated_at) VALUES($1,$2,$3,now()+interval '1 hour',now(),now())",
      [sessionId, userId, randomBytes(32).toString('hex')],
    );
    const a: AuthContext = {
      tenantId,
      role: 'owner',
      userId,
      sessionId,
      email,
      via: 'session',
    };
    cookies.set(sessionId, a);
    return a;
  }
  async function apiToken(
    who: AuthContext,
    scopes: TokenScope[] = ['read', 'write'],
  ) {
    const value = `va_${randomBytes(24).toString('hex')}`;
    await db.pool.query(
      `INSERT INTO api_tokens(id,tenant_id,owner_user_id,owner_email,name,token_hash,prefix,scopes,expires_at)
       VALUES($1,$2,$3,$4,'agent',$5,$6,$7,now()+interval '1 day')`,
      [
        randomUUID(),
        who.tenantId,
        who.userId,
        who.email,
        hashToken(value),
        value.slice(0, 12),
        scopes,
      ],
    );
    return value;
  }
  async function linkedConnection() {
    const c = await runWithTenant(owner, () =>
      service.create(owner, {
        name: 'Synthetic FYRST',
        bank_id: '12030000',
        bank_url: 'https://bank.invalid/fints',
        user_id: 'interactive-login',
      }),
    );
    const op = (
      await asSession('post', `/connections/${c.id}/operations`)
        .send({ action: 'connect', pin: 'interactive-pin' })
        .expect(202)
    ).body as Operation;
    await settle(op.id, asSession);
    const mapped = await asSession('put', `/connections/${c.id}/accounts`)
      .send({
        operation_id: op.id,
        accounts: [{ account_key: account.account_key, name: 'Bank' }],
      })
      .expect(200);
    return mapped.body as { id: string; accounts: { id: string }[] };
  }
  async function settle(
    id: string,
    as: typeof asSession | typeof asToken = asToken,
  ): Promise<Operation> {
    for (let i = 0; i < 400; i++) {
      const op = (await as('get', `/operations/${id}`).expect(200))
        .body as Operation;
      if (op.state !== 'running') return op;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error('operation did not settle');
  }
  async function secretFree() {
    const dump = JSON.stringify([
      (await db.pool.query('SELECT to_jsonb(a) AS r FROM audit_events a')).rows,
      (await db.pool.query('SELECT to_jsonb(c) AS r FROM bank_connections c'))
        .rows,
      (
        await db.pool.query(
          'SELECT to_jsonb(c) AS r FROM bank_connection_credentials c',
        )
      ).rows,
      (await db.pool.query('SELECT to_jsonb(r) AS r FROM bank_sync_runs r'))
        .rows,
      logs,
    ]);
    expect(dump).not.toContain(LOGIN);
    expect(dump).not.toContain(PIN);
  }

  beforeEach(async () => {
    owner = await identity();
    token = await apiToken(owner);
    nextSync = preview();
    nextContinue = preview();
    connect
      .mockReset()
      .mockResolvedValue({ state: 'accounts_available', accounts: [account] });
    sync.mockReset().mockImplementation(() => Promise.resolve(nextSync));
    continuation
      .mockReset()
      .mockImplementation(() => Promise.resolve(nextContinue));
    close.mockReset().mockResolvedValue();
    create
      .mockReset()
      .mockResolvedValue({ connect, sync, continue: continuation, close });
  });

  it('isolates Vivid sources, serializes parallel commits and never matches invoices', async () => {
    const bankId = randomUUID();
    const accountId = randomUUID();
    const iban = account.iban;
    await db.pool.query(
      "INSERT INTO bank_accounts(id,tenant_id,name,iban) VALUES($1,$2,'Synthetic EUR',$3)",
      [bankId, owner.tenantId, iban],
    );
    const record = {
      id: 'one',
      account_id: accountId,
      account_type: 'current',
      state: 'completed',
      currency: 'EUR',
      amount: '-12.3456',
      show_at: '2026-03-31T23:11:00Z',
      reference: 'fixture',
    };
    const first =
      ' ' +
      JSON.stringify({
        transactions: [record, { ...record, id: 'pending', state: 'pending' }],
        next_cursor: 'opaque',
      }) +
      '\n';
    const second = JSON.stringify({
      transactions: [record, { ...record, id: 'two' }],
      next_cursor: null,
    });
    const body = {
      bank_account_id: bankId,
      account_id: accountId,
      iban,
      pages: [first, second],
    };
    const route = '/imports/vivid';
    await asToken('post', route, await apiToken(owner, ['read']))
      .send(body)
      .expect(403);
    await asToken('post', route)
      .send({ ...body, iban: 'DE00111111111111111111' })
      .expect(409);
    await asToken('post', route, await apiToken(await identity()))
      .send(body)
      .expect(409);
    const match = jest
      .spyOn(invoices, 'applyImportedPaymentMatches')
      .mockClear();
    const stage = async (data = body) =>
      (await asToken('post', route).send(data).expect(201)).body as {
        id: string;
        version: number;
        provider: string;
        items: {
          id: string;
          status: string;
          amount: number;
          booking_date: string;
        }[];
      };
    const [a, b] = await Promise.all([stage(), stage()]);
    expect(a.provider).toBe('vivid');
    expect(a.items).toHaveLength(2);
    for (const item of a.items)
      expect(item).toMatchObject({
        status: 'new',
        amount: -123456,
        booking_date: '2026-04-01',
      });
    expect(
      (await asToken('get', '/connections').expect(200)).body.items,
    ).toHaveLength(0);
    const sources = await db.pool.query(
      'SELECT s.sha256,d.original_format FROM bank_sources s JOIN documents d ON d.id=s.document_id WHERE s.run_id=$1 ORDER BY s.source_key',
      [a.id],
    );
    expect(sources.rows).toEqual(
      body.pages.map((raw) => ({
        sha256: createHash('sha256').update(raw).digest('hex'),
        original_format: 'vivid',
      })),
    );
    const heads = async () =>
      (
        await db.pool.query(
          'SELECT type,status,amount::text FROM bookings WHERE tenant_id=$1',
          [owner.tenantId],
        )
      ).rows;
    expect(await heads()).toEqual([]);
    const commit = (run: typeof a) =>
      asToken('post', '/imports/' + run.id + '/commit').send({
        version: run.version,
        transaction_ids: run.items.map((i) => i.id),
      });
    await db.pool.query("UPDATE bank_accounts SET iban='' WHERE id=$1", [
      bankId,
    ]);
    await commit(a).expect(409);
    expect(await heads()).toEqual([]);
    await db.pool.query('UPDATE bank_accounts SET iban=$1 WHERE id=$2', [
      iban,
      bankId,
    ]);
    const results = await Promise.all([commit(a), commit(b)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    await commit(results[0].status === 200 ? a : b).expect(200);
    const again = await stage({
      ...body,
      pages: [
        JSON.stringify({
          transactions: [{ ...record, reference: 'updated' }],
          next_cursor: null,
        }),
      ],
    });
    expect(again.items.map((i) => i.status)).toEqual(['duplicate']);
    expect(await heads()).toEqual(
      Array(2).fill({ type: 'bank', status: 'draft', amount: '-123456' }),
    );
    expect(match).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  describe('uploaded CAMT statements', () => {
    type Row = { id: string; status: string; review_reason: string | null };
    type Detail = {
      id: string;
      version: number;
      status: string;
      items: Row[];
    };
    const entry = (
      day: string,
      cents: string,
      reference: string,
      purpose: string,
    ) =>
      `<Ntry><Amt Ccy="EUR">${cents}</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts><BookgDt><Dt>${day}</Dt></BookgDt><ValDt><Dt>${day}</Dt></ValDt>${reference && `<AcctSvcrRef>${reference}</AcctSvcrRef>`}<NtryDtls><TxDtls><RmtInf><Ustrd>${purpose}</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>`;
    const statement = (entries: string, iban = account.iban) =>
      `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt><Stmt><Id>one</Id><Acct><Id><IBAN>${iban}</IBAN></Id><Ccy>EUR</Ccy></Acct>${entries}</Stmt></BkToCstmrStmt></Document>`;
    const file = statement(
      entry('2026-09-02', '1.00', '', 'Kaffee') +
        entry('2026-09-02', '1.00', '', 'Kaffee') +
        entry('2026-09-03', '7.50', 'REF-7', 'Miete'),
    );
    const upload = (body: string | Buffer) =>
      asToken('post', '/imports/file').attach(
        'file',
        Buffer.from(body),
        'auszug.xml',
      );
    const stage = async (body: string) =>
      (await upload(body).expect(201)).body as Detail;
    const commit = (run: Detail) =>
      asToken('post', `/imports/${run.id}/commit`).send({
        version: run.version,
        transaction_ids: run.items
          .filter((item) => item.status === 'new')
          .map((item) => item.id),
      });
    const statuses = (run: Detail) => run.items.map((item) => item.status);
    const heads = async () =>
      (
        await db.pool.query(
          'SELECT count(*)::int AS n FROM bookings WHERE tenant_id=$1',
          [owner.tenantId],
        )
      ).rows[0].n as number;
    const bankAccount = async (iban = 'DE02 1203 0000 0000 2020 51') => {
      const id = randomUUID();
      await db.pool.query(
        "INSERT INTO bank_accounts(id,tenant_id,name,iban) VALUES($1,$2,'Synthetic EUR',$3)",
        [id, owner.tenantId, iban],
      );
      return id;
    };

    beforeEach(() =>
      db.pool.query(
        "INSERT INTO chart_of_accounts(id,tenant_id,framework,number,name) VALUES($1,$2,'04','1800','Bank')",
        [randomUUID(), owner.tenantId],
      ),
    );

    it('imports the same file only once, also when two previews were open', async () => {
      await bankAccount();
      const first = await stage(file);
      const parallel = await stage(file);
      expect(statuses(first)).toEqual(['new', 'new', 'new']);
      expect(await heads()).toBe(0);
      expect((await commit(first).expect(200)).body.status).toBe('committed');
      expect(await heads()).toBe(3);
      expect((await commit(parallel).expect(409)).body.error).toBe(
        'preview_stale',
      );
      expect(statuses(await stage(file))).toEqual([
        'duplicate',
        'duplicate',
        'duplicate',
      ]);
      // A later file that overlaps the first one only adds what is new.
      const next = await stage(
        file.replace(
          '</Stmt>',
          entry('2026-09-04', '2.00', 'REF-8', 'Porto') + '</Stmt>',
        ),
      );
      expect(statuses(next).sort()).toEqual([
        'duplicate',
        'duplicate',
        'duplicate',
        'new',
      ]);
      expect(await heads()).toBe(3);
      expect(
        (await asToken('get', '/connections').expect(200)).body.items,
      ).toEqual([]);
    });

    it('asks before booking a movement the online fetch already delivered in other words', async () => {
      const c = await linkedConnection();
      const op = (
        await asSession('post', `/connections/${c.id}/operations`)
          .send({
            action: 'sync',
            pin: 'interactive-pin',
            account_ids: [c.accounts[0].id],
            from: '2026-09-01',
            to: '2026-09-02',
          })
          .expect(202)
      ).body as Operation;
      const online = (await settle(op.id, asSession)) as { import_id: string };
      await commit(
        (await asToken('get', `/imports/${online.import_id}`).expect(200))
          .body as Detail,
      ).expect(200);
      const before = await db.pool.query(
        'SELECT last_sync_at FROM bank_connections WHERE id=$1',
        [c.id],
      );
      const run = await stage(
        statement(entry('2026-09-02', '1.00', 'OTHER', 'Anderer Text')),
      );
      expect(run.items[0]).toMatchObject({
        status: 'review',
        review_reason: 'existing_booking_overlap',
      });
      const after = await db.pool.query(
        'SELECT last_sync_at FROM bank_connections WHERE id=$1',
        [c.id],
      );
      expect(after.rows).toEqual(before.rows);
    });

    it('hands the account over to a later online connection', async () => {
      const bankId = await bankAccount();
      await commit(
        await stage(statement(entry('2026-09-02', '1.00', 'X', 'Auszug'))),
      ).expect(200);
      const c = await runWithTenant(owner, () =>
        service.create(owner, {
          name: 'Synthetic FYRST',
          bank_id: '12030000',
          bank_url: 'https://bank.invalid/fints',
          user_id: 'interactive-login',
        }),
      );
      const connected = (
        await asSession('post', `/connections/${c.id}/operations`)
          .send({ action: 'connect', pin: 'interactive-pin' })
          .expect(202)
      ).body as Operation;
      await settle(connected.id, asSession);
      const map = (choice: object) =>
        asSession('put', `/connections/${c.id}/accounts`).send({
          operation_id: connected.id,
          accounts: [{ account_key: account.account_key, ...choice }],
        });
      expect(
        (await map({ name: 'Zweites Konto' }).expect(409)).body.error,
      ).toBe('existing_bank_account_required');
      const mapped = (await map({ bank_account_id: bankId }).expect(200))
        .body as { accounts: { id: string }[] };
      const op = (
        await asSession('post', `/connections/${c.id}/operations`)
          .send({
            action: 'sync',
            pin: 'interactive-pin',
            account_ids: [mapped.accounts[0].id],
            from: '2026-09-01',
            to: '2026-09-02',
          })
          .expect(202)
      ).body as Operation;
      const online = (await settle(op.id, asSession)) as { import_id: string };
      const detail = (
        await asToken('get', `/imports/${online.import_id}`).expect(200)
      ).body as Detail;
      expect(detail.items[0]).toMatchObject({
        status: 'review',
        review_reason: 'existing_booking_overlap',
      });
      // Files keep working on the account the bank connection now owns.
      expect(
        statuses(
          await stage(statement(entry('2026-09-02', '1.00', 'X', 'Auszug'))),
        ),
      ).toEqual(['duplicate']);
    });

    it('creates the bank account of an unknown IBAN only on request', async () => {
      expect((await upload(file).expect(422)).body.error).toBe(
        'statement_account_unknown',
      );
      const run = (
        await upload(file).field('account_name', ' Hausbank ').expect(201)
      ).body as Detail;
      await commit(run).expect(200);
      expect(
        statuses(
          (await upload(file).field('account_name', 'Nochmal').expect(201))
            .body as Detail,
        ),
      ).toEqual(['duplicate', 'duplicate', 'duplicate']);
      const accounts = await db.pool.query(
        'SELECT name,iban,skr_account FROM bank_accounts WHERE tenant_id=$1 AND NOT is_cash',
        [owner.tenantId],
      );
      // Without a ledger account nobody could book the imported transactions.
      expect(accounts.rows).toEqual([
        { name: 'Hausbank', iban: account.iban, skr_account: '1800' },
      ]);
      expect(
        (
          await upload(file.replace(account.iban, 'DE89370400440532013000'))
            .field('account_name', 'Zweitbank')
            .expect(422)
        ).body.error,
      ).toBe('statement_ledger_account_missing');
    });

    it('explains files it cannot assign or read and stores nothing', async () => {
      await bankAccount('DE89370400440532013000');
      const refused = async (body: string | Buffer, code: string) =>
        expect((await upload(body).expect(422)).body.error).toBe(code);
      await refused(file, 'statement_account_unknown');
      await refused(
        statement('', 'AT611904300234573201'),
        'statement_iban_unsupported',
      );
      await refused('Datum;Betrag', 'statement_unreadable');
      await refused(Buffer.from('PK\u0003\u0004'), 'statement_zipped');
      expect(
        (await asToken('post', '/imports/file').expect(422)).body.error,
      ).toBe('statement_missing');
      expect(
        (await upload(statement('', 'DE89370400440532013000')).expect(201))
          .body,
      ).toEqual({ status: 'no_transactions', items: [] });
      await asToken(
        'post',
        '/imports/file',
        await apiToken(owner, ['read']),
      ).expect(403);
      const stored = await db.pool.query(
        'SELECT count(*)::int AS n FROM bank_connections WHERE tenant_id=$1',
        [owner.tenantId],
      );
      expect(stored.rows).toEqual([{ n: 0 }]);
    });
  });

  it('stores login and PIN write-only, encrypted, and never returns them', async () => {
    const c = await linkedConnection();
    // A token can neither set nor delete credentials.
    expect(
      (
        await asToken('put', `/connections/${c.id}/credentials`)
          .send({ user_id: LOGIN, pin: PIN })
          .expect(403)
      ).body.error,
    ).toBe('session_required');
    await asToken('delete', `/connections/${c.id}/credentials`).expect(403);

    const saved = await asSession('put', `/connections/${c.id}/credentials`)
      .send({ user_id: LOGIN, pin: PIN })
      .expect(200);
    expect(saved.body.credentials).toEqual({
      stored: true,
      updated_at: expect.any(String),
    });
    expect(saved.body.user_id_hint).toBe('');

    for (const res of [
      saved,
      await asSession('get', '/connections').expect(200),
      await asToken('get', '/connections').expect(200),
      await asToken('get', '/status').expect(200),
    ]) {
      expect(res.text).not.toContain(LOGIN);
      expect(res.text).not.toContain(PIN);
      expect(res.text).not.toMatch(/sealed|key_id/);
    }
    expect(
      (await asToken('get', '/status').expect(200)).body.credential_storage,
    ).toEqual({ available: true, reason: null });

    const row = (
      await db.pool.query(
        'SELECT * FROM bank_connection_credentials WHERE connection_id=$1',
        [c.id],
      )
    ).rows[0] as { sealed: string; tenant_id: string };
    expect(row.sealed).toMatch(/^v1\./);
    expect(row.tenant_id).toBe(owner.tenantId);
    // The plaintext login identifier moves into the encrypted record.
    expect(
      (
        await db.pool.query(
          'SELECT user_id FROM bank_connections WHERE id=$1',
          [c.id],
        )
      ).rows[0].user_id,
    ).toBeNull();
    await secretFree();

    const removed = await asSession(
      'delete',
      `/connections/${c.id}/credentials`,
    ).expect(200);
    expect(removed.body.credentials).toEqual({
      stored: false,
      updated_at: null,
    });
    expect(
      (
        await db.pool.query(
          'SELECT count(*)::int AS n FROM bank_connection_credentials WHERE connection_id=$1',
          [c.id],
        )
      ).rows[0].n,
    ).toBe(0);
    const actions = (
      await db.pool.query(
        "SELECT action, after FROM audit_events WHERE entity_id=$1 AND action LIKE 'banking.credentials.%' ORDER BY id",
        [c.id],
      )
    ).rows as { action: string }[];
    expect(actions.map((a) => a.action).sort()).toEqual([
      'banking.credentials.delete',
      'banking.credentials.store',
    ]);
  });

  it('lets a token sync with stored credentials, wait for app approval and commit idempotently', async () => {
    const c = await linkedConnection();
    await asSession('put', `/connections/${c.id}/credentials`)
      .send({ user_id: LOGIN, pin: PIN })
      .expect(200);
    create.mockClear();
    sync.mockImplementationOnce(() => Promise.resolve(approval));
    const body = {
      action: 'sync',
      account_ids: c.accounts.map((a) => a.id),
      from: '2026-09-01',
      to: '2026-09-03',
    };

    const started = (
      await asToken('post', `/connections/${c.id}/operations`)
        .send(body)
        .expect(202)
    ).body as Operation;
    // The bank dialog received the decrypted values; the agent never did.
    expect(create.mock.calls[0][0]).toMatchObject({ user_id: LOGIN, pin: PIN });
    const pending = await settle(started.id);
    expect(pending.state).toBe('approval_pending');
    expect(pending.challenge?.decoupled).toBe(true);
    // Neither a TAN from a token nor another principal's view of the dialog.
    expect(
      (
        await asToken('post', `/operations/${started.id}/continue`)
          .send({ tan: '123456' })
          .expect(403)
      ).body.error,
    ).toBe('session_required');
    await asSession('get', `/operations/${started.id}`).expect(404);
    await new Promise((resolve) => setTimeout(resolve, 1050));
    await asToken('post', `/operations/${started.id}/continue`)
      .send({})
      .expect(200);
    const ready = await settle(started.id);
    expect(ready.state).toBe('preview_ready');

    const detail = (
      await asToken('get', `/imports/${ready.import_id}`).expect(200)
    ).body as { version: number; items: { id: string; status: string }[] };
    expect(detail.items.map((i) => i.status)).toEqual(['new']);
    const commit = {
      version: detail.version,
      transaction_ids: detail.items.map((i) => i.id),
    };
    const first = (
      await asToken('post', `/imports/${ready.import_id}/commit`)
        .send(commit)
        .expect(200)
    ).body as { status: string; counts: { imported: number } };
    expect(first.status).toBe('committed');
    expect(first.counts.imported).toBe(1);
    const replay = (
      await asToken('post', `/imports/${ready.import_id}/commit`)
        .send(commit)
        .expect(200)
    ).body as typeof first;
    expect(replay.counts).toEqual(first.counts);
    const heads = async () =>
      (
        await db.pool.query(
          "SELECT count(*)::int AS n FROM bookings WHERE tenant_id=$1 AND type='bank'",
          [owner.tenantId],
        )
      ).rows[0].n as number;
    expect(await heads()).toBe(1);
    const audit = (
      await db.pool.query(
        "SELECT after FROM audit_events WHERE action='banking.import.commit' AND entity_id=$1",
        [ready.import_id],
      )
    ).rows as { after: Record<string, unknown> }[];
    expect(audit).toHaveLength(1);
    expect(audit[0].after.via).toBe('token');

    // Same window again: the existing dedupe marks the movement as duplicate.
    const again = (
      await asToken('post', `/connections/${c.id}/operations`)
        .send(body)
        .expect(202)
    ).body as Operation;
    const second = await settle(again.id);
    expect(second.state).toBe('preview_ready');
    const repeat = (
      await asToken('get', `/imports/${second.import_id}`).expect(200)
    ).body as { items: { status: string }[] };
    expect(repeat.items.map((i) => i.status)).toEqual(['duplicate']);
    expect(await heads()).toBe(1);
    await secretFree();
  });

  it('limits tokens to sync, polling and commit', async () => {
    const c = await linkedConnection();
    const sync = {
      action: 'sync',
      account_ids: c.accounts.map((a) => a.id),
      from: '2026-09-01',
      to: '2026-09-03',
    };
    expect(
      (
        await asToken('post', `/connections/${c.id}/operations`)
          .send(sync)
          .expect(409)
      ).body.error,
    ).toBe('credentials_missing');
    await asSession('put', `/connections/${c.id}/credentials`)
      .send({ user_id: LOGIN, pin: PIN })
      .expect(200);
    await asToken('post', `/connections/${c.id}/operations`)
      .send({ action: 'connect' })
      .expect(403);
    expect(
      (
        await asToken('post', `/connections/${c.id}/operations`)
          .send({ ...sync, pin: 'x' })
          .expect(422)
      ).body.error,
    ).toBe('pin_not_accepted');
    await asToken('patch', `/connections/${c.id}`)
      .send({ reset_tan: true })
      .expect(403);
    await asToken('delete', `/connections/${c.id}`).expect(403);
    await asToken('post', '/connections')
      .send({
        name: 'x',
        bank_id: '12030000',
        bank_url: 'https://bank.invalid/fints',
        user_id: 'x',
      })
      .expect(403);
    const readOnly = await apiToken(owner, ['read']);
    expect(
      (
        await asToken('post', `/connections/${c.id}/operations`, readOnly)
          .send(sync)
          .expect(403)
      ).body.error,
    ).toBe('insufficient_scope');
    await db.pool.query(
      'UPDATE api_tokens SET revoked_at=now() WHERE tenant_id=$1',
      [owner.tenantId],
    );
    await asToken('get', '/connections').expect(401);
    expect(create).toHaveBeenCalledTimes(1); // only the interactive connect
  });

  it('refuses to store credentials without a server key', async () => {
    const c = await linkedConnection();
    const key = config.get<string>('FINTS_CREDENTIALS_KEY');
    config.set('FINTS_CREDENTIALS_KEY', '');
    try {
      expect(
        (
          await asSession('put', `/connections/${c.id}/credentials`)
            .send({ user_id: LOGIN, pin: PIN })
            .expect(503)
        ).body.error,
      ).toBe('fints_credentials_key_missing');
      expect(
        (await asSession('get', '/status').expect(200)).body.credential_storage,
      ).toEqual({ available: false, reason: 'fints_credentials_key_missing' });
    } finally {
      config.set('FINTS_CREDENTIALS_KEY', key);
    }
    await secretFree();
  });
});
