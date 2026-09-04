import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { ConfigService } from '@nestjs/config';
import { databaseSchema } from '../database/schema';

/**
 * Better Auth core instance (CONTRACT §3).
 *
 * Mounted as an Express middleware under `/api/auth/*` in `main.ts`
 * (BEFORE the Nest router + body parser — the API guard must not apply
 * there, and Better Auth needs the raw request stream):
 * `app.use('/api/auth', toNodeHandler(auth))`.
 *
 * Email + password sign-in; öffentliche Selbstregistrierung ist
 * deaktiviert (P0-01: `disableSignUp`). Google OAuth ist enabled only when BOTH
 * GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set. No email
 * verification (personal tool) — global rate limiting covers abuse.
 */
export function createAuth(
  db: NodePgDatabase<typeof databaseSchema>,
  config: ConfigService,
) {
  const corsOrigin = config.get<string>('CORS_ORIGIN');
  const googleClientId = config.get<string>('GOOGLE_CLIENT_ID');
  const googleClientSecret = config.get<string>('GOOGLE_CLIENT_SECRET');

  // Cookie-Domain: In Prod liegen Web und API auf verschiedenen Subdomains.
  // Damit der OAuth-Callback auf der API die Session für die Web-App lesbar
  // macht, müssen die Cookies auf der Parent-Domain landen. Lokal
  // (localhost) darf keine Domain gesetzt werden — Chrome lehnt
  // Domain-Attribute für Hostnames ohne Punkt ab.
  const webUrl = config.get<string>('WEB_BASE_URL') ?? '';
  const isProd = webUrl.includes('https://');
  const cookieDomain = (() => {
    if (!isProd) return undefined;
    try {
      const host = new URL(webUrl).hostname;
      const parts = host.split('.');
      return '.' + parts.slice(-2).join('.');
    } catch {
      return undefined;
    }
  })();

  return betterAuth({
    secret: config.get<string>('BETTER_AUTH_SECRET') ?? undefined,
    ...(cookieDomain
      ? {
          advanced: {
            defaultCookieAttributes: { domain: cookieDomain },
            cookiePrefix: 'vibe-accounting',
          },
        }
      : {}),
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: {
        user: databaseSchema.user,
        session: databaseSchema.session,
        account: databaseSchema.account,
        verification: databaseSchema.verification,
      },
    }),
    // P0-01: Selbstregistrierung ist geschlossen. Konten werden ausserhalb
    // des Systems angelegt; Anmeldung (sign-in) bleibt aktiv.
    emailAndPassword: { enabled: true, disableSignUp: true },
    ...(googleClientId && googleClientSecret
      ? {
          socialProviders: {
            google: {
              clientId: googleClientId,
              clientSecret: googleClientSecret,
            },
          },
        }
      : {}),
    trustedOrigins: corsOrigin
      ? corsOrigin
          .split(',')
          .map((origin) => origin.trim())
          .filter(Boolean)
      : [],
  });
}

export type Auth = ReturnType<typeof createAuth>;
