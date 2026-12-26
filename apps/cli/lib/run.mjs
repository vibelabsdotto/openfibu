import * as C from './commands.mjs';
import { EXTRA_ROUTES, runExtra } from './extra-commands.mjs';
import { CAPTURE_POLICY_ACCESS, CLOSING_HELP, controlIssueLines, INVOICE_PDF_HELP, TAX_SUPPLEMENT_HELP, TAX_SUPPLEMENT_DRAFT_HELP, missingSellerTaxId, MISSING_SELLER_TAX_ID_HINT } from './financial-commands.mjs';
import { parseArgs, validateFlags } from './args.mjs';
import { ApiError, UsageError, assertInstance, health, request, validateInstance, withTransportOptions } from './client.mjs';
import { changeContext, getContext, listContexts, resolveSelection, tokenProvenance, deleteApiKey, getApiKey, getInstanceEntry, instanceKey, listInstances, loadConfig, redact, saveApiKey, saveConfig } from './config.mjs';
import { aliasesFor, buildCatalog, completionScript, GLOBAL_FLAGS, leafHelp, llmsDocs, LOCAL_FLAGS, permissionText, VERSION } from './catalog.mjs';
import { readLoginToken } from './token-input.mjs';
import { INVOICE_TEMPLATE_HELP } from './invoice-template-commands.mjs';
import { requiredFieldLines } from './invoice-inputs.mjs';
import { MONTHLY_SERVICE_HELP } from './invoice-monthly-commands.mjs';
import { REMINDER_HELP } from './reminder-commands.mjs';
import { NONPROFIT_HELP } from './nonprofit-commands.mjs';
import { PERIOD_HELP } from './period-commands.mjs';
import { ANNUAL_CLOSING_HELP } from './annual-closing-commands.mjs';
import { OVERVIEW_HELP } from './overview-commands.mjs';
import { ADMIN_HELP } from './admin-commands.mjs';
import { COMPANY_HELP } from './company-commands.mjs';
import { BANK_HELP } from './bank-commands.mjs';
import { APPROPRIATION_HELP, STATEMENTS_HELP } from './appropriation-commands.mjs';

export const HANDLERS = {
  bookings: C.cmdBookings,
  'booking show': C.cmdBookingShow, 'booking add': C.cmdBookingAdd,
  'booking update': C.cmdBookingUpdate, 'booking rm': C.cmdBookingRm,
  'booking reverse': C.cmdBookingReverse,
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
  'invoice correction send': C.cmdInvoiceCorrectionSend,
  'invoice pdf': (a, c) => C.cmdInvoiceFile(a, c, 'pdf'), 'invoice xml': (a, c) => C.cmdInvoiceFile(a, c, 'xml'),
  quotes: (a, c) => C.cmdInvoices(a, c, 'quote'),
  'quote add': (a, c) => C.cmdInvoiceAdd(a, c, 'quote'),
  'quote rm': (a, c) => C.cmdInvoiceRm(a, c, 'quote'),
  reminders: C.cmdReminders,
  assets: C.cmdAssets, 'asset add': C.cmdAssetAdd,
  'asset update': C.cmdAssetUpdate, 'asset rm': C.cmdAssetRm, 'asset schedule': C.cmdAssetSchedule,
  dashboard: C.cmdDashboard, euer: C.cmdEuer, 'open-items': C.cmdOpenItems,
  'token create': C.cmdTokensCreate, tokens: C.cmdTokensLs, 'token revoke': C.cmdTokensRevoke,
  'number-ranges': C.cmdNumberRanges,
  'number-ranges list': (a, c) => C.cmdNumberRanges(a, c, 'list'),
  'number-ranges ensure': (a, c) => C.cmdNumberRanges(a, c, 'ensure'), setup: C.cmdSetup,
  'quote update': (a, c) => C.cmdInvoiceUpdate(a, c, 'quote'),
  ...Object.fromEntries(Object.keys(EXTRA_ROUTES).map((command) => [command, (a, c) => runExtra(command, a, c)])),
};

