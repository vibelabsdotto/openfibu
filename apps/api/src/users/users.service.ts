import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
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
import { viaMeta } from '../auth/auth.service';
import type { FirstOwnerInvitation } from '../auth/provision-owner';
import { passwordResetConfig } from './password-reset-mail';
import { hostedSignUpEnabled } from './hosted-sign-up';

export interface UserShape {
  id: string;
  email: string;
  name: string;
  role: string;
  disabled: boolean;
  created_at: string;
}
interface SessionInvitation {
  kind?: never;
  email: string;
  tenantId: string;
  role: TenantRole;
  inviterId: string;
}
type Invitation = SessionInvitation | FirstOwnerInvitation;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INVITATION_RE = /^vai_[0-9a-f]{64}$/;

function safeInvitationText(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.length <= max &&
    value.trim().length > 0 &&
    !/[\p{Cc}\p{Cs}]/u.test(value)
  );
}

function parseInvitation(raw: unknown): Invitation {
  const invalid = () =>
    new BadRequestException({ error: 'invalid_invitation' });
  if (typeof raw !== 'string') throw invalid();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw invalid();
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
    throw invalid();
  const value = parsed as Record<string, unknown>;
  if (
    !safeInvitationText(value.email, 320) ||
    !EMAIL_RE.test(value.email) ||
    value.email !== value.email.toLowerCase() ||
    typeof value.tenantId !== 'string' ||
    !isUUID(value.tenantId) ||
    (value.role !== 'member' && value.role !== 'owner')
  )
    throw invalid();
  const hasExactFields = (fields: string[]) =>
    Object.keys(value).length === fields.length &&
    fields.every((field) => Object.prototype.hasOwnProperty.call(value, field));
  if (value.kind === 'first-owner') {
    if (
      !hasExactFields([
        'kind',
        'email',
        'tenantId',
        'role',
        'name',
        'reason',
      ]) ||
      value.role !== 'owner' ||
      !safeInvitationText(value.name, 100) ||
      !safeInvitationText(value.reason, 1000)
    )
      throw invalid();
    return {
      kind: 'first-owner',
      email: value.email,
      tenantId: value.tenantId,
      role: 'owner',
      name: value.name,
      reason: value.reason,
    };
  }
  // Preserve the existing untagged payload, never interpret an unknown kind
  // as an ordinary invitation or default a missing role to member.
  if (
    !hasExactFields(['email', 'tenantId', 'role', 'inviterId']) ||
    !safeInvitationText(value.inviterId, 255)
  )
    throw invalid();
  return {
    email: value.email,
    tenantId: value.tenantId,
    role: value.role,
    inviterId: value.inviterId,
  };
}

export interface InvitationShape {
  id: string;
  email: string;
  role: TenantRole;
  expires_at: string;
  created_at: string;
}

/** Ordinary invitation of exactly this tenant, or null. Operator first-owner
 * invitations and unreadable rows are never listed or revoked here. */
function tenantInvitation(
  raw: unknown,
  tenantId: string,
): SessionInvitation | null {
  try {
    const invite = parseInvitation(raw);
    if (invite.kind === 'first-owner' || invite.tenantId !== tenantId)
      return null;
    return invite;
  } catch {
    return null;
  }
}

async function requireLiveInvitation(
  tx: DbExecutor,
  expiresAt: unknown,
): Promise<void> {
  // Read UTC text from the timestamp-without-timezone column, not a JS Date
  // interpreted using the API host's timezone. Reject non-finite deadlines.
  if (
    typeof expiresAt !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(expiresAt)
  )
    throw new BadRequestException({ error: 'invalid_invitation' });
  const live = await tx.execute(
    sql`select ${expiresAt}::timestamptz > clock_timestamp() as valid`,
  );
  if ((live.rows[0] as { valid?: boolean } | undefined)?.valid !== true)
    throw new BadRequestException({ error: 'invalid_invitation' });
}

/** Owner session only (registration policy). */
function assertOwner(auth: AuthContext): void {
  assertTenantContext(auth);
  if (auth.role !== 'owner' || !auth.userId)
    throw new ForbiddenException({ error: 'owner_only' });
  if (auth.via !== 'session')
    throw new ForbiddenException({ error: 'session_required' });
}
/** Owner session or an owner's API token with scope admin. The guard has
 * already required read (GET) or write (other methods) for the token.
 * Passwords and sessions stay web-only; nothing here touches them. */
