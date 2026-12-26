import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { hashPassword, verifyPassword } from '@better-auth/utils/password';
import { sql } from 'drizzle-orm';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { DbExecutor } from '../common/audit';
import { sendEmail } from '../common/ses';
import { runWithTenant } from '../common/tenant';
import { DatabaseService } from '../database/database.service';
import { hostedSignUpEnabled } from './hosted-sign-up';
import { passwordResetConfig, type MailConfig } from './password-reset-mail';
import {
  publicAccountInput,
  type PublicAccountBody,
  UsersService,
} from './users.service';

const TOKEN_RE = /^vas_[0-9a-f]{64}$/;
const HOURS_VALID = 24;
/** Mails per address within one hour, counted in the database. */
const MAILS_PER_ADDRESS = 3;

interface PendingSignUp {
  email: string;
  name: string;
  passwordHash: string;
}
const digest = (token: string) =>
  createHash('sha256').update(token).digest('hex');

/**
 * Hosted operation: a sign-up creates its own tenant with owner, standard
 * accounts and cash account. With a mail sender nothing exists before the
 * address is confirmed; the answer never tells whether an address is known.
 * The link alone is not enough: anyone can enter a foreign address, so only
 * the person who also knows the password gets the account.
 * Joining the existing company (registration_open) is a different flow.
 */
@Injectable()
export class SignUpService {
  private readonly logger = new Logger('SignUp');

  constructor(
    private readonly databaseService: DatabaseService,
    private readonly users: UsersService,
  ) {}

