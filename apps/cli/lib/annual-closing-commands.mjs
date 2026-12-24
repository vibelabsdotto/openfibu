import { connect, download, request, UsageError } from './client.mjs';
import { integerFlag, jsonFlag } from './fields.mjs';

// Geführter Jahresabschluss je Geschäftsjahr. Die CLI rechnet nichts selbst:
// Arbeitsliste, Fragen, Vorschläge und Mappen kommen unverändert von der API.
export const ANNUAL_CLOSING_HELP = `Geführter Jahresabschluss, mit Bilanz und ohne (EÜR, Vereine, Eigentümergemeinschaft; dann kind "cash"), Reihenfolge für Agenten:
  1. closing year --year YYYY --json        Alles auf einmal: items (Arbeitsliste), questions, proposals, packages, documents, closing, submissions. next nennt immer den nächsten Schritt mit Befehl.
  2. closing questions --year YYYY          Fragen, dann closing answer --year YYYY --answers '{"employees":0,"gifts":false}'. Beträge in EUR. Eine Antwort Ja braucht zusätzlich <key>_detail als Text. null löscht eine Antwort. suggestions enthält Werte aus dem Vorjahr, erst prüfen, dann als Antwort speichern.
  3. closing input --year YYYY --kind <art> --data '<json>'. Mit Bilanz: deferrals, adjustments, account_positions, resolution. Ohne Bilanz: euer_lines, partner_amounts, account_positions.
       deferrals: {"items":[{"label":"Hosting","side":"prepaid","account":"6810","amount":120}]}, side prepaid (Ausgabe) oder income (Einnahme) für das nächste Jahr. Leere Liste heißt: es gibt keine.
       adjustments: {"items":[{"label":"Drohverlustrückstellung","amount":500}]}, Abweichungen zur Steuerbilanz.
       account_positions: {"<konto>":"<taxonomie-position>"}, nur für Konten ohne Zuordnung. Ohne Bilanz {"<anlagekonto>":"<gruppe>"}, Gruppen in asset_group_options.
       resolution: {"prepared_on":"2027-03-01","adopted_on":"2027-03-15","place":"Berlin","other_reserves":0,"distribution":0}. Datum erst eintragen, wenn wirklich unterschrieben bzw. beschlossen wird; sonst null.
       euer_lines: {"items":[{"key":"home_office_days","amount":400}]}, was zum Gewinn gehört und in keiner Zahlung steht. Erlaubte key in entry_rules, auch in closing questions. Leere Liste heißt: es gibt nichts.
       partner_amounts: {"items":[{"partner_id":"<uuid>","prior":6000,"special":-500,"share":null}]}, Vorab-Anteil und Sonderbetriebsergebnis je Beteiligtem. share nur, wenn sich die Verteilung im Jahr geändert hat.
  4. closing item --year YYYY --key <key> --status done --fingerprint <aus closing year>   Bestätigt, was nur ein Mensch beurteilen kann. Punkte mit check "books" löst nur die Buchung selbst. not_applicable verlangt --reason. package:<key> nur mit can_skip.
  5. Nur mit Bilanz: closing proposals --year YYYY, closing book --year YYYY --key <key>   Legt Eigenbeleg, fehlendes Konto und Entwurf an. Festschreiben wie jede Buchung: period preview, dann period lock. Ist der letzte Monat schon gesperrt: period unlock --period YYYY-12 --reason, buchen, wieder sperren.
  6. closing add --year YYYY --reason <grund>   Hält den Stand fest (ab dem ersten Stand mit --replaces-id).
  7. Nur wenn signature nicht null ist: closing file <id> --name <signature.document> --out <datei>, unterschreiben lassen, document add, closing event add <id> --type approved_preparation ...
  8. closing file <id> --name <datei aus packages[].files> --out <datei>, außerhalb einreichen, Protokoll mit document add ablegen, closing submit <id> --package <key> --submitted-on <datum> --document-id <uuid>
closing file ohne <id> liefert mit --year den Entwurf, mit --submission-id das eingereichte Original. Die API sendet nichts an Behörden. Lesen braucht read, Schreiben die Rolle Inhaber und write/admin.`;

