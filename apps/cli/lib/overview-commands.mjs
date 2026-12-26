import { ApiError, connect, download, request, UsageError } from './client.mjs';
import { jsonFlag } from './fields.mjs';
import { draftFields, invoiceUuid } from './invoice-inputs.mjs';
import { invoiceItems } from './commands.mjs';

// Lesende Übersichten und schreibfreie PDF-Vorschauen, derselbe Vertrag wie im Web.
// Vorschauen sind POST-Anfragen: Der API-Guard verlangt dafür Token-Scope write,
// obwohl nichts gespeichert wird.
export const OVERVIEW_HELP = `period overview liest die Monatsübersicht (GET /v1/periods/overview): je Monat offen oder gesperrt, Anzahl Entwürfe und festgeschriebener Buchungen, Buchungsvolumen, Sperrnotiz und Sperr-/Entsperrverlauf. vat_return sagt je Monat, ob die Umsatzsteuer-Voranmeldung übermittelt ist und was noch fehlt: open_step lock_months (übermittelt, Monat offen) oder record_submission (gesperrt, Übermittlung nicht erfasst), hint in Worten. Gruppiert nach Buchungsdatum; den genauen Sperrumfang (auch Steuerdatum) liefert period preview. Nur Inhaber, Token-Scopes read und admin.
dashboard worklist liest den Arbeitsvorrat der Übersicht (GET /v1/dashboard/worklist): offene und teilweise zugeordnete Umsätze, abgelaufene offene Monate mit Entwürfen, fällige UStVA-Zeiträume ohne erfasste Übermittlung, Einrichtungsschritte. Token-Scope read.
Beide Befehle schreiben nichts.`;

export const PREVIEW_HELP = `invoice preview und quote preview erzeugen das Entwurfs-PDF, ohne etwas zu speichern (POST /v1/invoices/preview bzw. /v1/quotes/preview). --out ist Pflicht.
Mit --draft-id <uuid> gelten die gespeicherten Werte dieses eigenen Entwurfs für alle nicht angegebenen Felder, wie beim Update. Ohne --draft-id --contact-id und Positionen angeben.
Positionen wie bei add: --item 'Text | Menge | Nettopreis | Steuer' oder --items JSON (items[].name als Positionstitel, items[].discount {"kind":"percent"|"amount","value":"10"}). Gesamtrabatt, Betreff, Einleitung und Schlusstext über --document-settings (discount, subject, header_text, footer_text). Angebote nehmen aus document_settings nur diese vier Schlüssel an.
Die Vorschau ist kein ZUGFeRD- oder XRechnung-Original und keine Ausstellung. Fehlende Pflichtangaben meldet die API als 422 invoice_required_fields.
Schreibfrei, aber POST: Token-Scope write nötig (API-Guard).`;

const writeFreePost = { tokenScopes: ['write'], note: 'schreibfreie Vorschau; der API-Guard verlangt für jeden POST Token-Scope write' };
const previewFields = {
  quote: ['draft-id', 'contact-id', 'item', 'items', 'valid-until', 'notes', 'document-settings'],
  invoice: ['draft-id', 'contact-id', 'seller-contact-id', 'item', 'items', 'issue-date', 'due-date', 'delivery-date', 'service-period-start', 'service-period-end', 'buyer-reference', 'notes', 'payment-terms', 'document-settings'],
};

export const OVERVIEW_ROUTES = {
  'period overview': { path: '/v1/periods/overview', permissions: { role: 'owner', tokenScopes: ['read', 'admin'] } },
  'dashboard worklist': { path: '/v1/dashboard/worklist', permissions: { tokenScopes: ['read'] } },
  'quote preview': { method: 'POST', path: '/v1/quotes/preview', readOnly: true, download: true, extraFlags: previewFields.quote, permissions: writeFreePost },
  'invoice preview': { method: 'POST', path: '/v1/invoices/preview', readOnly: true, download: true, extraFlags: previewFields.invoice, permissions: writeFreePost },
};

function previewBody(command, args) {
  const quote = command === 'quote preview';
  const body = {};
  if (args['draft-id'] !== undefined) body.invoice_id = invoiceUuid(args['draft-id'], 'draft-id');
  if (args['contact-id'] !== undefined) body.contact_id = invoiceUuid(args['contact-id'], 'contact-id');
  if (!body.invoice_id && !body.contact_id) throw new UsageError(`${command} benötigt --draft-id oder --contact-id mit Positionen`);
  if (args.item !== undefined || args.items !== undefined) body.items = invoiceItems(args, false);
  else if (!body.invoice_id) throw new UsageError(`${command} ohne --draft-id benötigt --item oder --items`);
  const copy = quote ? [['valid-until', 'valid_until'], ['notes', 'notes']] : [['issue-date', 'issue_date'], ['due-date', 'due_date'], ['buyer-reference', 'buyer_reference'], ['notes', 'notes']];
  for (const [flag, field] of copy) if (args[flag] !== undefined) body[field] = args[flag];
  if (quote) {
    if (args['document-settings'] !== undefined) body.document_settings = jsonFlag(args['document-settings'], 'document-settings', 'object');
  } else {
    // Same raw field handling as invoice update, without version or idempotency fields.
    const draft = draftFields({ ...args, 'expected-version': '1' }, {});
    delete draft.expected_version;
    Object.assign(body, draft);
  }
  return body;
}

export async function runOverview(command, args, ctx) {
  const spec = OVERVIEW_ROUTES[command];
  if (spec.download) {
    if (typeof args.out !== 'string' || !args.out) throw new UsageError(`${command} benötigt --out <datei>`);
    const body = previewBody(command, args);
    const { url, key } = connect(args.instance);
    const result = await download(url, { method: 'POST', path: spec.path, body, token: key, out: args.out });
    process.stdout.write(ctx.json ? `${JSON.stringify(result, null, 2)}\n` : `✓ Vorschau gespeichert, nichts geschrieben: ${result.out} (${result.bytes} Bytes)\n`);
    return;
  }
  const { url, key } = connect(args.instance);
  const data = await request(url, { path: spec.path, token: key });
  if (command === 'period overview' && !Array.isArray(data)) throw new ApiError('API lieferte keine Monatsübersicht', undefined, { error: 'invalid_response' });
  process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
}
