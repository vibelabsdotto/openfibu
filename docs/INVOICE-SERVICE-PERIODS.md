# Monatliche Leistungen und Zahlungen

Zusatz zu `CONTRACT.md` für ausdrücklich bestätigte, separat vereinbarte monatliche Inlandsleistungen. Strukturierte Entwürfe und Vorlagen folgen [INVOICE-REQUIRED-FIELDS.md](INVOICE-REQUIRED-FIELDS.md). Der vorhandene PDF-/Logo-Renderer wird nicht neu gestaltet.

## Unterstützter Fall

EUR, Inland, 19 Prozent Umsatzsteuer, Sollversteuerung, SKR04. Verkäufer und Käufer gehören zum gewöhnlichen deutschen Inlandsfall. Jede Position hat ihren tatsächlichen vereinbarten Monatszeitraum und Preis. Auch ein vereinbarter voller Pauschalpreis für einen angefangenen Monat bleibt unverändert. Keine automatische Preisproration, Beschreibungsauswertung oder künstliche Rechnungsaufteilung.

Ausstellung, Zeitraum, nachgewiesener Abschluss und Bankdatum sind getrennte Werte:

1. Die Ausstellung einer Zahlungsanforderung für eine noch unerbrachte Leistung erzeugt keinen vorzeitigen Erlös und keine bereits realisierte Hauptbuchforderung.
2. Eine belegte Zahlung vor Abschluss erzeugt erhaltene Vorauszahlung und fällige Umsatzsteuer aus der tatsächlichen Vereinnahmung.
3. Ein ausdrücklich belegter Abschluss realisiert die vereinbarte Leistung am tatsächlichen vereinbarten Periodenende. Bereits gebuchte Vorauszahlung und Steuer werden verrechnet, nicht doppelt gebucht.
4. Zahlung nach Abschluss gleicht die Forderung aus. Keine zweite Erlös- oder Steuererfassung.

Ein abgelaufener Zeitraum ist keine Bestätigung. Es gibt keinen automatischen Abschluss durch einen Scheduler. Eine überfällige, nicht bestätigte Monatsleistung bleibt als Sperrgrund in der steuerlichen Vorbereitung sichtbar.

## Bewusste Finalisierung

Bestehender Endpunkt `POST /v1/invoices/:id/finalize` mit `format: 'pdf'`, `business_case: 'domestic-standard'` und `recipient_consent: true`. Der zusätzliche Monatsauftrag ist ausdrücklich:

```json
{
  "monthly_services": {
    "idempotency_key": "33333333-3333-4333-8333-333333333333",
    "domestic_monthly_service_confirmed": true,
    "separately_agreed_periods_confirmed": true,
    "evidence": {
      "document_id": "22222222-2222-4222-8222-222222222222",
      "reason": "Vereinbarung und einzelne Monatsentgelte ausdrücklich geprüft"
    },
    "completed_items": []
  }
}
```

`completed_items` enthält nur tatsächlich abgeschlossene Positionen. Jeder Eintrag hat `item_id`, eigenen `idempotency_key` und `evidence`. Das Abschlussdatum stammt aus dem gespeicherten Positionszeitraum. Bei einer August-/September-Rechnung kann August mit Beleg abgeschlossen und September noch laufend sein. Die Rechnung wird deshalb weder rückdatiert noch in zwei künstliche Belege geteilt.

Der Server verweist auf den gespeicherten Beleg des eigenen Mandanten mit Pfad, SHA-256 und Größe. Die Datei selbst liegt im Dokumentenspeicher und wird beim Hochladen und beim Ausliefern geprüft. Öffentliche Eingaben dürfen keine Dateiinhalte, Akteur- oder Mandantenbehauptung enthalten.

Nummer, unveränderliches Archiv, Registrierung, belegte Anfangsabschlüsse, Journal und Audit entstehen atomar. Der Monatswriter **ersetzt** den bisherigen Rechnungswriter für diesen Weg. Er läuft nicht zusätzlich. Finalisieren sendet keine E-Mail. Der bestehende getrennte Versand verwendet das archivierte Original unverändert.

