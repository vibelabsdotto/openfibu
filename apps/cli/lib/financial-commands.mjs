import { connect, request, UsageError } from './client.mjs';
import { booleanFlag, integerFlag, jsonFlag } from './fields.mjs';

export const CLOSING_HELP = `vibe-accounting closing: Vorbereitung, kein fertiger HGB-Abschluss
  closings | closing list [--year YYYY --page 1 --limit 25]
  closing show|get <id>
  closing add|package --year YYYY --reason <grund> [--replaces-id <uuid>]
      [--decisions '[{"kind":"opening","document_id":"<uuid>","note":"Prüfung","amount":10000}]']
  Entscheidungen: fiscal_basis, opening, carryforward, result, reserve, notes,
      tax_reconciliation, reconciliations. amount sind sichere ganzzahlige
      SCALE=4 Minor Units, keine EUR-Strings. Fehlende Entscheidungen bleiben Blocker.
  closing event add <id> --type approved_preparation|rejected
      --document-id <uuid> --reference <referenz> --note <notiz>
  closing original <id> --document-id <uuid> --out <datei>
  Originalbytes werden vor dem Speichern gegen X-Content-SHA256 geprüft.
  Lesen braucht read, Schreiben Eigentümerrolle und write/admin.
  Keine Journalbuchung, Periodensperre, ELSTER-Übermittlung oder rechtliche Freigabe.
  closecalc | closing calculate --year YYYY: getrennte Berichtsabfragen,
      nicht atomar, keine Paketfreigabe. Für den eingefrorenen Stand closing add nutzen.`;

export const CAPTURE_POLICY_ACCESS = 'Erfassungsrichtlinien schreiben erfordert die aktuelle Owner-Rolle im Zielmandanten und beide Token-Scopes write und admin. read ist zusätzlich für Anmeldung und Rücklesung nötig. Als Owner mit Web-Session unter /settings/tokens der zugehörigen Web-Instanz ausdrücklich read, write und admin samt Laufzeit wählen. Den neuen Token privat speichern und mit vibe-accounting auth login --token-file <private-datei> --instance <ziel-url> anmelden. Bestehende Tokens werden nicht hochgestuft.';
export const CAPTURE_POLICY_HELP = `${CAPTURE_POLICY_ACCESS}\nInterne Fristen, keine gesetzlichen Standardfristen. Leere Barkassenliste ausdrücklich mit --cash-coa-ids '[]' angeben. Jede Anlage erzeugt eine neue historische Richtlinie, keine Rückdatierung. Danach mit booking capture-policy --json und booking controls --json auf derselben Instanz zurücklesen. Historische Erfassungslücken und fehlende Originalnachweise bleiben sichtbar. Bei unklarem Transportausgang zuerst lesen, nicht blind erneut anlegen.`;

export const INVOICE_PDF_HELP = `PDF-Finalisierung ausdrücklich wählen:
  invoice finalize <invoice-id> --invoice-format pdf
      --business-case domestic-standard --recipient-consent true
  Ohne Formatoption bleibt der bisherige POST ohne Body für XRechnung erhalten.
  --invoice-format xrechnung sendet nur format:xrechnung. Die beiden Bestätigungen
  sind nur bei pdf zulässig und dort Pflicht. Kein globales --format, keine Quotes.
  Nur gewöhnliche inländische, abgeschlossene Leistungen in EUR mit 7 % oder 19 %.
  Aussteller und Käufer in DE; Geschäftsfall und Zustimmung des Empfängers ausdrücklich
  bestätigen. Anschrift oder Steuersatz allein belegen den Geschäftsfall nicht.
  Keine §§ 3c, 6a, 13b UStG, grenzüberschreitenden Umsätze, steuerfreien Fälle,
  Kleinunternehmer, Anzahlungen, Gutschriften, B2G oder sonstigen Sonderfälle.
  Positive Summe bis einschließlich 250 EUR brutto: beide Nummern dürfen fehlen,
  PDF auch nach 2026 möglich. Käufer, Leistungsdatum und übrige Pflichtdaten bleiben nötig.
  Ab 250,01 EUR fehlt ohne Steuernummer oder USt-IdNr. eine Pflichtangabe:
  missing_seller_tax_id, kein Umgehen durch PDF, Platzhalter oder künstliche Aufteilung.
  Nichtleere Nummern müssen auch bei Kleinbeträgen das unterstützte Format erfüllen.
  Über 250 EUR: Leistungs- und Rechnungsdatum nur 01.01.2025 bis 31.12.2026,
  tatsächliche Ausstellung/Übermittlung spätestens 31.12.2026. Keine automatische
  Verlängerung 2027 aufgrund höchstens 800.000 EUR Vorjahresumsatz.
  Danach archivierte Downloads weiter möglich, neuer Standard-PDF-Versand gesperrt.
  Ein Download ist kein Übermittlungsnachweis. PDF archiviert kein unvollständiges XML;
  invoice xml liefert invoice_format_not_supported. PDF-Korrektur/Storno nicht unterstützt.
  Nach Finalisierung mit invoice show <invoice-id> --json zurücklesen.`;

