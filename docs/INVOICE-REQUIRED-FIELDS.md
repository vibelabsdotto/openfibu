# Pflichtangaben für Rechnungen und Vorlagen

Dieser Zusatz zu `CONTRACT.md` unterscheidet Produktpflichten beim Speichern von gesetzlichen Anforderungen bei der Ausstellung. Die Nummern-Ausnahme steht in [INVOICE-TAX-SUPPLEMENTS.md](INVOICE-TAX-SUPPLEMENTS.md), die Monatsbuchhaltung in [INVOICE-SERVICE-PERIODS.md](INVOICE-SERVICE-PERIODS.md). Eine geplante Leistung ist kein Leistungsabschluss.

## Stufen

- **Vorlage:** eigener Kundenbezug mit vollständigem Namen und Anschrift, mindestens eine vollständige Position, ausdrückliche wiederverwendbare Zahlungsvereinbarung und Zeitraumregel je Position. Kein eingefrorener Aussteller, keine Rechnungsnummer, keine festen Ausstellungs- oder Fälligkeitstage.
- **Entwurf:** speicherbarer, auch unvollständiger Arbeitsstand. Fehlender Empfänger, fehlende Daten, Preise oder Positionsteile bleiben fehlend. Vorhandene Werte müssen dem jeweiligen Format entsprechen; eine fehlende Eingabe ist kein erfundener Nullbetrag. Die Oberfläche und die PDF-Vorschau kennzeichnen den Stand als Entwurf. Kein Nummernverbrauch, keine Buchung, kein Archivoriginal und keine E-Mail.
- **Finalisierung:** vollständigen tatsächlichen Snapshot vor Nummernvergabe und Buchung erneut prüfen. Format, Geschäftsfall, Kleinbetrag und ausdrücklich bestätigter Nummern-Sonderweg bestimmen die gesetzlichen Anforderungen. Ein Monatsende allein belegt keine Leistung.
- **Versand:** unveränderliches Original und dessen Kontext unter demselben Schreiblock prüfen. Empfänger-E-Mail ist für E-Mail erforderlich, nicht generell für jeden Entwurf. Keine Neuladung geänderter Kontakte in ein bereits eingefrorenes Original. Historische Downloads bleiben zugänglich.

Ein gespeicherter Kundenkontakt ist für frei erfasste Rechnungsanschriften nicht erforderlich. Gesetzlich notwendige Käuferangaben werden beim Ausstellen geprüft; die zulässige Kleinbetragsausnahme wird dabei berücksichtigt. Ein eindeutiger eigener Firmenkontakt wird automatisch verwendet, bei mehreren Ausstellern wird nicht geraten. Die Anwendung erklärt einen internen Entwurf oder eine unvollständige gewöhnliche Rechnung nicht wegen ihrer späteren Ergänzbarkeit für ordnungsgemäß.

## Konkrete Positionen

Eine vollständig erfasste Position kann eigene Leistungsdaten enthalten:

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

- Beim Ausstellen müssen Titel oder Beschreibung, Einheit und eine positive Menge vorliegen. Leere Angaben sind im Entwurf möglich.
- Preis null ist nicht Preis 0. Ein ausdrücklich angegebener Preis 0 ist erlaubt; eine fehlende Eingabe wird nicht erfunden.
- Ein angegebener Steuersatz ist 0, 7 oder 19. `0.19` bedeutet nicht 19 Prozent. Die bewusste Wahl einer Nullsteuerregel synchronisiert die Positionssteuersätze in der Oberfläche. Ein gemeinsamer Befreiungsgrund genügt für Positionen ohne abweichenden eigenen Grund. Diese Entwurfsangabe aktiviert keinen neuen steuerfreien Finalisierungsweg.
- Tage sind echte kanonische `YYYY-MM-DD`-Werte, Beginn nicht nach Ende. Unterschiedliche oder zukünftige Zeiträume sind im Entwurf zulässig.
- Ohne abweichende Positionsdaten gilt das ausdrücklich gewählte globale `delivery_date` oder der globale Zeitraum `service_period_start`/`service_period_end`. Das gilt auch für später hinzugefügte Positionen. Keine Ableitung aus Positionstext oder Rechnungsdatum. Ein Datum bestätigt keinen tatsächlichen Leistungsabschluss.

## Angaben zum Unternehmen

Welche Angaben ein Geschäftsbrief braucht, steht je Form in `letterhead` des Katalogs. `apps/api/src/legal-forms/letterhead.ts` setzt sie für Rechnungen, Angebote, Mahnungen und E-Mails zusammen:

- Rechtsform im Firmennamen, Sitz, Register mit Gericht und Nummer, Geschäftsführung, Vorstand, Vorsitz des Aufsichtsrats, Name des Inhabers, je nach Form.
- Bei einer Gesellschaft als Vollhafter deren eigene Angaben aus dem verknüpften Kontakt, zum Beispiel bei GmbH & Co. KG.
- „in Gründung“ und „in Liquidation“, bei Aktiengesellschaften „in Abwicklung“.
- Rechtsgrundlagen: § 35a GmbHG, § 80 AktG, § 25a GenG, §§ 37a, 125, 177a HGB, § 7 Abs. 3 und § 8 Abs. 4 PartGG; je Form steht sie in `letterhead.basis`.

Der Entwurf friert die Angaben in `seller_snapshot.letterhead` ein; ausgestellte Rechnungen behalten ihren Stand. E-Mails und Mahnungen nehmen den aktuellen Stand. Fehlendes meldet `letterhead_missing` am Entwurf. Es sperrt das Ausstellen nicht, weil diese Angaben keine Rechnungsangaben nach § 14 UStG sind. Ohne Profil bleibt die bisherige Fußzeile.

