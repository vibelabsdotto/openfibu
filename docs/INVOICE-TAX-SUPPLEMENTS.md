# Steuernummer auf Rechnungen ergänzen

## Fachlicher Umfang

Ein separates Ergänzungsdokument ergänzt genau eine fehlende, tatsächlich erteilte Steuernummer oder deutsche USt-IdNr. desselben Rechnungsausstellers. Es verändert weder Originalbytes und Snapshots noch Leistung, Entgelt, Steuer, Forderung, Zahlungen oder Steuerperioden. Eine bereits vorhandene Angabe wird nicht ersetzt. Wenn die andere zulässige Nummer bereits vorhanden ist oder § 33 UStDV greift, ist die Ergänzung freiwillig. Sie darf dann nicht als vorher fehlende Pflichtangabe bezeichnet werden.

Normale neue Rechnungen über 250 EUR brutto benötigen weiterhin mindestens eine Nummer. Bewusst unvollständige Neuausstellung, Platzhalter wie „beantragt“ und private Steuer-ID werden nicht unterstützt. Entwürfe bleiben bearbeitbar. Keine künstliche Aufteilung größerer Leistungen.

Der neue einfache PDF-Weg ist ausdrücklich zu wählen und nur für gewöhnliche inländische, abgeschlossene Leistungen in EUR mit 7 % oder 19 % Umsatzsteuer vorgesehen. Aussteller und Käufer müssen in DE liegen. Der Aussteller bestätigt den Geschäftsfall und die Zustimmung des Empfängers zum PDF-Format. Ausgeschlossen sind insbesondere §§ 3c, 6a und 13b UStG, grenzüberschreitende Umsätze, steuerfreie/Kleinunternehmerfälle, Anzahlungen, Gutschriften, B2G und sonstige Sonderfälle. Ein Steuersatz oder eine Anschrift allein belegt den Geschäftsfall nicht.

Bis einschließlich 250 EUR brutto ist die Steuernummer nach § 33 UStDV nicht erforderlich. Für den unterstützten Kleinbetragsfall bleibt PDF auch nach 2026 möglich. Die Anwendung verlangt weiterhin ihre sonstigen Rechnungsdaten, darunter Käufer und Leistungsdatum.

Über 250 EUR wird PDF in dieser ersten Version nur für Leistungen und Rechnungsdaten ab 01.01.2025 bis 31.12.2026 und tatsächliche Ausstellung/Übermittlung spätestens 31.12.2026 unterstützt. Die gesetzliche Verlängerung 2027 bei höchstens 800.000 EUR Vorjahresumsatz wird nicht automatisch angenommen. Nach Fristablauf bleiben archivierte Downloads möglich, neuer Versand dieses Standard-PDF-Wegs wird abgewiesen. Ein Download ist kein Übermittlungsnachweis.

Strukturierte oder hybride Originale, unbekanntes Originalformat und Rechnungen ohne nachgewiesene PDF-Geschäftsfallfreigabe werden durch den Ergänzungsweg nicht unterstützt. Eine einfache PDF-Ergänzung wird nicht als korrigierte XRechnung ausgegeben. Bestehende XRechnung-Finalisierung bleibt der Standard.

## Verbindlicher API-Vertrag

### Explizite PDF-Finalisierung

`POST /v1/invoices/:id/finalize` erhält optional `{format:'xrechnung'|'pdf', business_case:'domestic-standard', recipient_consent:true}`. Ohne Body oder mit `format:'xrechnung'` bleibt der bisherige Ablauf. Nur `format:'pdf'` akzeptiert und verlangt beide zusätzlichen Felder. Quotes können den neuen PDF-Rechnungsweg nicht benutzen. Unbekannte Felder werden abgewiesen.

