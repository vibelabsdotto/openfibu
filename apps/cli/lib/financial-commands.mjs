import { connect, request, UsageError } from './client.mjs';
import { booleanFlag, integerFlag, jsonFlag } from './fields.mjs';

export const CLOSING_HELP = `openfibu closing: festgehaltene Stände. Mit passender Unternehmensform enthält ein Stand den geführten Abschluss (artifact_type annual-close), sonst ist er eine Vorbereitung und kein fertiger HGB-Abschluss
  closings | closing list [--year YYYY --page 1 --limit 25 --archived true]
  closing show|get <id>
  closing rm <id>   Vorbereitung aus aktiver Liste entfernen, Akte bleibt im Archiv
  closing add|package --year YYYY [--ends-on YYYY-MM-DD] --reason <grund> [--replaces-id <uuid>]
      [--decisions '[{"kind":"opening","document_id":"<uuid>","note":"Prüfung","amount":10000}]']
  Entscheidungen: fiscal_basis, opening, carryforward, result, reserve, notes,
      tax_reconciliation, reconciliations. amount sind sichere ganzzahlige
      SCALE=4 Minor Units, keine EUR-Strings. Fehlende Entscheidungen bleiben Blocker.
  closing event add <id> --type approved_preparation|rejected
      --document-id <uuid> --reference <referenz> --note <notiz>
  closing original <id> --document-id <uuid> --out <datei>
  Originalbytes werden vor dem Speichern gegen X-Content-SHA256 geprüft.
  Lesen braucht read, Schreiben Eigentümerrolle und write/admin.
  Keine Journalbuchung, Periodensperre, ELSTER-Übermittlung oder rechtliche Freigabe.
  closecalc | closing calculate --year YYYY: getrennte Berichtsabfragen,
      nicht atomar, keine Paketfreigabe. Für den eingefrorenen Stand closing add nutzen.`;

export const CAPTURE_POLICY_ACCESS = 'Erfassungsrichtlinien schreiben erfordert die aktuelle Owner-Rolle im Zielmandanten und beide Token-Scopes write und admin. read ist zusätzlich für Anmeldung und Rücklesung nötig. Einen solchen Token legt der Owner in der Web-Session unter /settings/tokens der zugehörigen Web-Instanz an (read, write und admin samt Laufzeit ausdrücklich wählen) oder per CLI mit token create über einen vorhandenen Owner-Token mit write und admin, dann nur innerhalb von dessen Scopes und Laufzeit. Den neuen Token privat speichern und mit openfibu auth login --token-file <private-datei> --instance <ziel-url> anmelden. Bestehende Tokens werden nicht hochgestuft.';
export const BOOKING_CONTROLS_HELP = `Die interne Erfassungsrichtlinie ist optional, keine Voraussetzung für Bankimport, Festschreibung oder UStVA. Ohne Richtlinie keine geratenen Fristen oder automatische Anlage.
booking controls liest blocking_issues für echte Nachweis-, Journal- und offene Zuordnungsprobleme getrennt von warning_issues für nicht blockierende, handlungsfähige Frist- und Historienhinweise und info_issues für rein rückblickende Hinweise (capture_late, capture_policy_missing_at_capture). evidence_status original_linked heißt: gültiges Original verknüpft, die Prüfung entsteht beim Festschreiben bzw. bei der Periodensperre; das ist kein Blocker. Historische issues und capture_reviewed bleiben sichtbar; sie sind keine pauschale Sperre. Routinevorgänge mit ausreichenden Originalnachweisen brauchen keine zusätzliche Owner-Einzelprüfung. capture_review bleibt eine freiwillige historische Erklärung, keine Pflicht zum Entsperren.
Token-Scope read erforderlich. Keine Freigabe, Rückdatierung oder Umschreibung bestehender Historie. --json liefert die vollständigen API-Felder. Fehlende Kontrollarrays älterer Server bleiben unbekannt, nicht automatisch leer.`;
export const CAPTURE_POLICY_HELP = `${BOOKING_CONTROLS_HELP}\n${CAPTURE_POLICY_ACCESS}\nNur bei ausdrücklich gewünschter Richtlinie alle Felder angeben. Interne Fristen, keine gesetzlichen Standardfristen. Leere Barkassenliste ausdrücklich mit --cash-coa-ids '[]' angeben. Jede Anlage erzeugt eine neue historische Richtlinie, keine Rückdatierung. Danach mit booking capture-policy --json und booking controls --json auf derselben Instanz zurücklesen. Historische Erfassungslücken und fehlende Originalnachweise bleiben sichtbar. Bei unklarem Transportausgang zuerst lesen, nicht blind erneut anlegen.`;

export function controlIssueLines(title, issues) {
  if (!Array.isArray(issues)) return [title, 'Nicht vom Server geliefert.'];
  return [title, ...(issues.length ? issues.map(issue => `- ${issue?.code ?? 'Unbekannter Code'}: ${issue?.action ?? issue?.message ?? 'Keine Aktion angegeben'}${Array.isArray(issue?.ids) ? ` [${issue.ids.join(', ')}]` : ''}`) : ['Keine.'])];
}

export function bookingControlsText(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return JSON.stringify(data, null, 2);
  const { blocking_issues, warning_issues, info_issues, ...history } = data;
  const policy = data.policy === null ? 'Nicht hinterlegt, optional' : data.policy && typeof data.policy === 'object' ? 'Historische interne Richtlinie vorhanden' : 'Unbekannt';
  return [
    `Erfassungsrichtlinie: ${policy}`,
    ...controlIssueLines('Blocker [blocking_issues]', blocking_issues),
    ...controlIssueLines('Interne Hinweise [warning_issues, nicht blockierend]', warning_issues),
    ...(info_issues === undefined ? [] : controlIssueLines('Rückblick [info_issues, nicht handlungsfähig]', info_issues)),
    'Kontrolldaten und Historie, issues und capture_reviewed sind keine pauschale Sperre:',
    JSON.stringify(history, null, 2),
  ].join('\n');
}

export const INVOICE_TRACKING_HELP = `invoice show|get <invoice-id> und invoices zeigen den serverseitigen Pflichtstatus tax_completion_status getrennt vom Zahlungsstatus und vom Originalversand delivery_status.
  pending_tax.completion_due_date bleibt auch nach Fristablauf und Jahreswechsel sichtbar.
  Bei service_scope:monthly_services bleibt es die ursprüngliche Kontrolle. Aktuelle
  tax_completion_due_date und tax_completion_deadlines zeigen die konservative Vollständigkeitskontrolle
  je Position: item_id, kind service|advance, basis_date, control_date und confirmed.
  Laufende Leistungsfristen sind vorläufig, keine automatische Abschlussbestätigung.
  Vorauszahlungsfristen beruhen auf tatsächlicher Vereinnahmung. Kein exaktes gesetzliches
  Fristende behauptet; Wochenenden/Feiertage können abweichen. Nach Erteilung unverzüglich
  ergänzen und separat übermitteln. PDF-Neuübermittlungsgrenze bleibt 31.12.2026.
  Brutto ist die Originalsumme. payment_request_remaining heißt "Noch angefordert, nicht realisiert":
  nur der offene Anteil noch nicht realisierter Positionen, nicht der gesamte offene Betrag.
  recognized_receivable_remaining ist die realisierte Hauptbuchforderung offen, refund_due die
  Rückzahlung offen. SCALE=4, keine Ableitung dieser Beträge aus remaining oder Originalsumme.
  Fehlende Felder bleiben unbekannt, nicht null EUR oder erledigt.
  needs_supplement: Ergänzung erforderlich; needs_transmission: erstellt, Übermittlung ausstehend;
  transmission_unknown: Übermittlung unklar; provider_accepted: Provider-Annahme, kein Zustellnachweis;
  not_required: keine Pflicht-Ergänzung. Kein frei setzbares Erledigt-Flag.
  Originalversand: not_sent|sending|provider_accepted|failed|unknown. Unbekannte/fehlende
  Angaben werden nicht als Erfolg gedeutet. --json erhält die vollständigen API-Felder.
  Lesen braucht read. Keine automatische Finalisierung, Ergänzung oder Mail durch Rücklesung.`;

export const MONTHLY_PENDING_TAX_HELP = `Kombination --monthly-services UND --pending-tax:
  invoice finalize <invoice-id> --format pdf --business-case domestic-standard
      --recipient-consent true --monthly-services '<vollständiger-Monatsauftrag-JSON>'
      --pending-tax --application-date YYYY-MM-DD --tax-office <finanzamt>
      --application-reference <antragsreferenz> --confirm-application --confirm-incomplete
      --idempotency-key <eigene-pending-uuid>
  Nur Inland B2B, EUR, 19%, Soll, SKR04, gesondert vereinbarte Monatsleistungen.
  pending_tax erhält service_scope:'monthly_services' neben den Antragsdaten und beiden
  getrennten Freigaben. --confirm-completed-single-period, --service-period-start und
  --service-period-end sind hier verboten. Kein globaler Zeitraum oder Gesamtabschluss.
  monthly_services wird vollständig und unverändert mit eigener idempotency_key übertragen.
  Nur completed_items bestätigt belegte Einzelabschlüsse mit jeweils eigenem Schlüssel.
  Antrag und Unvollständigkeit sind keine Abschlussbestätigung der laufenden Position.
  Keine neue Freigabe für XRechnung oder beliebige Anzahlungen. Das Original bleibt formal
  unvollständig. Die Monatsengine ist alleiniger wirtschaftlicher Writer, kein Legacy-Doppelposting.
  tax_completion_deadlines enthält Leistungs- und Vorauszahlungsfristen je Position;
  tax_completion_due_date ist die früheste konservative Vollständigkeitskontrolle.
  pending_tax.completion_due_date bleibt unverändert. Laufende Leistungsfrist vorläufig;
  die laufende Position verlängert nie die Kontrolle einer bereits abgeschlossenen Position.
  PDF-Neuübermittlungsgrenze 31.12.2026 separat beachten. Nach Erteilung unverzüglich ergänzen
  und ausdrücklich übermitteln. Keine Vorsteuerzusage; Kundenrechte und Mahnsperre bleiben.
  Originalsumme, "Noch angefordert, nicht realisiert" und realisierte Hauptbuchforderung offen
  getrennt lesen. Der noch nicht realisierte Anteil ist nicht der gesamte offene Betrag.
  Nach finalize invoice show und service-ledger auf derselben Instanz zurücklesen.
  Schlüssel und ganzen Payload beibehalten, keine automatischen Retries oder Mails.`;

