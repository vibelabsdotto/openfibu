# Stammkapital erfassen und Altbestand prüfen

> Historischer Vertrag des bisherigen Modells. Für Neuerfassungen nach dem DATEV-Cutover gilt [TAX-MODEL.md](TAX-MODEL.md): `non-taxable-outside-exchange` / `share-capital-contribution`, Satz und Vorsteuer nicht anwendbar. Die unten beschriebenen alten Werte und Klassifikationsentscheidungen sind keine neue Erfassungsanleitung. Der produktive Altfall wurde mit diesem Modellumbau nicht geändert.

## Unterstützter Fall

Die ausdrücklich ausgewählte Steuerkategorie `non-taxable-capital` bezeichnet die Entstehung einer vollständig eingeforderten Bareinlage im SKR04, Soll 1298 an Haben 2900. Sie ist kein steuerfreier Umsatz und kein Umsatz zum Steuersatz 0 %. Die Kategorie ist auf dieses Kontenpaar, `entry`, EUR und Steuerbetrag/Steuersatz null begrenzt. Andere Kapital- oder Bilanzfälle brauchen eine eigene fachliche Prüfung und werden nicht automatisch einbezogen.

Ein Steuersatz von null ohne ausdrückliche Einordnung bleibt `exempt-review`. Die Software leitet eine Kapitalentstehung weder aus einem Kontonamen noch aus einem Betrag ab. Eine Auswahl entfernt keine bereits vorhandene Steuer. Widersprüche müssen vor der Festschreibung geklärt werden.

## Kapitalentstehung und Einzahlung sind verschiedene Vorgänge

Beispiel aus dem Ticket, nicht als neuer produktiver Buchungsauftrag zu verwenden:

| Vorgang | Buchungsdatum | Soll | Haben | Betrag | Steuerkategorie |
| --- | --- | --- | --- | --- | --- |
| Vollständig eingeforderte Bareinlage bei Gründung | 24.08.2026 | 1298 | 2900 | 1.500 EUR | `non-taxable-capital` |
| Tatsächliche Einzahlung | 07.09.2026 | 1800 | 1298 | 1.500 EUR | `payment` |

Für jeden Vorgang den tatsächlichen Originalbeleg archivieren und zuordnen. Eine Belegnummer ersetzt die Originaldatei nicht. Ohne geprüften Nachweis ausdrücklich einen Entwurf anlegen, danach Originalnachweis erfassen und festschreiben. Der Upload-/Nachweisablauf und die Journalguards gelten unverändert.

Der Bankkopf mit `type: bank` erfasst die Bankbewegung. Er ist keine zusätzliche Hauptbuchzeile. Die zugehörige Kontierung wird als `entry` über `POST /v1/bookings/:bankId/entries` angelegt und über `parent_booking_id` mit diesem Kopf verbunden. Die tatsächliche Kontierung entsteht erst durch Festschreibung der Entry-Zeile. Eine vollständig zugeordnete Entwurfszeile kann den Bankkopf bereits als `linked` anzeigen; das ist kein Nachweis ihrer Festschreibung.

Im dokumentierten produktiven Zwischenstand existierte bereits ein Kontierungsentwurf. Vor einer später ausdrücklich freigegebenen Bearbeitung die aktuellen IDs, Status und Belegverknüpfungen neu lesen. Diesen Entwurf weiterverwenden, nicht nochmals eine freie Zahlungsbuchung anlegen. Der FYRST-Browserdruck ist kein monatlicher Kontoauszug.

## Erwartete Berichte

Nach vollständiger Kontierung des Beispiels:

- Bank 1800 hat einen Sollsaldo von 1.500 EUR.
- Einlageforderung 1298 ist ausgeglichen.
- Gezeichnetes Kapital 2900 hat einen Habensaldo von 1.500 EUR.
- GuV-Ergebnis ist null. Die Beträge sind weder Umsatz noch Aufwand.
- UStVA August, September und Q3 enthält aus diesen Vorgängen keine Bemessungsgrundlage, keine Kennziffer für steuerfreie/0%-Umsätze und keine Steuer. Dies gilt in der Rechenvorschau für Soll und Ist.
- Die ausgeschlossenen Entry-Zeilen bleiben im Arbeitsnachweis `source_rows` und im Snapshot-Fingerprint enthalten. Eine Änderung der Klassifikation darf nicht unsichtbar bleiben.

