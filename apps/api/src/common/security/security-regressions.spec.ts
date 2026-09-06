import {
  AuthRateLimiter,
  authRateLimitKey,
  requestIp,
} from './auth-rate-limit';
import { OriginGuardMiddleware } from './origin-guard';
import type { Request, Response } from 'express';
import { redactMessage, redactStackTrace, redactText } from '../log-redaction';

describe('pre-auth, origin and log regression boundaries', () => {
  it('uses Express verified client IP, not arbitrary forwarded headers', () => {
    expect(
      requestIp({
        ip: '192.0.2.1',
        headers: { 'x-forwarded-for': 'evil' },
        socket: { remoteAddress: 'proxy' },
      }),
    ).toBe('192.0.2.1');
  });
  it('does not collapse cookie-only requests onto the empty bearer key', () => {
    const req = { headers: {} };
    expect(
      authRateLimitKey(req, { bearer: '', cookieHeader: 'session=a' }),
    ).not.toBe(
      authRateLimitKey(req, { bearer: '', cookieHeader: 'session=b' }),
    );
  });
  it('does not evict an active blocked client to admit a new key at capacity', () => {
    const limiter = new AuthRateLimiter({ maxEntries: 2, maxFailures: 1 });
    limiter.recordFailure('blocked');
    limiter.recordFailure('other');
    limiter.recordFailure('new');
    expect(limiter.check('blocked')).toBe(false);
  });
  it('a dummy bearer cannot exempt a cookie-authenticated write from CSRF protection', () => {
    const req = {
      method: 'POST',
      headers: {
        authorization: 'Bearer dummy',
        cookie: 'session=valid',
        origin: 'https://evil.example',
      },
    } as Request;
    const guard = new OriginGuardMiddleware(['https://app.example']);
    expect(() => guard.use(req, {} as Response, jest.fn())).toThrow();
  });
  it('rejects ambiguous duplicated origins instead of trusting the first', () => {
    const req = {
      method: 'POST',
      headers: { origin: ['https://app.example', 'https://evil.example'] },
    } as unknown as Request;
    expect(() =>
      new OriginGuardMiddleware(['https://app.example']).use(
        req,
        {} as Response,
        jest.fn(),
      ),
    ).toThrow();
  });
  it('redacts credential values in URL path segments and encoded emails', () => {
    const token = 'va_' + 'a'.repeat(48);
    const message = redactMessage(
      'GET',
      '/v1/tokens/' + token + '/alice%40example.test',
    );
    expect(message).not.toContain(token);
    expect(message).not.toContain('alice');
  });
  it('redacts JSON credential keys, DB connection passwords and standalone access tokens', () => {
    const token = 'va_' + 'a'.repeat(48);
    const message = redactText(
      'postgres://db:dbpass@host/db {"password":"jsonpass", "cookie":"sessionvalue"} ' +
        token,
    );
    for (const secret of ['dbpass', 'jsonpass', 'sessionvalue', token])
      expect(message).not.toContain(secret);
  });
  it('redacts standalone invitation redemption credentials', () => {
    const invite = 'vai_' + 'b'.repeat(64);
    expect(redactText(`redemption ${invite}`)).not.toContain(invite);
  });
  it('drops arbitrary exception payloads and only retains stack frames', () => {
    const out = redactStackTrace(
      'Error: failed query INSERT values (unstructured-secret)\nparams: private-person\n    at handler (/app/auth.ts:1:2)',
      'failed query INSERT values (unstructured-secret)\nparams: private-person',
    );
    expect(out).not.toContain('unstructured-secret');
    expect(out).not.toContain('private-person');
    expect(out).toContain('at handler');
  });
});
