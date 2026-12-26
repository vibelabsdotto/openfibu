import fs from 'node:fs';
import { PERIOD_ROUTES, runPeriod } from './period-commands.mjs';
import { ApiError, assertInstance, connect, download, request, UsageError } from './client.mjs';
import { booleanFlag, decimalFlag, integerFlag, jsonFlag } from './fields.mjs';
import { FINANCIAL_ROUTES, bookingControlsText, closingText, runCloseCalculators, validateFinancial } from './financial-commands.mjs';
import { BOOKING_TAX_FLAGS, bookingTaxLines, copyBookingTax, taxCasesText, validateBookingFilters, writeBooking } from './booking-tax.mjs';
import { INVOICE_TEMPLATE_ROUTES, runInvoiceTemplate } from './invoice-template-commands.mjs';
import { MONTHLY_SERVICE_ROUTES, runMonthlyService } from './invoice-monthly-commands.mjs';
import { removeWorkflowRecord } from './workflow-removal.mjs';
import { BOOKING_ROUTES, runBooking } from './booking-commands.mjs';
import { SETTLE_ROUTES, runSettle } from './settle-commands.mjs';
import { TAX_SUPPLEMENT_BATCH_ROUTES, runTaxSupplementBatch } from './tax-supplement-commands.mjs';
import { REMINDER_ROUTES, runReminder } from './reminder-commands.mjs';
import { ANNUAL_CLOSING_ROUTES, runAnnualClosing } from './annual-closing-commands.mjs';
import { OVERVIEW_ROUTES, runOverview } from './overview-commands.mjs';
import { COMPANY_TAX_ROUTES, runCompanyTax } from './company-tax-commands.mjs';
import { ADMIN_ROUTES, runAdmin } from './admin-commands.mjs';
import { COMPANY_ROUTES, runCompany } from './company-commands.mjs';
import { BANK_ROUTES, runBank } from './bank-commands.mjs';
import { APPROPRIATION_ROUTES } from './appropriation-commands.mjs';
import { NONPROFIT_ROUTES, runNonprofit } from './nonprofit-commands.mjs';

