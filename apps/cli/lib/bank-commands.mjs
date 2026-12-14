import { fetchVivid } from './vivid.mjs';
import { ApiError, UsageError, connect, request } from './client.mjs';

// FinTS-Abruf mit den beim Bankzugang hinterlegten Zugangsdaten. Dieselben
// Routen wie im Web (/v1/banking/*). Login und PIN hinterlegt der Inhaber nur
// in der Web-App; die CLI sendet und sieht sie nie.
export const BANK_HELP = `openfibu bank — status | connections | sync | vivid | continue | imports | import show | import commit

Ruft Bankumsätze per FinTS ab, mit den Zugangsdaten, die der Inhaber in der Web-App unter Einstellungen, Bankzugänge (/settings/banking) hinterlegt hat. Der Token sendet und sieht weder Anmeldename noch PIN. Einrichtung, Kontenzuordnung und TAN-Eingabe bleiben in der Web-App.

Usage:
  openfibu bank status
  openfibu bank connections
  openfibu bank vivid --account <bankkonto-id> [--local | --commit]
  openfibu bank sync [--connection <id>] [--account <konto-id>] [--from <datum>] [--to <datum>] [--commit] [--wait <sekunden>]
  openfibu bank continue --id <vorgangs-id> [--tan-method <id>] [--tan-media <name>] [--commit] [--wait <sekunden>]
  openfibu bank imports
  openfibu bank import show --id <import-id>
  openfibu bank import commit --id <import-id>

bank vivid liest Vivid Business mit VIVID_API_KEY auf diesem Rechner. --account ist die ID des bestehenden OpenFibu-Bankkontos. --local zeigt die schreibfreie Quellvorschau ohne Dublettenprüfung gegen OpenFibu. Ohne --local wird der Import mit Originalen als Vorschau gespeichert. Nur --commit übernimmt neue Umsätze. Keine Rechnungszuordnung. Inhaber mit read und für die Speicherung zusätzlich write.

bank sync startet einen Abruf und läuft durch den bestehenden Bankimport: Vorschau mit Dublettenprüfung, Bankoriginal mit Prüfsumme, Audit. Ohne --commit bleibt es bei der Vorschau. Mit --commit übernimmt die API genau die Umsätze mit Status new als offene Bankköpfe (keine Journalbuchung). duplicate wird nicht erneut angelegt, review und unsupported werden übersprungen und müssen in der Web-App geprüft werden.
Standard: einziger verbundener Bankzugang mit hinterlegten Zugangsdaten, alle abrufbaren Konten, --to heute, --from drei Tage vor dem letzten Abruf (höchstens 89 Tage zurück, sonst 30 Tage). Ältere Zeiträume verlangen bei vielen Banken eine zusätzliche Freigabe (PSD2-90-Tage-Regel).
Verlangt die Bank eine Freigabe, meldet bank sync status approval_required ("Freigabe in der Banking-App nötig") und wartet bis --wait Sekunden (Standard 180), während die API im Takt der Bank nachfragt. Danach mit bank continue --id fortsetzen; der Vorgang gilt zehn Minuten.
Ergebnis (--json): status imported|preview|no_transactions|approval_required|action_required, counts {new, duplicate, skipped, imported}, skipped[] mit Grund.
Token-Scopes: read für status, connections, imports, import show; write für sync, continue, import commit. Nur Inhaber.`;

const ownerRead = { role: 'owner', tokenScopes: ['read'] };
const ownerWrite = { role: 'owner', tokenScopes: ['write'] };

export const BANK_ROUTES = {
  'bank status': { path: '/v1/banking/status', permissions: ownerRead },
  'bank connections': { path: '/v1/banking/connections', permissions: ownerRead },
  'bank vivid': { method: 'POST', path: '/v1/banking/imports/vivid', required: ['account'], extraFlags: ['account', 'local', 'commit'], permissions: { role: 'owner', tokenScopes: ['read', 'write'] } },
  'bank sync': { method: 'POST', path: '/v1/banking/connections/{connection}/operations', extraFlags: ['connection', 'account', 'from', 'to', 'commit', 'wait'], permissions: ownerWrite },
  'bank continue': { method: 'POST', path: '/v1/banking/operations/:id/continue', extraFlags: ['tan-method', 'tan-media', 'commit', 'wait'], permissions: ownerWrite },
  'bank imports': { path: '/v1/banking/imports', permissions: ownerRead },
  'bank import show': { path: '/v1/banking/imports/:id', permissions: ownerRead },
  'bank import commit': { method: 'POST', path: '/v1/banking/imports/:id/commit', permissions: ownerWrite },
};

