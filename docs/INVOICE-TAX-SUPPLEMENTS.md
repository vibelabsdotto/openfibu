# Steuernummer auf Rechnungen ergänzen

## Fachlicher Umfang

Ein separates Ergänzungsdokument ergänzt genau eine fehlende, tatsächlich erteilte Steuernummer oder deutsche USt-IdNr. desselben Rechnungsausstellers. Es verändert weder Originalbytes und Snapshots noch Leistung, Entgelt, Steuer, Forderung, Zahlungen oder Steuerperioden. Eine bereits vorhandene Angabe wird nicht ersetzt. Wenn die andere zulässige Nummer bereits vorhanden ist oder § 33 UStDV greift, ist die Ergänzung freiwillig. Sie darf dann nicht als vorher fehlende Pflichtangabe bezeichnet werden.

Normale neue Rechnungen über 250 EUR brutto benötigen weiterhin mindestens eine Nummer. Für tatsächlich beantragte, noch nicht erteilte Nummern existiert der unten beschriebene ausdrücklich formal unvollständige Sonderweg. Er ist keine Zusage einer ordnungsgemäßen Rechnung. Platzhalter wie „beantragt“ in Steuerkennzeichen und private Steuer-ID bleiben ausgeschlossen. Entwürfe bleiben bearbeitbar. Keine künstliche Aufteilung größerer Leistungen.

Der einfache Einzelzeitraum-PDF-Weg ist ausdrücklich zu wählen und nur für gewöhnliche inländische, abgeschlossene Leistungen in EUR mit 7 % oder 19 % Umsatzsteuer vorgesehen. Aussteller und Käufer müssen in DE liegen. Der Aussteller bestätigt den Geschäftsfall und die Zustimmung des Empfängers zum PDF-Format. Ausgeschlossen sind insbesondere §§ 3c, 6a und 13b UStG, grenzüberschreitende Umsätze, steuerfreie/Kleinunternehmerfälle, allgemeine Anzahlungen, Gutschriften, B2G und sonstige Sonderfälle. Ausschließlich der gesonderte [Monats-Kombinationsvertrag](INVOICE-MONTHLY-PENDING-TAX.md) erweitert diesen Umfang auf laufende und gemischte Monatsleistungen mit deren bestehender Vorauszahlungslogik, EUR/19 Prozent/Soll/SKR04. Ein Steuersatz oder eine Anschrift allein belegt den Geschäftsfall nicht.

Bis einschließlich 250 EUR brutto ist die Steuernummer nach § 33 UStDV nicht erforderlich. Für den unterstützten Kleinbetragsfall bleibt PDF auch nach 2026 möglich. Die Anwendung verlangt weiterhin ihre sonstigen Rechnungsdaten, darunter Käufer und Leistungsdatum.

Über 250 EUR wird PDF in dieser ersten Version nur für Leistungen und Rechnungsdaten ab 01.01.2025 bis 31.12.2026 und tatsächliche Ausstellung/Übermittlung spätestens 31.12.2026 unterstützt. Die gesetzliche Verlängerung 2027 bei höchstens 800.000 EUR Vorjahresumsatz wird nicht automatisch angenommen. Nach Fristablauf bleiben archivierte Downloads möglich, neuer Versand dieses Standard-PDF-Wegs wird abgewiesen. Ein Download ist kein Übermittlungsnachweis.

Strukturierte oder hybride Originale, unbekanntes Originalformat und Rechnungen ohne nachgewiesene PDF-Geschäftsfallfreigabe werden durch den Ergänzungsweg nicht unterstützt. Eine einfache PDF-Ergänzung wird nicht als korrigierte XRechnung ausgegeben. Bestehende XRechnung-Finalisierung bleibt der Standard.

## Verbindlicher API-Vertrag

### Explizite PDF-Finalisierung

`POST /v1/invoices/:id/finalize` erhält optional `{format:'xrechnung'|'zugferd'|'pdf', business_case:'domestic-standard', recipient_consent:true}`. Ohne Body oder mit `format:'xrechnung'` bleibt der bisherige Ablauf. Nur `format:'pdf'` akzeptiert und verlangt beide zusätzlichen Felder. ZUGFeRD verwendet ausschließlich `{format:'zugferd'}` und bleibt vom Ergänzungsweg ausgeschlossen, siehe [Formatvertrag](INVOICE-ZUGFERD.md). Quotes können den neuen PDF-Rechnungsweg nicht benutzen. Unbekannte Felder werden abgewiesen.

