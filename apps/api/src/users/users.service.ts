import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { hashPassword } from '@better-auth/utils/password';
import { eq, sql } from 'drizzle-orm';
import { randomBytes, randomUUID } from 'node:crypto';
import { writeAudit } from '../common/audit';
import { runWithTenant, type TenantRole } from '../common/tenant';
import { DatabaseService } from '../database/database.service';
import { user } from '../database/schema';
import type { AuthContext } from '../auth/auth.types';

export interface UserShape {
  id: string;
  email: string;
  name: string;
  role: string;
  disabled: boolean;
  created_at: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function assertOwner(auth: AuthContext): void {
  if (auth.role !== 'owner') {
    throw new ForbiddenException({ error: 'owner_only' });
  }
}

/**
 * Benutzerverwaltung ohne Self-Service (P0-01): Nur Owner laden per
 * Einladung neue Mitglieder in den eigenen Mandanten ein. Das
 * Einmal-Passwort wird genau einmal in der Antwort gezeigt und muss
 * ausserhalb übermittelt werden (kein SMTP nötig). Deaktivierte Benutzer
 * werden im Auth-Guard abgewiesen.
 */
@Injectable()
export class UsersService {
  constructor(private readonly databaseService: DatabaseService) {}

  async list(auth: AuthContext): Promise<{ users: UserShape[] }> {
    assertOwner(auth);
    const rows = await this.databaseService.db.execute(
      sql`select id, email, name, role, disabled, created_at from "user"
        where tenant_id = ${auth.tenantId} order by created_at asc`,
    );
    return {
      users: (
        rows.rows as Array<{
          id: string;
          email: string;
          name: string | null;
          role: string | null;
          disabled: boolean;
          created_at: Date | string;
        }>
      ).map((r) => ({
        id: String(r.id),
        email: String(r.email),
        name: String(r.name ?? ''),
        role: String(r.role ?? 'member'),
        disabled: r.disabled === true,
        created_at: String(r.created_at),
      })),
    };
  }

  async invite(
    auth: AuthContext,
    email: string,
    role?: string,
  ): Promise<{ id: string; email: string; temp_password: string }> {
    assertOwner(auth);
    // Audit braucht Mandantenkontext — aus Auth ableiten (P0-01).
    return runWithTenant(
      { tenantId: auth.tenantId, email: auth.email, role: auth.role },
      () => this.inviteTx(auth, email, role),
    );
  }

  private async inviteTx(
    auth: AuthContext,
    email: string,
    role?: string,
  ): Promise<{ id: string; email: string; temp_password: string }> {
    const clean = email.trim().toLowerCase();
    if (!EMAIL_RE.test(clean)) {
      throw new BadRequestException({ error: 'bad_email' });
    }
    const tenantRole: TenantRole = role === 'owner' ? 'owner' : 'member';
    const existing = await this.databaseService.db
      .select({ id: user.id })
      .from(user)
      .where(sql`lower(${user.email}) = ${clean}`);
    if (existing[0]) {
      throw new ConflictException({ error: 'user_exists' });
    }
    // Kompatibel zum Better-Auth-Standard-Hasher (scrypt, `salt:hash`).
    const tempPassword = randomBytes(18).toString('base64url');
    const hash = await hashPassword(tempPassword);
    const id = randomUUID();
    const now = new Date();
    await this.databaseService.transaction(async (tx) => {
      await tx.execute(
        sql`insert into "user" (id, name, email, email_verified, tenant_id, role, disabled, created_at, updated_at)
          values (${id}, ${clean.split('@')[0]}, ${clean}, false, ${auth.tenantId}, ${tenantRole}, false, ${now.toISOString()}, ${now.toISOString()})`,
      );
      await tx.execute(
        // Issuer-Namespace wie Better Auth selbst (`local:credential`) —
        // sonst findet sign-in den Account nicht (P0-01-Invite).
        sql`insert into account (id, issuer, account_id, provider_id, user_id, password, created_at, updated_at)
          values (${randomUUID()}, 'local:credential', ${id}, 'credential', ${id}, ${hash}, ${now.toISOString()}, ${now.toISOString()})`,
      );
      await writeAudit(tx, {
        actor: auth.email,
        action: 'user.invite',
        entity: 'user',
        entityId: id,
        after: { email: clean, role: tenantRole },
      });
    });
    return { id, email: clean, temp_password: tempPassword };
  }

  async update(
    auth: AuthContext,
    id: string,
    dto: { role?: string; disabled?: boolean },
  ): Promise<UserShape> {
    assertOwner(auth);
    return runWithTenant(
      { tenantId: auth.tenantId, email: auth.email, role: auth.role },
      () => this.updateTx(auth, id, dto),
    );
  }

  private async updateTx(
    auth: AuthContext,
    id: string,
    dto: { role?: string; disabled?: boolean },
  ): Promise<UserShape> {
    const rows = await this.databaseService.db
      .select()
      .from(user)
      .where(eq(user.id, id));
    const target = rows[0];
    if (!target || target.tenantId !== auth.tenantId) {
      throw new NotFoundException({ error: 'not_found' });
    }
    if (target.email.toLowerCase() === auth.email.toLowerCase()) {
      throw new BadRequestException({ error: 'cannot_change_self' });
    }
    const nextRole =
      dto.role === 'owner' || dto.role === 'member' ? dto.role : target.role;
    const nextDisabled =
      dto.disabled === undefined ? target.disabled : dto.disabled;
    if (target.role === 'owner' && nextRole !== 'owner') {
      const owners = await this.databaseService.db.execute(
        sql`select count(*) as n from "user"
          where tenant_id = ${auth.tenantId} and role = 'owner' and disabled = false and id <> ${id}`,
      );
      const remaining = Number(
        (owners.rows[0] as { n: string | number } | undefined)?.n ?? 0,
      );
      if (remaining < 1) {
        throw new BadRequestException({ error: 'last_owner' });
      }
    }
    const db = this.databaseService.db;
    await db
      .update(user)
      .set({ role: nextRole, disabled: nextDisabled })
      .where(eq(user.id, id));
    await writeAudit(db, {
      actor: auth.email,
      action: 'user.update',
      entity: 'user',
      entityId: id,
      before: { role: target.role, disabled: target.disabled },
      after: { role: nextRole, disabled: nextDisabled },
    });
    const shape: UserShape = {
      id: target.id,
      email: target.email,
      name: target.name,
      role: nextRole,
      disabled: nextDisabled,
      created_at: String(target.createdAt),
    };
    return shape;
  }
}
