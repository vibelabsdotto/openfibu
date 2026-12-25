import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { defer, firstValueFrom } from 'rxjs';
import { DatabaseService } from '../database/database.service';
import { devTestDatabaseUrl } from '../database/testing/dev-database';
import { ReadCacheInterceptor } from './read-cache.interceptor';
import { runWithTenant } from './tenant';

const schema = `read_cache_${randomUUID().replaceAll('-', '')}`;
const db = new DatabaseService(devTestDatabaseUrl());

beforeAll(async () => {
  await db.pool.query(`CREATE SCHEMA "${schema}"`);
  await db.pool.query(`CREATE TABLE "${schema}".t(tenant text, n int)`);
  await db.pool.query(`INSERT INTO "${schema}".t VALUES ('a',1),('b',10)`);
});
afterAll(async () => {
  await db.pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await db.onModuleDestroy();
});

const rise = () => db.pool.query(`UPDATE "${schema}".t SET n=n+1`);

function client() {
  const interceptor = new ReadCacheInterceptor(db);
  let computed = 0;
  const get = async (
    tenantId = 'a',
    url = '/v1/stats',
    delay = 0,
    role: 'owner' | 'member' = 'owner',
  ) => {
    const auth = { tenantId, email: 'x@example.test', role, via: 'session' };
    const request = {
      method: 'GET',
      originalUrl: url,
      route: { path: url },
      auth,
    };
    const response = { setHeader: () => undefined, locals: {} };
    const context = {
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => response,
      }),
    } as unknown as ExecutionContext;
    const next: CallHandler = {
      handle: () =>
        defer(async () => {
          computed++;
          const found = await db.pool.query<{ n: number }>(
            `SELECT n FROM "${schema}".t WHERE tenant=$1`,
            [tenantId],
          );
          if (delay) await new Promise((done) => setTimeout(done, delay));
          return { n: found.rows[0].n, role };
        }),
    };
    const answer = await runWithTenant(
      { tenantId, email: auth.email, role },
      () => firstValueFrom(interceptor.intercept(context, next)),
    );
    return (typeof answer === 'string' ? JSON.parse(answer) : answer) as {
      n: number;
      role: string;
    };
  };
  return { get, computed: () => computed };
}

it('never answers with the state before a write', async () => {
  const { get } = client();
  let { n } = await get();
  for (let i = 0; i < 20; i++) {
    await rise();
    expect((await get()).n).toBe(++n);
  }
});

it('does not serve a read that began before a write to one that began after it', async () => {
  const { get } = client();
  const before = get('a', '/v1/stats', 200);
  await new Promise((done) => setTimeout(done, 100));
  await rise();
  const after = (await get()).n;
  expect((await before).n).toBe(after - 1);
  expect((await get()).n).toBe(after);
});

it('keeps companies and roles apart', async () => {
  const { get } = client();
  const a = await get('a');
  const b = await get('b');
  expect(b.n).not.toBe(a.n);
  expect((await get('a', '/v1/stats', 0, 'member')).role).toBe('member');
  expect((await get('a')).role).toBe('owner');
});

it('computes a route that is not on the list every time', async () => {
  const { get, computed } = client();
  await get('a', '/v1/banking/status');
  await get('a', '/v1/banking/status');
  expect(computed()).toBe(2);
});