Rechnung speichert unveränderlich `invoice_format:'xrechnung'|'pdf'`, `pdf_business_case:null|'domestic-standard'` und `pdf_recipient_consent:boolean`. Bisherige Datensätze bleiben XRechnung. Bei PDF sind `finalized_xml` und `xml_sha256` null. PDF und Hash bleiben verpflichtend. XRechnung-Download einer finalisierten PDF liefert `invoice_format_not_supported`. PDF-Versand hängt ausschließlich archiviertes PDF an. Zahlungs- und unveränderte Buchhaltungswege akzeptieren gültige PDF-Originale; nicht implementierte wirtschaftliche PDF-Korrektur/Stornowege werden ausdrücklich abgewiesen, nicht teilweise ausgeführt.

Die PDF-Finalisierung bestätigt und auditiert den gewöhnlichen Inlandsfall. Positive Rechnungssumme höchstens 250 EUR brutto erlaubt fehlende beide Nummern. Bei 250,01 EUR oder höher bleibt `missing_seller_tax_id`. Nichtleere Nummern müssen die unterstützte Form besitzen, auch bei Kleinbeträgen. Keine stillen Platzhalter.

### Separater Ergänzungsbeleg

- `GET /v1/invoices/:id/tax-supplements` → Array von Ergänzungen, leer bei keiner Ergänzung. Mandantenfremdes Original ist 404.
- `POST /v1/invoices/:id/tax-supplements` → 201, Body `{kind:'tax_number'|'vat_id', value:string, reason:string, number_assignment_confirmed:true, idempotency_key:UUID}`. Nur Owner, Token zusätzlich `write` und `admin`. `read` für Rücklesung. Genau eine Ergänzung pro Original in dieser schmalen Version. Zielangabe muss im Original fehlen; bei schon vorhandener Alternativnummer ist die Ergänzung freiwillig. Grund mindestens 10 und höchstens 2000 Zeichen, nicht nur Leerraum. Datum, Akteur, Originalreferenz und Hashes bestimmt ausschließlich der Server.
- `GET /v1/invoices/:id/tax-supplements/:supplementId` → einzelne Ergänzung.
- `GET /v1/invoices/:id/tax-supplements/:supplementId/pdf` → archiviertes PDF mit `X-Content-SHA256` und `Content-Disposition`. Hash vor Ausgabe prüfen.
- `POST /v1/invoices/:id/tax-supplements/:supplementId/send` → 201, Body `{idempotency_key:UUID,to?:string}`. Gleiche Rechte wie Erstellung. Expliziter Versand, keine automatische Mail bei Erstellung. Original und Ergänzung als unveränderte PDF-Anhänge. Bestehende Empfängerpolicy und gemeinsames Tageslimit beachten. Original-Zahlungsstatus unverändert lassen.

Ergänzungsantwort enthält mindestens `{id, invoice_id, original_number, original_issue_date, original_pdf_sha256, kind, value, reason, issue_date, created_by, created_at, pdf_sha256, voluntary, delivery_status, send_attempts}`. `delivery_status` ist `not_sent|sending|smtp_accepted|failed|unknown`, niemals „zugestellt“. Der historische Wert `smtp_accepted` bleibt für bestehende Daten und Clients erhalten und bezeichnet auch die bestätigte Annahme durch Unosend. `send_attempts` enthält `{idempotency_key,to,started_at,status,finished_at}` mit denselben Versandzuständen. Keine rohen Providerfehler, Zugangsdaten oder unbeschränkten Snapshots in Dokument/Antwort/Logs.

Identischer Erstellungsschlüssel und identischer Payload liefern das bereits archivierte Dokument zurück. Derselbe Schlüssel mit anderem Payload liefert `idempotency_conflict`; zweiter Schlüssel nach bestehender Ergänzung `tax_supplement_exists`. Ein verlorener Response erzeugt so keine zweite Ergänzung.

Versandversuch vor dem Unosend-HTTPS-Aufruf dauerhaft speichern. Gleiches Versand-Idempotenzkennzeichen sendet nicht erneut und liefert den bekannten Versuch zurück. Ein laufender oder unklarer Versuch blockiert weitere Versandversuche, auch mit neuem Schlüssel. Nach bestätigter Ablehnung ist ein bewusster neuer Versuch möglich. Provider-Annahme beweist keinen Zugang. Timeout/Prozessabbruch darf nicht als fehlgeschlagener, bedenkenlos wiederholbarer Versand erscheinen. Neuversand nach bereits bestätigter Provider-Annahme wird in der ersten Version abgewiesen. Öffnungs- und Klicktracking bleiben deaktiviert; beide archivierten PDF-Originale werden als Base64-Anhänge übertragen.