  async signUp(
    raw: PublicAccountBody,
  ): Promise<{ status: 'created' | 'confirm_email'; email: string }> {
    this.assertEnabled();
    const { email, name, password } = publicAccountInput(raw);
    const passwordHash = await hashPassword(password);
    const account = { email, name, passwordHash };
    const mail = passwordResetConfig(process.env.BETTER_AUTH_URL);
    if (!mail) {
      await this.databaseService.transaction(
        (tx) => this.createCompany(tx, account, false),
        { actor: email },
      );
      return { status: 'created', email };
    }
    const token = `vas_${randomBytes(32).toString('hex')}`;
    const message = await this.databaseService.transaction(async (tx) => {
      // One budget per address, also under parallel requests.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`signup:${email}`}, 0))`,
      );
      await tx.execute(
        sql`delete from verification where identifier like 'signup:%'
          and (expires_at at time zone 'UTC') < clock_timestamp()`,
      );
      const recent = await tx.execute(
        sql`select count(*)::int as n from verification
          where case when identifier like 'signup:%' then value::jsonb->>'email' end = ${email}
            and (created_at at time zone 'UTC') > clock_timestamp() - interval '1 hour'`,
      );
      if ((recent.rows[0] as { n: number }).n >= MAILS_PER_ADDRESS) return null;
      const known = await tx.execute(
        sql`select 1 from "user" where lower(email) = ${email}`,
      );
      // A known address keeps a row without a password: it only counts mails.
      const value = known.rows[0] ? { email } : account;
      await tx.execute(
        sql`insert into verification (id, identifier, value, expires_at, created_at, updated_at)
          values (${randomUUID()}, ${`signup:${digest(token)}`}, ${JSON.stringify(value)},
            (clock_timestamp() at time zone 'UTC') + ${`${HOURS_VALID} hours`}::interval,
            clock_timestamp() at time zone 'UTC', clock_timestamp() at time zone 'UTC')`,
      );
      return known.rows[0]
        ? knownAddressMessage(email, new URL('/sign-in', mail.baseURL).href)
        : confirmationMessage(account, confirmLink(mail.baseURL, token));
    });
    if (message) this.send(mail.mail, message);
    else this.logger.warn('sign_up_mail_throttled');
    return { status: 'confirm_email', email };
  }

  async confirm(
    token: string,
    password: string,
  ): Promise<{ status: 'created'; email: string }> {
    this.assertEnabled();
    const invalid = () =>
      new BadRequestException({
        error: 'invalid_confirmation',
        message:
          'Dieser Link ist abgelaufen oder wurde schon benutzt. Melde dich an oder registriere dich noch einmal.',
      });
    if (typeof token !== 'string' || !TOKEN_RE.test(token)) throw invalid();
    return this.databaseService.transaction(async (tx) => {
      // DELETE RETURNING serializes two clicks on the same link; a failure
      // rolls the consumption back together with the new company.
      const found = await tx.execute(
        sql`delete from verification where identifier = ${`signup:${digest(token)}`}
          returning value, (expires_at at time zone 'UTC') > clock_timestamp() as live`,
      );
      const row = found.rows[0] as { value: string; live: boolean } | undefined;
      if (found.rows.length !== 1 || !row?.live) throw invalid();
      const account = JSON.parse(row.value) as Partial<PendingSignUp>;
      if (!account.email || !account.name || !account.passwordHash)
        throw invalid();
      // Rolls the consumption back: the link stays usable.
      if (!(await verifyPassword(account.passwordHash, password)))
        throw new BadRequestException({
          error: 'wrong_password',
          message:
            'Das Passwort passt nicht zu dieser Registrierung. Hast du dich nicht selbst registriert, schließe diese Seite.',
        });
      await this.createCompany(tx, account as PendingSignUp, true);
      return { status: 'created' as const, email: account.email };
    });
  }

  /** Tenant, owner, accounts and cash account: all or nothing. */
  private async createCompany(
    tx: DbExecutor,
    account: PendingSignUp,
    emailVerified: boolean,
  ): Promise<void> {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`signup:${account.email}`}, 0))`,
    );
    const known = await tx.execute(
      sql`select 1 from "user" where lower(email) = ${account.email}`,
    );
    if (known.rows[0])
      throw new ConflictException({
        error: 'user_exists',
        message:
          'Zu dieser E-Mail gibt es schon ein Konto. Bitte melde dich an.',
      });
    const tenantId = randomUUID();
    await tx.execute(
      sql`insert into tenants (id, name) values (${tenantId}, ${account.name})`,
    );
    await runWithTenant(
      { tenantId, email: account.email, role: 'owner' },
      async () => {
        await this.databaseService.seedTenant(tx, tenantId);
        await this.users.createPublicUser(tx, {
          tenantId,
          email: account.email,
          name: account.name,
          passwordHash: account.passwordHash,
          emailVerified,
          role: 'owner',
          reason: 'hosted-sign-up',
          action: 'user.signed_up',
        });
      },
    );
  }

  private assertEnabled() {
    if (!hostedSignUpEnabled())
      throw new ForbiddenException({ error: 'sign_up_disabled' });
  }

  /** In the background: the answer takes the same time for every address.
   * Logs only a status word, never address or link. */
  private send(config: MailConfig, message: Message) {
    void sendEmail(config, message)
      .then((result) => this.logger.log(`sign_up_mail_${result.status}`))
      .catch(() => this.logger.warn('sign_up_mail_failed'));
  }
}

type Message = { to: string; subject: string; text: string; attachments: [] };

function confirmLink(baseURL: string, token: string): string {
  const url = new URL('/confirm-email', baseURL);
  url.searchParams.set('token', token);
  return url.href;
}
function confirmationMessage(account: PendingSignUp, link: string): Message {
  return {
    to: account.email,
    subject: 'Bestätige deine E-Mail für OpenFibu',
    text: [
      `Hallo ${account.name},`,
      '',
      'mit diesem Link und deinem Passwort bestätigst du deine E-Mail. Danach richtest du dein Unternehmen ein:',
      '',
      link,
      '',
      `Der Link gilt ${HOURS_VALID} Stunden und funktioniert nur einmal.`,
      '',
      'Hast du dich nicht registriert, ignoriere diese Mail. Es wird dann kein Konto angelegt.',
      '',
      'OpenFibu',
    ].join('\n'),
    attachments: [],
  };
}
function knownAddressMessage(email: string, link: string): Message {
  return {
    to: email,
    subject: 'Du hast schon ein OpenFibu-Konto',
    text: [
      'Hallo,',
      '',
      `mit ${email} wollte sich gerade jemand bei OpenFibu registrieren. Zu dieser E-Mail gibt es schon ein Konto. Hier meldest du dich an:`,
      '',
      link,
      '',
      'Dort kannst du auch ein neues Passwort anfordern. Warst du das nicht, ignoriere diese Mail.',
      '',
      'OpenFibu',
    ].join('\n'),
    attachments: [],
  };
}