export const PENDING_TAX_HELP = `Sonderweg bei tatsächlich beantragter, noch nicht erteilter Steuernummer:
  Eigenständiger Einzelzeitraum ohne --monthly-services:
  invoice finalize <invoice-id> --format pdf --business-case domestic-standard
      --recipient-consent true --pending-tax --application-date YYYY-MM-DD
      --tax-office <finanzamt> --application-reference <eingangsbelegreferenz>
      --confirm-application --confirm-incomplete
      --service-period-start YYYY-MM-DD --service-period-end YYYY-MM-DD
      --confirm-completed-single-period --idempotency-key <finalisierungsschluessel-uuid>
  Das Original ist formal unvollständig, keine Zusage einer ordnungsgemäßen Rechnung.
  Beide Nummern müssen tatsächlich noch nicht erteilt und die Steuerfelder leer sein.
  Eine erteilte eigene Alternativnummer gehört in den Normalweg, keine Platzhalter oder
  private Steuer-ID. Der Antrag allein ersetzt weder Steuernummer noch USt-IdNr.
  --confirm-application bestätigt die tatsächliche Einreichung. Finanzamt 3..200 Zeichen,
  Belegreferenz 3..500 Zeichen, nicht nur Leerraum. Antragstag spätestens Ausstellungsdatum.
  Text und UUID bleiben unverändert; es gibt keine amtliche Zuordnungsprüfung.
  --confirm-incomplete bestätigt Pflichtmangel, Ergänzungspflicht, Fristen und Kundenrisiko:
  Kunden können Berichtigung und ggf. Zurückhaltung der Zahlung verlangen, nicht zwingend
  nur des Steueranteils. Keine Vorsteuerzusage, Zahlungsgarantie oder Fristverlängerung.
  Ohne --monthly-services bestätigt --confirm-completed-single-period alle Positionen in EINEM Kalendermonat,
  tatsächlich abgeschlossene Leistung und keine vorzeitigen Zahlungen oder Vorauszahlungen.
  In diesem Einzelzeitraumweg sind laufende Monate, Vorausabrechnung/Anzahlungen und gemischte
  Leistungszeiträume nicht unterstützt, auch bei Kleinbeträgen. Nie Daten oder Abschlussbestätigungen erfinden.
  Nur gewöhnlicher inländischer B2B-Fall in EUR, 7 % oder 19 %, Aussteller und Käufer DE.
  Leistung 2025/2026, tatsächliche Ausstellung/Übermittlung 2026. Die API verlangt das
  tatsächliche Berliner Tagesdatum als issue_date, delivery_date gleich service_period_end,
  Beginn <= Ende <= heute und höchstens sechs Kalendermonate seit Leistungsvollendung.
  Die API prüft Rechnung, Betragsgrenze, Nummern, tatsächliche Daten und Periodensperren.
  Bei <=250 EUR brutto den normalen §33-PDF-Weg ohne --pending-tax verwenden.
  Größere Summen nicht künstlich aufteilen. Die Antragsdaten werden verschachtelt als
  pending_tax gesendet, keine erfundenen Nummern oder Änderung finanzieller Felder.
  Akteur, accepted_at und completion_due_date bestimmt ausschließlich der Server.
  Sonderfinalisierung und Originalversand nur Owner mit beiden Token-Scopes write und admin,
  read zusätzlich für Anmeldung und Rücklesung. Keine automatische Finalisierung oder Mail.
  Nach Finalisierung invoice show <invoice-id> --json auf derselben Instanz lesen.
  Schlüssel und Payload beibehalten: identische Wiederholung liefert dasselbe Original,
  abweichender Payload oder Schlüssel idempotency_conflict, keine weitere Nummer/Forderung.
  Bei unklarem Ausgang zuerst lesen, nicht blind wiederholen. CLI erzeugt keine UUID.

${MONTHLY_PENDING_TAX_HELP}

Kontrollierter Originalversand als eigener ausdrücklicher Auftrag:
  invoice send <invoice-id> --pending-tax --confirm-send
      --idempotency-key <versandschluessel-uuid> [--to <email>]
      [--cc <email>]... [--bcc <email>]...
  --confirm-send bestätigt den Versand des formal unvollständigen Originals an den Empfänger.
  --pending-tax beim send erzwingt lokal Schlüssel und Bestätigung, wird nicht im Body gesendet.
  Auch ein allein angegebener --idempotency-key verlangt --confirm-send. Ohne diese neuen
  Flags bleibt der bisherige Normalversand erhalten; die API verlangt bei Pending-Originalen
  immer eine UUID. Versandpayload idempotency_key, optional to sowie cc/bcc als Listen.
  --cc wiederholbar für sichtbare Kopien, --bcc wiederholbar für verdeckte Kopien;
  zusammen höchstens 10 Adressen. Kopien folgen derselben Empfängerpolicy wie --to.
  Ausschließlich Original-PDF, kein XML, keine automatische Ergänzung.
  Nach send invoice show <invoice-id> --json lesen. Derselbe Schlüssel sendet niemals erneut.
  sending, unknown und provider_accepted blockieren neue Schlüssel. Nur nach bestätigtem
  failed einen bewussten neuen Versuch mit neuer UUID wählen. Timeout/Abbruch ist unklar.
  Provider-Annahme ist kein Zustellnachweis. Original und Ergänzung werden getrennt verfolgt.

${INVOICE_TRACKING_HELP}

  Nach tatsächlicher Nummernerteilung invoice tax-supplement draft add, update, check,
  preview und ausdrücklich finalize nutzen; danach gesondert invoice tax-supplement send.
  Legacy invoice tax-supplement add archiviert sofort unveränderlich. Erst Ergänzung UND
  Provider-Annahme ihrer Übermittlung schließen die Aufgabe technisch, nicht als Zustellgarantie.
  Originalbytes, Snapshots, Journal, Leistung, Entgelt, Steuer, Zahlungen und Perioden bleiben
  durch Ergänzung unverändert. Keine automatische UStVA-Korrektur, kein Rückdatieren.
  Produktgrenzen, keine pauschalen gesetzlichen Verbote. Bei drohender/abgelaufener Frist
  oder unklaren Fällen Finanzamt/Steuerberatung einschalten. Alternativen: Nummernerteilung
  beschleunigen, vorhandene eigene Nummer nutzen, bis echter Vollendung mit vereinbartem
  Termin warten oder fachlich korrekte Vorausrechnung außerhalb dieses Produktwegs verbuchen.
  Keine Umgehung durch Proforma-Umbenennung oder künstliche Aufteilung. Nach 2026 bleibt
  die offene Aufgabe sichtbar; spätere Formfrage prüfen, keine automatische PDF-Heilung.`;

