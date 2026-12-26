import { sql } from 'drizzle-orm';
import type { DbExecutor } from '../common/audit';

/**
 * Withdraws consent and refresh tokens, for one app or all of a user. Belongs
 * to every revocation of `api_tokens`: a consent that stays would connect the
 * app again on its next call.
 */
export async function forgetApps(
  tx: DbExecutor,
  userId: string,
  clientId?: string,
): Promise<void> {
  for (const table of [
    'oauth_access_token',
    'oauth_refresh_token',
    'oauth_consent',
  ])
    await tx.execute(
      sql`delete from ${sql.identifier(table)} where user_id = ${userId} ${clientId ? sql`and client_id = ${clientId}` : sql``}`,
    );
}
