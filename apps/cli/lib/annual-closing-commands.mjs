import { connect, download, request, UsageError } from './client.mjs';
import { integerFlag, jsonFlag } from './fields.mjs';
import { dateFlag } from './financial-commands.mjs';

// Geführter Jahresabschluss je Geschäftsjahr. Die CLI rechnet nichts selbst:
// Arbeitsliste, Fragen, Vorschläge und Mappen kommen unverändert von der API.
export const ANNUAL_CLOSING_HELP = `Geführter Jahresabschluss, mit Bilanz (auch abweichende Geschäftsjahre, Rumpfjahre und Auflösung) und ohne (EÜR, Vereine, Eigentümergemeinschaft; dann kind "cash"), Reihenfolge für Agenten:
  1. closing year --year YYYY --json        Alles auf einmal: items (Arbeitsliste), questions, proposals, packages, documents, closing, submissions. next nennt immer den nächsten Schritt mit Befehl.
  2. closing questions --year YYYY          Nur Fragen, Antworten und open (noch ohne Antwort), dann closing answer --year YYYY --answers '{"employees":0,"gifts":false}'. Beträge in EUR. Eine Antwort Ja braucht zusätzlich <key>_detail als Text. null löscht eine Antwort. suggestions enthält Werte aus dem Vorjahr, erst prüfen, dann als Antwort speichern.
  3. closing input --year YYYY --kind <art> --data '<json>'. Mit Bilanz: deferrals, adjustments, account_positions, resolution. Ohne Bilanz: euer_lines, partner_amounts, account_positions.
       deferrals: {"items":[{"label":"Hosting","side":"prepaid","account":"6810","amount":120}]}, side prepaid (Ausgabe) oder income (Einnahme) für das nächste Jahr. Leere Liste heißt: es gibt keine.
       adjustments: {"items":[{"label":"Drohverlustrückstellung","amount":500,"position":"bs.eqLiab.accruals.other.imminentLoss","earlier":0}]}, Abweichungen zur Steuerbilanz. amount ist die Wirkung auf den Gewinn des Jahres, earlier die Summe der Vorjahre. position ist die Bilanzposition, die abweicht; ohne sie gibt es keine E-Bilanz. Auswahl: closing ebilanz --year YYYY --json, adjustment_positions.
       account_positions: {"<konto>":"<taxonomie-position>"}, nur für Konten ohne festen Platz. closing year nennt je Konto wenige passende (position_options[].suggestions), mit --all-positions die ganze Liste. Ohne Bilanz {"<anlagekonto>":"<gruppe>"}, Gruppen in asset_group_options.
       resolution: {"prepared_on":"2027-03-01","adopted_on":"2027-03-15","place":"Berlin","other_reserves":0,"distribution":0}. Datum erst eintragen, wenn wirklich unterschrieben bzw. beschlossen wird; sonst null.
       euer_lines: {"items":[{"key":"home_office_days","amount":400}]}, was zum Gewinn gehört und in keiner Zahlung steht. Erlaubte key in entry_rules, auch in closing questions. Leere Liste heißt: es gibt nichts.
       partner_amounts: {"items":[{"partner_id":"<uuid>","prior":6000,"special":-500,"share":null}]}, Vorab-Anteil und Sonderbetriebsergebnis je Beteiligtem. share nur, wenn sich die Verteilung im Jahr geändert hat.
  4. closing item --year YYYY --key <key> --status done --fingerprint <aus closing year>   Bestätigt, was nur ein Mensch beurteilen kann. Punkte mit check "books" löst nur die Buchung selbst. not_applicable verlangt --reason. package:<key> nur mit can_skip.
  5. closing proposals --year YYYY, dann closing book --year YYYY --reason <grund>   Bucht alle Abschlussbuchungen in einem Schritt: Eigenbelege, fehlende Konten, Buchungen und Sperre des Monats. Rückstellung, Steuern und Rücklage hängen voneinander ab, der Schritt rechnet bis zum Ende. Hat sich danach etwas geändert, storniert er die veraltete Abschlussbuchung und bucht den neuen Betrag (replaces nennt die alte Buchung). Ein gesperrter Monat wird dafür geöffnet und gleich wieder gesperrt, dann ist --reason Pflicht. Alles oder nichts. Vorher müssen andere Entwürfe des Jahres festgeschrieben und die Punkte vor den Steuern bestätigt sein (closing item, auch provisions); was noch wartet, steht danach in proposals mit Grund. Mit --key <key> entsteht stattdessen nur ein Entwurf. Ohne Bilanz nur bei Vereinen und Stiftungen ohne Gemeinnützigkeit, für die von der Bank einbehaltene Steuer (kapest, soli).
  6. closing add --year YYYY --reason <grund>   Hält den Stand fest (ab dem ersten Stand mit --replaces-id).
  7. Nur wenn signature nicht null ist: closing file <id> --name <signature.document> --out <datei>, unterschreiben lassen, document add, closing event add <id> --type approved_preparation ...
  8. Nur mit Bilanz: closing ebilanz --year YYYY   Vorschau der E-Bilanz: Bilanz, GuV, Konten, offene Fehler. Mit --report opening die Eröffnungsbilanz. closing ebilanz check --year YYYY prüft erst selbst, dann mit dem Prüfprogramm der Finanzverwaltung (ERiC), und sendet nichts. Ist ERiC auf dem Server nicht eingerichtet, ist valid null und missing nennt, was fehlt. Die Datei: closing file --year YYYY --name openfibu-ebilanz-YYYY.xbrl --out <datei>. Senden kann nur der Inhaber im Browser mit Zertifikat und PIN, nie ein Token. Eine erfolgreiche Sendung steht danach in closing submissions.
  9. closing file <id> --name <datei aus packages[].files> --out <datei>, außerhalb einreichen, Protokoll mit document add ablegen, closing submit <id> --package <key> --submitted-on <datum> --document-id <uuid>
closing file ohne <id> liefert mit --year den Entwurf, mit --submission-id das eingereichte Original. Außer der E-Bilanz im Browser sendet die API nichts an Behörden. Enden in einem Jahr mehrere Geschäftsjahre (choices in closing year), gilt ohne weitere Angabe das letzte; --ends-on YYYY-MM-DD wählt eines über seinen letzten Tag, bei jedem Befehl mit --year. Vereine und Stiftungen ohne Gemeinnützigkeit: zuerst jede Buchung einem Bereich zuordnen (sphere bookings, sphere assign), sonst bleibt der Punkt spheres offen. Der Punkt body nennt Fälle, die OpenFibu nicht rechnet, und was stattdessen zu tun ist. Lesen braucht read, Schreiben die Rolle Inhaber und write/admin.`;

