import fs from 'node:fs';
import { connect, download, request, UsageError } from './client.mjs';

// Gemeinnützige Organisationen, Mitglieder, WEG und öffentliche Einrichtungen.
// Alle Regeln und Rechnungen liegen auf dem Server; hier nur Transport.
export const NONPROFIT_HELP = `Rechtsform-Funktionen. Verfügbar je nach Unternehmensprofil, sonst 409 (charitable_required, members_not_supported, community_required, public_body_required). Beträge in Euro. Schreiben nur Inhaber mit Token-Scope write, Bereiche zuordnen wie Buchungen.
Vier Bereiche: ideal, assets (Vermögensverwaltung), purpose (Zweckbetrieb), business (wirtschaftlicher Geschäftsbetrieb). Vereine und Stiftungen ohne Gemeinnützigkeit und ohne Bilanz haben drei: ideal (Mitglieder und Satzung oder Stiftungszweck), assets, business; purpose gibt dort 409 sphere_unavailable.
sphere bookings [--year] [--sphere unassigned|all|<bereich>] [--page] [--limit] listet Buchungen mit Bereich und Vorschlag samt Grund. sphere assign --booking-ids <id,id> --sphere <bereich>|none ordnet zu; festgeschriebene Buchungen bleiben unverändert. booking add und booking entry add nehmen --sphere direkt.
sphere report [--year] [--format json|csv|pdf --out <datei>] zeigt Einnahmen, Ausgaben, Überschuss je Bereich, Vorjahr, Vermögen und, nur gemeinnützig, die Grenzen § 64 Abs. 3 und § 55 Abs. 1 Nr. 5 AO (sonst limits null).
reserves [--year] liest Rücklagen (§ 62 AO), Höchstbetrag der freien Rücklage und Mittelverwendung. reserve add --year --kind project|replacement|free|shareholding|assets|foundation --amount [--purpose] [--planned-until <jahr>] [--opening true] [--note]. reserve release --id --year --amount [--note]. reserve rm --id.
donation options nennt Muster, Sperrgrund und Vorgaben, donation candidates [--year] unbestätigte Spendenbuchungen. donation add|update --file <json> speichert einen Entwurf, donation issue --id [--issued-on] [--place] stellt aus (Nummer, Inhalt und PDF sind dann fest), donation void --id --reason macht ungültig, donation pdf --id --out <datei>, donation rm löscht nur Entwürfe.
members liest Mitglieder oder Eigentümer mit offenen Beträgen, bei Genossenschaften Anteile und Geschäftsguthaben.
fees listet Beitragsläufe. fee preview --kind membership|housing --from --to [--plan-id] rechnet schreibfrei, fee add zusätzlich mit --due-on [--label] legt den Entwurf an, fee item update --id --item-id --amount [--note], fee post macht fällig (Forderungen nur bei Bilanz), fee pay --id --item-ids <id,id> mit --coa-id und --paid-on oder --bank-booking-id bucht Zahlungen als Entwürfe, fee undo-payment --id --item-id --reason, fee reverse --id --reason, fee rm. fee invoice --id --item-id --out <datei> lädt die Rechnung eines Eigentümers, der mit Umsatzsteuer zahlt.
plans [--year] [--kind budget|statement] listet Wirtschaftspläne und Jahresabrechnungen (§ 28 WEG). plan proposal --kind [--year] schlägt Werte aus Plan und Buchungen vor. plan add --kind --year --file <json> und plan update --id --file <json> mit positions [{cost_type, amount, distribution_key: shares|units|usage, values, from_reserve}], reserve_amount, reserve_opening, other_assets, note. plan show --id [--format json|csv|pdf --out <datei>] [--unit <einheit>], plan resolve --id --resolved-on, plan void --id --reason, plan rm.
WEG mit Umsatzsteuer (Verzicht nach § 9 Abs. 1 UStG): company profile set mit --vat-status regular --vat-method ist, dann je Eigentümer, der die Einheit für sein Unternehmen nutzt, company partner update --id --extras '{"vat_option":true}'. In positions zusätzlich input_tax (im Betrag enthaltene Umsatzsteuer der Lieferanten) und tax_rate 19|7. Die Antwort nennt je Kostenart den abziehbaren Anteil (vat.positions[].deductible_percent) für die Kontierung mit input_tax_deduction to-apportion.
public-business [--year] zeigt Ergebnis und Freibetrag (§ 24 KStG) eines Betriebs gewerblicher Art.`;

