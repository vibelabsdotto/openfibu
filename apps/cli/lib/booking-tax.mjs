import { isDeepStrictEqual } from 'node:util';
import { ApiError, request, UsageError } from './client.mjs';
import { jsonFlag } from './fields.mjs';

export const TAX_RATE_STATUSES = ['known', 'not-applicable', 'unknown'];
export const INPUT_TAX_DEDUCTIONS = ['deductible', 'not-deductible', 'to-apportion', 'not-applicable', 'unknown'];
export const BOOKING_LIFECYCLES = ['draft', 'posted', 'reversed'];
export const BOOKING_TAX_FLAGS = ['tax-category', 'tax-subcase', 'tax-rate-status', 'tax-rate', 'input-tax-deduction', 'input-tax-deduction-percent', 'input-tax-deduction-basis', 'input-tax-deduction-reason', 'tax-context', 'posting-kind'];
export const BOOKING_TAX_FIELDS = BOOKING_TAX_FLAGS.map((name) => name.replaceAll('-', '_'));
export const BOOKING_TAX_READ_FIELDS = [...BOOKING_TAX_FIELDS, 'tax_model_version', 'tax_rule_version'];

export const BOOKING_TAX_HELP = `Steuerfälle ausschließlich vom Server lesen: booking tax-cases --json.
Der Katalog liefert Modellversion, stabile IDs, Unterfälle, zulässige Sätze, Vorsteuerbehandlungen, Pflichtfelder und getrennten Support für capture, posting, correction, ustva und datev samt blocking_reason. Ein erfasster Fall ist keine Buchungs- oder Exportfreigabe.
Create, Update und Split verwenden dieselben getrennten Angaben:
  --tax-category <fall-id|null> --tax-subcase <unterfall-id|null>
  --tax-rate-status known|not-applicable|unknown --tax-rate <prozent|null>
  --input-tax-deduction deductible|not-deductible|to-apportion|not-applicable|unknown
  --input-tax-deduction-percent <0..100|null>
  --input-tax-deduction-basis <text|null> --input-tax-deduction-reason <text|null>
  --tax-context '<JSON-Objekt>' --posting-kind manual|payment
Nur das Literal null leert nullable Felder. Ausgelassene Update-Felder bleiben unverändert; --tax-context '{}' leert den Kontext, sonst wird das ausdrücklich übergebene Objekt gesendet. Fallabhängige Schlüssel wie legal_basis, supplier_country, customer_country, origin_country, destination_country, tax_country, vat_id und reporting_scheme prüft der Server. Keine frei erfundenen Flags oder Kontometadaten.
Steuersätze bleiben Prozentwerte, 0.19 ist nicht 19 Prozent. known mit 0 ist ein echter Nullsteuersatz. not-applicable und unknown brauchen tax_rate:null, nicht 0. Ein ungeklärter Fall hat tax_category:null. payment ist eine technische Rolle, exempt-review kein neuer Fall. Aufzuteilen ohne bestätigten Anteil bleibt offen; keine automatische Vorsteuerberechnung oder 0%-Ableitung. Modell- und Regelversion stempelt nur der Server.
Inlandskauf ohne Umsatzsteuer und ohne Vorsteuerabzug: --tax-category domestic-purchase --tax-subcase null --tax-rate-status not-applicable --tax-rate null --tax-amount 0 --input-tax-deduction not-deductible --posting-kind manual. Der gewöhnliche Unterfall ordinary ist ebenfalls zulässig; kein neuer Gebührenfall. --tax-amount 0 sendet tax_amount_eur:"0", die Rücklesung muss tax_amount:0 bestätigen.
DATEV 490 bezeichnet die Exportzuordnung für bewusst keinen Vorsteuerabzug, keinen neuen Steuerfall und keinen Ausschluss von Reverse Charge. Bekannte 7/19 Prozent samt Steuerbetrag und tatsächliche RC-Fälle behalten ihre Angaben; not-deductible allein löscht keine Steuer. Konto, Anbietername oder Steuerbetrag 0 begründen keine Umklassifizierung. Reine Kursdifferenzen sind kein Inlandskauf. DATEV-Ausgaben bleiben insgesamt bis zur gesonderten Abnahme gesperrt.
Lokales Syntaxbeispiel, nur nach belegtem Auftrag mit eigenen IDs verwenden:
  openfibu booking add --instance http://localhost:3020 --type entry --date '<belegter-tag>' --amount '<belegter-eur-betrag>' --coa '<sollkonto-id>' --counter-coa '<habenkonto-id>' --document-id '<original-id>' --currency EUR --tax-category domestic-purchase --tax-subcase null --tax-rate-status not-applicable --tax-rate null --tax-amount 0 --input-tax-deduction not-deductible --posting-kind manual --json
Dieselben Steuerflags gelten bei booking update --id '<entwurfs-id>' und booking entry add --id '<bankkopf-id>' --amount '<belegter-eur-betrag>'. Updates löschen keine ausgelassenen Altwerte, Teilabzugsfelder bei einer belegten Änderung ausdrücklich mit null leeren. Es gibt kein booking --dry-run. booking show liest den Entwurf, period preview prüft die ganze Periode schreibfrei; weder Lesen noch Vorschau speichern oder sperren.
Buchungstext (--notes) kurz und lesbar halten: höchstens etwa 60 Zeichen mit normalen Leerzeichen, etwa Anbieter, Leistung und Monat. Herleitung wie Kursrechnung, Rechtsgrundlage oder Begründung gehört in --rationale (bis 4000 Zeichen). Sie steht getrennt im Buchungs-Drawer, ist kein Teil des Kontierungs-Fingerprints und ändert keine Steuerwirkung. Festgeschriebene Buchungen bleiben unveränderlich, auch die Herleitung.
Beträge immer in ganzen Cent, sonst lehnt die API mit amount_not_in_cents ab und nennt den gerundeten Betrag. booking update prüft wie booking add. draft_issues in der Antwort nennt, was bis zur Periodensperre fehlt, warning_issues mögliche Doppel mit related {type,id}. Hinweise sperren nicht.
Neue Buchungen und Splits bleiben draft, auch mit beiden Konten. Festschreibung nur mit period preview und explizitem period lock. Generierte Quellbuchungen bleiben geschützte Entwürfe bis zur Periodensperre.
Stammkapital: non-taxable-outside-exchange mit tax_subcase share-capital-contribution, tax_rate_status not-applicable, tax_rate null und input_tax_deduction not-applicable. Kapitalentstehung SKR04 Soll 1298 an Haben 2900 und Einzahlung Soll 1800 an Haben 1298 bleiben getrennt. Für die reine Einzahlung --posting-kind payment, nicht --tax-category payment. Vorhandenen Bankkopf und seine Entry-Kontierung verwenden, keine doppelte Zahlungsbuchung. Konto-IDs unverändert übergeben.
Realisierte Kursdifferenz beim Ausgleich einer Fremdwährungsforderung oder -verbindlichkeit: non-taxable-outside-exchange mit tax_subcase realized-exchange-difference, tax_rate_status not-applicable, tax_rate null, input_tax_deduction not-applicable, Steuerbetrag 0, --posting-kind manual, EUR, SKR04. Verlust Soll 6880 an Haben Bank/Geldtransit/Verrechnung/Personenkonto/3300, Gewinn Soll Bank/Geldtransit/Verrechnung/Personenkonto/3300 an Haben 4840. Als Bank-Split getrennt neben der Zahlung des ausgeglichenen Postens erfassen (booking entry add je Teilbetrag). Keine UStVA-Wirkung, kein domestic-purchase, keine Bankgebühr und keine payment-Rolle. 4840/6880 lehnen jeden anderen Steuerfall ab. Stichtagsbewertung nach § 256a HGB und Fremdwährungsbankkonten sind nicht unterstützt.
Ausgleich von Bestandsposten über die Bank ist eine reine Zahlung (--posting-kind payment, --tax-category null, nicht anwendbare Steuerangaben, Steuer 0) gegen SKR04 1307 Forderungen gegen GmbH-Gesellschafter, 1308, 1309 und 3510 bis 3518 weitere Konten und Darlehen der Gesellschafter, 3500 sonstige Verbindlichkeiten, 3700 Steuern und Abgaben, 3070 bis 3099 sonstige Rückstellungen, 3720 Lohn und Gehalt, 3730 Lohn- und Kirchensteuer, 3740 soziale Sicherheit, 3820 Umsatzsteuer-Vorauszahlungen oder für Ertragsteuern 3035 und 3040 (Rückstellung, auch Vorauszahlungen) sowie 1435 und 1450 (Erstattung): Gesellschafterdarlehen ein Soll Bank an Haben 3510, Tilgung und Auslagenerstattung Soll 3510 an Haben Bank, Bankzahlung für den Gesellschafter Soll 1307 an Haben Bank, sein Ausgleich Soll Bank an Haben 1307, Netto-/Lohnsteuer-/SV-Abführung Soll 3720/3730/3740 an Haben Bank, USt-Vorauszahlung Soll 3820 an Haben Bank, Erstattung umgekehrt. Die Steuerwirkung liegt in der Buchung, die den Posten entstehen ließ.
Gesellschafter-Verrechnung ohne Bank: non-taxable-outside-exchange mit tax_subcase shareholder-clearing, --posting-kind manual, EUR, SKR04, nicht anwendbare Steuerangaben, Steuer 0. Zwischen zwei Gesellschafterkonten (1307 bis 1309, 3510 bis 3518), etwa Verrechnung Soll 3510 an Darlehen Haben 3511, oder zwischen einem davon und 3300 oder einem Kreditor, etwa Soll 3300 an Haben 3510 für eine Rechnung, die der Gesellschafter bezahlt hat. Eigenes Darlehenskonto mit skr add anlegen, Bankzahlungen darauf sind reine Zahlungen.
Rundungsdifferenz, etwa zwischen Voranmeldung und Umsatzsteuerkonto: non-taxable-outside-exchange mit tax_subcase rounding-difference, --posting-kind manual, EUR, SKR04, nicht anwendbare Steuerangaben, Steuer 0, höchstens 5,00 Euro, 6300 (Aufwand) oder 4830 (Ertrag) gegen ein Bestandskonto wie 3806, 1406, 3820 oder 3300. Nicht gegen Bank oder Kasse, dort gilt der Kontoauszug. Festgeschriebene Reste unter einem Cent bucht booking rounding-difference book.
Kapital von Inhabern und Gesellschaftern: non-taxable-outside-exchange, --posting-kind manual, EUR, SKR04, nicht anwendbare Steuerangaben, Steuer 0. tax_subcase partner-contribution (Geld an 2000 bis 2019 oder 2180 bis 2199), partner-withdrawal (2100 bis 2179, 2200 bis 2349, 2010 bis 2019 oder 2500 bis 2579 an Geld), limited-partner-contribution (Geld an 2050 bis 2059 oder 2580 bis 2589), capital-reserve-contribution (Geld oder 1298 an 2920 bis 2928), cooperative-share (Geld an 2901 bis 2903 oder umgekehrt), endowment (Geld an 2040 oder 2041). Vergütung an einen Mitunternehmer: non-taxable-payroll mit tax_subcase partner-remuneration, Soll 6028. Gewinnanteile, Rücklagen und Ausschüttungen nur mit appropriation preview und appropriation add. Welche Fälle zur Unternehmensform passen, zeigt offered in booking tax-cases --json. Darlehen und Ausschüttungen über die Bank (2020 bis 2029, 2070 bis 2079, 3519, 3635, 3645, 3650, 3760) sind reine Zahlungen.
Abschlussbuchung (Ertragsteuern, Rückstellung, Rechnungsabgrenzung, Rücklage): non-taxable-outside-exchange mit tax_subcase closing-entry, --posting-kind manual, EUR, SKR04, nicht anwendbare Steuerangaben, Steuer 0. Nur feste Kontenpaare, etwa Soll 7600 an Haben 3040, Soll 1900 an Haben Aufwand oder für Beiträge und Gebühren (IHK, Transparenzregister) Soll 6420 an Haben 3070 bis 3099. Kommt der Bescheid, Soll Rückstellung an Haben 3300 oder 3500; andere Paare lehnt die Prüfung mit invalid_closing_entry ab. Im geführten Jahresabschluss legt closing book diese Entwürfe samt Eigenbeleg an.
Sonstiger nicht steuerbarer Vorgang ohne Leistungsaustausch (Testüberweisung zur Kontoprüfung, echter Schadensersatz, Erstattung ohne Leistungsbezug): non-taxable-outside-exchange mit tax_subcase other-non-exchange, --posting-kind manual, EUR, SKR04, nicht anwendbare Steuerangaben, Steuer 0 und Pflicht --tax-context '{"reason":"<warum kein Leistungsaustausch, mindestens 10 Zeichen>"}'. Ohne reason lehnen booking add, booking update und booking entry add mit 422 other_non_exchange_reason_required ab. Ertrag Soll Bank/1360/1460/Personenkonto an Haben 4830, 4835, 4837, 4839 oder 4970, Aufwand Soll 6300 an Haben Bank/1360/1460/Personenkonto. Umsatzerlöse (4000-4799), 4836, Anlagenverkäufe, Zinsen und Einkaufsaufwand blockieren mit invalid_other_non_exchange. Nicht für Entgeltminderungen, Erstattungen eines Einkaufs, Zuschüsse oder ungeklärte Eingänge (dann tax_category null lassen). Keine UStVA-, ZM- oder DATEV-Wirkung. Beispiel Bank-Split umstellen:
  openfibu booking update --id '<split-id>' --tax-category non-taxable-outside-exchange --tax-subcase other-non-exchange --tax-rate-status not-applicable --tax-rate null --tax-amount 0 --input-tax-deduction not-applicable --tax-context '{"reason":"<Begründung>"}' --posting-kind manual --json
Mitgliedsbeitrag, Spende, Zuschuss oder Hausgeld ohne Gegenleistung: non-taxable-outside-exchange mit tax_subcase member-contribution, --posting-kind manual, EUR, SKR04, nicht anwendbare Steuerangaben, Steuer 0, Soll Bank, Kasse, 1360, 1460 oder Personenkonto an Haben 4090 (Beiträge), 4091 (Spenden), 4092 (Zuschüsse), 4093 (Hausgeld), 4094 (Erhaltungsrücklage) oder 4095 (Sonderumlagen). Steht der Zahlung eine Leistung gegenüber, ist es ein Umsatz und kein Beitrag. Keine UStVA-Wirkung.
EU-B2B-Dienstleistung mit Steuerschuld des Leistungsempfängers (§ 3a Abs. 2 UStG, z. B. Google-Play-Auszahlung an Google Commerce Ltd): eu-b2b-service mit tax_subcase section-18b-no-2, tax_rate_status not-applicable, tax_rate null, input_tax_deduction not-applicable, Steuer 0, --posting-kind manual, EUR, Soll Bank/Forderung an Haben 4336 (SKR03 8336). --tax-context mit legal_basis (nennt § 3a Abs. 2 UStG), customer_country (EU außer DE), tax_country gleich customer_country, vat_id = USt-IdNr. des Leistungsempfängers mit Länderkennzeichen (Griechenland EL) und reporting_scheme ustva-zm, z. B. '{"legal_basis":"§ 3a Abs. 2 UStG","customer_country":"IE","tax_country":"IE","vat_id":"IE6388047V","reporting_scheme":"ustva-zm"}'. Nettobetrag erscheint in UStVA Kz 21 und je USt-IdNr. in der Zusammenfassenden Meldung (zm preview). Ohne vat_id bleibt die Buchung mit tax_context_required gesperrt.
Erlös als Kleinunternehmer (§ 19 UStG): small-business-sale mit tax_subcase domestic, tax_rate_status not-applicable, tax_rate null, input_tax_deduction not-applicable, Steuer 0, --posting-kind manual, EUR, Soll Bank/Forderung an Haben 4185. --tax-context und alle weiteren Steuerfelder unverändert aus defaults.sale von tax vat --json übernehmen; sie nennen das Firmenprofil, auf dem die Befreiung beruht. Einkäufe eines Kleinunternehmers mit --input-tax-deduction not-deductible und Bruttobetrag erfassen.
Zinsen und Vermietung ohne Umsatzsteuer: exempt-sale-without-deduction, --tax-rate-status not-applicable --tax-rate null --tax-amount 0 --input-tax-deduction not-applicable --posting-kind manual, EUR, SKR04. Zinsen: tax_subcase section-4-nos-8-following, --tax-context '{"legal_basis":"§ 4 Nr. 8 UStG"}', Soll Bank an Haben 7100 bis 7139. Hat das Konto kein eigenes Bankkonto in OpenFibu, Soll 1300 oder 1350 (Forderung) statt Bank. Hat die Bank Steuer einbehalten, je Steuer eine weitere Buchung mit demselben Steuerfall: Soll 7630 (Kapitalertragsteuer) und Soll 7633 (Soli) an dasselbe Zinskonto. Miete und Pacht: tax_subcase section-4-no-12, --tax-context '{"legal_basis":"§ 4 Nr. 12 UStG"}', Soll Bank an Haben 4860 bis 4869. Steht in der Voranmeldung in Kz 48. Die beiden übrigen Unterfälle bleiben Entwurf (tax_subcase_capture_only).
Lohn- und Gehaltsabrechnung: non-taxable-payroll mit tax_subcase payroll-accrual, --posting-kind manual, EUR, SKR04, nicht anwendbare Steuerangaben, Steuer 0, Gehaltsabrechnung als Original. Je Betrag eine Buchung: Soll 6020/6024/6027 an Haben 3720 (Netto), 3730 (Lohnsteuer, Soli, Kirchensteuer) oder 3740 (Arbeitnehmeranteil SV); Arbeitgeberanteil Soll 6110 an Haben 3740. 6024 ist das DATEV-Konto für Geschäftsführergehälter der GmbH-Gesellschafter. Beträge und Sozialversicherungspflicht stammen aus der Abrechnung; OpenFibu berechnet weder Lohnsteuer noch Beiträge und erzeugt keine Lohnsteuer-Anmeldung. Keine UStVA-Wirkung.
Eingangsrechnung aus dem EU-Ausland mit Differenzbesteuerung des Lieferers (Vermerk etwa "Sonderregelung für Gebrauchtgegenstände", "Special Scheme - second hand goods", ohne ausgewiesene USt): eu-purchase-margin-scheme ohne Unterfall, --tax-rate-status not-applicable --tax-rate null --tax-amount 0 --input-tax-deduction not-deductible --posting-kind manual, EUR, SKR04, --tax-context '{"legal_basis":"§ 25a Abs. 7 Nr. 2 UStG","supplier_country":"<EU-Land ≠ DE>"}' (context_defaults im Katalog nennt die Rechtsgrundlage; der Server ergänzt sie nicht selbst). Soll Aufwands-, GWG-, Anlage- oder Warenkonto an Haben Bank, 3300, 1360, 1460, 3510 oder Personenkonto, Bruttobetrag der Rechnung als Betrag, Rechnung als Original. Keine Erwerbsteuer, keine Vorsteuer, keine UStVA- und keine ZM-Wirkung. Nicht verwenden für EU-Erwerbe mit USt-IdNr. ohne Differenzbesteuerung (eu-acquisition) oder für eigene Verkäufe mit Differenzbesteuerung (differential-margin).
Reverse Charge Eingang (§ 13b UStG: rc-incoming-eu-service mit legal_basis § 13b Abs. 1, rc-incoming-foreign-service mit § 13b Abs. 2 Nr. 1): --tax-date '<Tag der Leistung bzw. Ende des Leistungszeitraums>' ist Pflicht und wird nie aus --date übernommen. Ohne Steuerdatum lehnen booking add, booking update und booking entry add mit 422 reverse_charge_tax_date_required ab, andere Fälle mit tax_date in den Pflichtfeldern mit tax_context_required. Fehlt das Steuerdatum bei einer Altbuchung, trägt booking update --id '<id>' --tax-date '<iso>' es nach; reine Text-Updates bleiben dort möglich, Änderungen an Steuerangaben oder Datum ohne --tax-date nicht. Rücklesung: tax_date ist der gespeicherte Wert (null bleibt null), effective_tax_date das Datum, nach dem Regelversion und Meldezeitraum bestimmt werden.
Nach Create/Update/Split liest die CLI die genaue Buchungs-ID zurück und vergleicht alle Steuerfelder samt null, Kontext, Rolle und Serverversionen. Erst bestätigte Rücklesung erscheint auf stdout, --json liefert das vollständige gelesene Objekt. Bei unklarem Ausgang zuerst booking show bzw. bookings lesen, nie blind erneut schreiben. Originale und historische Klassifikationsentscheidungen bleiben getrennt.`;