Rechnung speichert unveränderlich `invoice_format:'xrechnung'|'zugferd'|'pdf'`, `pdf_business_case:null|'domestic-standard'` und `pdf_recipient_consent:boolean`. Bisherige Datensätze behalten ihr Format. Bei PDF sind `finalized_xml` und `xml_sha256` null. ZUGFeRD archiviert Hybrid-PDF und eingebettetes XML mit getrennten Hashes. PDF und Hash bleiben verpflichtend. XRechnung-Download einer finalisierten PDF oder ZUGFeRD-Rechnung liefert `invoice_format_not_supported`. PDF-Versand hängt ausschließlich archiviertes PDF an. Zahlungs- und unveränderte Buchhaltungswege akzeptieren gültige PDF-Originale; nicht implementierte wirtschaftliche PDF-Korrektur/Stornowege werden ausdrücklich abgewiesen, nicht teilweise ausgeführt.

Die PDF-Finalisierung bestätigt und auditiert den gewöhnlichen Inlandsfall. Positive Rechnungssumme höchstens 250 EUR brutto erlaubt fehlende beide Nummern. Ab 250,01 EUR bleibt ohne ausdrückliches `pending_tax`-Opt-in `missing_seller_tax_id`. Nichtleere Nummern müssen die unterstützte Form besitzen, auch bei Kleinbeträgen. Keine stillen Platzhalter.

### Kontrollierte Neuausstellung bei beantragter Steuernummer

Nur Owner, Token zusätzlich `write` und `admin`. Der Antrag muss tatsächlich eingereicht sein; weder Steuernummer noch USt-IdNr. darf bereits erteilt sein. Alle sonstigen Daten und der gewöhnliche Inlands-PDF-Geschäftsfall bleiben zu prüfen. Der Kunde kann Berichtigung und ein Zurückbehaltungsrecht geltend machen; weder PDF-Zustimmung noch Antrag garantieren Zahlung oder Vorsteuerabzug.

Für den Sonderweg enthält der PDF-Finalisierungsbody zusätzlich:

```json
{
  "pending_tax": {
    "application_date": "YYYY-MM-DD",
    "tax_office": "Tatsächliches Finanzamt",
    "application_reference": "Referenz des tatsächlich eingereichten Antrags",
    "application_confirmed": true,
    "incomplete_invoice_confirmed": true,
    "service_period_start": "YYYY-MM-DD",
    "service_period_end": "YYYY-MM-DD",
    "completed_single_period_confirmed": true,
    "idempotency_key": "UUID"
  }
}
```

Dies ergänzt `format:'pdf'`, `business_case:'domestic-standard'` und `recipient_consent:true`; es ist kein eigenständiger vollständiger Request. Antragstag, Finanzamt und Referenz bleiben interne Freigabemetadaten, keine Steuerkennzeichen. Der Server speichert Akteur, Annahmezeit und `completion_due_date` unveränderlich. Identischer Schlüssel und Payload liefern das vorhandene Original; Abweichungen führen zum Konflikt, niemals zu einer weiteren Nummer oder Buchung.

Rechnungsdatum muss der aktuelle Berliner Kalendertag in 2026 sein. Beim obigen Einzelzeitraum-Request müssen alle Positionen tatsächlich abgeschlossen sein und zu genau einem Kalendermonat in 2025/2026 gehören. Das Zeitraumende entspricht dem Leistungsdatum und darf nicht zukünftig sein. Die konservative Vollständigkeitskontrolle liegt sechs Kalendermonate nach Leistungsabschluss, mit Begrenzung auf den letzten Tag des Zielmonats; eine bereits abgelaufene Kontrolle sperrt die neue Sonderausstellung. Das ist keine vollständige gesetzliche Fristberechnung mit Wochenend-/Feiertagsverschiebung. Nach Erteilung unverzüglich ergänzen und separat übermitteln. Der Antrag verlängert keine Frist. Laufende Monate, Vorausabrechnung und gemischte Leistungsmonate bleiben in diesem Einzelzeitraum-Request ausgeschlossen. Dafür ist ausschließlich der ausdrückliche [Monats-Kombinationsrequest](INVOICE-MONTHLY-PENDING-TAX.md) vorgesehen. Daten nicht zur Umgehung verändern.