const get = (path, query = [], extra = {}) => ({ path, query, ...extra });
const post = (path, fields = [], required = [], extra = {}) => ({ method: 'POST', path, fields, required, ...extra });
const REASON = [['reason'], ['reason']];
const REPORT = { optionalDownload: true };

export const NONPROFIT_ROUTES = {
  'sphere bookings': get('/v1/spheres/bookings', ['year', 'sphere', 'page', 'limit']),
  'sphere assign': { method: 'PUT', path: '/v1/spheres/bookings', extraFlags: ['booking-ids', 'sphere'], required: ['booking-ids', 'sphere'] },
  'sphere report': get('/v1/spheres/report', ['year', 'format'], REPORT),
  reserves: get('/v1/charitable-reserves', ['year']),
  'reserve add': post('/v1/charitable-reserves', ['year', 'kind', 'amount', 'purpose', 'planned-until', 'opening', 'note'], ['year', 'kind', 'amount']),
  'reserve release': post('/v1/charitable-reserves/:id/release', ['year', 'amount', 'note'], ['year', 'amount']),
  'reserve rm': { method: 'DELETE', path: '/v1/charitable-reserves/:id' },
  donations: get('/v1/donation-receipts', ['year', 'status']),
  'donation options': get('/v1/donation-receipts/options'),
  'donation candidates': get('/v1/donation-receipts/candidates', ['year']),
  'donation show': get('/v1/donation-receipts/:id'),
  'donation add': post('/v1/donation-receipts', [], ['file'], { extraFlags: ['file'] }),
  'donation update': { ...post('/v1/donation-receipts/:id', [], ['file'], { extraFlags: ['file'] }), method: 'PUT' },
  'donation issue': post('/v1/donation-receipts/:id/issue', ['issued-on', 'place']),
  'donation void': post('/v1/donation-receipts/:id/void', ...REASON),
  'donation pdf': get('/v1/donation-receipts/:id/pdf', [], { download: true }),
  'donation rm': { method: 'DELETE', path: '/v1/donation-receipts/:id' },
  members: get('/v1/members'),
  fees: get('/v1/fee-runs'),
  'fee preview': get('/v1/fee-runs/preview', ['kind', 'from', 'to', 'plan-id'], { required: ['kind', 'from', 'to'] }),
  'fee show': get('/v1/fee-runs/:id'),
  'fee add': post('/v1/fee-runs', ['kind', 'from', 'to', 'due-on', 'label', 'plan-id'], ['kind', 'from', 'to', 'due-on']),
  'fee item update': { method: 'PUT', path: '/v1/fee-runs/:id/items/:itemId', params: { itemId: 'item-id' }, fields: ['amount', 'note'], required: ['item-id', 'amount'] },
  'fee post': post('/v1/fee-runs/:id/post'),
  'fee pay': post('/v1/fee-runs/:id/payments', ['item-ids', 'paid-on', 'coa-id', 'bank-booking-id'], ['item-ids']),
  'fee undo-payment': post('/v1/fee-runs/:id/items/:itemId/undo-payment', ['reason'], ['item-id', 'reason'], { params: { itemId: 'item-id' } }),
  'fee invoice': get('/v1/fee-runs/:id/items/:itemId/invoice', [], { params: { itemId: 'item-id' }, required: ['item-id'], download: true }),
  'fee reverse': post('/v1/fee-runs/:id/reverse', ...REASON),
  'fee rm': { method: 'DELETE', path: '/v1/fee-runs/:id' },
  plans: get('/v1/community-plans', ['year', 'kind']),
  'plan proposal': get('/v1/community-plans/proposal', ['kind', 'year'], { required: ['kind'] }),
  'plan show': get('/v1/community-plans/:id', ['format', 'unit'], REPORT),
  'plan add': post('/v1/community-plans', ['kind', 'year'], ['kind', 'year', 'file'], { extraFlags: ['file'] }),
  'plan update': { ...post('/v1/community-plans/:id', [], ['file'], { extraFlags: ['file'] }), method: 'PUT' },
  'plan resolve': post('/v1/community-plans/:id/resolve', ['resolved-on'], ['resolved-on']),
  'plan void': post('/v1/community-plans/:id/void', ...REASON),
  'plan rm': { method: 'DELETE', path: '/v1/community-plans/:id' },
  'public-business': get('/v1/public-business', ['year']),
};