export const TAX_SUPPLEMENT_HELP = `Separate Steuernummer-Ergänzung:
  invoice tax-supplement list <invoice-id>
  invoice tax-supplement show|get <invoice-id> --supplement-id <uuid>
  invoice tax-supplement add <invoice-id> --kind tax_number|vat_id --value <nummer>
      --reason <grund> --number-assignment-confirmed true --idempotency-key <uuid>
  invoice tax-supplement pdf <invoice-id> --supplement-id <uuid> --out <datei>
  invoice tax-supplement send <invoice-id> --supplement-id <uuid>
      --idempotency-key <uuid> [--to <email>]
  Original unverändert mit invoice pdf <invoice-id> --out <datei> herunterladen.
  Ergänzungs-PDF wird vor privater Speicherung gegen X-Content-SHA256 geprüft.
  Nur nachgewiesene, freigegebene PDF-Originale. XRechnung, hybride/strukturierte und
  unbekannte Originalformate sind nicht unterstützt; keine korrigierte XRechnung.
  Genau eine Ergänzung pro Original, nur eine fehlende tatsächlich erteilte Nummer
  desselben Ausstellers. Keine Ersetzung einer vorhandenen Angabe, keine Änderung
  von Originalbytes, Snapshots, Nummernkreis, Journal, Leistung, Entgelt, Steuer oder Zahlungen.
  Bei vorhandener Alternativnummer oder Kleinbetrag ist die Ergänzung freiwillig,
  nicht die Nachholung einer zuvor fehlenden Pflichtangabe. Entwürfe stattdessen bearbeiten.
  --value unverändert: tax_number mit 2–3/3/4–5 Ziffern oder 13 Ziffern;
  vat_id mit DE plus neun Ziffern. Keine private 11-stellige Steuer-ID oder Platzhalter.
  Keine Normalisierung, keine amtliche Gültigkeits- oder Zuordnungsprüfung.
  --number-assignment-confirmed true bestätigt ausdrücklich die tatsächliche Erteilung
  an denselben Rechnungsaussteller. --reason 10 bis 2000 Zeichen, nicht nur Leerraum.
  Schreiben und Versand nur Owner mit beiden Token-Scopes write und admin.
  read ist für Anmeldung und Rücklesung erforderlich. Keine automatische Mail bei add.
  Erst invoice tax-supplement list <invoice-id> --json lesen; nach add und send mit
  invoice tax-supplement show <invoice-id> --supplement-id <uuid> --json zurücklesen.
  Die CLI gibt die vollständige API-Antwort aus, führt diese GETs aber nicht automatisch aus.
  list liefert das vollständige Array, leer als []; diese Liste ist nicht paginiert.
  Bei verlorenem Response zuerst list/show lesen. Erstellungsschlüssel und Payload stabil
  wiederverwenden: identisch liefert vorhandenen Beleg, abweichend idempotency_conflict;
  zweiter Erstellungsschlüssel nach vorhandener Ergänzung liefert tax_supplement_exists.
  Versand nur ausdrücklich mit send, Original und Ergänzung als unveränderte PDF-Anhänge.
  Empfängerpolicy und gemeinsames Tageslimit gelten. Kein geänderter Original-Zahlungsstatus.
  Derselbe Versand-Schlüssel sendet nicht erneut. sending oder unknown blockieren auch
  neue Schlüssel; Timeout/Abbruch ist unklar, kein bedenkenlos wiederholbarer Fehler.
  Nach bestätigter Ablehnung ist ein bewusster neuer Versuch möglich. Nach smtp_accepted
  ist Neuversand gesperrt. Provider-Annahme ist nicht zugestellt. Zustände bleiben
  not_sent|sending|smtp_accepted|failed|unknown mit send_attempts unverändert sichtbar.
  Keine automatische Übermittlung, Rückdatierung, Vorsteuerzusage oder UStVA-Korrektur.`;