Forderung, Erlös und Umsatzsteuer werden im Einzelzeitraum-Sonderweg dem bestätigten Leistungsende zugeordnet. Zahlungen vor Leistungsabschluss werden dort abgewiesen. Im Monats-Kombinationsweg übernimmt stattdessen ausschließlich der Monatswriter die getrennte Realisierung, Vorauszahlung und Verrechnung. Das Original nennt die formale Unvollständigkeit, die tatsächlichen Einzelzeiträume und die spätere eindeutige Ergänzung; es enthält keine Vorsteuerzusage. Ergänzung und Versand ändern keine Beträge, Originalbytes, Zahlungen oder Journalzeilen.

GET/LIST leiten `tax_completion_status` als `not_required|needs_supplement|needs_transmission|transmission_unknown|provider_accepted` ab. Alle Originale verwenden denselben Versandablauf und dasselbe Lesemodell: `send_attempts`, `delivery_status` als `not_sent|sending|provider_accepted|failed|unknown` und `delivery_attempt:null|{attempt,idempotency_key,to,cc,bcc,started_at,status}`. `delivery_attempt` bezeichnet den letzten Versuch und bleibt für bestehende Clients erhalten. Bei einem ursprünglichen Versand ohne Schlüssel ist `idempotency_key:null`. Der bekannte Versuch benennt damit den konkreten Auftrag. Die Vervollständigung bleibt offen, bis eine Ergänzung archiviert und ihre Übermittlung vom Provider angenommen wurde. Provider-Annahme beweist keinen Zugang. Eine offene Aufgabe bleibt auch nach Frist- oder Jahresablauf sichtbar.

`POST /v1/invoices/:id/send` verlangt für Pending-Originale einen expliziten UUID-`idempotency_key`; `to` ist optional und unterliegt bei neuen Versuchen der bestehenden Empfängerpolicy. Antwort: `{ok:true,delivery_status,delivery_attempt:{idempotency_key,to,status}}`. Der Schlüssel bindet Rechnung und wirksamen Empfänger aus explizitem `to` bzw. unveränderlichem Käufer-Snapshot. Ein geänderter Empfänger im Replay ergibt `409 idempotency_conflict`, auch bei bestätigtem Fehlschlag oder unklarem Ausgang. Ein identischer Replay benötigt keine aktuelle Provider-Konfiguration und ruft den Provider nicht erneut auf. Bereits gespeicherte Versuche werden zuerst anhand der angefragten Rechnung und ihres vollständigen Empfängerpayloads aufgelöst. So bleiben früher zulässige Überschneidungen zwischen den getrennten Normal- und Pending-Tax-Schlüsselräumen lesbar; erst neue Reservierungen prüfen Schlüsselkonflikte über beide Historien hinweg. Rechnungs-UUIDs werden als UUID verglichen, nicht nach Groß-/Kleinschreibung. Laufende, unklare und angenommene Versuche sperren neue Schlüssel; nur eine bestätigte Ablehnung erlaubt einen ausdrücklich neuen Versuch. Reservierung und Audit werden vor dem HTTP-Aufruf gemeinsam committed. Pending-Tax ergänzt den normalen Versand nur um Owner-/Scope-Freigabe, Schlüsselpflicht, Wiederholungsregel und den Unvollständigkeitshinweis. Absendername aus dem Verkäufer-Snapshot, Adresse aus `UNOSEND_FROM`, Empfängerprüfung, Anhänge, Tageslimit, Provider-Aufruf und Ergebnis-Audit sind gemeinsam. Neue Versuche schreiben ausschließlich `invoice.send_attempt` und `invoice.send` beziehungsweise `invoice.send_failed`; die bisherigen Pending-Tax-Tabellen bleiben für historische Leser, Idempotenz und Backup erhalten, erhalten aber keine neuen Versandversuche. Bei Provider-Annahme wechselt `final` wie im Normalfall auf `sent`; `partial`, `paid` und andere nachfolgende Zustände werden nicht überschrieben. Provider-Ablehnung liefert `email_send_failed` 500, ein unklarer Ausgang `email_delivery_state_unknown` 503. Steuerergänzungsbedarf bleibt separat offen. Festschreiben und Ergänzen versenden nichts automatisch.

### Fälligkeit und Mahnworkflow