export const INVOICE_FORCE_HELP = `Ausdrücklicher Owner-Auftrag bei fehlender Verkäufer-Steuerkennung:
  invoice finalize <invoice-id> --force [bewusst gewählte Formatoptionen]
  invoice send <entwurfs-id> --force --confirm-send --idempotency-key <eigene-versand-uuid>
      [bewusst gewählte Formatoptionen und Empfänger]
  --force oder --force=true sendet ausschließlich das zusätzliche Feld force:true.
  Ohne Flag oder mit --force=false bleibt der bisherige Weg, ohne force im Payload.
  Der ausdrückliche Nutzerauftrag genügt für dieses Opt-in. Kein Pflichtnachweis mit
  Finanzamt, Antragsdatum oder Referenz und keine erfundene Antragsbestätigung.
  --force ersetzt nur die Sperre wegen fehlender eigener Steuernummer oder USt-IdNr.,
  keinen Nachweis und keine gesetzliche Ausnahme. Eine formal unvollständige Rechnung
  wird dadurch nicht ordnungsgemäß. Keine Vorsteuerzusage oder Fristverlängerung.
  Alle übrigen Pflicht-, Format-, Steuer-, Perioden- und Versandprüfungen bleiben bestehen.
  Insbesondere kein Ersatz für Leistungsabschluss, PDF-Geschäftsfall oder tatsächliche
  Empfängerzustimmung. Keine Daten, Belege, Abschluss- oder Zustimmungserklärungen erfinden.
  Kein automatisches --force nach einem Fehler und kein automatischer Formatwechsel.
  Ohne Formatwahl gilt das gespeicherte Format des Entwurfs (neue Entwürfe ZUGFeRD, ältere XRechnung); die Validierung bleibt verbindlich.
  Fehlt die Steuerkennung tatsächlich, verlangt die API PDF, sonst force_requires_pdf.
  PDF nur bewusst wählen, wenn Geschäftsfall und tatsächliche Zustimmung vorliegen:
  invoice finalize <invoice-id> --force --invoice-format pdf
      --business-case domestic-standard --recipient-consent true
  Alternativ einen Entwurf ausdrücklich ausstellen UND senden:
  invoice send <entwurfs-id> --force --invoice-format pdf
      --business-case domestic-standard --recipient-consent true
      --confirm-send --idempotency-key <eigene-versand-uuid>
  Nur Owner; Token benötigt write und admin, read für Anmeldung und Rücklesung.
  Akteur, Audit und offene Ergänzung bestimmt die API, keine frei gesetzte Erledigung.
  Nach dem Auftrag invoice show <invoice-id> --json auf derselben Instanz lesen.
  tax_completion_status und Originalversand getrennt prüfen. Ergänzung und ihre
  Übermittlung bleiben eigene Aufträge; Provider-Annahme ist kein Zustellnachweis.
  Bei unklarem Ausgang zuerst zurücklesen, nicht automatisch erneut schreiben oder senden.
  Ausgestellte Originale bleiben unverändert. --force beim send ist für die Ausstellung
  eines Entwurfs, keine nachträgliche Änderung oder Freigabe des Originalversands.
  Der vorhandene --pending-tax-Weg bleibt für tatsächlich belegte Antragsdaten erhalten.
  Bei finalize --force nicht mit --pending-tax, dessen Antrags-/Zeitraumflags oder
  --monthly-services kombinieren. --force erzeugt keine solchen Angaben.
  Der Versand des unvollständigen Originals verlangt die eigene Idempotenz-UUID.
  --confirm-send ist die getrennte Versandentscheidung, kein Antrags- oder Leistungsnachweis.`;

export const MISSING_SELLER_TAX_ID_HINT = 'Fehlende Verkäufer-Steuerkennung: eine tatsächlich erteilte eigene Steuernummer oder USt-IdNr. im Entwurf ergänzen. Auf ausdrücklichen Nutzerauftrag kann ein Owner invoice finalize <invoice-id> --force oder invoice send <entwurfs-id> --force wählen. --force liefert keinen Nachweis und keine gesetzliche Ausnahme. Alle übrigen Prüfungen bleiben bestehen, insbesondere die XML-Validierung bei ZUGFeRD und XRechnung. PDF-Geschäftsfall und tatsächliche Empfängerzustimmung separat und ehrlich wählen. Keine erfundenen Antragsdaten oder Abschlussbestätigungen, kein automatischer Formatwechsel oder erneuter Versuch. Einzelheiten: invoice finalize --help bzw. invoice send --help.';

export function missingSellerTaxId(body) {
  return body?.error === 'missing_seller_tax_id' || (
    body?.error === 'invoice_required_fields' && ['finalize', 'send'].includes(body.stage) &&
    Array.isArray(body.fields) && body.fields.some((field) =>
      ['seller_snapshot.tax_number', 'seller_snapshot.tax_id'].includes(field?.path) &&
      field.code === 'required' && field.requirement === 'legal')
  );
}

export const EU_REVERSE_CHARGE_HELP = `EU-Reverse-Charge (sonstige B2B-Leistung, § 3a Abs. 2 und § 13b UStG):
  invoice finalize <invoice-id> --format zugferd --business-case eu-reverse-charge
  invoice finalize <invoice-id> --format pdf --business-case eu-reverse-charge
  invoice send <entwurfs-id> --invoice-format zugferd --business-case eu-reverse-charge
      --confirm-send --idempotency-key <eigene-versand-uuid>
  Ausdrückliche Wahl, nie aus Land, Name oder 0 % abgeleitet. Pflicht: USt-IdNr. des
  Leistenden (DE + 9 Ziffern), Empfänger in einem EU-Staat außer DE mit USt-IdNr. seines
  Staats (Griechenland EL), EUR, alle Positionen 0 % mit Befreiungs-/Reverse-Charge-Hinweis
  (Position oder document_settings.tax_exemption_reason). Fehlt etwas:
  400 eu_reverse_charge_requirements mit issues[].path, der Entwurf bleibt unverändert.
  Die Rechnung trägt den Vermerk "Steuerschuldnerschaft des Leistungsempfängers" und die
  USt-IdNr. des Empfängers; ZUGFeRD mit Kategorie AE (VATEX-EU-AE). document_settings.tax_regime
  wird reverse_charge_eu. Ohne --recipient-consent, ohne --force/--pending-tax/--monthly-services,
  nicht als XRechnung. Buchung: 10000 an 4336 im Steuerfall eu-b2b-service mit der USt-IdNr.
  des Empfängers; Kz 21 und ZM im Leistungszeitraum (Soll und Ist). Zahlungen vor dem
  Leistungsende sind gesperrt (prepayment_requires_separate_workflow). Storno, Gutschrift
  und Rückzahlung sind noch nicht freigegeben (eu_reverse_charge_correction_unsupported).

Kleinunternehmer (§ 19 UStG): Steht das Firmenprofil am Leistungstag auf Kleinunternehmer, legt
  invoice add den Entwurf mit document_settings.tax_regime small_business an; alle Positionen
  0 Prozent, die Rechnung trägt den Hinweis auf die Steuerbefreiung. Ausstellen als ZUGFeRD, XRechnung
  oder PDF (--business-case domestic-standard --recipient-consent true), auch über 250 EUR und nach 2026.
  Kunde im Ausland: nur, wenn der Ort der Leistung Deutschland ist. Im Entwurf ausdrücklich angeben:
  document_settings.place_of_supply domestic (sonst small_business_invoice_requirements). Dienstleistungen
  an Unternehmen im Ausland gehören nicht dazu (§ 3a Abs. 2 UStG, small_business_abroad_unsupported).
  Nur EUR, keine Monatsleistungen. Buchung 10000 an 4185. Storno
  einer unbezahlten Rechnung geht, Rückzahlung noch nicht (small_business_refund_unsupported).`;

export const INVOICE_ZUGFERD_HELP = `ZUGFeRD im bestehenden Rechnungsweg:
  invoice finalize <invoice-id> --format zugferd
  invoice show <invoice-id> --json
  invoice pdf <invoice-id> --out ./rechnung.pdf
  invoice xml <invoice-id> --out ./factur-x.xml
  Alternativ stellt invoice send <entwurfs-id> --invoice-format zugferd den Entwurf
  vor dem ausdrücklich beauftragten Versand aus. Kein automatischer Versand bei finalize.
  --format und --invoice-format sind Alternativen. Ohne Formatwahl gilt das gespeicherte
  Format des Entwurfs: neue Entwürfe ZUGFeRD, ältere XRechnung. PDF und XRechnung bleiben
  wählbar. Bereits ausgestellte Originale ohne Formatflags senden.
  ZUGFeRD EN 16931 enthält CII-XML im Hybrid-PDF. invoice pdf lädt nach Ausstellung
  dieses archivierte Hybrid, invoice xml liest invoice_format und lädt das archivierte
  XML über /zugferd-xml statt /xrechnung. Keine Konvertierung bestehender Originale.
  Ein Entwurfs-PDF über invoice pdf ist nur eine gewöhnliche PDF-Vorschau, kein ZUGFeRD-Original.
  Unterstützt: gewöhnliche Inlandsrechnungen DE/EUR mit 7 % oder 19 % und vollständigen
  Pflichtangaben einschließlich Verkäufer-Steuerkennung. Keine Leitweg-ID-Pflicht.
  ZUGFeRD und XRechnung bilden ab: Positionstitel und -beschreibung, Positions- und
  Gesamtrabatt, Betreff/Einleitung/Schlusstext, Skonto, Ansprechperson, Kostenstelle,
  Referenz/Leitweg-ID, Adresszusatz und Zahlungsart (Überweisung, Barzahlung,
  Lastschrift nur ZUGFeRD).
  Gesperrt (422 invoice_required_fields, requirement format): Fremdwährungen, andere
  Steuerregeln, 0 %, Kreditkarte, Online-Zahlung, Verrechnung, Scheck, Lastschrift bei
  XRechnung. Ausnahme ist die EU-Reverse-Charge-Rechnung (siehe unten).
  Ebenfalls nicht im ZUGFeRD-Weg: Angebote, --monthly-services, --pending-tax.
  --business-case domestic-standard und --recipient-consent gehören ausschließlich zum
  reinen PDF-Weg. --force ersetzt keine XML-Pflichtangaben.
${EU_REVERSE_CHARGE_HELP}
  Andere Formatwahl bei ausgestellten Originalen: invoice_format_locked.
  Historischer Korrektur-XML-Befehl bleibt invoice correction xml mit /correction/xrechnung.
  Nach unklarem Finalisierungs- oder Versandausgang dieselbe Rechnung zurücklesen,
  nicht blind wiederholen. Ein Download oder eine Provider-Annahme beweist keine Zustellung.`;