// Frozen producers: closings/contract.md, invoices/refund-contract.md,
// assets/disposal-contract.md. No client accounting or authority inference.
const createClosing = { method: 'POST', path: '/v1/closings', fields: ['year', 'reason', 'replaces-id', 'decisions'], required: ['year', 'reason'], integers: ['year'], contract: 'closing-create' };
const listClosings = { path: '/v1/closings', query: ['page', 'limit', 'year'], contract: 'closing-list' };
const getClosing = { path: '/v1/closings/:id', contract: 'closing-read' };
const calculateClosing = { path: '', query: ['year'], required: ['year'], contract: 'closing-calculate' };
export const FINANCIAL_ROUTES = {
  'invoice tax-supplement list': { path: '/v1/invoices/:id/tax-supplements', contract: 'tax-supplement-read', permissions: { tokenScopes: ['read'] } },
  'invoice tax-supplement show': { path: '/v1/invoices/:id/tax-supplements/:supplementId', params: { supplementId: 'supplement-id' }, contract: 'tax-supplement-read', permissions: { tokenScopes: ['read'] } },
  'invoice tax-supplement add': { method: 'POST', path: '/v1/invoices/:id/tax-supplements', fields: ['kind', 'value', 'reason', 'number-assignment-confirmed', 'idempotency-key'], required: ['kind', 'value', 'reason', 'number-assignment-confirmed', 'idempotency-key'], booleans: ['number-assignment-confirmed'], contract: 'tax-supplement-create', permissions: { role: 'owner', tokenScopes: ['write', 'admin'] } },
  'invoice tax-supplement pdf': { path: '/v1/invoices/:id/tax-supplements/:supplementId/pdf', params: { supplementId: 'supplement-id' }, download: true, verifySha256: true, contract: 'tax-supplement-read', permissions: { tokenScopes: ['read'] } },
  'invoice tax-supplement send': { method: 'POST', path: '/v1/invoices/:id/tax-supplements/:supplementId/send', params: { supplementId: 'supplement-id' }, fields: ['idempotency-key', 'to'], required: ['idempotency-key'], contract: 'tax-supplement-send', permissions: { role: 'owner', tokenScopes: ['write', 'admin'] } },
  'booking evidence list': { path: '/v1/bookings/:id/evidence', contract: 'booking-evidence-read' },
  'booking controls': { path: '/v1/bookings/controls', query: ['from', 'to'], contract: 'booking-controls' },
  'booking capture-policy': { path: '/v1/bookings/capture-policy' },
  'booking capture-policy add': { method: 'POST', path: '/v1/bookings/capture-policy', fields: ['general-capture-days', 'draft-post-days', 'cash-coa-ids', 'timezone', 'reason'], required: ['general-capture-days', 'draft-post-days', 'cash-coa-ids', 'timezone', 'reason'], integers: ['general-capture-days', 'draft-post-days'], contract: 'capture-policy' },
  'booking evidence add': { method: 'POST', path: '/v1/bookings/:id/evidence', fields: ['kind', 'document-id', 'reason', 'no-input-vat'], required: ['kind', 'document-id'], booleans: ['no-input-vat'], contract: 'booking-evidence' },
  closings: listClosings,
  'closing list': listClosings,
  'closing show': getClosing,
  'closing get': getClosing,
  'closing add': createClosing,
  'closing package': createClosing,
  'closing event add': { method: 'POST', path: '/v1/closings/:id/events', fields: ['type', 'document-id', 'reference', 'note'], required: ['type', 'document-id', 'reference', 'note'], contract: 'closing-event' },
  'closing original': { path: '/v1/closings/:id/documents/:documentId', params: { documentId: 'document-id' }, download: true, verifySha256: true, contract: 'closing-original' },
  closecalc: calculateClosing,
  'closing calculate': calculateClosing,
  'invoice correction add': { method: 'POST', path: '/v1/invoices/:id/correction', fields: ['issue-date', 'legal-ground', 'reason', 'document-id', 'vat-pending-account-id'], required: ['issue-date', 'legal-ground', 'reason', 'document-id', 'vat-pending-account-id'], contract: 'correction' },
  'invoice refunds': { path: '/v1/invoices/:id/refunds', contract: 'refund-read' },
  'invoice refund add': { method: 'POST', path: '/v1/invoices/:id/refunds', fields: ['source-payment-id', 'kind', 'correction-id', 'amount', 'refunded-at', 'bank-account-id', 'document-id', 'reference', 'reason', 'idempotency-key', 'booking-id'], required: ['source-payment-id', 'kind', 'amount', 'refunded-at', 'bank-account-id', 'document-id', 'reference', 'reason', 'idempotency-key'], map: { amount: 'amount_eur' }, contract: 'refund' },
  'asset dispose': { method: 'POST', path: '/v1/assets/:id/disposal', fields: ['disposed-at', 'kind', 'reason', 'document-id', 'residual-coa-id', 'sale-invoice-id', 'sale-revenue-booking-id'], required: ['disposed-at', 'kind', 'reason', 'document-id', 'residual-coa-id'], contract: 'disposal' },
};