function assertOwnerAdmin(auth: AuthContext): void {
  assertTenantContext(auth);
  if (auth.role !== 'owner' || !auth.userId)
    throw new ForbiddenException({ error: 'owner_only' });
  if (auth.via === 'session') return;
  if (!auth.tokenId || !auth.scopes?.includes('admin'))
    throw new ForbiddenException({ error: 'insufficient_scope' });
}
/** A bounded API token must not mint an unbounded owner account: owner
 * invitations and promotions stay with an owner's web session. */
function assertOwnerGrantBySession(auth: AuthContext, role: TenantRole): void {
  if (role === 'owner' && auth.via !== 'session')
    throw new ForbiddenException({
      error: 'owner_grant_session_required',
      message:
        'Inhaber einladen oder zum Inhaber machen geht nur in der Web-App. Per Token kannst du Mitglieder einladen und verwalten.',
    });
}
function roleOf(role: string | undefined): TenantRole {
  if (role !== undefined && role !== 'member' && role !== 'owner')
    throw new BadRequestException({ error: 'bad_role' });
  return role ?? 'member';
}
function digest(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Body of the public bootstrap/register endpoints. The DTO shapes live in
 * the controller; the service re-validates every field defensively. */
export interface PublicAccountBody {
  email: string;
  name?: string | null;
  password: string;
}

/** Same email validation, name handling and 12..128 password policy as the
 * reviewed invitation-redemption and operator-provisioning paths. */
export function publicAccountInput(raw: PublicAccountBody): {
  email: string;
  name: string;
  password: string;
} {
  const email =
    typeof raw.email === 'string' ? raw.email.trim().toLowerCase() : '';
  if (!EMAIL_RE.test(email) || email.length > 320)
    throw new BadRequestException({ error: 'bad_email' });
  let name: string;
  const rawName = raw.name;
  if (rawName === undefined || rawName === null) {
    name = email.split('@')[0];
  } else {
    if (!safeInvitationText(rawName, 100))
      throw new BadRequestException({ error: 'bad_name' });
    name = rawName.trim();
  }
  if (
    typeof raw.password !== 'string' ||
    raw.password.length < 12 ||
    raw.password.length > 128
  )
    throw new BadRequestException({ error: 'bad_password' });
  return { email, name, password: raw.password };
}

/** An owner session, or an owner's API token with scope admin, can issue a
 * 24-hour single-use invitation.
 * The user chooses their own password on redemption; no reusable password is
 * generated or returned to the inviting owner. Delivery is manual, not SMTP.
 */
@Injectable()
export class UsersService {
  constructor(private readonly databaseService: DatabaseService) {}

  async list(auth: AuthContext): Promise<{ users: UserShape[] }> {
    assertOwnerAdmin(auth);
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
    assertOwnerAdmin(auth);
    const tenantRole = roleOf(role);
    assertOwnerGrantBySession(auth, tenantRole);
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
          after: {
            email: clean,
            role: tenantRole,
            expiresAt,
            ...viaMeta(auth),
          },
        });
      }),
    );
    return { id, email: clean, invite_token: token, expires_at: expiresAt };
  }

  /** Open invitations of the caller's tenant. Reads the stored invitation
   * rows; never returns the token, its digest or the raw identifier. */
  async listInvitations(
    auth: AuthContext,
  ): Promise<{ invitations: InvitationShape[] }> {
    assertOwnerAdmin(auth);
    const rows = await this.databaseService.db.execute(
      sql`select id, value,
        to_char(expires_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as expires_at,
        to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as created_at
        from verification
        where identifier like 'invite:%'
          and (expires_at at time zone 'UTC') > clock_timestamp()
        order by created_at asc`,
    );
    const invitations: InvitationShape[] = [];
    for (const row of rows.rows) {
      const invite = tenantInvitation(row.value, auth.tenantId);
      if (!invite || typeof row.id !== 'string') continue;
      invitations.push({
        id: row.id,
        email: invite.email,
        role: invite.role,
        expires_at: String(row.expires_at),
        created_at: String(row.created_at),
      });
    }
    return { invitations };
  }

  /** Revoke an open invitation: the stored row is deleted so the link can no
   * longer be redeemed. Owner session or owner token with admin, audited
   * like the invitation. */
  async revokeInvitation(
    auth: AuthContext,
    id: string,
  ): Promise<{ id: string; revoked: true }> {
    assertOwnerAdmin(auth);
    if (typeof id !== 'string' || !isUUID(id))
      throw new NotFoundException({ error: 'not_found' });
    return runWithTenant(auth, () =>
      this.databaseService.transaction(async (tx) => {
        // Lock order as in acceptInvitation: verification row first, then
        // the user row. The reverse order deadlocked against a redemption.
        const found = await tx.execute(
          sql`select id, value, to_char(expires_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as expires_at
            from verification where id = ${id} and identifier like 'invite:%' for update`,
        );
        await this.requireActiveOwner(tx, auth);
        const row = found.rows[0] as Record<string, unknown> | undefined;
        const invite = row ? tenantInvitation(row.value, auth.tenantId) : null;
        if (!row || !invite)
          throw new NotFoundException({ error: 'not_found' });
        await tx.execute(
          sql`delete from verification where id = ${id} and identifier like 'invite:%'`,
        );
        await writeAudit(tx, {
          actor: auth.email,
          action: 'user.invitation_revoked',
          entity: 'invitation',
          entityId: id,
          before: {
            email: invite.email,
            role: invite.role,
            expiresAt: String(row.expires_at),
          },
          ...(auth.via === 'token' ? { after: viaMeta(auth) } : {}),
        });
        return { id, revoked: true };
      }),
    );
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
      // identifier is indexed, not unique. Reject every ambiguous match,
      // including an expired duplicate, and roll the deletion back on failure.
      const found = await tx.execute(
        sql`delete from verification where identifier = ${`invite:${digest(token)}`}
        returning value, to_char(expires_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as expires_at`,
      );
      if (found.rows.length !== 1)
        throw new BadRequestException({ error: 'invalid_invitation' });
      const stored = found.rows[0] as { value: unknown; expires_at: unknown };
      const invite = parseInvitation(stored.value);
      await requireLiveInvitation(tx, stored.expires_at);
      // Same lock order as owner changes and operator bootstrap. All account
      // creation through invitations serializes on this tenant row.
      const tenant = await tx.execute(
        sql`select id from tenants where id = ${invite.tenantId} for update`,
      );
      if (!tenant.rows[0])
        throw new BadRequestException({ error: 'invalid_invitation' });
      if (invite.kind === 'first-owner') {
        const users = await tx.execute(
          sql`select id from "user" where tenant_id = ${invite.tenantId} limit 1`,
        );
        // A member or a disabled user also makes this ineligible for bootstrap.
        if (users.rows[0])
          throw new BadRequestException({ error: 'invalid_invitation' });
      } else {
        const inviter = await tx.execute(
          sql`select id from "user" where id = ${invite.inviterId} and tenant_id = ${invite.tenantId} and role = 'owner' and disabled = false for update`,
        );
        if (!inviter.rows[0])
          throw new BadRequestException({ error: 'invalid_invitation' });
      }
      // now() is the transaction start, so it is unsafe after a lock wait.
      await requireLiveInvitation(tx, stored.expires_at);
      const existing = await tx.execute(
        sql`select id from "user" where lower(email) = ${invite.email}`,
      );
      if (existing.rows[0])
        throw new BadRequestException({ error: 'invalid_invitation' });
      const id = randomUUID();
      const passwordHash = await hashPassword(password);
      const name =
        invite.kind === 'first-owner'
          ? invite.name
          : invite.email.split('@')[0];
      await tx.execute(sql`insert into "user" (id, name, email, email_verified, tenant_id, role, disabled, created_at, updated_at)
        values (${id}, ${name}, ${invite.email}, false, ${invite.tenantId}, ${invite.role}, false, now(), now())`);
      await tx.execute(sql`insert into account (id, issuer, account_id, provider_id, user_id, password, created_at, updated_at)
        values (${randomUUID()}, ${createLocalAccountIssuer('credential')}, ${id}, 'credential', ${id}, ${passwordHash}, now(), now())`);
      await runWithTenant(
        { tenantId: invite.tenantId, email: invite.email, role: invite.role },
        () =>
          writeAudit(tx, {
            actor:
              invite.kind === 'first-owner'
                ? 'operator-bootstrap'
                : invite.email,
            action:
              invite.kind === 'first-owner'
                ? 'user.bootstrap_owner'
                : 'user.accept_invitation',
            entity: 'user',
            entityId: id,
            ...(invite.kind === 'first-owner' ? { reason: invite.reason } : {}),
            after:
              invite.kind === 'first-owner'
                ? { email: invite.email, name: invite.name, role: 'owner' }
                : { role: invite.role, inviterId: invite.inviterId },
          }),
      );
      // Hashing, uniqueness checks and writes may also wait. Expiry here rolls
      // back the user, credential account, audit and token consumption together.
      await requireLiveInvitation(tx, stored.expires_at);
      return { id, email: invite.email };
    });
  }

  async update(
    auth: AuthContext,
    id: string,
    dto: { role?: string; disabled?: boolean },
  ): Promise<UserShape> {
    assertOwnerAdmin(auth);
    if (dto.role !== undefined)
      assertOwnerGrantBySession(auth, roleOf(dto.role));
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
          after: {
            user_id: id,
            role: nextRole,
            disabled: nextDisabled,
            ...viaMeta(auth),
          },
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
    // A token revoked or expired since the guard ran must not finish the change.
    if (auth.via === 'token') {
      const token = await tx.execute(
        sql`select id from api_tokens where id = ${auth.tokenId ?? null} and tenant_id = ${auth.tenantId} and owner_user_id = ${auth.userId} and revoked_at is null and (expires_at is null or expires_at > clock_timestamp()) and 'admin' = any(scopes) for share`,
      );
      if (!token.rows[0]) throw new UnauthorizedException('unauthorized');
    }
  }

  // -- public bootstrap/registration ----------------------------------------

  /** The seeded tenant, resolved like every public/user path (0003 seed +
   * DatabaseService.resolveDefaultTenantId): order by created_at, first row.
   * No tenant means no bootstrap and no registration. */
  private async seededTenantId(exec: DbExecutor): Promise<string | null> {
    const rows = await exec.execute(
      sql`select id from tenants order by created_at asc limit 1`,
    );
    const tenant = rows.rows[0] as { id?: string } | undefined;
    return typeof tenant?.id === 'string' ? tenant.id : null;
  }

  /** Same resolution plus `for update`, in one statement so a concurrent
   * writer cannot swap the locked row between resolve and lock. Throws the
   * existing not_found convention when the seeded tenant vanished. */
  private async lockSeededTenant(tx: DbExecutor): Promise<string> {
    const rows = await tx.execute(
      sql`select id from tenants order by created_at asc limit 1 for update`,
    );
    const tenant = rows.rows[0] as { id?: string } | undefined;
    if (typeof tenant?.id !== 'string')
      throw new NotFoundException({ error: 'tenant_not_found' });
    return tenant.id;
  }

  /** GET /v1/users/status — public. Exposes only booleans: whether the
   * first owner can still be bootstrapped, whether the owner opened
   * public registration, whether password reset by mail is available and
   * whether a sign-up creates its own company (hosted operation).
   * Never user lists, emails or counts. */
  async publicStatus(): Promise<{
    firstUserAvailable: boolean;
    registrationOpen: boolean;
    passwordReset: boolean;
    companySignUp: boolean;
  }> {
    // Same condition as the Better Auth reset handler (auth.ts).
    const passwordReset =
      passwordResetConfig(process.env.BETTER_AUTH_URL) !== null;
    const companySignUp = hostedSignUpEnabled();
    const tenantId = await this.seededTenantId(this.databaseService.db);
    if (!tenantId)
      return {
        firstUserAvailable: false,
        registrationOpen: false,
        passwordReset,
        companySignUp,
      };
    const users = await this.databaseService.db.execute(
      sql`select 1 from "user" where tenant_id = ${tenantId} limit 1`,
    );
    const settings = await this.databaseService.db.execute(
      sql`select registration_open from tenant_settings where tenant_id = ${tenantId}`,
    );
    const row = settings.rows[0] as { registration_open?: boolean } | undefined;
    return {
      firstUserAvailable: users.rows.length === 0,
      registrationOpen: row?.registration_open === true,
      passwordReset,
      companySignUp,
    };
  }

  /** Shared account creation on a locked tenant row: same hashPassword path
   * and local credential issuer as invitation redemption, same duplicate
   * email rejection, same audit conventions. Caller holds the tenant lock
   * and has rechecked the precondition under it. */
  async createPublicUser(
    tx: DbExecutor,
    input: {
      tenantId: string;
      email: string;
      name: string;
      passwordHash: string;
      emailVerified?: boolean;
      role: 'owner' | 'member';
      reason: string;
      action:
        'user.bootstrap_owner' | 'user.registered_public' | 'user.signed_up';
    },
  ): Promise<UserShape> {
    const { tenantId, email, name, passwordHash, role, reason, action } = input;
    const duplicate = await tx.execute(
      sql`select id from "user" where lower(email) = ${email}`,
    );
    if (duplicate.rows[0])
      throw new ConflictException({ error: 'user_exists' });
    const id = randomUUID();
    await tx.execute(sql`insert into "user" (id, name, email, email_verified, tenant_id, role, disabled, created_at, updated_at)
      values (${id}, ${name}, ${email}, ${input.emailVerified ?? false}, ${tenantId}, ${role}, false, now(), now())`);
    await tx.execute(sql`insert into account (id, issuer, account_id, provider_id, user_id, password, created_at, updated_at)
      values (${randomUUID()}, ${createLocalAccountIssuer('credential')}, ${id}, 'credential', ${id}, ${passwordHash}, now(), now())`);
    await runWithTenant({ tenantId, email, role }, () =>
      writeAudit(tx, {
        actor: email,
        action,
        entity: 'user',
        entityId: id,
        reason,
        after: { email, name, role },
      }),
    );
    const created = await tx.execute(
      sql`select id, email, name, role, disabled, created_at from "user" where id = ${id}`,
    );
    const row = created.rows[0] as UserShape;
    return { ...row, created_at: String(row.created_at) };
  }

  /** POST /v1/users/bootstrap — public, exactly once. Mirrors the first-owner
   * safety of provision-owner: one transaction, lock the tenant row, RECHECK
   * zero users under the lock, then create the owner. No session or token is
   * returned; the new owner signs in through the normal login flow. */
  async bootstrap(raw: PublicAccountBody): Promise<UserShape> {
    const { email, name, password } = publicAccountInput(raw);
    return this.databaseService.transaction(async (tx) => {
      // Lock the seeded tenant row, then RECHECK under the lock: any user —
      // member or disabled included — closes bootstrap, exactly like the
      // reviewed first-owner invitation path.
      const tenantId = await this.lockSeededTenant(tx);
      const users = await tx.execute(
        sql`select id from "user" where tenant_id = ${tenantId} limit 1`,
      );
      if (users.rows[0])
        throw new ConflictException({ error: 'bootstrap_taken' });
      return this.createPublicUser(tx, {
        tenantId,
        email,
        name,
        passwordHash: await hashPassword(password),
        role: 'owner',
        reason: 'public-bootstrap',
        action: 'user.bootstrap_owner',
      });
    });
  }

  /** POST /v1/users/register — public, only while the owner opened
   * registration. Creates a plain member exactly like invitation
   * redemption; never an owner. No session is returned. */
  async register(raw: PublicAccountBody): Promise<UserShape> {
    const { email, name, password } = publicAccountInput(raw);
    return this.databaseService.transaction(async (tx) => {
      // Lock order matches bootstrap/invitation paths: tenant row first.
      const tenantId = await this.lockSeededTenant(tx);
      const settings = await tx.execute(
        sql`select registration_open from tenant_settings where tenant_id = ${tenantId}`,
      );
      const row = settings.rows[0] as
        { registration_open?: boolean } | undefined;
      if (row?.registration_open !== true)
        throw new ForbiddenException({ error: 'registration_closed' });
      return this.createPublicUser(tx, {
        tenantId,
        email,
        name,
        passwordHash: await hashPassword(password),
        role: 'member',
        reason: 'public-registration',
        action: 'user.registered_public',
      });
    });
  }

  /** PATCH /v1/users/registration — owner session only. Upserts the tenant
   * setting; audit tenant.registration_policy_changed. */
  async setRegistrationOpen(
    auth: AuthContext,
    registrationOpen: boolean,
  ): Promise<{ registrationOpen: boolean }> {
    assertOwner(auth);
    if (typeof registrationOpen !== 'boolean')
      throw new BadRequestException({ error: 'bad_registration_open' });
    return runWithTenant(auth, () =>
      this.databaseService.transaction(async (tx) => {
        // Serialize registration-policy flips with user-creation paths.
        await tx.execute(
          sql`select id from tenants where id = ${auth.tenantId} for update`,
        );
        await this.requireActiveOwner(tx, auth);
        const before = await tx.execute(
          sql`select registration_open from tenant_settings where tenant_id = ${auth.tenantId}`,
        );
        const previous = (
          before.rows[0] as { registration_open?: boolean } | undefined
        )?.registration_open;
        await tx.execute(
          sql`insert into tenant_settings (tenant_id, registration_open, updated_at)
            values (${auth.tenantId}, ${registrationOpen}, now())
            on conflict (tenant_id) do update set registration_open = excluded.registration_open, updated_at = now()`,
        );
        await writeAudit(tx, {
          actor: auth.email,
          action: 'tenant.registration_policy_changed',
          entity: 'tenant',
          entityId: auth.tenantId,
          before: { registrationOpen: previous ?? false },
          after: { registrationOpen },
        });
        return { registrationOpen };
      }),
    );
  }
}
