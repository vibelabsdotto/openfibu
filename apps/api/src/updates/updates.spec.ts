import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AuthContext } from '../auth/auth.types';
import { runWithTenant } from '../common/tenant';
import type { DatabaseService } from '../database/database.service';
import { UpdatesService } from './updates.service';

const owner: AuthContext = {
  userId: 'u1',
  sessionId: 's1',
  email: 'owner@example.com',
  via: 'session',
  tenantId: '00000000-0000-4000-8000-000000000001',
  role: 'owner',
};
const token: AuthContext = {
  ...owner,
  sessionId: undefined,
  via: 'token',
  tokenId: 't1',
  scopes: ['read', 'write', 'admin'],
};

describe('updates of the self-hosted package', () => {
  const env = { ...process.env };
  const execute = jest.fn().mockResolvedValue({ rows: [] });
  const service = new UpdatesService({
    db: { execute },
  } as unknown as DatabaseService);
  let updater: Server;
  let asked: string[];
  let reply: { code: number; body: object };

  beforeEach(async () => {
    asked = [];
    reply = { code: 200, body: { current: '1.0.0' } };
    updater = createServer((req, res) => {
      let body = '';
      req.on('data', (part) => (body += part));
      req.on('end', () => {
        asked.push(`${req.method} ${req.url} ${body}`.trim());
        res.writeHead(reply.code).end(JSON.stringify(reply.body));
      });
    });
    await new Promise<void>((done) => updater.listen(0, '127.0.0.1', done));
    process.env.UPDATER_URL = `http://127.0.0.1:${(updater.address() as AddressInfo).port}`;
    process.env.OPENFIBU_VERSION = '1.0.0';
    delete process.env.OPENFIBU_PLATFORM;
    delete process.env.HOSTED_SIGN_UP;
    execute.mockClear();
  });
  afterEach(async () => {
    process.env = { ...env };
    await new Promise((done) => updater.close(done));
  });

  const start = (auth: AuthContext) =>
    runWithTenant(auth, () => service.start(auth, '1.1.0'));

  it('starts the confirmed version and writes who asked for it', async () => {
    await expect(start(owner)).resolves.toMatchObject({ available: true });
    expect(asked).toEqual(['POST /update {"version":"1.1.0"}']);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('says where the installation runs, because the log lies elsewhere', async () => {
    await expect(service.status()).resolves.toMatchObject({
      available: true,
      guide: 'terminal',
    });
    process.env.OPENFIBU_PLATFORM = 'coolify';
    await expect(service.status()).resolves.toMatchObject({
      available: true,
      guide: 'coolify',
    });
  });

  it('never starts or searches with an API token', async () => {
    await expect(start(token)).rejects.toMatchObject({ status: 403 });
    expect(() => service.check(token)).toThrow();
    expect(asked).toEqual([]);
  });

  it('passes on why the updater refused and records nothing', async () => {
    reply = { code: 409, body: { error: 'update_running' } };
    await expect(start(owner)).rejects.toMatchObject({
      status: 409,
      response: { error: 'update_running' },
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it.each([
    ['without an updater', { UPDATER_URL: '' }, 'terminal'],
    [
      'with an updater that does not answer',
      { UPDATER_URL: 'http://127.0.0.1:1' },
      'terminal',
    ],
    [
      'in Coolify',
      { UPDATER_URL: '', OPENFIBU_PLATFORM: 'coolify' },
      'coolify',
    ],
    ['on a server with many companies', { HOSTED_SIGN_UP: 'true' }, null],
  ])('names version and guide %s', async (_name, change, guide) => {
    Object.assign(process.env, change);
    await expect(service.status()).resolves.toEqual({
      available: false,
      current: '1.0.0',
      guide,
    });
    await expect(start(owner)).rejects.toMatchObject({ status: 409 });
    expect(asked).toEqual([]);
  });

  it('offers nothing when the updater reaches no installation', async () => {
    reply = { code: 200, body: { available: false } };
    await expect(service.status()).resolves.toEqual({
      available: false,
      current: '1.0.0',
      guide: 'terminal',
    });
  });

  it('admits that an own build belongs to no release', async () => {
    Object.assign(process.env, { UPDATER_URL: '', OPENFIBU_VERSION: '' });
    await expect(service.status()).resolves.toMatchObject({ current: null });
  });
});
