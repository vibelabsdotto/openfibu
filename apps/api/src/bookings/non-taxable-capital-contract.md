# Historisch: Nicht umsatzsteuerbare Stammkapitalentstehung

> Dieser Vertrag und seine Ausführungsnachweise beschreiben ausschließlich das Vor-Cutover-Modell. Für neue Buchungen gilt `docs/TAX-MODEL.md`: `non-taxable-outside-exchange` + `share-capital-contribution`, `tax_rate_status='not-applicable'`, `tax_rate=null`, `input_tax_deduction='not-applicable'`. Der frühere Klassifikations-Writer ist geschlossen (`historical_capital_classification_closed`); Historienleser sind kein neuer Buchungsweg. Die additive Migration `0050_tax_case_model.sql` löscht oder klassifiziert keinen Altbestand. Die neue Implementierung wurde nicht gegen eine Datenbank ausgeführt.

## API-Regel

`tax_category: 'non-taxable-capital'` ist eine ausdrücklich gewählte Zuordnung, kein 0-Prozent-Umsatz und keine steuerfreie Lieferung. Zulässig sind ausschließlich `type: 'entry'`, EUR, Soll SKR04 1298 an Haben SKR04 2900 und `tax_rate: 0`, `tax_amount: 0`. Die API ermittelt Rahmen und Nummer über die Konten-IDs im authentisierten Mandanten. Clientbehauptungen über Kontonummern oder Mandanten werden nicht verwendet.

Erstellung, Entwurfsänderung, Split-Erstellung und Festschreibung prüfen dieselbe Regel. Fehler ergeben HTTP 400 mit `invalid_non_taxable_capital`. Steuerwerte werden nicht auf null gesetzt. Auch ein widersprechender zweiter Betragseingang oder ein nichtnulliger Eurobetrag unterhalb der Speicherauflösung wird abgewiesen. Ungeklärte Nullsteuerfälle bleiben ohne explizite Kategorie `exempt-review`.

Manuelle `payment`-Buchungen verlangen ebenfalls Steuersatz und Steuerbetrag null. Widersprüche ergeben `unexpected_tax_on_payment`. Das verändert nicht die Steuer-Metadaten der separaten Invoice-Engine für proportional zugeordnete Rechnungszahlungen.

Die additive Migration `0029_non_taxable_capital.sql` validiert Kapitaldaten auch bei direkten Datenbankschreibzugriffen. Sie ersetzt keinen bestehenden Journal-, Beleg-, Perioden-, Mandanten- oder Stornoguard. Die vorhandenen Stammdatenguards verhindern eine spätere Umdeutung referenzierter Konten. Historische Buchungen werden nicht verändert.

## Ablauf für den beauftragten Beispielfall

1. Belegoriginal hochladen, unveränderte Bytes und SHA-256 prüfen.
2. Entwurf über `POST /v1/bookings` mit `booking_date: '2026-08-24'`, `tax_date: '2026-08-24'`, `amount_eur: '1500.00'`, `status: 'draft'`, `type: 'entry'`, `currency: 'EUR'`, der expliziten Kapitalkategorie sowie den mandanteneigenen IDs für 1298 und 2900 anlegen.
3. Original über `POST /v1/bookings/:id/evidence` mit `{kind:'original',document_id}` dokumentieren, über `POST /v1/bookings/:id/post` festschreiben und per GET zurücklesen. Die Kategorie ersetzt keine Belegprüfung. Eine Erfassungsrichtlinie ist keine Voraussetzung.
4. Die tatsächliche Einzahlung vom `2026-09-07` als Bankkopf und genau eine verknüpfte Entry-Zeile Soll 1800 an Haben 1298 mit `tax_category: 'payment'` erfassen. Keine weitere freie Zahlungsbuchung erzeugen. Nur die festgeschriebene Entry-Zeile wirkt im Hauptbuch.

Danach zeigt die SuSa Bank 1500 EUR Sollsaldo, eingefordertes Kapital 0 EUR und gezeichnetes Kapital 1500 EUR Habensaldo. Bilanzsumme je Seite 1500 EUR, GuV-Ergebnis und Erlöse null. Die Kapitalentstehung wird nicht zur Betriebseinnahme umgedeutet.

## UStVA

