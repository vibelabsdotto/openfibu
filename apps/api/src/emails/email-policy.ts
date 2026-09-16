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

/**
 * Obergrenze für Kopie-Adressen (cc+bcc zusammen) pro Rechnungsversand.
 * Einzige Quelle für DTO-Grenze, Versandprüfung und Dokumentation.
 */
export const INVOICE_COPY_LIMIT = 10;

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

/**
 * Kopie-Adressen (cc/bcc) für den Rechnungsversand.
 *
 * Kontrakt:
 * - Ohne Angabe → leere Arrays; der Versand verhält sich exakt wie bisher.
 * - Jede Adresse wird gegen EMAIL_RE geprüft → 400 `invalid_recipient`.
 * - cc+bcc zusammen maximal `limit` Adressen → 400 `copy_limit_exceeded`.
 * - Keine Adresse darf dem Hauptempfänger oder einer anderen Kopie
 *   entsprechen (Case-insensitiv) → 400 `duplicate_recipient`.
 * - Eine Kopie, die nicht dem Rechnungskontakt entspricht, ist ein freier
 *   Empfänger: ohne `allowFree` → 403 `recipient_not_allowed`, gleiche
 *   Policy wie `to`. Entspricht sie dem Rechnungskontakt, ist sie erlaubt.
 */
export function resolveCopies(options: {
  cc?: unknown;
  bcc?: unknown;
  buyerEmail: unknown;
  to: string;
  allowFree: boolean;
  limit: number;
}): { cc: string[]; bcc: string[] } {
  const buyer =
    typeof options.buyerEmail === 'string'
      ? options.buyerEmail.trim().toLowerCase()
      : '';
  const seen = new Set<string>([options.to.trim().toLowerCase()]);
  const out = { cc: [] as string[], bcc: [] as string[] };
  const take = (raw: unknown, bucket: 'cc' | 'bcc') => {
    if (typeof raw !== 'string' || !EMAIL_RE.test(raw.trim()))
      throw new BadRequestException({ error: 'invalid_recipient' });
    const value = raw.trim();
    const lower = value.toLowerCase();
    if (seen.has(lower))
      throw new BadRequestException({ error: 'duplicate_recipient' });
    if (lower !== buyer && !options.allowFree)
      throw new ForbiddenException({ error: 'recipient_not_allowed' });
    seen.add(lower);
    out[bucket].push(value);
  };
  const list = (value: unknown): unknown[] => {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value))
      throw new BadRequestException({ error: 'invalid_recipient' });
    return value;
  };
  const ccList = list(options.cc);
  const bccList = list(options.bcc);
  if (ccList.length + bccList.length > options.limit)
    throw new BadRequestException({ error: 'copy_limit_exceeded' });
  for (const entry of ccList) take(entry, 'cc');
  for (const entry of bccList) take(entry, 'bcc');
  return out;
}
