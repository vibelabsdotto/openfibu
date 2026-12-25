import { ApiError, UsageError, connect, request } from './client.mjs';

// Ein Abruf für alle Bankkonten, dieselben Routen wie im Web (/v1/banking/*).
// Zugangsdaten hinterlegt der Inhaber nur in der Web-App; die CLI sendet und
// sieht sie nie.
export const BANK_HELP = `openfibu bank — sync | continue | status | connections | imports | import show | import commit

Holt die Umsätze aller Bankkonten auf einmal und übernimmt neue direkt. Alle Banken laufen gleichzeitig; fällt eine aus oder wartet sie auf eine Freigabe, werden die anderen trotzdem fertig. Banken verbindet der Inhaber in der Web-App unter Einstellungen, Bankzugänge (/settings/banking). Dort liegen die Zugangsdaten verschlüsselt; der Token sendet und sieht sie nicht.

Usage:
  openfibu bank sync [--account <konto-id>] [--from <datum>] [--to <datum>] [--preview] [--wait <sekunden>]
  openfibu bank continue [--id <vorgangs-id>] [--tan-method <id>] [--tan-media <name>] [--wait <sekunden>]
  openfibu bank status
  openfibu bank connections
  openfibu bank imports
  openfibu bank import show --id <import-id>
  openfibu bank import commit --id <import-id>

bank sync ohne Angaben: alle verbundenen Konten, je Konto ab dem letzten übernommenen Stand mit drei Tagen Überlappung (beim ersten Mal 30 Tage) bis heute. Jeder Umsatz wird höchstens einmal angelegt, auch wenn er mehrfach geholt wird. Umsätze aus früheren, nie übernommenen Vorschauen holt der Abruf nach. Eindeutige neue Umsätze werden offene Bankköpfe (keine Journalbuchung), eindeutige Rechnungszahlungen werden zugeordnet. Unklare Umsätze bleiben im Import offen und werden in der Web-App geklärt.
--account ist die ID des Bankkontos, mehrere mit Komma. --preview zeigt nur, was neu wäre. --commit ist nicht mehr nötig und hat keine Wirkung. Läuft schon ein Abruf, zeigt der Befehl diesen und startet keinen zweiten.
Ergebnis (--json): status, new, duplicate, review und accounts[]. Jedes Konto hat dieselben Felder: name, iban, state, from, to, new, duplicate, review, balance_eur, balance_as_of, difference_eur (Bankstand minus Bücher), gap (Zeitraum, den die Bank nicht mehr liefert), error {code, message}.
status completed (Exit-Code 0): alle Konten sind fertig. preview (0): wie completed, aber nichts übernommen. approval_required (2): eine Bank wartet auf die Freigabe in der Banking-App. action_required (2): eine Bank braucht eine Auswahl oder eine TAN. running (2): --wait ist vorher abgelaufen, der Abruf läuft weiter. incomplete (2): mindestens ein Konto fehlt, Grund in error. Exit-Code 1: der Abruf konnte nicht gestartet werden.
Konten mit state manual haben keinen Bankzugang. Für sie lädt der Inhaber Kontoauszüge als Datei hoch; sie zählen nicht als fehlend.
bank sync wartet bis --wait Sekunden (Standard 180). Die Freigabe fragt der Server selbst ab und übernimmt danach, auch wenn niemand mehr wartet. bank continue zeigt den Stand des laufenden Abrufs und schickt die Wahl des TAN-Verfahrens. Eine Freigabe gilt zehn Minuten. TANs gibt der Inhaber in der Web-App ein.
Token-Scopes: read für status, connections, imports, import show; write für sync, continue, import commit. Nur Inhaber.`;

const ownerRead = { role: 'owner', tokenScopes: ['read'] };
const ownerWrite = { role: 'owner', tokenScopes: ['write'] };

export const BANK_ROUTES = {
  'bank status': { path: '/v1/banking/status', permissions: ownerRead },
  'bank connections': { path: '/v1/banking/connections', permissions: ownerRead },
  'bank sync': { method: 'POST', path: '/v1/banking/sync', extraFlags: ['account', 'from', 'to', 'preview', 'commit', 'wait'], permissions: ownerWrite },
  'bank continue': { method: 'POST', path: '/v1/banking/operations/{operation}/continue', extraFlags: ['id', 'tan-method', 'tan-media', 'commit', 'wait'], permissions: ownerWrite },
  'bank imports': { path: '/v1/banking/imports', permissions: ownerRead },
  'bank import show': { path: '/v1/banking/imports/:id', permissions: ownerRead },
  'bank import commit': { method: 'POST', path: '/v1/banking/imports/:id/commit', permissions: ownerWrite },
};

