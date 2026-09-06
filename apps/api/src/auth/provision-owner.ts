import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { createLocalAccountIssuer } from '@better-auth/core/db';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import type { DatabaseService } from '../database/database.service';
import { databaseSchema } from '../database/schema';
import { runWithTenant } from '../common/tenant';
import { writeAudit } from '../common/audit';
import { createAuth } from './auth';

export interface FirstOwnerInput {
  tenantId: string;
  email: string;
  name: string;
  password: string;
  reason: string;
}
/** Explicit operator-only bootstrap. Not exported from any controller/module.
 * Call with an existing tenant and a reason after authenticating the operator
 * through the deployment's admin access controls. Never enable public signup.
 * Password must come from a protected input channel, not argv or a log.
 */
export async function provisionFirstOwner(
  database: DatabaseService,
  config: ConfigService,
  input: FirstOwnerInput,
): Promise<{ id: string; email: string; tenantId: string }> {
  if (
    !input ||
    !/^[0-9a-f-]{36}$/i.test(input.tenantId) ||
    typeof input.email !== 'string' ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email) ||
    input.email.length > 320 ||
    !input.name?.trim() ||
    input.name.length > 100 ||
    typeof input.password !== 'string' ||
    input.password.length < 12 ||
    input.password.length > 128 ||
    !input.reason?.trim() ||
    input.reason.length > 1000
  )
    throw new BadRequestException({ error: 'invalid_owner_provisioning' });
  const email = input.email.toLowerCase();
  return runWithTenant({ tenantId: input.tenantId, email, role: 'owner' }, () =>
    database.transaction(async (tx) => {
      const tenant = await tx.execute(
        sql`select id from tenants where id = ${input.tenantId} for update`,
      );
      if (!tenant.rows[0])
        throw new NotFoundException({ error: 'tenant_not_found' });
      const owners = await tx.execute(
        sql`select id from "user" where tenant_id = ${input.tenantId} and role = 'owner' and disabled = false`,
      );
      if (owners.rows[0])
        throw new ConflictException({ error: 'owner_already_exists' });
      const duplicate = await tx.execute(
        sql`select id from "user" where lower(email) = ${email}`,
      );
      if (duplicate.rows[0])
        throw new ConflictException({ error: 'user_exists' });
      // DatabaseService supplies a real Drizzle client on this one transaction.
      const auth = createAuth(
        tx as NodePgDatabase<typeof databaseSchema>,
        config,
      );
      const context = await auth.$context;
      const password = await context.password.hash(input.password);
      const owner = await context.internalAdapter.createUser(
        {
          name: input.name.trim(),
          email,
          emailVerified: false,
          tenantId: input.tenantId,
          role: 'owner',
          disabled: false,
        } as never,
        { method: 'email-password' },
      );
      await context.internalAdapter.linkAccount({
        userId: owner.id,
        providerId: 'credential',
        issuer: createLocalAccountIssuer('credential'),
        accountId: owner.id,
        password,
      });
      await writeAudit(tx, {
        actor: 'operator-bootstrap',
        action: 'user.bootstrap_owner',
        entity: 'user',
        entityId: owner.id,
        reason: input.reason.trim(),
        after: { email, role: 'owner' },
      });
      return { id: owner.id, email: owner.email, tenantId: input.tenantId };
    }),
  );
}
