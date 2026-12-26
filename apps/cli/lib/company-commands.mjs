import fs from 'node:fs';
import { connect, request, UsageError } from './client.mjs';
import { booleanFlag, integerFlag, jsonFlag } from './fields.mjs';
import { table } from './commands.mjs';

// Unternehmensform, Profil und Beteiligte: dieselben Routen wie Einrichtung
// und Einstellungen > Unternehmen im Web. Regeln und Vorschläge kommen aus
// dem Katalog der API, nie aus der CLI.
export const PROFILE_EXAMPLE = `openfibu company profile set --valid-from 2026-03-01 --legal-form ug --activity commercial --founded-on 2026-03-01 --vat-status regular --vat-method soll --vat-period monthly --trade-tax-rate 410 --municipality "Musterstadt" --federal-state BE --tax-office "Finanzamt Musterstadt" --register-type HRB --register-court "Amtsgericht Musterstadt" --register-number "12345" --registered-office "Musterstadt" --manager "Erika Beispiel, Geschäftsführerin" --share-capital 1000 --dry-run`;
export const COMPANY_HELP = `openfibu legal-forms | company profile [set|remove] | company partners | company partner add|update|remove | company setup

Unternehmensform festlegen und pflegen. Welche Formen und Tätigkeiten es gibt, sagt legal-forms --json.

Ablauf:
  1. company profile --json lesen. current null heißt: keine Form festgelegt. suggestion ist nur ein Vorschlag aus dem Firmennamen.
  2. company profile set … --dry-run zeigt vollständigen Stand, Änderungen, neue Konten und Hinweise, ohne zu schreiben.
     Vollständiges Beispiel, erfundene Angaben ersetzen:
     ${PROFILE_EXAMPLE}
  3. Nach Prüfung denselben Befehl ohne --dry-run senden, bei vorhandenem Stand mit --expected-updated-at aus company profile.
  4. Eine einzelne Angabe ändern: nur diese Option senden, zum Beispiel company profile set --trade-tax-rate 415. Ohne --valid-from und --legal-form ändert der Befehl den heute geltenden Stand.

--manager "Name, Funktion" nennt Geschäftsführung, Vorstand oder Inhaber und darf mehrfach vorkommen; die Liste ersetzt die bisherige. --management '[{"name":"…","role":"…","chair":true}]' kann dasselbe mit Vorsitz.
Ist etwas falsch, nennt die Antwort jedes falsche Feld in fields und schreibt nichts.

company profile set schreibt den Stand ab --valid-from. Weggelassene Felder behalten den bis dahin geltenden Wert, beim ersten Stand gilt der Vorschlag der Form. Ein Wechsel, etwa von der UG zur GmbH, ist ein neuer Stand mit neuem --valid-from; frühere Stände und Buchungen bleiben.
company setup --file <json> richtet ein leeres Unternehmen in einem Schritt ein: {"profile":{…},"company":{"name":…},"partners":[…]}. Gibt es schon ein Profil, antwortet die API mit 409 already_set_up.
Beträge in Euro, Sätze in Prozent, Zahlen mit Punkt. Literal null leert ein Feld, das leer sein darf.
Lesen geht mit read, Schreiben nur für Inhaber mit write und admin, auch die Vorschau.`;