// Additional adapters share only transport/field copying, never accounting logic.
export const EXTRA_ROUTES = {
  ...FINANCIAL_ROUTES,
  ...PERIOD_ROUTES,
  ...INVOICE_TEMPLATE_ROUTES,
  ...MONTHLY_SERVICE_ROUTES,
  ...SETTLE_ROUTES,
  ...BOOKING_ROUTES,
  ...TAX_SUPPLEMENT_BATCH_ROUTES,
  ...REMINDER_ROUTES,
  ...OVERVIEW_ROUTES,
  ...ANNUAL_CLOSING_ROUTES,
  ...COMPANY_TAX_ROUTES,
  ...ADMIN_ROUTES,
  ...BANK_ROUTES,
  ...COMPANY_ROUTES,
  ...APPROPRIATION_ROUTES,
  ...NONPROFIT_ROUTES,
  'booking tax-cases': { path: '/v1/bookings/tax-cases' },
  'booking journal': { path: '/v1/bookings/journal', query: ['search', 'lifecycle', 'from', 'to', 'coa', 'origin', 'currency', 'page', 'limit', 'sort', 'direction', 'archived'] },
  'booking journal show': { path: '/v1/bookings/journal/:id' },
  'booking capital preview': { path: '/v1/bookings/:id/capital-classification/preview' },
  'booking capital show': { path: '/v1/bookings/:id/capital-classification' },
  'booking capital classify': { method: 'POST', path: '/v1/bookings/:id/capital-classification', fields: ['document-id', 'reason', 'expected-fingerprint'], required: ['document-id', 'reason', 'expected-fingerprint'] },
  'account history': { path: '/v1/bank-accounts/:id/history', query: ['page', 'limit'] },
  'category history': { path: '/v1/categories/:id/history', query: ['page', 'limit'] },
  'contact history': { path: '/v1/contacts/:id/history', query: ['page', 'limit'] },
  'skr history': { path: '/v1/skr/:id/history', query: ['page', 'limit'] },
  'ustva cases': { path: '/v1/ustva/cases' },
  filings: { path: '/v1/filings', query: ['page', 'limit', 'kind', 'period', 'method', 'archived'] },
  'filing show': { path: '/v1/filings/:id' },
  'filing rm': { method: 'DELETE', path: '/v1/filings/:id' },
  'filing add': { method: 'POST', path: '/v1/filings', fields: ['kind', 'period', 'method', 'reason', 'replaces-id', 'expected-snapshot-hash'], required: ['kind', 'period', 'method', 'reason'] },
  'filing event add': { method: 'POST', path: '/v1/filings/:id/events', fields: ['type', 'document-id', 'reference', 'note', 'expected-snapshot-hash'], required: ['type', 'document-id', 'reference', 'note'] },
  'invoice correction show': { path: '/v1/invoices/:id/correction' },
  'invoice correction pdf': { path: '/v1/invoices/:id/correction/pdf', download: true },
  'invoice correction xml': { path: '/v1/invoices/:id/correction/xrechnung', download: true },
  'asset depreciate': { method: 'POST', path: '/v1/assets/:id/depreciations', fields: ['year'], required: ['year'], integers: ['year'] },
  'user accept-invitation': { method: 'POST', path: '/v1/users/accept-invitation', fields: ['token', 'password-file'], required: ['token', 'password-file'], public: true },
  stats: { path: '/v1/stats' },
  'account show': { path: '/v1/bank-accounts/:id' },
  'skr show': { path: '/v1/skr/:id' },
  'category show': { path: '/v1/categories/:id' },
  'category update': { method: 'PUT', path: '/v1/categories/:id', fields: ['name', 'parent-id', 'kind'] },
  'article show': { path: '/v1/articles/:id' },
  'asset show': { path: '/v1/assets/:id' },
  'asset-categories': { path: '/v1/asset-categories' },
  'asset-category show': { path: '/v1/asset-categories/:id' },
  'reminder show': { path: '/v1/reminders/:id' },
  'reminder update': { method: 'PUT', path: '/v1/reminders/:id', fields: ['level', 'sent-at', 'notes'], integers: ['level'] },
  'reminder rm': { method: 'DELETE', path: '/v1/reminders/:id' },
  'document download': { path: '/v1/documents/:id/file', download: true },
  'booking entry add': { method: 'POST', path: '/v1/bookings/:id/entries', fields: ['amount', 'date', 'tax-date', 'coa', 'counter-coa', 'tax-amount', ...BOOKING_TAX_FLAGS, 'status', 'currency', 'contact', 'category', 'document-number', 'doc-number', 'iban', 'notes', 'rationale', 'document-id', 'sphere'], required: ['amount'], map: { amount: 'amount_eur', date: 'booking_date', coa: 'coa_id', 'counter-coa': 'counter_coa_id', 'tax-amount': 'tax_amount_eur', contact: 'contact_id', category: 'category_id', 'document-number': 'document_number', 'doc-number': 'document_number', iban: 'foreign_iban' } },
  'invoice convert': { method: 'POST', path: '/v1/invoices/:id/convert' },
  'invoice payment matches': { path: '/v1/invoices/payment-matches', query: ['bank-id'] },
  'invoice payment apply-match': { method: 'POST', path: '/v1/invoices/payment-matches/apply', fields: ['bank-id'], required: ['bank-id'] },
  'quote show': { path: '/v1/quotes/:id' },
  'quote convert': { method: 'POST', path: '/v1/quotes/:id/convert' },
  'number-ranges show': { path: '/v1/number-ranges/:id' },
  'number-ranges add': { method: 'POST', path: '/v1/number-ranges', fields: ['kind', 'prefix', 'letter', 'year', 'current'], required: ['kind'], integers: ['year', 'current'] },
  'number-ranges update': { method: 'PUT', path: '/v1/number-ranges/:id', fields: ['prefix', 'letter', 'year', 'current'], integers: ['year', 'current'] },
  'number-ranges rm': { method: 'DELETE', path: '/v1/number-ranges/:id' },
  'number-ranges next': { path: '/v1/number-ranges/next', query: ['kind'], required: ['kind'] },
  periods: { path: '/v1/periods' },
  'period unlock': { method: 'POST', path: '/v1/periods/:period/unlock', fields: ['reason', 'note'], required: ['reason'] },
  'report trial-balance': { path: '/v1/reports/trial-balance', query: ['as-of', 'include-drafts'], queryMap: { 'include-drafts': 'include_drafts' }, required: ['as-of'] },
  'report ledger': { path: '/v1/reports/ledger', query: ['account', 'from', 'to'], required: ['account', 'from', 'to'] },
  'report balance-sheet': { path: '/v1/reports/balance-sheet', query: ['as-of'], required: ['as-of'] },
  'report income-statement': { path: '/v1/reports/income-statement', query: ['from', 'to'], required: ['from', 'to'] },
  'report statutory-reserve': { path: '/v1/reports/statutory-reserve', query: ['year'], required: ['year'] },
  'report account-statement': { path: '/v1/reports/account-statement', query: ['as-of', 'format'], required: ['as-of'], optionalDownload: true },
  'report asset-register': { path: '/v1/reports/asset-register', query: ['year'], required: ['year'] },
  'ustva preview': { path: '/v1/ustva/preview', query: ['month', 'method'], required: ['month'] },
  'ustva export': { path: '/v1/ustva/export', query: ['month', 'method', 'format', 'tax-state', 'company-id', 'allow-drafts', 'corrected', 'include-kz83'], required: ['month'], download: true },
  'zm preview': { path: '/v1/zm/preview', query: ['period'], required: ['period'] },
  'zm export': { path: '/v1/zm/export', query: ['period', 'format', 'allow-drafts'], required: ['period'], download: true },
  'export z3': { path: '/v1/export/z3', download: true },
};

