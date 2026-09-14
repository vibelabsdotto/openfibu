import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { DatabaseService } from '../database/database.service';
import {
  issueFirstOwnerInvitation,
  provisionFirstOwner,
  type FirstOwnerInput,
  type FirstOwnerInvitationInput,
} from './provision-owner';
import { assertAuthSecret } from '../common/security/auth-config';

interface PasswordOperatorInput extends FirstOwnerInput {
  mode?: never;
  databaseUrl: string;
  authSecret: string;
  authUrl: string;
}
interface InvitationOperatorInput extends FirstOwnerInvitationInput {
  mode: 'invitation';
  databaseUrl: string;
}
type OperatorInput = PasswordOperatorInput | InvitationOperatorInput;
const passwordFields = [
  'databaseUrl',
  'authSecret',
  'authUrl',
  'tenantId',
  'email',
  'name',
  'password',
  'reason',
];
const invitationFields = [
  'mode',
  'databaseUrl',
  'tenantId',
  'email',
  'name',
  'reason',
];
function validInput(value: unknown): value is OperatorInput {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return false;
  const record = value as Record<string, unknown>;
  if ('mode' in record && record.mode !== 'invitation') return false;
  const fields =
    record.mode === 'invitation' ? invitationFields : passwordFields;
  return (
    Object.keys(record).length === fields.length &&
    fields.every((key) => typeof record[key] === 'string')
  );
}
/** Operator-only executable. Deployment admin access is the trust boundary.
 * Reads bounded JSON from a protected pipe/file, never credentials from argv.
 * Requires existing migrations and tenant; does not migrate or seed anything.
 */
async function main(): Promise<void> {
  let database: DatabaseService | undefined;
  try {
    if (process.argv.length !== 2 || process.stdin.isTTY)
      throw new Error('invalid_input');
    let input = '';
    for await (const part of process.stdin) {
      const chunk = part as Buffer;
      input += chunk.toString('utf8');
      if (Buffer.byteLength(input) > 16_384) throw new Error('invalid_input');
    }
    const value: unknown = JSON.parse(input);
    if (!validInput(value)) throw new Error('invalid_input');
    const databaseUrl = new URL(value.databaseUrl);
    if (!['postgres:', 'postgresql:'].includes(databaseUrl.protocol))
      throw new Error('invalid_input');
    if (value.mode === 'invitation') {
      database = new DatabaseService(value.databaseUrl);
      const invitation = await issueFirstOwnerInvitation(database, {
        tenantId: value.tenantId,
        email: value.email,
        name: value.name,
        reason: value.reason,
      });
      // This one-time bearer token must be redirected to protected output.
      process.stdout.write(JSON.stringify(invitation) + '\n');
      return;
    }
    const authUrl = new URL(value.authUrl);
    if (
      !['https:', 'http:'].includes(authUrl.protocol) ||
      authUrl.username ||
      authUrl.password
    )
      throw new Error('invalid_input');
    assertAuthSecret(value.authSecret);
    database = new DatabaseService(value.databaseUrl);
    const owner = await provisionFirstOwner(
      database,
      new ConfigService({
        BETTER_AUTH_SECRET: value.authSecret,
        BETTER_AUTH_URL: value.authUrl,
      }),
      value,
    );
    process.stdout.write(
      JSON.stringify({ id: owner.id, tenantId: owner.tenantId }) + '\n',
    );
  } catch {
    // Adapter/driver errors can include SQL parameters, credentials and PII.
    process.stderr.write('owner_provisioning_failed\n');
    process.exitCode = 1;
  } finally {
    await database?.onModuleDestroy();
  }
}
if (require.main === module) void main();