const write = { role: 'owner', tokenScopes: ['write', 'admin'] };
const number = 'decimal', integer = 'integer', bool = 'boolean-string', date = 'date', json = 'json', text = 'string';
const PROFILE = {
  'valid-from': date, 'legal-form': text, activity: text, 'profit-method': text, 'founded-on': date, 'fiscal-year-start-month': integer,
  'vat-status': text, 'vat-method': text, 'vat-period': text, 'vat-extension': bool, 'trade-tax-rate': number, municipality: text, 'federal-state': text,
  'tax-office': text, 'tax-advisor': bool, charitable: bool, 'charitable-notice-kind': text, 'charitable-notice-date': date, 'charitable-purposes': text,
  'corporate-tax-option': bool, 'in-formation': bool, 'in-liquidation': bool, 'register-type': text, 'register-court': text, 'register-number': text,
  'registered-office': text, manager: text, management: json, 'supervisory-board-chair': text, 'share-capital': number, 'reserve-rate': number, 'reserve-minimum': number,
  'reserve-cap-rate': number, 'size-class': text, extras: json, 'expected-updated-at': 'datetime',
};
const PARTNER = {
  role: text, name: text, 'contact-id': text, 'natural-person': bool, managing: bool, 'member-number': text, 'account-digit': integer, accounts: json,
  contribution: number, 'contribution-paid': number, 'liability-amount': number, 'share-parts': integer, 'share-count': integer, 'loss-participation': bool,
  'unit-label': text, 'unit-count': number, 'fee-amount': number, 'fee-interval': text, 'joined-on': date, 'left-on': date, extras: json,
};
const PROFILE_CHOICES = {
  'profit-method': ['euer', 'balance', 'records'], 'vat-status': ['regular', 'small_business', 'exempt'], 'vat-method': ['soll', 'ist'],
  'vat-period': ['monthly', 'quarterly', 'yearly'], 'register-type': ['HRA', 'HRB', 'GnR', 'PR', 'GsR', 'VR', 'StiftR'],
  'charitable-notice-kind': ['exemption', 'determination'], 'size-class': ['micro', 'small', 'medium', 'large'],
};
const PARTNER_CHOICES = {
  role: ['owner', 'general_partner', 'limited_partner', 'shareholder', 'member', 'unit_owner', 'silent'],
  'fee-interval': ['monthly', 'quarterly', 'half_yearly', 'yearly'],
};
const PROFILE_NULLABLE = ['founded-on', 'trade-tax-rate', 'federal-state', 'charitable-notice-kind', 'charitable-notice-date', 'register-type', 'share-capital', 'reserve-rate', 'reserve-minimum', 'reserve-cap-rate', 'size-class'];
const PARTNER_NULLABLE = ['contact-id', 'account-digit', 'contribution-paid', 'liability-amount', 'share-parts', 'share-count', 'unit-count', 'fee-amount', 'fee-interval', 'joined-on', 'left-on'];
const partnerFields = { fields: Object.keys(PARTNER), types: PARTNER, choices: PARTNER_CHOICES, nullable: PARTNER_NULLABLE, permissions: write };

export const COMPANY_ROUTES = {
  'legal-forms': { path: '/v1/legal-forms' },
  'company profile': { path: '/v1/company-profile', query: ['date'] },
  'company profile set': {
    method: 'PUT', path: '/v1/company-profile', fields: Object.keys(PROFILE), types: PROFILE, choices: PROFILE_CHOICES, nullable: PROFILE_NULLABLE,
    valuesFrom: { 'legal-form': 'legal-forms --json', activity: 'legal-forms --json' }, extraFlags: ['dry-run'], permissions: write,
  },
  'company profile remove': { method: 'DELETE', path: '/v1/company-profile/:id', permissions: write },
  'company partners': { path: '/v1/company-partners' },
  'company partner add': { method: 'POST', path: '/v1/company-partners', required: ['role', 'name'], ...partnerFields },
  'company partner update': { method: 'PATCH', path: '/v1/company-partners/:id', ...partnerFields },
  'company partner remove': { method: 'DELETE', path: '/v1/company-partners/:id', permissions: write },
  'company setup': { method: 'POST', path: '/v1/company-setup', extraFlags: ['file'], permissions: write },
};

function fieldValue(raw, name, spec) {
  if (raw === 'null' && spec.nullable.includes(name)) return null;
  const choices = spec.choices[name];
  if (choices && !choices.includes(raw)) throw new UsageError(`--${name} erwartet ${choices.join(', ')}`);
  switch (spec.types[name]) {
    case 'integer': return integerFlag(raw, name);
    case 'boolean-string': return booleanFlag(raw, name);
    case 'json': return jsonFlag(raw, name, name === 'management' ? 'array' : 'object');
    case 'decimal':
      if (!/^\d+(?:\.\d+)?$/.test(raw)) throw new UsageError(`--${name} erwartet eine Zahl mit Punkt, zum Beispiel 25000 oder 460.5`);
      return Number(raw);
    default: return raw;
  }
}

function setupBody(file) {
  if (typeof file !== 'string' || !file) throw new UsageError('company setup benötigt --file');
  let contents;
  try { contents = fs.readFileSync(file, 'utf8'); } catch { throw new UsageError(`--file ${file} ist nicht lesbar`); }
  return jsonFlag(contents, 'file', 'object');
}

const print = (ctx, data, lines) => process.stdout.write(ctx.json ? `${JSON.stringify(data, null, 2)}\n` : `${lines}\n`);
const shown = (value) => value === null || value === undefined || value === '' ? 'leer' : typeof value === 'object' ? JSON.stringify(value) : String(value);
const profileLine = (p) => `Ab ${p.valid_from}: ${p.legal_form}, ${p.activity}, Gewinn ${p.profit_method}, Umsatzsteuer ${p.vat_status}${p.vat_status === 'regular' ? ` ${p.vat_method} ${p.vat_period}` : ''} (ID ${p.id}, Stand ${p.updated_at})`;
const accountLines = (accounts) => accounts?.length ? [`Neue Konten: ${accounts.map((a) => `${a.number} ${a.name}`).join(', ')}`] : [];

