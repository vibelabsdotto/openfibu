import { ApiError, connect, request, UsageError } from './client.mjs';
import { booleanFlag, integerFlag, jsonFlag } from './fields.mjs';
import { dateFlag } from './financial-commands.mjs';
import { isDeepStrictEqual } from 'node:util';
import { paymentTerms } from './invoice-inputs.mjs';
import { BOOKING_TAX_READ_FIELDS } from './booking-tax.mjs';
import { removeWorkflowRecord, WORKFLOW_REMOVAL_HELP } from './workflow-removal.mjs';

export const INVOICE_TEMPLATE_HELP = `Rechnungsvorlagen ohne automatische Serie:
  invoice-templates | invoice-template list [--search <text> --contact-id <uuid> --page 1 --limit 25 --archived true]
  invoice-template show|get <uuid>
  invoice-template rm <uuid>
  invoice-template add --name <name> --idempotency-key <uuid> --contact-id <uuid>
      --payment-terms '<JSON-Objekt>' --items '<JSON-Array>' [--notes <text>]
      **Text** in --notes steht im PDF fett und rot.
  invoice-template add --name <name> --idempotency-key <uuid>
      --from-invoice-json '<Ausgabe von invoice show --json>'
      --template-periods '[{"kind":"month","offset":-1},{"kind":"month","offset":0}]'
      [--payment-terms '<bewusst gewählte wiederverwendbare Vereinbarung>']
  invoice-template update <uuid> --expected-version <version> [Vorlagenfelder]
  invoice-template create-draft <uuid> --expected-version <version> --idempotency-key <uuid>
      --month YYYY-MM --seller-contact-id <uuid> --issue-date YYYY-MM-DD
      [--payment-terms '<JSON-Objekt>' --service-periods '<JSON-Array>']
      [--delivery-date YYYY-MM-DD --due-date YYYY-MM-DD]
  invoice-template drafts|list-drafts <uuid> [--page 1 --limit 25]
  Kunde samt vollständiger Anschrift und mindestens eine vollständige Position sind Pflicht.
  Positionen benötigen description, quantity, unit, net_price oder net_price_eur, tax_rate
  und service_period: {"kind":"month","offset":0} oder {"kind":"explicit"}.
  Negative Positionspreise sind nicht zulässig. Preis 0 ist gültig. Steuer 0 benötigt
  tax_exemption_reason, bei 7/19 ist diese Begründung widersprüchlich; 0.19 ist nicht 19%.
  Relative payment_terms: {"kind":"relative","anchor":"issue_date","days":14}.
  Alternativ {"kind":"custom","text":"Nach dokumentierter Abnahme"}. Kein fester
  Fälligkeitstag in Vorlagen, kein stilles 14-Tage-Default, days:0 ist gültig.
  [MONAT JAHR] ersetzt die API passend zur tatsächlichen Einzelperiode. month und
  offset -120..120 ausdrücklich wählen, keine automatische Datumsableitung aus Text.
  Bei explicit verlangt create-draft --service-periods mit genau einem Eintrag je Position:
  [{"service_period_start":"2026-08-24","service_period_end":"2026-08-31"}].
  Optionale overrides gelten für alle Positionen in Reihenfolge. Ohne Overrides löst die
  API Monatsregeln am gewählten Monat auf, auch über Jahreswechsel. Kein Leistungsabschluss
  durch geplantes Datum. Globales due_date/delivery_date nicht erfinden.
  Verkäufer bewusst aus eigenen Firmenkontakten wählen: contacts --type own --json.
  Keine Verkäuferdaten, festen Termine, Rechnungsnummern oder Buchungen in der Vorlage.
  --from-invoice-json übernimmt Kundenbezug, buyer_snapshot, notes, payment_terms und
  vollständige Positionsdaten. Bei konkreten Quellzeiträumen ist --template-periods Pflicht,
  sonst keine stille Umdeutung. Feste Zahlungsbedingungen mit --payment-terms ersetzen.
  Nicht mit einzelnen Kopierfeldern kombinieren, außer --payment-terms als bewusster Override.
  quantity/tax_rate und EUR-Preise als Dezimalstrings. net_price ist ein sicherer ganzzahliger
  SCALE=4 Minor-Wert. Beim Kopieren/Update hat net_price Vorrang vor gerundetem net_price_eur;
  direkte Neuanlage bewahrt beide expliziten Preise für die Konfliktprüfung der API.
  Positions-IDs, berechnete Summen und serverseitige Buchungs-/Steuermetadaten werden nicht kopiert. tax_rate bleibt das bestehende Positionsfeld; null wird niemals 0. Für Buchungssteuerfälle booking tax-cases lesen.
  Die API validiert den vollständigen Zielzustand, auch bei partiellen Änderungen.
  Altdaten bleiben mit required_field_issues lesbar, keine automatische Reparatur.
  HTTP 422 invoice_required_fields bewahrt stage und fields mit konkreten Reparaturpfaden.
  Nach erfolgreichem Schreiben führt die CLI einen GET der konkreten Vorlage/Rechnung aus.
  Erst bestätigte Rücklesung erscheint auf stdout. Bei unklarem Ausgang list/show bzw. drafts
  lesen, Schlüssel und Payload unverändert aufbewahren, nicht blind erneut schreiben.
  Identischer Key und Payload liefern das ursprüngliche Objekt, abweichende Payload 409.
  update nutzt Versionsvergleich; vor neuen Änderungen show lesen. Keine automatische
  Wiederholung, Finalisierung, Nummernvergabe, Buchung oder Mail. Entwurf separat prüfen.
${WORKFLOW_REMOVAL_HELP}`;