const uuidShape = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function uuid(value, name) {
  if (typeof value !== 'string' || !uuidShape.test(value)) throw new UsageError(`--${name} erwartet eine UUID`);
  return value;
}
function date(value, name) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(`${value}T00:00:00Z`)) || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) throw new UsageError(`--${name} erwartet YYYY-MM-DD`);
  return value;
}
function seconds(args) {
  if (args.wait === undefined) return 180;
  if (!/^\d+$/.test(String(args.wait)) || Number(args.wait) > 600) throw new UsageError('--wait erwartet 0 bis 600 Sekunden');
  return Number(args.wait);
}
function list(value) {
  return value === undefined ? [] : (Array.isArray(value) ? value : [value]).flatMap((item) => String(item).split(',')).map((item) => item.trim()).filter(Boolean);
}

const waiting = (run) => run.accounts.filter((account) => account.state === 'waiting');

/** Reads along until every bank is done, one needs a person, or the time is up. */
async function follow(url, key, run, wait) {
  const deadline = Date.now() + wait * 1000;
  const announced = new Set();
  let current = run;
  for (;;) {
    for (const account of waiting(current)) {
      if (account.operation.state !== 'approval_pending' || announced.has(account.operation.id)) continue;
      announced.add(account.operation.id);
      process.stderr.write(`Freigabe in der Banking-App nötig (${account.name}). ${account.operation.challenge?.text ?? ''}\n`);
    }
    const approval = waiting(current).some((account) => account.operation.state === 'approval_pending');
    if ((current.state !== 'running' && !approval) || Date.now() + 1000 > deadline) return current;
    await sleep(1000);
    current = await request(url, { path: '/v1/banking/sync', token: key });
  }
}

/** One shape for every outcome. Anything that is not finished has its own status. */
export function syncResult(run) {
  const sum = (field) => run.accounts.reduce((total, account) => total + (account[field] ?? 0), 0);
  const open = waiting(run);
  const choice = open.find((account) => account.operation.state !== 'approval_pending');
  const failed = run.accounts.filter((account) => ['failed', 'setup_required'].includes(account.state));
  const result = (status, message, extra = {}) => ({ status, ...(message ? { message } : {}), ...extra, new: sum('new'), duplicate: sum('duplicate'), review: sum('review'), accounts: run.accounts, sync_id: run.id, started_at: run.started_at });
  const names = (accounts) => accounts.map((account) => account.name).join(', ');
  if (run.state === 'running') return result('running', 'Der Abruf läuft weiter.', { next: 'openfibu bank continue' });
  if (choice) {
    const { id, state, tan_methods, tan_media } = choice.operation;
    if (state === 'select_tan_method') return result('action_required', `${choice.name}: Die Bank verlangt die Wahl eines TAN-Verfahrens.`, { tan_methods, next: `openfibu bank continue --id ${id} --tan-method <id>` });
    if (state === 'select_tan_media') return result('action_required', `${choice.name}: Die Bank verlangt die Wahl eines TAN-Mediums.`, { tan_media, next: `openfibu bank continue --id ${id} --tan-media <name>` });
    return result('action_required', `${choice.name}: Die Bank verlangt eine TAN. Der Inhaber gibt sie in der Web-App unter Umsätze ein.`, { next: 'openfibu bank continue' });
  }
  if (open.length) return result('approval_required', `Freigabe in der Banking-App nötig (${names(open)}).`, { next: 'openfibu bank continue' });
  if (run.state === 'incomplete') return result('incomplete', `Nicht abgerufen: ${names(failed)}.`);
  if (run.state === 'idle') return result('idle', 'Seit dem Start des Servers gab es keinen Abruf.');
  return result(run.preview ? 'preview' : 'completed', undefined, run.preview ? { next: 'openfibu bank sync' } : {});
}

function summary(detail) {
  const items = Array.isArray(detail?.items) ? detail.items : [];
  const by = (status) => items.filter((item) => item.status === status);
  return {
    counts: { new: by('new').length, duplicate: by('duplicate').length, skipped: by('review').length + by('unsupported').length + by('removed').length, imported: by('imported').length },
    skipped: items.filter((item) => ['review', 'unsupported', 'removed'].includes(item.status)).map((item) => ({ id: item.id, booking_date: item.booking_date, amount_eur: item.amount_eur, counterparty_name: item.counterparty_name, status: item.status, reason: item.review_reason ?? item.status })),
  };
}

async function commitNew(url, key, importId) {
  const detail = await request(url, { path: `/v1/banking/imports/${encodeURIComponent(importId)}`, token: key });
  if (detail?.status === 'committed') return detail;
  if (detail?.status !== 'preview' || !Number.isSafeInteger(detail.version)) throw new ApiError('Import ist keine offene Vorschau', 409, { error: 'import_not_preview' });
  const ids = detail.items.filter((item) => item.status === 'new').map((item) => item.id);
  return request(url, { method: 'POST', path: `/v1/banking/imports/${encodeURIComponent(importId)}/commit`, body: { version: detail.version, transaction_ids: ids }, token: key, timeoutMs: 120_000 });
}

