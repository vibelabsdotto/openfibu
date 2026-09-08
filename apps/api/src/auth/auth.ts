import { betterAuth } from 'better-auth';
import { APIError, isAPIError } from 'better-auth/api';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';
import { databaseSchema } from '../database/schema';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { assertAuthSecret } from '../common/security/auth-config';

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
    onAPIError: {
      onError(error) {
        if (!isAPIError(error)) {
          logger.error('auth_request_failed');
          // Throw an APIError so better-call never falls back to console.error(raw).
          throw new APIError('INTERNAL_SERVER_ERROR', {
            message: 'internal_error',
          });
        }
      },
    },
    logger: {
      log(level) {
        // Better Auth metadata/messages may carry arbitrary adapter request data.
        if (level === 'error') logger.error('auth_library_error');
        else if (level === 'warn') logger.warn('auth_library_warning');
      },
    },
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: {
        user: databaseSchema.user,
        session: databaseSchema.session,
        account: databaseSchema.account,
        verification: databaseSchema.verification,
      },
    }),
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: 12,
      maxPasswordLength: 128,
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
    trustedOrigins: (config.get<string>('CORS_ORIGIN') ?? '')
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean),
  });
}
export type Auth = ReturnType<typeof createAuth>;