Kleinbetragsrechnungen dürfen im zulässigen Fall ohne Steuerkennung ausgestellt werden. Vorhandene ungültige Steuerkennungen, fehlende andere Pflichtangaben oder fehlende Zustimmung bleiben Fehler. Oberhalb der Kleinbetragsgrenze gelten die bisherigen Form- und Übergangsgrenzen. Es wird keine zusätzliche XRechnung-Freigabe erteilt.

## Ereignisse und Rücklesung

`GET /v1/invoices/:id/service-ledger` liefert `{contract,state,events}`. Rechnungsdaten kennzeichnen eine Registrierung mit `monthly_service`. Vertragsdaten, ursprüngliche Preise und Archivtotale bleiben unverändert.

`POST /v1/invoices/:id/service-events` verlangt:

- `idempotency_key` als UUID,
- `command` als unten beschriebenes Ereignis,
- `evidence: {document_id, reason}`,
- `source_bank_id` nur für Zahlung oder tatsächliche Rückzahlung.

Ereignisformen:

```json
{ "type": "receipt", "date": "2026-09-15", "allocations": [{ "item_id": "11111111-1111-4111-8111-111111111111", "gross": 714000 }] }
```

```json
{ "type": "complete", "item_id": "11111111-1111-4111-8111-111111111111", "date": "2026-09-30", "completed_confirmed": true }
```

```json
{ "type": "cancel", "item_id": "11111111-1111-4111-8111-111111111111", "date": "2026-09-20", "nonperformance_confirmed": true }
```

```json
{ "type": "refund", "item_id": "11111111-1111-4111-8111-111111111111", "source_event_id": "44444444-4444-4444-8444-444444444444", "date": "2026-09-21", "gross": 714000 }
```

`gross` ist ein exakter SCALE=4-Minor-Unit-Betrag auf Centgrenze. Datum und Betrag müssen zur echten verknüpften EUR-Bankbewegung passen. Allokationen müssen den ganzen Bankbetrag erklären. Keine erratene Teilzahlungszuordnung, kein Wiederverwenden einer bereits zugeordneten oder eigenständig kontierten Bankbewegung. Ein Bankkopf allein ist kein zusätzlicher Buchungssatz.

Der bestehende `POST /v1/invoices/:id/payments` nutzt für registrierte Monatsrechnungen dieselbe Receipt-Engine. Er nimmt zusätzlich `idempotency_key`, `source_bank_id`, `evidence` und `allocations` an. `paid_at` benennt das tatsächliche Bankdatum; ein angegebener Gesamtbetrag muss zur Allokation passen. Es entsteht nur eine historische `invoice_payments`-Zeile.

Alle Monatsmutationen benötigen den aktuellen Eigentümer, bei Token zusätzlich `write` und `admin`. Das gilt auch beim bestehenden Payments-Endpunkt. Periodensperren und Mandantentrennung gelten unabhängig vom gewählten Client. Gleicher Schlüssel und gleiche Payload liefern das gespeicherte Ereignis; andere Payload liefert einen Konflikt. Es gibt keine blinde automatische Wiederholung.

## Ausfall und Rückzahlung

Unterstützt ist die vollständige Nichterbringung einer einzelnen noch nicht realisierten Position, auch innerhalb einer Mischrechnung. Nicht gezahlte angeforderte Beträge fallen weg. Bereits erhaltene Beträge werden als Bruttorückzahlungsverpflichtung ausgewiesen. Die historische Zahlung ist damit noch nicht zurückgezahlt.

Erst die belegte tatsächliche Rückzahlung mit Bezug auf das ursprüngliche Receipt-Ereignis verringert Bank, Verpflichtung und die zugehörige Umsatzsteuer. Teilrückzahlungen sind bis zum noch offenen Betrag der ursprünglichen Zahlung möglich. Originalrechnung und historische Zahlung werden weder gelöscht noch überschrieben. Allgemeiner Ganzrechnungsstorno und alter Refundwriter sind für Monatsregistrierungen kein alternativer Zugang.

