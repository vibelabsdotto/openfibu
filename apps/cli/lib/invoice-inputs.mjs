import { UsageError } from './client.mjs';
import { integerFlag, jsonFlag } from './fields.mjs';
import { BOOKING_TAX_READ_FIELDS } from './booking-tax.mjs';

export const INVOICE_REQUIRED_FIELDS_HELP = `Vollständige Rechnungsentwürfe und Vorlagen:
  invoice add --contact-id <uuid> --seller-contact-id <uuid> --issue-date YYYY-MM-DD
      --idempotency-key <uuid> --payment-terms '<JSON-Objekt>' --items '<JSON-Array>'
  invoice update <uuid> --expected-version <draft_version> [Entwurfsfelder]
  invoice add übernimmt automatisch genau einen geprüften eigenen Firmenkontakt, wenn
  --seller-contact-id fehlt. Mehrere eigene Firmen verlangen bewusste Auswahl. Kein
  Verkäufer-Snapshot ersetzt diesen Bezug. Angebote behalten ihren getrennten Vertrag.
  Jede Position benötigt description, quantity, unit, net_price ODER net_price_eur,
  tax_rate und service_period_start/service_period_end als echte YYYY-MM-DD-Tage.
  --item 'Text | Menge | Nettopreis EUR | Steuerprozent | Einheit | Beginn | Ende | Befreiungsgrund'
  ist wiederholbar. Für Text mit | und exakte vierstellige Preise --items JSON verwenden.
  Kein Mengen-/Einheiten-/Steuerdefault. Preis 0 und relative days:0 sind ausdrücklich gültig.
  Steuer 0 benötigt tax_exemption_reason; 7/19 verträgt keine Befreiungsbegründung.
  0.19 ist nicht 19 Prozent. net_price sind sichere ganzzahlige SCALE=4 Minor Units.
  Bei Update aus invoice show --json bleibt net_price maßgeblich; gerundetes net_price_eur,
  Positions-IDs, berechnete Summen und serverseitige Buchungs-/Steuermetadaten werden nicht mitgeschrieben. tax_rate bleibt das bestehende Positionsfeld; null wird niemals 0.
  payment_terms ist eine ausdrückliche Vereinbarung, niemals ein stilles 14-Tage-Default:
    {"kind":"relative","anchor":"issue_date","days":14,"text":"Ohne Abzug"}
    {"kind":"fixed","due_date":"2027-01-15","text":"Vereinbarter Tag"}
    {"kind":"custom","text":"Nach dokumentierter Abnahme"}
  Relative Tage sind ganze Kalendertage 0..3650. Die API berechnet die Fälligkeit, auch
  über Jahreswechsel, und berechnet sie bei geändertem Rechnungsdatum neu. fixed/custom
  bleiben vereinbart. Optionaler due_date bei custom ist ein echter vereinbarter Tag.
  --due-date nur bei tatsächlich bekanntem, widerspruchsfreiem Tag. Kein globales
  --delivery-date erfinden: Einzelperioden sind maßgeblich und beweisen keine Erbringung.
  Stufenmatrix: Vorlage braucht Kundenbezug, vollständige Käuferanschrift, Positionen,
  wiederverwendbare payment_terms und service_period-Regeln, aber keine festen Daten.
  Entwurf braucht zusätzlich geprüften Aussteller, issue_date und reale Einzelperioden.
  Finalisierung prüft Snapshot, Identität, Format/Geschäftsfall und gesetzliche Ausnahmen
  erneut. E-Mail zusätzlich erst beim gesonderten Versand nötig. Fehlende Steuerkennung
  ist im Entwurf möglich, aber keine generelle Freigabe zur Ausstellung.
  Altdaten bleiben lesbar: required_field_issues nennt Reparaturfelder. Updates prüfen
  serverseitig den vollständigen gemergten Zielzustand, keine automatische Reparatur.
  HTTP 422 invoice_required_fields enthält stage und fields mit path/code/message/requirement.
  --json bewahrt diese Feldfehler, Klartext zeigt die Pfade. Veraltete Version oder geänderte
  Idempotenzpayload: HTTP 409. Schlüssel explizit aufbewahren, keine automatische UUID.
  Nach Schreiben invoice show <uuid> --json zurücklesen; bei unklarem Ausgang zuerst lesen.
  Keine automatische Finalisierung, Nummernvergabe, Buchung oder Mail durch Entwurfsanlage.`;

export function invoiceUuid(value, name) {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) throw new UsageError(`--${name} erwartet eine vollständige unveränderte UUID`);
  return value;
}
export function invoiceVersion(value) {
  const version = integerFlag(value, 'expected-version');
  if (version < 1) throw new UsageError('--expected-version muss mindestens 1 sein');
  return version;
}

// Domain validation remains authoritative in the API. Preserve raw field values:
// no date/price inference, no defaults and no lossy conversion of numeric strings.
export function paymentTerms(value) {
  return jsonFlag(value, 'payment-terms', 'object');
}
export function draftFields(args, body, create = false) {
  if (create) for (const name of ['issue-date', 'idempotency-key', 'payment-terms']) {
    if (typeof args[name] !== 'string' || !args[name]) throw new UsageError(`invoice add benötigt --${name}`);
  }
  if (args['seller-contact-id'] !== undefined) body.seller_contact_id = invoiceUuid(args['seller-contact-id'], 'seller-contact-id');
  if (args['payment-terms'] !== undefined) body.payment_terms = paymentTerms(args['payment-terms']);
  if (create) body.idempotency_key = invoiceUuid(args['idempotency-key'], 'idempotency-key');
  else if (args['expected-version'] !== undefined || Object.keys(body).some((k) => k !== 'status')) body.expected_version = invoiceVersion(args['expected-version']);
  return body;
}

const displayFields = new Set(['id', 'invoice_id', 'position', 'net_total', 'tax_total', 'gross_total', 'net_total_eur', 'tax_total_eur', 'gross_total_eur', 'line_net', 'line_net_eur', 'line_tax', 'line_tax_eur', 'line_gross', 'line_gross_eur', ...BOOKING_TAX_READ_FIELDS.filter((field) => field !== 'tax_rate')]);
export function draftItemInput(item, update) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
  return Object.fromEntries(Object.entries(item).filter(([key]) => !displayFields.has(key) && !(update && key === 'net_price_eur' && item.net_price !== undefined)));
}
export function requiredFieldLines(issues) {
  return Array.isArray(issues) ? issues.map((issue) => `  ${issue.path}: ${issue.message} [${issue.code}; ${issue.requirement}]`) : [];
}
export function draftDetails(invoice) {
  return [
    ...(invoice.draft_version !== undefined ? [`  Version: ${invoice.draft_version}`] : []),
    ...(invoice.payment_terms !== undefined ? [`  Zahlungsvereinbarung: ${JSON.stringify(invoice.payment_terms)}`] : []),
    ...(invoice.seller_contact_id ? [`  Ausstellerkontakt: ${invoice.seller_contact_id}`] : []),
    ...(invoice.monthly_service ? ['  Monatsleistung: Zahlungsanforderung, nicht automatisch realisierte GL-Forderung. Details: invoice service-ledger.'] : []),
    ...requiredFieldLines(invoice.required_field_issues),
  ];
}