Mapping-Version `ust-1a-2026-v6-capital-classification`. Gültiges Kapital erhält weder Kennziffer noch Umsatz- oder Steuerbetrag und zählt nicht als steuerliche Buchung. Es bleibt mitsamt Typ, Konten-IDs, Kontenrahmen und Kontonummern in `source_rows` und im Fingerprint enthalten. Das gilt für August, September und Q3 jeweils unter Soll- und Istversteuerung. Bankköpfe werden wie bisher nicht als zusätzliche Zahlung gezählt.

Ungültige explizite Kapitaldaten bleiben als `invalid_non_taxable_capital` sichtbar, auch wenn ein sonst ausgeschlossener Buchungszweck oder ein Banktyp hinterlegt ist. Der Leser prüft vor diesen Ausschlüssen und verwendet nur mandantengebundene Kontenverbindungen. Ungeklärtes `exempt-review`, fehlende Originalnachweise und offene Journalbuchungen bleiben unabhängig zu klären. Eine fehlende optionale Erfassungsrichtlinie ist kein Blocker. Ein neuer Mapping-Fingerprint verändert keine bereits archivierte Abgabeversion.

## Append-only Korrektur festgeschriebener Altbuchungen

Migration `0030_capital_classification.sql` ergänzt `booking_capital_classifications`. Keine Journalfelder und keine bestehenden Beleg-/Auditzeilen werden geändert. Pro Buchung ist genau eine Entscheidung erlaubt. Nach einer Entscheidung ist Generalumkehr ausdrücklich mit HTTP 409 `capital_classification_reverse_unsupported` gesperrt, einschließlich direkter SQL-Stornos und neuer Kinder.

### Endpunkte

- `GET /v1/bookings/:id/capital-classification` liefert die gespeicherte Entscheidung oder JSON `null`. Fremde/unbekannte Buchungen ergeben 404.
- `GET /v1/bookings/:id/capital-classification/preview` liefert exakt `{booking_id, document_id, previous_category:'exempt-review', effective_category:'non-taxable-capital', expected_fingerprint}`. Es wählt den ersten gültigen Originalnachweis nach `reviewed_at,id`. Es prüft dieselbe Eignung und die tatsächlichen Originalbytes wie POST, schreibt aber keine Entscheidung.
- `POST /v1/bookings/:id/capital-classification` verlangt ausschließlich `{reason, document_id, expected_fingerprint}`. `reason` enthält 10 bis 2000 Zeichen und nach Rand-Whitespace mindestens 10 Zeichen. `document_id` ist eine UUID, der Fingerprint 64 kleingeschriebene Hexzeichen. Eigentümeraktion, bei Token zusätzlich `write` und `admin`. Erfolg HTTP 201.

GET und POST liefern die Entscheidung mit `id, tenant_id, booking_id, document_id, evidence_id, previous_category, effective_category, source_snapshot, source_hash, reason, created_by, created_at`. `created_by` ist die authentisierte Eigentümer-E-Mail. Der Datenbankguard setzt den tatsächlichen Zeitpunkt. `source_hash` entspricht dem bestätigten `expected_fingerprint`.

### Begrenzter Fall und Nachweis

Nur eine festgeschriebene, noch nicht stornierte manuelle EUR-Entry mit ursprünglichem `exempt-review`, positivem Betrag, Steuer null und mandanteneigenem SKR04 1298 an 2900 ist geeignet. Keine Parent-/Kindgruppe, Invoice-Verknüpfung oder generierte/importierte Buchung. Der vorhandene Nachweis muss `kind:'original'` haben, zum unveränderten Ursprungssnapshot passen und auf das verknüpfte Original desselben Mandanten verweisen. Interne Ausnahmen und reine Erfassungsreviews reichen nicht.

`source_snapshot` Version 1 enthält den vollständigen Originaljournalstand, den unveränderlichen Evidenzstand ohne `content_base64` sowie Konten-IDs, Mandanten, Rahmen und Nummern. Die Originalbytes bleiben unveränderlich in `booking_evidence`, Belegstorage und Export. SHA-256 wird über UTF-8 der PostgreSQL-`jsonb::text`-Darstellung erzeugt. Zeitstempel im Quellsnapshot sind UTC. Der Snapshot wird direkt in SQL gespeichert, ohne verlustbehafteten JSON-Zahlen-/Zeitstempel-Roundtrip durch JavaScript.