const RENAMED = { from: 'period_from', to: 'period_to' };
const NUMBERS = new Set(['year', 'amount', 'planned-until']);
const wire = (name) => RENAMED[name] ?? name.replaceAll('-', '_');
const list = (value) => value.split(',').map((entry) => entry.trim()).filter(Boolean);

function value(args, name) {
  const raw = args[name];
  if (name === 'opening') {
    if (![true, 'true', 'false'].includes(raw)) throw new UsageError('--opening erwartet true oder false');
    return raw === true || raw === 'true';
  }
  if (typeof raw !== 'string') throw new UsageError(`--${name} erwartet einen Wert`);
  if (name === 'item-ids') return list(raw);
  if (!NUMBERS.has(name)) return raw;
  if (!/^-?\d+([.,]\d{1,2})?$/.test(raw)) throw new UsageError(`--${name} erwartet eine Zahl, z. B. 1250.50`);
  return Number(raw.replace(',', '.'));
}

function readFile(file) {
  let data;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw new UsageError('--file erwartet eine lesbare JSON-Datei'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new UsageError('--file erwartet ein JSON-Objekt');
  return data;
}

export async function runNonprofit(command, args, ctx) {
  const spec = NONPROFIT_ROUTES[command];
  const need = (name) => {
    const v = args[name] ?? (name === 'id' ? args._positional[0] : undefined);
    if (typeof v !== 'string' || !v) throw new UsageError(`${command} benötigt --${name}`);
    return v;
  };
  for (const name of spec.required ?? []) need(name);
  const target = spec.path.replace(/:([a-zA-Z]+)/g, (_, name) => encodeURIComponent(need(spec.params?.[name] ?? name)));
  const query = Object.fromEntries((spec.query ?? []).filter((name) => args[name] !== undefined).map((name) => [wire(name), args[name]]));
  let body;
  if (command === 'sphere assign') {
    const sphere = args.sphere === 'none' ? null : args.sphere;
    body = { items: list(args['booking-ids']).map((booking_id) => ({ booking_id, sphere })) };
  } else if (spec.fields) {
    body = {
      ...(spec.extraFlags?.includes('file') ? readFile(args.file) : {}),
      ...Object.fromEntries(spec.fields.filter((name) => args[name] !== undefined).map((name) => [wire(name), value(args, name)])),
    };
  }
  const file = spec.download || (spec.optionalDownload && args.format !== undefined && args.format !== 'json');
  if (file) need('out');
  const { url, key } = connect(args.instance);
  if (file || (spec.optionalDownload && args.out)) {
    const result = await download(url, { path: target, query, token: key, out: args.out });
    process.stdout.write(ctx.json ? `${JSON.stringify(result, null, 2)}\n` : `✓ Gespeichert: ${result.out} (${result.bytes} Bytes)\n`);
    return;
  }
  const data = await request(url, { method: spec.method ?? 'GET', path: target, query, ...(body ? { body } : {}), token: key });
  process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
}
