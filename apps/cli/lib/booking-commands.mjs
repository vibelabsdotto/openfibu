import { connect, request, ApiError, UsageError } from './client.mjs';
import { BOOKING_TAX_FLAGS, copyBookingTax, sameBookingId } from './booking-tax.mjs';

export const CENTS_HELP = `Gebucht wird in ganzen Cent. Einzelpreise von Rechnungspositionen dürfen vier Nachkommastellen haben.
booking cents zeigt schreibfrei alle Entwürfe mit Bruchteilen eines Cents: bisheriger und neuer Betrag, dazu fingerprint. Summen je Bankumsatz und Beleg bleiben gleich.
booking cents apply --expected-fingerprint <hex> stellt genau diese Entwürfe in einem Schritt auf ganze Cent.
booking rounding-difference --period YYYY-MM zeigt Reste unter einem Cent, die schon festgeschrieben sind, je Konto.
booking rounding-difference book --period YYYY-MM --expected-fingerprint <hex> bucht sie als Entwürfe gegen 6300 am letzten Tag dieses offenen Monats, mit gemeinsamem Eigenbeleg. Festgeschriebenes bleibt unverändert.
Hat sich seit der Vorschau etwas geändert, wird nichts geschrieben. Dann neu ansehen.`;

export const BULK_HELP = `Mehrere Bankumsätze gleich kontieren, alles oder nichts.
booking bulk preview --bank-ids <id,id,...> --coa <konto-id> prüft schreibfrei: Zahl, Summe, Netto, Steuer und jeden Umsatz. --coa ist das Konto neben der Bank. Bankkonto, Soll oder Haben und den Betrag (offener Rest) bestimmt der Server je Umsatz. Höchstens 100 Umsätze.
Dazu die Steuerangaben wie bei booking add, wahlweise --document-id für einen gemeinsamen Beleg, --notes, --rationale und --tax-date YYYY-MM-DD (ein Steuerdatum für alle) oder --tax-date booking_date (je Umsatz sein Buchungstag).
booking bulk apply mit denselben Angaben, --expected-fingerprint <hex> aus der Vorschau und --idempotency-key <uuid> legt je Umsatz eine Buchung als Entwurf an. Passt ein Umsatz nicht oder hat sich etwas geändert, wird nichts gebucht.
booking bulk status --idempotency-key <uuid> liest diesen Auftrag (null heißt: nicht gespeichert oder noch unbekannt). Bei unklarem Ausgang nur diesen Befehl lesen, Schlüssel und Angaben behalten.`;

const BULK_FIELDS = ['bank-ids', 'coa', ...BOOKING_TAX_FLAGS, 'document-id', 'notes', 'rationale', 'tax-date'];
const readOnlyPost = { tokenScopes: ['write'], note: 'schreibfreie Vorschau; der API-Guard verlangt für jeden POST Token-Scope write' };
export const BOOKING_ROUTES = {
  'booking cents': { path: '/v1/bookings/whole-cents' },
  'booking cents apply': { method: 'POST', path: '/v1/bookings/whole-cents', fields: ['expected-fingerprint'], required: ['expected-fingerprint'] },
  'booking rounding-difference': { path: '/v1/bookings/rounding-difference', query: ['period'], required: ['period'] },
  'booking rounding-difference book': { method: 'POST', path: '/v1/bookings/rounding-difference', fields: ['period', 'expected-fingerprint'], required: ['period', 'expected-fingerprint'] },
  'booking bulk preview': { method: 'POST', path: '/v1/bookings/kontierung/bulk-preview', fields: BULK_FIELDS, required: ['bank-ids', 'coa'], readOnly: true, permissions: readOnlyPost },
  'booking bulk apply': { method: 'POST', path: '/v1/bookings/kontierung/bulk', fields: [...BULK_FIELDS, 'sphere', 'expected-fingerprint', 'idempotency-key'], required: ['bank-ids', 'coa', 'expected-fingerprint', 'idempotency-key'] },
  'booking bulk status': { path: '/v1/bookings/kontierung/bulk/:key', params: { key: 'idempotency-key' } },
};

const out = (data) => process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
const uuid = (value, flag) => {
  if (!sameBookingId(value, value)) throw new UsageError(`--${flag} erwartet eine UUID`);
  return value;
};

