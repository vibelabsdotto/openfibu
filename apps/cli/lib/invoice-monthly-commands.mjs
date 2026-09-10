import { ApiError, connect, request, UsageError } from './client.mjs';
import { jsonFlag } from './fields.mjs';
import { invoiceUuid } from './invoice-inputs.mjs';
import { dateFlag, positiveEuroFlag } from './financial-commands.mjs';

export const MONTHLY_SERVICE_HELP = `Belegte monatliche Leistungen, bewusst gewählter eigener PDF-Weg:
  invoice finalize <uuid> --format pdf --business-case domestic-standard
      --recipient-consent true --monthly-services '<JSON-Objekt>'
  monthly_services enthält genau:
    {"idempotency_key":"<uuid>","domestic_monthly_service_confirmed":true,
     "separately_agreed_periods_confirmed":true,
     "evidence":{"document_id":"<uuid>","reason":"Geprüfte Vereinbarung"},
     "completed_items":[{"item_id":"<uuid>","idempotency_key":"<eigene-uuid>",
       "evidence":{"document_id":"<uuid>","reason":"Tatsächlich abgeschlossen"}}]}
  completed_items ist optional. Nur tatsächlich belegte Abschlüsse bestätigen; deren
  Datum kommt aus dem gespeicherten service_period_end, nicht aus Clientdaten oder Zeitablauf.
  evidence verweist auf saubere eigene archivierte Originalbelege. Bytes lädt ausschließlich
  der Server. Keine content_base64-, Actor-, Tenant- oder frei schreibbaren Journalfelder.
  Nur Inland DE/DE, EUR, 19%, Soll, SKR04 und gesondert vereinbarte Monatsentgelte.
  Laufende und abgeschlossene Positionen dürfen zusammenstehen, mit vollen vereinbarten Preisen.
  Kein erfundenes globales Leistungsdatum, keine Aufteilung oder automatische Vollendung.
  Kombination mit --pending-tax gesperrt. Kleinbetrag ohne Steuerkennung bleibt im geprüften
  §33-Fall möglich. Sonstige Format-, Identitäts-, Datums- und Periodengates bleiben bestehen.
  invoice service-ledger <uuid> --json
      liest unverändert {contract,state,events}; ohne Registrierung Fehler, kein leeres Scheinkonto.
  invoice service-event add <uuid> --idempotency-key <uuid> --command '<JSON>'
      --evidence '{"document_id":"<uuid>","reason":"Geprüfter Originalbeleg"}'
      [--source-bank-id <uuid>]
  command ist exakt eine der folgenden Formen, gross in sicheren ganzzahligen SCALE=4 Minor Units:
    {"type":"complete","item_id":"<uuid>","date":"2026-09-30","completed_confirmed":true}
    {"type":"cancel","item_id":"<uuid>","date":"2026-09-15","nonperformance_confirmed":true}
    {"type":"receipt","date":"2026-09-10","allocations":[{"item_id":"<uuid>","gross":357000}]}
    {"type":"refund","item_id":"<uuid>","source_event_id":"<ursprungs-receipt-event-uuid>",
     "date":"2026-09-20","gross":357000}
  complete verlangt das echte Periodenende; cancel nur eine ganz unerbrachte, unrealisierte
  Position. cancel erzeugt ggf. eine Bruttorückzahlungspflicht, keine tatsächliche Rückzahlung.
  receipt/refund verlangen --source-bank-id der echten EUR-Bankbewegung und deren Bankdatum.
  source_event_id ist nicht invoice_payments.id. Bankimport und Zahlung nicht doppelt buchen.
  Alternativ monatlichen Eingang über die bestehende Zahlungsroute erfassen:
    invoice payment add <uuid> --paid-at YYYY-MM-DD --source-bank-id <uuid>
        --idempotency-key <uuid> --evidence '<JSON>' --allocations '<JSON-Array>'
        [--amount <eur>]
  Keine automatische Allokation. Summe muss der ganzen Bankbewegung entsprechen; optionaler
  Betrag muss ebenfalls exakt passen. Kein zweiter Legacy-Writer, keine Steuer-/Erlösdoppelbuchung.
  Alle Monatsmutationen verlangen Owner und beide Token-Scopes write UND admin; read für
  Anmeldung/Rücklesung. Keine Überzahlung, Istversteuerung, Mischsteuer, Teilpreiskorrektur,
  Generalstorno oder Legacy-Refunds für Monatsrechnungen. Originale und historische Zahlungen
  bleiben unverändert. Nicht unterstützte Fälle sind Produktgrenzen, keine generellen Rechtsverbote.
  Nach Finalisierung invoice show und service-ledger lesen, nach Ereignis/Zahlung service-ledger.
  Identischer Schlüssel und Payload sind idempotent, Änderungen 409. Keine automatischen Retries.
  Bei unklarem Schreibausgang zuerst lesen, Schlüssel/Payload behalten. Versand separat per send.`;

