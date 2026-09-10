# Rechnungsvorlagen

Beauftragter Zusatz zu `CONTRACT.md`. Vorlagen sind benannte, kundenbezogene Arbeitsdaten, keine Rechnungen. Speichern und Verwenden einer Vorlage löst weder Finalisierung, Nummernvergabe, Buchung, offene Forderung noch E-Mail-Versand aus. Keine automatische Rechnungsserie.

## Daten und API

Alle Endpunkte sind authentisiert und mandantengebunden. Lese-/Schreibrechte entsprechen Rechnungs-CRUD. Referenzen dürfen keinen fremden Mandanten erreichen. Änderungen und Audit werden transaktional gespeichert.

| Methode | Pfad | Inhalt |
| --- | --- | --- |
| GET | `/v1/invoice-templates` | Paginierte Liste, `search`, optional `contact_id`, `page`, `limit` maximal 100 |
| GET | `/v1/invoice-templates/:id` | Einzelvorlage |
| POST | `/v1/invoice-templates` | Neue Vorlage mit explizitem `idempotency_key` |
| PUT | `/v1/invoice-templates/:id` | Partielle Änderung mit `expected_version` |
| GET | `/v1/invoice-templates/:id/drafts` | Paginierte erzeugte Rechnungen mit Herkunft, Monat und Idempotenzschlüssel |
| POST | `/v1/invoice-templates/:id/drafts` | Unabhängigen Rechnungsentwurf erzeugen |

Listen liefern `{data,total,page,limit}`. Einzelvorlagen liefern `{id,name,contact_id,buyer_snapshot,notes,items,payment_terms,required_field_issues,version,idempotency_key,created_at,updated_at}`. Positionsmengen und Steuersätze sind Dezimalstrings; `net_price` ist der exakte Minor-Unit-Wert SCALE=4. Ergänzendes `net_price_eur` ist keine verlustfreie Editierquelle für Preise mit mehr als zwei Nachkommastellen.

### Vorlage speichern und ändern

POST verlangt `{idempotency_key:UUID,name:string,contact_id:UUID,payment_terms,items[]}` und erlaubt `notes`. Kunde und vollständige Käuferdaten stammen aus dem aktuellen mandantengebundenen Kontakt. Neue leere oder unvollständige Muster werden mit feldbezogenem HTTP 422 abgewiesen. Jede Position braucht vollständige Leistungs-/Preis-/Steuerangaben und eine `service_period`-Regel. Verkäufer-Snapshot, historische Nummern, feste Rechnungs-/Fälligkeitstage und Versandfreigaben sind keine Vorlagenfelder. Die verbindliche Stufenmatrix steht in [INVOICE-REQUIRED-FIELDS.md](INVOICE-REQUIRED-FIELDS.md).

PUT erlaubt partiell `{name?,contact_id?,notes?,items?,payment_terms?,expected_version:integer}`. Der gesamte zusammengeführte Zielzustand muss vollständig sein. Ein veralteter Versionsstand wird mit 409 abgewiesen. Keine still verlorenen Änderungen. Eine Änderung beeinflusst keine bereits erzeugte Rechnung. Alte unvollständige Vorlagen bleiben lesbar, benötigen vor ihrer nächsten Änderung oder Verwendung aber eine bewusste vollständige Reparatur.

### Entwurf bewusst erzeugen

POST `/:id/drafts` verlangt `{idempotency_key:UUID,expected_version:integer,month:'YYYY-MM',seller_contact_id:UUID,issue_date:'YYYY-MM-DD'}`. `payment_terms` kann ausdrücklich für diesen Entwurf abweichen. `service_periods` kann genau einen vollständigen tatsächlichen Zeitraum pro Position enthalten. Sonst werden Regeln `{kind:'month',offset:integer}` anhand des bewusst gewählten Monats aufgelöst; `{kind:'explicit'}` verlangt tatsächliche Tage. Monat und Rechnungsdatum werden nicht aus historischen Vorlagenwerten oder dem aktuellen Tag übernommen. Ein globales `delivery_date` ist optional und wird nicht erfunden. `due_date` folgt der strukturierten Zahlungsvereinbarung; ein widersprüchlich mitgesendeter Tag ist ein Fehler. Verkäuferkontakt muss die eigene Firma desselben Mandanten sein. Der Entwurf erhält deren aktuellen Stammdaten-Snapshot.