## Rechnung als Kleinunternehmer

Nach [§ 34a UStDV](https://www.gesetze-im-internet.de/ustdv_1980/__34a.html) braucht die Rechnung einen Hinweis auf die Steuerbefreiung und kein E-Format. OpenFibu setzt „Steuerfrei nach § 19 UStG (Kleinunternehmer).“, alle Positionen stehen auf 0 %. Ausstellen geht als ZUGFeRD und XRechnung (Kategorie `E`, Hinweis als Befreiungsgrund BT-120) oder PDF in EUR. Die PDF-Grenze von 250 € und der Stichtag 31.12.2026 gelten hier nicht.

[§ 19 Abs. 1 UStG](https://www.gesetze-im-internet.de/ustg_1980/__19.html) befreit nur Umsätze, die in Deutschland ausgeführt werden (§ 1 Abs. 1 Nr. 1 UStG). Bei Kunden im Ausland verlangt das Ausstellen deshalb die ausdrückliche Angabe `document_settings.place_of_supply: "domestic"`. Sie wird nie aus dem Land abgeleitet und beim Wechsel des Kunden im Web gelöscht. Dienstleistungen an Unternehmen im Ausland werden dort ausgeführt (§ 3a Abs. 2 UStG) und sind nicht unterstützt (`small_business_abroad_unsupported`): Die EU-Reverse-Charge-Rechnung bucht in die Zusammenfassende Meldung, die Kleinunternehmer nicht abgeben (§ 18a Abs. 4 UStG). Ebenso offen: § 19a UStG in anderen EU-Staaten.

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

- `POST /v1/invoices`: `idempotency_key` bleibt erforderlich. Rechnungsangaben dürfen im Entwurf unvollständig sein. Angegebene Kunden- und Ausstellerreferenzen werden weiterhin mandantengebunden geprüft. Bei genau einem eigenen Firmenkontakt kann der Server die eindeutige eigene Firma auswählen; bei mehreren ist die Auswahl vor dem Ausstellen ausdrücklich nötig.
- `PUT /v1/invoices/:id`: `expected_version` aus `draft_version` und die gewünschten Änderungen. Validiert wird der gesamte zusammengeführte Zielzustand, nicht nur das geänderte Feld.
- Bestehende Vorlagenpfade und die Monatskopie folgen [INVOICE-TEMPLATES.md](INVOICE-TEMPLATES.md).
- Rücklesung ergänzt `payment_terms`, `seller_contact_id`, `draft_version`, Einzelperioden und `required_field_issues`. Diagnose verändert keine Daten.

Mandant und Akteur stammen aus der authentisierten Anfrage. Kunde und Aussteller müssen im selben Mandanten verfügbar sein. Unbekannte und fremde Kunden liefern denselben Feldfehler, keine fremden Stammdaten. Aktuelle Kontaktangaben werden nur bei Entwurfsänderungen übernommen. Fachliche Auswahlwerte wie die Steuermethode dürfen nicht durch eine Stammdatenaktualisierung still verschwinden.

## Fehler, Wiederholung und Altbestand

Ungültig formatierte oder widersprüchliche Angaben liefern HTTP 422. Bloße Unvollständigkeit ist beim Entwurf kein Speicherfehler. Beispiel eines ungültigen Datums:

```json
{
  "error": "invoice_required_fields",
  "stage": "draft",
  "fields": [
    { "path": "items.0.service_period_end", "code": "invalid", "message": "Bitte ein gültiges Datum angeben.", "requirement": "product" }
  ]
}
```

Fehler enthalten Feldpfade und keine geheimen Eingabewerte. Die globale Eingabe-Whitelist bleibt aktiv. Ein veralteter Versionsstand liefert 409. Ein identischer mandantengebundener Idempotenzschlüssel mit identischer Payload liefert das ursprüngliche Objekt; ein abweichender Inhalt liefert 409. Keine automatische Wiederholung bei unklaren Schreibantworten.

Alte unvollständige Entwürfe und Vorlagen bleiben lesbar. Der Benutzer vervollständigt sie bewusst. Entwürfe dürfen auch zwischenzeitlich unvollständig gespeichert werden; Vorlagen behalten ihre eigenen Anforderungen. Historische finale Werte werden weder umgeschrieben noch fiktiv ergänzt. Referenzierte idempotente Erstellungsaufträge dürfen nicht durch Löschen und späteres Wiederholen unbemerkt eine neue Rechnung erzeugen.

## Fachliche Grundlage und Nachweisgrenze

- [§ 14 UStG](https://www.gesetze-im-internet.de/ustg_1980/__14.html): Rechnungsangaben.
- [§ 33 UStDV](https://www.gesetze-im-internet.de/ustdv_1980/__33.html): Kleinbetragsrechnung bis einschließlich 250 EUR Gesamtbrutto, keine künstliche Aufteilung.
- [§ 31 Abs. 5 UStDV](https://www.gesetze-im-internet.de/ustdv_1980/__31.html): gesonderte Ergänzung.

Dieser Vertrag beschreibt Anforderungen und Bedienung. Ausführungsberichte unterscheiden Kerntests, echte AppModule-Tests, CLI, Browser, Runtime-Rechte und Backup/Restore. Lokale Testdaten und SMTP-/HTTP-Doubles belegen keine produktive Zustellung oder behördliche Annahme.