## Konten und Berichte

Fester SKR04-Vertrag je Registrierung:

- Forderung `10000`, Erlös `4400`, erhaltene Vorauszahlung `3272`.
- Fällige Umsatzsteuer `3806`.
- Noch nicht ausübbarer Korrektur-/Verrechnungsbetrag `1300`.
- Bruttorückzahlungsverpflichtung `3500`.
- Bank aus dem tatsächlichen dokumentierten Bankkopf und seiner Kontenzuordnung.

Vorhandene Konten werden nicht still umklassifiziert. Fehlende notwendige Konten sperren den Vorgang. Neue Konten müssen über den geprüften Seed-/Migrationsweg verfügbar werden.

SuSa, Bilanz und GuV lesen die echten Journalpaare. UStVA und Abgabeakten addieren die unveränderlichen monatlichen Steuerfakten genau einmal und binden Vertrag, Ereignisfolge und Sperrgründe in den Fingerprint ein. Die Steuerfakten sind keine fingierten zusätzlichen Buchungszeilen. Jahres- und Quartalsgrenzen folgen den jeweiligen tatsächlichen Buchungs-/Steuertagen, nicht dem Rechnungsdatum. Der bisherige offizielle UStVA-Formumfang wird durch diese Ergänzung nicht auf neue Jahre erweitert.

Fachbackup und Z3 müssen Verträge, Ereignisse, Zahlungen, Bankköpfe, Belege und Buchungsverweise gemeinsam erfassen. Ein leerer Export beweist keine Wiederherstellung; der lokale Nachweis muss eine vollständige historische Ereignisfolge unter aktiven Guards zurückspielen.

## Ausdrückliche Grenzen

Nicht umgesetzt sind Istversteuerung dieses Monatswegs, andere Steuersätze oder gemischte Steuersätze, Fremdwährung, grenzüberschreitende Fälle, allgemeine Projektabschläge, Überzahlung, Zahlung vor Rechnungsausstellung, Verrechnung ohne Bankbewegung, nur teilweise erbrachte Leistung innerhalb einer Position, Preisminderung nach Realisierung oder historische Umklassifizierung bereits gebuchter Altbelege.

Die Kombination mit `pending_tax` ist ausschließlich über den ausdrücklichen [Kombinationsvertrag](INVOICE-MONTHLY-PENDING-TAX.md) vorgesehen. `pending_tax.service_scope:'monthly_services'` erfordert den bestehenden Monatsauftrag samt dessen Belegen. Die Einzelzeitraumfelder und eine Gesamtabschlussbestätigung sind dabei unzulässig. Nur `completed_items` bestätigt tatsächlich abgeschlossene Einzelpositionen. Die echte Monatsregistrierung bleibt bei allen historischen Mutationen Voraussetzung; ein bloßes JSON-Kennzeichen ist keine Freigabe. Eine reine Nummernergänzung darf weder eine Monatsregistrierung noch eine Buchung auslösen.

Das sind Grenzen dieser Implementierung, keine Behauptung, solche Fälle seien gesetzlich generell unzulässig. Lokale Tests sind keine Produktionsmigration, kein echter Versand und keine ELSTER-Abgabe.

## Fachliche Quellen

- [§ 13 UStG](https://www.gesetze-im-internet.de/ustg_1980/__13.html): Leistung, Teilleistung und vor Leistung vereinnahmtes Entgelt.
- [§ 14 UStG](https://www.gesetze-im-internet.de/ustg_1980/__14.html): Rechnung und Pflichtangaben.
- [§ 33 UStDV](https://www.gesetze-im-internet.de/ustdv_1980/__33.html): Kleinbetragsrechnung.
- [§ 252 HGB](https://www.gesetze-im-internet.de/hgb/__252.html): Realisation und zeitliche Zuordnung.