const read = { tokenScopes: ['read'] };
const write = { role: 'owner', tokenScopes: ['write', 'admin'] };
const KINDS = ['deferrals', 'adjustments', 'account_positions', 'resolution', 'euer_lines', 'partner_amounts', 'answers'];
const base = '/v1/closings/years';
export const ANNUAL_CLOSING_ROUTES = {
  'closing year': { path: base, extraFlags: ['year', 'ends-on', 'all-positions'], permissions: read },
  'closing questions': { path: base, extraFlags: ['year', 'ends-on'], permissions: read },
  'closing proposals': { path: base, extraFlags: ['year', 'ends-on'], permissions: read },
  'closing ebilanz': { path: `${base}/:year/ebilanz/:report`, extraFlags: ['year', 'ends-on', 'report'], required: ['year'], permissions: read },
  'closing ebilanz check': { method: 'POST', path: `${base}/:year/ebilanz/:report/check`, extraFlags: ['year', 'ends-on', 'report'], required: ['year'], permissions: write },
  'closing submissions': { path: base, extraFlags: ['year', 'ends-on'], permissions: read },
  'closing answer': { method: 'PUT', path: base, extraFlags: ['year', 'ends-on', 'answers'], required: ['year', 'answers'], permissions: write },
  'closing input': { method: 'PUT', path: base, extraFlags: ['year', 'ends-on', 'kind', 'data'], required: ['year', 'kind', 'data'], permissions: write },
  'closing item': { method: 'PUT', path: base, extraFlags: ['year', 'ends-on', 'key', 'status', 'reason', 'fingerprint'], required: ['year', 'key', 'status'], permissions: write },
  'closing book': { method: 'POST', path: base, extraFlags: ['year', 'ends-on', 'key', 'reason'], required: ['year'], permissions: write },
  'closing file': { path: base, extraFlags: ['year', 'ends-on', 'closing-id', 'submission-id', 'name'], required: ['name'], download: true, permissions: read },
  'closing submit': { method: 'POST', path: '/v1/closings/:id/submissions', extraFlags: ['package', 'submitted-on', 'document-id', 'reference', 'note'], required: ['package', 'submitted-on', 'document-id'], permissions: write },
};