`[MONAT JAHR]` verwendet bei einer Position innerhalb eines Monats deren tatsächlichen Zeitraum, auch bei einem Offset zum gewählten Monat. Bei monatsübergreifenden Positionen und in der globalen Notiz gilt der bewusst gewählte Vorlagenmonat. Beispiel: Vorlagenmonat `2026-01` und Positionsoffset `-1` ergibt `Dezember 2025` und Zeitraum 01.12. bis 31.12.2025. Jeder neue Vorgang kopiert die Daten mit eigenen Rechnungs- und Positions-IDs. Die Antwort entspricht der regulären Rechnung mit `source_template_id`, `template_month` und `idempotency_key`. Eine Zeitraumauflösung bestätigt keinen Leistungsabschluss. Die serverseitige Finalisierungsprüfung bleibt verbindlich.

### Unklare Schreibantworten

Vorlagenkopien behalten ihre Herkunft und den ursprünglichen Idempotenzschlüssel dauerhaft. Ein daraus erzeugter Entwurf kann deshalb bearbeitet oder storniert, aber nicht gelöscht werden. Das verhindert, dass ein später wiederholter Auftrag nach einer Löschung unbemerkt eine neue Rechnung erzeugt. Auch Vorlagen haben keinen DELETE-Endpunkt.

Bei POST führt derselbe mandantengebundene Idempotenzschlüssel mit identischer Payload zum ursprünglichen Ergebnis, auch nach späterer Vorlagenänderung. Eine andere Payload mit demselben Schlüssel wird mit 409 abgewiesen. Entwurfschlüssel gelten mandantenweit für diese Aktion. Web und CLI führen keine blinden automatischen Schreibwiederholungen aus. Sie lesen die Vorlage beziehungsweise die Entwurfliste autoritativ zurück. Bei PUT dienen ID und Version der Klärung.

Offene Web-Schreibvorgänge behalten Payload und Schlüssel über einen Reload im selben Tab. Vor Wiederaufnahme und Bestätigung prüft der Client die aktuelle Benutzer- und Mandantenidentität mit einer frischen Sessionabfrage. Ein Kontowechsel, eine nicht prüfbare Anmeldung oder ein alter Vorgang ohne Identitätszuordnung erlaubt keine Wiederholung und löscht den unklaren ursprünglichen Auftrag nicht. Nach POST bestätigt die Weboberfläche nur den vollständig passenden Vorlageninhalt, nicht allein eine passende ID. Ein PUT-Konflikt verlangt das bewusste Neuladen des aktuellen Stands; das ist keine Bestätigung der verworfenen lokalen Änderung.

Vorlagen und Herkunftsbeziehungen gehören zum Fachbackup und zum geprüften Wiederherstellungsweg. Neue Tabellen erhalten dieselben explizit geprüften Runtime-Rechte wie bestehende Fachressourcen. Historische finalisierte Rechnungssnapshots und archivierte Originalbytes bleiben unverändert.

## Bedienung

Nettopreise sind wie bei normalen Rechnungspositionen nicht negativ. Ein bereits rabattierter Endpreis bleibt unverändert; den Rabatt erläutert der Positionstext. Der Starter-Musterfall verwendet 30,00 EUR netto, keine zusätzliche negative Rabattposition.

Web bietet Vorlagen aus bestehenden Rechnungsentwürfen sowie eine eigene Vorlagenverwaltung. Neue Entwürfe verlangen den bewussten Monat, Rechnungsdatum, vollständige Einzelperioden, Zahlungsvereinbarung und Verkäuferauswahl. Fälligkeit wird passend zur Vereinbarung angezeigt, nicht still auf 14 Tage gesetzt. Keine automatische Festschreibung oder Zustellung.

CLI bietet `invoice-templates`, `invoice-template show|add|update|create-draft|drafts`. Schreibbefehle dokumentieren ihre Pflichtfelder, Idempotenz und Readback im generierten Katalog. Preise und mehrzeilige Positionen können über JSON exakt übertragen werden. Autorisierung und private Instanzkonfiguration folgen dem bestehenden CLI-Kontrakt.

## Freigabegrenze

Dieser Auftrag autorisiert Implementierung und isolierte lokale Prüfung. Er autorisiert weder Produktionsmigrationen noch Deployment noch Änderungen an den vier produktiv hinterlegten Musterentwürfen. Historische und steuerliche Einzelfallprüfungen werden durch die Vorlagenfunktion nicht ersetzt.
