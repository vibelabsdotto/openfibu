import * as C from './commands.mjs';
import { EXTRA_ROUTES, extraFlags, runExtra } from './extra-commands.mjs';
import { CLOSING_HELP } from './financial-commands.mjs';
import { parseArgs, validateFlags } from './args.mjs';
import { ApiError, UsageError, assertInstance, health, request, validateInstance } from './client.mjs';
import { deleteApiKey, getInstanceEntry, instanceKey, listInstances, loadConfig, redact, resolveInstance, saveApiKey, saveConfig } from './config.mjs';

export const HANDLERS = {
  bookings: C.cmdBookings,
  'booking show': C.cmdBookingShow, 'booking add': C.cmdBookingAdd,
  'booking update': C.cmdBookingUpdate, 'booking rm': C.cmdBookingRm,
  'booking post': C.cmdBookingPost, 'booking reverse': C.cmdBookingReverse,
  'booking link-doc': C.cmdBookingLinkDoc,
  'booking unlink-doc': (a, c) => C.cmdBookingLinkDoc(a, c, true),
  'booking suggest': C.cmdBookingSuggest,
  documents: C.cmdDocuments, 'document show': C.cmdDocumentShow,
  'document add': C.cmdDocumentAdd, 'document update': C.cmdDocumentUpdate,
  'document rm': C.cmdDocumentRm,
  accounts: C.cmdAccounts, 'account add': C.cmdAccountAdd,
  'account update': C.cmdAccountUpdate, 'account rm': C.cmdAccountRm,
  skr: C.cmdSkr, 'skr add': C.cmdSkrAdd, 'skr update': C.cmdSkrUpdate, 'skr rm': C.cmdSkrRm,
  contacts: C.cmdContacts, 'contact show': C.cmdContactShow,
  'contact add': C.cmdContactAdd, 'contact update': C.cmdContactUpdate, 'contact rm': C.cmdContactRm,
  categories: C.cmdCategories, category: C.cmdCategories, 'category list': C.cmdCategories,
  'category add': C.cmdCategoryAdd, 'category rm': C.cmdCategoryRm,
  articles: C.cmdArticles, 'article add': C.cmdArticleAdd,
  'article update': C.cmdArticleUpdate, 'article rm': C.cmdArticleRm,
  invoices: C.cmdInvoices, 'invoice show': C.cmdInvoiceShow,
  'invoice add': C.cmdInvoiceAdd, 'invoice update': C.cmdInvoiceUpdate,
  'invoice finalize': C.cmdInvoiceFinalize, 'invoice rm': C.cmdInvoiceRm,
  'invoice send': C.cmdInvoiceSend, 'invoice payment add': C.cmdInvoicePaymentAdd,
  'invoice pdf': (a, c) => C.cmdInvoiceFile(a, c, 'pdf'), 'invoice xml': (a, c) => C.cmdInvoiceFile(a, c, 'xml'),
  quotes: (a, c) => C.cmdInvoices(a, c, 'quote'),
  'quote add': (a, c) => C.cmdInvoiceAdd(a, c, 'quote'),
  'quote convert': C.cmdQuoteConvert, 'quote rm': (a, c) => C.cmdInvoiceRm(a, c, 'quote'),
  reminders: C.cmdReminders, 'reminder add': C.cmdReminderAdd,
  assets: C.cmdAssets, 'asset add': C.cmdAssetAdd,
  'asset update': C.cmdAssetUpdate, 'asset rm': C.cmdAssetRm, 'asset schedule': C.cmdAssetSchedule,
  worktime: C.cmdWorktime, 'worktime add': C.cmdWorktimeAdd, 'worktime rm': C.cmdWorktimeRm, 'worktime pdf': C.cmdWorktimePdf,
  trips: C.cmdTrips, 'trips last': (a, c) => C.cmdTrips(a, c, 'last'),
  'trip add': C.cmdTripAdd, 'trip rm': C.cmdTripRm,
  dashboard: C.cmdDashboard, euer: C.cmdEuer, 'open-items': C.cmdOpenItems,
  'import wiso': C.cmdImportWiso, 'export datev': C.cmdExportDatev, 'export db': C.cmdExportDb,
  'tokens create': C.cmdTokensCreate, 'tokens ls': C.cmdTokensLs, 'tokens revoke': C.cmdTokensRevoke,
  'number-ranges': C.cmdNumberRanges,
  'number-ranges list': (a, c) => C.cmdNumberRanges(a, c, 'list'),
  'number-ranges ensure': (a, c) => C.cmdNumberRanges(a, c, 'ensure'), setup: C.cmdSetup,
  'quote update': (a, c) => C.cmdInvoiceUpdate(a, c, 'quote'),
  ...Object.fromEntries(Object.keys(EXTRA_ROUTES).map((command) => [command, (a, c) => runExtra(command, a, c)])),
};