Originalnachweise, steuerliche Prüfung und Periodenkontrollen bleiben unabhängig von der Steuerkategorie erforderlich. Die optionale Erfassungsrichtlinie ist keine Voraussetzung für Import oder Abschluss und kein eigener UStVA-Blocker. Interne Frist- und Historienhinweise bleiben sichtbar. Die neue Kategorie bestätigt keine steuerliche Freigabe und keine tatsächliche Übermittlung. UStVA bleibt eine Vorschau.

## Festgeschriebenen Altbestand nicht umetikettieren

Die im Ticket beschriebene Gründungsbuchung wurde bereits mit `exempt-review` festgeschrieben. Diese Erweiterung klassifiziert sie nicht automatisch neu.

Der vorhandene allgemeine Korrekturablauf ist **keine Lösung für ihren Klassifikationsblocker**:

1. `PUT /v1/bookings/:id` darf nur Entwürfe ändern. Für die festgeschriebene Buchung bleibt `not_draft` korrekt.
2. Auch ein direktes SQL-Update scheitert an der Unveränderbarkeit des Journals. Weder Trigger deaktivieren noch Status oder Altbestand zurücksetzen.
3. Das allgemeine Storno erzeugt eine betragsgleiche negative Gegenbuchung mit der ursprünglichen Steuerkategorie und eigenem aktuellem Buchungs-/Steuerdatum. Der Ursprung bleibt erhalten. Es darf nicht als historische Steuerreklassifikation ausgegeben werden.
4. `exempt-review` blockiert zeilenweise. Eine betragsmäßige Saldierung von Original und Storno klärt keine der beiden Zeilen, insbesondere nicht über Monatsgrenzen hinweg. Eine zusätzliche korrekt klassifizierte Buchung allein löst den Altblocker ebenfalls nicht.

Diese Grenzen folgen aus `BookingsService.update/reverse`, den Journalguards und dem UStVA-Berechner. Die lokale Regression prüft den Altfall separat vom neuen Kapitalfall. Ein bestätigter Ausschluss neuer Kapitalbuchungen ist kein Nachweis einer bereinigten produktiven August-Vorschau.

## Gesonderte Altfall-Korrektur

Die lokal implementierte Korrektur ergänzt eine unveränderliche Steuerklassifikationsentscheidung. Sie ändert weder die ursprüngliche Buchung noch deren Betrag, Konten, Datum, Originalbeleg oder bisherige Audit-Historie. Es entsteht keine zusätzliche Kapital- oder Zahlungsbuchung.

Zulässig ist ausschließlich eine festgeschriebene, noch nicht stornierte manuelle EUR-Bareinlageforderung SKR04 1298 an 2900 mit positivem Betrag, ursprünglichem `exempt-review` und Steuer null. Parent-/Kindgruppen, Rechnungsbuchungen, Importbuchungen und interne Belegausnahmen sind ausgeschlossen. Ein vorhandener, gültiger Originalnachweis muss zum unveränderten Ursprung passen. Der Server prüft erneut die tatsächlichen Originalbytes und ihren Hash.

### Ablauf über CLI oder API

