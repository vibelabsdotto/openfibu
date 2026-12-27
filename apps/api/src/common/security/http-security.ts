import type { Express, RequestHandler } from 'express';
import { json } from 'express';
import helmet from 'helmet';
import { Logger } from '@nestjs/common';
import { compressResponses } from '../http-compression';
import { internalCaller } from '../../auth/internal-call';
import { OriginGuardMiddleware } from './origin-guard';
import {
  AuthRateLimiter,
  authRateLimitIpKey,
  requestIp,
} from './auth-rate-limit';
import {
  DEV_LOGIN_LOOPBACK_HEADER,
  DEV_LOGIN_PATH,
  isLoopbackSocket,
} from '../../auth/dev-login';

/** Shared production/test middleware order. No body parser runs before the
 * Better Auth handler. Auth requests require a bounded, declared body size. */
export function configureHttpSecurity(
  app: Express,
  options: { allowedOrigins: string[]; trustedProxyCidrs?: string[] },
  authHandler: RequestHandler,
  limiter: AuthRateLimiter,
): void {
  const logger = new Logger('HttpSecurity');
  app.set(
    'trust proxy',
    options.trustedProxyCidrs?.length ? options.trustedProxyCidrs : false,
  );
  app.disable('x-powered-by');
  app.use(helmet({ contentSecurityPolicy: false }));
  app.use(compressResponses);
  const originGuard = new OriginGuardMiddleware(options.allowedOrigins);
  // Raw adapter errors stop here: neither Express nor the console sees them.
  const handleAuth: RequestHandler = (req, res) => {
    const failed = () => {
      logger.error('auth_handler_failed');
      if (!res.headersSent) res.status(500).json({ error: 'internal_error' });
    };
    // Do not strip /api/auth from req.url. Better Auth owns its full base path.
    try {
      Promise.resolve(authHandler(req, res, failed)).catch(failed);
    } catch {
      failed();
    }
  };
  // Public descriptions of the login for /mcp. Clients try several addresses,
  // so a miss does not count as a failed login. Whole paths only: Better Auth
  // resolves "/../" and would answer for another endpoint.
  app.use((req, res, next) => {
    if (
      req.method === 'GET' &&
      /^\/\.well-known\/oauth-(?:protected-resource|authorization-server)(?:\/mcp|\/api\/auth)?$/.test(
        req.path,
      )
    )
      handleAuth(req, res, next);
    else next();
  });
  app.use((req, res, next) => {
    const isAuth = /^\/api\/auth(?:\/|$)/i.test(req.path);
    const isInvitation = /^\/v1\/users\/accept-invitation\/?$/i.test(req.path);
    if (!isAuth && !isInvitation) {
      next();
      return;
    }
    // Replace, never append or trust the client-supplied internal IP header.
    req.headers['x-va-client-ip'] = requestIp(req);
    // Same for the loopback marker: only the TCP peer counts, never a header
    // or the proxy-derived req.ip.
    delete req.headers[DEV_LOGIN_LOOPBACK_HEADER];
    if (isLoopbackSocket(req.socket?.remoteAddress))
      req.headers[DEV_LOGIN_LOOPBACK_HEADER] = '1';
    else if (isAuth && DEV_LOGIN_PATH.test(req.path)) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    let complete: (success: boolean) => void;
    try {
      // A budget of its own: requests of the app that end with a sign-out must
      // not lock the person out of signing in again.
      complete = limiter.reserve(`auth:${authRateLimitIpKey(req)}`);
    } catch {
      res.setHeader('Retry-After', '60');
      res.status(429).json({ error: 'rate_limited' });
      return;
    }
    // An attempt the client breaks off counts as failed.
    res.once('close', () =>
      complete(res.writableFinished && res.statusCode < 400),
    );
    if (isAuth && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const length = req.headers['content-length'];
      if (length === undefined || !/^\d+$/.test(length)) {
        res.status(411).json({ error: 'content_length_required' });
        return;
      }
      if (Number(length) > 65_536 || req.headers['content-encoding']) {
        res.status(413).json({ error: 'payload_too_large' });
        return;
      }
    }
    if (!isAuth) {
      next();
      return;
    }
    handleAuth(req, res, next);
  });
  // Public sign-ups create companies and send mail, so every attempt counts,
  // not only failed ones. Per process, like the limiter above.
  const signUps = new AuthRateLimiter({ maxFailures: 10, windowMs: 3_600_000 });
  app.use((req, res, next) => {
    if (
      req.method === 'POST' &&
      /^\/v1\/users\/sign-up(?:\/confirm)?\/?$/i.test(req.path)
    ) {
      try {
        signUps.reserve(authRateLimitIpKey(req));
      } catch {
        res.setHeader('Retry-After', '3600');
        res.status(429).json({ error: 'rate_limited' });
        return;
      }
    }
    next();
  });
  // /mcp accepts only a bearer token, never the session cookie, and reads its
  // body after it has checked that token. Its own calls to /v1 carry no
  // browser credentials either.
  const isMcp = (path: string) => /^\/mcp(?:\/|$)/i.test(path);
  app.use((req, res, next) => {
    if (isMcp(req.path) || internalCaller(req)) {
      next();
      return;
    }
    try {
      originGuard.use(req, res, next);
    } catch {
      res.status(401).json({ error: 'unauthorized' });
    }
  });
  const parseJson = json({ limit: '1mb' });
  app.use((req, res, next) => {
    if (isMcp(req.path)) next();
    else parseJson(req, res, next);
  });
}
