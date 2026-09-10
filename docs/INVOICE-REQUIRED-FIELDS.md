# Pflichtangaben für Rechnungen und Vorlagen

Dieser Zusatz zu `CONTRACT.md` unterscheidet Produktpflichten beim Speichern von gesetzlichen Anforderungen bei der Ausstellung. Die Nummern-Ausnahme steht in [INVOICE-TAX-SUPPLEMENTS.md](INVOICE-TAX-SUPPLEMENTS.md), die Monatsbuchhaltung in [INVOICE-SERVICE-PERIODS.md](INVOICE-SERVICE-PERIODS.md). Eine geplante Leistung ist kein Leistungsabschluss.

## Stufen

- **Vorlage:** eigener Kundenbezug mit vollständigem Namen und Anschrift, mindestens eine vollständige Position, ausdrückliche wiederverwendbare Zahlungsvereinbarung und Zeitraumregel je Position. Kein eingefrorener Aussteller, keine Rechnungsnummer, keine festen Ausstellungs- oder Fälligkeitstage.
- **Entwurf:** zusätzlich aktueller geprüfter eigener Firmenkontakt, ausdrücklich gewähltes Rechnungsdatum und echte Zeiträume je Position. Fehlende Steuerkennung ist hier möglich. Vorhandene ungültige Kennungen sind nicht möglich. Der Entwurf erzeugt weder Nummernverbrauch noch Buchung, Archivoriginal oder E-Mail.
- **Finalisierung:** vollständigen tatsächlichen Snapshot vor Nummernvergabe und Buchung erneut prüfen. Format, Geschäftsfall, Kleinbetrag und ausdrücklich bestätigter Nummern-Sonderweg bestimmen die gesetzlichen Anforderungen. Ein Monatsende allein belegt keine Leistung.
- **Versand:** unveränderliches Original und dessen Kontext unter demselben Schreiblock prüfen. Empfänger-E-Mail ist für E-Mail erforderlich, nicht generell für jeden Entwurf. Keine Neuladung geänderter Kontakte in ein bereits eingefrorenes Original. Historische Downloads bleiben zugänglich.

Kundenbezug, Zahlungsvereinbarung und die vollständige Käuferanschrift sind zusätzliche Produktanforderungen auch dort, wo § 33 UStDV weniger Rechnungsangaben fordert. Die Anwendung erklärt eine unvollständige gewöhnliche Rechnung nicht wegen ihrer späteren Ergänzbarkeit für ordnungsgemäß.

## Konkrete Positionen

Jede neue oder geänderte Rechnungsposition verlangt:

```json
{
  "description": "Vereinbarte Septemberpauschale",
  "quantity": "1",
  "unit": "Monat",
  "net_price": 600000,
  "tax_rate": "19",
  "service_period_start": "2026-09-01",
  "service_period_end": "2026-09-30"
}
```

`net_price` ist SCALE=4, hier 60 EUR. Alternativ ist eine ausdrückliche Euro-Eingabe über `net_price_eur` möglich. Beim Bearbeiten den exakten Minor-Unit-Wert senden, nicht zusätzlich dessen gerundete Zwei-Nachkommastellen-Anzeige. Widersprüchliche Preisrepräsentationen sind Fehler.

- Beschreibung und Einheit dürfen nicht leer sein, Menge muss positiv sein.
- Preis null ist nicht Preis 0. Ein ausdrücklich angegebener Preis 0 ist erlaubt; eine fehlende Eingabe wird nicht erfunden.
- Steuersatz ausdrücklich 0, 7 oder 19. `0.19` bedeutet nicht 19 Prozent. Bei 0 ist `tax_exemption_reason` erforderlich. Diese Entwurfsangabe aktiviert keinen neuen steuerfreien Finalisierungsweg.
- Tage sind echte kanonische `YYYY-MM-DD`-Werte, Beginn nicht nach Ende. Unterschiedliche oder zukünftige Zeiträume sind im Entwurf zulässig.
- Kein Ableiten aus Positionstext, Rechnungsdatum oder globalem `delivery_date`.

## Zahlungsvereinbarung

```json
{ "kind": "relative", "anchor": "issue_date", "days": 14 }
```

Relative Fristen rechnen Kalendertage ab Rechnungsdatum. `days` ist ausdrücklich eine ganze Zahl von 0 bis 3650. 0 bedeutet bewusst sofortige Fälligkeit. Die Anwendung setzt nicht still 14 Tage ein und interpretiert keine vorhandene Textnotiz als strukturierte Vereinbarung.