export const INVOICE_PDF_HELP = `${INVOICE_ZUGFERD_HELP}

Gewöhnliche PDF-Rechnung ohne XRechnung und ohne --pending-tax:
  invoice add [Pflichtfelder, siehe --help]
  invoice update <invoice-id> --expected-version <draft_version> [Entwurfsfelder]
  invoice show <invoice-id> --json
  invoice send <invoice-id> --invoice-format pdf --business-case domestic-standard
      --recipient-consent true --confirm-send --idempotency-key <eigene-versand-uuid>
  invoice pdf <invoice-id> --out ./rechnung.pdf
  add/update erfassen nur den Entwurf, keine automatische Ausstellung oder Mail.
  Beim finalize/send eines Entwurfs PDF ausdrücklich wählen. Ohne Formatwahl gilt das
  gespeicherte Format des Entwurfs (neue Entwürfe ZUGFeRD, ältere XRechnung).
  Zustimmung wird nie aus Adresse oder E-Mail abgeleitet. send stellt gewöhnliche Entwürfe
  atomar vor Versand aus und verschickt nur die archivierten Originalbytes. Ein Providerfehler
  lässt das Original ausgestellt. Danach zuerst invoice show --json, nicht blind erneut senden.
  Ausgestellte Originale ohne Formatflags senden. Andere Formatwahl: invoice_format_locked.
  invoice_format, pdf_business_case, pdf_recipient_consent sind lesbare Ausstellungsdaten,
  keine add/update-Felder. Finalisierte Originale behalten Format und Bytes.
  PDF braucht kein XRechnung-XML, keinen Leitweg und keine XRechnung-Validierung.
  --json erhält API-Felder und strukturierte Fehler unverändert.
  Alternativ vor dem gesonderten Versand PDF ausdrücklich finalisieren:
  invoice finalize <invoice-id> --invoice-format pdf
      --business-case domestic-standard --recipient-consent true
  --format xrechnung sendet nur format:xrechnung. --format und --invoice-format sind
  alternative Formatoptionen, nie gemeinsam. Die beiden Bestätigungen sind nur bei pdf
  zulässig und dort Pflicht. Kein globales --format, keine Quotes.
  Standardweg ohne --monthly-services: nur gewöhnliche inländische, abgeschlossene Leistungen in EUR mit 7 % oder 19 %.
  Der getrennte Monatsweg verlangt --monthly-services, EUR/19%/Soll/SKR04, eigene Belege
  und ausdrückliche Bestätigungen. Er unterstützt laufende Monatsleistungen und echte
  Vorauszahlungen. Mit --pending-tax gilt zusätzlich der ausdrückliche Kombinationsvertrag unten.
  Details: invoice service-event add --help.
  Aussteller und Käufer in DE; Geschäftsfall und Zustimmung des Empfängers ausdrücklich
  bestätigen. Anschrift oder Steuersatz allein belegen den Geschäftsfall nicht.
  Keine §§ 3c, 6a, 13b UStG, grenzüberschreitenden Umsätze, steuerfreien Fälle,
  Kleinunternehmer, allgemeine Anzahlungen außerhalb des Monatswegs, Gutschriften, B2G oder sonstigen Sonderfälle.
  Positive Summe bis einschließlich 250 EUR brutto: beide Nummern dürfen fehlen,
  PDF auch nach 2026 möglich. Käufer, Leistungsdatum und übrige Pflichtdaten bleiben nötig.
  Ab 250,01 EUR fehlt ohne Steuernummer oder USt-IdNr. eine Pflichtangabe:
  Im Normalweg bleibt missing_seller_tax_id. Der ausdrückliche Owner-Auftrag mit --force
  oder der belegte --pending-tax-Weg unten sind getrennte Wege für unvollständige Originale.
  Keine Platzhalter oder künstliches Aufteilen.
  Nichtleere Nummern müssen auch bei Kleinbeträgen das unterstützte Format erfüllen.
  Über 250 EUR: Leistungs- und Rechnungsdatum nur 01.01.2025 bis 31.12.2026,
  tatsächliche Ausstellung/Übermittlung spätestens 31.12.2026. Keine automatische
  Verlängerung 2027 aufgrund höchstens 800.000 EUR Vorjahresumsatz.
  Danach archivierte Downloads weiter möglich, neuer Standard-PDF-Versand gesperrt.
  Ein Download ist kein Übermittlungsnachweis. PDF archiviert kein unvollständiges XML;
  invoice xml liefert invoice_format_not_supported. PDF-Korrektur/Storno nicht unterstützt.
  Nach Finalisierung mit invoice show <invoice-id> --json zurücklesen.

${INVOICE_FORCE_HELP}

${PENDING_TAX_HELP}`;

export const TAX_SUPPLEMENT_DRAFT_HELP = `Bearbeitbarer Steuernummer-Ergänzungsentwurf, keine automatische Finalisierung oder Mail:
  invoice tax-supplement draft list <invoice-id>
  invoice tax-supplement draft add <invoice-id> --kind tax_number|vat_id --value <nummer>
      --reason <grund> --number-assignment-confirmed true|false --idempotency-key <uuid>
  invoice tax-supplement draft show|get <invoice-id> --draft-id <uuid>
  invoice tax-supplement draft update <invoice-id> --draft-id <uuid>
      --kind tax_number|vat_id --value <nummer> --reason <grund>
      --number-assignment-confirmed true|false --expected-version <version>
      --idempotency-key <uuid>
  invoice tax-supplement draft check <invoice-id> --draft-id <uuid>
  invoice tax-supplement draft preview <invoice-id> --draft-id <uuid> --out <datei>
  invoice tax-supplement draft finalize <invoice-id> --draft-id <uuid>
      --expected-version <version> --idempotency-key <uuid> --finalization-confirmed true
  invoice tax-supplement draft command <invoice-id> --idempotency-key <uuid>
  Danach separat invoice tax-supplement show|pdf|send mit --supplement-id
      aus finalized_supplement_id, niemals mit der Entwurfs-ID.
  list liefert das vollständige Array einschließlich finalisierter Entwürfe, leer als [].
  show liefert den aktuellen Entwurf samt Originalreferenz, Originalhash, voluntary,
      status:draft|finalized, version, updated_at und finalized_supplement_id.
  Vor Finalisierung sind issue_date, pdf_sha256 und finalized_supplement_id null.
  Nur kind, value, reason und number_assignment_confirmed sind bearbeitbar.
  update überträgt diese vier Felder vollständig, kein Teil-Update oder Original-PUT.
  --value bleibt unverändert: tax_number mit 2–3/3/4–5 Ziffern oder 13 Ziffern;
      vat_id mit DE plus neun Ziffern. Keine private Steuer-ID oder Platzhalter.
  --reason braucht 10..2000 Zeichen, nicht nur Leerraum. Keine amtliche Nummernprüfung.
  false bei --number-assignment-confirmed speichert einen unbestätigten Entwurf,
      erlaubt aber keine Finalisierung. true nur bei tatsächlicher Erteilung an denselben Aussteller.
  check ist schreibfrei: draft_id, version, can_finalize, blocking_issues:[{code}], voluntary.
      Fehlende oder unbekannte Prüffelder sind keine Freigabe. can_finalize:true ist eine
      momentane Prüfung, keine Reservierung und keine automatische Finalisierung.
  preview lädt das aktuelle, als Entwurf markierte PDF privat mit 0600. Kein archivierter
      Beleg, kein Versandnachweis und kein X-Content-SHA256-Archivhash erforderlich.
      Änderungen können eine frühere Vorschau überholen. Vor finalize aktuelle version lesen.
  --expected-version muss eine positive sichere Ganzzahl aus show/check sein.
      Bei tax_supplement_version_conflict aktuellen Entwurf mit show lesen, Änderungen
      vergleichen, erneut check/preview ausführen und erst nach neuer ausdrücklicher
      Entscheidung mit aktueller Version und neuem Schlüssel schreiben. Keine automatische Anpassung.
  finalize verlangt --finalization-confirmed true und prüft Version und Original-Eignung
      erneut. Es archiviert die Ergänzung unveränderlich, stellt issue_date erst am tatsächlichen
      Finalisierungstag fest und liefert status:finalized samt finalized_supplement_id und pdf_sha256.
      Keine weitere Bearbeitung, keine Rückdatierung, kein automatischer Versand.
  tax_supplement_draft_finalized: Entwurf zurücklesen, vorhandenen finalen Beleg nutzen.
      tax_supplement_draft_exists: draft list/show lesen, keine zweite Anlage.
      tax_supplement_exists: finale list/show lesen, keinen zweiten Beleg erzeugen.
  Jede Schreibentscheidung braucht eine ausdrücklich gewählte UUID. Identischer Payload
      mit demselben Schlüssel ist replay-sicher. Abweichungen: idempotency_conflict.
      Keine automatisch erzeugten/ersetzten Schlüssel, keine automatischen Retries.
  Bei verlorenem Response, Timeout oder invalid_response zuerst draft command mit dem
      verwendeten Schlüssel lesen. Antwort ist null oder {idempotency_key,operation:create|update|finalize,
      draft,supplement_id}. draft ist das unveränderliche damalige Ergebnis, nicht zwingend
      der aktuelle Entwurf. Danach draft show und bei finalize finale show exakt zurücklesen.
      null bedeutet nur: noch kein gespeichertes Ergebnis. Es beweist nicht, dass kein Auftrag
      läuft. Allenfalls denselben vollständigen Payload samt Version und Schlüssel bewusst
      wiederholen, niemals blind einen neuen Schlüssel oder eine neue Version verwenden.
  Schreiben nur Owner mit write und admin, Lesen mit read. CLI gibt vollständige API-Daten
      aus, führt Rücklesung/Prüfung aber nicht automatisch aus. Entwürfe erfüllen keine offene
      Ergänzungspflicht. tax_completion_status beruht nur auf finalen Belegen und deren Versand.
  Originalbytes, Snapshots, Nummernkreis, Journal, Leistung, Entgelt, Steuer, Zahlungen und
      Perioden bleiben unverändert. Bestehende PDF-Eignungsgrenzen und freiwillige Ergänzung
      bei Alternativnummer/Kleinbetrag gelten weiter. Keine Vorsteuerzusage oder UStVA-Korrektur.`;

