import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { eq, sql, type SQL } from 'drizzle-orm';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Request } from 'express';
import { runWithTenant } from '../common/tenant';
import { writeAudit, type DbExecutor } from '../common/audit';
import { DatabaseService } from '../database/database.service';
import { apiTokens, user } from '../database/schema';
import { AuthProviderToken } from './auth.constants';
import { forgetApps } from './connected-apps';
import type { AuthContext, TokenScope } from './auth.types';
import type { Auth } from './auth';

export const API_TOKEN_PATTERN = /^va_[0-9a-f]{48}$/;
export const TOKEN_SCOPES: readonly TokenScope[] = ['read', 'write', 'admin'];
export interface CreatedToken {
  id: string;
  token: string;
  prefix: string;
  scopes: TokenScope[];
  expiresAt: string | null;
}
export interface TokenMeta {
  id: string;
  name: string;
  prefix: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  ownerEmail: string;
  scopes: TokenScope[];
  expiresAt: Date | null;
  revokedAt: Date | null;
  /** Set for an app connected over OAuth (/mcp); no token to copy. */
  app: boolean;
}

import { assertAuthSecret } from '../common/security/auth-config';
export { assertAuthSecret } from '../common/security/auth-config';
function validScopes(scopes: unknown): scopes is TokenScope[] {
  return (
    Array.isArray(scopes) &&
    scopes.length > 0 &&
    scopes.length <= TOKEN_SCOPES.length &&
    new Set(scopes).size === scopes.length &&
    scopes.every((s: unknown) => s === 'read' || s === 'write' || s === 'admin')
  );
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private auth?: Auth;
  constructor(
    private readonly database: DatabaseService,
    config: ConfigService,
    @Inject(AuthProviderToken) auth?: Auth,
  ) {
    assertAuthSecret(config.get<string>('BETTER_AUTH_SECRET'));
    this.auth = auth;
  }
  async authenticate(request: Request): Promise<AuthContext | null> {
    const sessionContext = await this.authenticateSession(request.headers);
    if (sessionContext) return sessionContext;
    const header = request.header('authorization');
    if (!header?.startsWith('Bearer ')) return null;
    // Do not normalize a malformed credential into a valid one.
    return this.authenticateApiToken(header.slice(7));
  }
  private async authenticateSession(
    headers: Request['headers'],
  ): Promise<AuthContext | null> {
    try {
      const result = await this.auth?.api.getSession({
        headers: toPlainHeaders(headers),
        query: { disableCookieCache: true },
      });
      if (result?.user?.id && result.session?.id) {
        const identity = await this.identity(
          result.user.id,
          'session',
          result.session?.createdAt,
        );
        return identity ? { ...identity, sessionId: result.session.id } : null;
      }
    } catch {
      // Verifier/adapter errors can contain raw cookies, SQL values or secrets.
      this.logger.debug('session_verification_failed');
    }
    return null;
  }
  private async identity(
    userId: string,
    via: 'session' | 'token',
    issuedAt?: Date,
  ): Promise<AuthContext | null> {
    const rows = await this.database.db
      .select()
      .from(user)
      .where(eq(user.id, userId));
    const row = rows[0];
    if (
      !row ||
      row.id !== userId ||
      row.disabled ||
      !row.tenantId ||
      !row.email?.trim() ||
      !['member', 'owner'].includes(row.role)
    )
      return null;
    const invalidBefore = row.credentialsInvalidBefore
      ? new Date(row.credentialsInvalidBefore).getTime()
      : 0;
    if (
      via === 'session' &&
      invalidBefore > 0 &&
      (!issuedAt || new Date(issuedAt).getTime() <= invalidBefore)
    )
      return null;
    return {
      userId: row.id,
      email: row.email,
      via,
      tenantId: row.tenantId,
      role: row.role as 'member' | 'owner',
    };
  }
  private async authenticateApiToken(
    token: string,
  ): Promise<AuthContext | null> {
    if (!API_TOKEN_PATTERN.test(token)) return null;
    return this.tokenContext(eq(apiTokens.tokenHash, hashToken(token)));
  }
  /** The caller has proven the token another way: a signed link of /mcp. */
  tokenById(id: string): Promise<AuthContext | null> {
    return this.tokenContext(eq(apiTokens.id, id));
  }
  private async tokenContext(which: SQL): Promise<AuthContext | null> {
    const rows = await this.database.db.select().from(apiTokens).where(which);
    const row = rows[0] as
      | (typeof apiTokens.$inferSelect & {
          ownerUserId: string;
          scopes: TokenScope[];
          expiresAt: Date | null;
          revokedAt: Date | null;
        })
      | undefined;
    if (
      !row?.ownerUserId ||
      row.revokedAt ||
      (row.expiresAt !== null &&
        !(new Date(row.expiresAt).getTime() > Date.now())) ||
      !validScopes(row.scopes)
    )
      return null;
    const identity = await this.identity(row.ownerUserId, 'token');
    if (!identity || identity.tenantId !== row.tenantId) return null;
    // No unbounded in-memory identity cache and no success updates for rejected credentials.
    if (
      !row.lastUsedAt ||
      Date.now() - new Date(row.lastUsedAt).getTime() >= 60_000
    ) {
      await this.database.db
        .update(apiTokens)
        .set({ lastUsedAt: new Date() })
        .where(eq(apiTokens.id, row.id));
    }
    return { ...identity, tokenId: row.id, scopes: row.scopes };
  }

  /**
   * An app the user connected over OAuth acts as one row in `api_tokens`:
   * same scopes, audit, list and revocation as a token. The consent decides;
   * without one the access token is worth nothing.
   */
  async connection(
    userId: string,
    clientId: string,
    granted: readonly string[],
  ): Promise<AuthContext | null> {
    const identity = await this.identity(userId, 'token');
    if (!identity) return null;
    const { db } = this.database;
    const consent = await db.execute(sql`select c.scopes, a.name
      from oauth_consent c join oauth_client a on a.client_id = c.client_id
      where c.user_id = ${userId} and c.client_id = ${clientId} and coalesce(a.disabled, false) = false
      order by c.updated_at desc limit 1`);
    const found = consent.rows[0] as
      { scopes: string[]; name: string | null } | undefined;
    const allowed = TOKEN_SCOPES.filter(
      (scope) =>
        found?.scopes.includes(scope) &&
        (scope !== 'admin' || identity.role === 'owner'),
    );
    if (!found || !allowed.length) return null;
    const live = sql`owner_user_id = ${userId} and oauth_client_id = ${clientId} and revoked_at is null`;
    const scopes = sql`ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(allowed)}::jsonb))`;
    const read = async () =>
      (
        await db.execute(
          sql`select id, scopes from api_tokens where ${live} and tenant_id = ${identity.tenantId}`,
        )
      ).rows[0] as { id: string; scopes: TokenScope[] } | undefined;
    let row = await read();
    if (!row) {
      const id = randomUUID();
      const name = (found.name?.trim() || 'App').slice(0, 100);
      await this.withAuth(identity, () =>
        this.database.transaction(async (tx) => {
          // Nobody knows a token for this hash: the row is used by its id.
          const created =
            await tx.execute(sql`insert into api_tokens (id, tenant_id, owner_user_id, owner_email, name, token_hash, prefix, scopes, oauth_client_id)
            values (${id}, ${identity.tenantId}, ${userId}, ${identity.email}, ${name}, ${hashToken(randomBytes(32).toString('hex'))}, 'oauth', ${scopes}, ${clientId})
            on conflict do nothing returning id`);
          if (created.rows.length)
            await writeAudit(tx, {
              actor: identity.email,
              action: 'token.create',
              entity: 'api_token',
              entityId: id,
              after: { name, scopes: allowed, via: 'oauth' },
            });
        }),
      );
      row = await read();
    } else if (row.scopes.join() !== allowed.join())
      await db.execute(
        sql`update api_tokens set scopes = ${scopes} where id = ${row.id}`,
      );
    const context = row && (await this.tokenById(row.id));
    if (!context) return null;
    const effective = allowed.filter((scope) => granted.includes(scope));
    return effective.length ? { ...context, scopes: effective } : null;
  }
  async createToken(
    auth: AuthContext,
    name: string,
    scopes: TokenScope[] = ['read'],
    expiresInDays: number | null = 30,
  ): Promise<CreatedToken> {
    if (!auth.userId) throw new UnauthorizedException('unauthorized');
    // API tokens may mint tokens only as an owner with admin, and only
    // within their own scopes and lifetime (checked again under lock below).
    const viaToken = auth.via === 'token';
    if (viaToken) {
      if (!auth.tokenId) throw new UnauthorizedException('unauthorized');
      if (auth.role !== 'owner')
        throw new ForbiddenException({ error: 'owner_only' });
      if (!auth.scopes?.includes('admin'))
        throw new ForbiddenException({ error: 'insufficient_scope' });
    }
    if (
      typeof name !== 'string' ||
      !name.trim() ||
      name.length > 100 ||
      !validScopes(scopes) ||
      (expiresInDays !== null &&
        (!Number.isInteger(expiresInDays) ||
          expiresInDays < 1 ||
          expiresInDays > 90))
    )
      throw new BadRequestException({ error: 'invalid_token_options' });
    const current = await this.identity(auth.userId, 'token');
    if (!current || current.tenantId !== auth.tenantId)
      throw new UnauthorizedException('unauthorized');
    if (scopes.includes('admin') && current.role !== 'owner')
      throw new ForbiddenException({ error: 'owner_only' });
    const token = `va_${randomBytes(24).toString('hex')}`;
    const id = randomUUID();
    const prefix = token.slice(0, 12);
    let expiresAt =
      expiresInDays === null
        ? null
        : new Date(Date.now() + expiresInDays * 86_400_000).toISOString();
    await this.withAuth(current, () =>
      this.database.transaction(async (tx) => {
        const locked = await tx.execute(
          sql`select id, email, role from "user" where id = ${current.userId} and tenant_id = ${current.tenantId} and disabled = false for update`,
        );
        const bound = locked.rows[0] as
          { id: string; email: string; role: string } | undefined;
        if (!bound || !['owner', 'member'].includes(bound.role))
          throw new UnauthorizedException('unauthorized');
        if (scopes.includes('admin') && bound.role !== 'owner')
          throw new ForbiddenException({ error: 'owner_only' });
        if (viaToken) {
          if (bound.role !== 'owner')
            throw new ForbiddenException({ error: 'owner_only' });
          expiresAt = await tokenMintExpiry(
            tx,
            auth,
            bound.id,
            scopes,
            expiresInDays,
          );
        }
        await tx.execute(sql`insert into api_tokens (id, tenant_id, owner_user_id, owner_email, name, token_hash, prefix, scopes, expires_at, revoked_at)
        values (${id}, ${current.tenantId}, ${bound.id}, ${bound.email}, ${name.trim()}, ${hashToken(token)}, ${prefix}, ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(scopes)}::jsonb)), ${expiresAt}, null)`);
        await writeAudit(tx, {
          actor: bound.email,
          action: 'token.create',
          entity: 'api_token',
          entityId: id,
          after: { name: name.trim(), scopes, expiresAt, ...viaMeta(auth) },
        });
      }),
    );
    return { id, token, prefix, scopes, expiresAt };
  }
  async listTokens(auth: AuthContext): Promise<TokenMeta[]> {
    if (!auth.userId) throw new UnauthorizedException('unauthorized');
    const owner =
      auth.role === 'owner' &&
      (auth.via === 'session' || auth.scopes?.includes('admin'));
    const rows = await this.database.db
      .execute(sql`select id, name, prefix, created_at as "createdAt", last_used_at as "lastUsedAt", owner_email as "ownerEmail", scopes, expires_at as "expiresAt", revoked_at as "revokedAt", oauth_client_id is not null as app
      from api_tokens where tenant_id = ${auth.tenantId} and (${owner} or owner_user_id = ${auth.userId}) order by created_at desc`);
    return rows.rows as unknown as TokenMeta[];
  }
  async revokeToken(id: string, auth: AuthContext): Promise<boolean> {
    if (!auth.userId) throw new UnauthorizedException('unauthorized');
    const owner =
      auth.role === 'owner' &&
      (auth.via === 'session' || auth.scopes?.includes('admin'));
    return this.withAuth(auth, () =>
      this.database.transaction(async (tx) => {
        const rows = await tx.execute(
          sql`update api_tokens set revoked_at = now() where id = ${id} and tenant_id = ${auth.tenantId} and (${owner} or owner_user_id = ${auth.userId}) and revoked_at is null returning owner_user_id, oauth_client_id`,
        );
        const revoked = rows.rows[0] as
          { owner_user_id: string; oauth_client_id: string | null } | undefined;
        if (!revoked) return false;
        if (revoked.oauth_client_id)
          await forgetApps(tx, revoked.owner_user_id, revoked.oauth_client_id);
        await writeAudit(tx, {
          actor: auth.email,
          action: 'token.revoke',
          entity: 'api_token',
          entityId: id,
          ...(auth.via === 'token' ? { after: viaMeta(auth) } : {}),
        });
        return true;
      }),
    );
  }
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

/** Audit fields naming the API token behind a change; empty for sessions. */
export function viaMeta(auth: AuthContext): Record<string, string> {
  return auth.via === 'token' && auth.tokenId
    ? { via: 'token', token_id: auth.tokenId }
    : {};
}

/**
 * A token may only mint a token that it could have been itself: scopes
 * within its own, expiry no later than its own, and never unlimited from a
 * limited token. `expiresInDays` counts whole days: a request that fits the
 * caller's remaining days (rounded up) is capped to the caller's expiry, a
 * longer one is rejected. Returns the expiry to store. Locks the calling
 * token row so a concurrent revoke wins.
 */
async function tokenMintExpiry(
  tx: DbExecutor,
  auth: AuthContext,
  ownerId: string,
  scopes: TokenScope[],
  expiresInDays: number | null,
): Promise<string | null> {
  const rows = await tx.execute(
    sql`select scopes, expires_at as "expiresAt", clock_timestamp() as "now" from api_tokens
      where id = ${auth.tokenId} and tenant_id = ${auth.tenantId} and owner_user_id = ${ownerId}
        and revoked_at is null and (expires_at is null or expires_at > clock_timestamp())
      for update`,
  );
  const own = rows.rows[0] as
    | { scopes: unknown; expiresAt: Date | string | null; now: Date | string }
    | undefined;
  if (!own || !validScopes(own.scopes))
    throw new UnauthorizedException('unauthorized');
  const allowed = own.scopes;
  if (scopes.some((scope) => !allowed.includes(scope)))
    throw new ForbiddenException({
      error: 'token_scope_exceeded',
      message: `Dieser Token kann nur Tokens mit seinen eigenen Scopes anlegen: ${allowed.join(', ')}.`,
      allowed_scopes: allowed,
    });
  const now = new Date(own.now).getTime();
  if (own.expiresAt === null)
    return expiresInDays === null
      ? null
      : new Date(now + expiresInDays * 86_400_000).toISOString();
  const limit = new Date(own.expiresAt);
  const remainingDays = Math.ceil((limit.getTime() - now) / 86_400_000);
  if (expiresInDays === null || expiresInDays > remainingDays)
    throw new ForbiddenException({
      error: 'token_expiry_exceeded',
      message: `Dieser Token läuft am ${limit.toISOString()} ab. Ein neuer Token darf nicht später ablaufen und nicht unbefristet sein. Wähle höchstens ${remainingDays} Tag(e) oder lege den Token in der Web-Session an.`,
      max_expires_at: limit.toISOString(),
      max_expires_in_days: remainingDays,
    });
  return new Date(
    Math.min(now + expiresInDays * 86_400_000, limit.getTime()),
  ).toISOString();
}
/** Cookie parsing is not authentication. Only Better Auth verifies sessions. */
export function parseCookieHeader(header?: string): Record<string, string> {
  const cookies: Record<string, string> = {};
  for (const part of header?.split(';') ?? []) {
    const separator = part.indexOf('=');
    if (separator <= 0) {
      if (part.trim() !== '') throw new UnauthorizedException('unauthorized');
      continue;
    }
    cookies[part.slice(0, separator).trim()] = part.slice(separator + 1).trim();
  }
  return cookies;
}
function toPlainHeaders(headers: Request['headers']): Record<string, string> {
  const plain: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (Array.isArray(value)) plain[name] = value.join(', ');
    else if (typeof value === 'string') plain[name] = value;
  }
  return plain;
}