export const ALIASES = aliasesFor(HANDLERS);
export const CATALOG = buildCatalog(HANDLERS, ALIASES);
const LOCAL_COMMANDS = Object.keys(LOCAL_FLAGS);
const HELP = { booking: C.BOOKING_HELP, document: C.DOCUMENT_HELP, account: C.ACCOUNT_HELP, contact: C.CONTACT_HELP, category: C.CATEGORY_HELP, article: C.ARTICLE_HELP, invoice: C.INVOICE_HELP, quote: C.QUOTE_HELP, reminder: C.REMINDERS_HELP, asset: C.ASSET_HELP, export: C.EXPORT_HELP, tokens: C.TOKENS_HELP, token: C.TOKENS_HELP, user: ADMIN_HELP, invitation: ADMIN_HELP, 'number-ranges': C.NUMBER_RANGES_HELP, setup: C.SETUP_HELP };
HELP['booking journal'] = CATALOG.commands.find((command) => command.name === 'booking journal').summary;
HELP['invoice tax-supplement'] = `${INVOICE_PDF_HELP}\n\n${TAX_SUPPLEMENT_HELP}`;
HELP['invoice tax-supplement draft'] = TAX_SUPPLEMENT_DRAFT_HELP;
HELP.closing = `${ANNUAL_CLOSING_HELP}\n\n${CLOSING_HELP}`;
HELP.bank = BANK_HELP;
HELP.company = COMPANY_HELP;
HELP['legal-forms'] = COMPANY_HELP;
HELP.appropriation = APPROPRIATION_HELP;
HELP.appropriations = APPROPRIATION_HELP;
HELP.report = STATEMENTS_HELP;
HELP['bank import'] = BANK_HELP;
HELP['invoice-template'] = INVOICE_TEMPLATE_HELP;
HELP['invoice service-event'] = MONTHLY_SERVICE_HELP;
HELP.closings = CLOSING_HELP;
HELP.closecalc = CLOSING_HELP;
HELP.reminder = `${C.REMINDERS_HELP}\n\n${REMINDER_HELP}`;
for (const group of ['sphere', 'reserve', 'donation', 'fee', 'plan']) HELP[group] = NONPROFIT_HELP;
HELP.period = `${PERIOD_HELP}\n${OVERVIEW_HELP}`;
HELP.dashboard = `${CATALOG.commands.find((command) => command.name === 'dashboard').summary}\n${OVERVIEW_HELP}`;
// Options the API rejects for this command; refuse before sending anything.
const LOCKED_OPTIONS = {
  'document update': { date: 'document_locked', number: 'document_locked' },
};
const GLOBAL = GLOBAL_FLAGS;
const ADMIN_COMMANDS = ['users', 'user invite', 'user update', 'invitations', 'invitation revoke', 'tokens', 'token create', 'token revoke'];
// Hints for user/invitation/token administration; the server message comes first.
const ADMIN_HINTS = {
  token_scope_exceeded: 'Der neue Token darf nur Scopes haben, die der aufrufende Token selbst hat. --scopes verkleinern oder den Token in der Web-Session unter /settings/tokens anlegen.',
  token_expiry_exceeded: 'Der neue Token darf nicht später ablaufen als der aufrufende. Ohne Angabe gelten 30 Tage: --expires-in-days höchstens mit der in der Meldung genannten Zahl Tage wählen. Einen unbefristeten Token (--no-expiry) kann nur ein unbefristeter Token oder die Web-Session anlegen.',
  owner_only: 'Nur Inhaber verwalten Benutzer, Einladungen und fremde Tokens. Den Token eines Inhabers verwenden.',
  cannot_change_self: 'Die eigene Inhaberrolle lässt sich mit dem eigenen Token oder der eigenen Session weder ändern noch sperren. Das muss ein anderer Inhaber tun.',
  last_owner: 'Der letzte aktive Inhaber kann weder herabgestuft noch gesperrt werden. Zuerst einen weiteren Inhaber einladen oder befördern.',
  user_exists: 'Für diese E-Mail gibt es schon einen Benutzer. Mit users prüfen; Rolle oder Sperre mit user update ändern.',
};