/** The human view of the bulk preview: the sum first, then every transaction. */
function bulkText(data) {
  return [
    `${data.count} Umsätze vom ${data.first_date} bis ${data.last_date}, Summe ${data.total_eur} ${data.currency} (netto ${data.net_eur}, Steuer ${data.tax_eur})`,
    `Konto: ${data.account ? `${data.account.number} ${data.account.name}` : 'fehlt'}${data.document_id ? `, gemeinsamer Beleg ${data.document_id}` : ', ohne gemeinsamen Beleg'}`,
    ...data.items.map((item) => `  ${item.can_save ? '✓' : '✗'} ${item.booking_date} ${item.bank_amount < 0 ? '-' : ''}${item.gross_eur} ${item.currency} ${item.counterparty || item.notes} ${item.bank_id}`),
    ...data.blocking_issues.map((issue) => `Hindernis: ${issue.message} (${issue.bank_ids.length} von ${data.count})`),
    ...data.warning_issues.map((issue) => `Hinweis: ${issue.message} (${issue.bank_ids.length} von ${data.count})`),
    data.can_save ? `Bereit. fingerprint: ${data.fingerprint}` : 'So wird nichts gebucht.',
  ].join('\n');
}

export async function runBooking(command, args, ctx) {
  const spec = BOOKING_ROUTES[command];
  for (const name of spec.required ?? []) if (typeof args[name] !== 'string' || !args[name]) throw new UsageError(`${command} benötigt --${name}`);
  if (args['expected-fingerprint'] !== undefined && !/^[0-9a-f]{64}$/.test(args['expected-fingerprint'])) throw new UsageError('--expected-fingerprint erwartet exakt 64 kleine Hexzeichen aus der Vorschau');
  if (args.period !== undefined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(args.period)) throw new UsageError('--period erwartet YYYY-MM');
  const { url, key } = connect(args.instance);
  if (!command.startsWith('booking bulk ')) {
    const body = spec.method ? { expected_fingerprint: args['expected-fingerprint'], ...(args.period ? { period: args.period } : {}) } : undefined;
    return out(await request(url, { method: spec.method ?? 'GET', path: spec.path, ...(body ? { body } : { query: { period: args.period } }), token: key }));
  }
  const status = (id) => request(url, { path: `/v1/bookings/kontierung/bulk/${encodeURIComponent(id)}`, token: key });
  if (command === 'booking bulk status') return out(await status(uuid(args['idempotency-key'], 'idempotency-key')));
  const bankIds = args['bank-ids'].split(',').map((id) => id.trim());
  if (!bankIds.every((id) => sameBookingId(id, id))) throw new UsageError('--bank-ids erwartet die Kennungen der Bankumsätze, mit Komma getrennt');
  const body = { bank_ids: bankIds, account_id: uuid(args.coa, 'coa') };
  if (args['document-id'] !== undefined) body.document_id = uuid(args['document-id'], 'document-id');
  for (const [flag, field] of [['notes', 'notes'], ['rationale', 'rationale'], ['tax-date', 'tax_date'], ['sphere', 'sphere']]) if (args[flag] !== undefined) body[field] = args[flag];
  copyBookingTax(args, body);
  if (command === 'booking bulk preview') {
    const data = await request(url, { method: 'POST', path: spec.path, body, token: key, timeoutMs: 120_000 });
    if (ctx.json) return out(data);
    process.stdout.write(`${bulkText(data)}\n`);
    return;
  }
  const idempotencyKey = uuid(args['idempotency-key'], 'idempotency-key');
  const recovery = `booking bulk status --idempotency-key ${idempotencyKey} --instance ${url} --json lesen. Angaben und Schlüssel behalten, nicht automatisch erneut schreiben.`;
  try {
    const written = await request(url, { method: 'POST', path: spec.path, body: { ...body, expected_fingerprint: args['expected-fingerprint'], idempotency_key: idempotencyKey }, token: key, timeoutMs: 120_000 });
    const saved = await status(idempotencyKey);
    if (written?.saved !== true || saved?.saved !== true || saved.count !== body.bank_ids.length || JSON.stringify(saved.items) !== JSON.stringify(written.items))
      throw new ApiError('Auftrag bei Rücklesung nicht bestätigt', 409, { error: 'bulk_unconfirmed' });
    out(written);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 0 || error.status >= 500 || ['invalid_response', 'bulk_unconfirmed'].includes(error.body?.error))) error.message += `\n${recovery}`;
    throw error;
  }
}