Bereits historisch angenommene Originale mit gespeichertem Status `final` erscheinen in GET, LIST samt Statusfilter, offenen Posten und Fälligkeitsvorschau als `sent`, ohne die gespeicherten Originale oder früheren Ereignisse umzuschreiben. Die Fälligkeitsvorschau berücksichtigt weiterhin auch den angenommenen gemeinsamen Versand von Original und Ergänzung. Zahlungsstatus und Steuerergänzungsbedarf bleiben davon unabhängig. Bezahlte Restbeträge verschwinden wie bisher aus der Vorschau. Web und CLI zeigen den zugehörigen `delivery_notice`.

Solange die Ergänzungsübermittlung nicht bestätigt angenommen wurde, liefert die Vorschau `reminder_blocked_reason:'pending_tax_completion_required'` und `suggested_level:null`. Solche Rechnungen bleiben sichtbar, erhalten aber keinen Mahnstufenvorschlag. Neue Mahneinträge werden serverseitig mit demselben Fehler abgewiesen. Das ist eine konservative Produktgrenze, keine Feststellung über die rechtliche Durchsetzbarkeit des Zahlungsanspruchs. Nach Ergänzungsannahme wird `reminder_blocked_reason:null`; Zugang und Kundenrechte sind vor einer Mahnung weiterhin zu prüfen. Es gibt keinen automatischen Mahnversand und keine nachträgliche Umschreibung bestehender Mahnhistorie.

### Bearbeitbare Ergänzungsentwürfe

Entwurf, ausgestellter Ergänzungsbeleg und Versand sind getrennte Schritte. Die bisherigen endgültigen Ergänzungen bleiben unverändert im Archiv. Neue Arbeitsstände liegen in `invoice_tax_supplement_drafts`; `invoice_tax_supplement_draft_commands` erhält die unveränderten Schreibaufträge und ihre damaligen Ergebnisse. Beide Wege verwenden denselben geprüften Archivwriter. Ein Entwurf erzeugt keine zweite Forderung, keine Buchung und keine erledigte Ergänzungspflicht.

Alle folgenden Pfade liegen unter `/v1/invoices/:id/tax-supplements`:

| Methode | Pfad | Vertrag |
| --- | --- | --- |
| GET | `/drafts` | Gespeicherte Arbeitsstände des konkreten Originals, einschließlich ihrer Finalisierungsreferenz. |
| POST | `/drafts` | `{kind:'tax_number'|'vat_id',value:string,reason:string,number_assignment_confirmed:boolean,idempotency_key:UUID}`. Legt einen Entwurf ohne Ausstellungsdatum, Archiv-PDF oder Versand an. |
| GET | `/drafts/:draftId` | Exakter aktueller Entwurfsstand. |
| PUT | `/drafts/:draftId` | Dieselben vollständigen bearbeitbaren Felder sowie `expected_version` und `idempotency_key`. Kein Überschreiben eines veralteten oder finalisierten Standes. |
| GET | `/drafts/:draftId/check` | Schreibfreie aktuelle Prüfung mit `draft_id`, `version`, `can_finalize`, `blocking_issues:[{code}]` und `voluntary`. |
| GET | `/drafts/:draftId/preview` | Schreibfreies PDF des gespeicherten Entwurfs, deutlich als nicht ausgestellter Entwurf gekennzeichnet. Kein archivierter Finalhash und kein Ausstellungsdatum. |
| POST | `/drafts/:draftId/finalize` | `{expected_version:number,idempotency_key:UUID,finalization_confirmed:true}`. Prüft den aktuellen Stand erneut und archiviert genau einen endgültigen Beleg. Kein Versand. |
| GET | `/draft-commands/:key` | `{idempotency_key,operation:'create'|'update'|'finalize',draft,supplement_id}` des bestätigten Schreibauftrags oder JSON `null`. |

Der Entwurf enthält `id`, `invoice_id`, `original_number`, `original_issue_date`, `original_pdf_sha256`, `kind`, `value`, `reason`, `number_assignment_confirmed`, `voluntary`, `status:'draft'|'finalized'`, `version`, `created_by`, `created_at`, `updated_at`, `finalized_supplement_id`, `issue_date` und `pdf_sha256`. Die letzten drei Angaben sind vor der Finalisierung null. Die erste Version ist 1; Änderung und Finalisierung erhöhen die Version jeweils genau einmal. Originalreferenzen sind nicht editierbar. Technisch gültige Nummer und Begründung bleiben Pflicht; eine noch nicht bestätigte Nummernzuordnung ist als Arbeitsstand speicherbar, sperrt aber die Finalisierung.

