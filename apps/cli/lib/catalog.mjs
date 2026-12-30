import fs from 'node:fs';
import { PERIOD_HELP } from './period-commands.mjs';
import { BOOKING_ROUTES, BULK_HELP, CENTS_HELP } from './booking-commands.mjs';
import { SETTLE_HELP } from './settle-commands.mjs';
import { TAX_SUPPLEMENT_BATCH_HELP } from './tax-supplement-commands.mjs';
import { REMINDER_HELP } from './reminder-commands.mjs';
import { ANNUAL_CLOSING_HELP, ANNUAL_CLOSING_ROUTES } from './annual-closing-commands.mjs';
import { OVERVIEW_HELP, PREVIEW_HELP } from './overview-commands.mjs';
import { COMPANY_TAX_HELP, COMPANY_TAX_ROUTES } from './company-tax-commands.mjs';
import { ARTICLE_ADD_HELP, BOOKING_STATUS_HELP, BOOKINGS_LIST_HELP, COMMAND_FLAGS, CONTACT_DETAILS_HELP } from './commands.mjs';
import { EXTRA_ROUTES, extraFlags } from './extra-commands.mjs';
import { BOOLEAN_FLAGS } from './args.mjs';
import { BOOKING_TAX_HELP, BOOKING_LIFECYCLES, TAX_RATE_STATUSES, INPUT_TAX_DEDUCTIONS } from './booking-tax.mjs';
import { BOOKING_CONTROLS_HELP, CAPTURE_POLICY_HELP, INVOICE_PDF_HELP, TAX_SUPPLEMENT_HELP, TAX_SUPPLEMENT_DRAFT_HELP, PENDING_TAX_FLAGS, PENDING_TAX_APPLICATION_FLAGS, PENDING_TAX_PERIOD_FLAGS, INVOICE_TRACKING_HELP } from './financial-commands.mjs';
import { INVOICE_TEMPLATE_HELP } from './invoice-template-commands.mjs';
import { INVOICE_REQUIRED_FIELDS_HELP } from './invoice-inputs.mjs';
import { MONTHLY_SERVICE_HELP, MONTHLY_PAYMENT_FLAGS } from './invoice-monthly-commands.mjs';
import { WORKFLOW_REMOVAL_HELP } from './workflow-removal.mjs';
import { ADMIN_HELP } from './admin-commands.mjs';
import { COMPANY_HELP, COMPANY_ROUTES, PROFILE_EXAMPLE } from './company-commands.mjs';
import { BANK_HELP, BANK_ROUTES } from './bank-commands.mjs';
import { APPROPRIATION_HELP, STATEMENTS_HELP } from './appropriation-commands.mjs';
import { NONPROFIT_HELP, NONPROFIT_ROUTES } from './nonprofit-commands.mjs';

export const VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
export const GLOBAL_FLAGS = ['instance', 'context', 'json', 'help', 'h', 'debug', 'timeout-ms', 'version'];
export const LOCAL_FLAGS = {
  config: [], 'config get': [], 'config set': [],
  'auth login': ['token', 'token-stdin', 'token-file'], 'auth whoami': [], 'auth logout': [], health: [],
  commands: [], version: [], 'completion bash': [], 'completion zsh': [], 'docs llms': ['full'], doctor: [],
  'context add': ['url', 'scope'], 'context list': ['scope'], 'context use': ['scope'], 'context show': ['scope'], 'context remove': ['scope'],
};
const LIST_ALIASES = { booking: 'bookings', document: 'documents', account: 'accounts', contact: 'contacts', category: 'categories', article: 'articles', invoice: 'invoices', quote: 'quotes', reminder: 'reminders', asset: 'assets', skr: 'skr', filing: 'filings', closing: 'closings', appropriation: 'appropriations', 'asset-category': 'asset-categories', period: 'periods', user: 'users', invitation: 'invitations', token: 'tokens', 'number-range': 'number-ranges' };
export function aliasesFor(handlers) {
  const aliases = { 'invoice-template list': 'invoice-templates', 'invoice-template list-drafts': 'invoice-template drafts', 'reminder add': 'reminder mark', 'tokens ls': 'tokens', 'tokens create': 'token create', 'tokens revoke': 'token revoke' };
  for (const [noun, target] of Object.entries(LIST_ALIASES)) aliases[`${noun} list`] = target;
  for (const name of Object.keys(handlers)) {
    if (name.endsWith(' show')) aliases[name.replace(/ show$/, ' get')] = name;
    if (name.endsWith(' rm')) aliases[name.replace(/ rm$/, ' delete')] = name;
  }
  return { ...Object.fromEntries(Object.entries(aliases).filter(([name]) => !Object.hasOwn(handlers, name))), 'closing get': 'closing show', 'closing package': 'closing add', 'closing list': 'closings', 'category list': 'categories', 'number-ranges list': 'number-ranges' };
}