const fields = ['name', 'contact-id', 'buyer-snapshot', 'notes', 'items', 'payment-terms'];
export const INVOICE_TEMPLATE_ROUTES = {
  'invoice-templates': { path: '/v1/invoice-templates', query: ['page', 'limit', 'search', 'contact-id', 'archived'] },
  'invoice-template show': { path: '/v1/invoice-templates/:id' },
  'invoice-template rm': { method: 'DELETE', path: '/v1/invoice-templates/:id' },
  'invoice-template add': { method: 'POST', path: '/v1/invoice-templates', fields: [...fields, 'idempotency-key', 'from-invoice-json', 'template-periods'], required: ['name', 'idempotency-key'] },
  'invoice-template update': { method: 'PUT', path: '/v1/invoice-templates/:id', fields: [...fields, 'expected-version'], required: ['expected-version'], integers: ['expected-version'] },
  'invoice-template create-draft': { method: 'POST', path: '/v1/invoice-templates/:id/drafts', fields: ['idempotency-key', 'expected-version', 'month', 'seller-contact-id', 'issue-date', 'delivery-date', 'due-date', 'service-periods', 'payment-terms'], required: ['idempotency-key', 'expected-version', 'month', 'seller-contact-id', 'issue-date'], integers: ['expected-version'] },
  'invoice-template drafts': { path: '/v1/invoice-templates/:id/drafts', query: ['page', 'limit', 'archived'] },
};
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function uuid(value, name) {
  if (typeof value !== 'string' || !uuidPattern.test(value)) throw new UsageError(`--${name} erwartet eine vollständige UUID, unverändert mit Bindestrichen`);
  return value;
}
function sameUuid(a, b) {
  // Compare valid UUID identity only; never change the user's outgoing value.
  return a === b || (typeof a === 'string' && typeof b === 'string' && uuidPattern.test(a) && uuidPattern.test(b) && a.toLowerCase() === b.toLowerCase());
}
function snapshot(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.values(value).some((v) => typeof v !== 'string')) throw new UsageError('--buyer-snapshot erwartet ein JSON-Objekt mit String-Werten');
  return value;
}
function normalizeItems(value, preferMinor) {
  if (!Array.isArray(value) || value.length > 200) throw new UsageError('--items erwartet ein Array mit höchstens 200 Positionen');
  return value.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.description !== 'string' || !item.description.trim()) throw new UsageError('--items benötigt description pro Position');
    const accepted = ['article_id', 'description', 'quantity', 'unit', 'tax_rate', 'net_price', 'net_price_eur', 'service_period', 'tax_exemption_reason', 'id', 'invoice_id', 'position', 'net_total', 'tax_total', 'gross_total', 'line_net', 'line_net_eur', 'line_tax', 'line_tax_eur', 'line_gross', 'line_gross_eur', ...BOOKING_TAX_READ_FIELDS];
    const unknown = Object.keys(item).filter((field) => !accepted.includes(field));
    if (unknown.length) throw new UsageError(`--items enthält unbekannte Felder: ${unknown.join(', ')}`);
    const result = {};
    for (const field of ['article_id', 'description', 'quantity', 'unit', 'tax_rate', 'service_period', 'tax_exemption_reason']) if (item[field] !== undefined) result[field] = item[field];
    if (item.net_price !== undefined) {
      if (!Number.isSafeInteger(item.net_price)) throw new UsageError('--items.net_price erwartet sichere ganzzahlige SCALE=4 Minor Units');
      if (item.net_price < 0) throw new UsageError('--items.net_price darf nicht negativ sein');
      result.net_price = item.net_price;
    }
    if (item.net_price_eur !== undefined && !(preferMinor && item.net_price !== undefined)) {
      // The API receives the original decimal string, never a float conversion.
      if (euroMinor(item.net_price_eur) < 0) throw new UsageError('--items.net_price_eur darf nicht negativ sein');
      result.net_price_eur = item.net_price_eur;
    }
    return result;
  });
}
function euroMinor(value) {
  if (typeof value !== 'string' || value.trim() !== value) throw new UsageError('--items.net_price_eur erwartet einen EUR-Dezimalstring');
  let decimal = value;
  if (decimal.includes(',') && decimal.includes('.')) {
    if (!/^[+-]?\d{1,3}(?:\.\d{3})+,\d{1,4}$/.test(decimal)) throw new UsageError('--items.net_price_eur enthält ungültige Trennzeichen');
    decimal = decimal.replaceAll('.', '').replace(',', '.');
  } else decimal = decimal.replace(',', '.');
  if (!/^[+-]?\d+(?:\.\d{1,4})?$/.test(decimal)) throw new UsageError('--items.net_price_eur erwartet höchstens vier Nachkommastellen');
  const [whole, fraction = ''] = decimal.replace(/^[+-]/, '').split('.');
  const minor = (BigInt(whole) * 10000n + BigInt(fraction.padEnd(4, '0'))) * (decimal.startsWith('-') ? -1n : 1n);
  if (minor > BigInt(Number.MAX_SAFE_INTEGER) || minor < BigInt(Number.MIN_SAFE_INTEGER)) throw new UsageError('--items.net_price_eur überschreitet sichere Minor Units');
  return Number(minor);
}
function sameDecimal(a, b, field) {
  if (a === null || b === null || a === undefined || b === undefined) return a === b;
  const canonical = (value) => String(value).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  // Normalize only the expected value, not the outgoing payload or readback.
  // The API stores dot quantities and percentage tax rates. Use exact strings,
  // never Number/parseFloat: rounded financial mismatches must still fail.
  const expected = canonical(field === 'quantity' ? String(b).replace(',', '.') : b);
  // Percentage inputs are explicit: never interpret 0.19 as 19 percent.
  return canonical(a) === expected;
}
function contentMatches(row, body) {
  for (const field of ['name', 'notes']) if (Object.hasOwn(body, field) && row[field] !== body[field]) return false;
  if (Object.hasOwn(body, 'contact_id') && !sameUuid(row.contact_id, body.contact_id)) return false;
  if (body.payment_terms && !isDeepStrictEqual(row.payment_terms, body.payment_terms)) return false;
  if (body.buyer_snapshot && (!row.buyer_snapshot || Object.keys(row.buyer_snapshot).length !== Object.keys(body.buyer_snapshot).length || Object.entries(body.buyer_snapshot).some(([key, value]) => row.buyer_snapshot[key] !== value))) return false;
  if (body.items) {
    if (!Array.isArray(row.items) || row.items.length !== body.items.length) return false;
    for (const [index, item] of body.items.entries()) {
      const actual = row.items[index];
      if (!actual) return false;
      for (const field of ['description', 'article_id', 'unit', 'tax_exemption_reason']) if (Object.hasOwn(item, field) && actual[field] !== item[field]) return false;
      if (item.service_period && !isDeepStrictEqual(actual.service_period, item.service_period)) return false;
      for (const field of ['quantity', 'tax_rate']) if (Object.hasOwn(item, field) && !sameDecimal(actual[field], item[field], field)) return false;
      const minor = item.net_price ?? (item.net_price_eur !== undefined ? euroMinor(item.net_price_eur) : undefined);
      if (minor !== undefined && actual.net_price !== minor) return false;
    }
  }
  return true;
}
function payload(command, args, spec) {
  for (const field of spec.required ?? []) if (typeof args[field] !== 'string' || !args[field]) throw new UsageError(`${command} benötigt --${field}`);
  const body = {};
  if (args['idempotency-key'] !== undefined) body.idempotency_key = uuid(args['idempotency-key'], 'idempotency-key');
  if (args['expected-version'] !== undefined) {
    body.expected_version = integerFlag(args['expected-version'], 'expected-version');
    if (body.expected_version < 1) throw new UsageError('--expected-version muss mindestens 1 sein');
  }
  if (command === 'invoice-template create-draft') {
    if (!/^[1-9]\d{3}-(?:0[1-9]|1[0-2])$/.test(args.month)) throw new UsageError('--month erwartet YYYY-MM');
    body.month = args.month;
    body.seller_contact_id = uuid(args['seller-contact-id'], 'seller-contact-id');
    for (const field of ['issue-date', 'delivery-date', 'due-date']) if (args[field] !== undefined) body[field.replaceAll('-', '_')] = dateFlag(args[field], field);
    if (args['payment-terms'] !== undefined) body.payment_terms = paymentTerms(args['payment-terms']);
    if (args['service-periods'] !== undefined) body.service_periods = jsonFlag(args['service-periods'], 'service-periods');
    return body;
  }
  let source = {};
  if (args['from-invoice-json'] !== undefined) {
    if (fields.slice(1).filter((f) => f !== 'payment-terms').some((f) => args[f] !== undefined)) throw new UsageError('--from-invoice-json nicht mit einzelnen Kopierfeldern kombinieren');
    source = jsonFlag(args['from-invoice-json'], 'from-invoice-json', 'object');
    if (source.invoice && typeof source.invoice === 'object') source = source.invoice;
    if (args['template-periods'] !== undefined) {
      const periods = jsonFlag(args['template-periods'], 'template-periods');
      if (!Array.isArray(source.items) || periods.length !== source.items.length) throw new UsageError('--template-periods benötigt genau eine bewusst gewählte Regel pro Quellposition');
      source = { ...source, items: source.items.map(({ service_period_start: _start, service_period_end: _end, ...item }, index) => ({ ...item, service_period: periods[index] })) };
    } else if (Array.isArray(source.items) && source.items.some((item) => item.service_period_start !== undefined || item.service_period_end !== undefined)) {
      throw new UsageError('--from-invoice-json mit konkreten Zeiträumen verlangt --template-periods, keine automatische Monatsregel');
    }
  } else if (args['template-periods'] !== undefined) throw new UsageError('--template-periods nur zusammen mit --from-invoice-json verwenden');
  for (const field of fields) {
    const wire = field.replaceAll('-', '_');
    let value = args[field] ?? (field === 'name' ? undefined : source[wire]);
    if (value === undefined) continue;
    if (field === 'contact-id') value = value === null || value === 'null' ? null : uuid(value, field);
    if (field === 'buyer-snapshot') value = snapshot(args[field] !== undefined ? jsonFlag(value, field, 'object') : value);
    if (field === 'items') value = normalizeItems(args[field] !== undefined ? jsonFlag(value, field) : value, command === 'invoice-template update' || args['from-invoice-json'] !== undefined);
    if (field === 'payment-terms') value = args[field] !== undefined ? paymentTerms(value) : value;
    if (field === 'name' && (typeof value !== 'string' || !value.trim())) throw new UsageError('--name erwartet nichtleeren Text');
    if (field === 'notes' && typeof value !== 'string') throw new UsageError('--notes erwartet Text');
    body[wire] = value;
  }
  if (command === 'invoice-template update' && !fields.some((f) => Object.hasOwn(body, f.replaceAll('-', '_')))) throw new UsageError('invoice-template update benötigt mindestens ein zu änderndes Feld');
  return body;
}