const read = { tokenScopes: ['read'] };
const write = { role: 'owner', tokenScopes: ['write', 'admin'] };
const KINDS = ['deferrals', 'adjustments', 'account_positions', 'resolution', 'euer_lines', 'partner_amounts', 'answers'];
const base = '/v1/closings/years';
export const ANNUAL_CLOSING_ROUTES = {
  'closing year': { path: base, extraFlags: ['year'], permissions: read },
  'closing questions': { path: base, extraFlags: ['year'], permissions: read },
  'closing proposals': { path: base, extraFlags: ['year'], permissions: read },
  'closing submissions': { path: base, extraFlags: ['year'], permissions: read },
  'closing answer': { method: 'PUT', path: base, extraFlags: ['year', 'answers'], required: ['year', 'answers'], permissions: write },
  'closing input': { method: 'PUT', path: base, extraFlags: ['year', 'kind', 'data'], required: ['year', 'kind', 'data'], permissions: write },
  'closing item': { method: 'PUT', path: base, extraFlags: ['year', 'key', 'status', 'reason', 'fingerprint'], required: ['year', 'key', 'status'], permissions: write },
  'closing book': { method: 'POST', path: base, extraFlags: ['year', 'key'], required: ['year', 'key'], permissions: write },
  'closing file': { path: base, extraFlags: ['year', 'closing-id', 'submission-id', 'name'], required: ['name'], download: true, permissions: read },
  'closing submit': { method: 'POST', path: '/v1/closings/:id/submissions', extraFlags: ['package', 'submitted-on', 'document-id', 'reference', 'note'], required: ['package', 'submitted-on', 'document-id'], permissions: write },
};

const euro = (minor) => (minor / 10000).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const MARK = { open: 'offen', done: 'fertig', not_applicable: 'entfällt' };

function yearText(d) {
  if (!d.supported) return `${d.year}: ${d.message} [${d.code}]`;
  const lines = [`Jahresabschluss ${d.year}: ${d.company.name}, ${d.period.from} bis ${d.period.to}${d.period.short ? ' (Rumpfjahr)' : ''}`];
  lines.push(d.next ? `Nächster Schritt: ${d.next.title}. ${d.next.text}\n  ${d.next.command}` : 'Alles erledigt.');
  for (const [group, title] of Object.entries(d.labels.item_groups)) {
    const items = d.items.filter((x) => x.group === group);
    if (items.length) lines.push('', title);
    for (const i of items) {
      lines.push(`  [${MARK[i.status]}] ${i.title} (${i.key})${i.reason ? `: ${i.reason}` : ''}`);
      if (i.status !== 'open') continue;
      for (const f of i.figures) lines.push(`      ${f.label}: ${f.text ?? euro(f.amount)}`);
      for (const m of i.missing) lines.push(`      - ${m}`);
      if (i.changed) lines.push('      Die Zahlen haben sich seit der Bestätigung geändert.');
      lines.push(`      ${i.command}`);
      if (i.check === 'person') lines.push(`      closing item --year ${d.year} --key ${i.key} --status done --fingerprint ${i.fingerprint}`);
    }
  }
  lines.push('', 'Einreichen');
  for (const p of (d.closing?.packages ?? d.packages)) {
    const sent = d.submissions.find((s) => s.kind === p.key && !s.replaced);
    lines.push(`  ${p.order}. [${sent ? `eingereicht ${sent.submitted_on}` : !p.needed ? 'entfällt' : p.ready ? 'bereit' : 'offen'}] ${p.title} (${p.key}), ${p.place}${p.due_on ? `, bis ${p.due_on}` : ''}`);
    for (const m of p.missing) lines.push(`      - ${m}`);
  }
  if (d.closing) lines.push('', `Festgehalten: Version ${d.closing.version} [${d.closing.status}] ${d.closing.id}${d.closing.current ? '' : ', Buchungen haben sich seitdem geändert'}`);
  return lines.join('\n');
}
function questionsText(d) {
  const lines = [];
  for (const q of d.questions) {
    const value = d.answers[q.key];
    const detail = d.answers[`${q.key}_detail`];
    lines.push(`[${q.answered ? 'beantwortet' : 'offen'}] ${q.key} (${q.type}): ${q.label}`);
    if (q.hint) lines.push(`    ${q.hint}`);
    if (q.options) lines.push(`    Werte: ${q.options.map((o) => `${o.value} (${o.label})`).join(', ')}`);
    if (q.detail) lines.push(`    Bei true zusätzlich ${q.key}_detail: ${q.detail}`);
    if (!q.answered && d.suggestions[q.key] !== undefined) lines.push(`    Aus dem Vorjahr: ${d.suggestions[q.key]}`);
    if (value !== undefined) lines.push(`    Antwort: ${value}${detail ? `, ${detail}` : ''}`);
  }
  if (d.entry_rules?.length) {
    lines.push('', 'Angaben ohne Zahlung (closing input --kind euer_lines):');
    for (const r of d.entry_rules) {
      const entry = d.entries?.find((e) => e.key === r.key);
      lines.push(`  ${r.key}: ${r.label}${entry ? ` = ${euro(entry.amount)} EUR` : ''}`);
    }
  }
  return lines.join('\n') || 'Keine Fragen.';
}
const proposalsText = (d) => (d.proposals ?? []).map((p) => `[${{ open: 'offen', waiting: 'wartet', draft: 'Entwurf' }[p.status]}] ${p.key}: ${p.title}\n    ${p.date} ${p.debit} an ${p.credit} ${euro(p.amount)} EUR. ${p.reason}${p.note ? `\n    ${p.note}` : ''}${p.booking_id ? `\n    Buchung ${p.booking_id}` : ''}`).join('\n') || 'Keine Buchung vorgeschlagen.';
const submissionsText = (d) => d.submissions.map((s) => `${s.submitted_on} ${s.kind} an ${s.recipient}, Version ${s.version}${s.replaced ? ' (ersetzt)' : ''}${s.reference ? `, ${s.reference}` : ''}\n    ${s.id}: ${s.files.map((f) => f.name).join(', ')}`).join('\n') || 'Noch nichts eingereicht.';