const REQUIRED = {
  'booking add': ['type', 'date', 'amount'], 'booking link-doc': ['document-id'], 'booking unlink-doc': ['document-id'], 'booking suggest': ['bank-id'],
  'document add': ['file'], 'account add': ['name'], 'skr add': ['framework', 'number', 'name'],
  'contact add': ['entity-type', 'display-name'], 'category add': ['name'], 'article add': ['name', 'net-price'],
  'invoice add': ['contact-id', 'issue-date', 'idempotency-key', 'payment-terms'], 'quote add': ['contact-id'],
  'asset add': ['name', 'acquired-at', 'cost', 'method', 'movable-asset', 'fixed-asset-coa-id', 'depreciation-coa-id', 'booking-id'],
  'token create': ['name'], 'number-ranges ensure': ['kind'], setup: ['display-name'],
  'context add': ['url', 'scope'], 'context use': ['scope'], 'context remove': ['scope'],
};
const ENUMS = {
  scope: ['local', 'global'], order: ['asc', 'desc'], 'entity-type': ['company', 'person'], currency: ['EUR', 'USD', 'GBP', 'CHF'],
  'address-kind': ['billing', 'shipping', 'other'], framework: ['04'],
  'legal-ground': ['agreed_repayment'],
};
const CHOICES = {
  'booking:type': ['bank', 'entry'], 'booking:status': ['draft'],
  'booking:tax-rate-status': TAX_RATE_STATUSES, 'booking:input-tax-deduction': INPUT_TAX_DEDUCTIONS, 'booking:posting-kind': ['manual', 'payment'],
  'booking:lifecycle': BOOKING_LIFECYCLES,
  'report statements:layout': ['statutory', 'full'],
  'booking journal:origin': ['manual', 'invoice', 'payment', 'asset', 'import', 'correction', 'other'],
  'booking journal:sort': ['booking_date', 'amount', 'document_number'], 'booking journal:direction': ['asc', 'desc'],
  'contact:type': ['customer', 'supplier', 'own', 'insurance', 'other'],
  'invoice:type': ['invoice', 'quote'], 'invoice:status': ['draft', 'final', 'sent', 'paid', 'partial', 'overdue', 'cancelled'],
  'invoice send:format': ['xrechnung', 'pdf', 'zugferd'], 'invoice send:invoice-format': ['xrechnung', 'pdf', 'zugferd'], 'invoice send:business-case': ['domestic-standard', 'eu-reverse-charge'], 'invoice send:recipient-consent': ['true'],
  'quote:status': ['draft', 'sent', 'accepted', 'declined', 'expired'],
  'invoice finalize:format': ['xrechnung', 'pdf', 'zugferd'], 'invoice finalize:invoice-format': ['xrechnung', 'pdf', 'zugferd'], 'invoice finalize:business-case': ['domestic-standard', 'eu-reverse-charge'], 'invoice finalize:recipient-consent': ['true'],
  'invoice finalize:pending-tax': [true], 'invoice finalize:confirm-application': [true], 'invoice finalize:confirm-incomplete': [true], 'invoice finalize:confirm-completed-single-period': [true], 'invoice send:pending-tax': [true], 'invoice send:confirm-send': [true],
  'invoice tax-supplement add:kind': ['tax_number', 'vat_id'], 'invoice tax-supplement add:number-assignment-confirmed': ['true'],
  'invoice tax-supplement draft add:kind': ['tax_number', 'vat_id'],
  'invoice tax-supplement draft update:kind': ['tax_number', 'vat_id'],
  'invoice tax-supplement draft finalize:finalization-confirmed': ['true'],
  'invoice update:status': ['draft', 'sent', 'overdue', 'cancelled'],
  'category:kind': ['private', 'business'], 'asset:method': ['linear', 'declining', 'gwg'],
  'number-range:kind': ['invoice', 'quote', 'receipt'],
  'closing ebilanz:report': ['annual', 'opening'], 'closing ebilanz check:report': ['annual', 'opening'],
  'filing:kind': ['ustva'], 'filing:method': ['soll', 'ist'], 'filing event add:type': ['submitted', 'accepted', 'rejected'],
  'closing event add:type': ['approved_preparation', 'rejected'], 'invoice refund add:kind': ['consideration', 'overpayment'],
  'asset dispose:kind': ['scrapping', 'invoiced-sale'], 'booking evidence add:kind': ['original', 'internal_exception', 'capture_review'],
  'report account-statement:format': ['json', 'csv'], 'ustva:method': ['soll', 'ist'], 'ustva export:format': ['elster-xml'], 'zm export:format': ['elster-csv'], 'ustva export:tax-state': ['SN'],
  'reserve add:kind': ['project', 'replacement', 'free', 'shareholding', 'assets', 'foundation'], 'fee:kind': ['membership', 'housing'], 'plan:kind': ['budget', 'statement'], 'plans:kind': ['budget', 'statement'], 'donations:status': ['draft', 'issued', 'void'],
  'sphere report:format': ['json', 'csv', 'pdf'], 'plan show:format': ['json', 'csv', 'pdf'],
  'sphere assign:sphere': ['ideal', 'assets', 'purpose', 'business', 'none'], 'booking:sphere': ['ideal', 'assets', 'purpose', 'business'],
  'reminder:level': ['1', '2', '3'], 'dashboard:basis': ['journal', 'bank'], 'user:role': ['member', 'owner'],
  'invoice tax-supplement batch finalize:kind': ['tax_number', 'vat_id'], 'invoice tax-supplement batch finalize:number-assignment-confirmed': ['true'],
};
const CONDITIONAL = {
  'invoice update': [{ when: { status: null }, required: ['expected-version'] }, { when: { 'cancel-reason': 'present' }, required: ['status'], values: { status: 'cancelled' } }],
  'quote update': [{ when: { status: null }, required: ['expected-version'] }],
  'invoice tax-supplement batch finalize': [{ when: {}, values: { 'number-assignment-confirmed': 'true' } }],
  'invoice preview': [{ when: {}, atLeastOne: ['draft-id', 'contact-id'] }, { when: { 'draft-id': null }, atLeastOne: ['item', 'items'] }],
  'quote preview': [{ when: {}, atLeastOne: ['draft-id', 'contact-id'] }, { when: { 'draft-id': null }, atLeastOne: ['item', 'items'] }],
  'invoice payment add': [
    { when: { allocations: null, evidence: null, 'source-bank-id': null, 'idempotency-key': null }, required: ['amount'] },
    ...MONTHLY_PAYMENT_FLAGS.map((field) => ({ when: { [field]: 'present' }, required: [...MONTHLY_PAYMENT_FLAGS, 'paid-at'], forbidden: ['booking-id', 'bank-account-id'] })),
  ],
  'invoice service-event add': [
    { when: { 'command.type': 'receipt' }, required: ['source-bank-id'] },
    { when: { 'command.type': 'refund' }, required: ['source-bank-id'] },
    { when: { 'command.type': 'complete' }, forbidden: ['source-bank-id'] },
    { when: { 'command.type': 'cancel' }, forbidden: ['source-bank-id'] },
  ],
  'invoice finalize': [
    { when: { force: true }, forbidden: ['pending-tax', ...PENDING_TAX_FLAGS, 'monthly-services'] },
    { when: { 'monthly-services': 'present' }, exactlyOne: ['format', 'invoice-format'], required: ['business-case', 'recipient-consent'], forbidden: PENDING_TAX_PERIOD_FLAGS },
    { when: {}, mutuallyExclusive: ['format', 'invoice-format'] },
    ...['format', 'invoice-format'].flatMap((name) => [
      { when: { [name]: 'pdf', 'business-case': 'domestic-standard' }, required: ['recipient-consent'], values: { 'recipient-consent': 'true' } },
      { when: { [name]: 'pdf' }, required: ['business-case'] },
      { when: { [name]: 'xrechnung' }, forbidden: ['business-case', 'recipient-consent', 'monthly-services', 'pending-tax', ...PENDING_TAX_FLAGS] },
      { when: { [name]: 'zugferd' }, forbidden: ['recipient-consent', 'monthly-services', 'pending-tax', ...PENDING_TAX_FLAGS], values: { 'business-case': 'eu-reverse-charge' } },
    ]),
    { when: { 'business-case': 'eu-reverse-charge' }, forbidden: ['recipient-consent', 'force', 'monthly-services', 'pending-tax', ...PENDING_TAX_FLAGS] },
    { when: { format: null, 'invoice-format': null }, forbidden: ['recipient-consent', 'monthly-services', 'pending-tax', ...PENDING_TAX_FLAGS], values: { 'business-case': 'eu-reverse-charge' } },
    { when: { 'pending-tax': true, 'monthly-services': null }, required: [...PENDING_TAX_FLAGS, 'business-case', 'recipient-consent'], exactlyOne: ['format', 'invoice-format'], values: { 'confirm-application': true, 'confirm-incomplete': true, 'confirm-completed-single-period': true } },
    { when: { 'pending-tax': true, 'monthly-services': 'present' }, required: [...PENDING_TAX_APPLICATION_FLAGS, 'business-case', 'recipient-consent'], forbidden: PENDING_TAX_PERIOD_FLAGS, exactlyOne: ['format', 'invoice-format'], values: { 'confirm-application': true, 'confirm-incomplete': true } },
    { when: { 'pending-tax': null }, forbidden: PENDING_TAX_FLAGS },
  ],
  'invoice correction send': [
    { when: {}, required: ['idempotency-key', 'confirm-send'], values: { 'confirm-send': true } },
  ],
  'invoice send': [
    { when: {}, mutuallyExclusive: ['format', 'invoice-format'] },
    ...['format', 'invoice-format'].flatMap((name) => [
      { when: { [name]: 'pdf', 'business-case': 'domestic-standard' }, required: ['recipient-consent'], values: { 'recipient-consent': 'true' } },
      { when: { [name]: 'pdf' }, required: ['business-case'] },
      { when: { [name]: 'xrechnung' }, forbidden: ['business-case', 'recipient-consent'] },
      { when: { [name]: 'zugferd' }, forbidden: ['recipient-consent', 'pending-tax'], values: { 'business-case': 'eu-reverse-charge' } },
    ]),
    { when: { 'business-case': 'eu-reverse-charge' }, forbidden: ['recipient-consent', 'force'] },
    { when: { format: null, 'invoice-format': null }, forbidden: ['recipient-consent'], values: { 'business-case': 'eu-reverse-charge' } },
    { when: { 'pending-tax': true }, required: ['idempotency-key', 'confirm-send'], values: { 'confirm-send': true } },
    { when: { 'confirm-send': true }, required: ['idempotency-key'] },
    { when: { 'idempotency-key': null }, forbidden: ['pending-tax', 'confirm-send'] },
    { when: { 'confirm-send': null }, forbidden: ['pending-tax', 'idempotency-key'] },
  ],
  'invoice tax-supplement add': [{ when: {}, values: { 'number-assignment-confirmed': 'true' } }],
  'invoice tax-supplement draft finalize': [{ when: {}, values: { 'finalization-confirmed': 'true' } }],
  'token create': [{ when: { 'no-expiry': true }, forbidden: ['expires-in-days'] }],
  'asset add': [{ when: {}, required: ['movable-asset'], values: { 'movable-asset': 'true' } }, { when: { method: 'gwg' }, required: ['independently-usable'], values: { 'independently-usable': 'true' }, forbidden: ['parent-id'] }],
  'auth login': [{ when: {}, exactlyOne: ['token', 'token-stdin', 'token-file'] }],
  'invoice add': [{ when: {}, atLeastOne: ['item', 'items'] }],
  'quote add': [{ when: {}, atLeastOne: ['item', 'items'] }],
  'invoice refund add': [{ when: { kind: 'consideration' }, required: ['correction-id'] }, { when: { kind: 'overpayment' }, forbidden: ['correction-id'] }],
  'asset dispose': [{ when: { kind: 'invoiced-sale' }, required: ['sale-invoice-id', 'sale-revenue-booking-id'] }, { when: { kind: 'scrapping' }, forbidden: ['sale-invoice-id', 'sale-revenue-booking-id'] }],
  'booking evidence add': [{ when: { kind: 'internal_exception' }, required: ['reason', 'no-input-vat'], values: { 'no-input-vat': 'true' } }, { when: { kind: 'capture_review' }, required: ['reason'] }],
  'report account-statement': [{ when: { format: 'csv' }, required: ['out'] }],
};
const QUOTE_NOTE = 'Angebotsentwurf. Positionen per --item oder --items JSON (items[].name als Positionstitel, items[].discount {"kind":"percent"|"amount","value":"10"}). --document-settings nimmt bei Angeboten nur subject, header_text, footer_text und discount an, andere Schlüssel lehnt die API mit 422 invoice_required_fields (code unsupported) ab. Summen rechnen mit Rabatten wie Rechnungen. **Text** in header_text, footer_text und --notes steht im PDF fett und rot. quote preview zeigt das PDF, quote convert erzeugt einen Rechnungsentwurf im Format ZUGFeRD.';
const NOTES = {
  'period preview': PERIOD_HELP,
  'period lock': PERIOD_HELP,
  'period lock-command': PERIOD_HELP,
  'booking settle list': SETTLE_HELP,
  'booking settle preview': SETTLE_HELP,
  'booking settle apply': SETTLE_HELP,
  'booking settle status': SETTLE_HELP,
  'invoice tax-supplement open': TAX_SUPPLEMENT_BATCH_HELP,
  'invoice tax-supplement batch finalize': TAX_SUPPLEMENT_BATCH_HELP,
  'invoice tax-supplement batch send': TAX_SUPPLEMENT_BATCH_HELP,
  'reminder overdue': REMINDER_HELP,
  'reminder preview': REMINDER_HELP,
  'reminder send': REMINDER_HELP,
  'reminder mark': REMINDER_HELP,
  'report statements': STATEMENTS_HELP,
  'report capital-accounts': STATEMENTS_HELP,
  appropriations: APPROPRIATION_HELP,
  'appropriation show': APPROPRIATION_HELP,
  'appropriation preview': APPROPRIATION_HELP,
  'appropriation add': APPROPRIATION_HELP,
  'appropriation reverse': APPROPRIATION_HELP,
  'period overview': OVERVIEW_HELP,
  'dashboard worklist': OVERVIEW_HELP,
  'invoice preview': PREVIEW_HELP,
  'quote preview': PREVIEW_HELP,
  'quote add': QUOTE_NOTE,
  'quote update': QUOTE_NOTE,
  'ustva cases': 'GET /v1/ustva/cases, ausschließlich lesend. mapping_version, supported_years (Jahre mit amtlichem Vordruck USt 1 A, derzeit 2026) und die Fallkataloge. Zeiträume für ustva preview, ustva export und filing add aus supported_years wählen; spätere Jahre lehnt die API mit 409 official_form_unavailable samt message ab.',
  'filing add': 'POST /v1/filings legt die Abgabeakte aus dem aktuellen UStVA-Stand an (Status prepared, snapshot_hash). Keine Übermittlung. Danach die Übermittlung in Mein ELSTER selbst vornehmen und mit filing event add --type submitted samt Beleg, Referenz und Notiz erfassen. Weicht der Journalstand zwischen Akte und Ereignis ab, antwortet die API 409 filing_stale; dann neue Akte anlegen statt das Ereignis an die alte zu hängen. Optional --expected-snapshot-hash mit snapshot_hash aus der geprüften ustva preview --json (64 kleine Hexzeichen): Weicht der aktuelle Stand davon ab, legt die API keine Akte an und antwortet 409 filing_stale. Dann Vorschau neu lesen und prüfen. Nur Inhaber, Token-Scopes write und admin.',
  'filing event add': 'POST /v1/filings/:id/events erfasst submitted, accepted oder rejected mit Pflichtangaben --document-id (Nachweis), --reference und --note. Keine Übermittlung durch OpenFibu. 409 filing_stale heißt: Zahlen der Akte passen nicht mehr zum Journal, Ereignis nicht erfassen, neue Akte anlegen. Optional --expected-snapshot-hash mit dem snapshot_hash des tatsächlich gemeldeten Stands (64 kleine Hexzeichen, siehe filing show): Weicht er vom snapshot_hash der Akte ab, antwortet die API 409 filing_stale und erfasst nichts. Nur Inhaber, Token-Scopes write und admin.',
  dashboard: 'GET /v1/dashboard, lesend. --basis journal (Standard, festgeschriebene EUR-GuV) oder bank (Bankzufluss nach Bankdatum, kein Gewinn). --include-drafts ergänzt bei basis journal aktive Entwürfe als Vorschau (draft_count, draft_issues). Token-Scope read.',
  'report trial-balance': 'GET /v1/reports/trial-balance, lesend. Standard: nur festgeschriebene EUR-Journalzeilen. --include-drafts nimmt aktive Entwürfe als Vorschau auf (includes_drafts, draft_count, draft_issues); das ist kein offizieller Bericht. excluded_drafts nennt immer die Entwürfe, die nicht mitzählen: Anzahl, Summe, Gründe mit Text und jede Buchung. Sind welche dabei, steht ein Hinweis auf stderr.',
  'document update': 'Ändert nur --info, --counterparty, --amount und --currency. Belegnummer und Belegdatum sind nach dem Upload gesperrt (API 409 document_locked); die CLI lehnt --number und --date vorab ab. Bankquellen-Belege nehmen keine strukturierten Felder an (409 document_bank_source).',
  'period unlock': 'Entsperrt nur für Ergänzungen mit ausdrücklichem --reason. Bestehende Journalzeilen bleiben unverändert. Neue Sperre verlangt neue Vorschau und neuen Schlüssel.',
  'contact add': CONTACT_DETAILS_HELP,
  'contact update': CONTACT_DETAILS_HELP,
  'invoice add': INVOICE_REQUIRED_FIELDS_HELP,
  'invoice update': INVOICE_REQUIRED_FIELDS_HELP,
  'invoice service-ledger': MONTHLY_SERVICE_HELP,
  'invoice service-event add': MONTHLY_SERVICE_HELP,
  'invoice-templates': 'Liest paginierte Rechnungsvorlagen ohne fachlichen Schreibauftrag. --contact-id filtert den Kundenkontakt.',
  'invoice-template show': 'Liest die vollständige Vorlage mit Version, Erstellungsschlüssel, Käufersnapshot und exakten SCALE=4-Positionspreisen.',
  'invoice-template drafts': 'Liest paginierte zugehörige Entwürfe/Rechnungen einschließlich template_month und idempotency_key. Keine automatische Neuanlage.',
  'invoice-template add': INVOICE_TEMPLATE_HELP,
  'invoice-template update': INVOICE_TEMPLATE_HELP,
  'invoice-template create-draft': INVOICE_TEMPLATE_HELP,
  'booking capital preview': 'Historischer Altfallweg, nicht für neue Stammkapitalbuchungen. Liest die aktuelle Kapital-Klassifikationsvorschau samt Fingerprint und Originalnachweisen. Keine Änderung und keine Freigabe. Vor classify Quelle und Beleg prüfen.',
  'booking capital show': 'Historischer Altfallweg, nicht für neue Stammkapitalbuchungen. Liest die unveränderliche Kapital-Klassifikationsentscheidung oder null. Nach classify genau diesen Eintrag und die UStVA erneut lesen.',
  'booking capital classify': 'Historischer Altfallweg, nicht der neue Steuerfall- oder Korrekturweg. Keine Reparaturfreigabe. Append-only Entscheidung für den belegten posted-Altfall EUR, SKR04 Soll 1298 an Haben 2900, exempt-review zu non-taxable-capital, Steuer null. Originaljournal bleibt unverändert. Nur Owner, bei Token write und admin erforderlich. --expected-fingerprint aus der aktuellen booking capital preview unverändert übernehmen, --document-id und --reason ausdrücklich setzen. Gesperrte Perioden, ungeeignete Quellen und Wiederholungen werden abgewiesen. Produktiver Lauf nur nach gesonderter Freigabe; danach booking capital show und UStVA rücklesen. Kein Storno und kein Journal-PUT.',
  'booking capture-policy add': CAPTURE_POLICY_HELP,
  'booking capture-policy': 'Liest die aktuelle optionale interne Erfassungsrichtlinie oder null. Kein Pflicht-Setup für Bankimport, Festschreibung oder UStVA. Token-Scope read erforderlich. Keine Richtlinie wird angelegt.',
  'ustva export': 'GET /v1/ustva/export, ausschließlich lesend. Schreibt die Werte aus official_form der UStVA-Vorschau als ELSTER-XML (Anmeldungssteuern, ISO-8859-15) für Mein ELSTER → Datenübernahme → XML-Import. Keine Übermittlung, kein ERiC, keine eigene Berechnung. Kz 83 steht standardmäßig nicht in der Datei, ELSTER rechnet sie; vor dem Absenden mit official_form Kz 83 abgleichen. --include-kz83 schreibt sie ausdrücklich mit; ELSTER übernimmt sie dann ins manuelle Feld und überschreibt die eigene Berechnung. --month YYYY-MM oder YYYY-Q1..Q4 eines Jahres aus supported_years (ustva cases), Zeitraum 01–12 bzw. 41–44. --tax-state ist optional: ohne Angabe leitet die API das Steuernummernschema aus Steuernummer und PLZ des eigenen Firmenkontakts ab; unterstützt ist derzeit nur SN (Sachsen, 2FF/BBB/UUUUP → 32FF0BBBUUUUP), sonst tax_state_unsupported. Steuernummer, Name, Anschrift, Telefon und E-Mail stammen aus dem eigenen Firmenkontakt; gibt es mehrere eigene Firmen, ist --company-id Pflicht (Fehler own_company_ambiguous nennt die Kandidaten). Spätere Jahre ohne amtlichen Vordruck: 409 official_form_unavailable, die CLI zeigt message und supported_years der API. Gesperrte Vorschau (blocked) wird nie exportiert. Enthält die Vorschau Entwürfe, nur mit --allow-drafts. Berichtigte Anmeldung (Kz 10) nur mit --corrected. Nicht modellierte Kennzahlen (not_modelled) sind nie enthalten und vor dem Import gesondert zu prüfen. Datei vor dem Absenden im ELSTER-Formular mit official_form abgleichen.',
  'ustva preview': 'GET /v1/ustva/preview, ausschließlich lesend. Centgenaue Rechenvorschau samt Entwürfen und zusätzlich official_form: abgeleitete Werte des Vordrucks USt 1 A 2026. Bemessungsgrundlagen in vollen Euro ohne Cent (abgeschnitten), Steuer und Vorsteuer mit Cent. Die Steuer zu Kz 81/86/89/93 rechnet das Formular aus der vollen-Euro-Grundlage, Kz 36/47/85/98/66/61/62/67 stammen centgenau aus dem Journal. kz83_difference_to_journal zeigt die Abweichung zur Rechenvorschau. Kz 21 (nicht steuerbare sonstige Leistungen nach § 18b Satz 1 Nr. 2, Steuerfall eu-b2b-service) steht in volle Euro im Formular, ebenso Kz 48 (Zinsen und Vermietung ohne Umsatzsteuer, Steuerfall exempt-sale-without-deduction). Nicht modellierte Kennzahlen stehen in not_modelled (u. a. Kz 39 und 45). Bleibt Vorschau ohne Übermittlung, Zahllastfestsetzung oder ELSTER-Annahme; maßgeblich ist ein Stand ohne Entwürfe und ohne blocked. Ohne --method gilt die Methode aus dem Firmenprofil, ohne Profil soll. Den Voranmeldungszeitraum zeigt tax vat. --month YYYY-MM oder YYYY-Q1..Q4 eines Jahres aus supported_years (ustva cases). Für spätere Jahre antwortet die API 409 official_form_unavailable mit reason, year, supported_years und message; die CLI gibt message und supported_years aus.',
  'zm preview': 'GET /v1/zm/preview, ausschließlich lesend. Zusammenfassende Meldung (§ 18a UStG) aus derselben Journal-Berechnung wie ustva preview, samt Entwürfen. lines: je USt-IdNr. des Leistungsempfängers (tax_context.vat_id) die Summe der Bemessungsgrundlagen in ganzen Euro (value, Cent abgeschnitten), journal_minor centgenau, art_der_leistung S und kennzeichen_sonstige_leistung 1, source_ids. Enthalten ist nur der Steuerfall eu-b2b-service; innergemeinschaftliche Lieferungen und Dreiecksgeschäfte werden nicht gemeldet. total.journal_minor entspricht ustva_kz21_journal_minor, sonst blocked mit zm_ustva_kz21_mismatch. blocked und blocking_reasons übernehmen alle Blocker der UStVA-Berechnung, blocking_issues zeigt die der ZM-Quellen. --period YYYY-Q1..Q4 oder YYYY-MM eines Jahres aus supported_years (ustva cases). Keine Übermittlung an das BZSt.',
  'zm export': 'GET /v1/zm/export, ausschließlich lesend. Schreibt die Zeilen aus zm preview als ELSTER-CSV (UTF-8, #v3.0/#ve3.2.1, Spalten USt-IdNr.,Summe (Euro),Art der Leistung) für den CSV-Import der ZM in Mein ELSTER. Gesperrte Stände (blocked) nie; Entwürfe nur mit --allow-drafts. --period YYYY-Q1..Q4 oder YYYY-MM. Keine Übermittlung.',
  'filing show': 'GET /v1/filings/:id, ausschließlich lesend. Gespeicherter Snapshot unverändert, official_form wird beim Lesen aus dem Snapshot abgeleitet und ist für Snapshots ohne Schema 2026 null.',
  'booking controls': BOOKING_CONTROLS_HELP,
  'booking evidence add': 'Verknüpft einen Originalnachweis oder ergänzt eine ausdrücklich gewählte historische Erklärung. capture_review ist freiwillig, keine Pflicht für Routinevorgänge und keine Journalfreigabe. internal_exception bleibt eine begründete Owner-Ausnahme ohne Vorsteuer. Vorhandene Nachweise und Historie bleiben unverändert.',
  bookings: `${BOOKINGS_LIST_HELP}\n${BOOKING_STATUS_HELP}\n${BOOKING_TAX_HELP}`,
  'booking show': `${BOOKING_STATUS_HELP}\n${BOOKING_TAX_HELP}`,
  'booking tax-cases': `GET /v1/bookings/tax-cases, ausschließlich lesend. Fall-IDs, Unterfälle, allowed_rates, input_tax_deductions und required_fields vom Server, kein zweiter Client-Katalog. Support capture/posting/correction/ustva/datev und blocking_reason getrennt anzeigen. --json erhält sämtliche API-Felder unverändert. Ein Katalogeintrag allein gibt keinen Vorgang frei.`,
  'booking journal': `GET /v1/bookings/journal, nur Journal-Entries, keine Bankköpfe und keine zusätzliche Steuerberechnung. Stabile serverseitige Pagination und originale Kontenwirkung, Rohdaten inklusive aller Steuerfelder, Kontext, Rolle, Modell-/Regelversionen und null. lifecycle ausschließlich draft|posted|reversed. --direction statt --order.`,
  'booking journal show': `GET /v1/bookings/journal/:id mit sämtlichen Steuerangaben, Nachweisen, Ursprüngen, Historie und Blockern. JSON unverändert, null ist kein Nullsteuersatz. Keine Mutation.`,
  'token create': 'POST /v1/tokens legt einen API-Token an. Geht in der Web-Session unter /settings/tokens oder per CLI mit dem Token eines Inhabers, der write und admin hat. Der neue Token (va_ plus 48 kleine Hexzeichen) erscheint genau einmal auf stdout, mit --json im Feld token der Rohantwort, nie auf stderr oder in --debug. Direkt in eine private Datei (0600) umleiten und mit auth login --token-file anmelden; nicht in Tickets, Logs oder die Shell-Historie kopieren. --scopes ist ein JSON-Array aus read, write und admin, Standard ["read"]. Zwei Schutzregeln der API: Erstens darf --scopes nur Scopes enthalten, die der aufrufende Token selbst hat, sonst 403 token_scope_exceeded. Zweitens darf der neue Token nicht später ablaufen als der aufrufende, und ein befristeter Token kann keinen unbefristeten anlegen (--no-expiry), sonst 403 token_expiry_exceeded. Ohne --expires-in-days gelten 30 Tage; läuft der eigene Token früher ab, --expires-in-days innerhalb seiner Restlaufzeit angeben (expiresAt in tokens). Die API zählt ganze Tage: Passt die Zahl in die aufgerundete Restlaufzeit des aufrufenden Tokens, endet der neue Token spätestens mit ihm (expiresAt in der Antwort prüfen); mehr Tage lehnt sie ab und nennt die erlaubte Zahl. --expires-in-days erlaubt 1 bis 90. --no-expiry sendet expiresInDays:null, kein automatischer Ablauf bis zum Widerruf, nicht mit --expires-in-days kombinierbar. Die API-Meldung (message) gibt die CLI aus. Bei Verlust sofort mit token revoke widerrufen; bestehende Tokens werden weder verlängert noch hochgestuft.',
  tokens: 'GET /v1/tokens, lesend. Metadaten ohne Klartext: id, name, prefix, ownerEmail, scopes, createdAt, lastUsedAt, expiresAt (null heißt unbefristet), revokedAt. Ein Inhaber-Token mit admin sieht alle Tokens des Mandanten, sonst nur eigene.',
  'token revoke': 'DELETE /v1/tokens/:id widerruft einen Token sofort, Antwort {ok:true}. Ein Inhaber-Token mit admin kann jeden Token des Mandanten widerrufen, sonst nur eigene. Der Widerruf des gerade benutzten Tokens beendet auch dessen CLI-Zugang.',
  users: `GET /v1/users, lesend: id, email, name, role, disabled, created_at.\n${ADMIN_HELP}`,
  'user invite': `POST /v1/users/invite {email, role}. Rolle member (Standard der API) oder owner. 409 user_exists, wenn es die E-Mail schon gibt; 400 bad_email bei ungültiger Adresse.\n${ADMIN_HELP}`,
  'user update': `PATCH /v1/users/:id mit --role und/oder --disabled true|false. 400 cannot_change_self, 400 last_owner, 404 not_found.\n${ADMIN_HELP}`,
  invitations: `GET /v1/users/invitations, lesend: offene Einladungen mit id, email, role, expires_at, created_at. Ohne Einladungstoken.\n${ADMIN_HELP}`,
  'invitation revoke': `DELETE /v1/users/invitations/:id widerruft eine offene Einladung, Antwort {id, revoked:true}. 404 not_found, wenn es keine offene Einladung mit dieser ID gibt.\n${ADMIN_HELP}`,
  'article add': ARTICLE_ADD_HELP,
  'auth login': 'Prüft /health und /v1/stats und speichert den Token privat. Keine Tokenausgabe. Pipe/Datei erlauben genau einen abschließenden LF oder CRLF, keine Leerzeichen.',
  doctor: 'Nur GET /health und GET /v1/stats. 403 beweist keine ungültige Identität. Keine erfundenen Scopes oder Benutzerangaben; kein Schreibtest.',
  'booking add': `Immer Entwurf bis zur Periodensperre, auch mit beiden Konten.\n${BOOKING_TAX_HELP}`,
  'booking update': `Ändert nur Entwürfe. Ausgelassene Felder bleiben unverändert; die API prüft den vollständigen Entwurf.\n${BOOKING_TAX_HELP}`,
  'booking entry add': `Erstellt standardmäßig eine Entry-Kontierung als Entwurf am angegebenen Bankkopf. Die API prüft denselben Steuerfallvertrag wie bei booking add. Rücklesung prüft die konkrete Kind-ID und parent_booking_id.\n${BOOKING_TAX_HELP}`,
  'booking rm': 'Nur löschbare Entwürfe. Festgeschriebene Buchungen mit booking reverse korrigieren. Ein Storno-Entwurf wird mit allen seinen Zeilen gelöscht, die ursprüngliche Buchung bleibt gebucht.',
  'booking reverse': 'Erzeugt die Gegenbuchung als Entwurf, löscht keine Buchungshistorie. --reason ist Pflicht (mindestens 10 Zeichen). --date YYYY-MM-DD wählt den Tag. Ohne --date: der Tag der Buchung, solange ihr Monat offen ist, sonst der erste Tag des ersten offenen Monats danach. Die Antwort nennt den Tag in reversal {date, basis, message}. Vor der Buchung (reversal_before_original) oder in einem gesperrten Monat (period_locked mit first_open_date) lehnt die API ab. Vor der Periodensperre nimmt booking rm den Storno-Entwurf zurück.',
  'invoice finalize': `${INVOICE_PDF_HELP}\n\n${MONTHLY_SERVICE_HELP}`,
  'invoices': INVOICE_TRACKING_HELP,
  'invoice show': `Ein Entwurf nennt in warning_issues, wenn der Erlös vermutlich schon gebucht ist (revenue_maybe_booked, related ist die Buchung). Dann den Entwurf nicht finalisieren.\n${INVOICE_REQUIRED_FIELDS_HELP}\n\n${INVOICE_TRACKING_HELP}`,
  'invoice tax-supplement list': 'Liest das vollständige Array, leer ohne Ergänzung. Token-Scope read. Keine automatische Anlage oder Mail.',
  'invoice tax-supplement show': 'Liest die vollständige Ergänzung mit Originalreferenz, Hashes, voluntary, delivery_status und send_attempts. Token-Scope read. Provider-Annahme ist kein Zustellnachweis.',
  'invoice tax-supplement add': TAX_SUPPLEMENT_HELP,
  'invoice tax-supplement draft list': TAX_SUPPLEMENT_DRAFT_HELP,
  'invoice tax-supplement draft add': TAX_SUPPLEMENT_DRAFT_HELP,
  'invoice tax-supplement draft show': TAX_SUPPLEMENT_DRAFT_HELP,
  'invoice tax-supplement draft update': TAX_SUPPLEMENT_DRAFT_HELP,
  'invoice tax-supplement draft check': TAX_SUPPLEMENT_DRAFT_HELP,
  'invoice tax-supplement draft preview': TAX_SUPPLEMENT_DRAFT_HELP,
  'invoice tax-supplement draft finalize': TAX_SUPPLEMENT_DRAFT_HELP,
  'invoice tax-supplement draft command': TAX_SUPPLEMENT_DRAFT_HELP,
  'invoice tax-supplement send': TAX_SUPPLEMENT_HELP,
  'invoice tax-supplement pdf': 'Liest nur das archivierte Ergänzungs-PDF, nicht das Original. Token-Scope read. --supplement-id und --out sind Pflicht. X-Content-SHA256 vor atomarer privater Speicherung prüfen; fehlende/falsche Prüfsumme lässt das bestehende Ziel unverändert. Kein Versand- oder Zustellnachweis.',
  'invoice send': INVOICE_PDF_HELP,
  'invoice pdf': 'Lädt das PDF ohne XRechnung-Anforderung. Bei ausgestellten Rechnungen unverändertes archiviertes Original, bei ZUGFeRD das Hybrid-PDF mit eingebettetem CII-XML. Bei Entwürfen nur gewöhnliches Entwurfs-PDF, kein ZUGFeRD-Original. Kein Versandnachweis. --out ist Pflicht, --json liefert Downloadmetadaten.',
  'invoice xml': 'Liest zuerst invoice_format. ZUGFeRD verwendet /v1/invoices/:id/zugferd-xml, XRechnung und historische Rechnungen ohne Formatfeld /xrechnung. Bei ausgestellten Rechnungen archiviertes XML, bei Entwürfen nur die vorhandene XML-Vorschau. PDF-Originale und unbekannte Formate liefern invoice_format_not_supported; keine Konvertierung und kein Fallback nach Fehlern. Für das PDF oder Hybrid-Original invoice pdf <uuid> --out <datei> verwenden. invoice correction xml bleibt der getrennte historische Korrekturdownload.',
  'invoice payment add': MONTHLY_SERVICE_HELP,
  'invoice payment matches': 'Schreibfreie Prüfung eingehender Bankumsätze gegen offene Ausgangsrechnungen. decision auto heißt: genau eine offene Rechnung mit ihrer Nummer als eigenem Token im Verwendungszweck, Betrag gleich offener Rest, keine bestehende Zuordnung, kein Monatsleistungs- oder offener Steuerergänzungsfall. proposal (mehrdeutig, Teil-/Überzahlung, nur Betrag oder Name, Sonderfall) wird nie automatisch gebucht. Ohne --bank-id alle unzugeordneten Eingänge mit Treffer. Token-Scope read.',
  'invoice payment apply-match': 'Bucht genau einen auto-Treffer über den bestehenden Zahlungsvertrag (Bankkopf allozieren, Bank an Forderung). Vorschläge werden mit 409 payment_match_not_unique abgewiesen. Ein bereits zugeordneter Bankkopf liefert status already_allocated ohne neue Buchung. Vorher invoice payment matches --bank-id lesen, danach invoice show zurücklesen. Token-Scope write.',
  'invoice correction add': 'Korrektur und tatsächliche Geldrückzahlung sind getrennte Vorgänge.',
  'invoice correction send': 'Versendet den archivierten Stornobeleg über Amazon SES: PDF (bei ZUGFeRD das Hybrid-PDF mit Storno-CII), bei XRechnung zusätzlich das Storno-XML. Eigener ausdrücklicher Auftrag mit --confirm-send und eigener UUID. Ohne --to geht er an die Käuferadresse der Rechnung; freie Empfänger nur Owner mit EMAIL_ALLOW_FREE_RECIPIENTS. Derselbe Schlüssel sendet nie erneut; sending und unknown sperren neue Schlüssel. Danach invoice correction show <invoice-id> --json lesen (send_attempts, delivery_status). Provider-Annahme ist kein Zustellnachweis. Die Ersatzrechnung wird getrennt mit invoice send versendet.',
  'invoice refund add': 'Erfasst belegte Geldrückzahlung. Idempotenzschlüssel unverändert wiederverwenden; keine blinden Wiederholungen.',
  'closing add': 'Hält den Stand des Geschäftsjahres unveränderbar fest. Mit passender Unternehmensform samt geführtem Abschluss, sonst nur als Vorbereitung. Keine Behördenannahme.',
  'closing calculate': 'Liest mehrere Berichte separat. Kein atomarer Snapshot und keine Festschreibung.',
  closecalc: 'Liest mehrere Berichte separat, nicht atomar; keine Paketfreigabe und keine Festschreibung.',
  'context add': 'Speichert nur URL, niemals Token. Name pro Scope eindeutig. Änderungen verlangen --scope local|global.',
  'context use': 'Aktiviert Kontext nur im gewählten Scope und entfernt dort die bisherige instance-Auswahl.',
  'context remove': 'Entfernt nur Kontext und dessen aktive Auswahl im gewählten Scope, niemals Token.',
};
for (const command of [...Object.keys(COMMAND_FLAGS), ...Object.keys(EXTRA_ROUTES)]) {
  if (command.endsWith(' rm')) NOTES[command] = command === 'booking rm' ? `${NOTES[command]}\n${WORKFLOW_REMOVAL_HELP}` : WORKFLOW_REMOVAL_HELP;
}
for (const command of Object.keys(ANNUAL_CLOSING_ROUTES)) {
  NOTES[command] = ANNUAL_CLOSING_HELP;
}
for (const command of Object.keys(COMPANY_TAX_ROUTES)) NOTES[command] = COMPANY_TAX_HELP;
for (const command of Object.keys(BOOKING_ROUTES)) NOTES[command] = command.startsWith('booking bulk ') ? BULK_HELP : CENTS_HELP;
for (const command of Object.keys(BANK_ROUTES)) {
  NOTES[command] = BANK_HELP;
}
for (const command of Object.keys(COMPANY_ROUTES)) {
  NOTES[command] = COMPANY_HELP;
}
for (const command of Object.keys(NONPROFIT_ROUTES)) {
  NOTES[command] = NONPROFIT_HELP;
}
const INTEGERS = new Set(['wait', 'page', 'limit', 'timeout-ms', 'year', 'current', 'level', 'expires-in-days', 'due-within-days', 'general-capture-days', 'draft-post-days', 'expected-version']);
const DECIMALS = new Set(['amount', 'cost', 'net-price', 'tax-rate', 'tax-amount', 'min', 'max', 'expected-profit', 'corporate-loss-carryforward', 'trade-loss-carryforward', 'not-deductible', 'useful-life', 'declining-rate', 'input-tax-deduction-percent']);
const JSON_FLAGS = new Set(['scopes', 'document-settings', 'items', 'addresses', 'types', 'roles', 'filters', 'seller-snapshot', 'buyer-snapshot', 'decisions', 'cash-coa-ids', 'from-invoice-json', 'payment-terms', 'template-periods', 'service-periods', 'monthly-services', 'command', 'evidence', 'allocations', 'tax-context']);
const BOOLEAN_VALUES = new Set(['recipient-consent', 'number-assignment-confirmed', 'finalization-confirmed', 'active', 'archived', 'is-default', 'show-in-menu', 'movable-asset', 'independently-usable', 'disabled', 'no-input-vat', 'include-counter', 'overdue']);
const WRITE_FREE_POST = 'schreibfreie Vorschau; der API-Guard verlangt für jeden POST Token-Scope write';
const STATIC_PERMISSIONS = {
  tokens: { tokenScopes: ['read'], note: 'Inhaber mit admin sehen alle Tokens des Mandanten, sonst nur eigene' },
  'token create': { role: 'owner', tokenScopes: ['write', 'admin'], note: 'neue Scopes nur aus den eigenen, Ablauf nicht später als der eigene' },
  'token revoke': { tokenScopes: ['write'], note: 'Inhaber mit admin widerrufen jeden Token des Mandanten, sonst nur eigene' },
};
/** Guard-derived defaults for routes without explicit metadata (auth.guard.ts, filings/closings access guards). */
function routePermissions(canonical, spec) {
  if (spec.permissions) return spec.permissions;
  if (STATIC_PERMISSIONS[canonical]) return STATIC_PERMISSIONS[canonical];
  const path = spec.path ?? '';
  const writing = Boolean(spec.method) && spec.method !== 'GET';
  if (spec.public || !path) return undefined;
  if (/^\/v1\/(?:periods|export)(?:\/|$)/.test(path)) return { role: 'owner', tokenScopes: [writing ? 'write' : 'read', 'admin'] };
  if (writing && /^\/v1\/(?:filings|closings)(?:\/|$)/.test(path)) return { role: 'owner', tokenScopes: ['write', 'admin'] };
  if (writing && /^\/v1\/(?:charitable-reserves|donation-receipts|fee-runs|community-plans)(?:\/|$)/.test(path)) return { role: 'owner', tokenScopes: ['write', 'admin'] };
  if (writing && spec.readOnly) return { tokenScopes: ['write'], note: WRITE_FREE_POST };
  return undefined;
}
export function permissionText(p) {
  return `${p.role ? 'Owner; ' : ''}Token-Scopes ${p.tokenScopes.join(' und ')}${p.note ? ` (${p.note})` : ''}`;
}
const EMAIL_TO_COMMANDS = ['invoice send', 'invoice correction send', 'invoice tax-supplement send', 'reminder preview', 'reminder send'];
function option(name, command, spec, required) {
  const group = command.split(' ')[0];
  const noun = Object.entries(LIST_ALIASES).find(([, plural]) => plural === group)?.[0] ?? group;
  const choices = spec.choices?.[name] ?? CHOICES[`${command}:${name}`] ?? CHOICES[`${noun}:${name}`] ?? ENUMS[name] ?? (BOOLEAN_VALUES.has(name) ? ['true', 'false'] : undefined);
  const versionHash = command === 'article update' && name === 'expected-version';
  const type = spec.types?.[name] ? spec.types[name] : BOOLEAN_FLAGS.has(name) ? 'boolean' : name === 'email' || (EMAIL_TO_COMMANDS.includes(command) && name === 'to') ? 'email' : ['cc', 'bcc'].includes(name) && ['invoice send', 'invoice correction send', 'invoice tax-supplement send'].includes(command) ? 'email' : name === 'expected-updated-at' ? 'datetime' : versionHash ? 'string' : INTEGERS.has(name) || spec.integers?.includes(name) ? 'integer' : DECIMALS.has(name) || spec.decimals?.includes(name) ? 'decimal' : JSON_FLAGS.has(name) || spec.json?.includes(name) ? 'json' : BOOLEAN_VALUES.has(name) || spec.booleans?.includes(name) ? 'boolean-string' : ['url', 'instance'].includes(name) ? 'url' : ['file', 'out', 'token-file', 'password-file', 'logo-path'].includes(name) ? 'path' : /^(?:date|from|to|as-of|service-period-start|service-period-end)$|(?:-at|-date|-until)$/.test(name) ? 'date' : 'string';
  const nullable = spec.nullable?.includes(name) || (noun === 'booking' && ['tax-category', 'tax-subcase', 'tax-rate', 'input-tax-deduction-percent', 'input-tax-deduction-basis', 'input-tax-deduction-reason'].includes(name)) || (['invoice add', 'invoice update'].includes(command) && ['delivery-date', 'service-period-start', 'service-period-end'].includes(name));
  const taxSupplementConstraints = !command.startsWith('invoice tax-supplement ') ? {} :
    ['id', 'draft-id', 'supplement-id', 'idempotency-key'].includes(name) ? { format: 'uuid' } :
    name === 'reason' ? { minLength: 10, maxLength: 2000 } :
    name === 'expected-version' ? { minimum: 1, maximum: Number.MAX_SAFE_INTEGER } : {};
  return { name, type, ...taxSupplementConstraints, ...(versionHash ? { pattern: '^[0-9a-f]{32}$' } : {}), ...(name === 'expected-snapshot-hash' ? { pattern: '^[0-9a-f]{64}$' } : {}), ...(name === 'cancel-reason' ? { maxLength: 2000 } : {}), ...(nullable ? { nullable: true, nullLiteral: 'null' } : {}), ...(spec.valuesFrom?.[name] ? { valuesFrom: spec.valuesFrom[name] } : {}), ...(['tax-category', 'tax-subcase'].includes(name) ? { valuesFrom: 'booking tax-cases --json' } : {}), ...(name === 'input-tax-deduction-percent' ? { minimum: 0, maximum: 100 } : {}), required: required.includes(name), repeatable: name === 'item' || (['cc', 'bcc'].includes(name) && ['invoice send', 'invoice correction send', 'invoice tax-supplement send'].includes(command)) || (command.startsWith('contact ') && ['type', 'role'].includes(name)) || name === 'manager', ...(choices ? { enum: choices } : {}), ...(name === 'timeout-ms' || name === 'page' || name === 'limit' ? { minimum: 1, ...(name === 'limit' ? { maximum: 100 } : {}) } : {}), ...(['token', 'token-file', 'token-stdin', 'password-file'].includes(name) ? { sensitive: true } : {}) };
}
function sample(o, command) {
  if (o.enum) return o.enum[0];
  if (o.type === 'email') return "'buchhaltung@example.com'";
  if (command.startsWith('invoice tax-supplement ') && o.name === 'value') return "'<tatsaechlich-erteilte-steuernummer>'";
  if (command.startsWith('invoice tax-supplement ') && o.name === 'reason') return "'<gepruefte-begruendung-mit-mindestens-zehn-zeichen>'";
  if (o.name === 'token') return command === 'user accept-invitation' ? "'<vai_TOKEN>'" : "'<va_TOKEN>'";
  if (o.type === 'integer') return o.name === 'year' ? '2026' : '1';
  if (o.type === 'decimal') return '19.99';
  if (o.type === 'date') return '2026-01-15';
  if (o.type === 'datetime') return "'<updated_at-aus-show>'";
  if (o.pattern === '^[0-9a-f]{32}$') return "'<version-aus-show>'";
  if (o.name === 'out' && command.endsWith(' preview')) return './vorschau.pdf';
  if (o.name === 'out' && command === 'ustva export') return './ustva-elster.xml';
  if (o.name === 'month' && command.startsWith('ustva ')) return '2026-Q3';
  if (o.name === 'out' && command === 'zm export') return './zm-elster.csv';
  if (o.name === 'period' && command.startsWith('zm ')) return '2026-Q4';
  if (o.type === 'url') return 'http://localhost:3020';
  if (o.name === 'period') return '2026-01';
  if (o.name === 'expected-fingerprint') return "'<64-kleine-hexzeichen-aus-preview>'";
  if (o.name === 'payment-terms') return `'{"kind":"relative","anchor":"issue_date","days":14}'`;
  if (command === 'invoice-template add' && o.name === 'items') return `'[{"description":"Beratung [MONAT JAHR]","quantity":"1","unit":"Monat","net_price":199900,"tax_rate":"19","service_period":{"kind":"month","offset":0}}]'`;
  if (command === 'invoice service-event add' && o.name === 'command') return `'{"type":"complete","item_id":"<uuid>","date":"2026-08-31","completed_confirmed":true}'`;
  if (command === 'invoice service-event add' && o.name === 'evidence') return `'{"document_id":"<uuid>","reason":"Tatsächlich geprüfter Abschlussbeleg"}'`;
  if (o.name === 'tax-context') return "'{}'";
  if (o.type === 'json') return "'[]'";
  if (o.type === 'path') return o.name === 'out' ? './export.dat' : './eingabe.dat';
  if (o.name === 'id' || o.name.endsWith('-id') || o.name === 'idempotency-key') return "'<uuid>'";
  return "'<text>'";
}

