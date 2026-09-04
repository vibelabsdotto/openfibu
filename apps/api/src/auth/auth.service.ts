import {
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq, sql } from 'drizzle-orm';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Request } from 'express';
import { runWithTenant, type TenantRole } from '../common/tenant';
import { DatabaseService } from '../database/database.service';
import { apiTokens, user } from '../database/schema';
import { AuthProviderToken } from './auth.constants';
import type { AuthContext } from './auth.types';
import type { Auth } from './auth';

export const API_TOKEN_PATTERN = /^va_[0-9a-f]{48}$/;

export interface CreatedToken {
  id: string;
  token: string;
  prefix: string;
}

export type TokenMeta = Pick<
  typeof apiTokens.$inferSelect,
  'id' | 'name' | 'prefix' | 'createdAt' | 'lastUsedAt' | 'ownerEmail'
>;

/** `last_used_at` is refreshed at most once per minute (CONTRACT §3). */
const LAST_USED_THROTTLE_MS = 60_000;

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  /** In-memory throttle cache for token last_used_at updates. */
  private readonly lastUsedCache = new Map<string, number>();

  private auth?: Auth;

  /** Bootstrap-Owner aus ENV (kein Self-Service). */
  private readonly ownerEmails: Set<string>;

  constructor(
    private readonly database: DatabaseService,
    config: ConfigService,
    @Inject(AuthProviderToken) auth?: Auth,
  ) {
    // Fail fast on a missing/placeholder secret instead of silently
    // starting with unsigned sessions (CONTRACT §3).
    const secret = config.get<string>('BETTER_AUTH_SECRET');
    if (!secret || secret.startsWith('replace-me')) {
      throw new Error(
        'BETTER_AUTH_SECRET must be set to a real secret (32+ bytes) — see .env.example',
      );
    }
    this.ownerEmails = new Set(
      (config.get<string>('OWNER_EMAILS') ?? '')
        .split(',')
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean),
    );
    if (auth) this.auth = auth;
  }

  /**
   * Verification order per CONTRACT §3:
   * 1. Better-Auth session cookie (verified via `auth.api.getSession`),
   * 2. API token (`Authorization: Bearer *** SHA-256 lookup).
   * Jede Identität wird an genau einen Mandanten gebunden (P0-01);
   * deaktivierte Benutzer werden abgewiesen.
   * Returns null when neither mechanism authenticates.
   *
   * P0-02: Es gibt bewusst KEINEN direkten Session-Token-Vergleich gegen
   * die Datenbank mehr — das hätte die signierte Cookie-Prüfung umgangen.
   */
  async authenticate(request: Request): Promise<AuthContext | null> {
    const sessionContext = await this.authenticateSession(request.headers);
    if (sessionContext) return sessionContext;

    const header = request.header('authorization');
    if (!header?.startsWith('Bearer ')) return null;
    return this.authenticateApiToken(header.slice(7).trim());
  }

  /** Attaches the mounted Better Auth handler (wired in app.module.ts). */
  attachAuth(auth: Auth): void {
    this.auth = auth;
  }

  private async authenticateSession(
    headers: Request['headers'],
  ): Promise<AuthContext | null> {
    try {
      const result = await this.auth?.api.getSession({
        headers: toPlainHeaders(headers),
      });
      if (result?.user?.id) {
        return this.identity(result.user.email.toLowerCase(), 'session');
      }
    } catch (error) {
      this.logger.debug(`session lookup failed: ${stringifyError(error)}`);
    }
    return null;
  }

  /**
   * Bindet eine verifizierte E-Mail an Mandant + Rolle (P0-01):
   * - deaktivierte Benutzer: abgewiesen (null),
   * - Rolle `owner` per OWNER_EMAILS-ENV oder user.role,
   * - Mandant aus user.tenant_id, sonst Default-Mandant.
   */
  private async identity(
    email: string,
    via: 'session' | 'token',
  ): Promise<AuthContext | null> {
    const rows = await this.database.db
      .select()
      .from(user)
      .where(sql`lower(${user.email}) = ${email.toLowerCase()}`);
    const row = rows[0];
    if (row?.disabled) return null;
    const tenantId = row?.tenantId ?? (await this.defaultTenant());
    const role: TenantRole =
      this.ownerEmails.has(email.toLowerCase()) || row?.role === 'owner'
        ? 'owner'
        : 'member';
    return { email, via, tenantId, role };
  }

  /** Default-Mandant (Migration 0003; defensiv angelegt, falls leer). */
  async defaultTenant(): Promise<string> {
    return this.database.defaultTenantId();
  }

  private async authenticateApiToken(
    token: string,
  ): Promise<AuthContext | null> {
    if (!API_TOKEN_PATTERN.test(token)) return null;
    const rows = await this.database.db
      .select()
      .from(apiTokens)
      .where(eq(apiTokens.tokenHash, hashToken(token)));
    const row = rows[0];
    if (!row) return null;

    const now = Date.now();
    const previous = this.lastUsedCache.get(row.id);
    const lastUsedMs =
      row.lastUsedAt === null ? null : new Date(row.lastUsedAt).getTime();
    if (
      previous === undefined ||
      now - previous >= LAST_USED_THROTTLE_MS ||
      (lastUsedMs !== null && now - lastUsedMs >= LAST_USED_THROTTLE_MS)
    ) {
      this.lastUsedCache.set(row.id, now);
      await this.database.db
        .update(apiTokens)
        .set({ lastUsedAt: new Date(now) })
        .where(eq(apiTokens.id, row.id));
    }
    return this.identity(row.ownerEmail, 'token');
  }

  async createToken(
    ownerEmail: string,
    name: string,
    tenantId: string,
  ): Promise<CreatedToken> {
    const token = `va_${randomBytes(24).toString('hex')}`;
    const id = randomUUID();
    const prefix = token.slice(0, 12);
    await this.database.db.insert(apiTokens).values({
      id,
      tenantId,
      ownerEmail,
      name,
      tokenHash: hashToken(token),
      prefix,
    });
    return { id, token, prefix };
  }

  /**
   * Token-Metadaten (P1-15): Owner sieht alle (mit Inhaber), Mitglieder
   * nur eigene. Hashes verlassen den Server nie.
   */
  async listTokens(auth: AuthContext): Promise<TokenMeta[]> {
    const base = this.database.db
      .select({
        id: apiTokens.id,
        name: apiTokens.name,
        prefix: apiTokens.prefix,
        createdAt: apiTokens.createdAt,
        lastUsedAt: apiTokens.lastUsedAt,
        ownerEmail: apiTokens.ownerEmail,
      })
      .from(apiTokens);
    if (auth.role === 'owner') return base;
    return base.where(eq(apiTokens.ownerEmail, auth.email));
  }

  /**
   * Widerruf (P1-15): Owner darf jedes Token des eigenen Mandanten
   * widerrufen, Mitglieder nur eigene. Fremde IDs melden not_found
   * statt Zugriff zu verraten. Returns false when nothing revoked.
   */
  async revokeToken(id: string, auth: AuthContext): Promise<boolean> {
    const scope =
      auth.role === 'owner'
        ? and(eq(apiTokens.id, id), eq(apiTokens.tenantId, auth.tenantId))
        : and(
            eq(apiTokens.id, id),
            eq(apiTokens.ownerEmail, auth.email),
            eq(apiTokens.tenantId, auth.tenantId),
          );
    const rows = await this.database.db
      .select({ id: apiTokens.id })
      .from(apiTokens)
      .where(scope);
    if (!rows[0]) return false;
    await this.database.db.delete(apiTokens).where(eq(apiTokens.id, id));
    this.lastUsedCache.delete(id);
    return true;
  }

  /** Führt `fn` im Kontext dieser Identität aus (Tests, interne Aufrufe). */
  withAuth<T>(auth: AuthContext, fn: () => T): T {
    return runWithTenant(
      { tenantId: auth.tenantId, email: auth.email, role: auth.role },
      fn,
    );
  }
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Parses a Cookie header into name→value pairs; throws on malformed input. */
export function parseCookieHeader(header?: string): Record<string, string> {
  const cookies: Record<string, string> = {};
  for (const part of header?.split(';') ?? []) {
    const separator = part.indexOf('=');
    if (separator <= 0) {
      if (part.trim() !== '') throw new UnauthorizedException('unauthorized');
      continue;
    }
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    cookies[name] = value;
  }
  return cookies;
}

/**
 * Converts Express `IncomingHttpHeaders` (string | string[] | undefined)
 * into the plain record shape accepted by Better Auth's `HeadersInit`.
 */
function toPlainHeaders(headers: Request['headers']): Record<string, string> {
  const plain: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (Array.isArray(value)) plain[name] = value.join(', ');
    else if (typeof value === 'string') plain[name] = value;
  }
  return plain;
}

function stringifyError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