Preview und Erstellung verwenden den Journal-Mandantenlock und eine echte Transaktion. Die Erstellung prüft Buchungs- und Steuermonat, lädt die gespeicherten Originalbytes erneut und vergleicht Länge und SHA-256. Der additive SQL-Guard prüft Eignung, Mandantenbeziehungen, Originalnachweis, Snapshot, Hash, Eigentümer und beide Perioden erneut. UPDATE, DELETE und TRUNCATE der Entscheidung sind verboten. Der bestehende Journalguard bleibt aktiv. Die Datenbank erzeugt `capital_classification.db.insert` mit Akteur, Begründung und vollständiger Entscheidung im selben Commit.

409-Codes sind `capital_classification_ineligible`, `capital_classification_exists`, `capital_classification_stale`, `capital_classification_evidence_invalid`, `period_locked` und beim späteren Storno `capital_classification_reverse_unsupported`. Fremde oder unbekannte Buchungen/angeforderte Belege ergeben 404, ungültige UUIDs/Payloads 400, fehlende Berechtigung 401/403.

### Berichte, Anzeige und Wiederherstellung

Normale Booking-Responses für Get/List/Entries behalten `tax_category` unverändert. Zusätzlich liefern sie `effective_tax_category` und `capital_classification_id`. Bei gültiger Entscheidung und erneut gültigen Originalbytes sind das `non-taxable-capital` und die Entscheidungs-ID. Ohne gültige Entscheidung bleiben es die ursprüngliche Kategorie und `null`. Die vollständige Entscheidung bleibt über den separaten GET abrufbar, auch wenn ihre Evidenz später ungültig wird.

UStVA erhält die ursprüngliche `tax_category` in `source_rows`. Zusätzlich steht dort `capital_classification:{valid,decision}`. Eine gültige Entscheidung schließt die Zeile ohne Kennziffer, Umsatz, Steuer oder `booking_count` aus. Eine ungültige Entscheidung bleibt als `invalid_capital_classification` sichtbar. Der Fingerprint enthält Original und gesamte Entscheidung. Alte Abgabeakten bleiben unverändert, neue Folgeversionen nutzen die Entscheidung. SuSa, Bilanz und GuV verwenden weiterhin ausschließlich die unveränderten Journalzeilen.

Fachbackup und Z3 enthalten die Tabelle, ihre zusammengesetzten Fremdschlüssel, Quellsnapshots und vollständige Audit-Historie. Restore stellt Evidenz und Ursprung vor der Entscheidung wieder her und bewahrt alle Original-IDs. Die eigentümergeschützte Restore-Funktion ersetzt keine Struktur-/Hashprüfung. Neue Restore-Auditbeobachtungen sind separat als `restore.capital_classification.db.insert` ausgewiesen. Runtime-Rechte sind nur SELECT/INSERT auf der Entscheidung; kein Restore-Recht.

Generalumkehr allein löst den historischen `exempt-review`-Blocker weiterhin nicht. Der separate erfolgreiche Korrekturlauf ist in `capital-classification-http.pg.spec.ts` nachgewiesen, einschließlich altem und folgendem Filing, unveränderten Geldwirkungen, konkurrierendem POST, SQL-/Rechteprüfungen, realen Originalbytes sowie manipuliertem und erfolgreichem Backup-Replay. Kein produktiver Lauf wurde ausgeführt oder freigegeben.

## Lokaler Nachweis

Die zusätzliche Suite für Kapital-Neubuchungen ist mit der freigegebenen Testreduktion entfernt. `capital-classification-http.pg.spec.ts` bleibt als unveränderte Altfallregression erhalten. Sie nutzt eine eigene neue Datenbank auf dem vorhandenen Docker-Dev-Postgres über `freshFilingsDatabase`, alle SQL-Migrationen, echte Bearer-Authentisierung, Loopback-HTTP, Originaldateien und einen spezifischen Restore. Die Datenbank und ihre Dateien werden danach entfernt, die Entfernung der Datenbank wird geprüft. Kein Baseline-Reset und kein Zugriff auf produktive Finanzdaten.

HTTP, Speicherung, Hashprüfung, Belegbezug, Transaktionen, Authentifizierung und Migrationen werden mit dem tatsächlichen Anwendungscode geprüft. Die Testoriginale sind als synthetische Daten gekennzeichnet. Es ist kein Virenscanner oder Scanner-Testadapter beteiligt.

```sh
env -u DATABASE_URL NODE_ENV=test DOCUMENT_STORAGE=local VA_ISO_DB=postgres://postgres@127.0.0.1:55436/vibeaccounting_dev npm test --workspace apps/api -- --runInBand --watchman=false --runTestsByPath src/bookings/capital-classification-http.pg.spec.ts
```