const stateLabels = { manual: 'kein Bankzugang', idle: 'nicht abgerufen', setup_required: 'Zugangsdaten fehlen', running: 'läuft', waiting: 'wartet auf dich', done: 'fertig', failed: 'nicht abgerufen' };
function accountLines(account, preview) {
  const parts = [stateLabels[account.state] ?? account.state];
  if (account.state === 'done') parts.push(`${account.new} ${preview ? 'neu, nicht übernommen' : 'neu'}`);
  if (account.review) parts.push(`${account.review} zu klären`);
  if (account.balance_eur !== null) parts.push(`Saldo ${account.balance_eur} EUR am ${String(account.balance_as_of).slice(0, 10)}`);
  const lines = [`  ${account.name}: ${parts.join(', ')}`];
  if (account.difference_eur !== null && Number(account.difference_eur) !== 0) lines.push(`    Bankstand minus Bücher: ${account.difference_eur} EUR`);
  if (account.gap) lines.push(`    Die Bank liefert ${account.gap.from} bis ${account.gap.to} nicht mehr.`);
  if (account.error) lines.push(`    ${account.error.message}`);
  return lines;
}

function print(ctx, data) {
  if (ctx.json || !data?.status) { process.stdout.write(`${JSON.stringify(data, null, 2)}\n`); return; }
  const lines = [`${data.status}${data.message ? `: ${data.message}` : ''}`];
  if (data.accounts) for (const account of data.accounts) lines.push(...accountLines(account, data.status === 'preview'));
  if (data.from) lines.push(`Zeitraum ${data.from} bis ${data.to}`);
  if (data.counts) lines.push(`neu ${data.counts.new}, Dubletten ${data.counts.duplicate}, übersprungen ${data.counts.skipped}, übernommen ${data.counts.imported}`);
  for (const item of data.skipped ?? []) lines.push(`  übersprungen ${item.booking_date} ${item.amount_eur} ${item.counterparty_name}: ${item.reason}`);
  if (data.next) lines.push(`Weiter: ${data.next}`);
  process.stdout.write(`${lines.join('\n')}\n`);
}
function report(ctx, run) {
  const result = syncResult(run);
  print(ctx, result);
  if (!['completed', 'preview', 'idle'].includes(result.status)) process.exitCode = 2;
}

export async function runBank(command, args, ctx) {
  const { url, key } = connect(args.instance);
  const idOf = () => uuid(args.id ?? args._positional?.[0], 'id');
  if (command === 'bank sync') {
    const accounts = list(args.account).map((id) => uuid(id, 'account'));
    const from = args.from === undefined ? undefined : date(args.from, 'from');
    const to = args.to === undefined ? undefined : date(args.to, 'to');
    if (from && to && from > to) throw new UsageError('--from liegt nach --to');
    const wait = seconds(args);
    const body = { ...(from && { from }), ...(to && { to }), ...(accounts.length && { account_ids: accounts }), ...(args.preview && { preview: true }) };
    const run = await request(url, { method: 'POST', path: BANK_ROUTES[command].path, body, token: key, timeoutMs: 60_000 });
    return report(ctx, await follow(url, key, run, wait));
  }
  if (command === 'bank continue') {
    const wait = seconds(args);
    let run = await request(url, { path: '/v1/banking/sync', token: key });
    if (args['tan-method'] !== undefined || args['tan-media'] !== undefined) {
      if (args['tan-method'] !== undefined && args['tan-media'] !== undefined) throw new UsageError('--tan-method und --tan-media nicht zusammen angeben');
      const body = args['tan-method'] !== undefined ? { tan_method_id: Number(args['tan-method']) } : { tan_media_name: String(args['tan-media']) };
      if (body.tan_method_id !== undefined && !Number.isSafeInteger(body.tan_method_id)) throw new UsageError('--tan-method erwartet die Verfahrens-ID aus tan_methods');
      const operations = [...new Set(waiting(run).map((account) => account.operation.id))];
      if (args.id === undefined && args._positional?.[0] === undefined && operations.length !== 1) throw new UsageError(operations.length ? 'Mehrere Banken warten: --id angeben' : 'Keine Bank wartet auf eine Auswahl');
      const id = args.id ?? args._positional?.[0] ?? operations[0];
      await request(url, { method: 'POST', path: `/v1/banking/operations/${encodeURIComponent(uuid(id, 'id'))}/continue`, body, token: key });
      run = await request(url, { path: '/v1/banking/sync', token: key });
    }
    return report(ctx, await follow(url, key, run, wait));
  }
  if (command === 'bank import commit') {
    const detail = await commitNew(url, key, idOf());
    return print(ctx, { status: 'imported', import_id: detail.id, ...summary(detail), ...(detail.payment_matches ? { payment_matches: detail.payment_matches } : {}) });
  }
  const spec = BANK_ROUTES[command];
  const path = spec.path.replace(':id', () => encodeURIComponent(idOf()));
  const data = await request(url, { path, token: key });
  if (command === 'bank import show' && !ctx.json) return print(ctx, { status: data.status, import_id: data.id, from: data.from, to: data.to, ...summary(data) });
  process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
}
