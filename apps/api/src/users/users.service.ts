import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { hashPassword } from '@better-auth/utils/password';
import { createLocalAccountIssuer } from '@better-auth/core/db';
import { sql } from 'drizzle-orm';
import { isUUID } from 'class-validator';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { writeAudit, type DbExecutor } from '../common/audit';
import {
  runWithTenant,
  assertTenantContext,
  type TenantRole,
} from '../common/tenant';
import { DatabaseService } from '../database/database.service';
import type { AuthContext } from '../auth/auth.types';

export interface UserShape {
  id: string;
  email: string;
  name: string;
  role: string;
  disabled: boolean;
  created_at: string;
}
interface Invitation {
  email: string;
  tenantId: string;
  role: TenantRole;
  inviterId: string;
}
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INVITATION_RE = /^vai_[0-9a-f]{64}$/;
function assertOwner(auth: AuthContext): void {
  assertTenantContext(auth);
  if (auth.role !== 'owner' || !auth.userId)
    throw new ForbiddenException({ error: 'owner_only' });
  // A scoped automation credential must not mint permanent human credentials.
  if (auth.via !== 'session')
    throw new ForbiddenException({ error: 'session_required' });
}
function roleOf(role: string | undefined): TenantRole {
  if (role !== undefined && role !== 'member' && role !== 'owner')
    throw new BadRequestException({ error: 'bad_role' });
  return role ?? 'member';
}
function digest(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Only a provisioned owner session can issue a 24-hour single-use invitation.
 * The user chooses their own password on redemption; no reusable password is
 * generated or returned to the inviting owner. Delivery is manual, not SMTP.
 */
@Injectable()
export class UsersService {
  constructor(private readonly databaseService: DatabaseService) {}

  async list(auth: AuthContext): Promise<{ users: UserShape[] }> {
    assertOwner(auth);
    const rows = await this.databaseService.db.execute(
      sql`select id, email, name, role, disabled, created_at from "user" where tenant_id = ${auth.tenantId} order by created_at asc`,
    );
    return {
      users: (rows.rows as unknown as UserShape[]).map((row) => ({
        ...row,
        created_at: String(row.created_at),
      })),
    };
  }

  async invite(
    auth: AuthContext,
    email: string,
    role?: string,
  ): Promise<{
    id: string;
    email: string;
    invite_token: string;
    expires_at: string;
  }> {
    assertOwner(auth);
    const tenantRole = roleOf(role);
    const clean = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!EMAIL_RE.test(clean) || clean.length > 320)
      throw new BadRequestException({ error: 'bad_email' });
    const id = randomUUID();
    const token = `vai_${randomBytes(32).toString('hex')}`;
    const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
    const value: Invitation = {
      email: clean,
      role: tenantRole,
      tenantId: auth.tenantId,
      inviterId: auth.userId!,
    };
    await runWithTenant(auth, () =>
      this.databaseService.transaction(async (tx) => {
        await this.requireActiveOwner(tx, auth);
        const existing = await tx.execute(
          sql`select id from "user" where lower(email) = ${clean}`,
        );
        if (existing.rows[0])
          throw new ConflictException({ error: 'user_exists' });
        await tx.execute(sql`insert into verification (id, identifier, value, expires_at, created_at, updated_at)
        values (${id}, ${`invite:${digest(token)}`}, ${JSON.stringify(value)}, ${expiresAt}, now(), now())`);
        await writeAudit(tx, {
          actor: auth.email,
          action: 'user.invite',
          entity: 'invitation',
          entityId: id,
          after: { email: clean, role: tenantRole, expiresAt },
        });
      }),
    );
    return { id, email: clean, invite_token: token, expires_at: expiresAt };
  }

  async acceptInvitation(
    token: string,
    password: string,
  ): Promise<{ id: string; email: string }> {
    if (
      typeof token !== 'string' ||
      !INVITATION_RE.test(token) ||
      typeof password !== 'string' ||
      password.length < 12 ||
      password.length > 128
    )
      throw new BadRequestException({ error: 'invalid_invitation' });
    return this.databaseService.transaction(async (tx) => {
      // DELETE RETURNING serializes competing redemptions; failures roll back
      // consumption together with user/account creation and the audit event.
      const found = await tx.execute(
        sql`delete from verification where identifier = ${`invite:${digest(token)}`} and expires_at > now() returning value`,
      );
      if (found.rows.length !== 1)
        throw new BadRequestException({ error: 'invalid_invitation' });
      const invite = JSON.parse(
        (found.rows[0] as { value: string }).value,
      ) as Invitation;
      if (!EMAIL_RE.test(invite.email) || !invite.tenantId || !invite.inviterId)
        throw new BadRequestException({ error: 'invalid_invitation' });
      roleOf(invite.role);
      const inviter = await tx.execute(
        sql`select id from "user" where id = ${invite.inviterId} and tenant_id = ${invite.tenantId} and role = 'owner' and disabled = false for update`,
      );
      if (!inviter.rows[0])
        throw new BadRequestException({ error: 'invalid_invitation' });
      const existing = await tx.execute(
        sql`select id from "user" where lower(email) = ${invite.email}`,
      );
      if (existing.rows[0])
        throw new BadRequestException({ error: 'invalid_invitation' });
      const id = randomUUID();
      const passwordHash = await hashPassword(password);
      await tx.execute(sql`insert into "user" (id, name, email, email_verified, tenant_id, role, disabled, created_at, updated_at)
        values (${id}, ${invite.email.split('@')[0]}, ${invite.email}, false, ${invite.tenantId}, ${invite.role}, false, now(), now())`);
      await tx.execute(sql`insert into account (id, issuer, account_id, provider_id, user_id, password, created_at, updated_at)
        values (${randomUUID()}, ${createLocalAccountIssuer('credential')}, ${id}, 'credential', ${id}, ${passwordHash}, now(), now())`);
      await runWithTenant(
        { tenantId: invite.tenantId, email: invite.email, role: invite.role },
        () =>
          writeAudit(tx, {
            actor: invite.email,
            action: 'user.accept_invitation',
            entity: 'user',
            entityId: id,
            after: { role: invite.role, inviterId: invite.inviterId },
          }),
      );
      return { id, email: invite.email };
    });
  }

  async update(
    auth: AuthContext,
    id: string,
    dto: { role?: string; disabled?: boolean },
  ): Promise<UserShape> {
    assertOwner(auth);
    if (dto.role !== undefined) roleOf(dto.role);
    if (dto.disabled !== undefined && typeof dto.disabled !== 'boolean')
      throw new BadRequestException({ error: 'bad_disabled' });
    return runWithTenant(auth, () =>
      this.databaseService.transaction(async (tx) => {
        // Serialize owner changes within a tenant to preserve the last owner.
        await tx.execute(
          sql`select id from tenants where id = ${auth.tenantId} for update`,
        );
        await this.requireActiveOwner(tx, auth);
        const rows = await tx.execute(
          sql`select id, email, name, role, disabled, created_at from "user" where id = ${id} and tenant_id = ${auth.tenantId} for update`,
        );
        const target = rows.rows[0] as UserShape | undefined;
        if (!target) throw new NotFoundException({ error: 'not_found' });
        if (target.id === auth.userId)
          throw new BadRequestException({ error: 'cannot_change_self' });
        const nextRole =
          dto.role === undefined ? target.role : roleOf(dto.role);
        const nextDisabled = dto.disabled ?? target.disabled;
        if (target.role === 'owner' && (nextRole !== 'owner' || nextDisabled)) {
          const owners = await tx.execute(
            sql`select id from "user" where tenant_id = ${auth.tenantId} and role = 'owner' and disabled = false and id <> ${id}`,
          );
          if (!owners.rows.length)
            throw new BadRequestException({ error: 'last_owner' });
        }
        await tx.execute(
          sql`update "user" set role = ${nextRole}, disabled = ${nextDisabled}, updated_at = now(), credentials_invalid_before = case when ${nextDisabled !== target.disabled || nextRole !== target.role} then now() else credentials_invalid_before end where id = ${id} and tenant_id = ${auth.tenantId}`,
        );
        if (nextDisabled || nextRole !== target.role) {
          await tx.execute(sql`delete from session where user_id = ${id}`);
          await tx.execute(
            sql`update api_tokens set revoked_at = now() where owner_user_id = ${id} and tenant_id = ${auth.tenantId} and revoked_at is null`,
          );
        }
        await writeAudit(tx, {
          actor: auth.email,
          action: 'user.update',
          entity: 'user',
          // Legacy Better Auth IDs are text, while audit entity_id is UUID.
          // Keep their exact identity in the snapshot instead of coercing it.
          entityId: isUUID(id) ? id : null,
          before: { user_id: id, role: target.role, disabled: target.disabled },
          after: { user_id: id, role: nextRole, disabled: nextDisabled },
        });
        return {
          ...target,
          role: nextRole,
          disabled: nextDisabled,
          created_at: String(target.created_at),
        };
      }),
    );
  }

  private async requireActiveOwner(
    tx: DbExecutor,
    auth: AuthContext,
  ): Promise<void> {
    const actor = await tx.execute(
      sql`select id from "user" where id = ${auth.userId} and tenant_id = ${auth.tenantId} and role = 'owner' and disabled = false for update`,
    );
    if (!actor.rows[0]) throw new ForbiddenException({ error: 'owner_only' });
  }
}
