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

Listen liefern `{data,total,page,limit}`. Einzelvorlagen liefern `{id,name,contact_id,buyer_snapshot,notes,items,version,idempotency_key,created_at,updated_at}`. Positionsmengen und Steuersätze sind Dezimalstrings; `net_price` ist der exakte Minor-Unit-Wert SCALE=4. Ergänzendes `net_price_eur` ist keine verlustfreie Editierquelle für Preise mit mehr als zwei Nachkommastellen.

### Vorlage speichern und ändern

POST nimmt `{idempotency_key:UUID,name:string,contact_id?:UUID|null,buyer_snapshot?:Record<string,string>,notes?:string,items?:InvoiceItemDto[]}` entgegen. Fehlt der Käufersnapshot, wird er aus dem Kontakt abgeleitet, sofern ein Kontakt ausgewählt wurde. Leere oder unvollständige Muster bleiben speicherbar. Verkäufer-Snapshot, historische Nummern, Rechnungs-/Leistungs-/Fälligkeitsdaten und Versandfreigaben sind keine Vorlagenfelder und werden nicht übernommen.

PUT erlaubt partiell `{name?,contact_id?,buyer_snapshot?,notes?,items?,expected_version:integer}`. Ein veralteter Versionsstand wird mit 409 abgewiesen. Keine still verlorenen Änderungen. Eine Änderung beeinflusst keine bereits erzeugte Rechnung.

### Entwurf bewusst erzeugen

POST `/:id/drafts` verlangt `{idempotency_key:UUID,expected_version:integer,month:'YYYY-MM',seller_contact_id:UUID,issue_date:'YYYY-MM-DD',delivery_date:'YYYY-MM-DD',due_date:'YYYY-MM-DD'}`. Monat und tatsächliche Daten werden ausdrücklich angegeben, nicht aus historischen Vorlagenwerten oder dem aktuellen Tag übernommen. Verkäuferkontakt muss die eigene Firma desselben Mandanten sein. Der Entwurf erhält deren aktuellen Stammdaten-Snapshot, nicht die Daten eines fremden Musterausstellers.

`[MONAT JAHR]` in Positionsbeschreibung und Notiz wird durch den deutschen Monatsnamen und das Jahr ersetzt. Beispiel: `2026-09` ergibt `September 2026`. Jeder neue Vorgang kopiert die Daten mit eigenen Rechnungs- und Positions-IDs. Die Antwort entspricht der regulären Rechnung mit `source_template_id`, `template_month` und `idempotency_key`. Die bestehende serverseitige Finalisierungsprüfung bleibt verbindlich, insbesondere für unvollständige Angaben und Platzhalter.

### Unklare Schreibantworten

Vorlagenkopien behalten ihre Herkunft und den ursprünglichen Idempotenzschlüssel dauerhaft. Ein daraus erzeugter Entwurf kann deshalb bearbeitet oder storniert, aber nicht gelöscht werden. Das verhindert, dass ein später wiederholter Auftrag nach einer Löschung unbemerkt eine neue Rechnung erzeugt. Auch Vorlagen haben keinen DELETE-Endpunkt.

Bei POST führt derselbe mandantengebundene Idempotenzschlüssel mit identischer Payload zum ursprünglichen Ergebnis, auch nach späterer Vorlagenänderung. Eine andere Payload mit demselben Schlüssel wird mit 409 abgewiesen. Entwurfschlüssel gelten mandantenweit für diese Aktion. Web und CLI führen keine blinden automatischen Schreibwiederholungen aus. Sie lesen die Vorlage beziehungsweise die Entwurfliste autoritativ zurück. Bei PUT dienen ID und Version der Klärung.

Offene Web-Schreibvorgänge behalten Payload und Schlüssel über einen Reload im selben Tab. Vor Wiederaufnahme und Bestätigung prüft der Client die aktuelle Benutzer- und Mandantenidentität mit einer frischen Sessionabfrage. Ein Kontowechsel, eine nicht prüfbare Anmeldung oder ein alter Vorgang ohne Identitätszuordnung erlaubt keine Wiederholung und löscht den unklaren ursprünglichen Auftrag nicht. Nach POST bestätigt die Weboberfläche nur den vollständig passenden Vorlageninhalt, nicht allein eine passende ID. Ein PUT-Konflikt verlangt das bewusste Neuladen des aktuellen Stands; das ist keine Bestätigung der verworfenen lokalen Änderung.

Vorlagen und Herkunftsbeziehungen gehören zum Fachbackup und zum geprüften Wiederherstellungsweg. Neue Tabellen erhalten dieselben explizit geprüften Runtime-Rechte wie bestehende Fachressourcen. Historische finalisierte Rechnungssnapshots und archivierte Originalbytes bleiben unverändert.

## Bedienung

Nettopreise sind wie bei normalen Rechnungspositionen nicht negativ. Ein bereits rabattierter Endpreis bleibt unverändert; den Rabatt erläutert der Positionstext. Der Starter-Musterfall verwendet 30,00 EUR netto, keine zusätzliche negative Rabattposition.

Web bietet Vorlagen aus bestehenden Rechnungsentwürfen sowie eine eigene Vorlagenverwaltung. Neue Entwürfe verlangen Monat, Rechnungsdatum, Leistungsdatum, Fälligkeit und bewusste Verkäuferauswahl. Keine automatische Festschreibung oder Zustellung.

CLI bietet `invoice-templates`, `invoice-template show|add|update|create-draft|drafts`. Schreibbefehle dokumentieren ihre Pflichtfelder, Idempotenz und Readback im generierten Katalog. Preise und mehrzeilige Positionen können über JSON exakt übertragen werden. Autorisierung und private Instanzkonfiguration folgen dem bestehenden CLI-Kontrakt.

## Freigabegrenze

Dieser Auftrag autorisiert Implementierung und isolierte lokale Prüfung. Er autorisiert weder Produktionsmigrationen noch Deployment noch Änderungen an den vier produktiv hinterlegten Musterentwürfen. Historische und steuerliche Einzelfallprüfungen werden durch die Vorlagenfunktion nicht ersetzt.
