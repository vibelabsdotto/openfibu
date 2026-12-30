import type { JsonSchema } from './json-schema';

/**
 * What /mcp offers of the HTTP API: one entry per route. `operations.spec.ts`
 * fails when a route has none, so a new endpoint is always a decision.
 *
 * read   changes nothing
 * write  drafts, master data, notes: can be changed again
 * commit final, deleting, or leaves the company (journal, mail, lock)
 */
export type Effect = 'read' | 'write' | 'commit';

export interface Offered {
  route: string;
  name: string;
  effect: Effect;
  summary: string;
  /** What an agent must know and the schema cannot say. */
  notes?: string;
  /** Read function that shows the result before this one is called. */
  checkFirst?: string;
  /** Answers with a file: `download_file` instead of `read`. */
  file?: true;
  /** Takes a file: `upload_file`. `optional`: also works without one. */
  upload?: 'optional' | 'required';
  /** Fields the DTO does not describe, or describes too loosely. */
  fields?: Record<string, JsonSchema>;
  required?: string[];
  /** DTO fields this function does not take. */
  omit?: string[];
}
export interface Blocked {
  route: string;
  blocked: string;
}
export type Operation = Offered | Blocked;

const op =
  (effect: Effect) =>
  (
    route: string,
    name: string,
    summary: string,
    extra: Omit<Offered, 'route' | 'name' | 'effect' | 'summary'> = {},
  ): Offered => ({ route, name, effect, summary, ...extra });
const read = op('read');
const write = op('write');
const commit = op('commit');
const blocked = (route: string, reason: string): Blocked => ({
  route,
  blocked: reason,
});

const text = (description: string): JsonSchema => ({
  type: 'string',
  description,
});
const choice = (values: string[], description?: string): JsonSchema => ({
  type: 'string',
  enum: values,
  ...(description ? { description } : {}),
});
const flag = (description: string): JsonSchema => ({
  type: 'boolean',
  description,
});
const day = (description: string): JsonSchema => ({
  type: 'string',
  format: 'date',
  description,
});
const id = (description: string): JsonSchema => ({
  type: 'string',
  format: 'uuid',
  description,
});
const ids = (description: string): JsonSchema => ({
  type: 'array',
  items: { type: 'string', format: 'uuid' },
  description,
});
const whole = (description: string): JsonSchema => ({
  type: 'integer',
  minimum: 1,
  description,
});

const archived = flag('true zeigt die entfernten Einträge');
const paged = { page: whole('Seite, ab 1'), limit: whole('Einträge je Seite') };
const month = text('Monat als YYYY-MM');
const period = text('Zeitraum als YYYY-MM');
const taxPeriod = text('Monat als YYYY-MM oder Quartal als YYYY-Q1');
const year = text('Kalenderjahr als YYYY');
const ADMIN = 'Nur Inhaber mit Vollzugriff.';
const OWNER = 'Nur Inhaber.';
const FINGERPRINT =
  'expected_fingerprint kommt unverändert aus der Prüfung. Ändert sich dazwischen etwas, lehnt die API ab: neu prüfen.';
const VERSION =
  'expected_version oder expected_updated_at aus dem zuletzt gelesenen Stand mitgeben, dann überschreibt niemand fremde Änderungen.';
const DELETE =
  'Löscht endgültig. can_delete und delete_block_reason im gelesenen Eintrag sagen vorher, ob es geht.';
const MAIL =
  'Verschickt eine echte E-Mail. Empfänger und Inhalt vorher vom Benutzer bestätigen lassen. Ohne to geht sie an die Adresse des Kunden.';
const FORM =
  'Nur bei passender Unternehmensform, sonst 409 mit Grund. Beträge in Euro.';

const party: JsonSchema = {
  type: 'object',
  description:
    'Eingefrorene Anschrift. Normalerweise weglassen: Sie kommt aus contact_id oder seller_contact_id.',
  properties: {
    name: { type: 'string' },
    street: { type: 'string' },
    zip: { type: 'string' },
    city: { type: 'string' },
    country: text('Ländercode mit zwei Buchstaben, z. B. DE'),
    email: { type: 'string' },
    tax_number: { type: 'string' },
    tax_id: text('USt-IdNr.'),
  },
};
const discount: JsonSchema = {
  type: 'object',
  properties: {
    kind: choice(['percent', 'amount']),
    value: text('Prozent oder Euro, z. B. "10"'),
  },
  required: ['kind', 'value'],
  additionalProperties: false,
};
const item: JsonSchema = {
  type: 'object',
  properties: {
    article_id: id('Artikel, aus dem die Position stammt'),
    name: text('Titel der Position'),
    description: { type: 'string' },
    quantity: text('Menge, z. B. "1" oder "2.5"'),
    unit: text('Einheit, z. B. Stk oder Std'),
    net_price_eur: text('Netto-Einzelpreis in Euro, z. B. "100.00"'),
    tax_rate: text('Steuersatz in Prozent: "19", "7" oder "0"'),
    discount,
    service_period_start: day('Beginn der Leistung dieser Position'),
    service_period_end: day('Ende der Leistung dieser Position'),
    tax_exemption_reason: text('Grund bei 0 %'),
  },
  required: ['name', 'quantity', 'unit', 'net_price_eur', 'tax_rate'],
};
const terms: JsonSchema = {
  type: 'object',
  description:
    'Zahlungsziel. In Tagen: {"kind":"relative","anchor":"issue_date","days":14}. Festes Datum: {"kind":"fixed","due_date":"2026-01-31"}. Freier Text: {"kind":"custom","due_date":"2026-01-31","text":"…"}.',
  properties: {
    kind: choice(['relative', 'fixed', 'custom']),
    anchor: { const: 'issue_date' },
    days: { type: 'integer', minimum: 0, maximum: 3650 },
    due_date: { type: 'string', format: 'date' },
    text: { type: 'string', maxLength: 2000 },
  },
};
/** Works in every free text of an invoice or quote (invoices/highlight.ts). */
const HIGHLIGHT = '**Text** steht im PDF fett und rot.';
const extraText = text(`Zusatztext unter den Positionen. ${HIGHLIGHT}`);
const settings: JsonSchema = {
  type: 'object',
  description: 'Texte und Regeln des Dokuments. Alles freiwillig.',
  properties: {
    subject: text('Betreff'),
    header_text: text(`Text vor den Positionen. ${HIGHLIGHT}`),
    footer_text: text(`Text nach den Positionen. ${HIGHLIGHT}`),
    contact_person: { type: 'string' },
    cost_center: { type: 'string' },
    currency: choice(['EUR', 'USD', 'GBP', 'CHF']),
    language: choice(['de', 'en']),
    payment_method: choice([
      'bank_transfer',
      'cash',
      'direct_debit',
      'paypal',
      'credit_card',
      'netting',
      'cheque',
    ]),
    cash_discount: {
      type: 'object',
      properties: { days: { type: 'integer' }, percent: { type: 'string' } },
    },
    discount,
    tax_regime: choice(
      [
        'domestic',
        'domestic_exempt',
        'reverse_charge',
        'reverse_charge_eu',
        'intra_community',
        'export',
        'non_taxable_abroad',
        'small_business',
      ],
      'Steuerregel, Standard domestic. Nie raten: Im Zweifel den Benutzer fragen.',
    ),
    place_of_supply: { const: 'domestic' },
    tax_exemption_reason: { type: 'string' },
  },
};
const saleFields: Record<string, JsonSchema> = {
  contact_id: id('Kunde, aus contacts.list'),
  seller_contact_id: id('Eigenes Firmenprofil: contacts.list mit type own'),
  issue_date: day('Rechnungsdatum'),
  due_date: day('Fällig am; ergibt sich sonst aus payment_terms'),
  valid_until: day('Nur Angebote: gültig bis'),
  delivery_date: day('Leistungsdatum'),
  service_period_start: day('Beginn des Leistungszeitraums'),
  service_period_end: day('Ende des Leistungszeitraums'),
  payment_terms: terms,
  document_settings: settings,
  items: { type: 'array', minItems: 1, maxItems: 200, items: item },
  buyer_reference: text('Referenz oder Leitweg-ID des Kunden'),
  notes: extraText,
  document_ids: ids('Anhänge aus invoices.upload_attachment'),
  recipient: {
    type: 'object',
    description: 'Abweichender Empfänger der Sendung',
    properties: {
      name: { type: 'string' },
      street: { type: 'string' },
      zip: { type: 'string' },
      city: { type: 'string' },
      country: { type: 'string' },
      address_extra: { type: 'string' },
    },
  },
  seller_snapshot: party,
  buyer_snapshot: party,
};
const mail: Record<string, JsonSchema> = {
  to: text('E-Mail-Adresse; leer nimmt die des Kunden'),
  cc: { type: 'array', items: { type: 'string', format: 'email' } },
  bcc: { type: 'array', items: { type: 'string', format: 'email' } },
};
const reminder: Record<string, JsonSchema> = {
  invoice_id: id('Rechnung'),
  level: {
    type: 'integer',
    enum: [1, 2, 3],
    description: '1 Zahlungserinnerung, 2 Mahnung, 3 letzte Mahnung',
  },
};
const VERSIONED = {
  expected_version: { type: 'integer', description: 'Gelesene Version' },
};
const assetFields: Record<string, JsonSchema> = {
  method: choice(
    ['linear', 'declining', 'gwg'],
    'gwg: geringwertiges Wirtschaftsgut bis 800 € netto',
  ),
  useful_life_years: whole('Nutzungsdauer in Jahren'),
};
const POSITIONS =
  'coa_id ist das Sollkonto, counter_coa_id das Habenkonto (IDs aus accounts.list).';

