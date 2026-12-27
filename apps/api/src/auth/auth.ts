import { betterAuth } from 'better-auth';
import { APIError } from 'better-auth/api';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';
import { databaseSchema } from '../database/schema';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { assertAuthSecret } from '../common/security/auth-config';
import { devLogin, devLoginEnabled } from './dev-login';
import {
  passwordResetConfig,
  passwordResetLink,
  passwordResetMessage,
  resetMailAllowed,
  sendPasswordResetMail,
} from '../users/password-reset-mail';
import { atomicPasswordReset } from './password-reset';
import { mcpAuthPlugins, oauthResource } from '../mcp/oauth';
import { oauthTables } from '../db/oauth';

/** Mounted on the original /api/auth/* path before Nest's body parser. */
export function createAuth(
  db: NodePgDatabase<typeof databaseSchema>,
  config: ConfigService,
) {
  const secret = config.get<string>('BETTER_AUTH_SECRET');
  assertAuthSecret(secret);
  const googleClientId = config.get<string>('GOOGLE_CLIENT_ID');
  const googleClientSecret = config.get<string>('GOOGLE_CLIENT_SECRET');
  const baseURL = config.get<string>('BETTER_AUTH_URL');
  const logger = new Logger('BetterAuth');
  const nodeEnv = config.get<string>('NODE_ENV') ?? process.env.NODE_ENV;
  const trustedOrigins = (config.get<string>('CORS_ORIGIN') ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  // Password reset only exists with a configured mail sender and a web origin
  // for the link. GET /v1/users/status uses the same function.
  const reset = passwordResetConfig(baseURL);
  const resource = oauthResource(baseURL);
  return betterAuth({
    secret,
    ...(baseURL ? { baseURL } : {}),
    advanced: {
      // Avoid Better Auth's __Secure- prefix: it permits same-named cookies
      // from a parent domain. __Host- requires Secure, Path=/ and no Domain.
      ...(baseURL?.startsWith('https://')
        ? {
            useSecureCookies: false,
            cookiePrefix: '__Host-vibe-accounting',
            defaultCookieAttributes: {
              secure: true,
              httpOnly: true,
              sameSite: 'lax' as const,
              path: '/',
            },
          }
        : {
            cookiePrefix: 'vibe-accounting',
            defaultCookieAttributes: {
              httpOnly: true,
              sameSite: 'lax' as const,
            },
          }),
      database: { generateId: () => randomUUID() },
      ipAddress: { ipAddressHeaders: ['x-va-client-ip'] },
    },
    // POST /reset-password runs our own single-transaction handler
    // (password, sessions, API tokens, audit). See password-reset.ts.
    hooks: { before: atomicPasswordReset(db, logger) },
    databaseHooks: {
      session: {
        create: {
          before: async (session) => {
            const rows = await db
              .select()
              .from(databaseSchema.user)
              .where(eq(databaseSchema.user.id, session.userId));
            const user = rows[0];
            if (
              !user ||
              user.disabled ||
              !user.tenantId ||
              !['owner', 'member'].includes(user.role)
            ) {
              throw new APIError('FORBIDDEN', { message: 'unauthorized' });
            }
            return { data: session };
          },
        },
      },
    },
    user: {
      additionalFields: {
        tenantId: { type: 'string' as const, required: true, input: false },
        role: {
          type: 'string' as const,
          required: true,
          defaultValue: 'member',
          input: false,
        },
        disabled: {
          type: 'boolean' as const,
          required: true,
          defaultValue: false,
          input: false,
        },
      },
    },
    session: {
      cookieCache: { enabled: false },
      // Keep browser logins across long breaks; active sessions roll forward.
      expiresIn: 365 * 24 * 60 * 60,
      updateAge: 3_600,
    },
    // Unexpected errors leave the handler instead of Better Auth's own
    // console.error(raw). http-security.ts logs and answers them.
    onAPIError: { throw: true },
    logger: {
      log(level) {
        // Better Auth metadata/messages may carry arbitrary adapter request data.
        if (level === 'error') logger.error('auth_library_error');
        else if (level === 'warn') logger.warn('auth_library_warning');
      },
    },
    // Reset tokens are stored as SHA-256 like invitations. Rows written
    // before this setting stay readable: Better Auth falls back to the plain
    // identifier for one hour until they expire.
    verification: {
      storeIdentifier: {
        default: 'plain',
        overrides: { 'reset-password:': 'hashed' },
      },
    },
    // Reset requests are limited in every environment (3 per 15 min per IP).
    // Signing in follows only the limiter in http-security.ts, ten attempts per
    // minute. Better Auth's own rule of three per ten seconds also counts right
    // passwords and would lock out a person after three typos. Outside
    // production Better Auth's limiter stays off for all other paths as well.
    rateLimit: {
      enabled: true,
      customRules: {
        '/request-password-reset': { window: 900, max: 3 },
        '/sign-in/*': false as const,
        ...(nodeEnv === 'production' ? {} : { '/**': false as const }),
      },
    },
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: {
        user: databaseSchema.user,
        session: databaseSchema.session,
        account: databaseSchema.account,
        verification: databaseSchema.verification,
        ...oauthTables,
      },
    }),
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: 12,
      maxPasswordLength: 128,
      ...(reset
        ? {
            resetPasswordTokenExpiresIn: 3600,
            revokeSessionsOnPasswordReset: true,
            // Better Auth answers identically for unknown addresses. Disabled
            // or tenantless accounts get no mail either, same answer.
            sendResetPassword: async ({
              user,
              token,
            }: {
              user: { email: string; name?: string | null } & Record<
                string,
                unknown
              >;
              token: string;
            }) => {
              if (
                user.disabled === true ||
                typeof user.tenantId !== 'string' ||
                !user.tenantId ||
                !['owner', 'member'].includes(String(user.role))
              )
                return;
              // Same answer when throttled; only the mail is skipped. The
              // budget lives in the database, shared by every process.
              if (
                typeof user.id !== 'string' ||
                !(await resetMailAllowed(db, user.id))
              ) {
                logger.warn('password_reset_mail_throttled');
                return;
              }
              sendPasswordResetMail(
                reset.mail,
                passwordResetMessage({
                  to: user.email,
                  name: user.name,
                  link: passwordResetLink(reset.baseURL, token),
                }),
              );
            },
          }
        : {}),
    },
    ...(googleClientId && googleClientSecret
      ? {
          socialProviders: {
            google: {
              clientId: googleClientId,
              clientSecret: googleClientSecret,
              disableSignUp: true,
              disableImplicitSignUp: true,
            },
          },
        }
      : {}),
    // Prevent OAuth from silently linking by mutable email identity.
    account: { accountLinking: { enabled: false } },
    // The jwt plugin's own endpoint would hand a session's identity out as a
    // token; only OAuth issues tokens here.
    disabledPaths: ['/token'],
    plugins: [
      ...(resource ? mcpAuthPlugins(resource) : []),
      ...(devLoginEnabled({
        nodeEnv,
        host: config.get<string>('HOST'),
        baseURL,
        databaseUrl: config.get<string>('DATABASE_URL'),
      })
        ? [
            devLogin(db, {
              ports: devLoginPorts(baseURL, config.get<string>('PORT')),
              trustedOrigins,
            }),
          ]
        : []),
    ],
    trustedOrigins,
  });
}
export type Auth = ReturnType<typeof createAuth>;

/** Ports a loopback Host header may carry for dev-login: the API's own port
 * (direct calls, Next proxy with changeOrigin) and the web port from
 * BETTER_AUTH_URL (X-Forwarded-Host from the Next proxy). */
function devLoginPorts(
  baseURL: string | undefined,
  apiPort?: string,
): string[] {
  const ports = new Set([String(apiPort ?? '3120')]);
  if (baseURL) {
    const url = new URL(baseURL);
    ports.add(url.port || (url.protocol === 'https:' ? '443' : '80'));
  }
  return [...ports];
}
