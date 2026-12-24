const read = { tokenScopes: ['read'] };
const write = { role: 'owner', tokenScopes: ['write', 'admin'] };
const proposal = {
  fields: ['year', 'ends-on', 'reserves', 'advances', 'shares', 'general-partners-share', 'distribution', 'credit-to-shares', 'resolved-on', 'payout-on', 'church-tax'],
  integers: ['year'],
  json: ['reserves', 'advances', 'shares', 'church-tax'],
  decimals: ['general-partners-share', 'distribution'],
  booleans: ['credit-to-shares'],
};

/** Statements by legal form, capital accounts and the use of the result: the same API contract as the web pages. */
export const APPROPRIATION_ROUTES = {
  'report statements': { path: '/v1/reports/statements', query: ['year', 'ends-on', 'layout', 'include-drafts'], queryMap: { 'ends-on': 'ends_on', 'include-drafts': 'include_drafts' }, required: ['year'], permissions: read },
  'report capital-accounts': { path: '/v1/reports/capital-accounts', query: ['year', 'ends-on', 'format', 'include-drafts'], queryMap: { 'ends-on': 'ends_on', 'include-drafts': 'include_drafts' }, required: ['year'], optionalDownload: true, permissions: read },
  appropriations: { path: '/v1/appropriations', query: ['year', 'ends-on'], queryMap: { 'ends-on': 'ends_on' }, required: ['year'], permissions: read },
  'appropriation show': { path: '/v1/appropriations/:id', permissions: read },
  'appropriation preview': { method: 'POST', path: '/v1/appropriations/preview', readOnly: true, ...proposal, required: ['year'], permissions: { ...write, note: 'schreibfreie Prüfung' } },
  'appropriation add': { method: 'POST', path: '/v1/appropriations', ...proposal, fields: [...proposal.fields, 'expected-fingerprint', 'idempotency-key', 'document-id', 'note'], required: ['year', 'expected-fingerprint', 'idempotency-key'], permissions: write },
  'appropriation reverse': { method: 'POST', path: '/v1/appropriations/:id/reverse', fields: ['reason'], required: ['reason'], permissions: write },
};

export const STATEMENTS_HELP = `report statements --year YYYY liest Bilanz und GuV in der Gliederung der Rechtsform, Eigenkapital je Form, Größenklasse und die zulässige Verkürzung. --layout statutory (Standard) oder full. Das Jahr meint das Geschäftsjahr, das in diesem Kalenderjahr endet.
report capital-accounts --year YYYY liest die Kapitalkontenentwicklung je Gesellschafter: Anfangsstand, Einlagen, Entnahmen, Ergebnisanteil, Endstand. --format csv --out <datei> speichert die Tabelle.
Enden im selben Jahr mehrere Geschäftsjahre, wählt --ends-on YYYY-MM-DD eines über seinen letzten Tag, auch bei appropriation. Beide lesen nur festgeschriebene Buchungen, --include-drafts nimmt Entwürfe dazu. Beträge der Antwort in 1/10000 EUR.`;

export const APPROPRIATION_HELP = `Ergebnisverwendung, ein Ablauf für alle Rechtsformen: Vorschlag, Prüfen, Buchen, Storno.
appropriation preview --year YYYY rechnet Vorschlag und Buchungen und schreibt nichts. Ohne weitere Angaben gilt der Vorschlag der Rechtsform. Antwort: Ergebnis, Verwendung, bookings, blockers, warnings, can_book, fingerprint.
Beträge in EUR: --reserves '[{"key":"legal","add":1000}]' (key capital, legal, statutory, board, other, joint, purpose, free, replacement oder reallocation; add oder release), --advances und --shares '[{"partner_id":"<uuid>","amount":1000}]' (Vorabvergütung und Ergebnisanteil), --general-partners-share (nur KGaA), --distribution (brutto), --credit-to-shares true|false (Genossenschaft), --resolved-on Beschlussdatum, --payout-on Auszahlungsdatum, --church-tax '[{"partner_id":"<uuid>","rate":9,"community":"<Religionsgemeinschaft>"}]' (rate 0, 8 oder 9 laut Abfrage beim Bundeszentralamt für Steuern; nur Menschen, distribution.church_owners nennt sie; ohne Antwort warnt church_tax_open).
appropriation add bucht genau die geprüften Angaben: dieselben Werte, --expected-fingerprint aus preview, --idempotency-key UUID, --document-id des Beschlusses und optional --note. Die Buchungen bleiben Entwürfe bis zur Periodensperre; ohne Beschluss als Beleg lässt sich der Monat nicht sperren. 409 appropriation_changed heißt: neu prüfen. 409 appropriation_blocked nennt die Gründe. Bei unklarem Ausgang appropriation show mit demselben Schlüssel als --id lesen.
appropriation reverse <id> --reason (mindestens 10 Zeichen) nimmt die ganze Verwendung zurück: Entwürfe werden gelöscht, festgeschriebene Buchungen bekommen eine Gegenbuchung. Zuerst das späteste Jahr.`;