function text(value, name, max = 2000) {
  if (typeof value !== 'string' || !/\S/.test(value) || value.length > max) throw new UsageError(`--${name} erwartet nichtleeren Text mit höchstens ${max} Zeichen`);
  return value; // validation is not permission to trim or normalize evidence
}
function uuid(value, name) {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) throw new UsageError(`--${name} erwartet eine vollständige UUID, unverändert mit Bindestrichen`);
  return value;
}
function choice(value, name, choices) {
  if (!choices.includes(value)) throw new UsageError(`--${name} erwartet ${choices.join(' oder ')}; andere Fälle sind nicht unterstützt`);
}
function year(value) {
  const number = integerFlag(value, 'year');
  if (!/^\d{4}$/.test(value) || number < 1900 || number > 9998) throw new UsageError('--year erwartet ein Kalenderjahr von 1900 bis 9998');
  return number;
}
export function dateFlag(value, name) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) throw new UsageError(`--${name} erwartet einen tatsächlichen Tag als YYYY-MM-DD`);
  const date = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new UsageError(`--${name} enthält keinen gültigen Kalendertag`);
  return value;
}
export function positiveEuroFlag(value, name = 'amount', max = 32) {
  if (typeof value !== 'string' || value.length > max || value.trim() !== value) throw new UsageError(`--${name} erwartet einen positiven EUR-Dezimalstring`);
  let decimal = value;
  if (decimal.includes(',') && decimal.includes('.')) {
    if (!/^\+?\d{1,3}(?:\.\d{3})+,\d+$/.test(decimal)) throw new UsageError(`--${name} enthält ungültige Dezimal-/Tausendertrennzeichen`);
    decimal = decimal.replaceAll('.', '').replace(',', '.');
  } else decimal = decimal.replace(',', '.');
  if (!/^\+?(\d+(\.\d*)?|\.\d+)$/.test(decimal)) throw new UsageError(`--${name} erwartet einen positiven EUR-Dezimalstring, keine Exponentialschreibweise`);
  const [whole, fraction = ''] = decimal.replace(/^\+/, '').split('.');
  const factor = 10n ** BigInt(fraction.length);
  const scaled = (BigInt(whole || '0') * factor + BigInt(fraction || '0')) * 10000n;
  const minor = scaled / factor + (scaled % factor * 2n >= factor ? 1n : 0n);
  if (minor <= 0n || minor > BigInt(Number.MAX_SAFE_INTEGER)) throw new UsageError(`--${name} muss nach SCALE=4-Rundung positiv und sicher darstellbar sein`);
  return value; // never serialize a floating-point conversion
}
const decisionKinds = ['fiscal_basis', 'opening', 'carryforward', 'result', 'reserve', 'notes', 'tax_reconciliation', 'reconciliations'];
function decisions(value) {
  const items = value === undefined ? [] : jsonFlag(value, 'decisions');
  if (items.length > 8) throw new UsageError('--decisions erlaubt höchstens acht Entscheidungen');
  const kinds = new Set();
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).some((k) => !['kind', 'document_id', 'note', 'amount'].includes(k))) throw new UsageError('--decisions erwartet nur kind, document_id, note, amount');
    choice(item.kind, 'decisions.kind', decisionKinds);
    if (kinds.has(item.kind)) throw new UsageError('--decisions enthält eine doppelte Art');
    kinds.add(item.kind);
    uuid(item.document_id, 'decisions.document_id');
    text(item.note, 'decisions.note');
    if (Object.hasOwn(item, 'amount') && !Number.isSafeInteger(item.amount)) throw new UsageError('--decisions.amount erwartet sichere ganzzahlige SCALE=4 Minor Units, keine EUR-Strings');
  }
  return items;
}