function yearFlag(value) {
  const number = integerFlag(value, 'year');
  if (number < 1900 || number > 9998) throw new UsageError('--year erwartet ein Jahr als YYYY');
  return number;
}

export async function runAnnualClosing(command, args, ctx) {
  const need = (name) => {
    if (typeof args[name] !== 'string' || !args[name]) throw new UsageError(`${command} benötigt --${name}`);
    return args[name];
  };
  const optional = (body, ...names) => { for (const name of names) if (args[name] !== undefined) body[name] = args[name]; return body; };
  const id = args.id ?? args._positional[0];
  if (command === 'closing file') {
    const name = need('name');
    const out = need('out');
    const closing = args['closing-id'] ?? args._positional[0];
    const chosen = [closing, args['submission-id'], args.year].filter((v) => v !== undefined);
    if (chosen.length !== 1) throw new UsageError('closing file erwartet genau eins: <closing-id>, --submission-id oder --year');
    const from = args['submission-id'] ? `/v1/closings/submissions/${encodeURIComponent(args['submission-id'])}` : closing ? `/v1/closings/${encodeURIComponent(closing)}` : `${base}/${yearFlag(args.year)}`;
    const { url, key } = connect(args.instance);
    const result = await download(url, { path: `${from}/files/${encodeURIComponent(name)}`, token: key, out });
    process.stdout.write(ctx.json ? `${JSON.stringify(result, null, 2)}\n` : `✓ Gespeichert: ${result.out} (${result.bytes} Bytes)\n`);
    return;
  }
  let call;
  if (command === 'closing submit') {
    if (!id) throw new UsageError('closing submit benötigt die ID des festgehaltenen Abschlusses');
    call = { method: 'POST', path: `/v1/closings/${encodeURIComponent(id)}/submissions`, body: optional({ package: need('package'), submitted_on: need('submitted-on'), document_id: need('document-id') }, 'reference', 'note') };
  } else if (command === 'closing answer') {
    call = { method: 'PUT', path: `${base}/${yearFlag(need('year'))}/inputs`, body: { kind: 'answers', data: jsonFlag(need('answers'), 'answers', 'object') } };
  } else if (command === 'closing input') {
    if (!KINDS.includes(need('kind'))) throw new UsageError(`--kind erwartet ${KINDS.join(', ')}`);
    call = { method: 'PUT', path: `${base}/${yearFlag(need('year'))}/inputs`, body: { kind: args.kind, data: jsonFlag(need('data'), 'data', 'object') } };
  } else if (command === 'closing item') {
    call = { method: 'PUT', path: `${base}/${yearFlag(need('year'))}/items`, body: optional({ key: need('key'), status: need('status') }, 'reason', 'fingerprint') };
  } else if (command === 'closing book') {
    call = { method: 'POST', path: `${base}/${yearFlag(need('year'))}/proposals/${encodeURIComponent(need('key'))}` };
  } else {
    call = { path: args.year === undefined ? base : `${base}/${yearFlag(args.year)}` };
  }
  const { url, key } = connect(args.instance);
  // The answer to every write is the whole year again, read after the write.
  const data = await request(url, { ...call, token: key, timeoutMs: 60_000 });
  const text = !data.supported ? yearText
    : ['closing questions', 'closing answer'].includes(command) ? questionsText
      : ['closing proposals', 'closing book'].includes(command) ? proposalsText
        : ['closing submissions', 'closing submit'].includes(command) ? submissionsText
          : yearText;
  process.stdout.write(`${ctx.json ? JSON.stringify(data, null, 2) : text(data)}\n`);
}