Schreibaktionen benötigen dieselben Owner-/Tokenrechte wie die bisherige Ergänzung. Lesen und Vorschau benötigen `read`. Mandantenfremde IDs bleiben 404. Finalisierung verwendet den tatsächlichen Berliner Kalendertag und den finalisierenden Akteur, nicht den Entwurfsanlagetag. Danach ist der Arbeitsstand nicht mehr editierbar; das Original bleibt im bestehenden endgültigen Ergänzungs-Lesemodell downloadbar und separat versendbar. Ein Entwurfs-ID allein ist kein Versandauftrag.

Pro Original bleibt höchstens ein Arbeitsstand und ein endgültiger Ergänzungsbeleg zulässig. Anlage, Bearbeitung, Finalisierung und der alte Create-Aufruf verwenden dieselbe Mandanten-/Originalsperre. Identischer Schlüssel und identischer vollständiger Auftrag liefern das historische Auftragsergebnis zurück, auch wenn der Entwurf inzwischen weiterbearbeitet wurde. Abweichender Inhalt unter demselben Schlüssel ist `idempotency_conflict`. Ein veralteter Stand ist `tax_supplement_version_conflict`; ein finalisierter Arbeitsstand ist `tax_supplement_draft_finalized`. Nach unklarer Antwort zuerst den exakten Auftrag und seine Ziel-ID zurücklesen. JSON `null` ist kein Beweis für einen fehlgeschlagenen Write. Eine ausdrückliche Fortsetzung darf ausschließlich denselben gespeicherten Auftrag mit unverändertem Schlüssel senden.

Web stellt den Vorgang an der ausgestellten Rechnung dar. Gespeicherte Eingaben bleiben nach Navigation und Reload erhalten. Vorschau und Prüfung beziehen sich auf die gespeicherte Version; ungespeicherte Änderungen verwerfen ihre Freigabe. Endgültig, aber unversendet bleibt sichtbar vom Entwurf und von der Provider-Annahme getrennt. Laufende oder unklare Versandversuche sperren einen neuen Versand. CLI bietet denselben Ablauf über `invoice tax-supplement draft`; Hilfe und strukturierter Befehlskatalog führen die konkreten Unterbefehle und Pflichtflags auf.

Ein gespeicherter Versandauftrag ohne bestätigte Reservierung bleibt nach Reload ungeklärt. Web erlaubt nur die ausdrückliche Fortsetzung desselben vollständigen Requests mit demselben Schlüssel über den bestehenden idempotenten Versandweg. Existiert der konkrete Versuch bereits, wird ausschließlich sein Ergebnis zurückgelesen, auch bei `sending` oder `unknown`. Eine bekannte tatsächliche Ablehnung vor der Reservierung, etwa `recipient_not_allowed`, darf den Auftrag erst nach exaktem Rücklesen des fehlenden Versuchs, des unveränderten Originals und des zugehörigen Finalbelegs freigeben. Empfängerangaben bleiben zur Korrektur erhalten. Ein fehlender Versuch allein, ein Transportfehler oder eine beliebige HTTP-Fehlerkategorie erlauben keine Freigabe und keinen neuen Schlüssel.

Bei einem Bearbeitungskonflikt zeigt Web alle aktuell gespeicherten bearbeitbaren Angaben neben den erhaltenen Eingaben: Art, Nummer, Begründung und bestätigte Erteilung/Zuordnung. Ein zwischenzeitlicher Widerruf der Bestätigung bleibt damit vor einer neuen Speicherentscheidung erkennbar. Gewöhnliche PDF-Originale und Owner-Force-Originale verwenden dieselben bestehenden zeitraumfähigen Original-/PDF-Prüfungen. Unterstützte Leistungsangaben wie Ausstellungsdatum oder konkreter Zeitraum ersetzen nur die globale Leistungsdatumsanforderung, nicht Format-, Inlands-, Zustimmungs-, Frist- oder Integritätsprüfungen. CLI akzeptiert für Wiederholungsschlüssel dieselben UUID-Formen wie die API, einschließlich Nil und Max, ohne eingegebene Schlüssel umzuschreiben.

### Separater Ergänzungsbeleg und bisheriger Create-Vertrag

