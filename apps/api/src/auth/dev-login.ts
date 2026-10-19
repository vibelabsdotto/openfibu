import type { BetterAuthPlugin } from 'better-auth';
import {
  APIError,
  createAuthEndpoint,
  formCsrfMiddleware,
} from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { databaseSchema } from '../database/schema';

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const LOOPBACK_SOCKETS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
/** libpq keys that point the connection somewhere other than the URL host. */
const DB_REDIRECT_PARAMS = new Set(['host', 'hostaddr', 'service']);

/**
 * Internal marker set by the HTTP security middleware for requests whose TCP
 * peer is a loopback address. The middleware deletes any client-supplied
 * value on every /api/auth request before deciding.
 */
export const DEV_LOGIN_LOOPBACK_HEADER = 'x-va-loopback-socket';
export const DEV_LOGIN_PATH = /^\/api\/auth\/dev-login(?:\/|$)/i;

function isLoopbackUrl(value: string | undefined): boolean {
  if (!value) return false;
  try {
    return LOOPBACK_HOSTNAMES.has(new URL(value).hostname);
  } catch {
    return false;
  }
}

/** Loopback Postgres URL without libpq overrides (`?host=`, `?hostaddr=`,
 * `?service=`) that would send the connection elsewhere. */
export function isLoopbackDatabaseUrl(value: string | undefined): boolean {
  if (!value) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:')
    return false;
  if (!LOOPBACK_HOSTNAMES.has(url.hostname)) return false;
  for (const key of url.searchParams.keys())
    if (DB_REDIRECT_PARAMS.has(key.toLowerCase())) return false;
  return true;
}

export function isLoopbackSocket(address: string | undefined): boolean {
  return !!address && LOOPBACK_SOCKETS.has(address);
}

/**
 * Passwordless local sign-in for development. Registered only for
 * NODE_ENV=development, a loopback bind address (HOST), a loopback http auth
 * URL and a loopback database, so the endpoints do not exist in any deployed
 * environment. Each request is additionally checked in `devLoginRequestError`.
 */
export function devLoginEnabled(env: {
  nodeEnv?: string;
  host?: string;
  baseURL?: string;
  databaseUrl?: string;
}): boolean {
  return (
    env.nodeEnv === 'development' &&
    !!env.host &&
    LOOPBACK_HOSTNAMES.has(env.host) &&
    !!env.baseURL?.startsWith('http://') &&
    isLoopbackUrl(env.baseURL) &&
    isLoopbackDatabaseUrl(env.databaseUrl)
  );
}

export interface DevLoginRequestPolicy {
  /** Ports a loopback Host header may name: the API port and the web port. */
  ports: string[];
  /** Exact origins allowed to POST (CORS_ORIGIN / Better Auth trustedOrigins). */
  trustedOrigins: string[];
}

function loopbackHostHeader(value: string | null, ports: string[]): boolean {
  if (!value || value.includes(',')) return false;
  let url: URL;
  try {
    url = new URL(`http://${value}`);
  } catch {
    return false;
  }
  return (
    url.host === value.toLowerCase() &&
    LOOPBACK_HOSTNAMES.has(url.hostname) &&
    url.port !== '' &&
    ports.includes(url.port)
  );
}

/**
 * Per-request gate for the dev-login endpoints. Returns null when allowed,
 * otherwise a short reason (never sent to the client). Requires a loopback TCP
 * peer (marker from the HTTP middleware), loopback Host and X-Forwarded-Host
 * headers with a known port (blocks DNS rebinding, also through the Next
 * proxy), no cross-site fetch, and for POST a JSON body from a trusted origin.
 */
export function devLoginRequestError(
  method: string,
  headers: Headers,
  policy: DevLoginRequestPolicy,
): string | null {
  if (headers.get(DEV_LOGIN_LOOPBACK_HEADER) !== '1') return 'socket';
  if (!loopbackHostHeader(headers.get('host'), policy.ports)) return 'host';
  const forwarded = headers.get('x-forwarded-host');
  if (forwarded !== null && !loopbackHostHeader(forwarded, policy.ports))
    return 'forwarded_host';
  const site = headers.get('sec-fetch-site');
  if (site !== null && site !== 'same-origin' && site !== 'none')
    return 'fetch_site';
  const origin = headers.get('origin');
  if (origin !== null && !policy.trustedOrigins.includes(origin))
    return 'origin';
  if (method === 'POST') {
    if (origin === null || !isLoopbackUrl(origin)) return 'origin';
    const type = headers.get('content-type') ?? '';
    if (!/^application\/json\s*(?:;|$)/i.test(type)) return 'content_type';
  }
  return null;
}

export function devLogin(
  db: NodePgDatabase<typeof databaseSchema>,
  policy: DevLoginRequestPolicy,
): BetterAuthPlugin {
  const { user, tenants } = databaseSchema;
  const activeUser = and(
    eq(user.disabled, false),
    inArray(user.role, ['owner', 'member']),
  );
  const guard = (request: Request | undefined) => {
    // Server-side auth.api calls carry no request; they never reach here
    // from outside, but deny them too so only real loopback HTTP passes.
    if (
      !request ||
      devLoginRequestError(request.method, request.headers, policy)
    )
      throw new APIError('NOT_FOUND', { message: 'not_found' });
  };
  return {
    id: 'dev-login',
    endpoints: {
      devLoginUsers: createAuthEndpoint(
        '/dev-login/users',
        { method: 'GET' },
        async (ctx) => {
          guard(ctx.request);
          const rows = await db
            .select({
              id: user.id,
              name: user.name,
              email: user.email,
              role: user.role,
              tenantName: tenants.name,
            })
            .from(user)
            .leftJoin(tenants, eq(tenants.id, user.tenantId))
            .where(activeUser)
            .orderBy(asc(user.createdAt));
          return ctx.json({ users: rows });
        },
      ),
      devLoginSignIn: createAuthEndpoint(
        '/dev-login',
        { method: 'POST', use: [formCsrfMiddleware] },
        async (ctx) => {
          guard(ctx.request);
          const body: unknown = ctx.body;
          const userId =
            typeof body === 'object' && body !== null
              ? (body as Record<string, unknown>).userId
              : undefined;
          if (typeof userId !== 'string' || !userId)
            throw new APIError('BAD_REQUEST', { message: 'user_id_required' });
          const rows = await db
            .select({ id: user.id })
            .from(user)
            .where(and(eq(user.id, userId), activeUser));
          if (!rows.length)
            throw new APIError('NOT_FOUND', { message: 'user_not_found' });
          const found = await ctx.context.internalAdapter.findUserById(userId);
          if (!found)
            throw new APIError('NOT_FOUND', { message: 'user_not_found' });
          // Same session path as the password sign-in, incl. the role/disabled hook.
          const session =
            await ctx.context.internalAdapter.createSession(userId);
          if (!session)
            throw new APIError('UNAUTHORIZED', { message: 'unauthorized' });
          await setSessionCookie(ctx, { session, user: found });
          return ctx.json({ ok: true });
        },
      ),
    },
  };
}