export const TAX_SUPPLEMENT_HELP = `Separate Steuernummer-Ergänzung:
  Legacy add finalisiert und archiviert sofort unveränderlich, kein bearbeitbarer Entwurf.
  Für den getrennten Entwurf-Prüfung-Finalisierung-Ablauf draft verwenden.
  invoice tax-supplement list <invoice-id>
  invoice tax-supplement show|get <invoice-id> --supplement-id <uuid>
  invoice tax-supplement add <invoice-id> --kind tax_number|vat_id --value <nummer>
      --reason <grund> --number-assignment-confirmed true --idempotency-key <uuid>
  invoice tax-supplement pdf <invoice-id> --supplement-id <uuid> --out <datei>
  invoice tax-supplement send <invoice-id> --supplement-id <uuid>
      --idempotency-key <uuid> [--to <email>]
      [--cc <email>]... [--bcc <email>]...
  Original unverändert mit invoice pdf <invoice-id> --out <datei> herunterladen.
  Ergänzungs-PDF wird vor privater Speicherung gegen X-Content-SHA256 geprüft.
  Nur nachgewiesene, freigegebene PDF-Originale. XRechnung, hybride/strukturierte und
  unbekannte Originalformate sind nicht unterstützt; keine korrigierte XRechnung.
  Genau eine Ergänzung pro Original, nur eine fehlende tatsächlich erteilte Nummer
  desselben Ausstellers. Keine Ersetzung einer vorhandenen Angabe, keine Änderung
  von Originalbytes, Snapshots, Nummernkreis, Journal, Leistung, Entgelt, Steuer oder Zahlungen.
  Bei vorhandener Alternativnummer oder Kleinbetrag ist die Ergänzung freiwillig,
  nicht die Nachholung einer zuvor fehlenden Pflichtangabe. Entwürfe stattdessen bearbeiten.
  --value unverändert: tax_number mit 2–3/3/4–5 Ziffern oder 13 Ziffern;
  vat_id mit DE plus neun Ziffern. Keine private 11-stellige Steuer-ID oder Platzhalter.
  Keine Normalisierung, keine amtliche Gültigkeits- oder Zuordnungsprüfung.
  --number-assignment-confirmed true bestätigt ausdrücklich die tatsächliche Erteilung
  an denselben Rechnungsaussteller. --reason 10 bis 2000 Zeichen, nicht nur Leerraum.
  Schreiben und Versand nur Owner mit beiden Token-Scopes write und admin.
  read ist für Anmeldung und Rücklesung erforderlich. Keine automatische Mail bei add.
  Erst invoice tax-supplement list <invoice-id> --json lesen; nach add und send mit
  invoice tax-supplement show <invoice-id> --supplement-id <uuid> --json zurücklesen.
  Die CLI gibt die vollständige API-Antwort aus, führt diese GETs aber nicht automatisch aus.
  list liefert das vollständige Array, leer als []; diese Liste ist nicht paginiert.
  Bei verlorenem Response zuerst list/show lesen. Erstellungsschlüssel und Payload stabil
  wiederverwenden: identisch liefert vorhandenen Beleg, abweichend idempotency_conflict;
  zweiter Erstellungsschlüssel nach vorhandener Ergänzung liefert tax_supplement_exists.
  Versand nur ausdrücklich mit send, Original und Ergänzung als unveränderte PDF-Anhänge.
  Empfängerpolicy und gemeinsames Tageslimit gelten. Kein geänderter Original-Zahlungsstatus.
  Derselbe Versand-Schlüssel sendet nicht erneut. sending oder unknown blockieren auch
  neue Schlüssel; Timeout/Abbruch ist unklar, kein bedenkenlos wiederholbarer Fehler.
  Nach bestätigter Ablehnung ist ein bewusster neuer Versuch möglich. Nach smtp_accepted
  ist Neuversand gesperrt. Provider-Annahme ist nicht zugestellt. Zustände bleiben
  not_sent|sending|smtp_accepted|failed|unknown mit send_attempts unverändert sichtbar.
  Keine automatische Übermittlung, Rückdatierung, Vorsteuerzusage oder UStVA-Korrektur.
  Bei Pending-Originalen zusätzlich invoice show <invoice-id> --json lesen: Erstellung allein
  erfüllt die offene Aufgabe nicht. tax_completion_status und completion_due_date bleiben
  sichtbar bis kontrollierter Übermittlung; provider_accepted ist kein Zustellnachweis.
  Der historische Ergänzungswert smtp_accepted bleibt unverändert, kein Umbenennen im JSON.

${TAX_SUPPLEMENT_DRAFT_HELP}`;

// Frozen producers: closings/contract.md, invoices/refund-contract.md,
// assets/disposal-contract.md. No client accounting or authority inference.
const createClosing = { method: 'POST', path: '/v1/closings', fields: ['year', 'ends-on', 'reason', 'replaces-id', 'decisions'], required: ['year', 'reason'], integers: ['year'], contract: 'closing-create' };
const listClosings = { path: '/v1/closings', query: ['page', 'limit', 'year', 'archived'], contract: 'closing-list' };
const getClosing = { path: '/v1/closings/:id', contract: 'closing-read' };
const calculateClosing = { path: '', query: ['year'], required: ['year'], contract: 'closing-calculate' };
const taxSupplementFields = ['kind', 'value', 'reason', 'number-assignment-confirmed', 'idempotency-key'];
const taxSupplementRead = { tokenScopes: ['read'] };
const taxSupplementWrite = { role: 'owner', tokenScopes: ['write', 'admin'] };
const taxSupplementDraftParams = { draftId: 'draft-id' };
/** A frozen closing in a few lines; --json keeps the whole snapshot. */
export function closingText(d) {
  const open = d.snapshot?.blocking_issues ?? [];
  return [
    `Jahresabschluss ${d.year}, Version ${d.version} [${d.status}] ${d.id}`,
    `Festgehalten am ${String(d.created_at).slice(0, 10)}: ${d.reason}`,
    ...(open.length ? ['Noch offen in diesem Stand:', ...open.map((i) => `  - ${i.action ?? i.message ?? i.code}`)] : ['Keine offenen Punkte.']),
    `Nächster Schritt: openfibu closing year --year ${d.year}. Alle Angaben: openfibu closing show ${d.id} --json`,
  ].join('\n');
}
export const FINANCIAL_ROUTES = {
  'invoice tax-supplement draft list': { path: '/v1/invoices/:id/tax-supplements/drafts', contract: 'tax-supplement-draft-read', permissions: taxSupplementRead },
  'invoice tax-supplement draft add': { method: 'POST', path: '/v1/invoices/:id/tax-supplements/drafts', fields: taxSupplementFields, required: taxSupplementFields, booleans: ['number-assignment-confirmed'], contract: 'tax-supplement-draft-create', permissions: taxSupplementWrite },
  'invoice tax-supplement draft show': { path: '/v1/invoices/:id/tax-supplements/drafts/:draftId', params: taxSupplementDraftParams, contract: 'tax-supplement-draft-read', permissions: taxSupplementRead },
  'invoice tax-supplement draft update': { method: 'PUT', path: '/v1/invoices/:id/tax-supplements/drafts/:draftId', params: taxSupplementDraftParams, fields: [...taxSupplementFields, 'expected-version'], required: [...taxSupplementFields, 'expected-version'], booleans: ['number-assignment-confirmed'], integers: ['expected-version'], contract: 'tax-supplement-draft-update', permissions: taxSupplementWrite },
  'invoice tax-supplement draft check': { path: '/v1/invoices/:id/tax-supplements/drafts/:draftId/check', params: taxSupplementDraftParams, contract: 'tax-supplement-draft-read', permissions: taxSupplementRead },
  'invoice tax-supplement draft preview': { path: '/v1/invoices/:id/tax-supplements/drafts/:draftId/preview', params: taxSupplementDraftParams, download: true, verifySha256: false, contract: 'tax-supplement-draft-read', permissions: taxSupplementRead },
  'invoice tax-supplement draft finalize': { method: 'POST', path: '/v1/invoices/:id/tax-supplements/drafts/:draftId/finalize', params: taxSupplementDraftParams, fields: ['expected-version', 'idempotency-key', 'finalization-confirmed'], required: ['expected-version', 'idempotency-key', 'finalization-confirmed'], booleans: ['finalization-confirmed'], integers: ['expected-version'], contract: 'tax-supplement-draft-finalize', permissions: taxSupplementWrite },
  'invoice tax-supplement draft command': { path: '/v1/invoices/:id/tax-supplements/draft-commands/:key', params: { key: 'idempotency-key' }, contract: 'tax-supplement-draft-read', permissions: taxSupplementRead },
  'invoice tax-supplement list': { path: '/v1/invoices/:id/tax-supplements', contract: 'tax-supplement-read', permissions: { tokenScopes: ['read'] } },
  'invoice tax-supplement show': { path: '/v1/invoices/:id/tax-supplements/:supplementId', params: { supplementId: 'supplement-id' }, contract: 'tax-supplement-read', permissions: { tokenScopes: ['read'] } },
  'invoice tax-supplement add': { method: 'POST', path: '/v1/invoices/:id/tax-supplements', fields: ['kind', 'value', 'reason', 'number-assignment-confirmed', 'idempotency-key'], required: ['kind', 'value', 'reason', 'number-assignment-confirmed', 'idempotency-key'], booleans: ['number-assignment-confirmed'], contract: 'tax-supplement-create', permissions: { role: 'owner', tokenScopes: ['write', 'admin'] } },
  'invoice tax-supplement pdf': { path: '/v1/invoices/:id/tax-supplements/:supplementId/pdf', params: { supplementId: 'supplement-id' }, download: true, verifySha256: true, contract: 'tax-supplement-read', permissions: { tokenScopes: ['read'] } },
  'invoice tax-supplement send': { method: 'POST', path: '/v1/invoices/:id/tax-supplements/:supplementId/send', params: { supplementId: 'supplement-id' }, fields: ['idempotency-key', 'to', 'cc', 'bcc'], required: ['idempotency-key'], contract: 'tax-supplement-send', permissions: { role: 'owner', tokenScopes: ['write', 'admin'] } },
  'booking evidence list': { path: '/v1/bookings/:id/evidence', contract: 'booking-evidence-read' },
  'booking controls': { path: '/v1/bookings/controls', query: ['from', 'to'], contract: 'booking-controls' },
  'booking capture-policy': { path: '/v1/bookings/capture-policy' },
  'booking capture-policy add': { method: 'POST', path: '/v1/bookings/capture-policy', fields: ['general-capture-days', 'draft-post-days', 'cash-coa-ids', 'timezone', 'reason'], required: ['general-capture-days', 'draft-post-days', 'cash-coa-ids', 'timezone', 'reason'], integers: ['general-capture-days', 'draft-post-days'], contract: 'capture-policy' },
  'booking evidence add': { method: 'POST', path: '/v1/bookings/:id/evidence', fields: ['kind', 'document-id', 'reason', 'no-input-vat'], required: ['kind', 'document-id'], booleans: ['no-input-vat'], contract: 'booking-evidence' },
  closings: listClosings,
  'closing list': listClosings,
  'closing show': getClosing,
  'closing get': getClosing,
  'closing rm': { method: 'DELETE', path: '/v1/closings/:id' },
  'closing add': createClosing,
  'closing package': createClosing,
  'closing event add': { method: 'POST', path: '/v1/closings/:id/events', fields: ['type', 'document-id', 'reference', 'note'], required: ['type', 'document-id', 'reference', 'note'], contract: 'closing-event' },
  'closing original': { path: '/v1/closings/:id/documents/:documentId', params: { documentId: 'document-id' }, download: true, verifySha256: true, contract: 'closing-original' },
  closecalc: calculateClosing,
  'closing calculate': calculateClosing,
  'invoice correction add': { method: 'POST', path: '/v1/invoices/:id/correction', fields: ['issue-date', 'legal-ground', 'reason', 'document-id', 'vat-pending-account-id', 'idempotency-key'], required: ['issue-date', 'legal-ground', 'reason', 'document-id', 'vat-pending-account-id'], contract: 'correction' },
  'invoice refunds': { path: '/v1/invoices/:id/refunds', contract: 'refund-read' },
  'invoice refund add': { method: 'POST', path: '/v1/invoices/:id/refunds', fields: ['source-payment-id', 'kind', 'correction-id', 'amount', 'refunded-at', 'bank-account-id', 'document-id', 'reference', 'reason', 'idempotency-key', 'booking-id'], required: ['source-payment-id', 'kind', 'amount', 'refunded-at', 'bank-account-id', 'document-id', 'reference', 'reason', 'idempotency-key'], map: { amount: 'amount_eur' }, contract: 'refund' },
  'asset dispose': { method: 'POST', path: '/v1/assets/:id/disposal', fields: ['disposed-at', 'kind', 'reason', 'document-id', 'residual-coa-id', 'sale-invoice-id', 'sale-revenue-booking-id'], required: ['disposed-at', 'kind', 'reason', 'document-id', 'residual-coa-id'], contract: 'disposal' },
};