- `GET /v1/invoices/:id/tax-supplements` → Array von Ergänzungen, leer bei keiner Ergänzung. Mandantenfremdes Original ist 404.
- `POST /v1/invoices/:id/tax-supplements` → 201, Body `{kind:'tax_number'|'vat_id', value:string, reason:string, number_assignment_confirmed:true, idempotency_key:UUID}`. Nur Owner, Token zusätzlich `write` und `admin`. `read` für Rücklesung. Genau eine Ergänzung pro Original in dieser schmalen Version. Zielangabe muss im Original fehlen; bei schon vorhandener Alternativnummer ist die Ergänzung freiwillig. Grund mindestens 10 und höchstens 2000 Zeichen, nicht nur Leerraum. Datum, Akteur, Originalreferenz und Hashes bestimmt ausschließlich der Server.
- `GET /v1/invoices/:id/tax-supplements/:supplementId` → einzelne Ergänzung.
- `GET /v1/invoices/:id/tax-supplements/:supplementId/pdf` → archiviertes PDF mit `X-Content-SHA256` und `Content-Disposition`. Hash vor Ausgabe prüfen.
- `POST /v1/invoices/:id/tax-supplements/:supplementId/send` → 201, Body `{idempotency_key:UUID,to?:string}`. Gleiche Rechte wie Erstellung. Expliziter Versand, keine automatische Mail bei Erstellung. Original und Ergänzung als unveränderte PDF-Anhänge. Bestehende Empfängerpolicy und gemeinsames Tageslimit beachten. Original-Zahlungsstatus unverändert lassen.

Ergänzungsantwort enthält mindestens `{id, invoice_id, original_number, original_issue_date, original_pdf_sha256, kind, value, reason, issue_date, created_by, created_at, pdf_sha256, voluntary, delivery_status, send_attempts}`. `delivery_status` ist `not_sent|sending|smtp_accepted|failed|unknown`, niemals „zugestellt“. Der historische Wert `smtp_accepted` bleibt für bestehende Daten und Clients erhalten und bezeichnet auch die bestätigte Annahme durch Unosend. `send_attempts` enthält `{idempotency_key,to,started_at,status,finished_at}` mit denselben Versandzuständen. Keine rohen Providerfehler, Zugangsdaten oder unbeschränkten Snapshots in Dokument/Antwort/Logs.

Identischer Erstellungsschlüssel und identischer Payload liefern das bereits archivierte Dokument zurück. Derselbe Schlüssel mit anderem Payload liefert `idempotency_conflict`; zweiter Schlüssel nach bestehender Ergänzung `tax_supplement_exists`. Ein verlorener Response erzeugt so keine zweite Ergänzung. Dieser bisherige POST-Vertrag stellt weiterhin unmittelbar einen endgültigen Beleg aus und wird nicht still in eine Entwurfsanlage umgedeutet. Bei einem vorhandenen Arbeitsstand sperrt `tax_supplement_draft_exists` einen konkurrierenden neuen Legacy-Create; der Arbeitsstand muss über seinen ausdrücklichen Finalisierungsweg abgeschlossen werden. Historische erfolgreiche Create-Aufträge bleiben wiederholbar.

Versandversuch vor dem Unosend-HTTPS-Aufruf dauerhaft speichern. Gleiches Versand-Idempotenzkennzeichen sendet nicht erneut und liefert den bekannten Versuch zurück. Ein laufender oder unklarer Versuch blockiert weitere Versandversuche, auch mit neuem Schlüssel. Nach bestätigter Ablehnung ist ein bewusster neuer Versuch möglich. Provider-Annahme beweist keinen Zugang. Timeout/Prozessabbruch darf nicht als fehlgeschlagener, bedenkenlos wiederholbarer Versand erscheinen. Neuversand nach bereits bestätigter Provider-Annahme wird in der ersten Version abgewiesen. Öffnungs- und Klicktracking bleiben deaktiviert; beide archivierten PDF-Originale werden als Base64-Anhänge übertragen.

## Datenintegrität und Betrieb

Additive Migration, mandantengebundene Fremdschlüssel und Unveränderlichkeitsguards schützen Ergänzung und append-only Versandereignisse. Original, Nummernkreis und Journal werden bei Ergänzung nicht geschrieben. Audit-Erstellung teilt dieselbe Transaktion; Auditfehler rollen die Erstellung vollständig zurück. Fachbackup und Z3 enthalten Ergänzung, Originalbytes und Ereignisse. Wiederherstellung muss ohne Änderung bestehender Sicherheitsguards funktionieren.