const euro = (minor) => (minor / 10000).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const MARK = { open: 'offen', done: 'fertig', not_applicable: 'entfällt' };

function positionLines(d) {
  return (d.position_options ?? []).flatMap((a) => [
    `      Platz in der E-Bilanz für ${a.number} ${a.name}:`,
    ...(a.options ?? a.suggestions).map((o) => `        ${o.position}  ${o.label}`),
    ...(a.options ? [] : [`        Nichts passt? Alle ${a.options_total}: closing year --year ${d.year} --all-positions`]),
  ]);
}
/** What the questions need, without the rest of the year. */
const questionsOnly = (d) => ({
  year: d.year,
  kind: d.kind,
  period: d.period,
  open: d.questions.filter((q) => !q.answered && !q.optional).map((q) => q.key),
  questions: d.questions,
  answers: d.answers,
  suggestions: d.suggestions,
  ...(d.entry_rules?.length ? { entry_rules: d.entry_rules, entries: d.entries } : {}),
  next: d.next,
});
/** The whole list of positions only on request. */
const shortPositions = (d) => (d.position_options
  ? { ...d, position_options: d.position_options.map(({ options, ...a }) => ({ ...a, options_total: options.length })) }
  : d);

function yearText(d) {
  if (!d.supported) return [`${d.year}: ${d.message} [${d.code}]`, ...(d.command ? [`  ${d.command}`] : [])].join('\n');
  const lines = [`Jahresabschluss ${d.year}: ${d.company.name}, ${d.period.from} bis ${d.period.to}${d.period.short ? ' (Rumpfjahr)' : ''}`];
  if (d.choices?.length) lines.push(`In ${d.year} enden mehrere Geschäftsjahre: ${d.choices.join(', ')}. Auswahl mit --ends-on.`);
  lines.push(d.next ? `Nächster Schritt: ${d.next.title}. ${d.next.text}\n  ${d.next.command}` : 'Alles erledigt.');
  for (const [group, title] of Object.entries(d.labels.item_groups)) {
    const items = d.items.filter((x) => x.group === group);
    if (items.length) lines.push('', title);
    for (const i of items) {
      lines.push(`  [${MARK[i.status]}] ${i.title} (${i.key})${i.reason ? `: ${i.reason}` : ''}`);
      if (i.status !== 'open') continue;
      for (const f of i.figures) lines.push(`      ${f.label}: ${f.text ?? euro(f.amount)}`);
      for (const m of i.missing) lines.push(`      - ${m}`);
      if (i.key === 'accounts') lines.push(...positionLines(d));
      if (i.changed) lines.push('      Die Zahlen haben sich seit der Bestätigung geändert.');
      lines.push(`      ${i.command}`);
      if (i.check === 'person') lines.push(`      closing item --year ${d.year}${d.choices?.length ? ` --ends-on ${d.period.to}` : ''} --key ${i.key} --status done --fingerprint ${i.fingerprint}`);
    }
  }
  lines.push('', 'Einreichen');
  for (const p of (d.closing?.packages ?? d.packages)) {
    const sent = d.submissions.find((s) => s.kind === p.key && !s.replaced);
    lines.push(`  ${p.order}. [${sent ? `eingereicht ${sent.submitted_on}` : !p.needed ? 'entfällt' : p.ready ? 'bereit' : 'offen'}] ${p.title} (${p.key}), ${p.place}${p.due_on ? `, bis ${p.due_on}` : ''}`);
    for (const m of p.missing) lines.push(`      - ${m}`);
  }
  if (d.closing) lines.push('', `Festgehalten: Version ${d.closing.version} [${d.closing.status}] ${d.closing.id}${d.closing.current ? '' : ', gilt nicht mehr oder hatte offene Punkte: neuen Stand festhalten'}`);
  return lines.join('\n');
}
function questionsText(d) {
  const lines = [];
  for (const q of d.questions) {
    const value = d.answers[q.key];
    const detail = d.answers[`${q.key}_detail`];
    lines.push(`[${!q.answered ? 'offen' : value === undefined ? 'freiwillig' : 'beantwortet'}] ${q.key} (${q.type}): ${q.label}`);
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
  if (d.questions.length) lines.unshift(d.open.length ? `Noch offen: ${d.open.join(', ')}` : 'Alle Fragen beantwortet.', '');
  return lines.join('\n') || 'Keine Fragen.';
}
const proposalsText = (d) => (d.proposals ?? []).map((p) => `[${{ open: 'offen', waiting: 'wartet', draft: 'Entwurf' }[p.status]}] ${p.key}: ${p.title}\n    ${p.date} ${p.debit} an ${p.credit} ${euro(p.amount)} EUR. ${p.reason}${p.note ? `\n    ${p.note}` : ''}${p.booking_id ? `\n    Buchung ${p.booking_id}` : ''}`).join('\n') || 'Keine Buchung vorgeschlagen.';
const bookedText = (d) => [`Gebucht (${d.locked_months.join(', ')} gesperrt):`, ...d.booked.map((b) => `  ${b.date} ${b.debit} an ${b.credit} ${euro(b.amount)} EUR: ${b.title}`), ...(d.proposals?.length ? ['', 'Noch nicht gebucht:', proposalsText(d)] : [])].join('\n');
const submissionsText = (d) => d.submissions.map((s) => `${s.submitted_on} ${s.kind} an ${s.recipient}, Version ${s.version}${s.replaced ? ' (ersetzt)' : ''}${s.reference ? `, ${s.reference}` : ''}\n    ${s.id}: ${s.files.map((f) => f.name).join(', ')}`).join('\n') || 'Noch nichts eingereicht.';

const STATE = { sending: 'läuft', accepted: 'angekommen', failed: 'nicht gesendet', refused: 'abgelehnt', unclear: 'unklar', not_arrived: 'nicht angekommen' };
function ebilanzText(d) {
  const lines = [`${{ annual: 'E-Bilanz', opening: 'E-Bilanz der Eröffnungsbilanz' }[d.report]} ${d.year}: ${d.company.name}, ${d.period.from} bis ${d.period.to}, Taxonomie ${d.taxonomy}`];
  for (const section of d.sections) {
    const [first] = section.rows;
    lines.push('', section.title.padEnd(72) + ['Betrag', first.previous !== null && 'Vorjahr', first.tax_amount !== null && 'Steuerbilanz'].filter(Boolean).map((v) => v.padStart(16)).join(''));
    for (const row of section.rows) {
      const amounts = [row.amount, row.previous, row.tax_amount].map((v) => (v === null ? '' : euro(v).padStart(16))).join('');
      lines.push(`  ${`${'  '.repeat(row.depth)}${row.label}`.slice(0, 70).padEnd(70)}${amounts}`);
      for (const a of row.accounts) lines.push(`  ${'  '.repeat(row.depth + 1)}${a.number} ${a.name}: ${euro(a.amount)}`);
    }
  }
  for (const c of d.capital) lines.push('', `Kapital ${c.owner}: Anfang ${euro(c.start)}, Ergebnis ${euro(c.result)}, Einlagen ${euro(c.contributions)}, Entnahmen ${euro(c.withdrawals)}, Ende ${euro(c.end)}`);
  if (d.transfers.length) lines.push('', 'Abweichungen zur Steuerbilanz', ...d.transfers.map((t) => `  ${t.label}: ${euro(t.current)}, Vorjahre ${euro(t.earlier)}`));
  lines.push('', d.valid ? 'Prüfung in OpenFibu: ohne Fehler.' : 'Prüfung in OpenFibu: Fehler.');
  for (const i of d.issues) lines.push(`  [${i.level === 'error' ? 'Fehler' : 'Hinweis'}] ${i.message}`);
  lines.push(`Datei: ${d.file}`);
  if (!d.sending.ready) lines.push('Prüfen und Senden mit ERiC ist nicht eingerichtet:', ...d.sending.missing.map((m) => `  - ${m}`));
  for (const t of d.transmissions.filter((x) => x.report === d.report)) lines.push(`${t.test ? 'Test' : 'Echt'} ${t.started_at} [${STATE[t.state]}] Version ${t.closing_version}${t.ticket ? `, Ticket ${t.ticket}` : ''}${t.text ? `: ${t.text}` : ''}`);
  return lines.join('\n');
}
const checkText = (d) => [
  d.valid === null ? d.text : `${d.valid ? 'Ohne Fehler' : 'Mit Fehlern'} (ERiC ${d.eric_version}, Code ${d.code}). ${d.text}`,
  ...d.messages.map((m) => `  - ${m.text}`),
  ...(d.missing?.length ? ['Dafür fehlt auf dem Server:', ...d.missing.map((m) => `  - ${m}`)] : []),
].join('\n');

function yearFlag(value) {
  const number = integerFlag(value, 'year');
  if (number < 1900 || number > 9998) throw new UsageError('--year erwartet ein Jahr als YYYY');
  return number;
}

export async function runAnnualClosing(command, args, ctx) {
  // One of several fiscal years that end in the same year.
  const inYear = (path = '') => `${base}/${yearFlag(args.year)}${path}${args['ends-on'] === undefined ? '' : `?ends_on=${dateFlag(args['ends-on'], 'ends-on')}`}`;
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
    const from = args['submission-id'] ? `/v1/closings/submissions/${encodeURIComponent(args['submission-id'])}` : closing ? `/v1/closings/${encodeURIComponent(closing)}` : null;
    const { url, key } = connect(args.instance);
    const result = await download(url, { path: from ? `${from}/files/${encodeURIComponent(name)}` : inYear(`/files/${encodeURIComponent(name)}`), token: key, out });
    process.stdout.write(ctx.json ? `${JSON.stringify(result, null, 2)}\n` : `✓ Gespeichert: ${result.out} (${result.bytes} Bytes)\n`);
    return;
  }
  if (command.startsWith('closing ebilanz')) {
    const report = args.report ?? 'annual';
    if (!['annual', 'opening'].includes(report)) throw new UsageError('--report erwartet annual oder opening');
    const check = command === 'closing ebilanz check';
    const { url, key } = connect(args.instance);
    const data = await request(url, { method: check ? 'POST' : 'GET', path: inYear(`/ebilanz/${report}${check ? '/check' : ''}`), token: key, timeoutMs: check ? 180_000 : 60_000 });
    process.stdout.write(`${ctx.json ? JSON.stringify(data, null, 2) : (check ? checkText : ebilanzText)(data)}\n`);
    return;
  }
  let call;
  if (command === 'closing submit') {
    if (!id) throw new UsageError('closing submit benötigt die ID des festgehaltenen Abschlusses');
    call = { method: 'POST', path: `/v1/closings/${encodeURIComponent(id)}/submissions`, body: optional({ package: need('package'), submitted_on: need('submitted-on'), document_id: need('document-id') }, 'reference', 'note') };
  } else if (command === 'closing answer') {
    call = { method: 'PUT', path: inYear('/inputs'), body: { kind: 'answers', data: jsonFlag(need('answers'), 'answers', 'object') } };
  } else if (command === 'closing input') {
    if (!KINDS.includes(need('kind'))) throw new UsageError(`--kind erwartet ${KINDS.join(', ')}`);
    call = { method: 'PUT', path: inYear('/inputs'), body: { kind: args.kind, data: jsonFlag(need('data'), 'data', 'object') } };
  } else if (command === 'closing item') {
    call = { method: 'PUT', path: inYear('/items'), body: optional({ key: need('key'), status: need('status') }, 'reason', 'fingerprint') };
  } else if (command === 'closing book') {
    if (args.key !== undefined && args.reason !== undefined) throw new UsageError('closing book nimmt --key (ein Entwurf) oder --reason (alles buchen), nicht beides');
    call = args.key === undefined ? { method: 'POST', path: inYear('/proposals'), body: optional({}, 'reason') } : { method: 'POST', path: inYear(`/proposals/${encodeURIComponent(need('key'))}`) };
  } else {
    call = { path: args.year === undefined ? base : inYear() };
  }
  const { url, key } = connect(args.instance);
  // The answer to every write is the whole year again, read after the write.
  const year = await request(url, { ...call, token: key, timeoutMs: 120_000 });
  const asked = ['closing questions', 'closing answer'].includes(command);
  const data = !year.supported ? year : asked ? questionsOnly(year) : args['all-positions'] ? year : shortPositions(year);
  const text = !year.supported ? yearText
    : data.booked ? bookedText
    : asked ? questionsText
      : ['closing proposals', 'closing book'].includes(command) ? proposalsText
        : ['closing submissions', 'closing submit'].includes(command) ? submissionsText
          : yearText;
  process.stdout.write(`${ctx.json ? JSON.stringify(data, null, 2) : text(data)}\n`);
}