function text(value, name, max = 2000) {
  if (typeof value !== 'string' || !/\S/.test(value) || value.length > max) throw new UsageError(`--${name} erwartet nichtleeren Text mit höchstens ${max} Zeichen`);
  return value; // validation is not permission to trim or normalize evidence
}
function uuid(value, name) {
  if (typeof value !== 'string' || value.trim() !== value || !/^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/i.test(value)) throw new UsageError(`--${name} erwartet eine vollständige UUID, unverändert mit Bindestrichen`);
  return value;
}
function choice(value, name, choices) {
  if (!choices.includes(value)) throw new UsageError(`--${name} erwartet ${choices.join(' oder ')}; andere Fälle sind nicht unterstützt`);
}
function year(value) {
  const number = integerFlag(value, 'year');
  if (!/^\d{4}$/.test(value) || number < 1900 || number > 9998) throw new UsageError('--year erwartet ein Kalenderjahr von 1900 bis 9998');
  return number;
}
export function dateFlag(value, name) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) throw new UsageError(`--${name} erwartet einen tatsächlichen Tag als YYYY-MM-DD`);
  const date = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new UsageError(`--${name} enthält keinen gültigen Kalendertag`);
  return value;
}
export function positiveEuroFlag(value, name = 'amount', max = 32) {
  if (typeof value !== 'string' || value.length > max || value.trim() !== value) throw new UsageError(`--${name} erwartet einen positiven EUR-Dezimalstring`);
  let decimal = value;
  if (decimal.includes(',') && decimal.includes('.')) {
    if (!/^\+?\d{1,3}(?:\.\d{3})+,\d+$/.test(decimal)) throw new UsageError(`--${name} enthält ungültige Dezimal-/Tausendertrennzeichen`);
    decimal = decimal.replaceAll('.', '').replace(',', '.');
  } else decimal = decimal.replace(',', '.');
  if (!/^\+?(\d+(\.\d*)?|\.\d+)$/.test(decimal)) throw new UsageError(`--${name} erwartet einen positiven EUR-Dezimalstring, keine Exponentialschreibweise`);
  const [whole, fraction = ''] = decimal.replace(/^\+/, '').split('.');
  const factor = 10n ** BigInt(fraction.length);
  const scaled = (BigInt(whole || '0') * factor + BigInt(fraction || '0')) * 10000n;
  const minor = scaled / factor + (scaled % factor * 2n >= factor ? 1n : 0n);
  if (minor <= 0n || minor > BigInt(Number.MAX_SAFE_INTEGER)) throw new UsageError(`--${name} muss nach SCALE=4-Rundung positiv und sicher darstellbar sein`);
  return value; // never serialize a floating-point conversion
}
const decisionKinds = ['fiscal_basis', 'opening', 'carryforward', 'result', 'reserve', 'notes', 'tax_reconciliation', 'reconciliations'];
function decisions(value) {
  const items = value === undefined ? [] : jsonFlag(value, 'decisions');
  if (items.length > 8) throw new UsageError('--decisions erlaubt höchstens acht Entscheidungen');
  const kinds = new Set();
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).some((k) => !['kind', 'document_id', 'note', 'amount'].includes(k))) throw new UsageError('--decisions erwartet nur kind, document_id, note, amount');
    choice(item.kind, 'decisions.kind', decisionKinds);
    if (kinds.has(item.kind)) throw new UsageError('--decisions enthält eine doppelte Art');
    kinds.add(item.kind);
    uuid(item.document_id, 'decisions.document_id');
    text(item.note, 'decisions.note');
    if (Object.hasOwn(item, 'amount') && !Number.isSafeInteger(item.amount)) throw new UsageError('--decisions.amount erwartet sichere ganzzahlige SCALE=4 Minor Units, keine EUR-Strings');
  }
  return items;
}

