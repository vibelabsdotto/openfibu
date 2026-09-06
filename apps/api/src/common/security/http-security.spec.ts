import express from 'express';
import supertest from 'supertest';
import { ConfigService } from '@nestjs/config';
import { toNodeHandler } from 'better-auth/node';
import { createAuth } from '../../auth/auth';
import { AuthRateLimiter } from './auth-rate-limit';
import { configureHttpSecurity } from './http-security';

function server() {
  const app = express();
  const auth = createAuth(
    {} as never,
    new ConfigService({
      BETTER_AUTH_SECRET: 'synthetic-http-test-secret-with-thirty-two-bytes',
      BETTER_AUTH_URL: 'http://localhost:3120',
      CORS_ORIGIN: 'https://web.example.test',
    }),
  );
  configureHttpSecurity(
    app,
    { allowedOrigins: ['https://web.example.test'] },
    toNodeHandler(auth),
    new AuthRateLimiter(),
  );
  app.post('/v1/action', (_req, res) => res.json({ ok: true }));
  return supertest(app);
}
describe('production middleware HTTP boundaries', () => {
  it('keeps the /api/auth prefix and security headers on the actual auth handler', async () => {
    const res = await server().get('/api/auth/ok');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true });
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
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
