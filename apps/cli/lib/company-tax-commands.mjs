import { connect, request, UsageError } from './client.mjs';
import { booleanFlag, integerFlag } from './fields.mjs';

// Termine, Grenzen und Steuervorschau aus dem Firmenprofil. Rechnet nur der Server.
export const COMPANY_TAX_HELP = `deadlines liest die Termine, die nach dem Firmenprofil gelten (GET /v1/deadlines): Voranmeldung, Zusammenfassende Meldung, Steuererklärungen, Vorauszahlungen, Jahresabschluss. due_date ist der Tag nach § 108 Abs. 3 AO, shifted_because nennt den Grund einer Verschiebung, basis den Paragrafen, condition eine Bedingung. Ohne --from/--to: die letzten 31 Tage und die nächsten zwölf Monate. --state <key> nimmt die Feiertage eines anderen Bundeslands; ohne Bundesland im Profil zählen nur bundesweite Feiertage (federal_state_missing). --open true blendet erledigte aus.
deadline done hakt einen Termin ab, deadline reopen nimmt das zurück (PUT /v1/deadlines/done). --key und --period unverändert aus deadlines --json übernehmen, --note ist frei. Eine Voranmeldung gilt auch ohne Haken als erledigt, wenn ihre Übermittlung in der Abgabeakte steht (done.source filing). Abhaken übermittelt nichts. Nur Inhaber, Token-Scopes write und admin.
tax vat liest die Umsatzsteuer nach Profil am Stichtag (GET /v1/company-tax/vat): Status, Soll oder Ist, Voranmeldungszeitraum, Vorgaben für neue Vorgänge (defaults), Stand der Kleinunternehmer-Grenzen und Hinweise, wenn der Zeitraum nicht mehr passt (period_checks). defaults.sale enthält die Steuerfelder für einen Erlös auf 4185.
tax limits liest die Grenzen, die für die Rechtsform gelten (GET /v1/company-tax/limits), level ok, near oder over.
tax forecast schätzt Körperschaftsteuer, Solidaritätszuschlag und Gewerbesteuer des Jahres (GET /v1/company-tax/forecast) und nennt den Betrag zum Zurücklegen (set_aside). Einkommensteuer wird nicht geschätzt, partners zeigt den Anteil je Person. --expected-profit ist das Ergebnis des ganzen Jahres vor Steuern in EUR, bei Verlust negativ (Vereine und Stiftungen mit zugeordneten Bereichen: nur das des Betriebs); dazu --corporate-loss-carryforward, --trade-loss-carryforward und --not-deductible. missing und assumptions nennen offene Punkte und Annahmen.
Ohne Rechtsform im Firmenprofil antworten alle mit profile false. Beträge in EUR. Alles außer deadline done und deadline reopen schreibt nichts.`;

const read = { tokenScopes: ['read'] };
const write = { role: 'owner', tokenScopes: ['write', 'admin'] };
export const COMPANY_TAX_ROUTES = {
  deadlines: { path: '/v1/deadlines', query: ['from', 'to', 'state'], extraFlags: ['open'], permissions: read },
  'deadline done': { method: 'PUT', path: '/v1/deadlines/done', fields: ['key', 'period', 'note'], required: ['key', 'period'], permissions: write },
  'deadline reopen': { method: 'PUT', path: '/v1/deadlines/done', fields: ['key', 'period'], required: ['key', 'period'], permissions: write },
  'tax vat': { path: '/v1/company-tax/vat', query: ['date'], permissions: read },
  'tax limits': { path: '/v1/company-tax/limits', query: ['date'], permissions: read },
  'tax forecast': { path: '/v1/company-tax/forecast', query: ['year', 'expected-profit', 'corporate-loss-carryforward', 'trade-loss-carryforward', 'not-deductible'], permissions: read },
};

const NO_PROFILE = 'Es fehlt das Unternehmensprofil. Zuerst eintragen: openfibu company profile set --valid-from <gründung> --legal-form <form> --dry-run (Beispiel: company profile set --help).';
const eur = (value) => value === null || value === undefined ? 'offen' : `${value.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} EUR`;

function text(command, data) {
  if (data?.profile === false) return NO_PROFILE;
  if (command === 'deadlines')
    return data.deadlines.length
      ? data.deadlines.map((d) => `${d.due_date ?? 'kein festes Datum'}  ${d.done ? '✓ ' : d.overdue ? '! ' : ''}${d.title} ${d.period_label}\n    ${d.basis}${d.shifted_because ? `, statt ${d.statutory_date}: ${d.shifted_because}` : ''}${d.condition ? `\n    ${d.condition}` : ''}\n    --key ${d.key} --period ${d.period}`).join('\n')
      : 'Keine Termine in diesem Zeitraum.';
  if (command === 'tax limits')
    return data.limits.map((l) => `${l.title}${l.level === 'over' ? ' (überschritten)' : l.level === 'near' ? ' (bald erreicht)' : ''}\n${l.measures.map((m) => `    ${m.label}: ${m.current ?? 'nicht erfasst'} von ${m.limit}`).join('\n')}\n    ${l.message} (${l.basis})`).join('\n') || 'Keine Grenzen für diese Rechtsform.';
  if (command === 'tax forecast' && data.forecast) {
    const f = data.forecast;
    return [
      `Steuervorschau ${data.year}`, `${data.by_income ? 'Einkünfte' : 'Ergebnis vor Steuern'}: ${eur(f.profit)}`,
      ...(f.reason ? [f.reason] : [
        ...(data.income_tax === 'corporate' ? [`Körperschaftsteuer: ${eur(f.corporate_tax)}`, `Solidaritätszuschlag: ${eur(f.solidarity)}`] : []),
        ...(data.trade_tax_applies ? [`Gewerbesteuer: ${eur(f.trade_tax)}`] : []),
        `Zum Zurücklegen: ${eur(f.set_aside)}`,
      ]),
      ...f.partners.map((p) => `Anteil ${p.name}: ${eur(p.amount)}`),
      ...f.missing.map((m) => `Offen: ${m.message}`), ...f.assumptions.map((a) => `Annahme: ${a}`),
    ].join('\n');
  }
  return JSON.stringify(data, null, 2);
}

export async function runCompanyTax(command, args, ctx) {
  const spec = COMPANY_TAX_ROUTES[command];
  for (const name of spec.required ?? []) if (typeof args[name] !== 'string' || !args[name]) throw new UsageError(`${command} benötigt --${name}`);
  if (args.year !== undefined) integerFlag(args.year, 'year');
  const open = args.open !== undefined && booleanFlag(args.open, 'open');
  const { url, key } = connect(args.instance);
  if (spec.method) {
    const done = command === 'deadline done';
    const body = { key: args.key, period: args.period, done, ...(args.note !== undefined ? { note: args.note } : {}) };
    const data = await request(url, { method: spec.method, path: spec.path, body, token: key });
    process.stdout.write(ctx.json ? `${JSON.stringify(data, null, 2)}\n` : `✓ ${data.key} ${data.period}: ${data.done ? 'erledigt' : 'wieder offen'}\n`);
    return;
  }
  const query = Object.fromEntries(spec.query.filter((name) => args[name] !== undefined).map((name) => [name.replaceAll('-', '_'), args[name]]));
  const data = await request(url, { path: spec.path, query, token: key });
  if (open && Array.isArray(data.deadlines)) data.deadlines = data.deadlines.filter((d) => !d.done);
  process.stdout.write(ctx.json ? `${JSON.stringify(data, null, 2)}\n` : `${text(command, data)}\n`);
}