export function buildCatalog(handlers, aliases) {
  const names = [...new Set([...Object.keys(handlers), ...Object.keys(LOCAL_FLAGS), ...Object.keys(aliases)])].sort();
  const commands = names.map((name) => {
    const canonical = aliases[name] ?? name;
    const spec = EXTRA_ROUTES[canonical] ?? {};
    const flags = [...new Set([...GLOBAL_FLAGS, ...(LOCAL_FLAGS[canonical] ?? COMMAND_FLAGS[canonical] ?? (canonical === 'category' ? COMMAND_FLAGS.categories : EXTRA_ROUTES[canonical] ? extraFlags(spec) : []))])];
    const required = [...new Set([...(REQUIRED[canonical] ?? []), ...(spec.required ?? []), ...Object.values(spec.params ?? {}), ...(flags.includes('id') ? ['id'] : []), ...(spec.path?.includes(':period') ? ['period'] : []), ...(spec.download || ['invoice pdf', 'invoice xml'].includes(canonical) ? ['out'] : [])])];
    const options = flags.map((flag) => option(flag, canonical, spec, required));
    const conditionalRequirements = [...(CONDITIONAL[canonical] ?? [])];
    const conditionalPermissions = canonical === 'invoice finalize' ? [{ when: { 'pending-tax': true }, role: 'owner', tokenScopes: ['write', 'admin'] }, { when: { 'monthly-services': 'present' }, role: 'owner', tokenScopes: ['write', 'admin'] }] : canonical === 'invoice send' ? [{ when: { 'invoice.pending_tax': 'present' }, role: 'owner', tokenScopes: ['write', 'admin'] }, { when: { 'invoice.monthly_service': true }, role: 'owner', tokenScopes: ['write', 'admin'] }] : canonical === 'invoice payment add' ? [{ when: { 'invoice.monthly_service': true }, role: 'owner', tokenScopes: ['write', 'admin'] }] : [];
    if (['invoice finalize', 'invoice send'].includes(canonical)) conditionalPermissions.push({ when: { force: true }, role: 'owner', tokenScopes: ['write', 'admin'] });
    if (['contact add', 'contact update'].includes(canonical)) {
      for (const field of ['street', 'zip', 'city', 'country', 'address-kind']) conditionalRequirements.push({ when: {}, mutuallyExclusive: ['addresses', field] });
      conditionalRequirements.push({ when: {}, mutuallyExclusive: ['types', 'type'] }, { when: {}, mutuallyExclusive: ['roles', 'role'] });
      if (canonical === 'contact add') conditionalRequirements.push({ when: {}, forbidden: ['logo-path'] });
      if (canonical === 'contact update') conditionalRequirements.push({ when: { 'logo-path': 'present' }, forbidden: flags.filter((field) => !GLOBAL_FLAGS.includes(field) && !['id', 'logo-path'].includes(field)) });
    }
    if (canonical === 'invoice-template add') {
      for (const field of ['contact-id', 'buyer-snapshot', 'notes', 'items']) conditionalRequirements.push({ when: {}, mutuallyExclusive: ['from-invoice-json', field] });
      conditionalRequirements.push({ when: { 'from-invoice-json': null }, required: ['contact-id', 'items', 'payment-terms'], forbidden: ['template-periods'] });
    }
    if (canonical.endsWith(' update') && spec.contract !== 'tax-supplement-draft-update') conditionalRequirements.push({ when: {}, atLeastOne: flags.filter((f) => !GLOBAL_FLAGS.includes(f) && !['id', 'expected-version', 'expected-updated-at', 'cancel-reason'].includes(f)) });
    const action = canonical.split(' ').at(-1);
    let effect = ['add', 'update', 'rm', 'post', 'reverse', 'link-doc', 'unlink-doc', 'finalize', 'send', 'convert', 'create', 'revoke', 'ensure', 'lock', 'unlock', 'invite', 'accept-invitation', 'depreciate', 'dispose', 'package'].includes(action) || (['POST', 'PUT', 'PATCH', 'DELETE'].includes(spec.method) && !spec.readOnly) || canonical === 'setup' ? 'write' : 'read';
    if (spec.download || ['invoice pdf', 'invoice xml'].includes(canonical)) effect = 'download';
    if (spec.optionalDownload) effect = 'read-or-download';
    if (Object.hasOwn(LOCAL_FLAGS, canonical)) effect = ['config set', 'auth login', 'auth logout', 'context add', 'context use', 'context remove'].includes(canonical) ? 'local-write' : ['health', 'auth whoami', 'doctor'].includes(canonical) ? 'read' : 'local-read';
    const positionals = canonical === 'config set' ? [{ name: 'key', required: true, enum: ['instance'] }, { name: 'url', required: true }] : canonical.startsWith('context ') && canonical !== 'context list' ? [{ name: 'name', required: canonical !== 'context show' }] : flags.includes('id') ? [{ name: 'id', required: false, alternativeTo: 'id' }] : flags.includes('closing-id') ? [{ name: 'closing-id', required: false, alternativeTo: 'closing-id' }] : flags.includes('file') ? [{ name: 'file', required: false, alternativeTo: 'file' }] : [];
    const exampleOptions = options.filter((o) => o.required);
    if (canonical === 'invoice-template add') for (const field of ['contact-id', 'payment-terms', 'items']) exampleOptions.push(options.find((o) => o.name === field));
    if (['invoice update', 'quote update'].includes(canonical)) exampleOptions.push(options.find((o) => o.name === 'expected-version'));
    if (canonical === 'invoice payment add') exampleOptions.push(options.find((o) => o.name === 'amount'));
    if (['invoice preview', 'quote preview'].includes(canonical)) exampleOptions.unshift(options.find((o) => o.name === 'draft-id'));
    if (canonical.endsWith(' update') && spec.contract !== 'tax-supplement-draft-update') exampleOptions.push(options.find((o) => conditionalRequirements.find((r) => r.atLeastOne)?.atLeastOne.includes(o.name)));
    let example = `openfibu ${name}${positionals.filter((p) => p.required).map((p) => p.name === 'name' ? ' dev' : p.name === 'key' ? ' instance' : ' http://localhost:3020').join('')}${exampleOptions.map((o) => ` --${o.name}${o.type === 'boolean' ? '' : ` ${sample(o, canonical)}`}`).join('')}`;
    if (canonical === 'invoice add') example += ' --item "Beratung | 1 | 19.99 | 19 | Std | 2026-01-01 | 2026-01-15"';
    if (canonical === 'company profile set') example = PROFILE_EXAMPLE;
    if (canonical === 'quote add') example += ' --item "Beratung | 1 | 19.99 | 19"';
    if (canonical === 'auth login') example += ' --token-stdin';
    if (canonical === 'invoice refund add') example += " --correction-id '<uuid>'";
    if (!effect.startsWith('local-') || canonical.startsWith('auth ')) example += ' --instance http://localhost:3020';
    const permissions = routePermissions(canonical, spec);
    return { name, ...(aliases[name] ? { aliasOf: canonical } : {}), summary: NOTES[canonical] ?? `${name}: ${effect === 'write' ? 'Ändert serverseitige Daten; fachliche Prüfung erfolgt in der API.' : effect === 'download' ? 'Liest Original/Export und schreibt --out privat.' : effect === 'read' ? 'Liest Daten ohne fachlichen Schreibauftrag.' : 'Lokaler CLI-Befehl.'}`, effect, ...(permissions ? { permissions } : {}), ...(conditionalPermissions.length ? { conditionalPermissions } : {}), options, positionals, conditionalRequirements, examples: [example] };
  });
  return { schemaVersion: 1, version: VERSION, commands };
}