const LOCAL_COMMANDS = ['config', 'config get', 'config set', 'auth login', 'auth whoami', 'auth logout', 'health'];
const HELP = { booking: C.BOOKING_HELP, document: C.DOCUMENT_HELP, account: C.ACCOUNT_HELP, contact: C.CONTACT_HELP, category: C.CATEGORY_HELP, article: C.ARTICLE_HELP, invoice: C.INVOICE_HELP, quote: C.QUOTE_HELP, reminder: C.REMINDERS_HELP, asset: C.ASSET_HELP, worktime: C.WORKTIME_HELP, trips: C.TRIPS_HELP, trip: C.TRIP_HELP, import: C.IMPORT_HELP, export: C.EXPORT_HELP, tokens: C.TOKENS_HELP, 'number-ranges': C.NUMBER_RANGES_HELP, setup: C.SETUP_HELP };
HELP.closing = CLOSING_HELP;
HELP.closings = CLOSING_HELP;
HELP.closecalc = CLOSING_HELP;
const GLOBAL = ['instance', 'json', 'help', 'h'];

function print(ctx, data, text) { C.emit(ctx, text ?? JSON.stringify(data, null, 2), data); }
function commandHelp(group, mainHelp) {
  const commands = [...LOCAL_COMMANDS, ...Object.keys(HANDLERS)].filter((name) => name === group || name.startsWith(`${group} `));
  return [HELP[group] ?? (group === 'auth' || group === 'config' ? mainHelp : `vibe-accounting ${group}`), ...commands.map((name) => {
    const flags = C.COMMAND_FLAGS[name] ?? (EXTRA_ROUTES[name] ? extraFlags(EXTRA_ROUTES[name]) : GLOBAL);
    return `\n${name}: ${[...new Set(flags)].map((f) => `--${f}`).join(' ')}`;
  })].join('\n');
}


async function local(command, args, ctx) {
  if (command === 'config set') {
    if (args._positional.length !== 2 || args._positional[0] !== 'instance') throw new UsageError('config set instance <url>');
    const instance = validateInstance(args._positional[1]);
    saveConfig({ ...loadConfig(), instance });
    return print(ctx, { ok: true, instance }, `Instanz gespeichert: ${instance}`);
  }
  if (command === 'config' || command === 'config get') {
    const instance = resolveInstance(args.instance);
    const tokens = Object.entries(listInstances()).map(([host, entry]) => ({ host, key: redact(entry.apiKey), ...(entry.email ? { email: entry.email } : {}) }));
    return print(ctx, { instance, tokens }, `Instanz: ${instance ?? '(nicht gesetzt)'}\n${tokens.map((t) => `${t.host}: ${t.key}`).join('\n')}`);
  }
  const instance = assertInstance(args.instance);
  if (command === 'health') {
    const result = await health(instance);
    if (!result.ok) throw new ApiError('Instanz nicht erreichbar oder nicht gesund', result.status, result.body);
    return print(ctx, { instance, ...result }, `✓ ${instance}: API gesund`);
  }
  if (command === 'auth login') {
    const token = args.token;
    if (typeof token !== 'string' || !/^va_[a-f0-9]{48}$/.test(token)) throw new UsageError('--token muss exakt va_ gefolgt von 48 Hex-Zeichen enthalten');
    const check = await health(instance);
    if (!check.ok) throw new ApiError('Instanz nicht gesund. Token nicht gespeichert.', check.status, check.body);
    await request(instance, { path: '/v1/stats', token });
    saveApiKey(instance, token);
    saveConfig({ ...loadConfig(), instance });
    return print(ctx, { ok: true, instance, key: redact(token) }, `✓ API-Token und Instanz für ${instanceKey(instance)} gespeichert`);
  }
  if (command === 'auth logout') {
    const removed = deleteApiKey(instance);
    return print(ctx, { ok: true, instance, removed }, removed ? `✓ Token für ${instanceKey(instance)} entfernt` : 'Kein Token gespeichert');
  }
  const entry = getInstanceEntry(instance);
  if (!entry?.apiKey) throw new UsageError('Kein API-Token gespeichert. auth login verwenden.');
  const stats = await request(instance, { path: '/v1/stats', token: entry.apiKey });
  return print(ctx, { ok: true, instance, key: redact(entry.apiKey), stats }, `✓ Token für ${instanceKey(instance)} gültig: ${redact(entry.apiKey)}`);
}

