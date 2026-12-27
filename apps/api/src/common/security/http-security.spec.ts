import express from 'express';
import { createServer, get } from 'node:http';
import type { AddressInfo } from 'node:net';
import supertest from 'supertest';
import { ConfigService } from '@nestjs/config';
import { toNodeHandler } from 'better-auth/node';
import { createAuth } from '../../auth/auth';
import { AuthRateLimiter, PARALLEL_LOOKUPS } from './auth-rate-limit';
import { configureHttpSecurity } from './http-security';

function application(limiter = new AuthRateLimiter(), env = 'test') {
  const app = express();
  const auth = createAuth(
    {} as never,
    new ConfigService({
      BETTER_AUTH_SECRET: 'synthetic-http-test-secret-with-thirty-two-bytes',
      BETTER_AUTH_URL: 'http://localhost:3120',
      CORS_ORIGIN: 'https://web.example.test',
      NODE_ENV: env,
    }),
  );
  configureHttpSecurity(
    app,
    { allowedOrigins: ['https://web.example.test'] },
    toNodeHandler(auth),
    limiter,
  );
  app.post('/v1/action', (_req, res) => res.json({ ok: true }));
  return app;
}
const server = () => supertest(application());
/** Sends the path as written; other clients resolve "/../" first. */
async function rawStatus(path: string) {
  const listening = createServer(application()).listen(0, 'localhost');
  await new Promise((resolve) => listening.once('listening', resolve));
  const { port } = listening.address() as AddressInfo;
  const status = await new Promise((resolve, reject) =>
    get({ host: 'localhost', port, path, agent: false }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', reject),
  );
  await new Promise((resolve) => listening.close(resolve));
  return status;
}
describe('production middleware HTTP boundaries', () => {
  it('keeps the /api/auth prefix and security headers on the actual auth handler', async () => {
    const res = await server().get('/api/auth/ok');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true });
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });
  it('describes the login for /mcp and opens no other way to the auth handler', async () => {
    const known = '/.well-known/oauth-protected-resource';
    expect(await rawStatus(`${known}/mcp`)).toBe(200);
    expect(await rawStatus(`${known}/../../api/auth/ok`)).toBe(404);
    expect(await rawStatus(`${known}/%2e%2e/%2e%2e/api/auth/ok`)).toBe(404);
  });
  it('limits all unauthenticated auth-route attempts before the handler, ignoring spoofed XFF', async () => {
    const req = server();
    const statuses = [];
    for (let i = 0; i < 15; i++) {
      const res = await req
        .post('/api/auth/sign-up/email')
        .set('x-forwarded-for', `192.0.2.${i}`)
        .set('origin', 'https://web.example.test')
        .send({
          email: 'closed@example.test',
          name: 'Synthetic',
          password: 'Synthetic-http-password',
        });
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(400));
    expect(statuses.slice(10)).toEqual(Array(5).fill(429));
  });
  it('leaves ten sign-in attempts per minute in production, not three', async () => {
    const req = supertest(application(undefined, 'production'));
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++)
      statuses.push(
        (
          await req
            .post('/api/auth/sign-in/email')
            .set('Origin', 'https://web.example.test')
            .send({ email: 'nobody@example.test' })
        ).status,
      );
    expect(statuses).toEqual([...Array(10).fill(400), 429]);
  });
  it('lets a person sign in again after a sign-out ended their running requests', async () => {
    const limiter = new AuthRateLimiter();
    // supertest connects over IPv4 or IPv6 loopback.
    for (const ip of ['127.0.0.1', '::1', '::ffff:127.0.0.1'])
      for (let i = 0; i < 60; i++)
        limiter.reserve(`old session ${ip} ${i % 6}`, {
          ipKey: `ip:${ip}`,
          parallel: PARALLEL_LOOKUPS,
        })(false);
    const res = await supertest(application(limiter)).get('/api/auth/ok');
    expect(res.status).toBe(200);
  });
  it('rejects oversized raw auth bodies before Better Auth parses them', async () => {
    const res = await server()
      .post('/api/auth/sign-in/email')
      .set('origin', 'https://web.example.test')
      .send({ email: 'closed@example.test', password: 'x'.repeat(70_000) });
    expect(res.status).toBe(413);
    expect(res.body).toEqual({ error: 'payload_too_large' });
  });
  it('returns flat JSON for CSRF middleware failures', async () => {
    const res = await server()
      .post('/v1/action')
      .set('cookie', 'vibe-accounting.session_token=synthetic')
      .set('authorization', 'Bearer dummy')
      .set('origin', 'https://evil.example')
      .send({});
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'unauthorized' });
  });
  it('does not let the auth router write raw adapter errors to console', async () => {
    const spy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      const res = await server()
        .post('/api/auth/sign-in/email')
        .set('origin', 'https://web.example.test')
        .send({
          email: 'closed@example.test',
          password: 'Synthetic-http-password',
        });
      expect(res.status).toBe(500);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
  it('validates cookie-free token format before granting the CSRF exemption', async () => {
    expect(
      (
        await server()
          .post('/v1/action')
          .set('authorization', 'Bearer invalid')
          .send({})
      ).status,
    ).toBe(401);
    expect(
      (
        await server()
          .post('/v1/action')
          .set('authorization', 'Bearer va_' + 'a'.repeat(48))
          .send({})
      ).status,
    ).toBe(200);
  });
});