const COMPLETION_LABELS = {
  not_required: 'Keine Pflicht-Ergänzung erforderlich',
  needs_supplement: 'Steuernummer-Ergänzung erforderlich',
  needs_transmission: 'Ergänzung erstellt, Übermittlung ausstehend',
  transmission_unknown: 'Ergänzungsübermittlung unklar, nicht erneut senden',
  provider_accepted: 'Ergänzung vom Provider angenommen, kein Zustellnachweis',
};
const DELIVERY_LABELS = {
  not_sent: 'Nicht gesendet', sending: 'Versand läuft, nicht erneut senden',
  provider_accepted: 'Vom Provider angenommen, kein Zustellnachweis',
  failed: 'Bestätigt fehlgeschlagen', unknown: 'Versandausgang unklar, nicht erneut senden',
};
export function invoiceDeliveryLabel(status) {
  return Object.hasOwn(DELIVERY_LABELS, status) ? DELIVERY_LABELS[status] : 'Status unbekannt, mit invoice show --json zurücklesen';
}
function monthlyBalance(value) {
  if (!(typeof value === 'number' && Number.isSafeInteger(value)) && !(typeof value === 'string' && /^-?\d+$/.test(value))) return 'Betrag unbekannt, mit invoice show --json zurücklesen';
  const units = BigInt(value), absolute = units < 0n ? -units : units;
  const fraction = String(absolute % 10000n).padStart(4, '0').replace(/0{1,2}$/, '');
  return `${units < 0n ? '-' : ''}${absolute / 10000n}.${fraction} €`;
}
export function invoiceTracking(inv) {
  const fields = {};
  if (inv.monthly_service === true) {
    fields['Noch angefordert, nicht realisiert'] = monthlyBalance(inv.payment_request_remaining);
    fields['Realisierte Hauptbuchforderung offen'] = monthlyBalance(inv.recognized_receivable_remaining);
    fields['Rückzahlung offen'] = monthlyBalance(inv.refund_due);
  }
  if (inv.pending_tax || inv.tax_completion_status !== undefined) fields['Ergänzung'] = Object.hasOwn(COMPLETION_LABELS, inv.tax_completion_status) ? COMPLETION_LABELS[inv.tax_completion_status] : 'Status unbekannt, mit invoice show --json zurücklesen';
  if (inv.pending_tax?.service_scope === 'monthly_services') {
    fields['Ursprüngliche Kontrolle'] = inv.pending_tax.completion_due_date ?? 'Frist unbekannt';
    fields['Konservative Vollständigkeitskontrolle'] = inv.tax_completion_due_date ?? 'Frist unbekannt, mit invoice show --json zurücklesen';
    if (Array.isArray(inv.tax_completion_deadlines) && inv.tax_completion_deadlines.length) {
      for (const [index, deadline] of inv.tax_completion_deadlines.entries()) {
        const kind = deadline?.kind === 'service' ? 'Leistungsfrist' : deadline?.kind === 'advance' ? 'Vorauszahlungsfrist' : 'Fristart unbekannt';
        const status = deadline?.confirmed === true ? 'bestätigt' : deadline?.confirmed === false ? 'vorläufig, Abschluss nicht bestätigt' : 'Bestätigung unbekannt';
        fields[`${kind} ${index + 1} [${deadline?.item_id ?? 'Position unbekannt'}]`] = `${deadline?.basis_date ?? 'Basis unbekannt'} → ${deadline?.control_date ?? 'Kontrolle unbekannt'}, ${status}`;
      }
    } else fields['Einzelfristen'] = 'Fristen unbekannt, mit invoice show --json zurücklesen';
    fields['Fristhinweis'] = 'Konservative Kontrolle, kein exaktes gesetzliches Fristende. Laufende Leistungsfrist vorläufig. Nach Erteilung unverzüglich ergänzen und separat übermitteln.';
    fields['PDF-Neuübermittlungsgrenze'] = '31.12.2026. Danach offene Ergänzung weiter klären; Provider-Annahme ist kein Zustellnachweis.';
  } else if (inv.pending_tax) fields['Ergänzungsfrist'] = inv.pending_tax.completion_due_date ?? 'Frist unbekannt, mit invoice show --json zurücklesen';
  if (inv.pending_tax || inv.delivery_status !== undefined) fields['Originalversand'] = invoiceDeliveryLabel(inv.delivery_status);
  return fields;
}
export function invoiceSendBody(args) {
  const body = invoiceFinalizeBody(Object.fromEntries(['format', 'invoice-format', 'business-case', 'recipient-consent', 'force'].filter((name) => args[name] !== undefined).map((name) => [name, args[name]]))) ?? {};
  if (body.format === 'zugferd' && args['pending-tax'] !== undefined) throw new UsageError('ZUGFeRD unterstützt --pending-tax nicht; bestehende Originale ohne Formatwechsel senden');
  const controlled = ['pending-tax', 'idempotency-key', 'confirm-send'].some((name) => args[name] !== undefined);
  if (controlled) {
    if (args['pending-tax'] !== undefined && args['pending-tax'] !== true) throw new UsageError('--pending-tax muss ausdrücklich gewählt werden');
    if (args['confirm-send'] !== true) throw new UsageError('Kontrollierter Originalversand verlangt --confirm-send');
    uuid(args.id ?? args._positional?.[0], 'id');
    const key = uuid(args['idempotency-key'], 'idempotency-key');
    body.idempotency_key = key;
    if (args.to !== undefined && (typeof args.to !== 'string' || args.to.trim() !== args.to || args.to.length > 254 || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(args.to))) throw new UsageError('--to erwartet genau eine unveränderte E-Mail-Adresse ohne Leerraum');
  }
  if (args.to !== undefined) body.to = args.to;
  for (const name of ['cc', 'bcc']) {
    if (args[name] === undefined) continue;
    body[name] = copyList(args[name], name);
  }
  assertCopyLimit(body);
  return body;
}

/** Stornoversand: immer eigener ausdrücklicher Auftrag mit eigener UUID. */
export function invoiceCorrectionSendBody(args) {
  if (args['confirm-send'] !== true) throw new UsageError('Stornoversand verlangt --confirm-send');
  uuid(args.id ?? args._positional?.[0], 'id');
  const body = { idempotency_key: uuid(args['idempotency-key'], 'idempotency-key') };
  if (args.to !== undefined) {
    if (typeof args.to !== 'string' || args.to.trim() !== args.to || args.to.length > 254 || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(args.to)) throw new UsageError('--to erwartet genau eine unveränderte E-Mail-Adresse ohne Leerraum');
    body.to = args.to;
  }
  for (const name of ['cc', 'bcc']) {
    if (args[name] === undefined) continue;
    body[name] = copyList(args[name], name);
  }
  assertCopyLimit(body);
  return body;
}

function assertCopyLimit(body) {
  if ((body.cc?.length ?? 0) + (body.bcc?.length ?? 0) > 10)
    throw new UsageError('--cc und --bcc erlauben zusammen höchstens 10 Adressen');
}