export function invoiceFinalizeBody(args) {
  const format = args['invoice-format'];
  if (format !== undefined) choice(format, 'invoice-format', ['xrechnung', 'pdf']);
  if (format !== 'pdf') {
    if (args['business-case'] !== undefined || args['recipient-consent'] !== undefined) throw new UsageError('--business-case und --recipient-consent sind nur mit --invoice-format pdf zulässig');
    return format === undefined ? undefined : { format };
  }
  choice(args['business-case'], 'business-case', ['domestic-standard']);
  if (booleanFlag(args['recipient-consent'], 'recipient-consent') !== true) throw new UsageError('PDF verlangt die ausdrückliche Zustimmung mit --recipient-consent true');
  return { format, business_case: args['business-case'], recipient_consent: true };
}

export function validateFinancial(spec, args, body) {
  if (!spec.contract) return;
  if (spec.path.includes(':id')) uuid(args.id ?? args._positional[0], 'id');
  for (const name of ['document-id', 'replaces-id', 'source-payment-id', 'correction-id', 'bank-account-id', 'vat-pending-account-id', 'idempotency-key', 'booking-id', 'residual-coa-id', 'sale-invoice-id', 'sale-revenue-booking-id']) if (args[name] !== undefined) uuid(args[name], name);
  if (args.year !== undefined) year(args.year);
  for (const name of ['reason', 'note']) if (args[name] !== undefined) text(args[name], name, ['capture-policy', 'booking-evidence'].includes(spec.contract) ? 4000 : 2000);
  if (spec.contract.startsWith('tax-supplement-')) {
    if (spec.params?.supplementId) uuid(args['supplement-id'], 'supplement-id');
    if (spec.contract === 'tax-supplement-create') {
      choice(args.kind, 'kind', ['tax_number', 'vat_id']);
      const value = args.value;
      const syntax = args.kind === 'tax_number' ? /^(?:[0-9]{2,3}\/[0-9]{3}\/[0-9]{4,5}|[0-9]{13})$/ : /^DE[0-9]{9}$/;
      if (typeof value !== 'string' || value.trim() !== value || !syntax.test(value)) throw new UsageError('--value erwartet eine unveränderte Steuernummer mit 2–3/3/4–5 Ziffern oder 13 Ziffern, bei vat_id DE plus neun Ziffern. Keine private Steuer-ID oder Platzhalter; keine amtliche Gültigkeits- oder Zuordnungsprüfung.');
      if (args.reason.length < 10) throw new UsageError('--reason erwartet mindestens 10 und höchstens 2000 Zeichen, nicht nur Leerraum');
      if (body.number_assignment_confirmed !== true) throw new UsageError('--number-assignment-confirmed true muss die tatsächliche Erteilung an denselben Rechnungsaussteller bestätigen');
    }
    if (spec.contract === 'tax-supplement-send' && args.to !== undefined && (typeof args.to !== 'string' || args.to.trim() !== args.to || args.to.length > 254 || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(args.to))) throw new UsageError('--to erwartet genau eine unveränderte E-Mail-Adresse ohne Leerraum');
  }
  if (spec.contract === 'booking-controls') {
    for (const name of ['from', 'to']) if (args[name] !== undefined) dateFlag(args[name], name);
    if (args.from && args.to && args.from > args.to) throw new UsageError('--from darf nicht nach --to liegen');
  }
  if (spec.contract === 'capture-policy') {
    if (body.general_capture_days < 0 || body.general_capture_days > 366 || body.draft_post_days < 1 || body.draft_post_days > 366) throw new UsageError('Erfassungsfrist erwartet 0..366 Tage; Festschreibungsfrist 1..366 Tage');
    body.cash_coa_ids = jsonFlag(args['cash-coa-ids'], 'cash-coa-ids');
    if (body.cash_coa_ids.length > 100 || new Set(body.cash_coa_ids).size !== body.cash_coa_ids.length) throw new UsageError('--cash-coa-ids erwartet höchstens 100 eindeutige UUIDs');
    for (const id of body.cash_coa_ids) uuid(id, 'cash-coa-ids');
    text(args.timezone, 'timezone', 100);
    try { new Intl.DateTimeFormat('en', { timeZone: args.timezone }); } catch { throw new UsageError('--timezone erwartet eine IANA-Zeitzone'); }
    if (args.reason.length < 10) throw new UsageError('--reason erwartet mindestens 10 Zeichen');
  }
  if (spec.contract === 'booking-evidence') {
    choice(args.kind, 'kind', ['original', 'internal_exception', 'capture_review']);
    if (args.kind !== 'original') text(args.reason, 'reason', 4000);
    if (args.kind === 'internal_exception' && body.no_input_vat !== true) throw new UsageError('Interne Ausnahme verlangt --no-input-vat true und ein geprüftes Original');
  }
  if (args.reference !== undefined) text(args.reference, 'reference', spec.contract === 'closing-event' ? 200 : 256);
  if (spec.contract === 'closing-create') body.decisions = decisions(args.decisions);
  if (spec.contract === 'closing-event') choice(args.type, 'type', ['approved_preparation', 'rejected']);
  if (spec.contract === 'closing-original') uuid(args['document-id'], 'document-id');
  if (spec.contract === 'correction') {
    dateFlag(args['issue-date'], 'issue-date');
    choice(args['legal-ground'], 'legal-ground', ['agreed_repayment']);
  }
  if (spec.contract === 'refund') {
    dateFlag(args['refunded-at'], 'refunded-at');
    positiveEuroFlag(args.amount);
    choice(args.kind, 'kind', ['consideration', 'overpayment']);
    if (args.kind === 'consideration') uuid(args['correction-id'], 'correction-id');
    else if (args['correction-id'] !== undefined) throw new UsageError('Überzahlungsrückzahlung darf keine --correction-id enthalten');
  }
  if (spec.contract === 'disposal') {
    dateFlag(args['disposed-at'], 'disposed-at');
    choice(args.kind, 'kind', ['scrapping', 'invoiced-sale']);
    if (args.kind === 'invoiced-sale') {
      uuid(args['sale-invoice-id'], 'sale-invoice-id');
      uuid(args['sale-revenue-booking-id'], 'sale-revenue-booking-id');
    } else if (args['sale-invoice-id'] !== undefined || args['sale-revenue-booking-id'] !== undefined) throw new UsageError('Verschrottung darf keine Verkaufsrechnung oder Erlösbuchung enthalten');
  }
}

export async function runCloseCalculators(args) {
  const y = year(args.year);
  const { url, key } = connect(args.instance);
  // There is no preview endpoint in the frozen closing contract. These are actual
  // separate reads, NOT the transactionally captured /closings package snapshot.
  const queries = [
    ['opening_trial_balance', 'trial-balance', { 'as-of': `${y - 1}-12-31` }],
    ['trial_balance', 'trial-balance', { 'as-of': `${y}-12-31` }],
    ['balance_sheet', 'balance-sheet', { 'as-of': `${y}-12-31` }],
    ['income_statement', 'income-statement', { from: `${y}-01-01`, to: `${y}-12-31` }],
    ['reserve', 'statutory-reserve', { year: String(y) }],
    ['asset_register', 'asset-register', { year: String(y) }],
  ];
  const reports = {};
  for (const [name, endpoint, query] of queries) reports[name] = await request(url, { path: `/v1/reports/${endpoint}`, query, token: key });
  process.stdout.write(`${JSON.stringify({ artifact_type: 'annual-close-calculator-collection', year: y, atomic_snapshot: false, completed_hgb: false, submission_ready: false, reports }, null, 2)}\n`);
}