const DAY = 86_400_000;
const uuidShape = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Kalendertag in Europe/Berlin, unabhängig von der Rechnerzeitzone. */
export function berlinDay(time = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(time));
}
const shift = (day, days) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);

function uuid(value, name) {
  if (typeof value !== 'string' || !uuidShape.test(value)) throw new UsageError(`--${name} erwartet eine UUID`);
  return value;
}
function date(value, name) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) throw new UsageError(`--${name} erwartet YYYY-MM-DD`);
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

/** Choose connection, accounts and window. Explicit flags always win. */
export function syncPlan(connections, args, today = berlinDay()) {
  const usable = connections.filter((c) => c.status === 'connected' && c.credentials?.stored);
  let connection;
  if (args.connection !== undefined) {
    connection = connections.find((c) => c.id === uuid(args.connection, 'connection'));
    if (!connection) throw new UsageError('Bankzugang nicht gefunden (bank connections)');
  } else if (usable.length === 1) connection = usable[0];
  else throw new UsageError(usable.length ? 'Mehrere Bankzugänge mit hinterlegten Zugangsdaten: --connection angeben (bank connections)' : 'Kein verbundener Bankzugang mit hinterlegten Zugangsdaten. Der Inhaber trägt sie in der Web-App unter /settings/banking ein.');
  if (!connection.credentials?.stored) throw new UsageError('Für diesen Bankzugang sind keine Zugangsdaten hinterlegt. Der Inhaber trägt sie in der Web-App unter /settings/banking ein.');
  const wanted = list(args.account);
  const accounts = wanted.length
    ? wanted.map((id) => { const a = connection.accounts.find((item) => item.id === uuid(id, 'account')); if (!a) throw new UsageError(`Konto ${id} gehört nicht zu diesem Bankzugang`); return a; })
    : connection.accounts.filter((a) => a.can_sync);
  if (!accounts.length) throw new UsageError('Dieser Bankzugang hat kein abrufbares Konto');
  const to = args.to !== undefined ? date(args.to, 'to') : today;
  const floor = shift(today, -89);
  const last = accounts.map((a) => a.last_sync_at).filter(Boolean).sort()[0];
  const from = args.from !== undefined ? date(args.from, 'from') : last ? [shift(berlinDay(Date.parse(last)), -3), floor].sort().at(-1) : shift(today, -30);
  if (from > to) throw new UsageError('--from liegt nach --to');
  return { connection, accounts, from, to };
}

function summary(detail) {
  const items = Array.isArray(detail?.items) ? detail.items : [];
  const by = (status) => items.filter((item) => item.status === status);
  return {
    counts: { new: by('new').length, duplicate: by('duplicate').length, skipped: by('review').length + by('unsupported').length + by('removed').length, imported: by('imported').length },
    skipped: items.filter((item) => ['review', 'unsupported', 'removed'].includes(item.status)).map((item) => ({ id: item.id, booking_date: item.booking_date, amount_eur: item.amount_eur, counterparty_name: item.counterparty_name, status: item.status, reason: item.review_reason ?? item.status })),
  };
}

async function commitNew(url, key, importId, preview) {
  const detail = preview ?? await request(url, { path: `/v1/banking/imports/${encodeURIComponent(importId)}`, token: key });
  if (detail?.status === 'committed') return detail;
  if (detail?.status !== 'preview' || !Number.isSafeInteger(detail.version)) throw new ApiError('Import ist keine offene Vorschau', 409, { error: 'import_not_preview' });
  const ids = detail.items.filter((item) => item.status === 'new').map((item) => item.id);
  return request(url, { method: 'POST', path: `/v1/banking/imports/${encodeURIComponent(importId)}/commit`, body: { version: detail.version, transaction_ids: ids }, token: key, timeoutMs: 120_000 });
}

