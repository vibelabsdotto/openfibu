import { ApiError, connect, request, UsageError } from './client.mjs';
import { booleanFlag } from './fields.mjs';

// Sammel-Steuerergänzung: derselbe Vertrag wie im Web (/v1/tax-supplements/*).
// Der Server führt je Rechnung die bestehenden Schritte Entwurf, Prüfung und
// Ausstellen bzw. Versand aus; aus einem Batch-Schlüssel leitet er je Rechnung
// und Schritt feste Schlüssel ab.
export const TAX_SUPPLEMENT_BATCH_HELP = `Steuerergänzung für mehrere Rechnungen (§ 31 Abs. 5 UStDV), ein Beleg je Rechnung.
invoice tax-supplement open liest schreibfrei alle ausgestellten Rechnungen ohne Steuernummer, deren Ergänzung fehlt oder noch nicht versendet ist (state needs_supplement, draft_open, needs_transmission, transmission_unknown), dazu profile.tax_number und profile.vat_id aus dem Firmenprofil.
invoice tax-supplement batch finalize --invoice-ids <id,id> --kind tax_number|vat_id --value <nummer> --reason <grund> --number-assignment-confirmed true --idempotency-key <uuid> erstellt je Rechnung Entwurf, prüft und stellt aus. Die Bestätigung gilt für alle genannten Rechnungen. Vorhandene Ergänzungen bleiben unverändert (already_done); ein offener Entwurf wird nur mit genau denselben Angaben fortgesetzt.
invoice tax-supplement batch send --invoice-ids <id,id> --idempotency-key <uuid> sendet je Rechnung Rechnung und Ergänzung an die E-Mail-Adresse aus der Rechnung. Laufende oder unklare Versuche werden nur gelesen (unclear), nie erneut gesendet.
Ergebnis je Rechnung: outcome ok, already_done, error oder unclear mit Fehlercode. Bei unclear oder Abbruch denselben Befehl mit demselben Schlüssel und denselben Angaben wiederholen: es entsteht kein zweiter Beleg. Höchstens 50 Rechnungen je Aufruf.
batch finalize und batch send: nur Inhaber, Token-Scopes write und admin. open: Token-Scope read.`;

const ownerWriteAdmin = { role: 'owner', tokenScopes: ['write', 'admin'] };
export const TAX_SUPPLEMENT_BATCH_ROUTES = {
  'invoice tax-supplement open': { path: '/v1/tax-supplements/open', readOnly: true, permissions: { tokenScopes: ['read'] } },
  'invoice tax-supplement batch finalize': { method: 'POST', path: '/v1/tax-supplements/batch/finalize', extraFlags: ['invoice-ids', 'kind', 'value', 'reason', 'number-assignment-confirmed', 'idempotency-key'], required: ['invoice-ids', 'kind', 'value', 'reason', 'number-assignment-confirmed', 'idempotency-key'], permissions: ownerWriteAdmin },
  'invoice tax-supplement batch send': { method: 'POST', path: '/v1/tax-supplements/batch/send', extraFlags: ['invoice-ids', 'idempotency-key'], required: ['invoice-ids', 'idempotency-key'], permissions: ownerWriteAdmin },
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OUTCOMES = new Set(['ok', 'already_done', 'error', 'unclear']);
const uuid = (value, flag) => {
  if (typeof value !== 'string' || !UUID_RE.test(value)) throw new UsageError(`--${flag} erwartet eine UUID`);
  return value.toLowerCase();
};
const text = (args, flag) => {
  const value = args[flag];
  if (typeof value !== 'string' || !value.trim()) throw new UsageError(`--${flag} fehlt`);
  return value;
};

export async function runTaxSupplementBatch(command, args) {
  if (command === 'invoice tax-supplement open') {
    const { url, key } = connect(args.instance);
    const data = await request(url, { path: '/v1/tax-supplements/open', token: key });
    if (!data || !Array.isArray(data.items) || typeof data.profile !== 'object') throw new ApiError('API lieferte keine Liste offener Steuerergänzungen', undefined, { error: 'invalid_response' });
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
    return;
  }
  const idempotencyKey = uuid(args['idempotency-key'], 'idempotency-key');
  const ids = String(args['invoice-ids'] ?? '').split(',').map((id) => id.trim()).filter(Boolean).map((id) => uuid(id, 'invoice-ids'));
  if (!ids.length || ids.length > 50 || new Set(ids).size !== ids.length) throw new UsageError('--invoice-ids erwartet 1 bis 50 verschiedene Rechnungs-IDs, mit Komma getrennt');
  const body = { idempotency_key: idempotencyKey, invoice_ids: ids };
  if (command === 'invoice tax-supplement batch finalize') {
    const kind = text(args, 'kind');
    if (!['tax_number', 'vat_id'].includes(kind)) throw new UsageError('--kind erwartet tax_number oder vat_id');
    const confirmed = args['number-assignment-confirmed'] === true ? true : booleanFlag(args['number-assignment-confirmed'], 'number-assignment-confirmed');
    if (confirmed !== true) throw new UsageError('--number-assignment-confirmed true ist nötig: die Nummer muss tatsächlich erteilt sein');
    Object.assign(body, { kind, value: text(args, 'value'), reason: text(args, 'reason'), number_assignment_confirmed: true });
  }
  const { url, key } = connect(args.instance);
  const path = command === 'invoice tax-supplement batch finalize' ? '/v1/tax-supplements/batch/finalize' : '/v1/tax-supplements/batch/send';
  const recovery = `Denselben Befehl mit --idempotency-key ${idempotencyKey} und unveränderten Angaben wiederholen oder invoice tax-supplement open --json lesen. Kein neuer Schlüssel bei unklarem Ausgang.`;
  try {
    const data = await request(url, { method: 'POST', path, body, token: key, timeoutMs: 300_000 });
    const valid = data && data.idempotency_key === idempotencyKey && Array.isArray(data.results) && data.results.length === ids.length &&
      data.results.every((entry, index) => entry && entry.invoice_id === ids[index] && OUTCOMES.has(entry.outcome));
    if (!valid) throw new ApiError('API lieferte kein eindeutiges Ergebnis je Rechnung; Ausgang unklar', undefined, { error: 'invalid_response' });
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
    if (data.results.some((entry) => entry.outcome === 'unclear')) process.stderr.write(`${recovery}\n`);
  } catch (error) {
    if (!(error instanceof UsageError) && !error.message.includes(recovery)) error.message += `\n${recovery}`;
    throw error;
  }
}