function choice(value, name, choices) {
  if (!choices.includes(value)) throw new UsageError(`--${name} erwartet ${choices.join('|')}`);
}

// Exact decimal identity, not a tax calculation. Null never enters Number().
function decimal(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const match = /^([+-]?)(\d*)(?:[.,](\d*))?$/.exec(String(value));
  if (!match || !(match[2] || match[3])) return undefined;
  const whole = (match[2] || '0').replace(/^0+(?=\d)/, '');
  const fraction = (match[3] || '').replace(/0+$/, '');
  return `${match[1] === '-' && (whole !== '0' || fraction) ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}
export function sameBookingId(actual, expected) {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  // Compare UUID identity only, never rewrite outgoing IDs.
  return typeof actual === 'string' && typeof expected === 'string' && uuid.test(actual) && uuid.test(expected) && actual.toLowerCase() === expected.toLowerCase();
}
function sameValue(field, actual, expected) {
  if (actual === null || expected === null || actual === undefined || expected === undefined) return actual === expected;
  if (['tax_rate', 'input_tax_deduction_percent'].includes(field)) return decimal(actual) !== undefined && decimal(actual) === decimal(expected);
  return isDeepStrictEqual(actual, expected);
}

/** Preserve IDs and raw percent strings; validate structure, not tax rules. */
export function copyBookingTax(args, body, create = false) {
  for (const name of BOOKING_TAX_FLAGS) {
    const value = args[name];
    if (value === undefined) continue;
    if (typeof value !== 'string') throw new UsageError(`--${name} benötigt genau einen Wert`);
    const field = name.replaceAll('-', '_');
    if (name === 'tax-context') body[field] = jsonFlag(value, name, 'object');
    else if (name === 'tax-rate-status') { choice(value, name, TAX_RATE_STATUSES); body[field] = value; }
    else if (name === 'input-tax-deduction') { choice(value, name, INPUT_TAX_DEDUCTIONS); body[field] = value; }
    else if (name === 'posting-kind') { choice(value, name, ['manual', 'payment']); body[field] = value; }
    else if (value === 'null') body[field] = null;
    else if (name === 'input-tax-deduction-percent') {
      const parsed = decimal(value);
      if (parsed === undefined || Number(parsed) < 0 || Number(parsed) > 100) throw new UsageError(`--${name} erwartet 0..100 oder null`);
      const number = Number(parsed);
      if (!Number.isFinite(number) || decimal(number) !== parsed) throw new UsageError(`--${name} lässt sich nicht verlustfrei als JSON-Zahl übertragen`);
      body[field] = number;
    } else if (name === 'tax-rate') {
      if (decimal(value) === undefined) throw new UsageError('--tax-rate erwartet einen Prozentwert oder null');
      body[field] = value;
    } else {
      if (!value.trim()) throw new UsageError(`--${name} erwartet Text oder null`);
      body[field] = value;
    }
  }
  if (['payment', 'exempt-review'].includes(body.tax_category)) throw new UsageError('Kein Steuerfall: payment als --posting-kind payment angeben; ungeklärt als --tax-category null. booking tax-cases liefert die Fall-IDs.');
  if (body.tax_rate_status !== undefined && body.tax_rate !== undefined) {
    if (body.tax_rate_status === 'known' ? body.tax_rate === null : body.tax_rate !== null) throw new UsageError('known benötigt einen Prozentwert; not-applicable und unknown benötigen --tax-rate null. Keine automatische Änderung.');
  }
  if (body.status === 'posted') throw new ApiError('Festschreibung nur mit period preview und period lock.', 409, { error: 'use_period_lock' });
  if (body.status !== undefined) choice(body.status, 'status', ['draft']);
  if (create && body.status === undefined) body.status = 'draft';
  return body;
}

export function bookingLifecycleLabel(value) {
  return BOOKING_LIFECYCLES.includes(value) ? value : 'Unbekannt';
}
export function validateBookingFilters(args) {
  if (args.lifecycle !== undefined) choice(args.lifecycle, 'lifecycle', BOOKING_LIFECYCLES);
  if (args.filters !== undefined) {
    const filters = jsonFlag(args.filters, 'filters');
    for (const filter of filters) if (['lifecycle', 'status'].includes(filter?.field) && !['is_empty', 'is_not_empty'].includes(filter.op)) {
      const choices = filter.field === 'lifecycle' ? BOOKING_LIFECYCLES : [...BOOKING_LIFECYCLES, 'open', 'linked', 'ok'];
      for (const value of Array.isArray(filter.value) ? filter.value : [filter.value]) choice(value, `filters.${filter.field}`, choices);
    }
  }
}

function display(value) {
  return value === null ? 'null' : value === undefined ? 'Nicht vom Server geliefert' : typeof value === 'object' ? JSON.stringify(value) : String(value);
}
export function bookingTaxLabel(booking) {
  const original = booking?.tax_category === null ? 'Ungeklärt [null]' : display(booking?.tax_category);
  if (!booking?.capital_classification_id) return original;
  return `${original}. Historisch wirksam: ${display(booking.effective_tax_category)}. Entscheidung: ${booking.capital_classification_id}`;
}
export function bookingTaxFields(booking) {
  return {
    Steuerfall: bookingTaxLabel(booking),
    Unterfall: display(booking?.tax_subcase),
    Satzstatus: display(booking?.tax_rate_status),
    Steuersatz: booking?.tax_rate === null || booking?.tax_rate === undefined ? display(booking?.tax_rate) : `${booking.tax_rate} %`,
    Vorsteuerabzug: display(booking?.input_tax_deduction),
    Abziehbarer_Anteil: booking?.input_tax_deduction_percent === null || booking?.input_tax_deduction_percent === undefined ? display(booking?.input_tax_deduction_percent) : `${booking.input_tax_deduction_percent} %`,
    Abzugsgrundlage: display(booking?.input_tax_deduction_basis),
    Abzugsbegründung: display(booking?.input_tax_deduction_reason),
    Steuerkontext: display(booking?.tax_context),
    Buchungsrolle: display(booking?.posting_kind),
    Steuermodell: display(booking?.tax_model_version),
    Steuerregel: display(booking?.tax_rule_version),
  };
}
export function bookingTaxLines(booking, indent = '  ', onlyPresent = false) {
  return Object.entries(bookingTaxFields(booking)).filter(([, value]) => !onlyPresent || value !== 'Nicht vom Server geliefert').map(([label, value]) => `${indent}${label}: ${value}`).join('\n');
}
export function taxCasesText(data) {
  if (!Array.isArray(data?.cases)) throw new UsageError('Ungültige Steuerkatalogantwort: cases fehlt. Kein Supportstatus ableitbar.');
  const support = (value) => value === true ? 'unterstützt' : value === false ? 'nicht unterstützt' : 'nicht angegeben';
  return [
    `Steuerfallkatalog ${display(data.model_version)}`,
    'Katalogsupport ist keine Freigabe eines konkreten Vorgangs. Voraussetzungen und Blocker serverseitig prüfen.',
    ...data.cases.map((item) => [
      `\n${display(item.label)} [${display(item.id)}], Art: ${display(item.kind)}`,
      `  Unterfälle: ${display(item.subcases)}`,
      `  Erlaubte Sätze: ${display(item.allowed_rates)}`,
      `  Vorsteuerbehandlungen: ${display(item.input_tax_deductions)}`,
      `  Pflichtfelder: ${display(item.required_fields)}`,
      ...Object.entries({ capture: 'Erfassung', posting: 'Festschreibung', correction: 'Korrektur', ustva: 'UStVA', datev: 'DATEV' }).map(([key, label]) => `  ${label} [${key}]: ${support(item.support?.[key])}`),
      `  Sperrgrund [blocking_reason]: ${display(item.blocking_reason)}`,
    ].join('\n')),
  ].join('\n');
}

function verifyTaxShape(row, fail) {
  for (const field of BOOKING_TAX_READ_FIELDS) if (!Object.hasOwn(row, field)) fail(`Steuerfeld ${field} fehlt`);
  for (const field of ['tax_category', 'tax_subcase', 'input_tax_deduction_basis', 'input_tax_deduction_reason']) if (row[field] !== null && typeof row[field] !== 'string') fail(`Ungültiges Steuerfeld ${field}`);
  if (!TAX_RATE_STATUSES.includes(row.tax_rate_status) || (row.tax_rate_status === 'known' ? decimal(row.tax_rate) === undefined : row.tax_rate !== null)) fail('Satzstatus und Steuersatz widersprechen dem Vertrag');
  if (!INPUT_TAX_DEDUCTIONS.includes(row.input_tax_deduction)) fail('Vorsteuerbehandlung fehlt oder ist unbekannt');
  if (row.input_tax_deduction_percent !== null && (typeof row.input_tax_deduction_percent !== 'number' || !Number.isFinite(row.input_tax_deduction_percent) || row.input_tax_deduction_percent < 0 || row.input_tax_deduction_percent > 100)) fail('Ungültiger Vorsteueranteil');
  if (!row.tax_context || typeof row.tax_context !== 'object' || Array.isArray(row.tax_context)) fail('Steuerkontext ist kein Objekt');
  if (row.tax_model_version !== 'datev-v1' || typeof row.tax_rule_version !== 'string' || !row.tax_rule_version || typeof row.posting_kind !== 'string' || !row.posting_kind) fail('Modellversion, Regelversion oder Buchungsrolle fehlt');
  if (!BOOKING_LIFECYCLES.includes(row.lifecycle)) fail('Ungültiger Buchungslebenszyklus');
}

/** GET the exact write target. Emit nothing and never retry on uncertainty. */
export async function readBackBooking(url, key, written, { id, body = {}, parentId } = {}) {
  const returned = written?.booking ?? written;
  const resultId = returned?.id;
  const readHelp = `Zuerst ${id || resultId ? `booking show ${id || resultId} --json` : 'bookings --json'} auf derselben Instanz lesen; nicht erneut schreiben.`;
  const fail = (message) => { throw new UsageError(`Rücklesung nach Schreiben nicht bestätigt: ${message}. ${readHelp}`); };
  if (!sameBookingId(resultId, resultId) || (id !== undefined && !sameBookingId(resultId, id))) fail('Schreibantwort ohne passende Ziel-ID');
  let saved;
  try { saved = await request(url, { path: `/v1/bookings/${encodeURIComponent(resultId)}`, token: key }); }
  catch (error) { error.message += `\nRücklesung nach Schreiben fehlgeschlagen. ${readHelp}`; throw error; }
  const row = saved?.booking ?? saved;
  if (!row || !sameBookingId(row.id, resultId) || (parentId !== undefined && !sameBookingId(row.parent_booking_id, parentId))) fail('Falsche Buchung oder Split-Zuordnung');
  verifyTaxShape(row, fail);
  for (const field of BOOKING_TAX_READ_FIELDS) {
    if (Object.hasOwn(returned, field) && !sameValue(field, row[field], returned[field])) fail(`Steuerfeld ${field} weicht von Schreibantwort ab`);
    if (Object.hasOwn(body, field) && !sameValue(field, row[field], body[field])) fail(`Steuerfeld ${field} weicht vom Auftrag ab`);
  }
  // tax_date is the stored value (null stays null); effective_tax_date is derived.
  if (Object.hasOwn(body, 'tax_date') && row.tax_date !== body.tax_date) fail('Steuerdatum tax_date weicht vom Auftrag ab');
  for (const field of ['type', 'parent_booking_id', 'booking_date', 'tax_date', 'effective_tax_date', 'coa_id', 'counter_coa_id', 'amount', 'tax_amount', 'currency', 'document_number', 'foreign_iban', 'notes', 'rationale', 'lifecycle', 'reversal_of', 'reversed_by']) {
    if (Object.hasOwn(returned, field) && !isDeepStrictEqual(row[field], returned[field])) fail(`Buchungsfeld ${field} weicht von Schreibantwort ab`);
  }
  // Zero is identical in EUR and SCALE=4 minor units. No tax calculation or rounding.
  if (decimal(body.tax_amount_eur) === '0' && decimal(row.tax_amount) !== '0') fail('Steuerbetrag weicht vom ausdrücklich beauftragten Nullbetrag ab');
  if (body.status !== undefined && row.lifecycle !== body.status) fail('Lebenszyklus weicht vom Auftrag ab');
  return saved;
}

/** Hints never belong to stdout: `--json` stays pure API JSON. */
export function printWarnings(issues) {
  for (const issue of issues ?? []) process.stderr.write(`Hinweis: ${issue.message}${issue.related?.id ? ` (${issue.related.type} ${issue.related.id})` : ''}\n`);
}

export async function writeBooking(url, { key, method, path, body, id, parentId, expected = body }) {
  let data;
  try { data = await request(url, { method, path, ...(body === undefined ? {} : { body }), token: key }); }
  catch (error) {
    if (error instanceof ApiError && (error.status === 0 || error.status >= 500 || error.body?.error === 'invalid_response')) error.message += `\nSchreibausgang unklar. Zuerst ${id ? `booking show ${id} --json` : 'bookings --json'} auf derselben Instanz lesen; nicht blind wiederholen.`;
    throw error;
  }
  const saved = await readBackBooking(url, key, data, { id, body: expected, parentId });
  // Only the write answer carries these; the read-back proves the rest.
  const answer = data?.booking ?? data;
  const hints = Object.fromEntries(['draft_issues', 'warning_issues', 'reversal'].filter((name) => answer?.[name] !== undefined).map((name) => [name, answer[name]]));
  for (const issue of hints.draft_issues ?? []) process.stderr.write(`Noch offen: ${issue.message}\n`);
  printWarnings(hints.warning_issues);
  return saved?.booking ? { ...saved, booking: { ...saved.booking, ...hints } } : { ...saved, ...hints };
}
