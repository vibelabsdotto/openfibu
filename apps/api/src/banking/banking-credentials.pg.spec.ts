import { INestApplication, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { randomBytes, randomUUID } from 'node:crypto';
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
import { BankingService, berlinDay } from './banking.service';
import { BankSyncService } from './banking.sync';
import { fintsProvider } from './banking.providers';
import { vividProvider } from './vivid';
import { BilanzService } from '../bilanz/bilanz.service';
import { BankingController } from './banking.controller';
import type { BankingAdapter, Operation } from './banking.types';
import type { FintsAccount, FintsStep, FintsTransaction } from './fints/types';
import { devTestDatabaseUrl } from '../database/testing/dev-database';

// Sentinels: none of these may appear in any response, row, audit or log.
const LOGIN = 'Sentinel-Login-7Q4';
const PIN = 'Sentinel-Pin-93X';
const VIVID_KEY = 'vivid_sk_v1_Sentinel-Key-5TT';

const daysAgo = (days: number) =>
  berlinDay(new Date(Date.now() - days * 86400000));
const DAY = daysAgo(1);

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
  booking_date: DAY,
  value_date: DAY,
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
      as_of: DAY + 'T12:00:00Z',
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
describe('Bank connections and the fetch for all accounts on PostgreSQL', () => {
  jest.setTimeout(120000);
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
    const target = devTestDatabaseUrl();
    admin = new DatabaseService(target);
    await admin.check();
    await admin.pool.query(`CREATE SCHEMA "${schema}"`);
    const url = new URL(target);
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
    const providers = [fintsProvider(config, adapter), vividProvider];
    service = new BankingService(store, config, providers, invoices);
    const collective = new BankSyncService(
      service,
      store,
      new BilanzService(db),
      providers,
    );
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
        { provide: BankSyncService, useValue: collective },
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
        user_id: LOGIN,
        pin: PIN,
      }),
    );
    const op = (
      await asSession('post', `/connections/${c.id}/operations`)
        .send({ action: 'connect' })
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
    expect(dump).not.toContain(VIVID_KEY);
  }
  type Account = {
    id: string;
    name: string;
    state: string;
    from: string;
    gap: unknown;
    new: number;
    duplicate: number;
    review: number;
    balance_eur: string | null;
    difference_eur: string | null;
    import_id: string | null;
    operation: { id: string; state: string } | null;
    error: { code: string; message: string } | null;
  };
  type Sync = { id: string; state: string; accounts: Account[] };
  /** Starts the one fetch and waits until no bank is working any more. */
  async function fetchAll(body: object = {}): Promise<Sync> {
    let run = (await asToken('post', '/sync').send(body).expect(202))
      .body as Sync;
    for (let i = 0; i < 400 && run.state === 'running'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      run = (await asToken('get', '/sync').expect(200)).body as Sync;
    }
    return run;
  }
  const heads = async () =>
    (
      await db.pool.query(
        "SELECT count(*)::int AS n FROM bookings WHERE tenant_id=$1 AND type='bank'",
        [owner.tenantId],
      )
    ).rows[0].n as number;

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

  describe('one fetch for all accounts', () => {
    const vividAccount = randomUUID();
    const vividIban = 'DE89370400440532013000';
    const payment = {
      id: 'vivid-one',
      account_id: vividAccount,
      account_type: 'current',
      state: 'completed',
      currency: 'EUR',
      amount: '-12.34',
      show_at: DAY + 'T10:00:00Z',
      created_at: DAY + 'T10:00:00Z',
      updated_at: DAY + 'T10:00:00Z',
      reference: 'Synthetic order',
    };
    let vivid: jest.SpiedFunction<typeof fetch>;
    let rows: object[];
    const answer = (body: object, status = 200) =>
      Promise.resolve(new Response(JSON.stringify(body), { status }));

    beforeEach(() => {
      rows = [payment, { ...payment, id: 'held', state: 'pending' }];
      vivid = jest.spyOn(globalThis, 'fetch').mockImplementation((url, init) =>
        (url as string).endsWith('/accounts/current/list')
          ? answer({
              accounts: [
                {
                  id: vividAccount,
                  name: 'Vivid EUR',
                  currency: 'EUR',
                  state: 'active',
                  balance: { available: '87.66', pending: null },
                  account_details: [{ iban: vividIban, type: 'local' }],
                },
              ],
            })
          : answer({
              transactions: (init!.body as string).includes('"state":"pending"')
                ? [{ ...payment, state: 'pending', amount: '-20.00' }]
                : rows,
              next_cursor: null,
            }),
      );
    });
    afterEach(() => vivid.mockRestore());

    /** What the earlier import on the command line left behind: a linked
     * account that was never marked as fetchable, and no key. */
    async function vividConnection() {
      const id = randomUUID();
      const bank = randomUUID();
      await db.pool.query(
        "INSERT INTO bank_accounts(id,tenant_id,name,iban) VALUES($1,$2,'Vivid',$3)",
        [bank, owner.tenantId, vividIban],
      );
      await db.pool.query(
        "INSERT INTO bank_connections(id,tenant_id,name,bank_id,bank_url,status) VALUES($1,$2,'Vivid Business','vivid','https://api.prime.vivid.money/sme-integration/api/v1','connected')",
        [id, owner.tenantId],
      );
      await db.pool.query(
        "INSERT INTO bank_account_links(id,tenant_id,connection_id,bank_account_id,account_key,account_identity,iban,name) VALUES($1,$2,$3,$4,$5,'legacy',$6,'Vivid Business')",
        [randomUUID(), owner.tenantId, id, bank, vividAccount, vividIban],
      );
      return id;
    }
    const byName = (run: Sync, name: string) =>
      run.accounts.find((a) => a.name === name)!;

    it('takes over the other bank when one fails, and keeps the Vivid key out of every answer and log', async () => {
      await linkedConnection();
      const id = await vividConnection();
      expect(byName(await fetchAll(), 'Vivid')).toMatchObject({
        state: 'setup_required',
        error: { code: 'credentials_missing' },
      });
      expect(vivid).not.toHaveBeenCalled();
      // Adding Vivid again continues the known connection.
      const added = await asSession('post', '/connections')
        .send({ bank: 'vivid', name: 'Vivid', api_key: VIVID_KEY })
        .expect(201);
      expect(added.body).toMatchObject({
        id,
        bank: 'vivid',
        credentials: { stored: true },
      });
      sync.mockRejectedValueOnce(
        Object.assign(new Error('x'), { code: 'fints_bank_rejected' }),
      );
      const before = await heads();
      const run = await fetchAll();
      expect(run.state).toBe('incomplete');
      expect(byName(run, 'Bank')).toMatchObject({
        state: 'failed',
        error: { code: 'fints_bank_rejected' },
      });
      expect(byName(run, 'Vivid')).toMatchObject({
        state: 'done',
        new: 1,
        // 87.66 available plus 20.00 on hold.
        balance_eur: '107.66',
        error: null,
      });
      expect(await heads()).toBe(before + 1);
      expect(vivid.mock.calls[0][1]?.headers).toMatchObject({
        Authorization: VIVID_KEY,
      });
      const again = await fetchAll();
      expect(again.state).toBe('completed');
      expect(byName(again, 'Vivid')).toMatchObject({ new: 0, duplicate: 1 });
      expect(await heads()).toBe(before + 1);

      vivid.mockImplementation(() =>
        answer(
          { errors: [{ code: 'address_not_allowed', message: VIVID_KEY }] },
          401,
        ),
      );
      const refused = await fetchAll();
      // An answer that repeats the key is not even read for its code.
      expect(byName(refused, 'Vivid').state).toBe('failed');
      vivid.mockImplementation(() =>
        answer({ errors: [{ code: 'address_not_allowed' }] }, 401),
      );
      const blocked = await fetchAll();
      expect(byName(blocked, 'Vivid').error).toMatchObject({
        code: 'vivid_address_not_allowed',
        message: expect.stringContaining('IP-Adresse'),
      });
      for (const res of [
        added,
        await asSession('get', '/connections').expect(200),
        await asSession('get', '/status').expect(200),
        await asSession('get', '/sync').expect(200),
      ])
        expect(res.text).not.toContain(VIVID_KEY);
      await secretFree();
    });

    it('takes over one bank while another waits for the approval, and never runs twice', async () => {
      await linkedConnection();
      await vividConnection();
      await asSession('post', '/connections')
        .send({ bank: 'vivid', name: 'Vivid', api_key: VIVID_KEY })
        .expect(201);
      sync.mockResolvedValueOnce(approval);
      const waiting = await fetchAll();
      expect(waiting.state).toBe('waiting');
      expect(byName(waiting, 'Vivid')).toMatchObject({ state: 'done', new: 1 });
      expect(byName(waiting, 'Bank')).toMatchObject({
        state: 'waiting',
        operation: { state: 'approval_pending' },
      });
      expect(await heads()).toBe(1);
      const second = (await asToken('post', '/sync').send({}).expect(202))
        .body as Sync;
      expect(second.id).toBe(waiting.id);
      expect(sync).toHaveBeenCalledTimes(1);
      // The server notices the approval without any further request.
      await new Promise((resolve) => setTimeout(resolve, 1300));
      const done = (await asToken('get', '/sync').expect(200)).body as Sync;
      expect(done).toMatchObject({ id: waiting.id, state: 'completed' });
      expect(continuation).toHaveBeenCalledTimes(1);
      expect(await heads()).toBe(2);
    });

    it('fetches an abandoned preview again and books it once', async () => {
      await linkedConnection();
      const old = daysAgo(40);
      nextSync = preview();
      nextSync.transactions = [{ ...transaction, booking_date: old }];
      const seen = await fetchAll({ preview: true, from: daysAgo(45) });
      expect(byName(seen, 'Bank')).toMatchObject({ state: 'done', new: 1 });
      expect(await heads()).toBe(0);
      const taken = await fetchAll();
      expect(byName(taken, 'Bank')).toMatchObject({ from: old, new: 1 });
      expect(await heads()).toBe(1);
      // Nothing is left behind now, so the next fetch starts near today.
      nextSync = preview();
      nextSync.transactions = [];
      expect(byName(await fetchAll(), 'Bank')).toMatchObject({
        from: daysAgo(3),
        new: 0,
      });
      expect(await heads()).toBe(1);
    });

    it('leaves a discarded preview alone', async () => {
      await linkedConnection();
      const old = daysAgo(40);
      nextSync = preview();
      nextSync.transactions = [{ ...transaction, booking_date: old }];
      await fetchAll({ preview: true, from: daysAgo(45) });
      const { body } = await asSession('get', '/imports').expect(200);
      const [{ id }] = (body as { items: { id: string }[] }).items;
      await asSession('post', `/imports/${id}/discard`).send({}).expect(200);
      nextSync = preview();
      nextSync.transactions = [];
      expect(byName(await fetchAll(), 'Bank')).toMatchObject({
        from: daysAgo(3),
        new: 0,
      });
    });

    it('books what is settled when an announced movement lies in the future', async () => {
      await linkedConnection();
      nextSync = preview();
      nextSync.transactions = [
        transaction,
        {
          ...transaction,
          bank_reference: 'SYNTHETIC-REF-2',
          source_index: 1,
          booked: false,
          booking_date: daysAgo(-3),
        },
      ];
      const run = await fetchAll();
      expect(byName(run, 'Bank')).toMatchObject({ state: 'done', new: 1 });
      expect(await heads()).toBe(1);
    });

    it('books an announced movement by itself once it is settled', async () => {
      await linkedConnection();
      nextSync = preview();
      nextSync.transactions = [{ ...transaction, booked: false }];
      expect(byName(await fetchAll(), 'Bank')).toMatchObject({ new: 0 });
      expect(await heads()).toBe(0);
      nextSync = preview();
      nextSync.transactions = [transaction];
      expect(byName(await fetchAll(), 'Bank')).toMatchObject({
        new: 1,
        review: 0,
      });
      expect(await heads()).toBe(1);
    });

    it('books two equal payments of one day with their own references, and only once', async () => {
      await linkedConnection();
      nextSync = preview();
      nextSync.transactions = [
        transaction,
        { ...transaction, bank_reference: 'SYNTHETIC-REF-2', source_index: 1 },
      ];
      expect(byName(await fetchAll(), 'Bank')).toMatchObject({ new: 2 });
      expect(await heads()).toBe(2);
      expect(byName(await fetchAll(), 'Bank')).toMatchObject({
        new: 0,
        duplicate: 2,
      });
      expect(await heads()).toBe(2);
    });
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
      await fetchAll();
      expect(await heads()).toBe(1);
      const before = await db.pool.query(
        'SELECT last_sync_at FROM bank_connections WHERE id=$1',
        [c.id],
      );
      const run = await stage(
        statement(entry(DAY, '1.00', 'OTHER', 'Anderer Text')),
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
        await stage(statement(entry(DAY, '1.00', 'X', 'Auszug'))),
      ).expect(200);
      const c = await runWithTenant(owner, () =>
        service.create(owner, {
          name: 'Synthetic FYRST',
          bank_id: '12030000',
          bank_url: 'https://bank.invalid/fints',
          user_id: LOGIN,
          pin: PIN,
        }),
      );
      const connected = (
        await asSession('post', `/connections/${c.id}/operations`)
          .send({ action: 'connect' })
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
      await map({ bank_account_id: bankId }).expect(200);
      const online = (await fetchAll()).accounts[0];
      const detail = (
        await asToken('get', `/imports/${online.import_id}`).expect(200)
      ).body as Detail;
      expect(detail.items[0]).toMatchObject({
        status: 'review',
        review_reason: 'existing_booking_overlap',
      });
      // Files keep working on the account the bank connection now owns.
      expect(
        statuses(await stage(statement(entry(DAY, '1.00', 'X', 'Auszug')))),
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
      // The chart had only one bank account; the next one is added on demand.
      await upload(file.replace(account.iban, 'DE89370400440532013000'))
        .field('account_name', 'Zweitbank')
        .expect(201);
      const second = await db.pool.query(
        `SELECT a.skr_account,c.name FROM bank_accounts a JOIN chart_of_accounts c
         ON c.tenant_id=a.tenant_id AND c.number=a.skr_account WHERE a.tenant_id=$1 AND a.name='Zweitbank'`,
        [owner.tenantId],
      );
      expect(second.rows).toEqual([{ skr_account: '1810', name: 'Zweitbank' }]);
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
      'banking.credentials.store',
    ]);
  });

  it('limits tokens to the fetch, its approval and commit', async () => {
    const c = await linkedConnection();
    create.mockClear();
    sync.mockResolvedValueOnce({
      state: 'tan_required',
      challenge: { text: 'Code', decoupled: false, retry_after_ms: 0 },
    });
    const waiting = await fetchAll();
    // The bank dialog received the decrypted values; the agent never did.
    expect(create.mock.calls[0][0]).toMatchObject({ user_id: LOGIN, pin: PIN });
    const { operation } = waiting.accounts[0];
    expect(
      (
        await asToken('post', `/operations/${operation!.id}/continue`)
          .send({ tan: '123456' })
          .expect(403)
      ).body.error,
    ).toBe('session_required');
    // Another owner session of the same company may answer the bank.
    await asSession('post', `/operations/${operation!.id}/continue`)
      .send({ tan: '123456' })
      .expect(200);
    await settle(operation!.id);
    expect(await heads()).toBe(1);
    const audit = (
      await db.pool.query(
        "SELECT after FROM audit_events WHERE action='banking.import.commit' AND tenant_id=$1",
        [owner.tenantId],
      )
    ).rows as { after: Record<string, unknown> }[];
    expect(audit).toHaveLength(1);
    await secretFree();

    await asToken('post', `/connections/${c.id}/operations`)
      .send({ action: 'connect' })
      .expect(403);
    await asToken('patch', `/connections/${c.id}`)
      .send({ reset_tan: true })
      .expect(403);
    await asToken('delete', `/connections/${c.id}`).expect(403);
    await asToken('post', '/connections')
      .send({ bank: 'vivid', name: 'x', api_key: 'x' })
      .expect(403);
    const readOnly = await apiToken(owner, ['read']);
    expect(
      (await asToken('post', '/sync', readOnly).send({}).expect(403)).body
        .error,
    ).toBe('insufficient_scope');
    await db.pool.query(
      'UPDATE api_tokens SET revoked_at=now() WHERE tenant_id=$1',
      [owner.tenantId],
    );
    await asToken('get', '/connections').expect(401);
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