function print(ctx, data, text) { C.emit(ctx, text ?? JSON.stringify(data, null, 2), data); }
function commandHelp(group, mainHelp) {
  const commands = CATALOG.commands.filter((command) => command.name === group || command.name.startsWith(`${group} `));
  return [HELP[group] ?? (group === 'auth' || group === 'config' ? mainHelp : `openfibu ${group}`), ...commands.map((command) => `\n${command.name}: ${command.options.map((o) => `--${o.name}`).join(' ')}`)].join('\n');
}


async function local(command, args, ctx) {
  if (command === 'commands') return print(ctx, CATALOG, CATALOG.commands.map((c) => `${c.name}: ${c.summary}`).join('\n'));
  if (command === 'version') return print(ctx, { version: VERSION }, VERSION);
  if (command.startsWith('completion ')) return print(ctx, { shell: command.split(' ')[1], script: completionScript(CATALOG, command.split(' ')[1]) }, completionScript(CATALOG, command.split(' ')[1]).replace(/\n$/, ''));
  if (command === 'docs llms') return print(ctx, { content: llmsDocs(CATALOG, args.full === true) }, llmsDocs(CATALOG, args.full === true).replace(/\n$/, ''));
  if (command.startsWith('context ')) {
    const action = command.split(' ')[1];
    const name = args._positional[0];
    if (action === 'list') return print(ctx, { contexts: listContexts(args.scope) });
    if (action === 'show') {
      if (!name && args.scope) throw new UsageError('context show --scope benötigt einen Kontextnamen');
      const selection = name ? { ...getContext(name, args.scope), context: name, source: 'context-name' } : resolveSelection(args.instance, args.context);
      return print(ctx, selection);
    }
    return print(ctx, changeContext(action, name, args.scope, args.url));
  }
  if (command === 'doctor') {
    const selection = ctx.selection;
    const instance = selection.instance ? validateInstance(selection.instance) : null;
    const token = tokenProvenance(instance);
    if (!instance) return print(ctx, { ...selection, health: { ok: false, state: 'unconfigured' }, token });
    const check = await health(instance);
    if (token.state === 'stored') {
      try { await request(instance, { path: '/v1/stats', token: getApiKey(instance) }); token.state = 'valid'; token.status = 200; }
      catch (error) {
        if (!(error instanceof ApiError)) throw error;
        token.status = error.status;
        token.state = error.status === 401 ? 'invalid' : error.status === 403 ? 'forbidden' : 'unknown';
      }
    }
    return print(ctx, { ...selection, health: { ok: check.ok, status: check.status }, token });
  }
  if (command === 'config set') {
    if (args._positional.length !== 2 || args._positional[0] !== 'instance') throw new UsageError('config set instance <url>');
    const instance = validateInstance(args._positional[1]);
    const config = { ...loadConfig(), instance };
    delete config.context;
    saveConfig(config);
    return print(ctx, { ok: true, instance }, `Instanz gespeichert: ${instance}`);
  }
  if (command === 'config' || command === 'config get') {
    const selection = ctx.selection;
    const instance = selection.instance;
    const tokens = Object.entries(listInstances()).map(([host, entry]) => ({ host, key: redact(entry.apiKey), ...(entry.email ? { email: entry.email } : {}) }));
    return print(ctx, { ...selection, tokens, token: tokenProvenance(instance) }, `Instanz: ${instance ?? '(nicht gesetzt)'}\n${tokens.map((t) => `${t.host}: ${t.key}`).join('\n')}`);
  }
  const instance = assertInstance(args.instance);
  if (command === 'health') {
    const result = await health(instance);
    if (!result.ok) throw new ApiError('Instanz nicht erreichbar oder nicht gesund', result.status, result.body);
    return print(ctx, { instance, ...result }, `✓ ${instance}: API gesund`);
  }
  if (command === 'auth login') {
    const token = await readLoginToken(args);
    const check = await health(instance);
    if (!check.ok) throw new ApiError('Instanz nicht gesund. Token nicht gespeichert.', check.status, check.body);
    await request(instance, { path: '/v1/stats', token });
    saveApiKey(instance, token);
    // Context selection is per invocation and must not replace an active context.
    if (!ctx.selection.context) {
      const config = { ...loadConfig(), instance };
      delete config.context;
      saveConfig(config);
    }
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
  if (positional[0] === 'booking' && (positional[1] === 'post' || (['add', 'update', 'entry'].includes(positional[1]) && flags.status === 'posted'))) throw new ApiError('Festschreibung nur mit period preview und period lock.', 409, { error: 'use_period_lock' });
  if (flags.instance !== undefined && flags.context !== undefined) throw new UsageError('--instance und --context dürfen nicht gemeinsam verwendet werden');
  if (flags.version === true) {
    validateFlags('version', flags, GLOBAL);
    if (positional.length) throw new UsageError('--version ohne Befehl verwenden');
    return print(ctx, { version: VERSION }, VERSION);
  }
  if (positional[0] === 'help') { positional.shift(); flags.help = true; }
  if (!positional.length) {
    validateFlags('help', flags, GLOBAL);
    const help = `${mainHelp}\n\nWeitere Befehle: ${CATALOG.commands.map((c) => c.name).join(', ')}`;
    return print(ctx, { help }, help);
  }
  const keys = CATALOG.commands.map((c) => c.name).sort((a, b) => b.split(' ').length - a.split(' ').length);
  const invoked = keys.find((k) => k.split(' ').every((v, i) => positional[i] === v));
  const group = positional.join(' ');
  if ((flags.help || flags.h) && keys.some((key) => key.startsWith(`${group} `)) && (!invoked || invoked === group)) {
    validateFlags(group, flags, GLOBAL);
    const help = commandHelp(group, mainHelp);
    return print(ctx, { help }, help);
  }
  if (!invoked && C.COMMAND_FLAGS[group]) validateFlags(group, flags, C.COMMAND_FLAGS[group]);
  if (!invoked && group.startsWith('bank vivid')) throw new UsageError('bank vivid gibt es nicht mehr. Der Inhaber trägt den Vivid-Schlüssel einmal in der Web-App unter Einstellungen, Bankzugänge ein, danach holt openfibu bank sync auch die Vivid-Umsätze.');
  if (!invoked) throw new UsageError(`Unbekannter Befehl: ${positional.join(' ')}. --help verwenden.`);
  const command = ALIASES[invoked] ?? invoked;
  const metadata = CATALOG.commands.find((c) => c.name === invoked);
  const locked = Object.keys(LOCKED_OPTIONS[command] ?? {}).filter((name) => flags[name] !== undefined);
  if (locked.length) throw new UsageError(`${locked.map((name) => `--${name}`).join(' und ')}: Belegnummer und Belegdatum sind nach dem Upload gesperrt (API 409 document_locked). Nichts gesendet. Einen falsch erfassten Beleg, soweit zulässig, mit document rm entfernen und neu hochladen.`);
  const allowed = metadata.options.map((o) => o.name);
  validateFlags(command, flags, allowed);
  flags._positional = positional.slice(invoked.split(' ').length);
  if (flags._positional.length > metadata.positionals.length) throw new UsageError(`Unerwartetes Argument: ${flags._positional.join(' ')}`);
  if (flags._positional.length && flags.id !== undefined && command !== 'config set') throw new UsageError('ID entweder positional oder mit --id angeben');
  if (flags.help || flags.h) {
    const help = leafHelp(metadata);
    return print(ctx, { help, command: metadata }, help);
  }
  // Resolve once for every HTTP adapter. Discovery and context administration stay offline,
  // even when the current selection is broken and needs repair.
  const needsSelection = !LOCAL_COMMANDS.includes(command) || ['config', 'config get', 'health', 'auth login', 'auth whoami', 'auth logout', 'doctor'].includes(command);
  if (needsSelection) {
    ctx.selection = resolveSelection(flags.instance, flags.context);
    if (ctx.selection.instance) flags.instance = validateInstance(ctx.selection.instance);
  }
  // All show/get/delete forms accept the same ID spelling as --id.
  if (flags._positional.length && allowed.includes('id')) {
    flags.id = flags._positional[0];
    flags._positional = [];
  }
  return withTransportOptions({ debug: flags.debug === true, timeoutMs: flags['timeout-ms'] ? Number(flags['timeout-ms']) : undefined }, async () => {
    if (LOCAL_COMMANDS.includes(command)) return local(command, flags, ctx);
    if (!HANDLERS[command]) throw new UsageError(`Unvollständiger Befehl: ${command}`);
    try {
      return await HANDLERS[command](flags, ctx);
    } catch (error) {
      if (error instanceof ApiError && command.startsWith('invoice tax-supplement draft ')) {
        const code = error.body?.error;
        const hints = {
          tax_supplement_version_conflict: 'Aktuellen Entwurf mit draft show zurücklesen. Änderungen vergleichen, check/preview erneut ausführen und nur nach neuer Entscheidung mit aktueller Version und neuer UUID schreiben. Keine automatische Anpassung.',
          idempotency_conflict: 'Ursprünglichen Auftrag mit draft command --idempotency-key <verwendete-uuid> lesen, dann den aktuellen Entwurf mit draft show. Schlüssel, Payload und erwartete Version nicht automatisch ersetzen.',
          tax_supplement_draft_finalized: 'Entwurf mit draft show lesen und finalized_supplement_id für den archivierten Beleg verwenden. Keine weitere Bearbeitung und kein Versand mit der Entwurfs-ID.',
          tax_supplement_draft_exists: 'Vorhandenen Entwurf mit draft list/show lesen, keine zweite Anlage versuchen.',
          tax_supplement_exists: 'Vorhandene finale Ergänzung mit invoice tax-supplement list/show lesen, keine zweite Ergänzung anlegen.',
        };
        if (hints[code]) error.message += `\n${hints[code]}`;
        if (['POST', 'PUT'].includes(EXTRA_ROUTES[command]?.method) && (error.status === 0 || error.status >= 500 || code === 'invalid_response')) {
          error.message += '\nSchreibausgang unklar. Zuerst invoice tax-supplement draft command <invoice-id> --idempotency-key <verwendete-uuid> --json auf derselben Instanz lesen, danach draft show und bei Finalisierung finale show. null beweist keinen fehlenden laufenden Auftrag. Keinen neuen Schlüssel und keine neue Version automatisch wählen; allenfalls den unveränderten vollständigen Auftrag bewusst wiederholen.';
        }
      }
      if (error instanceof ApiError && [400, 422].includes(error.status) && ['invoice finalize', 'invoice send'].includes(command) && flags.force !== true && missingSellerTaxId(error.body)) {
        error.message += `\n${MISSING_SELLER_TAX_ID_HINT}`;
      }
      if (error instanceof ApiError && error.status === 400 && ['invoice finalize', 'invoice send'].includes(command) && flags.force === true && error.body?.error === 'force_requires_pdf') {
        error.message += '\nBei fehlender Verkäufer-Steuerkennung unterstützt --force nur den ausdrücklich gewählten PDF-Weg. --invoice-format pdf, --business-case domestic-standard und --recipient-consent true nur bei tatsächlich passendem Geschäftsfall und vorhandener Zustimmung wählen. --force ersetzt keinen Nachweis und keine gesetzliche Ausnahme. Kein automatischer Formatwechsel oder erneuter Versuch.';
      }
      if (error instanceof ApiError && error.status === 409 && error.body?.error === 'stale_record' && ['contact update', 'article update'].includes(command)) {
        error.message += `\nDer Datensatz wurde seit dem Lesen geändert. ${command === 'contact update' ? 'contact show' : 'article show'} --id <id> --json neu lesen, Änderung prüfen und mit dem aktuellen ${command === 'contact update' ? 'updated_at' : 'version'} erneut senden.`;
      }
      if (error instanceof ApiError && ADMIN_COMMANDS.includes(command)) {
        const code = error.body?.error;
        const hint = code === 'insufficient_scope' && metadata.permissions ? `Dieser Befehl braucht ${permissionText(metadata.permissions)}. Bestehende Tokens werden nicht hochgestuft; einen passenden Token in der Web-Session unter /settings/tokens oder mit token create eines Inhaber-Tokens anlegen.` : code === 'not_found' && command === 'invitation revoke' ? 'Keine offene Einladung mit dieser ID. Mit invitations prüfen.' : ADMIN_HINTS[code];
        if (hint) error.message += `${typeof error.body.message === 'string' && error.body.message ? `\n${error.body.message}` : ''}\n${hint}`;
      }
      if (error instanceof ApiError && error.status === 403) {
        const code = error.body?.error;
        if (command === 'booking capture-policy add' && ['insufficient_scope', 'owner_only'].includes(code)) {
          error.message += `\n${CAPTURE_POLICY_ACCESS}`;
        } else if (['booking capture-policy', 'booking controls'].includes(command) && code === 'insufficient_scope') {
          error.message += '\nLesen benötigt den Token-Scope read. Einen neuen Token mit read in der Web-Session unter /settings/tokens der zugehörigen Web-Instanz oder mit token create eines Inhaber-Tokens anlegen und mit auth login --token-file <private-datei> --instance <ziel-url> anmelden.';
        } else if (code === 'insufficient_scope' && ['reminder preview', 'booking settle preview', 'invoice preview', 'quote preview'].includes(command)) {
          error.message += '\nDie Vorschau schreibt nichts, ist aber ein POST: Der Token braucht den Scope write.';
        }
      }
      throw error;
    }
  });
}

export function reportError(error, json) {
  const status = error instanceof ApiError ? error.status : undefined;
  const body = error instanceof ApiError && error.body && typeof error.body === 'object' ? error.body : {};
  const code = error instanceof UsageError ? 'usage_error' : status === 0 ? 'connection_error' : typeof body.error === 'string' ? body.error : status ? `api_error_${status}` : 'error';
  const result = { error: code, detail: error instanceof Error ? error.message : String(error), ...(status !== undefined ? { status } : {}) };
  for (const name of ['unknown_fields', 'valid_fields']) if (Array.isArray(body[name])) result[name] = body[name];
  // Keep only known diagnostic fields. Control issues carry `action`; bank/tax
  // admission issues carry the server's fixed `message` (e.g. bank_allocation_blocked).
  for (const name of ['blocking_issues', 'warning_issues']) if (Array.isArray(body[name])) result[name] = body[name].filter((item) => item && typeof item.code === 'string' && (typeof item.action === 'string' || typeof item.message === 'string')).map((item) => ({ code: item.code, ...(typeof item.action === 'string' ? { action: item.action } : { message: item.message }), ...(Array.isArray(item.ids) ? { ids: item.ids.filter((id) => typeof id === 'string') } : {}) }));
  if (['period_lock_blocked', 'period_lock_changed'].includes(body.error)) {
    for (const name of ['blocking_issues', 'warning_issues']) if (Array.isArray(body[name])) result[name] = body[name].filter((item) => item && typeof item.id === 'string' && typeof item.code === 'string' && typeof item.message === 'string').map(({ id, code, message }) => ({ id, code, message }));
  }
  // UStVA/ELSTER: keep the API's user-facing message and the supported years (form-years.ts).
  const ustvaCodes = ['official_form_unavailable', 'elster_schema_unavailable', 'tax_state_unsupported', 'bad_period', 'own_company_ambiguous', 'ustva_blocked', 'contains_drafts'];
  if (ustvaCodes.includes(body.error)) {
    for (const name of ['message', 'reason', 'year', 'supported_years', 'supported_schema', 'supported', 'checked_at', 'blocking_reasons', 'candidates']) if (body[name] !== undefined) result[name] = body[name];
  }
  if (body.error === 'stale_record') result.server_response = body;
  if (['invoice_required_fields', 'missing_service_timing', 'idempotency_conflict'].includes(body.error) || (typeof body.error === 'string' && body.error.startsWith('tax_supplement_'))) {
    // Keep API diagnostics intact for agents, including fields added by the server.
    // The existing token redaction still applies to all stderr output below.
    result.server_response = body;
    if (typeof body.error === 'string' && body.error.startsWith('tax_supplement_')) {
      for (const name of ['blocking_issues', 'warning_issues']) if (Array.isArray(body[name])) result[name] = body[name].filter((item) => item && typeof item.code === 'string').map((item) => ({ code: item.code, ...(typeof item.action === 'string' ? { action: item.action } : {}) }));
    }
    if (typeof body.stage === 'string') result.stage = body.stage;
    if (Array.isArray(body.fields)) result.fields = body.fields;
  }
  // Every wrong field with the text of the API.
  const fieldLines = [];
  if (result.fields === undefined && Array.isArray(body.fields)) {
    const known = body.fields.filter((item) => item && typeof item.field === 'string' && typeof item.message === 'string');
    if (known.length) {
      result.fields = known.map(({ field, code: reason, message }) => ({ field, ...(typeof reason === 'string' ? { code: reason } : {}), message }));
      fieldLines.push(...known.map((item) => `  ${item.field}: ${item.message}`));
    }
  }
  const timingError = body.error === 'missing_service_timing' || (body.error === 'invoice_required_fields' && Array.isArray(body.fields) && body.fields.some((field) =>
    typeof field?.path === 'string' && /^(document_settings\.service_timing(?:\.|$)|delivery_date$|service_period_(?:start|end)$|items\[\d+\]\.service_period_(?:start|end)$)/.test(field.path)));
  const timingLines = timingError ? [
    ...(typeof body.message === 'string' ? [body.message] : []),
    ...(typeof body.action === 'string' ? [body.action] : []),
    'Leistungszeitpunkt prüfen: date mit --delivery-date, range mit --service-period-start und --service-period-end, month mit document_settings.service_timing.month oder ausdrücklich issue_date.',
    'Zuerst invoice show <uuid> --json lesen. --document-settings enthält {"service_timing":{"mode":"…"}} samt übrigen gewünschten Dokumenteinstellungen. Bei Moduswechsel nur inaktive Wurzelfelder ausdrücklich auf null setzen; Positionszeiträume getrennt prüfen.',
    'Korrektur mit invoice update <uuid> --expected-version <draft_version>. Fehlende tatsächliche Angaben erfragen, keine Daten erfinden. Eine zukünftige Abrechnung bestätigt keine Erbringung. Beispiele: invoice update --help.',
  ] : [];
  // Other API errors may carry a German message. Show it once, also in JSON.
  if (typeof body.message === 'string' && body.message && result.message === undefined) result.message = body.message;
  const serverMessage = typeof body.message === 'string' && body.message && !ustvaCodes.includes(body.error) && !timingError && !(body.error === 'bad_request' && fieldLines.length) && !result.detail.includes(body.message) ? body.message : undefined;
  if (body.error === 'idempotency_key_used' && typeof body.id === 'string') result.id = body.id;
  const issueLines = (title, issues) => ['period_lock_blocked', 'period_lock_changed'].includes(body.error)
    ? [title, ...issues.map((item) => `  ${item.id}: ${item.code}: ${item.message}`)]
    : controlIssueLines(title, issues);
  const ustvaLines = ustvaCodes.includes(body.error) ? [
    ...(typeof body.message === 'string' ? [body.message] : []),
    ...(Array.isArray(body.supported_years) ? [`Unterstützte Jahre: ${body.supported_years.join(', ')} (ustva cases --json)`] : []),
    ...(Array.isArray(body.supported) ? [`Unterstützt: ${body.supported.join(', ')}`] : []),
  ] : [];
  const output = json ? `${JSON.stringify(result, null, 2)}\n` : [
    `✗ ${result.detail}`, ...(serverMessage ? [serverMessage] : []), ...ustvaLines, ...(fieldLines.length ? fieldLines : requiredFieldLines(result.fields)), ...timingLines,
    ...(result.blocking_issues ? issueLines('Blocker [blocking_issues]', result.blocking_issues) : []),
    ...(result.warning_issues ? issueLines('Interne Hinweise [warning_issues, nicht blockierend]', result.warning_issues) : []),
  ].join('\n') + '\n';
  process.stderr.write(output.replace(/\bva(?:i)?_[a-zA-Z0-9_]+/g, "[redacted]"));
  process.exitCode = 1;
}