/** Follow one operation until a result, a required human step or the wait budget. */
async function drive(url, key, operation, { commit, wait, context }) {
  const deadline = Date.now() + wait * 1000;
  let op = operation;
  let announced = false;
  for (;;) {
    if (op.state === 'running') {
      if (Date.now() >= deadline) break;
      await sleep(1000);
      op = await request(url, { path: `/v1/banking/operations/${encodeURIComponent(op.id)}`, token: key });
      continue;
    }
    if (op.state === 'approval_pending') {
      if (!announced) process.stderr.write(`Freigabe in der Banking-App nötig (${context.name}). ${op.challenge?.text ?? ''}\n`);
      announced = true;
      const delay = Math.max(1000, op.challenge?.retry_after_ms ?? 1000);
      if (Date.now() + delay >= deadline) break;
      await sleep(delay);
      op = await request(url, { method: 'POST', path: `/v1/banking/operations/${encodeURIComponent(op.id)}/continue`, body: {}, token: key });
      continue;
    }
    break;
  }
  const base = { operation_id: op.id, connection_id: op.connection_id, state: op.state, ...context.window };
  const next = (extra = '') => `openfibu bank continue --id ${op.id}${extra}${commit ? ' --commit' : ''}`;
  switch (op.state) {
    case 'preview_ready': {
      const detail = commit ? await commitNew(url, key, op.import_id) : await request(url, { path: `/v1/banking/imports/${encodeURIComponent(op.import_id)}`, token: key });
      const result = summary(detail);
      return { status: commit ? 'imported' : 'preview', import_id: op.import_id, ...result, ...(commit && detail.payment_matches ? { payment_matches: detail.payment_matches } : {}), ...(commit ? {} : { next: `openfibu bank import commit --id ${op.import_id}` }), ...base };
    }
    case 'completed':
      return { status: 'no_transactions', counts: { new: 0, duplicate: 0, skipped: 0, imported: 0 }, skipped: [], ...base };
    case 'approval_pending':
    case 'running':
      return { status: 'approval_required', message: `Freigabe in der Banking-App nötig (${context.name}). Nach der Freigabe fortsetzen; der Vorgang gilt bis ${op.expires_at}.`, challenge: op.challenge?.text, next: next(), ...base };
    case 'select_tan_method':
      return { status: 'action_required', message: 'Die Bank verlangt die Wahl eines TAN-Verfahrens.', tan_methods: op.tan_methods, next: next(' --tan-method <id>'), ...base };
    case 'select_tan_media':
      return { status: 'action_required', message: 'Die Bank verlangt die Wahl eines TAN-Mediums.', tan_media: op.tan_media, next: next(' --tan-media <name>'), ...base };
    case 'tan_required':
      return { status: 'action_required', message: 'Die Bank verlangt eine TAN-Eingabe. Das geht nur in der Web-App: Umsätze, Abruf starten. Für Agent-Abrufe in der Web-App ein App-Freigabeverfahren wählen.', ...base };
    default:
      throw new ApiError(op.error?.message ?? `Bankvorgang ${op.state}`, 409, { error: op.error?.code ?? `operation_${op.state}`, message: op.error?.message });
  }
}

function print(ctx, data) {
  if (ctx.json) { process.stdout.write(`${JSON.stringify(data, null, 2)}\n`); return; }
  if (!data?.status) { process.stdout.write(`${JSON.stringify(data, null, 2)}\n`); return; }
  const lines = [`${data.status}${data.message ? `: ${data.message}` : ''}`];
  for (const item of data.transactions ?? []) lines.push('  ' + item.booking_date + ' ' + item.amount_eur + ' EUR');
  if (data.excluded) lines.push('Nicht abgeschlossen: ' + data.excluded);
  if (data.from) lines.push(`Zeitraum ${data.from} bis ${data.to}`);
  if (data.counts) lines.push(`neu ${data.counts.new}, Dubletten ${data.counts.duplicate}, übersprungen ${data.counts.skipped}, übernommen ${data.counts.imported}`);
  for (const item of data.skipped ?? []) lines.push(`  übersprungen ${item.booking_date} ${item.amount_eur} ${item.counterparty_name}: ${item.reason}`);
  if (data.next) lines.push(`Weiter: ${data.next}`);
  process.stdout.write(`${lines.join('\n')}\n`);
}