export async function runInvoiceTemplate(command, args) {
  const spec = INVOICE_TEMPLATE_ROUTES[command];
  const id = spec.path.includes(':id') ? uuid(args.id, 'id') : undefined;
  const target = spec.path.replace(':id', id);
  if (spec.method === 'DELETE') {
    const { url, key } = connect(args.instance);
    const removed = await removeWorkflowRecord(url, { path: target, id, token: key });
    process.stdout.write(`${JSON.stringify(removed, null, 2)}\n`);
    return;
  }
  const body = spec.method ? payload(command, args, spec) : undefined;
  const query = {};
  for (const field of spec.query ?? []) if (args[field] !== undefined) {
    let value = args[field];
    if (['page', 'limit'].includes(field)) {
      value = integerFlag(value, field);
      if (value < 1 || (field === 'limit' && value > 100)) throw new UsageError(`--${field} außerhalb des gültigen Bereichs`);
    }
    if (field === 'contact-id') value = uuid(value, field);
    if (field === 'archived') value = booleanFlag(value === true ? 'true' : value, field);
    query[field.replaceAll('-', '_')] = value;
  }
  const { url, key } = connect(args.instance);
  const readHelp = command === 'invoice-template add' ? 'invoice-templates --json; Erstellungsschlüssel suchen, dann invoice-template show <uuid> --json' : `invoice-template ${command === 'invoice-template create-draft' ? 'drafts' : 'show'} ${id} --json`;
  let data;
  try {
    data = await request(url, { method: spec.method ?? 'GET', path: target, query, ...(body ? { body } : {}), token: key });
  } catch (error) {
    if (spec.method && error instanceof ApiError && (error.status === 0 || error.status >= 500 || error.body?.error === 'invalid_response')) error.message += `\nSchreibausgang unklar. Zuerst ${readHelp}. Schlüssel und Payload unverändert behalten; nicht blind wiederholen.`;
    throw error;
  }
  if (spec.method) {
    const isDraft = command === 'invoice-template create-draft';
    const resultId = data?.id;
    if (typeof resultId !== 'string' || !uuidPattern.test(resultId) || (command === 'invoice-template update' && !sameUuid(resultId, id))) throw new UsageError(`Verifikation fehlgeschlagen: Schreibantwort ohne gültige Ziel-ID. Zuerst ${readHelp}; nicht erneut schreiben.`);
    const readTarget = isDraft ? `/v1/invoices/${resultId}` : `/v1/invoice-templates/${resultId}`;
    let saved;
    try { saved = await request(url, { path: readTarget, token: key }); }
    catch (error) {
      error.message += `\nRücklesung nach Schreiben fehlgeschlagen. Zuerst ${isDraft ? `invoice show ${resultId}` : `invoice-template show ${resultId}`} --json; nicht erneut schreiben.`;
      throw error;
    }
    const identityMatches = sameUuid(saved?.id, resultId) && (!body.idempotency_key || sameUuid(saved?.idempotency_key, body.idempotency_key));
    const verified = isDraft
      ? sameUuid(saved?.source_template_id, id) && sameUuid(saved?.seller_contact_id, body.seller_contact_id) && saved?.template_month === body.month && ['issue_date', 'delivery_date', 'due_date'].filter((f) => Object.hasOwn(body, f)).every((f) => saved?.[f] === body[f]) && (!body.payment_terms || isDeepStrictEqual(saved.payment_terms, body.payment_terms)) && (!body.service_periods || (Array.isArray(saved.items) && saved.items.length === body.service_periods.length && body.service_periods.every((period, index) => ['service_period_start', 'service_period_end'].every((field) => saved.items[index][field] === period[field]))))
      : contentMatches(saved ?? {}, body) && (command !== 'invoice-template update' || saved?.version === body.expected_version + 1);
    if (!identityMatches || !verified) throw new UsageError(`Verifikation fehlgeschlagen: Rücklesung passt nicht zum Schreibauftrag. Zuerst ${readHelp}; nicht erneut schreiben.`);
    data = saved;
  }
  // Preserve raw API shape, including pagination, exact prices and recovery keys.
  process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
}