export const MONTHLY_SERVICE_ROUTES = {
  'invoice service-ledger': { path: '/v1/invoices/:id/service-ledger', permissions: { tokenScopes: ['read'] } },
  'invoice service-event add': { method: 'POST', path: '/v1/invoices/:id/service-events', fields: ['idempotency-key', 'command', 'evidence', 'source-bank-id'], required: ['idempotency-key', 'command', 'evidence'], permissions: { role: 'owner', tokenScopes: ['write', 'admin'] } },
};
export const MONTHLY_PAYMENT_FLAGS = ['idempotency-key', 'source-bank-id', 'evidence', 'allocations'];
function shape(value, keys, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new UsageError(`${name} erwartet ein JSON-Objekt`);
  const unknown = Object.keys(value).filter((key) => !keys.includes(key));
  if (unknown.length) throw new UsageError(`${name} enthält unerlaubte Felder: ${unknown.join(', ')}`);
}
function proof(value, name) {
  shape(value, ['document_id', 'reason'], name);
  invoiceUuid(value.document_id, `${name}.document_id`);
  if (typeof value.reason !== 'string' || !value.reason.trim()) throw new UsageError(`${name}.reason benötigt die tatsächliche Begründung`);
  return value;
}
function gross(value) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new UsageError('gross erwartet positive sichere ganzzahlige SCALE=4 Minor Units, keine EUR-Strings');
}
function allocations(value) {
  if (!Array.isArray(value) || !value.length) throw new UsageError('--allocations benötigt ausdrückliche Positionszuordnungen');
  for (const item of value) { shape(item, ['item_id', 'gross'], 'allocations'); invoiceUuid(item.item_id, 'allocations.item_id'); gross(item.gross); }
  return value;
}
export function monthlyFinalizeBody(args) {
  if (args['monthly-services'] === undefined) return undefined;
  if (args['pending-tax'] !== undefined) throw new UsageError('Monatsleistungen und --pending-tax sind nicht kombinierbar');
  if ((args.format ?? args['invoice-format']) !== 'pdf') throw new UsageError('--monthly-services verlangt ausdrücklich --format pdf');
  invoiceUuid(args.id ?? args._positional?.[0], 'id');
  const value = jsonFlag(args['monthly-services'], 'monthly-services', 'object');
  shape(value, ['idempotency_key', 'domestic_monthly_service_confirmed', 'separately_agreed_periods_confirmed', 'evidence', 'completed_items'], 'monthly_services');
  invoiceUuid(value.idempotency_key, 'monthly_services.idempotency_key');
  for (const field of ['domestic_monthly_service_confirmed', 'separately_agreed_periods_confirmed']) if (value[field] !== true) throw new UsageError(`monthly_services.${field} muss ausdrücklich true sein`);
  proof(value.evidence, 'monthly_services.evidence');
  if (value.completed_items !== undefined) {
    if (!Array.isArray(value.completed_items)) throw new UsageError('monthly_services.completed_items benötigt ein Array');
    for (const item of value.completed_items) {
      shape(item, ['item_id', 'idempotency_key', 'evidence'], 'completed_items');
      invoiceUuid(item.item_id, 'completed_items.item_id'); invoiceUuid(item.idempotency_key, 'completed_items.idempotency_key'); proof(item.evidence, 'completed_items.evidence');
    }
  }
  return value;
}
export function monthlyEventBody(args) {
  const body = { idempotency_key: invoiceUuid(args['idempotency-key'], 'idempotency-key'), command: jsonFlag(args.command, 'command', 'object'), evidence: proof(jsonFlag(args.evidence, 'evidence', 'object'), 'evidence') };
  const command = body.command;
  const fields = { complete: ['item_id', 'completed_confirmed'], cancel: ['item_id', 'nonperformance_confirmed'], receipt: ['allocations'], refund: ['item_id', 'source_event_id', 'gross'] };
  if (!Object.hasOwn(fields, command.type)) throw new UsageError('--command.type erwartet complete, cancel, receipt oder refund');
  shape(command, ['type', 'date', ...fields[command.type]], 'command');
  dateFlag(command.date, 'command.date');
  if (command.type !== 'receipt') invoiceUuid(command.item_id, 'command.item_id');
  for (const field of ['completed_confirmed', 'nonperformance_confirmed']) if (fields[command.type].includes(field) && command[field] !== true) throw new UsageError(`command.${field} muss ausdrücklich true sein`);
  if (command.type === 'receipt') allocations(command.allocations);
  if (command.type === 'refund') { invoiceUuid(command.source_event_id, 'command.source_event_id'); gross(command.gross); }
  if (['receipt', 'refund'].includes(command.type)) body.source_bank_id = invoiceUuid(args['source-bank-id'], 'source-bank-id');
  else if (args['source-bank-id'] !== undefined) throw new UsageError('--source-bank-id nur bei receipt/refund verwenden');
  return body;
}
export function monthlyPaymentBody(args) {
  if (!MONTHLY_PAYMENT_FLAGS.some((field) => args[field] !== undefined)) return undefined;
  invoiceUuid(args.id ?? args._positional?.[0], 'id');
  for (const field of ['booking-id', 'bank-account-id']) if (args[field] !== undefined) throw new UsageError(`Monatszahlung verwendet --source-bank-id, nicht --${field}`);
  const body = { idempotency_key: invoiceUuid(args['idempotency-key'], 'idempotency-key'), source_bank_id: invoiceUuid(args['source-bank-id'], 'source-bank-id'), evidence: proof(jsonFlag(args.evidence, 'evidence', 'object'), 'evidence'), allocations: allocations(jsonFlag(args.allocations, 'allocations')), paid_at: dateFlag(args['paid-at'], 'paid-at') };
  if (args.amount !== undefined) body.amount_eur = positiveEuroFlag(args.amount, 'amount', 128);
  return body;
}
export async function runMonthlyService(command, args) {
  const spec = MONTHLY_SERVICE_ROUTES[command];
  const id = invoiceUuid(args.id, 'id');
  const body = spec.method ? monthlyEventBody(args) : undefined;
  const { url, key } = connect(args.instance);
  let data;
  try { data = await request(url, { method: spec.method ?? 'GET', path: spec.path.replace(':id', id), ...(body ? { body } : {}), token: key }); }
  catch (error) {
    if (body && error instanceof ApiError && (error.status === 0 || error.status >= 500)) error.message += `\nSchreibausgang unklar. invoice service-ledger ${id} --json auf derselben Instanz lesen. Schlüssel und Payload behalten, nicht blind wiederholen.`;
    throw error;
  }
  process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
}
