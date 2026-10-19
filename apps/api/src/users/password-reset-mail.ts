import { Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { DbExecutor } from '../common/audit';
import { emailConfig, sendEmail } from '../common/unosend';

export type MailConfig = ReturnType<typeof emailConfig>;

/** The configured Unosend sender, or null when mail is off. */
export function passwordResetMailConfig(
  env: NodeJS.ProcessEnv = process.env,
): MailConfig | null {
  try {
    return emailConfig(env);
  } catch {
    return null;
  }
}

/** Single source for "password reset is on": a mail sender and an http(s)
 * BETTER_AUTH_URL for the link. Better Auth only registers the reset handler
 * and GET /v1/users/status only reports `passwordReset: true` when this
 * returns a value, so the sign-in page never offers a disabled flow. */
export function passwordResetConfig(
  baseURL: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): { mail: MailConfig; baseURL: string } | null {
  if (!baseURL) return null;
  try {
    const url = new URL(baseURL);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  } catch {
    return null;
  }
  const mail = passwordResetMailConfig(env);
  return mail ? { mail, baseURL } : null;
}

const MAILS_PER_USER = 3;

/**
 * Reset mails per account: at most 3 per hour, counted in the database so
 * every API process and replica shares one budget. Better Auth stores one
 * `verification` row per reset request (value = user id) before it calls
 * sendResetPassword, so the current request is already counted. Rows expire
 * after one hour; a consumed reset deletes its row. The HTTP answer stays
 * identical either way, only the mail is skipped. A failed count skips the
 * mail (fail closed).
 */
export async function resetMailAllowed(
  db: DbExecutor,
  userId: string,
): Promise<boolean> {
  try {
    const rows = await db.execute(
      sql`select count(*)::int as n from verification
        where value = ${userId}
          and (created_at at time zone 'UTC') > clock_timestamp() - interval '1 hour'`,
    );
    const n = (rows.rows[0] as { n?: unknown } | undefined)?.n;
    return typeof n === 'number' && n <= MAILS_PER_USER;
  } catch {
    return false;
  }
}

/** Link to the web page that sets the new password. The token rides in the
 * query, the page posts it to Better Auth's /reset-password. */
export function passwordResetLink(baseURL: string, token: string): string {
  const url = new URL('/reset-password', baseURL);
  url.searchParams.set('token', token);
  return url.href;
}

export function passwordResetMessage(input: {
  to: string;
  name?: string | null;
  link: string;
}): { to: string; subject: string; text: string; attachments: [] } {
  const name = input.name?.trim();
  return {
    to: input.to,
    subject: 'Neues Passwort für OpenFibu',
    text: [
      name ? `Hallo ${name},` : 'Hallo,',
      '',
      `jemand hat für dein OpenFibu-Konto ${input.to} ein neues Passwort angefordert. Über diesen Link legst du es fest:`,
      '',
      input.link,
      '',
      'Der Link gilt eine Stunde und funktioniert nur einmal.',
      '',
      'Hast du das nicht angefordert, ignoriere diese Mail. Dein Passwort bleibt dann, wie es ist.',
      '',
      'OpenFibu',
    ].join('\n'),
    attachments: [],
  };
}

const logger = new Logger('PasswordReset');

/** Sends in the background so the HTTP answer takes the same time whether or
 * not the address exists. Logs only a status word, never address or token. */
export function sendPasswordResetMail(
  config: MailConfig,
  message: ReturnType<typeof passwordResetMessage>,
): void {
  void sendEmail(config, message)
    .then((result) => logger.log(`password_reset_mail_${result.status}`))
    .catch(() => logger.warn('password_reset_mail_failed'));
}