Weitere konkrete Rechnungsvereinbarungen:

```json
{ "kind": "fixed", "due_date": "2026-10-01", "text": "Vereinbarter fester Zahlungstag" }
```

```json
{ "kind": "custom", "text": "Zahlung nach gesonderter Freigabe" }
```

`custom` kann zusätzlich einen ausdrücklich bekannten `due_date` enthalten. Ohne Datum bleibt die kalendarische Fälligkeit unbekannt. Bei relativen Fristen wird nach Änderung des Rechnungsdatums das abgeleitete Fälligkeitsdatum neu berechnet. Ein gleichzeitig mitgesendetes widersprüchliches Datum ist ein Fehler. Ein fester Zahlungstag wird nicht automatisch verschoben. Vorlagen erlauben nur wiederverwendbare relative oder eigene textliche Vereinbarungen ohne feste Tage.

## Bestehende API-Pfade

- `POST /v1/invoices`: `idempotency_key`, `contact_id`, geprüfter `seller_contact_id`, `issue_date`, `payment_terms` und vollständige `items`. Bei genau einem eigenen Firmenkontakt kann der Server die eindeutige eigene Firma auswählen; bei mehreren ist die Auswahl ausdrücklich nötig.
- `PUT /v1/invoices/:id`: `expected_version` aus `draft_version` und die gewünschten Änderungen. Validiert wird der gesamte zusammengeführte Zielzustand, nicht nur das geänderte Feld.
- Bestehende Vorlagenpfade und die Monatskopie folgen [INVOICE-TEMPLATES.md](INVOICE-TEMPLATES.md).
- Rücklesung ergänzt `payment_terms`, `seller_contact_id`, `draft_version`, Einzelperioden und `required_field_issues`. Diagnose verändert keine Daten.

Mandant und Akteur stammen aus der authentisierten Anfrage. Kunde und Aussteller müssen im selben Mandanten verfügbar sein. Unbekannte und fremde Kunden liefern denselben Feldfehler, keine fremden Stammdaten. Aktuelle Kontaktangaben werden nur bei Entwurfsänderungen übernommen. Fachliche Auswahlwerte wie die Steuermethode dürfen nicht durch eine Stammdatenaktualisierung still verschwinden.

## Fehler, Wiederholung und Altbestand

Ungültige vollständige Zielzustände liefern HTTP 422:

```json
{
  "error": "invoice_required_fields",
  "stage": "draft",
  "fields": [
    { "path": "items.0.service_period_end", "code": "required", "message": "Bitte vollständig angeben.", "requirement": "product" }
  ]
}
```

Fehler enthalten Feldpfade und keine geheimen Eingabewerte. Die globale Eingabe-Whitelist bleibt aktiv. Ein veralteter Versionsstand liefert 409. Ein identischer mandantengebundener Idempotenzschlüssel mit identischer Payload liefert das ursprüngliche Objekt; ein abweichender Inhalt liefert 409. Keine automatische Wiederholung bei unklaren Schreibantworten.

Alte unvollständige Entwürfe und Vorlagen bleiben lesbar. Der Benutzer vervollständigt sie bewusst. Eine kleine Änderung oder neue Kopie darf keine neue unvollständige Version erzeugen. Historische Werte werden weder automatisch gelöscht noch fiktiv ergänzt. Referenzierte idempotente Erstellungsaufträge dürfen nicht durch Löschen und späteres Wiederholen unbemerkt eine neue Rechnung erzeugen.

## Fachliche Grundlage und Nachweisgrenze

- [§ 14 UStG](https://www.gesetze-im-internet.de/ustg_1980/__14.html): Rechnungsangaben.
- [§ 33 UStDV](https://www.gesetze-im-internet.de/ustdv_1980/__33.html): Kleinbetragsrechnung bis einschließlich 250 EUR Gesamtbrutto, keine künstliche Aufteilung.
- [§ 31 Abs. 5 UStDV](https://www.gesetze-im-internet.de/ustdv_1980/__31.html): gesonderte Ergänzung.

Dieser Vertrag beschreibt Anforderungen und Bedienung. Ausführungsberichte unterscheiden Kerntests, echte AppModule-Tests, CLI, Browser, Runtime-Rechte und Backup/Restore. Lokale Testdaten und SMTP-/HTTP-Doubles belegen keine produktive Zustellung oder behördliche Annahme.