export const OPERATIONS: readonly Operation[] = [
  // Überblick
  read('GET /health', 'system.health', 'Läuft der Server?'),
  read('GET /v1/stats', 'overview.stats', 'Kennzahlen des Unternehmens'),
  read(
    'GET /v1/dashboard',
    'overview.dashboard',
    'Einnahmen, Ausgaben und Verlauf eines Jahres',
    {
      fields: {
        account_id: text('Nur dieses Bankkonto'),
        basis: choice(['bank', 'journal'], 'Bankumsätze oder Buchungen'),
      },
    },
  ),
  read(
    'GET /v1/dashboard/worklist',
    'overview.worklist',
    'Was ist zu tun? Offene Arbeit über alle Bereiche',
  ),
  read(
    'GET /v1/deadlines',
    'deadlines.list',
    'Steuer- und Abgabetermine des Unternehmens',
  ),
  write(
    'PUT /v1/deadlines/done',
    'deadlines.mark_done',
    'Termin als erledigt oder wieder offen vermerken',
    { notes: 'Eigene Notiz, keine Übermittlung an ein Amt.' },
  ),

  // Kontakte
  read(
    'GET /v1/contacts',
    'contacts.list',
    'Kunden, Lieferanten und andere Kontakte suchen',
    {
      fields: {
        type: choice(['customer', 'supplier', 'own', 'insurance', 'other']),
        search: text('Name, E-Mail oder Ort'),
        archived,
        ...paged,
      },
      notes: 'type own ist das eigene Firmenprofil.',
    },
  ),
  read('GET /v1/contacts/:id', 'contacts.get', 'Einen Kontakt lesen'),
  read(
    'GET /v1/contacts/:id/history',
    'contacts.history',
    'Änderungsverlauf eines Kontakts',
    { fields: paged },
  ),
  read('GET /v1/contacts/:id/logo', 'contacts.logo', 'Firmenlogo laden', {
    file: true,
  }),
  write('POST /v1/contacts', 'contacts.create', 'Kontakt anlegen', {
    notes:
      'Vorher mit contacts.list suchen, sonst entstehen Dubletten. Das eigene Unternehmen ist types own mit entity_type company, auch bei einer Einzelperson, und existiert nur einmal.',
    fields: {
      types: {
        type: 'array',
        items: choice(['customer', 'supplier', 'own', 'insurance', 'other']),
      },
    },
  }),
  write('PUT /v1/contacts/:id', 'contacts.update', 'Kontakt ändern', {
    notes: `Nur die angegebenen Felder ändern sich; addresses ersetzt alle Anschriften. ${VERSION}`,
  }),
  write(
    'POST /v1/contacts/:id/logo',
    'contacts.upload_logo',
    'Logo des Firmenprofils hochladen (PNG)',
    { upload: 'required' },
  ),
  commit('DELETE /v1/contacts/:id', 'contacts.delete', 'Kontakt löschen', {
    notes: DELETE,
  }),

  // Artikel
  read('GET /v1/articles', 'articles.list', 'Artikel und Leistungen', {
    fields: { active: flag('Nur aktive'), archived },
  }),
  read('GET /v1/articles/:id', 'articles.get', 'Einen Artikel lesen'),
  write('POST /v1/articles', 'articles.create', 'Artikel anlegen', {
    omit: ['net_price'],
    required: ['net_price_eur'],
  }),
  write('PUT /v1/articles/:id', 'articles.update', 'Artikel ändern', {
    omit: ['net_price'],
    notes: VERSION,
  }),
  commit('DELETE /v1/articles/:id', 'articles.delete', 'Artikel löschen', {
    notes: DELETE,
  }),

  // Belege
  read(
    'GET /v1/documents',
    'documents.list',
    'Belege mit Zuordnung und Prüfstatus',
    { fields: { archived } },
  ),
  read('GET /v1/documents/:id', 'documents.get', 'Einen Beleg lesen'),
  read(
    'GET /v1/documents/:id/file',
    'documents.file',
    'Originaldatei eines Belegs laden',
    { file: true },
  ),
  write(
    'POST /v1/documents',
    'documents.create',
    'Beleg erfassen und Datei hochladen',
    {
      upload: 'optional',
      fields: {
        date: day('Datum auf dem Beleg'),
        number: text(
          'Eigene Belegnummer; leer vergibt OpenFibu die nächste Nummer',
        ),
        counterparty: text('Aussteller oder Empfänger'),
        currency: choice(['EUR', 'USD', 'GBP', 'CHF']),
      },
      notes:
        'Mit Datei: upload_file. Ohne Datei: write, dann gibt es nur die Angaben. Ein Beleg allein bucht nichts.',
    },
  ),
  write('PUT /v1/documents/:id', 'documents.update', 'Belegangaben ergänzen', {
    omit: ['number', 'date'],
    fields: { currency: choice(['EUR', 'USD', 'GBP', 'CHF']) },
    notes: 'Nummer, Datum und Datei bleiben unverändert.',
  }),
  commit('DELETE /v1/documents/:id', 'documents.delete', 'Beleg löschen', {
    notes: DELETE,
  }),

  // Bankkonten und Bankabruf
  read('GET /v1/bank-accounts', 'bank_accounts.list', 'Bankkonten und Kasse', {
    fields: { archived },
  }),
  read('GET /v1/bank-accounts/:id', 'bank_accounts.get', 'Ein Konto lesen'),
  read(
    'GET /v1/bank-accounts/:id/history',
    'bank_accounts.history',
    'Änderungsverlauf eines Kontos',
    { fields: paged },
  ),
  write('POST /v1/bank-accounts', 'bank_accounts.create', 'Konto anlegen'),
  write('PUT /v1/bank-accounts/:id', 'bank_accounts.update', 'Konto ändern'),
  commit(
    'DELETE /v1/bank-accounts/:id',
    'bank_accounts.delete',
    'Konto löschen',
    { notes: DELETE },
  ),
  read(
    'GET /v1/banking/status',
    'banking.status',
    'Ist der Bankabruf eingerichtet?',
  ),
  read(
    'GET /v1/banking/sync',
    'banking.sync_status',
    'Stand des letzten Bankabrufs je Konto',
  ),
  commit(
    'POST /v1/banking/sync',
    'banking.sync',
    'Umsätze aller verbundenen Banken abrufen und übernehmen',
    {
      fields: {
        from: day('Umsätze ab'),
        to: day('Umsätze bis'),
        account_ids: ids('Nur diese Bankkonten'),
        preview: flag('Nur zeigen, nichts übernehmen'),
      },
      notes:
        'Übernimmt neue Umsätze und trägt eindeutige Zahlungen an Rechnungen ein. preview true zeigt nur. Läuft im Hintergrund: Danach banking.sync_status lesen. Wartet eine Bank auf Freigabe, bestätigt der Benutzer sie in der Banking-App; dann banking.continue.',
    },
  ),
  read(
    'GET /v1/banking/connections',
    'banking.connections',
    'Verbundene Banken',
    { fields: { archived, ...paged } },
  ),
  read(
    'GET /v1/banking/connections/:id',
    'banking.connection',
    'Eine Bankverbindung lesen',
  ),
  read(
    'GET /v1/banking/operations/:id',
    'banking.operation',
    'Stand eines Bankauftrags lesen',
  ),
  commit(
    'POST /v1/banking/operations/:id/continue',
    'banking.continue',
    'Bankauftrag nach der Freigabe in der App fortsetzen',
    {
      fields: {
        tan_method_id: text('Gewähltes Verfahren'),
        tan_media_name: text('Gewähltes Gerät'),
      },
      notes:
        'Übernimmt danach die Umsätze wie banking.sync. Eine TAN nimmt diese Schnittstelle nicht an. Verlangt die Bank eine, gibt der Benutzer sie in der Weboberfläche ein.',
    },
  ),
  write(
    'POST /v1/banking/operations/:id/cancel',
    'banking.cancel',
    'Wartenden Bankauftrag abbrechen',
  ),
  read('GET /v1/banking/imports', 'banking.imports', 'Bankabrufe und Dateien', {
    fields: { archived, ...paged },
  }),
  read(
    'GET /v1/banking/imports/:id',
    'banking.import',
    'Umsätze eines Imports mit Prüfstatus',
  ),
  write(
    'POST /v1/banking/imports/file',
    'banking.import_file',
    'Kontoauszug als Datei einlesen (CAMT, MT940, CSV)',
    {
      upload: 'required',
      fields: { account_name: text('Name für ein neues Konto') },
      notes:
        'Zeigt die Umsätze nur an. Übernommen werden sie mit banking.commit_import.',
    },
  ),
  commit(
    'POST /v1/banking/imports/:id/commit',
    'banking.commit_import',
    'Umsätze eines Imports übernehmen',
    {
      checkFirst: 'banking.import',
      fields: {
        version: {
          type: 'integer',
          minimum: 1,
          description: 'version des gelesenen Imports',
        },
        transaction_ids: ids('Umsätze, die übernommen werden'),
        reviewed_ids: ids('Davon bewusst bestätigte mögliche Dubletten'),
      },
      required: ['version', 'transaction_ids'],
    },
  ),
  ...[
    'POST /v1/banking/connections',
    'PATCH /v1/banking/connections/:id',
    'DELETE /v1/banking/connections/:id',
    'PUT /v1/banking/connections/:id/credentials',
    'DELETE /v1/banking/connections/:id/credentials',
    'PUT /v1/banking/connections/:id/accounts',
    'POST /v1/banking/connections/:id/operations',
  ].map((route) =>
    blocked(
      route,
      'Banken, PIN und Konten verbindet der Inhaber in der Weboberfläche unter Bank.',
    ),
  ),
  ...[
    'POST /v1/banking/imports/:id/withdraw',
    'POST /v1/banking/imports/:id/discard',
    'POST /v1/banking/bookings/:id/restore',
  ].map((route) =>
    blocked(
      route,
      'Importe zurücknehmen oder wiederherstellen geht nur in der Weboberfläche.',
    ),
  ),

  // Buchungen
  read('GET /v1/bookings', 'bookings.list', 'Buchungen und Bankumsätze', {
    fields: {
      type: choice(['bank', 'entry'], 'Bankumsatz oder Buchung'),
      from: day('Ab'),
      to: day('Bis'),
      coa: id('Konto'),
      contact: id('Kontakt'),
      currency: choice(['EUR', 'USD', 'GBP', 'CHF']),
      min: text('Mindestbetrag in Euro'),
      max: text('Höchstbetrag in Euro'),
      include_counter: flag('Auch die Gegenseite zeigen'),
      flat: flag('Teilbuchungen als eigene Zeilen'),
      archived,
      page: whole('Seite, ab 1'),
      limit: { type: 'integer', minimum: 1, maximum: 100 },
    },
    notes:
      'Ist die Seite voll, geht es auf der nächsten weiter. Für Bankumsätze ist bookings.bank_transactions besser, fürs Journal bookings.journal.',
  }),
  read(
    'GET /v1/bookings/bank-transactions',
    'bookings.bank_transactions',
    'Bankumsätze suchen, auch noch nicht zugeordnete',
    {
      fields: {
        search: text('Empfänger, Verwendungszweck oder Betrag'),
        from: day('Ab'),
        to: day('Bis'),
        bank_account: text('Bankkonto-ID'),
        allocation: choice(
          ['unassigned', 'partial', 'complete'],
          'unassigned: noch nicht kontiert',
        ),
        journal: choice(['unposted', 'partial', 'posted']),
        documents: choice(['present', 'missing']),
        sort: choice(['booking_date', 'amount']),
        direction: choice(['asc', 'desc']),
        archived,
        ...paged,
      },
    },
  ),
  read(
    'GET /v1/bookings/bank-transactions/:id',
    'bookings.bank_transaction',
    'Einen Bankumsatz mit Zuordnung lesen',
  ),
  read(
    'GET /v1/bookings/bank-transactions/:id/candidates',
    'bookings.bank_candidates',
    'Passende Entwürfe und offene Verbindlichkeiten zu einem Umsatz',
  ),
  write(
    'POST /v1/bookings/bank-transactions/:id/entries',
    'bookings.assign_entry',
    'Vorhandenen Entwurf einem Bankumsatz zuordnen',
    { checkFirst: 'bookings.bank_candidates' },
  ),
  read(
    'GET /v1/bookings/journal',
    'bookings.journal',
    'Journal: Entwürfe, festgeschriebene und stornierte Buchungen',
    {
      fields: {
        search: { type: 'string' },
        lifecycle: choice(['draft', 'posted', 'reversed']),
        from: day('Ab'),
        to: day('Bis'),
        coa: id('Konto'),
        origin: choice([
          'manual',
          'invoice',
          'payment',
          'asset',
          'import',
          'correction',
          'other',
        ]),
        currency: choice(['EUR', 'USD', 'GBP', 'CHF']),
        sort: choice(['booking_date', 'amount', 'document_number']),
        direction: choice(['asc', 'desc']),
        archived,
        page: whole('Seite, ab 1'),
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
    },
  ),
  read(
    'GET /v1/bookings/journal/:id',
    'bookings.journal_entry',
    'Eine Journalbuchung mit Belegen und Herkunft',
  ),
  read('GET /v1/bookings/:id', 'bookings.get', 'Eine Buchung lesen'),
  read(
    'GET /v1/bookings/tax-cases',
    'bookings.tax_cases',
    'Alle Steuerfälle mit Sätzen, Pflichtfeldern und Unterstützung',
    {
      notes:
        'Vor jeder Buchung mit Steuer lesen. tax_category, tax_subcase und Vorsteuer nur mit Werten aus dieser Liste setzen.',
    },
  ),
  read(
    'GET /v1/bookings/suggest',
    'bookings.suggest',
    'Vorschlag zur Kontierung eines Bankumsatzes',
    { fields: { bank_id: id('Bankumsatz') }, required: ['bank_id'] },
  ),
  read(
    'POST /v1/bookings/kontierung-preview',
    'bookings.check_kontierung',
    'Kontierung eines Bankumsatzes prüfen, ohne zu speichern',
    {
      omit: ['amount', 'positions'],
      notes:
        'bank_id ist der Bankumsatz, bank_coa_id darin sein Bankkonto. Ausgabe: coa_id Aufwandskonto, counter_coa_id Bankkonto. Einnahme: coa_id Bankkonto, counter_coa_id Erlöskonto. Mit Steuer den Bankbetrag ohne Vorzeichen als gross_amount_eur angeben. can_save und blocking_issues sagen, ob es geht. Offene Eingangsrechnung bezahlen: nur bank_id und settles_document_id.',
    },
  ),
  write(
    'POST /v1/bookings/kontierung',
    'bookings.kontieren',
    'Bankumsatz kontieren: Entwurf mit Beleg und Steuer anlegen',
    {
      checkFirst: 'bookings.check_kontierung',
      omit: ['amount', 'positions'],
      notes: `Dieselben Angaben wie in der Prüfung. ${FINGERPRINT}`,
    },
  ),
  read(
    'GET /v1/bookings/kontierung/:key',
    'bookings.kontierung_status',
    'Ist eine Kontierung angekommen?',
    { notes: 'key ist die request_id des Aufrufs.' },
  ),
  read(
    'POST /v1/bookings/kontierung/bulk-preview',
    'bookings.check_bulk_kontierung',
    'Gleiche Kontierung für mehrere Bankumsätze prüfen',
    { notes: 'account_id ist das Konto neben der Bank.' },
  ),
  write(
    'POST /v1/bookings/kontierung/bulk',
    'bookings.bulk_kontieren',
    'Mehrere Bankumsätze gleich kontieren, alle oder keinen',
    { checkFirst: 'bookings.check_bulk_kontierung', notes: FINGERPRINT },
  ),
  read(
    'GET /v1/bookings/kontierung/bulk/:key',
    'bookings.bulk_kontierung_status',
    'Ist eine Sammelkontierung angekommen?',
    { notes: 'key ist die request_id des Aufrufs.' },
  ),
  write('POST /v1/bookings', 'bookings.create', 'Buchungsentwurf anlegen', {
    omit: ['status', 'amount', 'tax_amount'],
    notes: `${POSITIONS} type entry für eine Buchung ohne Bankumsatz. amount_eur ist netto, tax_amount_eur die Steuer. Für Bankumsätze bookings.kontieren nehmen. Der Entwurf wird erst mit periods.lock festgeschrieben.`,
  }),
  write('PUT /v1/bookings/:id', 'bookings.update', 'Buchungsentwurf ändern', {
    omit: ['status', 'amount', 'tax_amount'],
    notes: 'Geht nur bei Entwürfen. Festgeschriebenes: bookings.reverse.',
  }),
  write(
    'POST /v1/bookings/:id/entries',
    'bookings.add_entry',
    'Bankumsatz auf mehrere Buchungen aufteilen',
    { omit: ['status', 'amount', 'tax_amount'], notes: POSITIONS },
  ),
  write(
    'POST /v1/bookings/:id/documents',
    'bookings.link_document',
    'Beleg mit einer Buchung verknüpfen',
  ),
  commit(
    'DELETE /v1/bookings/:id/documents',
    'bookings.unlink_document',
    'Verknüpfung zwischen Beleg und Buchung lösen',
    {
      fields: { document_id: id('Beleg') },
      required: ['document_id'],
      notes: 'Beleg und Buchung bleiben erhalten.',
    },
  ),
  read(
    'GET /v1/bookings/:id/evidence',
    'bookings.evidence',
    'Nachweise einer Buchung',
  ),
  commit(
    'POST /v1/bookings/:id/evidence',
    'bookings.add_evidence',
    'Nachweis oder Begründung zu einer Buchung ergänzen',
    { notes: 'Bleibt mit dem Namen des Benutzers dauerhaft an der Buchung.' },
  ),
  read(
    'GET /v1/bookings/controls',
    'bookings.controls',
    'Prüfung: fehlende Belege, offene Zuordnungen, Fehler im Journal',
    { fields: { from: day('Ab'), to: day('Bis') } },
  ),
  commit(
    'POST /v1/bookings/:id/reverse',
    'bookings.reverse',
    'Festgeschriebene Buchung stornieren',
    {
      notes:
        'Legt die Gegenbuchung als Entwurf an. reason mit mindestens 10 Zeichen. Ohne date wählt der Server den Tag und nennt ihn in reversal.',
    },
  ),
  commit(
    'DELETE /v1/bookings/:id',
    'bookings.delete',
    'Buchungsentwurf löschen',
    { notes: `Nur Entwürfe. ${DELETE}` },
  ),
  ...[
    'POST /v1/bookings/posting-preview',
    'POST /v1/bookings/posting',
    'GET /v1/bookings/posting/:key',
    'POST /v1/bookings/:id/post',
  ].map((route) =>
    blocked(
      route,
      'Festgeschrieben wird nur mit der Periodensperre: periods.check_lock, dann periods.lock.',
    ),
  ),
  read(
    'GET /v1/bookings/whole-cents',
    'bookings.check_whole_cents',
    'Entwürfe mit Bruchteilen eines Cents',
  ),
  write(
    'POST /v1/bookings/whole-cents',
    'bookings.fix_whole_cents',
    'Entwürfe auf ganze Cent umstellen',
    { checkFirst: 'bookings.check_whole_cents', notes: FINGERPRINT },
  ),
  read(
    'GET /v1/bookings/rounding-difference',
    'bookings.check_rounding_difference',
    'Rundungsreste eines Monats',
    { fields: { period: month }, required: ['period'] },
  ),
  write(
    'POST /v1/bookings/rounding-difference',
    'bookings.book_rounding_difference',
    'Rundungsreste eines Monats als Entwürfe ausbuchen',
    {
      checkFirst: 'bookings.check_rounding_difference',
      fields: { period: month },
      notes: FINGERPRINT,
    },
  ),
  read(
    'GET /v1/bookings/capture-policy',
    'bookings.capture_policy',
    'Interne Erfassungsrichtlinie',
  ),
  commit(
    'POST /v1/bookings/capture-policy',
    'bookings.set_capture_policy',
    'Interne Erfassungsrichtlinie festlegen',
    { notes: `Freiwillig, für Buchen und UStVA nicht nötig. ${OWNER}` },
  ),
  read(
    'GET /v1/bookings/:id/capital-classification/preview',
    'bookings.check_capital_classification',
    'Einordnung einer alten Kapitalbuchung prüfen',
  ),
  read(
    'GET /v1/bookings/:id/capital-classification',
    'bookings.capital_classification',
    'Einordnung einer alten Kapitalbuchung',
  ),
  commit(
    'POST /v1/bookings/:id/capital-classification',
    'bookings.classify_capital',
    'Alte Kapitalbuchung endgültig einordnen',
    {
      checkFirst: 'bookings.check_capital_classification',
      notes: `Nur für belegte Altfälle, nicht für neue Buchungen. ${ADMIN}`,
    },
  ),

  // Buchungsmonate
  read(
    'GET /v1/periods/overview',
    'periods.overview',
    'Alle Monate mit Entwürfen, Sperre und Umsatzsteuer',
    { notes: ADMIN },
  ),
  read('GET /v1/periods', 'periods.list', 'Gesperrte Monate', { notes: ADMIN }),
  read(
    'GET /v1/periods/:period/lock-preview',
    'periods.check_lock',
    'Was wird festgeschrieben, wenn der Monat gesperrt wird?',
    { fields: { period: month }, notes: ADMIN },
  ),
  commit(
    'POST /v1/periods/:period/lock-commit',
    'periods.lock',
    'Monat sperren und alle Entwürfe darin festschreiben',
    {
      checkFirst: 'periods.check_lock',
      fields: {
        period: month,
        version: { const: 'period-lock-v1' },
      },
      notes: `Festgeschriebenes lässt sich nur noch stornieren. ${FINGERPRINT} ${ADMIN}`,
    },
  ),
  read(
    'GET /v1/periods/:period/lock-commands/:key',
    'periods.lock_status',
    'Ist eine Monatssperre angekommen?',
    {
      fields: { period: month },
      notes: `key ist die request_id des Aufrufs. ${ADMIN}`,
    },
  ),
  commit(
    'POST /v1/periods/:period/unlock',
    'periods.unlock',
    'Monat wieder öffnen',
    {
      fields: { period: month },
      notes: `Festgeschriebene Buchungen bleiben unverändert. reason angeben. ${ADMIN}`,
    },
  ),
  blocked(
    'POST /v1/periods/:period/lock',
    'Sperrt ohne Abgleich mit der Vorschau. Nimm periods.check_lock und periods.lock.',
  ),

  // Konten und Kategorien
  read('GET /v1/skr', 'accounts.list', 'Kontenplan: Buchungskonto suchen', {
    fields: {
      framework: { const: '04' },
      search: text('Anfang der Kontonummer oder Teil des Namens'),
      archived,
    },
    notes:
      'Mit search eingrenzen, der ganze Kontenplan ist lang. Liefert id und number. Buchungen brauchen die id.',
  }),
  read('GET /v1/skr/:id', 'accounts.get', 'Ein Buchungskonto lesen'),
  read(
    'GET /v1/skr/:id/history',
    'accounts.history',
    'Änderungsverlauf eines Buchungskontos',
    { fields: paged },
  ),
  write('POST /v1/skr', 'accounts.create', 'Buchungskonto anlegen'),
  write('PUT /v1/skr/:id', 'accounts.update', 'Buchungskonto ändern'),
  commit('DELETE /v1/skr/:id', 'accounts.delete', 'Buchungskonto löschen', {
    notes: DELETE,
  }),
  read('GET /v1/categories', 'categories.list', 'Freie Kategorien als Baum', {
    fields: { archived },
  }),
  read('GET /v1/categories/:id', 'categories.get', 'Eine Kategorie lesen'),
  read(
    'GET /v1/categories/:id/history',
    'categories.history',
    'Änderungsverlauf einer Kategorie',
    { fields: paged },
  ),
  write('POST /v1/categories', 'categories.create', 'Kategorie anlegen'),
  write('PUT /v1/categories/:id', 'categories.update', 'Kategorie ändern'),
  commit(
    'DELETE /v1/categories/:id',
    'categories.delete',
    'Kategorie löschen',
    { notes: DELETE },
  ),

  // Rechnungen
  read('GET /v1/invoices', 'invoices.list', 'Rechnungen suchen', {
    fields: {
      status: choice([
        'draft',
        'final',
        'sent',
        'partial',
        'paid',
        'overdue',
        'cancelled',
      ]),
      type: choice(['invoice', 'quote']),
      overdue: flag('Nur überfällige'),
      archived,
    },
  }),
  read(
    'GET /v1/invoices/:id',
    'invoices.get',
    'Eine Rechnung mit Positionen, Zahlungen und Mahnungen',
  ),
  read(
    'POST /v1/invoices/preview',
    'invoices.preview',
    'Rechnung als PDF ansehen, ohne zu speichern',
    {
      file: true,
      fields: {
        ...saleFields,
        invoice_id: id('Vorhandener Entwurf, dessen Werte gelten'),
      },
    },
  ),
  write('POST /v1/invoices', 'invoices.create', 'Rechnungsentwurf anlegen', {
    fields: saleFields,
    required: ['contact_id', 'items'],
    omit: ['document_type'],
    notes:
      'Preise netto in Euro als net_price_eur. Entwürfe dürfen unvollständig sein; required_field_issues in der Antwort sagt, was bis zum Ausstellen fehlt.',
  }),
  write('PUT /v1/invoices/:id', 'invoices.update', 'Rechnungsentwurf ändern', {
    fields: { ...saleFields, ...VERSIONED },
    required: ['expected_version'],
    omit: ['status', 'cancel_reason'],
    notes:
      'Nur Entwürfe. expected_version ist draft_version aus invoices.get. items ersetzt alle Positionen.',
  }),
  commit(
    'PUT /v1/invoices/:id',
    'invoices.cancel',
    'Ausgestellte Rechnung stornieren',
    {
      fields: {
        status: { const: 'cancelled' },
        cancel_reason: text('Grund auf der Stornorechnung'),
      },
      required: ['status'],
      omit: [...Object.keys(saleFields), 'expected_version'],
      notes:
        'Erzeugt eine Stornorechnung mit eigener Nummer. Sie geht erst mit invoices.send_correction an den Kunden.',
    },
  ),
  commit(
    'PUT /v1/invoices/:id',
    'invoices.mark_sent',
    'Rechnung als außerhalb verschickt vermerken',
    {
      fields: { status: { const: 'sent' } },
      required: ['status'],
      omit: [...Object.keys(saleFields), 'expected_version', 'cancel_reason'],
      notes: 'Verschickt nichts.',
    },
  ),
  commit(
    'POST /v1/invoices/:id/finalize',
    'invoices.finalize',
    'Rechnung verbindlich ausstellen',
    {
      checkFirst: 'invoices.get',
      notes:
        'Danach ist die Rechnung unveränderlich und hat ihre Nummer. Ohne format gilt das gespeicherte (neu: ZUGFeRD). format pdf braucht business_case und recipient_consent true. Verschickt wird nichts.',
    },
  ),
  read('GET /v1/invoices/:id/pdf', 'invoices.pdf', 'Rechnungs-PDF laden', {
    file: true,
  }),
  read(
    'GET /v1/invoices/:id/zugferd',
    'invoices.zugferd',
    'ZUGFeRD-PDF laden',
    { file: true },
  ),
  read(
    'GET /v1/invoices/:id/zugferd-xml',
    'invoices.zugferd_xml',
    'XML der ZUGFeRD-Rechnung',
    { file: true },
  ),
  read(
    'GET /v1/invoices/:id/xrechnung',
    'invoices.xrechnung',
    'XRechnung als XML',
    { file: true },
  ),
  commit('POST /v1/invoices/:id/send', 'invoices.send', 'Rechnung per E-Mail', {
    checkFirst: 'invoices.get',
    fields: mail,
    notes: `${MAIL} Ein Entwurf wird dabei verbindlich ausgestellt.`,
  }),
  read(
    'GET /v1/invoices/attachments',
    'invoices.attachments',
    'Anhänge für Rechnungen',
  ),
  write(
    'POST /v1/invoices/attachments',
    'invoices.upload_attachment',
    'Anhang für Rechnungen hochladen',
    { upload: 'required', notes: 'Die id danach in document_ids angeben.' },
  ),
  read(
    'GET /v1/invoices/:id/attachments/:documentId/file',
    'invoices.attachment_file',
    'Anhang einer Rechnung laden',
    { file: true },
  ),
  read(
    'GET /v1/invoices/payment-matches',
    'invoices.payment_matches',
    'Welche Zahlungseingänge passen zu welcher Rechnung?',
    { fields: { bank_id: id('Nur dieser Bankumsatz') } },
  ),
  commit(
    'POST /v1/invoices/payment-matches/apply',
    'invoices.apply_payment_match',
    'Eindeutigen Zahlungseingang einer Rechnung zuordnen und buchen',
    { checkFirst: 'invoices.payment_matches' },
  ),
  commit(
    'POST /v1/invoices/:id/payments',
    'invoices.add_payment',
    'Zahlung zu einer Rechnung erfassen',
    {
      omit: ['amount'],
      fields: {
        amount_eur: text('Brutto-Zahlbetrag in Euro'),
        booking_id: id('Bankumsatz der Zahlung'),
        bank_account_id: id('Bankkonto, wenn es keinen Bankumsatz gibt'),
        paid_at: day('Zahltag'),
      },
      notes:
        'Gibt es einen Bankumsatz, booking_id angeben, sonst steht das Geld doppelt in den Büchern.',
    },
  ),
  read(
    'GET /v1/invoices/payment-commands/:key',
    'invoices.payment_status',
    'Ist eine Zahlung angekommen?',
    { notes: 'key ist die request_id des Aufrufs.' },
  ),
  read(
    'GET /v1/invoices/:id/service-ledger',
    'invoices.service_ledger',
    'Monatsleistungen einer Rechnung',
  ),
  commit(
    'POST /v1/invoices/:id/service-events',
    'invoices.add_service_event',
    'Zahlung, Erbringung oder Ausfall einer Monatsleistung festhalten',
    { checkFirst: 'invoices.service_ledger' },
  ),
  read(
    'GET /v1/invoices/:id/correction',
    'invoices.correction',
    'Stornorechnung lesen',
  ),
  commit(
    'POST /v1/invoices/:id/correction',
    'invoices.create_correction',
    'Rechnung wegen vereinbarter Rückzahlung korrigieren',
    { notes: 'Korrektur und Rückzahlung sind zwei Vorgänge.' },
  ),
  read(
    'GET /v1/invoices/:id/correction/pdf',
    'invoices.correction_pdf',
    'Stornorechnung als PDF',
    { file: true },
  ),
  read(
    'GET /v1/invoices/:id/correction/xrechnung',
    'invoices.correction_xrechnung',
    'Stornorechnung als XRechnung',
    { file: true },
  ),
  commit(
    'POST /v1/invoices/:id/correction/send',
    'invoices.send_correction',
    'Stornorechnung per E-Mail',
    { fields: mail, notes: MAIL },
  ),
  read(
    'GET /v1/invoices/:id/refunds',
    'invoices.refunds',
    'Rückzahlungen zu einer Rechnung',
  ),
  commit(
    'POST /v1/invoices/:id/refunds',
    'invoices.add_refund',
    'Geleistete Rückzahlung erfassen',
    { notes: 'Überweist nichts, hält die Rückzahlung nur fest.' },
  ),
  commit(
    'DELETE /v1/invoices/:id',
    'invoices.delete',
    'Rechnungsentwurf löschen',
    { notes: `Nur Entwürfe. ${DELETE}` },
  ),
  read(
    'GET /v1/open-items',
    'open_items.list',
    'Offene Posten: wer schuldet was?',
  ),

  // Steuernummer nachreichen
  read(
    'GET /v1/tax-supplements/open',
    'tax_supplements.open',
    'Rechnungen, denen die Steuernummer fehlt',
  ),
  commit(
    'POST /v1/tax-supplements/batch/finalize',
    'tax_supplements.batch_finalize',
    'Steuernummer für mehrere Rechnungen verbindlich ergänzen',
    { checkFirst: 'tax_supplements.open', notes: ADMIN },
  ),
  commit(
    'POST /v1/tax-supplements/batch/send',
    'tax_supplements.batch_send',
    'Ergänzungen für mehrere Rechnungen per E-Mail',
    { checkFirst: 'tax_supplements.open', notes: `${MAIL} ${ADMIN}` },
  ),
  read(
    'GET /v1/invoices/:id/tax-supplements',
    'tax_supplements.list',
    'Ergänzungen einer Rechnung',
  ),
  read(
    'GET /v1/invoices/:id/tax-supplements/:supplementId',
    'tax_supplements.get',
    'Eine Ergänzung lesen',
  ),
  read(
    'GET /v1/invoices/:id/tax-supplements/:supplementId/pdf',
    'tax_supplements.pdf',
    'Ergänzung als PDF',
    { file: true },
  ),
  commit(
    'POST /v1/invoices/:id/tax-supplements',
    'tax_supplements.create',
    'Steuernummer einer Rechnung sofort verbindlich ergänzen',
    {
      notes: `Kein Entwurf. Mit Prüfung: tax_supplements.create_draft. ${ADMIN}`,
    },
  ),
  read(
    'GET /v1/invoices/:id/tax-supplements/drafts',
    'tax_supplements.drafts',
    'Entwürfe von Ergänzungen',
  ),
  read(
    'GET /v1/invoices/:id/tax-supplements/drafts/:draftId',
    'tax_supplements.draft',
    'Einen Ergänzungsentwurf lesen',
  ),
  read(
    'GET /v1/invoices/:id/tax-supplements/draft-commands/:key',
    'tax_supplements.draft_status',
    'Ist ein Ergänzungsauftrag angekommen?',
    { notes: 'key ist die request_id des Aufrufs.' },
  ),
  write(
    'POST /v1/invoices/:id/tax-supplements/drafts',
    'tax_supplements.create_draft',
    'Ergänzung als Entwurf anlegen',
    { notes: ADMIN },
  ),
  write(
    'PUT /v1/invoices/:id/tax-supplements/drafts/:draftId',
    'tax_supplements.update_draft',
    'Ergänzungsentwurf ändern',
    { notes: ADMIN },
  ),
  read(
    'GET /v1/invoices/:id/tax-supplements/drafts/:draftId/check',
    'tax_supplements.check_draft',
    'Ergänzungsentwurf prüfen',
  ),
  read(
    'GET /v1/invoices/:id/tax-supplements/drafts/:draftId/preview',
    'tax_supplements.preview_draft',
    'Ergänzungsentwurf als PDF ansehen',
    { file: true },
  ),
  commit(
    'POST /v1/invoices/:id/tax-supplements/drafts/:draftId/finalize',
    'tax_supplements.finalize_draft',
    'Ergänzungsentwurf verbindlich ausstellen',
    { checkFirst: 'tax_supplements.check_draft', notes: ADMIN },
  ),
  commit(
    'POST /v1/invoices/:id/tax-supplements/:supplementId/send',
    'tax_supplements.send',
    'Ergänzung per E-Mail',
    { fields: mail, notes: `${MAIL} ${ADMIN}` },
  ),

  // Rechnungsvorlagen
  read(
    'GET /v1/invoice-templates',
    'invoice_templates.list',
    'Rechnungsvorlagen',
    {
      fields: {
        search: text('Name'),
        contact_id: id('Kunde'),
        archived,
        ...paged,
      },
    },
  ),
  read(
    'GET /v1/invoice-templates/:id',
    'invoice_templates.get',
    'Eine Rechnungsvorlage lesen',
  ),
  write(
    'POST /v1/invoice-templates',
    'invoice_templates.create',
    'Rechnungsvorlage anlegen',
    {
      fields: {
        name: { type: 'string' },
        contact_id: saleFields.contact_id,
        payment_terms: terms,
        items: saleFields.items,
        notes: extraText,
        buyer_snapshot: party,
      },
      required: ['name', 'contact_id', 'payment_terms', 'items'],
    },
  ),
  write(
    'PUT /v1/invoice-templates/:id',
    'invoice_templates.update',
    'Rechnungsvorlage ändern',
    {
      fields: {
        ...VERSIONED,
        name: { type: 'string' },
        contact_id: saleFields.contact_id,
        payment_terms: terms,
        items: saleFields.items,
        notes: extraText,
        buyer_snapshot: party,
      },
      required: ['expected_version'],
    },
  ),
  read(
    'GET /v1/invoice-templates/:id/drafts',
    'invoice_templates.drafts',
    'Rechnungen aus einer Vorlage',
    { fields: { archived, ...paged } },
  ),
  write(
    'POST /v1/invoice-templates/:id/drafts',
    'invoice_templates.create_draft',
    'Rechnungsentwurf aus einer Vorlage anlegen',
    {
      fields: {
        ...VERSIONED,
        month: text('Abrechnungsmonat YYYY-MM'),
        seller_contact_id: saleFields.seller_contact_id,
        issue_date: saleFields.issue_date,
        delivery_date: saleFields.delivery_date,
        due_date: saleFields.due_date,
        payment_terms: terms,
        service_periods: {
          type: 'array',
          items: { type: 'object' },
          description: 'Leistungszeitraum je Position, gleiche Reihenfolge',
        },
      },
      required: ['expected_version'],
    },
  ),
  commit(
    'DELETE /v1/invoice-templates/:id',
    'invoice_templates.delete',
    'Rechnungsvorlage löschen',
    { notes: DELETE },
  ),

  // Angebote
  read('GET /v1/quotes', 'quotes.list', 'Angebote', {
    fields: {
      status: choice(['draft', 'sent', 'accepted', 'declined', 'expired']),
      archived,
    },
  }),
  read('GET /v1/quotes/:id', 'quotes.get', 'Ein Angebot lesen'),
  read(
    'POST /v1/quotes/preview',
    'quotes.preview',
    'Angebot als PDF ansehen, ohne zu speichern',
    {
      file: true,
      fields: {
        ...saleFields,
        invoice_id: id('Vorhandener Entwurf, dessen Werte gelten'),
      },
      omit: ['document_type', 'recipient', 'document_ids'],
    },
  ),
  write('POST /v1/quotes', 'quotes.create', 'Angebot anlegen', {
    fields: saleFields,
    required: ['contact_id', 'items'],
    omit: ['document_type', 'recipient', 'document_ids'],
    notes:
      'document_settings nimmt bei Angeboten nur subject, header_text, footer_text und discount.',
  }),
  write('PUT /v1/quotes/:id', 'quotes.update', 'Angebot ändern', {
    fields: { ...saleFields, ...VERSIONED },
    required: ['expected_version'],
    omit: ['status', 'cancel_reason', 'recipient', 'document_ids'],
    notes:
      'Nur Entwürfe. expected_version ist draft_version aus quotes.get. items ersetzt alle Positionen.',
  }),
  commit(
    'PUT /v1/quotes/:id',
    'quotes.set_status',
    'Angebot ausstellen, annehmen oder ablehnen',
    {
      fields: {
        status: choice(['sent', 'accepted', 'declined', 'expired']),
      },
      required: ['status'],
      omit: [...Object.keys(saleFields), 'expected_version', 'cancel_reason'],
      notes:
        'sent stellt das Angebot aus: Danach ist es unveränderlich. Verschickt wird nichts, dafür gibt es invoices.send.',
    },
  ),
  commit(
    'POST /v1/quotes/:id/convert',
    'quotes.convert',
    'Angebot annehmen und in einen Rechnungsentwurf umwandeln',
    {
      notes:
        'Das Angebot gilt danach als angenommen. Ein Entwurf wird dabei ausgestellt und ist unveränderlich. Die Rechnung bleibt ein Entwurf.',
    },
  ),
  commit(
    'POST /v1/invoices/:id/convert',
    'invoices.convert_quote',
    'Angebot annehmen und in einen Rechnungsentwurf umwandeln',
    { notes: 'Gleich wie quotes.convert.' },
  ),
  commit('DELETE /v1/quotes/:id', 'quotes.delete', 'Angebot löschen', {
    notes: DELETE,
  }),

  // Mahnungen
  read(
    'GET /v1/reminders',
    'reminders.list',
    'Mahnungen; mit due_within_days überfällige Rechnungen',
    {
      fields: {
        due_within_days: {
          type: 'integer',
          minimum: 0,
          description:
            '0 zeigt überfällige Rechnungen mit vorgeschlagener Mahnstufe',
        },
        invoice_id: id('Nur diese Rechnung'),
        archived,
      },
    },
  ),
  read('GET /v1/reminders/:id', 'reminders.get', 'Eine Mahnung lesen'),
  read(
    'POST /v1/reminders/preview',
    'reminders.preview',
    'Text und Empfänger einer Mahnung ansehen',
    { fields: { ...reminder, ...mail }, required: ['invoice_id', 'level'] },
  ),
  commit(
    'POST /v1/reminders/send',
    'reminders.send_new',
    'Rechnung per E-Mail anmahnen',
    {
      checkFirst: 'reminders.preview',
      fields: {
        ...reminder,
        ...mail,
        resend: flag('Dieselbe Stufe bewusst noch einmal senden'),
      },
      required: ['invoice_id', 'level'],
      notes: MAIL,
    },
  ),
  write(
    'POST /v1/reminders',
    'reminders.create',
    'Mahnung festhalten, die außerhalb verschickt wurde',
    {
      fields: { ...reminder, sent_at: day('Verschickt am') },
      notes: 'Verschickt nichts.',
    },
  ),
  write('PUT /v1/reminders/:id', 'reminders.update', 'Mahnung ändern', {
    fields: { level: reminder.level, sent_at: day('Verschickt am') },
  }),
  commit(
    'POST /v1/reminders/:id/send',
    'reminders.send',
    'Angelegte Mahnung per E-Mail',
    { checkFirst: 'reminders.get', fields: mail, notes: MAIL },
  ),
  commit('DELETE /v1/reminders/:id', 'reminders.delete', 'Mahnung löschen', {
    notes: DELETE,
  }),

  // Nummernkreise
  read('GET /v1/number-ranges', 'number_ranges.list', 'Nummernkreise', {
    fields: { archived },
  }),
  read('GET /v1/number-ranges/next', 'number_ranges.next', 'Nächste Nummer', {
    fields: { kind: choice(['invoice', 'quote', 'receipt', 'donation']) },
    required: ['kind'],
    notes: 'Zeigt sie nur, verbraucht sie nicht.',
  }),
  read(
    'GET /v1/number-ranges/:id',
    'number_ranges.get',
    'Einen Nummernkreis lesen',
  ),
  write(
    'POST /v1/number-ranges',
    'number_ranges.create',
    'Nummernkreis anlegen',
  ),
  write(
    'PUT /v1/number-ranges/:id',
    'number_ranges.update',
    'Nummernkreis ändern',
  ),
  commit(
    'DELETE /v1/number-ranges/:id',
    'number_ranges.delete',
    'Nummernkreis löschen',
    { notes: DELETE },
  ),

  // Anlagen
  read('GET /v1/asset-categories', 'asset_categories.list', 'Anlageklassen'),
  read(
    'GET /v1/asset-categories/:id',
    'asset_categories.get',
    'Eine Anlageklasse lesen',
  ),
  read('GET /v1/assets', 'assets.list', 'Anlagegüter', {
    fields: {
      method: choice(['linear', 'declining', 'gwg']),
      parent_id: id('Nur Teile dieser Anlage'),
      archived,
    },
  }),
  read(
    'GET /v1/assets/register',
    'assets.register',
    'Anlagenverzeichnis eines Jahres',
    {
      fields: {
        year,
        status: choice(['active', 'depreciated', 'disposed']),
        search: { type: 'string' },
        archived,
        ...paged,
      },
      required: ['year'],
    },
  ),
  read(
    'GET /v1/assets/acquisitions',
    'assets.acquisitions',
    'Käufe, die noch keine Anlage sind',
    {
      fields: {
        search: { type: 'string' },
        document_id: id('Beleg'),
        ...paged,
      },
    },
  ),
  read('GET /v1/assets/:id', 'assets.get', 'Eine Anlage lesen'),
  read(
    'GET /v1/assets/:id/schedule',
    'assets.schedule',
    'Abschreibungsplan einer Anlage',
  ),
  read('POST /v1/assets/preview', 'assets.check', 'Neue Anlage prüfen', {
    fields: assetFields,
  }),
  write('POST /v1/assets', 'assets.create', 'Anlage anlegen', {
    checkFirst: 'assets.check',
    fields: assetFields,
    notes:
      'booking_id ist die Kaufbuchung aus assets.acquisitions, extra_booking_ids Nebenkosten. cost_eur ist deren Summe.',
  }),
  write('PUT /v1/assets/:id', 'assets.update', 'Anlage ändern', {
    fields: assetFields,
  }),
  commit(
    'POST /v1/assets/:id/depreciations',
    'assets.depreciate',
    'Abschreibung eines Jahres buchen',
    { checkFirst: 'assets.schedule' },
  ),
  commit(
    'POST /v1/assets/:id/disposal',
    'assets.dispose',
    'Verkauf oder Abgang einer Anlage buchen',
    { checkFirst: 'assets.get' },
  ),
  commit('DELETE /v1/assets/:id', 'assets.delete', 'Anlage löschen', {
    notes: DELETE,
  }),

  // Auswertungen
  read(
    'GET /v1/reports/trial-balance',
    'reports.trial_balance',
    'Summen- und Saldenliste',
    {
      fields: {
        as_of: day('Stichtag'),
        include_drafts: flag('Entwürfe mitzählen'),
      },
      required: ['as_of'],
    },
  ),
  read('GET /v1/reports/ledger', 'reports.ledger', 'Kontoblatt', {
    fields: { account: text('Kontonummer'), from: day('Ab'), to: day('Bis') },
    required: ['account', 'from', 'to'],
  }),
  read('GET /v1/reports/balance-sheet', 'reports.balance_sheet', 'Bilanz', {
    fields: { as_of: day('Stichtag') },
    required: ['as_of'],
  }),
  read(
    'GET /v1/reports/income-statement',
    'reports.income_statement',
    'Gewinn und Verlust eines Zeitraums',
    {
      fields: { from: day('Ab'), to: day('Bis') },
      required: ['from', 'to'],
    },
  ),
  read(
    'GET /v1/reports/statutory-reserve',
    'reports.statutory_reserve',
    'Gesetzliche Rücklage',
    { fields: { year }, required: ['year'] },
  ),
  read(
    'GET /v1/reports/account-statement',
    'reports.account_statement',
    'Kontennachweis',
    {
      fields: { as_of: day('Stichtag'), format: choice(['json', 'csv']) },
      required: ['as_of'],
    },
  ),
  read(
    'GET /v1/reports/asset-register',
    'reports.asset_register',
    'Anlagenspiegel',
    { fields: { year }, required: ['year'] },
  ),
  read(
    'GET /v1/reports/statements',
    'reports.statements',
    'Bilanz und GuV nach HGB-Gliederung',
  ),
  read(
    'GET /v1/reports/capital-accounts',
    'reports.capital_accounts',
    'Kapitalkonten der Beteiligten',
  ),
  read('GET /v1/euer', 'reports.euer', 'Einnahmen-Überschuss-Rechnung', {
    fields: { year },
    required: ['year'],
  }),
  read(
    'GET /v1/export/z3',
    'reports.z3_export',
    'Kompletter Datenexport für die Betriebsprüfung (GoBD Z3)',
    { file: true, notes: ADMIN },
  ),

  // Umsatzsteuer
  read(
    'GET /v1/ustva/cases',
    'vat.cases',
    'Steuerfälle der Umsatzsteuervoranmeldung',
  ),
  read(
    'GET /v1/ustva/preview',
    'vat.preview',
    'Umsatzsteuervoranmeldung berechnen',
    {
      fields: {
        month: taxPeriod,
        method: choice(['soll', 'ist'], 'Leer nimmt das Unternehmensprofil'),
      },
      required: ['month'],
    },
  ),
  read(
    'GET /v1/ustva/export',
    'vat.export',
    'Umsatzsteuervoranmeldung als Datei für Mein ELSTER',
    {
      file: true,
      fields: {
        month: taxPeriod,
        method: choice(['soll', 'ist']),
        format: { const: 'elster-xml' },
        tax_state: text('Bundesland des Finanzamts, z. B. BY'),
        allow_drafts: flag('Auch mit Entwürfen'),
        corrected: flag('Berichtigte Anmeldung'),
        include_kz83: flag('Kennzahl 83 mitgeben'),
        company_id: id('Firmenprofil'),
      },
      required: ['month'],
      notes: 'Übermittelt nichts. Hochladen muss der Benutzer selbst.',
    },
  ),
  read('GET /v1/zm/preview', 'zm.preview', 'Zusammenfassende Meldung', {
    fields: { period: taxPeriod },
    required: ['period'],
  }),
  read('GET /v1/zm/export', 'zm.export', 'Zusammenfassende Meldung als CSV', {
    file: true,
    fields: {
      period: taxPeriod,
      format: { const: 'elster-csv' },
      allow_drafts: flag('Auch mit Entwürfen'),
    },
    required: ['period'],
    notes: 'Übermittelt nichts.',
  }),
  read('GET /v1/filings', 'filings.list', 'Abgabeakten der Voranmeldung'),
  read('GET /v1/filings/:id', 'filings.get', 'Eine Abgabeakte lesen'),
  commit(
    'POST /v1/filings',
    'filings.create',
    'Stand der Voranmeldung als Abgabeakte festhalten',
    {
      checkFirst: 'vat.preview',
      fields: { period },
      notes: `Übermittelt nichts. ${ADMIN}`,
    },
  ),
  commit(
    'POST /v1/filings/:id/events',
    'filings.add_event',
    'Abgabe oder Antwort des Finanzamts vermerken',
    {
      checkFirst: 'filings.get',
      notes: `Vermerk mit Beleg, keine Übermittlung. ${ADMIN}`,
    },
  ),
  commit('DELETE /v1/filings/:id', 'filings.delete', 'Abgabeakte entfernen', {
    notes: `${DELETE} ${ADMIN}`,
  }),
  read(
    'GET /v1/company-tax/vat',
    'company_tax.vat',
    'Welche Umsatzsteuerregeln gelten?',
  ),
  read(
    'GET /v1/company-tax/limits',
    'company_tax.limits',
    'Grenzwerte, z. B. für Kleinunternehmer',
  ),
  read(
    'GET /v1/company-tax/forecast',
    'company_tax.forecast',
    'Steuern des Jahres schätzen',
    { notes: 'Schätzung aus den Buchungen, keine Steuererklärung.' },
  ),

  // Jahresabschluss
  read(
    'GET /v1/closings/years',
    'closings.years',
    'Geschäftsjahre mit Stand des Abschlusses',
  ),
  read(
    'GET /v1/closings/years/:year',
    'closings.year',
    'Geführter Jahresabschluss: Aufgaben, Fragen, Vorschläge',
    {
      fields: { year },
      notes:
        'Ausgangspunkt für jeden Abschluss. Nacheinander: Fragen mit closings.save_input beantworten, Punkte mit closings.set_item bestätigen, Buchungen mit closings.book buchen, Stand mit closings.create festhalten.',
    },
  ),
  write(
    'PUT /v1/closings/years/:year/inputs',
    'closings.save_input',
    'Antworten und Angaben zum Abschluss speichern',
    { fields: { year }, notes: ADMIN },
  ),
  write(
    'PUT /v1/closings/years/:year/items',
    'closings.set_item',
    'Abschlusspunkt bestätigen oder ausnehmen',
    { fields: { year }, notes: ADMIN },
  ),
  commit(
    'POST /v1/closings/years/:year/proposals',
    'closings.book',
    'Alle Abschlussbuchungen auf einmal buchen',
    {
      checkFirst: 'closings.year',
      fields: { year },
      notes: `Alles oder nichts. Gesperrte Monate öffnet und sperrt der Server selbst, dafür ist reason nötig. expected nennt die bestätigten Buchungen als key:amount. ${ADMIN}`,
    },
  ),
  write(
    'POST /v1/closings/years/:year/proposals/:key',
    'closings.create_proposal_draft',
    'Eine Abschlussbuchung als Entwurf anlegen',
    { checkFirst: 'closings.year', fields: { year }, notes: ADMIN },
  ),
  read(
    'GET /v1/closings/years/:year/files/:name',
    'closings.year_file',
    'Datei des laufenden Abschlusses laden',
    { file: true, fields: { year } },
  ),
  read('GET /v1/closings', 'closings.list', 'Festgehaltene Abschlussstände'),
  read('GET /v1/closings/:id', 'closings.get', 'Einen Abschlussstand lesen'),
  commit(
    'POST /v1/closings',
    'closings.create',
    'Stand des Jahresabschlusses unveränderbar festhalten',
    { checkFirst: 'closings.year', notes: `Übermittelt nichts. ${ADMIN}` },
  ),
  commit(
    'POST /v1/closings/:id/events',
    'closings.add_event',
    'Freigabe oder Ablehnung eines Stands vermerken',
    { checkFirst: 'closings.get', notes: ADMIN },
  ),
  commit(
    'POST /v1/closings/:id/submissions',
    'closings.add_submission',
    'Einreichung einer Mappe vermerken',
    {
      checkFirst: 'closings.get',
      notes: `Vermerk, keine Übermittlung. ${ADMIN}`,
    },
  ),
  read(
    'GET /v1/closings/submissions/:id/files/:name',
    'closings.submission_file',
    'Eingereichte Datei laden',
    { file: true },
  ),
  read(
    'GET /v1/closings/:id/files/:name',
    'closings.file',
    'Datei eines Abschlussstands laden',
    { file: true },
  ),
  read(
    'GET /v1/closings/:id/documents/:documentId',
    'closings.document',
    'Beleg eines Abschlussstands laden',
    { file: true },
  ),
  commit(
    'DELETE /v1/closings/:id',
    'closings.delete',
    'Abschlussstand entfernen',
    { notes: `${DELETE} ${ADMIN}` },
  ),
  read(
    'GET /v1/closings/years/:year/ebilanz/:report',
    'ebilanz.file',
    'E-Bilanz als XML laden',
    { file: true, fields: { year } },
  ),
  read(
    'POST /v1/closings/years/:year/ebilanz/:report/check',
    'ebilanz.check',
    'E-Bilanz amtlich prüfen, ohne zu senden',
    { fields: { year }, notes: ADMIN },
  ),
  ...[
    'POST /v1/closings/:id/ebilanz/:report/send',
    'POST /v1/closings/years/:year/ebilanz/transmissions/:id/not-arrived',
  ].map((route) =>
    blocked(
      route,
      'Die E-Bilanz sendet der Inhaber in der Weboberfläche, mit seinem ELSTER-Zertifikat und seiner PIN.',
    ),
  ),
  read('GET /v1/appropriations', 'appropriations.list', 'Ergebnisverwendungen'),
  read(
    'GET /v1/appropriations/:id',
    'appropriations.get',
    'Eine Ergebnisverwendung lesen',
  ),
  read(
    'POST /v1/appropriations/preview',
    'appropriations.check',
    'Gewinnverwendung berechnen: Rücklage, Ausschüttung, Vortrag',
    { notes: ADMIN },
  ),
  commit(
    'POST /v1/appropriations',
    'appropriations.create',
    'Gewinnverwendung buchen',
    {
      checkFirst: 'appropriations.check',
      notes: `Dieselben Angaben wie in der Prüfung. ${FINGERPRINT} ${ADMIN}`,
    },
  ),
  commit(
    'POST /v1/appropriations/:id/reverse',
    'appropriations.reverse',
    'Gewinnverwendung stornieren',
    { notes: ADMIN },
  ),

  // Unternehmen
  read(
    'GET /v1/legal-forms',
    'company.legal_forms',
    'Unternehmensformen und Tätigkeiten',
  ),
  read(
    'GET /v1/company-profile',
    'company.profile',
    'Unternehmensprofil: Form, Steuern, Geschäftsjahr',
  ),
  write(
    'PUT /v1/company-profile',
    'company.save_profile',
    'Unternehmensprofil ab einem Datum festlegen',
    {
      checkFirst: 'company.profile',
      notes: `Erst mit dry_run true die Folgen zeigen. Frühere Stände bleiben. ${OWNER}`,
    },
  ),
  commit(
    'DELETE /v1/company-profile/:id',
    'company.delete_profile',
    'Irrtümlichen Profilstand zurücknehmen',
    { notes: OWNER },
  ),
  write(
    'POST /v1/company-setup',
    'company.setup',
    'Unternehmen erstmals einrichten',
    { notes: OWNER },
  ),
  write(
    'POST /v1/company-setup/dismiss',
    'company.dismiss_setup',
    'Einrichtung auf später verschieben',
    { notes: OWNER },
  ),
  read(
    'GET /v1/company-partners',
    'company.partners',
    'Inhaber, Gesellschafter und Mitglieder',
  ),
  write(
    'POST /v1/company-partners',
    'company.add_partner',
    'Beteiligten anlegen',
    { notes: OWNER },
  ),
  write(
    'PATCH /v1/company-partners/:id',
    'company.update_partner',
    'Beteiligten ändern',
    { notes: OWNER },
  ),
  commit(
    'DELETE /v1/company-partners/:id',
    'company.delete_partner',
    'Beteiligten löschen',
    { notes: `Hat er schon Vorgänge, stattdessen left_on setzen. ${OWNER}` },
  ),

  // Mitglieder, Beiträge, Eigentümergemeinschaft
  read(
    'GET /v1/members',
    'members.list',
    'Mitglieder oder Eigentümer mit offenen Beträgen',
    { notes: FORM },
  ),
  read('GET /v1/fee-runs', 'fees.list', 'Beitragsläufe und Hausgeld', {
    notes: FORM,
  }),
  read(
    'GET /v1/fee-runs/preview',
    'fees.check',
    'Beitragslauf berechnen, ohne zu speichern',
    { notes: FORM },
  ),
  write(
    'POST /v1/fee-runs',
    'fees.create',
    'Beitragslauf als Entwurf anlegen',
    {
      checkFirst: 'fees.check',
      notes: `${FORM} ${OWNER}`,
    },
  ),
  read('GET /v1/fee-runs/:id', 'fees.get', 'Einen Beitragslauf lesen'),
  write(
    'PUT /v1/fee-runs/:id/items/:itemId',
    'fees.update_item',
    'Betrag einer Person im Entwurf ändern',
    { notes: OWNER },
  ),
  commit('POST /v1/fee-runs/:id/post', 'fees.post', 'Beiträge fällig stellen', {
    checkFirst: 'fees.get',
    notes: OWNER,
  }),
  commit(
    'POST /v1/fee-runs/:id/payments',
    'fees.add_payment',
    'Zahlung von Beiträgen erfassen',
    { checkFirst: 'fees.get', notes: OWNER },
  ),
  commit(
    'POST /v1/fee-runs/:id/items/:itemId/undo-payment',
    'fees.undo_payment',
    'Erfasste Beitragszahlung zurücknehmen',
    { notes: OWNER },
  ),
  read(
    'GET /v1/fee-runs/:id/items/:itemId/invoice',
    'fees.invoice',
    'Beitragsrechnung als PDF',
    { file: true },
  ),
  commit(
    'POST /v1/fee-runs/:id/reverse',
    'fees.reverse',
    'Beitragslauf stornieren',
    { checkFirst: 'fees.get', notes: OWNER },
  ),
  commit(
    'DELETE /v1/fee-runs/:id',
    'fees.delete',
    'Entwurf eines Beitragslaufs löschen',
    { notes: OWNER },
  ),
  read(
    'GET /v1/community-plans',
    'plans.list',
    'Wirtschaftspläne und Jahresabrechnungen',
    { notes: FORM },
  ),
  read(
    'GET /v1/community-plans/proposal',
    'plans.proposal',
    'Vorschlag für Wirtschaftsplan oder Jahresabrechnung',
    { notes: FORM },
  ),
  write(
    'POST /v1/community-plans',
    'plans.create',
    'Wirtschaftsplan oder Jahresabrechnung anlegen',
    { checkFirst: 'plans.proposal', notes: `${FORM} ${OWNER}` },
  ),
  read(
    'GET /v1/community-plans/:id',
    'plans.get',
    'Wirtschaftsplan oder Jahresabrechnung lesen',
  ),
  write('PUT /v1/community-plans/:id', 'plans.update', 'Planentwurf ändern', {
    notes: OWNER,
  }),
  commit(
    'POST /v1/community-plans/:id/resolve',
    'plans.resolve',
    'Beschluss über einen Plan festhalten',
    { checkFirst: 'plans.get', notes: OWNER },
  ),
  commit(
    'POST /v1/community-plans/:id/void',
    'plans.void',
    'Beschlossenen Plan für ungültig erklären',
    { notes: OWNER },
  ),
  commit(
    'DELETE /v1/community-plans/:id',
    'plans.delete',
    'Planentwurf löschen',
    { notes: OWNER },
  ),
  read(
    'GET /v1/public-business',
    'public_business.report',
    'Betriebe gewerblicher Art',
    { notes: FORM },
  ),

  // Gemeinnützigkeit
  read('GET /v1/spheres', 'spheres.list', 'Bereiche gemeinnütziger Vereine', {
    notes: FORM,
  }),
  read(
    'GET /v1/spheres/bookings',
    'spheres.bookings',
    'Buchungen je Bereich, auch ohne Zuordnung',
    { notes: FORM },
  ),
  read(
    'GET /v1/spheres/bookings/:id',
    'spheres.booking',
    'Bereich einer Buchung',
  ),
  write(
    'PUT /v1/spheres/bookings',
    'spheres.assign',
    'Buchungen einem Bereich zuordnen',
  ),
  read(
    'GET /v1/spheres/report',
    'spheres.report',
    'Einnahmen und Ausgaben je Bereich',
    { notes: FORM },
  ),
  read(
    'GET /v1/charitable-reserves',
    'reserves.list',
    'Rücklagen und Mittelverwendung',
    { notes: FORM },
  ),
  write('POST /v1/charitable-reserves', 'reserves.create', 'Rücklage bilden', {
    notes: `${FORM} ${OWNER}`,
  }),
  write(
    'POST /v1/charitable-reserves/:id/release',
    'reserves.release',
    'Rücklage auflösen',
    { notes: OWNER },
  ),
  commit(
    'DELETE /v1/charitable-reserves/:id',
    'reserves.delete',
    'Rücklage löschen',
    { notes: OWNER },
  ),
  read(
    'GET /v1/donation-receipts/options',
    'donations.options',
    'Darf das Unternehmen Spendenquittungen ausstellen?',
    { notes: FORM },
  ),
  read(
    'GET /v1/donation-receipts/candidates',
    'donations.candidates',
    'Spenden ohne Quittung',
    { notes: FORM },
  ),
  read('GET /v1/donation-receipts', 'donations.list', 'Spendenquittungen', {
    notes: FORM,
  }),
  read(
    'GET /v1/donation-receipts/:id',
    'donations.get',
    'Eine Spendenquittung lesen',
  ),
  write(
    'POST /v1/donation-receipts',
    'donations.create',
    'Spendenquittung als Entwurf anlegen',
    { checkFirst: 'donations.options', notes: `${FORM} ${OWNER}` },
  ),
  write(
    'PUT /v1/donation-receipts/:id',
    'donations.update',
    'Entwurf einer Spendenquittung ändern',
    { notes: OWNER },
  ),
  commit(
    'POST /v1/donation-receipts/:id/issue',
    'donations.issue',
    'Spendenquittung verbindlich ausstellen',
    { checkFirst: 'donations.get', notes: OWNER },
  ),
  commit(
    'POST /v1/donation-receipts/:id/void',
    'donations.void',
    'Spendenquittung für ungültig erklären',
    { notes: OWNER },
  ),
  read(
    'GET /v1/donation-receipts/:id/pdf',
    'donations.pdf',
    'Spendenquittung als PDF',
    { file: true },
  ),
  commit(
    'DELETE /v1/donation-receipts/:id',
    'donations.delete',
    'Entwurf einer Spendenquittung löschen',
    { notes: OWNER },
  ),

  // Zugänge
  ...[
    'POST /v1/tokens',
    'GET /v1/tokens',
    'DELETE /v1/tokens/:id',
    'GET /v1/users',
    'GET /v1/users/status',
    'POST /v1/users/bootstrap',
    'POST /v1/users/register',
    'POST /v1/users/sign-up',
    'POST /v1/users/sign-up/confirm',
    'PATCH /v1/users/registration',
    'POST /v1/users/invite',
    'GET /v1/users/invitations',
    'DELETE /v1/users/invitations/:id',
    'POST /v1/users/accept-invitation',
    'PATCH /v1/users/:id',
  ].map((route) =>
    blocked(
      route,
      'Benutzer, Einladungen und API-Tokens verwaltet der Inhaber in der Weboberfläche unter Einstellungen.',
    ),
  ),

  // Updates
  ...['GET /v1/updates', 'POST /v1/updates/check', 'POST /v1/updates'].map(
    (route) =>
      blocked(
        route,
        'Neue Versionen installiert ein Inhaber in der Weboberfläche unter Einstellungen, Updates.',
      ),
  ),
];
