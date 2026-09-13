import { BadRequestException, ForbiddenException } from '@nestjs/common';

/**
 * P2-02 (API-Anteil): Empfänger-Bindung + Versandquote für Rechnungs-/Angebots-
 * E-Mail-Versand.
 *
 * Diese Datei gehört zum neuen emails/**-Modul (FILE-OWNERSHIP). Die
 * Integration in invoices.service.ts `send()` macht der Controller als
 * additive Zeilen (siehe Report); diese Datei ist bewusst ohne
 * invoices/**-Importe lauffähig (kein Zirkelbezug, unit-testbar).
 */

/** Einfache E-Mail-Regex (wie users.service.ts). */
export const EMAIL_RE =
  /^(?=.{1,254}$)[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;

/** Standard-Quote: 20 Mails/Tag/Tenant (per Env `EMAIL_DAILY_LIMIT`). */
export const DEFAULT_EMAIL_DAILY_LIMIT = 20;

/** Env-Name für die Tagesquote. */
export const EMAIL_DAILY_LIMIT_ENV = 'EMAIL_DAILY_LIMIT';

/** Env-Name für die Freigabe freier Empfänger. */
export const EMAIL_ALLOW_FREE_RECIPIENTS_ENV = 'EMAIL_ALLOW_FREE_RECIPIENTS';

/** Liest die Tagesquote aus der Env (Default 20, ungültige Werte → Default). */
export function emailDailyLimitFromEnv(env: NodeJS.ProcessEnv): number {
  const raw = env[EMAIL_DAILY_LIMIT_ENV];
  if (raw === undefined || raw.trim() === '') return DEFAULT_EMAIL_DAILY_LIMIT;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_EMAIL_DAILY_LIMIT;
  return Math.floor(n);
}

/** Liest `EMAIL_ALLOW_FREE_RECIPIENTS` ("1"/"true" → freigeschaltet). */
export function allowFreeRecipientsFromEnv(env: NodeJS.ProcessEnv): boolean {
  const raw = env[EMAIL_ALLOW_FREE_RECIPIENTS_ENV];
  if (raw === undefined) return false;
  const v = raw.trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes';
}

/**
 * P2-02: Empfänger standardmäßig an den Rechnungskontakt binden.
 *
 * Kontrakt:
 * - Ohne `to` gilt der Rechnungskontakt (buyer email aus dem Snapshot).
 * - Freies abweichendes `to` nur mit `EMAIL_ALLOW_FREE_RECIPIENTS=true`.
 * - Ergebnis ist immer eine gegen EMAIL_RE validierte Adresse; Fehlen des
 *   Rechnungskontakts oder Formatfehler → 400, abweichendes `to` ohne
 *   Freigabe → 403 `recipient_not_allowed`.
 */
export function resolveRecipient(options: {
  requestedTo?: string;
  buyerEmail: unknown;
  allowFree: boolean;
}): string {
  const buyer =
    typeof options.buyerEmail === 'string' ? options.buyerEmail.trim() : '';
  const requested = options.requestedTo?.trim() ?? '';

  if (buyer === '' && requested === '') {
    throw new BadRequestException({ error: 'missing_recipient' });
  }
  if (requested !== '' && !EMAIL_RE.test(requested)) {
    throw new BadRequestException({ error: 'invalid_recipient' });
  }
  if (buyer !== '' && !EMAIL_RE.test(buyer)) {
    // Rechnungskontakt invalide → abweisen, kein Fallback auf freies Feld.
    throw new BadRequestException({ error: 'invalid_recipient' });
  }
  if (requested === '') return buyer;
  if (requested.toLowerCase() === buyer.toLowerCase()) return requested;

  if (!options.allowFree) {
    throw new ForbiddenException({ error: 'recipient_not_allowed' });
  }
  return requested;
}