export async function runBank(command, args, ctx) {
  const { url, key } = connect(args.instance);
  const idOf = () => uuid(args.id ?? args._positional?.[0], 'id');
  if (command === 'bank vivid') {
    if (args.local && args.commit) throw new UsageError('--local und --commit schließen sich aus.');
    const id = uuid(args.account, 'account');
    const account = await request(url, { path: '/v1/bank-accounts/' + id, token: key });
    if (account?.id !== id) throw new UsageError('Bankkonto nicht bestätigt.');
    const { body, items, skipped } = await fetchVivid(account, berlinDay);
    if (args.local) return print(ctx, { status: 'local_preview', transactions: items, excluded: skipped });
    if (!items.length) return print(ctx, { status: 'no_transactions', excluded: skipped, ...summary({ items: [] }) });
    if (Buffer.byteLength(JSON.stringify(body)) > 1024 * 1024) throw new UsageError('Vivid-Abruf überschreitet das API-Limit von 1 MiB. Kein Teilimport.');
    const preview = await request(url, { method: 'POST', path: BANK_ROUTES[command].path, body, token: key, timeoutMs: 120000, redirect: 'error' });
    if (preview?.provider !== 'vivid' || preview.status !== 'preview' || !uuidShape.test(preview.id) ||
        preview.items?.length !== items.length || preview.items.some(t => t.bank_account_id !== id))
      throw new UsageError('Vivid-Vorschau nicht bestätigt. Import prüfen.');
    const detail = args.commit ? await commitNew(url, key, preview.id, preview) : preview;
    if (args.commit && (detail.id !== preview.id || detail.provider !== 'vivid' || detail.status !== 'committed')) throw new UsageError('Übernahme nicht bestätigt. Import prüfen.');
    return print(ctx, { status: args.commit ? 'imported' : 'preview', import_id: preview.id, excluded: skipped,
      ...summary(detail), ...(args.commit ? {} : { transactions: items, next: 'openfibu bank import commit --id ' + preview.id }) });
  }
  if (command === 'bank sync') {
    const connections = await request(url, { path: '/v1/banking/connections', query: { limit: 100 }, token: key });
    const plan = syncPlan(connections.items ?? [], args);
    const started = await request(url, { method: 'POST', path: `/v1/banking/connections/${encodeURIComponent(plan.connection.id)}/operations`, body: { action: 'sync', account_ids: plan.accounts.map((a) => a.id), from: plan.from, to: plan.to }, token: key, timeoutMs: 60_000 });
    return print(ctx, await drive(url, key, started, { commit: args.commit === true, wait: seconds(args), context: { name: plan.connection.name, window: { from: plan.from, to: plan.to, account_ids: plan.accounts.map((a) => a.id) } } }));
  }
  if (command === 'bank continue') {
    const id = idOf();
    let op = await request(url, { path: `/v1/banking/operations/${encodeURIComponent(id)}`, token: key });
    if (args['tan-method'] !== undefined || args['tan-media'] !== undefined) {
      if (args['tan-method'] !== undefined && args['tan-media'] !== undefined) throw new UsageError('--tan-method und --tan-media nicht zusammen angeben');
      const body = args['tan-method'] !== undefined ? { tan_method_id: Number.parseInt(String(args['tan-method']), 10) } : { tan_media_name: String(args['tan-media']) };
      if (body.tan_method_id !== undefined && !Number.isSafeInteger(body.tan_method_id)) throw new UsageError('--tan-method erwartet die Verfahrens-ID aus tan_methods');
      op = await request(url, { method: 'POST', path: `/v1/banking/operations/${encodeURIComponent(id)}/continue`, body, token: key });
    }
    return print(ctx, await drive(url, key, op, { commit: args.commit === true, wait: seconds(args), context: { name: 'Bankzugang', window: {} } }));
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