1. Nach ausdrücklicher Freigabe für die konkrete Zielinstanz den aktuellen Eintrag und den Originalbeleg erneut lesen. Die lokalen Tests verwenden ausschließlich isolierte Testdatenbanken, nicht die im Ticket genannten produktiven IDs.
2. `booking capital preview <ID>` ruft `GET /v1/bookings/:id/capital-classification/preview` auf. Die Vorschau prüft die Eignung und liefert `document_id` sowie `expected_fingerprint`, schreibt aber keine Entscheidung.
3. Die fachliche Begründung prüfen und die Entscheidung ausdrücklich mit `booking capital classify <ID> --document-id <BELEG-ID> --expected-fingerprint <FINGERPRINT> --reason <BEGRÜNDUNG>` erfassen. Die CLI sendet `POST /v1/bookings/:id/capital-classification`. Der Server verlangt die Eigentümerrolle; Token benötigen zusätzlich `write` und `admin`. Begründung, Ursprungszustand, SHA-256, bisherige/neue Kategorie, Akteur und tatsächlicher Zeitpunkt werden gemeinsam mit dem Audit-Ereignis gespeichert.
4. Mit `booking capital show <ID>` die gespeicherte Entscheidung exakt zurücklesen. Danach die Buchung und die betroffene UStVA erneut lesen. `tax_category` bleibt im Journal `exempt-review`; `effective_tax_category` wird bei gültiger Entscheidung `non-taxable-capital`, `capital_classification_id` enthält ihre ID. CLI und Web zeigen wirksame und ursprüngliche Kategorie getrennt.
5. Der ursprüngliche Klassifikationsblocker entfällt in der neuen UStVA-Berechnung. `source_rows` und Fingerprint enthalten weiterhin Original und Entscheidung. SuSa, Bilanz und GuV bleiben unverändert. Alte Abgabeakten bleiben erhalten; eine erforderliche Folgeversion wird gesondert erstellt und nicht automatisch übermittelt.

Die Instanz bei CLI-Aufrufen ausdrücklich mit `--instance` festlegen. Ein fehlender, veralteter oder ungültiger Nachweis sperrt weiter. Gesperrte Buchungs-/Steuerperioden, fremde Belege, ungeeignete Quellen, Wiederholungen und veraltete Fingerprints werden abgewiesen. Pro Buchung ist genau eine Entscheidung zulässig; UPDATE, DELETE und TRUNCATE sind gesperrt. Ein späteres allgemeines Storno einer so klassifizierten Altbuchung wird ausdrücklich mit `capital_classification_reverse_unsupported` abgewiesen.

Fachbackup, Wiederherstellung und Z3-Prüfexport erhalten Entscheidung, Beziehungen und Historie. Die isolierte HTTP-/PostgreSQL-Regression weist die erfolgreiche Korrektur, unveränderte Geldberichte und alte Abgabeakte, eine neue Folgeversion, Rechte-/Mandantengrenzen, Periodensperren, konkurrierende Schreibversuche sowie erfolgreichen und manipulierten Backup-Replay nach. Der genaue API-Vertrag steht in [non-taxable-capital-contract.md](../apps/api/src/bookings/non-taxable-capital-contract.md).

Vor jedem produktiven Lauf die konkrete steuerliche Entscheidung und Ausführung mit der verantwortlichen Person abstimmen. Die lokal geprüfte Implementierung ist keine Freigabe zur Änderung produktiver Finanzdaten.

## Lokale Verifikation und Auslieferung

Die API-Regression verwendet eine eigene frisch migrierte PostgreSQL-Datenbank und künstliche Testbelege mit echten archivierten Originalbytes. Sie verändert weder die Entwicklungs-Firmendaten noch Produktion. Die lokale Testkonfiguration steht in [AGENTS.md](../AGENTS.md).

Die eigene CLI-Klassifikationssuite entfällt mit der freigegebenen Testreduktion. Das neue Web besitzt keine fachlichen UI-Tests; Legacy zählt nicht zu den aktiven Root-Gates. Die vollständige API-Altfallregression bleibt erhalten. Sie erstellt auf dem freigegebenen Docker-Dev-Postgres eine eigene temporäre Datenbank für Rechte- und Restoreprüfungen; bestehende Dev-Daten und deren Rechte bleiben unberührt. Den Testaufruf beschreibt [AGENTS.md](../AGENTS.md#postgresql-integrationstests). Nicht ausgeführte oder übersprungene Tests sind kein Nachweis.

Kein automatischer Push oder Deployment aus diesem Ticket. Ein Push auf `main` würde Produktion ausliefern und benötigt einen gesonderten Auftrag.
