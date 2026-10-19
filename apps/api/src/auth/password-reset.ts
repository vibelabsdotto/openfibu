import { createHash, randomUUID } from 'node:crypto';
import type { Logger } from '@nestjs/common';
import { APIError, createAuthMiddleware, isAPIError } from 'better-auth/api';
import { BASE_ERROR_CODES } from '@better-auth/core/error';
import { createLocalAccountIssuer } from '@better-auth/core/db';
import { isUUID } from 'class-validator';
import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { writeAudit } from '../common/audit';
import { runWithTenant } from '../common/tenant';
import type { databaseSchema } from '../database/schema';

const PREFIX = 'reset-password:';

/** Better Auth's `storeIdentifier: 'hashed'`: SHA-256, base64url, no padding. */
function hashedIdentifier(token: string): string {
  return createHash('sha256').update(`${PREFIX}${token}`).digest('base64url');
}

type Outcome =
  { ok: true } | { ok: false; error: keyof typeof BASE_ERROR_CODES };

/**
 * Replaces Better Auth's POST /reset-password handler with one transaction:
 * consume the reset row, set the password, delete every session, revoke
 * every API token of the account and write the audit event. Any failure
 * rolls all of it back, so the old password stays valid and the link can be
 * used again. Better Auth's own handler stores the password first and only
 * then runs onPasswordReset, which could leave a changed password with live
 * sessions and tokens.
 *
 * Runs as a before-hook: returning a response skips the library handler.
 * Rate limit and origin check run earlier in Better Auth's router.
 */
export function atomicPasswordReset(
  db: NodePgDatabase<typeof databaseSchema>,
  logger: Logger,
) {
  return createAuthMiddleware(async (ctx) => {
    if (ctx.path !== '/reset-password') return;
    const body = (ctx.body ?? {}) as { token?: unknown; newPassword?: unknown };
    const query = (ctx.query ?? {}) as { token?: unknown };
    const token =
      typeof body.token === 'string' && body.token
        ? body.token
        : typeof query.token === 'string'
          ? query.token
          : '';
    if (!token)
      throw APIError.from('BAD_REQUEST', BASE_ERROR_CODES.INVALID_TOKEN);
    const newPassword = body.newPassword;
    if (typeof newPassword !== 'string')
      throw new APIError('BAD_REQUEST', {
        message: 'newPassword is required',
        code: 'VALIDATION_ERROR',
      });
    const config = ctx.context.password.config;
    if (newPassword.length < config.minPasswordLength)
      throw APIError.from('BAD_REQUEST', BASE_ERROR_CODES.PASSWORD_TOO_SHORT);
    if (newPassword.length > config.maxPasswordLength)
      throw APIError.from('BAD_REQUEST', BASE_ERROR_CODES.PASSWORD_TOO_LONG);
    // Hash outside the transaction: no row lock waits on scrypt.
    const passwordHash = await ctx.context.password.hash(newPassword);
    let outcome: Outcome;
    try {
      outcome = await db.transaction(async (tx): Promise<Outcome> => {
        // Hashed rows first, then legacy plain rows (still valid < 1 h).
        const consumed = await tx.execute(
          sql`delete from verification
            where identifier in (${hashedIdentifier(token)}, ${`${PREFIX}${token}`})
            returning value, (expires_at at time zone 'UTC') > clock_timestamp() as live`,
        );
        const rows = consumed.rows as { value: unknown; live: unknown }[];
        const row = rows[0];
        if (
          rows.length !== 1 ||
          row.live !== true ||
          typeof row.value !== 'string'
        )
          return { ok: false, error: 'INVALID_TOKEN' };
        const userId = row.value;
        const found = await tx.execute(
          sql`select id, email, tenant_id, role from "user" where id = ${userId} for update`,
        );
        const user = found.rows[0] as
          | { id: string; email: string; tenant_id: unknown; role: unknown }
          | undefined;
        if (!user) return { ok: false, error: 'USER_NOT_FOUND' };
        const updated = await tx.execute(
          sql`update account set password = ${passwordHash}, updated_at = now()
            where user_id = ${user.id} and provider_id = 'credential' returning id`,
        );
        if (!updated.rows.length)
          await tx.execute(sql`insert into account (id, issuer, account_id, provider_id, user_id, password, created_at, updated_at)
            values (${randomUUID()}, ${createLocalAccountIssuer('credential')}, ${user.id}, 'credential', ${user.id}, ${passwordHash}, now(), now())`);
        await tx.execute(sql`delete from session where user_id = ${user.id}`);
        const revoked = await tx.execute(
          sql`update api_tokens set revoked_at = now() where owner_user_id = ${user.id} and revoked_at is null returning id`,
        );
        const tenantId = user.tenant_id;
        const role = user.role;
        if (
          typeof tenantId === 'string' &&
          (role === 'owner' || role === 'member')
        )
          await runWithTenant({ tenantId, email: user.email, role }, () =>
            writeAudit(tx, {
              actor: user.email,
              action: 'user.password_reset',
              entity: 'user',
              // Legacy Better Auth IDs are text; audit entity_id is UUID.
              entityId: isUUID(user.id) ? user.id : null,
              after: {
                user_id: user.id,
                via: 'email_link',
                revoked_token_ids: revoked.rows.map((r) =>
                  String((r as { id: unknown }).id),
                ),
              },
            }),
          );
        return { ok: true };
      });
    } catch (error) {
      if (isAPIError(error)) throw error;
      logger.error('password_reset_failed');
      throw new APIError('INTERNAL_SERVER_ERROR', {
        message: 'internal_error',
      });
    }
    if (!outcome.ok)
      throw APIError.from('BAD_REQUEST', BASE_ERROR_CODES[outcome.error]);
    return ctx.json({ status: true });
  });
}