/** Wiederholbare Kopie-Flags: dieselbe Adresssyntax wie die API-Empfängerpolicy. */
function copyList(raw, name) {
  const values = Array.isArray(raw) ? raw : [raw];
  if (values.length > 10) throw new UsageError(`--${name} erlaubt höchstens 10 Adressen`);
  const email = /^(?=.{1,254}$)[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;
  for (const value of values) {
    if (typeof value !== 'string' || value.trim() !== value || !email.test(value)) throw new UsageError(`--${name} erwartet je Flag eine unveränderte E-Mail-Adresse ohne Leerraum`);
  }
  return values;
}

export const PENDING_TAX_PERIOD_FLAGS = ['service-period-start', 'service-period-end', 'confirm-completed-single-period'];
export const PENDING_TAX_APPLICATION_FLAGS = ['application-date', 'tax-office', 'application-reference', 'confirm-application', 'confirm-incomplete', 'idempotency-key'];
export const PENDING_TAX_FLAGS = [...PENDING_TAX_APPLICATION_FLAGS, ...PENDING_TAX_PERIOD_FLAGS];

function pendingTaxBody(args) {
  if (args['pending-tax'] === undefined && !PENDING_TAX_FLAGS.some((name) => args[name] !== undefined)) return undefined;
  if (args['pending-tax'] !== true) throw new UsageError('Antragsdaten verlangen den ausdrücklich gewählten Sonderweg --pending-tax');
  const monthly = args['monthly-services'] !== undefined;
  if (monthly) for (const name of PENDING_TAX_PERIOD_FLAGS) {
    if (args[name] !== undefined) throw new UsageError(`--${name} ist mit --monthly-services und --pending-tax nicht zulässig; nur completed_items bestätigt einzelne Abschlüsse`);
  }
  uuid(args.id ?? args._positional?.[0], 'id');
  for (const name of ['confirm-application', 'confirm-incomplete', ...(monthly ? [] : ['confirm-completed-single-period'])]) {
    if (args[name] !== true) throw new UsageError(`--${name} muss ausdrücklich bestätigt werden`);
  }
  for (const name of ['application-date', ...(monthly ? [] : ['service-period-start', 'service-period-end'])]) dateFlag(args[name], name);
  for (const [name, max] of [['tax-office', 200], ['application-reference', 500]]) {
    text(args[name], name, max);
    if (args[name].length < 3) throw new UsageError(`--${name} erwartet mindestens 3 und höchstens ${max} Zeichen`);
  }
  const start = args['service-period-start'], end = args['service-period-end'];
  if (!monthly && (start > end || start.slice(0, 7) !== end.slice(0, 7))) throw new UsageError('--service-period-start und --service-period-end müssen aufsteigend in demselben Kalendermonat liegen');
  const key = uuid(args['idempotency-key'], 'idempotency-key');
  // Actual Berlin issue date, deadline, completion and invoice suitability are
  // authoritative server checks, never inferred from the workstation clock.
  return {
    application_date: args['application-date'], tax_office: args['tax-office'], application_reference: args['application-reference'],
    application_confirmed: true, incomplete_invoice_confirmed: true,
    ...(monthly ? { service_scope: 'monthly_services' } : { service_period_start: start, service_period_end: end, completed_single_period_confirmed: true }),
    idempotency_key: key,
  };
}

export function invoiceFinalizeBody(args) {
  if (args.force !== undefined && typeof args.force !== 'boolean') throw new UsageError('--force erwartet ein boolesches Flag, keine Nachweisdaten');
  if (args.force === true && ['pending-tax', 'monthly-services', ...PENDING_TAX_FLAGS].some((name) => args[name] !== undefined)) throw new UsageError('--force bei finalize nicht mit --pending-tax, dessen Antrags-/Zeitraumflags oder --monthly-services kombinieren');
  const force = args.force === true ? { force: true } : {};
  if (args.format !== undefined && args['invoice-format'] !== undefined) throw new UsageError('--format und --invoice-format sind Alternativen, nicht gemeinsam zulässig');
  const format = args.format ?? args['invoice-format'];
  if (format !== undefined) choice(format, 'format', ['xrechnung', 'pdf', 'zugferd']);
  if (format === 'zugferd' && ['pending-tax', 'monthly-services', ...PENDING_TAX_FLAGS].some((name) => args[name] !== undefined)) throw new UsageError('ZUGFeRD unterstützt weder --pending-tax und dessen Antrags-/Zeitraumflags noch --monthly-services');
  const pending = pendingTaxBody(args);
  if (pending && format !== 'pdf') throw new UsageError('--pending-tax verlangt ausdrücklich --format pdf');
  if (args['business-case'] === 'eu-reverse-charge') {
    if (format === 'xrechnung') throw new UsageError('--business-case eu-reverse-charge ist nur mit --format pdf oder zugferd zulässig');
    if (args['recipient-consent'] !== undefined) throw new UsageError('--recipient-consent gehört zum inländischen PDF-Weg; bei eu-reverse-charge weglassen');
    if (args.force === true || pending || args['monthly-services'] !== undefined) throw new UsageError('eu-reverse-charge nicht mit --force, --pending-tax oder --monthly-services kombinieren');
    return { ...(format ? { format } : {}), business_case: 'eu-reverse-charge' };
  }
  if (format !== 'pdf') {
    if (args['business-case'] !== undefined || args['recipient-consent'] !== undefined) throw new UsageError('--business-case domestic-standard und --recipient-consent sind nur mit --invoice-format pdf zulässig; für ZUGFeRD gibt es nur --business-case eu-reverse-charge');
    return format === undefined ? (args.force === true ? force : undefined) : { format, ...force };
  }
  choice(args['business-case'], 'business-case', ['domestic-standard', 'eu-reverse-charge']);
  if (booleanFlag(args['recipient-consent'], 'recipient-consent') !== true) throw new UsageError('PDF verlangt die ausdrückliche Zustimmung mit --recipient-consent true');
  return { format, business_case: args['business-case'], recipient_consent: true, ...force, ...(pending ? { pending_tax: pending } : {}) };
}

export function validateFinancial(spec, args, body) {
  if (!spec.contract) return;
  if (spec.path.includes(':id')) uuid(args.id ?? args._positional[0], 'id');
  for (const name of ['document-id', 'replaces-id', 'source-payment-id', 'correction-id', 'bank-account-id', 'vat-pending-account-id', 'idempotency-key', 'booking-id', 'residual-coa-id', 'sale-invoice-id', 'sale-revenue-booking-id']) if (args[name] !== undefined) uuid(args[name], name);
  if (args.year !== undefined) year(args.year);
  for (const name of ['reason', 'note']) if (args[name] !== undefined) text(args[name], name, ['capture-policy', 'booking-evidence'].includes(spec.contract) ? 4000 : 2000);
  if (spec.contract.startsWith('tax-supplement-')) {
    if (spec.params?.supplementId) uuid(args['supplement-id'], 'supplement-id');
    if (spec.params?.draftId) uuid(args['draft-id'], 'draft-id');
    if (['tax-supplement-create', 'tax-supplement-draft-create', 'tax-supplement-draft-update'].includes(spec.contract)) {
      choice(args.kind, 'kind', ['tax_number', 'vat_id']);
      const value = args.value;
      const syntax = args.kind === 'tax_number' ? /^(?:[0-9]{2,3}\/[0-9]{3}\/[0-9]{4,5}|[0-9]{13})$/ : /^DE[0-9]{9}$/;
      if (typeof value !== 'string' || value.trim() !== value || !syntax.test(value)) throw new UsageError('--value erwartet eine unveränderte Steuernummer mit 2–3/3/4–5 Ziffern oder 13 Ziffern, bei vat_id DE plus neun Ziffern. Keine private Steuer-ID oder Platzhalter; keine amtliche Gültigkeits- oder Zuordnungsprüfung.');
      if (args.reason.length < 10) throw new UsageError('--reason erwartet mindestens 10 und höchstens 2000 Zeichen, nicht nur Leerraum');
      if (spec.contract === 'tax-supplement-create' && body.number_assignment_confirmed !== true) throw new UsageError('--number-assignment-confirmed true muss die tatsächliche Erteilung an denselben Rechnungsaussteller bestätigen');
    }
    if (['tax-supplement-draft-update', 'tax-supplement-draft-finalize'].includes(spec.contract) && (!Number.isSafeInteger(body.expected_version) || body.expected_version < 1)) throw new UsageError('--expected-version erwartet eine positive sichere Ganzzahl aus dem aktuellen Entwurf');
    if (spec.contract === 'tax-supplement-draft-finalize' && body.finalization_confirmed !== true) throw new UsageError('--finalization-confirmed true muss die unveränderliche Finalisierung ausdrücklich bestätigen');
    if (spec.contract === 'tax-supplement-send' && args.to !== undefined && (typeof args.to !== 'string' || args.to.trim() !== args.to || args.to.length > 254 || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(args.to))) throw new UsageError('--to erwartet genau eine unveränderte E-Mail-Adresse ohne Leerraum');
    if (spec.contract === 'tax-supplement-send') {
      for (const name of ['cc', 'bcc']) {
        if (args[name] !== undefined) body[name] = copyList(args[name], name);
      }
      assertCopyLimit(body);
    }
  }
  if (spec.contract === 'booking-controls') {
    for (const name of ['from', 'to']) if (args[name] !== undefined) dateFlag(args[name], name);
    if (args.from && args.to && args.from > args.to) throw new UsageError('--from darf nicht nach --to liegen');
  }
  if (spec.contract === 'capture-policy') {
    if (body.general_capture_days < 0 || body.general_capture_days > 366 || body.draft_post_days < 1 || body.draft_post_days > 366) throw new UsageError('Erfassungsfrist erwartet 0..366 Tage; Festschreibungsfrist 1..366 Tage');
    body.cash_coa_ids = jsonFlag(args['cash-coa-ids'], 'cash-coa-ids');
    if (body.cash_coa_ids.length > 100 || new Set(body.cash_coa_ids).size !== body.cash_coa_ids.length) throw new UsageError('--cash-coa-ids erwartet höchstens 100 eindeutige UUIDs');
    for (const id of body.cash_coa_ids) uuid(id, 'cash-coa-ids');
    text(args.timezone, 'timezone', 100);
    try { new Intl.DateTimeFormat('en', { timeZone: args.timezone }); } catch { throw new UsageError('--timezone erwartet eine IANA-Zeitzone'); }
    if (args.reason.length < 10) throw new UsageError('--reason erwartet mindestens 10 Zeichen');
  }
  if (spec.contract === 'booking-evidence') {
    choice(args.kind, 'kind', ['original', 'internal_exception', 'capture_review']);
    if (args.kind !== 'original') text(args.reason, 'reason', 4000);
    if (args.kind === 'internal_exception' && body.no_input_vat !== true) throw new UsageError('Interne Ausnahme verlangt --no-input-vat true und ein geprüftes Original');
  }
  if (args.reference !== undefined) text(args.reference, 'reference', spec.contract === 'closing-event' ? 200 : 256);
  if (spec.contract === 'closing-create') {
    body.decisions = decisions(args.decisions);
    if (args['ends-on'] !== undefined) dateFlag(args['ends-on'], 'ends-on');
  }
  if (spec.contract === 'closing-event') choice(args.type, 'type', ['approved_preparation', 'rejected']);
  if (spec.contract === 'closing-original') uuid(args['document-id'], 'document-id');
  if (spec.contract === 'correction') {
    dateFlag(args['issue-date'], 'issue-date');
    choice(args['legal-ground'], 'legal-ground', ['agreed_repayment']);
  }
  if (spec.contract === 'refund') {
    dateFlag(args['refunded-at'], 'refunded-at');
    positiveEuroFlag(args.amount);
    choice(args.kind, 'kind', ['consideration', 'overpayment']);
    if (args.kind === 'consideration') uuid(args['correction-id'], 'correction-id');
    else if (args['correction-id'] !== undefined) throw new UsageError('Überzahlungsrückzahlung darf keine --correction-id enthalten');
  }
  if (spec.contract === 'disposal') {
    dateFlag(args['disposed-at'], 'disposed-at');
    choice(args.kind, 'kind', ['scrapping', 'invoiced-sale']);
    if (args.kind === 'invoiced-sale') {
      uuid(args['sale-invoice-id'], 'sale-invoice-id');
      uuid(args['sale-revenue-booking-id'], 'sale-revenue-booking-id');
    } else if (args['sale-invoice-id'] !== undefined || args['sale-revenue-booking-id'] !== undefined) throw new UsageError('Verschrottung darf keine Verkaufsrechnung oder Erlösbuchung enthalten');
  }
}

export async function runCloseCalculators(args) {
  const y = year(args.year);
  const { url, key } = connect(args.instance);
  // There is no preview endpoint in the frozen closing contract. These are actual
  // separate reads, NOT the transactionally captured /closings package snapshot.
  const queries = [
    ['opening_trial_balance', 'trial-balance', { 'as-of': `${y - 1}-12-31` }],
    ['trial_balance', 'trial-balance', { 'as-of': `${y}-12-31` }],
    ['balance_sheet', 'balance-sheet', { 'as-of': `${y}-12-31` }],
    ['income_statement', 'income-statement', { from: `${y}-01-01`, to: `${y}-12-31` }],
    ['reserve', 'statutory-reserve', { year: String(y) }],
    ['asset_register', 'asset-register', { year: String(y) }],
  ];
  const reports = {};
  for (const [name, endpoint, query] of queries) reports[name] = await request(url, { path: `/v1/reports/${endpoint}`, query, token: key });
  process.stdout.write(`${JSON.stringify({ artifact_type: 'annual-close-calculator-collection', year: y, atomic_snapshot: false, completed_hgb: false, submission_ready: false, reports }, null, 2)}\n`);
}