export function leafHelp(command) {
  return [`openfibu ${command.name}`, command.summary, `Wirkung: ${command.effect}`, command.aliasOf ? `Alias für: ${command.aliasOf}` : '',
    command.permissions ? `Berechtigung: ${permissionText(command.permissions)}` : '',
    ...(command.conditionalPermissions ?? []).map((p) => `Berechtigung bei ${JSON.stringify(p.when)}: Owner; Token-Scopes ${p.tokenScopes.join(' und ')}`),
    command.positionals.length ? `Argumente: ${command.positionals.map((p) => `${p.name}${p.required ? ' (Pflicht)' : ' (optional)'}`).join(', ')}` : '',
    'Optionen:', ...command.options.map((o) => `  --${o.name}${o.type === 'boolean' ? '' : ` <${o.type}>`}${o.required ? ' (Pflicht)' : ''}${o.repeatable ? ' (wiederholbar)' : ''}${o.nullable ? ' (Literal null erlaubt)' : ''}${o.valuesFrom ? `, Werte: ${o.valuesFrom}` : ''}${o.enum ? `: ${o.enum.join('|')}` : ''}`),
    ...(command.conditionalRequirements.length ? ['Bedingungen:', ...command.conditionalRequirements.map((r) => `  ${JSON.stringify(r)}`)] : []),
    'Beispiel:', ...command.examples.map((e) => `  ${e}`)].filter(Boolean).join('\n');
}

