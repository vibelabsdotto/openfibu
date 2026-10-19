import { ApiError, connect, request, UsageError } from './client.mjs';

// Mahnen in einem Schritt: derselbe Vertrag wie im Web (Tab „Überfällig“).
// POST /v1/reminders/send legt die Mahnung an und versendet sie; sent_at
// entsteht erst beim Versand. POST /v1/reminders markiert ohne E-Mail.
export const REMINDER_HELP = `Überfällige Rechnungen erinnern oder mahnen (Stufe 1 Zahlungserinnerung, 2 Mahnung, 3 letzte Mahnung).
reminder overdue liest schreibfrei die überfälligen Rechnungen mit offenem Betrag, vorgeschlagener Stufe (suggested_level), Empfänger (buyer_email) und letzter Mahnung. suggested_level null heißt gesperrt (reminder_blocked_reason).
reminder preview --invoice-id <id> --level 1|2|3 [--to <adresse>] [--cc <a,b>] [--bcc <a,b>] zeigt schreibfrei Empfänger, Betreff und Text der E-Mail mit denselben Prüfungen wie der Versand.
reminder send --invoice-id <id> --level 1|2|3 --idempotency-key <uuid> [--to] [--cc] [--bcc] [--resend] legt die Mahnung an und sendet sie in einem Vorgang. Ohne --to geht die E-Mail an die Adresse aus der Rechnung. Bei unklarem Ausgang denselben Befehl mit demselben Schlüssel und denselben Angaben wiederholen: das liest nur den Stand und sendet nicht erneut. Eine Mahnung derselben Stufe, deren Versand fehlgeschlagen ist, wird wiederverwendet. Ist die Stufe schon versendet oder markiert, lehnt die API mit 409 reminder_level_already_sent ab; --resend sendet sie ausdrücklich erneut.
reminder mark --invoice-id <id> --level 1|2|3 --date <YYYY-MM-DD> [--notes <text>] markiert ohne E-Mail als gemahnt (z. B. per Post) mit eigenem Datum (bis heute). Bewusste Nebenaktion, nicht für den normalen Versand.
Nur versendete, überfällige Rechnungen mit offenem Betrag; nie versendete stehen in reminder overdue mit sent false und reminder_blocked_reason invoice_not_sent (erst invoice send). Rechnungen mit offener Steuerergänzung sind gesperrt (pending_tax_completion_required).
Token-Scopes: overdue read; preview, send und mark write (auch die schreibfreie Vorschau ist ein POST). reminder add ist ein Alias für reminder mark.`;

// The API guard requires token scope write for every POST, the write-free preview included.
export const REMINDER_ROUTES = {
  'reminder overdue': { path: '/v1/reminders', readOnly: true, permissions: { tokenScopes: ['read'] } },
  'reminder preview': { method: 'POST', path: '/v1/reminders/preview', readOnly: true, extraFlags: ['invoice-id', 'level', 'to', 'cc', 'bcc'], required: ['invoice-id', 'level'], permissions: { tokenScopes: ['write'], note: 'schreibfreie Vorschau; der API-Guard verlangt für jeden POST Token-Scope write' } },
  'reminder send': { method: 'POST', path: '/v1/reminders/send', extraFlags: ['invoice-id', 'level', 'idempotency-key', 'to', 'cc', 'bcc'], required: ['invoice-id', 'level', 'idempotency-key'], permissions: { tokenScopes: ['write'] } },
  'reminder mark': { method: 'POST', path: '/v1/reminders', extraFlags: ['invoice-id', 'level', 'date', 'notes'], required: ['invoice-id', 'level', 'date'], permissions: { tokenScopes: ['write'] } },
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = (value, flag) => {
  if (typeof value !== 'string' || !UUID_RE.test(value)) throw new UsageError(`--${flag} erwartet eine UUID`);
  return value.toLowerCase();
};
const level = (value) => {
  const parsed = Number(value);
  if (![1, 2, 3].includes(parsed)) throw new UsageError('--level erwartet 1, 2 oder 3');
  return parsed;
};
const list = (value, flag) => {
  if (value === undefined) return [];
  if (typeof value !== 'string') throw new UsageError(`--${flag} erwartet Adressen mit Komma getrennt`);
  return value.split(/[,;\s]+/).map((entry) => entry.trim()).filter(Boolean);
};
const out = (data) => process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);

function recipients(args) {
  if (args.to !== undefined && typeof args.to !== 'string') throw new UsageError('--to erwartet eine Adresse');
  return { ...(args.to ? { to: args.to.trim() } : {}), cc: list(args.cc, 'cc'), bcc: list(args.bcc, 'bcc') };
}

export async function runReminder(command, args) {
  const { url, key } = connect(args.instance);
  if (command === 'reminder overdue') {
    const data = await request(url, { path: '/v1/reminders', query: { due_within_days: '0' }, token: key });
    if (!Array.isArray(data)) throw new ApiError('API lieferte keine Liste überfälliger Rechnungen', undefined, { error: 'invalid_response' });
    out(data.filter((item) => item.overdue === true));
    return;
  }
  const invoiceId = uuid(args['invoice-id'], 'invoice-id');
  const stage = level(args.level);
  if (command === 'reminder preview') {
    out(await request(url, { method: 'POST', path: '/v1/reminders/preview', body: { invoice_id: invoiceId, level: stage, ...recipients(args) }, token: key }));
    return;
  }
  if (command === 'reminder mark') {
    const date = args.date;
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new UsageError('--date erwartet YYYY-MM-DD');
    if (args.notes !== undefined && typeof args.notes !== 'string') throw new UsageError('--notes erwartet Text');
    const saved = await request(url, { method: 'POST', path: '/v1/reminders', body: { invoice_id: invoiceId, level: stage, sent_at: date, notes: args.notes ?? '' }, token: key });
    if (!saved || saved.invoice_id !== invoiceId || saved.level !== stage) throw new ApiError('Markierung nicht bestätigt. reminders --json lesen, nicht erneut markieren.', 409, { error: 'reminder_unconfirmed' });
    out(saved);
    return;
  }
  const idempotencyKey = uuid(args['idempotency-key'], 'idempotency-key');
  if (args.resend !== undefined && ![true, 'true', 'false'].includes(args.resend)) throw new UsageError('--resend erwartet true oder false');
  const resend = args.resend === true || args.resend === 'true';
  const body = { invoice_id: invoiceId, level: stage, idempotency_key: idempotencyKey, ...recipients(args), ...(resend ? { resend: true } : {}) };
  const recovery = `Denselben Befehl mit --idempotency-key ${idempotencyKey} und denselben Angaben wiederholen; das liest nur den Stand.`;
  try {
    const result = await request(url, { method: 'POST', path: '/v1/reminders/send', body, token: key, timeoutMs: 60_000 });
    const reminder = result?.reminder;
    const attempt = Array.isArray(reminder?.send_attempts) ? reminder.send_attempts.find((entry) => entry.idempotency_key === idempotencyKey) : null;
    if (!reminder || reminder.invoice_id !== invoiceId || reminder.level !== stage || !attempt)
      throw new ApiError(`Versand nicht bestätigt. ${recovery}`, 409, { error: 'reminder_unconfirmed' });
    out({ delivery_status: attempt.status, reminder });
  } catch (error) {
    if (!(error instanceof UsageError) && !error.message.includes(recovery)) error.message += `\n${recovery}`;
    throw error;
  }
}