## Datenintegrität und Betrieb

Additive Migration, mandantengebundene Fremdschlüssel und Unveränderlichkeitsguards schützen Ergänzung und append-only Versandereignisse. Original, Nummernkreis und Journal werden bei Ergänzung nicht geschrieben. Audit-Erstellung teilt dieselbe Transaktion; Auditfehler rollen die Erstellung vollständig zurück. Fachbackup und Z3 enthalten Ergänzung, Originalbytes und Ereignisse. Wiederherstellung muss ohne Änderung bestehender Sicherheitsguards funktionieren.

Technische Formatprüfung unterstützt Steuernummern mit Schrägstrichen im Muster 2–3/3/4–5 Ziffern oder 13 Ziffern sowie deutsche USt-IdNr. `DE` plus neun Ziffern. Werte werden nicht still normalisiert. Dies ist keine amtliche Gültigkeits- oder Zuordnungsprüfung. Die ausdrückliche Bestätigung der tatsächlichen Erteilung und Identität des Ausstellers bleibt notwendig.

## Fachliche Quellen und Grenzen

Geprüft am 08.09.2026. Detaillierte amtliche Belege und wortgetreu geprüfte Zitate stehen im lokalen Rechtsbericht `.hermes/reports/report-invoice-tax-supplement-legal-2026-09-08.md`.

- [§ 31 Abs. 5 UStDV](https://www.gesetze-im-internet.de/ustdv_1980/__31.html): separates, spezifisch und eindeutig auf das Original bezogenes Berichtigungsdokument; Form nach § 14 UStG.
- [§ 14 UStG](https://www.gesetze-im-internet.de/ustg_1980/__14.html): Steuernummer oder USt-IdNr., grundsätzlich sechs Monate für gewöhnliche steuerpflichtige B2B-Leistungen, Form und Unversehrtheit.
- [§ 33 UStDV](https://www.gesetze-im-internet.de/ustdv_1980/__33.html): Grenze 250 EUR Gesamtbetrag, Ausnahmen §§ 3c, 6a, 13b; sonstige Rechnung dauerhaft möglich.
- [§ 27 Abs. 38 UStG](https://www.gesetze-im-internet.de/ustg_1980/__27.html): Übergangsfristen und Empfängerzustimmung.
- [BMF-FAQ, Stand März 2026](https://www.bundesfinanzministerium.de/Content/DE/FAQ/e-rechnung.html) und [BMF-Schreiben vom 15.10.2025](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/Umsatzsteuer-Anwendungserlass/2025-10-15-einfuehrung-obligatorische-e-rechnung.pdf?__blob=publicationFile&v=5): Formbindung der Berichtigung und strukturierte Pflichtangaben.
- [§ 15 UStG](https://www.gesetze-im-internet.de/ustg_1980/__15.html), [§ 35 UStDV](https://www.gesetze-im-internet.de/ustdv_1980/__35.html) und [BMF-Schreiben vom 18.09.2020](https://lstn.niedersachsen.de/download/214738/BMF-Schreiben_vom_18._September_2020.pdf): Vorsteuer und mögliche Rückwirkung der Berichtigung. Keine Garantie des Vorsteuerabzugs, keine Rückdatierung. Ordnungsgemäße Kleinbetragsrechnungen sind wegen fehlender Nummer nicht pauschal vom Vorsteuerabzug ausgeschlossen.

Fehlende Nummer verlängert nicht automatisch die Rechnungsausstellungsfrist und verschiebt nicht automatisch die Umsatzsteuerpflicht. Ergänzung bedeutet keine automatische Berichtigung einer Voranmeldung. Nicht unterstützte Wege sind Produktgrenzen, keine pauschalen gesetzlichen Verbote. Keine Produktionsmigration, kein Deployment und keine echten Kundenmails ohne gesonderten Auftrag.