export function llmsDocs(catalog, full = false) {
  const intro = `# OpenFibu Agent-CLI\n\nDeutschsprachige Buchhaltung. Plain ESM, Node >=22, keine externen Laufzeitabhängigkeiten.\n\n## Verbindliche Regeln\n\n- Tests ausschließlich lokal auf http://localhost:3020, niemals auf Produktion. Produktion nur für ausdrücklich beauftragte echte beleggestützte Vorgänge.\n- Vor jedem Schreibauftrag Ziel mit context show oder doctor --json prüfen. Keine Testbuchungen oder erfundenen Belege, Beträge, Identitäten, Scopes oder Behördenannahmen.\n- --json liefert rohe API-Daten auf stdout. Fehler als JSON auf stderr, Exit 1. Erfolg nicht aus leerem stdout ableiten.\n- EUR als Dezimalstrings übergeben; API-Minor-Units haben SCALE=4. Keine clientseitige Buchhaltungslogik erfinden.\n- Vollständige IDs unverändert verwenden. Bei paginierten Listen --page und --limit verwenden, maximal 100. invoice tax-supplement list liefert dagegen das vollständige Array ohne Paging-Optionen.\n- Vor Mutation präzise Blatthilfe lesen: openfibu invoice refund add --help. commands --json enthält Typen, Pflichtfelder, Bedingungen, Aliase und Wirkungen.\n- write ändert Daten; download schreibt lokale Dateien; conditional-write kann schreiben. Import ohne --commit ist Vorschau. Keine blinden Wiederholungen nach Transportfehlern.\n- Tokens niemals ausgeben oder in Befehlszeilen/Logs kopieren. auth login --token-stdin oder --token-file verwenden. Tokenformat exakt va_ plus 48 kleine Hexzeichen. Genau ein LF/CRLF am Ende der Pipe/Datei erlaubt.\n- Kontextdateien enthalten ausschließlich URLs, niemals Tokens. context add dev --url http://localhost:3020 --scope local; context use dev --scope local. Änderungen verlangen explizites local/global.\n- Auswahl: --instance > ACCOUNTING_INSTANCE > lokale Auswahl > globale Auswahl. --context ist explizite Auswahl vor Umgebung; gemeinsam mit --instance verboten. Gleiche Namen: lokal vor global, --scope bei context show überschreibt dies. Aktive Kontexte werden nur in ihrem eigenen Scope aufgelöst.\n- context use ersetzt die bisherige Instanz im gleichen Scope. Gleichzeitiges instance/context in einer Datei ist ein Fehler, kein stiller Fallback. Entfernen löscht keine Tokens. Tokenauflösung bleibt hostbasiert, lokal vor global.\n- doctor liest nur /health und /v1/stats. 401 ungültig, 403 fehlende Berechtigung, Netzwerkfehler unbestimmt. Keine erfundenen Token-Scopes oder Benutzeridentitäten. --debug enthält nur sichere Transportdiagnose auf stderr; --timeout-ms setzt eine positive Millisekundenfrist.\n- Rechnungsfinalisierung, Versand, Zahlung, Storno, Korrektur und Rückzahlung sind verschiedene Vorgänge. Abschlussvorbereitung ist kein fertiger HGB-Abschluss und keine Steuerübermittlung.\n- Token-Scopes: GET braucht read, jeder POST, PUT, PATCH und DELETE braucht write, auch schreibfreie Vorschauen per POST. Monatssperre, Monatsübersicht und Z3-Export verlangen Inhaber und zusätzlich admin. Benutzer, Einladungen und Token-Anlage gehen per CLI mit dem Token eines Inhabers mit admin, dazu read zum Lesen und write für Änderungen. Ein neuer Token bekommt höchstens die Scopes und die Laufzeit des aufrufenden Tokens. Einladungstoken und neuer API-Token erscheinen genau einmal auf stdout. Passwörter, Sessions und Bankzugänge bleiben in der Inhaber-Web-Session. Die Blatthilfe nennt die Berechtigung je Befehl.\n- Neue Rechnungsentwürfe haben das Format ZUGFeRD; PDF und XRechnung sind beim finalize/send wählbar. Positions- und Gesamtrabatte sind unterstützt.\n\n## Einstieg\n\nopenfibu --version\nopenfibu commands --json\nopenfibu context list --json\nopenfibu doctor --json\nopenfibu completion bash\nopenfibu completion zsh\nopenfibu docs llms --full\n`;
  const bookingNotes = `\n## Bankquelle, Zuordnung und Journal\n\n${BOOKING_STATUS_HELP}\n\n## Optionale historische Erfassungskontrollen\n\n${BOOKING_CONTROLS_HELP}\n\n## Steuerfälle, Vorsteuer und Stammkapital\n\n${BOOKING_TAX_HELP}\n\n## Offene Verbindlichkeit ausgleichen\n\n${SETTLE_HELP}\n\n## Periodensperre\n\n${PERIOD_HELP}\n`;
  const invoiceNotes = `\n## Verkäuferstammdaten\n\n${CONTACT_DETAILS_HELP}\n\n${NOTES['invoice add']}\n\n## Rechnungsvorlagen\n\n${INVOICE_TEMPLATE_HELP}\n\n## Monatsleistungen und belegte Ereignisse\n\n${MONTHLY_SERVICE_HELP}\n\n## PDF-Rechnungen und Steuernummer-Ergänzungen\n\n${INVOICE_PDF_HELP}\n\n${TAX_SUPPLEMENT_HELP}\n`;
  const workflowNotes = `\n## Jahresabschluss\n\n${ANNUAL_CLOSING_HELP}\n\n## Mahnen\n\n${REMINDER_HELP}\n\n## Steuerergänzung als Sammelaktion\n\n${TAX_SUPPLEMENT_BATCH_HELP}\n\n## Vorschauen und Übersichten\n\n${PREVIEW_HELP}\n\n${OVERVIEW_HELP}\n\n## Unternehmensform und Beteiligte\n\n${COMPANY_HELP}\n\n## Verein, Stiftung, Genossenschaft, WEG und öffentliche Hand\n\n${NONPROFIT_HELP}\n\n## Termine, Grenzen und Steuervorschau\n\n${COMPANY_TAX_HELP}\n`;
  return full ? `${intro}${bookingNotes}${invoiceNotes}${workflowNotes}\n## Vollständiger Befehlskatalog\n\n${catalog.commands.map((c) => `### ${c.name}\n\n${leafHelp(c)}\n`).join('\n')}` : `${intro}${bookingNotes}${invoiceNotes}${workflowNotes}`;
}