export function extraFlags(spec) {
  return ['instance', 'context', 'json', 'help', 'h', 'debug', 'timeout-ms', 'version', ...(spec.fields ?? []), ...(spec.query ?? []), ...Object.values(spec.params ?? {}), ...(spec.path.includes(':id') ? ['id'] : []), ...(spec.extraFlags ?? []), ...(spec.path.includes(':period') ? ['period'] : []), ...(spec.download || spec.optionalDownload ? ['out'] : [])];
}

export async function runExtra(command, args, ctx) {
  if (Object.hasOwn(PERIOD_ROUTES, command)) return runPeriod(command, args);
  if (Object.hasOwn(INVOICE_TEMPLATE_ROUTES, command)) return runInvoiceTemplate(command, args);
  if (Object.hasOwn(MONTHLY_SERVICE_ROUTES, command)) return runMonthlyService(command, args);
  if (Object.hasOwn(SETTLE_ROUTES, command)) return runSettle(command, args);
  if (Object.hasOwn(BOOKING_ROUTES, command)) return runBooking(command, args, ctx);
  if (Object.hasOwn(TAX_SUPPLEMENT_BATCH_ROUTES, command)) return runTaxSupplementBatch(command, args);
  if (Object.hasOwn(REMINDER_ROUTES, command)) return runReminder(command, args);
  if (Object.hasOwn(ANNUAL_CLOSING_ROUTES, command)) return runAnnualClosing(command, args, ctx);
  if (Object.hasOwn(OVERVIEW_ROUTES, command)) return runOverview(command, args, ctx);
  if (Object.hasOwn(COMPANY_TAX_ROUTES, command)) return runCompanyTax(command, args, ctx);
  if (Object.hasOwn(ADMIN_ROUTES, command)) return runAdmin(command, args, ctx);
  if (Object.hasOwn(BANK_ROUTES, command)) return runBank(command, args, ctx);
  if (Object.hasOwn(COMPANY_ROUTES, command)) return runCompany(command, args, ctx);
  if (Object.hasOwn(NONPROFIT_ROUTES, command)) return runNonprofit(command, args, ctx);
  const spec = EXTRA_ROUTES[command];
  const need = (name) => { const v = args[name]; if (typeof v !== 'string' || !v) throw new UsageError(`${command} benötigt --${name}`); return v; };
  for (const name of spec.required ?? []) need(name);
  const target = spec.path.replace(/:([a-zA-Z]+)/g, (_, name) => encodeURIComponent(args[spec.params?.[name] ?? name] ?? (name === 'id' ? args._positional[0] : undefined) ?? need(spec.params?.[name] ?? name)));
  const body = {};
  for (const name of spec.fields ?? []) if (args[name] !== undefined) {
    body[spec.map?.[name] ?? name.replaceAll('-', '_')] = spec.booleans?.includes(name) ? booleanFlag(args[name], name) : spec.integers?.includes(name) ? integerFlag(args[name], name) : spec.decimals?.includes(name) ? decimalFlag(args[name], name) : spec.json?.includes(name) ? jsonFlag(args[name], name) : args[name];
  }
  if (['PUT', 'PATCH'].includes(spec.method) && !Object.keys(body).length) throw new UsageError(`${command} benötigt mindestens ein Feld`);
  if (body.expected_snapshot_hash !== undefined && !/^[0-9a-f]{64}$/.test(body.expected_snapshot_hash)) throw new UsageError('--expected-snapshot-hash erwartet snapshot_hash unverändert (64 kleine Hexzeichen)');
  validateFinancial(spec, args, body);
  if (command === 'booking entry add') copyBookingTax(args, body, true);
  if (command === 'booking journal') validateBookingFilters(args);
  if (spec.contract === 'closing-calculate') return runCloseCalculators(args);
  if (command === 'user accept-invitation') {
    if (!/^vai_[0-9a-f]{64}$/.test(body.token)) throw new UsageError('Ungültiges Einladungstoken');
    const file = need('password-file');
    const info = fs.lstatSync(file);
    if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o077)) throw new UsageError('--password-file muss eine private reguläre Datei sein, Modus 0600');
    body.password = fs.readFileSync(file, 'utf8');
    delete body.password_file;
    if (body.password.length < 12 || body.password.length > 128) throw new UsageError('Passwort muss 12 bis 128 Zeichen enthalten');
  }
  const query = Object.fromEntries((spec.query ?? []).filter((name) => args[name] !== undefined).map((name) => [spec.queryMap?.[name] ?? name, name === 'archived' ? booleanFlag(args[name] === true ? 'true' : args[name], name) : args[name]]));
  if (spec.optionalDownload && args.format !== undefined && !['json', 'csv'].includes(args.format)) throw new UsageError('--format erwartet json oder csv');
  if (spec.optionalDownload && args.format === 'csv') need('out');
  if (spec.download) need('out');
  const { url, key } = spec.public ? { url: assertInstance(args.instance), key: undefined } : connect(args.instance);
  if (spec.download || (spec.optionalDownload && args.out)) {
    const result = await download(url, { path: target, query, token: key, out: args.out, verifySha256: spec.verifySha256 });
    process.stdout.write(ctx.json ? `${JSON.stringify(result, null, 2)}\n` : `✓ Gespeichert: ${result.out} (${result.bytes} Bytes)\n`);
    return;
  }
  const data = command === 'booking entry add'
    ? await writeBooking(url, { key, method: 'POST', path: target, body, parentId: args.id })
    : spec.method === 'DELETE'
      ? await removeWorkflowRecord(url, { path: target, id: args.id ?? args._positional[0], token: key })
      : await request(url, { method: spec.method ?? 'GET', path: target, query, ...(spec.fields ? { body } : {}), token: key });
  if (spec.contract?.startsWith('tax-supplement-draft-') && ['POST', 'PUT'].includes(spec.method)) {
    const finalized = spec.contract === 'tax-supplement-draft-finalize';
    const uuidShape = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const valid = data && typeof data === 'object' && !Array.isArray(data) &&
      typeof data.id === 'string' && uuidShape.test(data.id) && typeof data.invoice_id === 'string' &&
      data.invoice_id.toLowerCase() === args.id.toLowerCase() &&
      (!args['draft-id'] || data.id.toLowerCase() === args['draft-id'].toLowerCase()) &&
      Number.isSafeInteger(data.version) && data.version > 0 &&
      data.status === (finalized ? 'finalized' : 'draft') &&
      (finalized ? typeof data.finalized_supplement_id === 'string' && uuidShape.test(data.finalized_supplement_id) && typeof data.issue_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data.issue_date) && /^[a-f0-9]{64}$/.test(data.pdf_sha256) : data.finalized_supplement_id === null && data.issue_date === null && data.pdf_sha256 === null);
    // Missing/mismatched write results cannot prove success. Do not retry or infer an ID.
    if (!valid) throw new ApiError('API lieferte kein eindeutiges Ergänzungsentwurf-Ergebnis; Schreibausgang unklar', undefined, { error: 'invalid_response' });
  }
  if (command === 'booking tax-cases' && !ctx.json) {
    process.stdout.write(`${taxCasesText(data)}\n`);
    return;
  }
  if (command === 'booking controls' && !ctx.json) {
    process.stdout.write(`${bookingControlsText(data)}\n`);
    return;
  }
  if (['closing add', 'closing package', 'closing event add', 'closing show', 'closing get'].includes(command) && !ctx.json) {
    process.stdout.write(`${closingText(data)}\n`);
    return;
  }
  if (command === 'report trial-balance' && data?.excluded_drafts?.count) {
    const left = data.excluded_drafts;
    process.stderr.write(`Hinweis: ${left.count} ${left.count === 1 ? 'Entwurf zählt' : 'Entwürfe zählen'} nicht mit, zusammen ${left.amount_eur} EUR. Alle stehen in excluded_drafts.\n${left.reasons.map((reason) => `  ${reason.count}x ${reason.message}`).join('\n')}\n`);
  }
  // JSON keeps every producer field; readable nested JSON is the human fallback.
  if (command === 'booking entry add' && !ctx.json) process.stdout.write(`Split angelegt und zurückgelesen\n${bookingTaxLines(data?.booking ?? data)}\n`);
  process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
}