export async function runCompany(command, args, ctx) {
  const spec = COMPANY_ROUTES[command];
  for (const name of spec.required ?? []) if (typeof args[name] !== 'string' || !args[name]) throw new UsageError(`${command} benötigt --${name}`);
  let path = spec.path;
  let id;
  if (path.includes(':id')) {
    id = args.id ?? args._positional?.[0];
    if (typeof id !== 'string' || !id) throw new UsageError(`${command} benötigt --id`);
    path = path.replace(':id', encodeURIComponent(id));
  }
  let body;
  if (spec.fields) {
    body = Object.fromEntries(spec.fields.filter((name) => args[name] !== undefined).map((name) => [name.replaceAll('-', '_'), fieldValue(args[name], name, spec)]));
    if (args['dry-run']) body.dry_run = true;
    if (!Object.keys(body).length) throw new UsageError(`${command} benötigt mindestens ein Feld`);
  }
  if (body?.manager !== undefined) {
    if (body.management !== undefined) throw new UsageError('company profile set nimmt --manager oder --management, nicht beides');
    body.management = [].concat(body.manager).map((entry) => {
      const [name, ...role] = entry.split(',');
      if (!name.trim()) throw new UsageError('--manager erwartet "Name" oder "Name, Funktion"');
      return { name: name.trim(), ...(role.length ? { role: role.join(',').trim() } : {}) };
    });
    delete body.manager;
  }
  if (command === 'company setup') body = setupBody(args.file ?? args._positional?.[0]);
  const { url, key } = connect(args.instance);
  if (command === 'company profile set' && (body.valid_from === undefined || body.legal_form === undefined)) {
    // Single facts change the state that applies today.
    const { current } = await request(url, { path, token: key });
    if (!current) throw new UsageError(`Es gibt noch kein Unternehmensprofil. Der erste Stand braucht --valid-from und --legal-form, zum Beispiel:\n  ${PROFILE_EXAMPLE}`);
    if (body.valid_from !== undefined || body.legal_form !== undefined) throw new UsageError('Für einen neuen Stand --valid-from und --legal-form zusammen angeben. Ohne beide ändert der Befehl den heute geltenden Stand.');
    body = { valid_from: current.valid_from, legal_form: current.legal_form, expected_updated_at: current.updated_at, ...body };
  }
  const data = await request(url, { method: spec.method ?? 'GET', path, ...(body ? { body } : {}), ...(args.date ? { query: { date: args.date } } : {}), token: key });
  switch (command) {
    case 'legal-forms':
      return print(ctx, data, table(data.forms.map((f) => ({ key: f.key, group: f.group, label: f.label })), ['key', 'group', 'label']));
    case 'company profile':
      return print(ctx, data, [
        data.current ? profileLine(data.current) : 'Keine Unternehmensform festgelegt.',
        ...(!data.current && data.suggestion ? [`Vorschlag aus dem Firmennamen: ${data.suggestion.legal_form} (${data.suggestion.label})`] : []),
        ...data.profiles.filter((p) => p.id !== data.current?.id).map(profileLine),
      ].join('\n'));
    case 'company profile set':
      return print(ctx, data, [
        args['dry-run'] ? 'Vorschau, nichts gespeichert.' : `✓ Gespeichert. ${profileLine(data.profile)}`,
        ...(data.changes.length ? data.changes.map((c) => `  ${c.field}: ${shown(c.before)} → ${shown(c.after)}`) : ['  Keine Änderung.']),
        ...accountLines(data.accounts_created), ...data.warnings.map((w) => `Hinweis: ${w.message}`),
      ].join('\n'));
    case 'company setup':
      return print(ctx, data, [`✓ Eingerichtet: ${data.company.display_name}`, profileLine(data.profile), `${data.partners.length} Beteiligte`, ...accountLines(data.accounts_created)].join('\n'));
    case 'company partners':
      return print(ctx, data, data.data.length ? table(data.data.map((p) => ({ id: p.id, role: p.role, name: p.name, contribution: p.contribution, left_on: p.left_on ?? '' })), ['id', 'role', 'name', 'contribution', 'left_on']) : 'Keine Beteiligten.');
    case 'company partner add':
    case 'company partner update':
      return print(ctx, data, [`✓ Gespeichert: ${data.partner.name}, ${data.partner.role} (ID ${data.partner.id})`, ...accountLines(data.accounts_created)].join('\n'));
    default:
      return print(ctx, data, `✓ Entfernt ${id}`);
  }
}