Technische Formatprüfung unterstützt Steuernummern mit Schrägstrichen im Muster 2–3/3/4–5 Ziffern oder 13 Ziffern sowie deutsche USt-IdNr. `DE` plus neun Ziffern. Werte werden nicht still normalisiert. Dies ist keine amtliche Gültigkeits- oder Zuordnungsprüfung. Die ausdrückliche Bestätigung der tatsächlichen Erteilung und Identität des Ausstellers bleibt notwendig.

Die bereits lokal angewandte Migration `0065_moaning_may_parker.sql` bleibt unverändert. Die über drizzle-kit registrierte Custom-Migration `0066_invoice_tax_supplement_drafts_convergent.sql` ergänzt einen konvergenten DDL-Folgestand. Sie legt fehlende Entwurfstabellen an und erhält kanonisch vorhandene Tabellen und Fremdschlüssel. Die Tabellenform stammt aus dem TypeScript-Schema. Die Custom-Migration ergänzt dessen DDL um von drizzle-kit nicht darstellbare Existenzprüfungen, ohne Geschäftsregeln oder Integritäts-Pins. Die Prüfung führte den Folgestand jeweils zweimal aus, nach kanonischer 0065 und ohne Entwurfstabellen. Beide Prüfungen liefen in rollback-isolierten Schemas der vorhandenen Dev-Datenbank. Der reguläre Runner bleibt Drizzles `migrate()`.

Der Folgestand übernimmt keine beliebigen Tabellenstände ohne passenden Migrationsledger. Scheitert eine solche Umgebung schon an 0065, kann 0066 das nicht rückwirkend reparieren. Einen solchen abweichenden Bestand vor einem Upgrade gesondert prüfen.

## Fachliche Quellen und Grenzen

Geprüft am 08.09.2026. Detaillierte amtliche Belege und wortgetreu geprüfte Zitate stehen im lokalen Rechtsbericht `.hermes/reports/report-invoice-tax-supplement-legal-2026-09-08.md`.

- [§ 31 Abs. 5 UStDV](https://www.gesetze-im-internet.de/ustdv_1980/__31.html): separates, spezifisch und eindeutig auf das Original bezogenes Berichtigungsdokument; Form nach § 14 UStG.
- [§ 14 UStG](https://www.gesetze-im-internet.de/ustg_1980/__14.html): Steuernummer oder USt-IdNr., grundsätzlich sechs Monate für gewöhnliche steuerpflichtige B2B-Leistungen, Form und Unversehrtheit.
- [§ 33 UStDV](https://www.gesetze-im-internet.de/ustdv_1980/__33.html): Grenze 250 EUR Gesamtbetrag, Ausnahmen §§ 3c, 6a, 13b; sonstige Rechnung dauerhaft möglich.
- [§ 27 Abs. 38 UStG](https://www.gesetze-im-internet.de/ustg_1980/__27.html): Übergangsfristen und Empfängerzustimmung.
- [BMF-FAQ, Stand März 2026](https://www.bundesfinanzministerium.de/Content/DE/FAQ/e-rechnung.html) und [BMF-Schreiben vom 15.10.2025](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/Umsatzsteuer-Anwendungserlass/2025-10-15-einfuehrung-obligatorische-e-rechnung.pdf?__blob=publicationFile&v=5): Formbindung der Berichtigung und strukturierte Pflichtangaben.
- [§ 15 UStG](https://www.gesetze-im-internet.de/ustg_1980/__15.html), [§ 35 UStDV](https://www.gesetze-im-internet.de/ustdv_1980/__35.html) und [BMF-Schreiben vom 18.09.2020](https://lstn.niedersachsen.de/download/214738/BMF-Schreiben_vom_18._September_2020.pdf): Vorsteuer und mögliche Rückwirkung der Berichtigung. Keine Garantie des Vorsteuerabzugs, keine Rückdatierung. Ordnungsgemäße Kleinbetragsrechnungen sind wegen fehlender Nummer nicht pauschal vom Vorsteuerabzug ausgeschlossen.

Fehlende Nummer verlängert nicht automatisch die Rechnungsausstellungsfrist und verschiebt nicht automatisch die Umsatzsteuerpflicht. Ergänzung bedeutet keine automatische Berichtigung einer Voranmeldung. Nicht unterstützte Wege sind Produktgrenzen, keine pauschalen gesetzlichen Verbote. Keine Produktionsmigration, kein Deployment und keine echten Kundenmails ohne gesonderten Auftrag.