export async function run(argv, mainHelp) {
  const { flags, positional } = parseArgs(argv);
  const ctx = { json: flags.json === true };
  if (!positional.length || positional[0] === 'help') {
    validateFlags('help', flags, GLOBAL);
    const help = `${mainHelp}\n\nWeitere Befehle: ${Object.keys(HANDLERS).join(', ')}`;
    return print(ctx, { help }, help);
  }
  const keys = [...LOCAL_COMMANDS, ...Object.keys(HANDLERS), ...Object.keys(C.COMMAND_FLAGS)].sort((a, b) => b.split(' ').length - a.split(' ').length);
  const command = keys.find((k) => k.split(' ').every((v, i) => positional[i] === v));
  if (!command && (flags.help || flags.h) && (HELP[positional[0]] || ['auth', 'config'].includes(positional[0]) || Object.keys(HANDLERS).some((key) => key.startsWith(`${positional[0]} `)))) {
    validateFlags(positional[0], flags, GLOBAL);
    const help = commandHelp(positional[0], mainHelp);
    return print(ctx, { help }, help);
  }
  if (!command) throw new UsageError(`Unbekannter Befehl: ${positional.join(' ')}. --help verwenden.`);
  const allowed = C.COMMAND_FLAGS[command] ?? (EXTRA_ROUTES[command] ? extraFlags(EXTRA_ROUTES[command]) : undefined) ?? (command.startsWith('config') ? GLOBAL : command === 'category' ? C.COMMAND_FLAGS.categories : command === 'trips last' ? [...GLOBAL, 'driver'] : GLOBAL);
  validateFlags(command, flags, allowed);
  flags._positional = positional.slice(command.split(' ').length);
  const maxPos = command === 'config set' ? 2 : (allowed.includes('id') || allowed.includes('file')) ? 1 : 0;
  if (flags._positional.length > maxPos) throw new UsageError(`Unerwartetes Argument: ${flags._positional.join(' ')}`);
  if (flags._positional.length && flags.id !== undefined && command !== 'config set') throw new UsageError('ID entweder positional oder mit --id angeben');
  if (flags.help || flags.h) {
    const help = commandHelp(command.split(' ')[0], mainHelp);
    return print(ctx, { help }, help);
  }
  if (LOCAL_COMMANDS.includes(command)) return local(command, flags, ctx);
  if (!HANDLERS[command]) throw new UsageError(`Unvollständiger Befehl: ${command}`);
  return HANDLERS[command](flags, ctx);
}

export function reportError(error, json) {
  const status = error instanceof ApiError ? error.status : undefined;
  const body = error instanceof ApiError && error.body && typeof error.body === 'object' ? error.body : {};
  const code = error instanceof UsageError ? 'usage_error' : status === 0 ? 'connection_error' : typeof body.error === 'string' ? body.error : status ? `api_error_${status}` : 'error';
  const result = { error: code, detail: error instanceof Error ? error.message : String(error), ...(status !== undefined ? { status } : {}) };
  for (const name of ['unknown_fields', 'valid_fields']) if (Array.isArray(body[name])) result[name] = body[name];
  if (Array.isArray(body.blocking_issues)) result.blocking_issues = body.blocking_issues.filter((item) => item && typeof item.code === 'string' && typeof item.action === 'string').map((item) => ({ code: item.code, action: item.action, ...(Array.isArray(item.ids) ? { ids: item.ids.filter((id) => typeof id === 'string') } : {}) }));
  const output = json ? `${JSON.stringify(result, null, 2)}\n` : `✗ ${result.detail}\n`;
  process.stderr.write(output.replace(/\bva(?:i)?_[a-zA-Z0-9_]+/g, "[redacted]"));
  process.exitCode = 1;
}