/** Emit shell literals only from static metadata. Never inspect config or tokens. */
export function completionScript(catalog, shell) {
  const candidates = new Map([['', new Set()]]);
  for (const command of catalog.commands) {
    const parts = command.name.split(' ');
    for (let i = 0; i <= parts.length; i++) {
      const prefix = parts.slice(0, i).join(' ');
      if (!candidates.has(prefix)) candidates.set(prefix, new Set());
      if (i < parts.length) candidates.get(prefix).add(parts[i]);
      if (i === parts.length) for (const option of command.options) candidates.get(prefix).add(`--${option.name}`);
    }
  }
  for (const values of candidates.values()) for (const flag of GLOBAL_FLAGS) values.add(`--${flag}`);
  const bools = [...BOOLEAN_FLAGS].map((s) => `--${s}`).join('|');
  const cases = [...candidates].sort(([a], [b]) => a.localeCompare(b, 'en')).map(([prefix, values]) => `    '${prefix}') choices='${[...values].sort().join(' ')}' ;;`).join('\n');
  const prefixes = [...candidates.keys()].sort().map((prefix) => `'${prefix}'`).join('|');
  const enumCases = catalog.commands.flatMap((c) => c.options.filter((o) => o.enum && o.type !== 'boolean').map((o) => `    '${c.name}|--${o.name}') choices='${o.enum.join(' ')}' ;;`)).join('\n');
  const zsh = shell === 'zsh';
  return `${zsh ? '#compdef openfibu\n' : ''}# Aus dem CLI-Befehlskatalog generiert. Keine Konfigurations-/Tokenabfrage.\n_openfibu() {\n  local current previous prefix='' candidate word skip=0 choices='' i\n${zsh ? '  current=${words[CURRENT]}; previous=${words[CURRENT-1]}\n  for ((i=2; i<CURRENT; i++)); do\n    word=${words[i]}' : '  current=${COMP_WORDS[COMP_CWORD]}; previous=${COMP_WORDS[COMP_CWORD-1]}\n  for ((i=1; i<COMP_CWORD; i++)); do\n    word=${COMP_WORDS[i]}'}\n    if [ "$skip" = 1 ]; then skip=0; continue; fi\n    case "$word" in\n      ${bools}|-j|-h|--*=*) continue ;;\n      --*) skip=1; continue ;;\n    esac\n    candidate="\${prefix:+$prefix }$word"\n    case "$candidate" in\n      ${prefixes}) prefix="$candidate" ;;\n    esac\n  done\n  case "$prefix" in\n${cases}\n  esac\n  case "$prefix|$previous" in\n${enumCases}\n  esac\n${zsh ? '  local -a suggestions\n  suggestions=(${=choices})\n  compadd -- $suggestions' : '  COMPREPLY=( $(compgen -W "$choices" -- "$current") )'}\n}\n${zsh ? 'compdef _openfibu openfibu' : 'complete -F _openfibu openfibu'}\n`;
}
