# Monatsrechnungen mit beantragter Steuerkennung

Verbindliche Ergänzung zu [CONTRACT.md](CONTRACT.md), [Monatsleistungen](INVOICE-SERVICE-PERIODS.md) und [Nummernergänzung](INVOICE-TAX-SUPPLEMENTS.md). Dieser Vertrag ersetzt ausschließlich die bisherige Sperre ihrer Kombination. Er ist kein Nachweis einer produktiven Freigabe oder der tatsächlichen Leistungserbringung.

## Enger Umfang und fachliche Einordnung

Eine Rechnung darf abgeschlossene und noch laufende, gesondert vereinbarte Monatsleistungen gemeinsam ausweisen. Der kombinierte Produktweg ist auf gewöhnliche steuerpflichtige deutsche B2B-Leistungen, EUR, 19 Prozent Umsatzsteuer, Sollversteuerung und SKR04 beschränkt. Die volle Pauschale eines begonnenen Monats muss tatsächlich vereinbart sein. Keine automatische anteilige Kürzung und keine künstliche Aufteilung zur Unterschreitung der Kleinbetragsgrenze.

Rabatte sind im Monatsweg nicht unterstützt. Monatsleistungen buchen je Leistung und Monat aus dem ungekürzten Positionsnetto; wie sich ein Positions- oder Gesamtrabatt auf Monate, Vorauszahlungen und Erstattungen verteilt, ist fachlich noch nicht entschieden. Die Finalisierung mit `monthly_services` lehnt einen Rabatt deshalb mit `422 invoice_required_fields` ab (`stage: finalization`, `code: unsupported`, Pfad `document_settings.discount` bzw. `items.N.discount`). Die Prüfung läuft in derselben Transaktion vor Vertrag, Ereignis und Buchung; Nummer, PDF und Archiv werden zurückgerollt. Eine Rechnung mit Rabatt geht weiter über den gewöhnlichen Rechnungsweg. Dieselbe Regel (`monthlyServiceDiscountIssues` in `document-settings.ts`) prüft das Ausstellen mit `monthly_services` schon vor Steuerprüfung, Nummernvergabe und PDF, und `GET /v1/invoices/:id` liefert sie für Rechnungsentwürfe schreibfrei als `monthly_service_issues` (leer ohne Rabatt). So sieht ein Client vor dem Ausstellen, dass der Monatsweg den Entwurf ablehnen würde. Das Web bietet den Monatsweg nicht an; dort bleibt der Rabatt für den gewöhnlichen Rechnungsweg frei.

Über 250 EUR Gesamtbetrag bleibt die fehlende Steuerkennung ein Pflichtmangel nach § 14 Absatz 4 UStG. Ein tatsächlich eingereichter Antrag, Empfängerzustimmung und ein entsprechender PDF-Hinweis beheben ihn nicht. Die Anwendung dokumentiert ausdrücklich eine formal unvollständige Rechnung mit späterer Ergänzung nach § 31 Absatz 5 UStDV. Keine Aussage über garantierten Vorsteuerabzug, Zahlungsdurchsetzung oder ordnungsgemäße Erstausstellung.

Der Vorausabrechnungscharakter einer laufenden Monatsposition muss aus dem PDF selbst hervorgehen. UStAE 14.8 erlaubt Rechnungen vor Leistung und Zahlung, auch über das gesamte Entgelt. Die wirtschaftlich teilbare, gesondert vereinbarte Monatsleistung ist Voraussetzung, nicht bloß eine monatliche Ratenzahlung für eine einmalige Gesamtleistung. Reine Ausstellung erzeugt für die laufende Position keinen vorzeitig realisierten Erlös und keine entsprechende Hauptbuchforderung.

## Gemeinsamer Finalisierungsvertrag

Bestehender Endpunkt `POST /v1/invoices/:id/finalize`. Nur aktueller Owner; API-Token zusätzlich mit `write` und `admin`. Alle sonstigen Pflichtangaben, Mandantentrennung, Belegprüfung und Periodensperren gelten weiter.

```json
{
  "format": "pdf",
  "business_case": "domestic-standard",
  "recipient_consent": true,
  "pending_tax": {
    "service_scope": "monthly_services",
    "application_date": "2026-09-01",
    "tax_office": "Finanzamt Teststadt",
    "application_reference": "TEST-ANTRAG-MONATSABO",
    "application_confirmed": true,
    "incomplete_invoice_confirmed": true,
    "idempotency_key": "11111111-1111-4111-8111-111111111111"
  },
  "monthly_services": {
    "idempotency_key": "22222222-2222-4222-8222-222222222222",
    "domestic_monthly_service_confirmed": true,
    "separately_agreed_periods_confirmed": true,
    "evidence": {
      "document_id": "33333333-3333-4333-8333-333333333333",
      "reason": "Synthetische Monatsvereinbarung mit vollen Einzelpauschalen geprüft"
    },
    "completed_items": [
      {
        "item_id": "44444444-4444-4444-8444-444444444444",
        "idempotency_key": "55555555-5555-4555-8555-555555555555",
        "evidence": {
          "document_id": "66666666-6666-4666-8666-666666666666",
          "reason": "Synthetischer Nachweis des tatsächlich abgeschlossenen Augustzeitraums"
        }
      }
    ]
  }
}
```

Das Beispiel enthält ausschließlich synthetische Angaben. IDs müssen auf vorhandene eigene Positionen und freigegebene Originalbelege verweisen. Ein eingegebener Antrag ist keine amtliche Echtheitsprüfung.

Im kombinierten `pending_tax` sind `service_period_start`, `service_period_end` und `completed_single_period_confirmed` unzulässig. Zeiträume stammen ausschließlich aus den gespeicherten Originalpositionen. Nur `monthly_services.completed_items` bestätigt belegte Einzelabschlüsse. September wird nicht durch eine globale Checkbox für abgeschlossen erklärt. Der bisherige Pending-Tax-Einzelzeitraum ohne `service_scope` bleibt unverändert verfügbar und kann nicht mit einem Monatsauftrag vermischt werden.

Beide Steuerfelder bleiben leer. Eine bereits vorhandene gültige Alternativnummer führt in den normalen Monatsweg. Ungültige Werte einschließlich `beantragt`, private Steuer-IDs und alternative Feldnamen sind keine Steuerkennung. `service_scope` allein erteilt keine Ausnahme: Finalisierung benötigt den vollständigen Monatsauftrag, historische Mutationen die tatsächliche mandantengebundene Monatsregistrierung und geprüfte Originalpositionen.

Rechnungsdatum ist der tatsächliche Berliner Kalendertag in 2026. Für den PDF-Übergangsweg müssen die unterstützten Leistungszeiträume in 2025/2026 liegen; neue Übermittlung spätestens 31.12.2026. Keine automatische Anwendung einer 2027-Verlängerung. Finalisierung vergibt genau eine Nummer und archiviert genau ein PDF. Registrierung, Anfangsabschlüsse, Journal und Audit sind Teil derselben Transaktion. Sie sendet keine E-Mail.

## Ein wirtschaftlicher Writer

Der Monatswriter ersetzt den Legacy-Rechnungs-/Zahlungswriter vollständig. Die bestehenden `service-events` und der Monatszweig von `payments` bleiben die einzigen wirtschaftlichen Mutationen.

| Ereignis der synthetischen Abnahme | Wirkung |
|---|---|
| 11.09.2026, Ausstellung; August 24.08. bis 31.08. belegt abgeschlossen | Original 309,38 EUR brutto; August 154,69 EUR Forderung, 129,99 EUR Erlös, 24,70 EUR USt. Keine Realisierung des laufenden September. |
| 15.09.2026, Bankeingang 309,38 EUR, ausdrücklich je 154,69 EUR allokiert | Augustforderung ausgeglichen. September 129,99 EUR erhaltene Vorauszahlung und 24,70 EUR USt aus Vereinnahmung. Keine zusätzliche Bankkontierung. |
| 30.09.2026, belegter Septemberabschluss | 129,99 EUR Erlös; Vorauszahlung verrechnet, Umsatzsteuer nicht erneut belastet. Forderung und Vorauszahlung null. |
| 02.10.2026, tatsächliche Kennung ergänzen | Separates Ergänzungs-PDF mit tatsächlichem Testdatum und Originalreferenz. Keine Oktoberbuchung, keine weitere Forderung, kein neuer Steuerfakt. |

Alle Beträge verwenden SCALE=4 und ROUND_HALF_UP je Position. Der angeforderte Gesamtbetrag ist nicht die bereits realisierte Hauptbuchforderung. Originalbetrag, noch angeforderter Betrag, realisierte offene Forderung und erhaltene Vorauszahlung werden getrennt ausgewiesen. Ein fehlender Abschlussklick verschiebt keine tatsächlich entstandene Steuerpflicht: ungeklärte überfällige Leistungen bleiben ein fachlicher Sperrgrund, kein automatischer Abschluss.

Zahlung nach Abschluss, ausdrücklich allokierte Teilzahlung, Ergänzung vor Abschluss sowie vollständige Nichterbringung einer noch nicht realisierten Position und belegte Rückzahlung folgen der vorhandenen Monatsengine. Nicht unterstützt sind teilweise Erbringung innerhalb einer Position, nachträgliche Preisminderung realisierter Leistungen, allgemeine Abschlagsrechnungen, Überzahlung oder Verrechnung ohne Bankbewegung.

## Fristen und offene Vervollständigung

Die konservative Vollständigkeitskontrolle berechnet sechs Kalendermonate mit Begrenzung auf den letzten Tag des Zielmonats. Sie bildet keine vollständige gesetzliche Fristberechnung mit Wochenenden und Feiertagen ab. Eine laufende Position darf die Kontrolle einer abgeschlossenen Position nicht verlängern. Eine bereits entstandene Anzahlungsfrist bleibt auch nach späterem Leistungsabschluss erhalten.

`pending_tax` speichert Request, `accepted_at`, `accepted_by` und den anfänglichen frühesten `completion_due_date` unveränderlich. Beim kombinierten Original liefern Rechnungsrücklesungen zusätzlich:

```ts
tax_completion_deadlines: Array<{
  item_id: string;
  kind: 'service' | 'advance';
  basis_date: string;
  control_date: string;
  confirmed: boolean;
}>;
tax_completion_due_date: string;
```

Service-Kontrollen beruhen auf den tatsächlichen vereinbarten Einzelperioden. `confirmed` setzt ein belegtes Abschlussereignis voraus; laufende Perioden bleiben vorläufig. Advance-Kontrollen beruhen auf der tatsächlichen Vereinnahmung vor Leistungsabschluss. Sie bleiben historisch nachvollziehbar und sind bestätigt. `tax_completion_due_date` ist der früheste aktuelle Kontrolltermin, nicht das späteste Zeitraumende. Diese Rücklesung schreibt weder Original noch `pending_tax` um.

Für das Beispiel:

- Augustabschluss 31.08.2026: konservative Kontrolle 28.02.2027. Gesetzliches Fristende ist aufgrund des Sonntags nach § 108 Absatz 3 AO der 01.03.2027.
- September-Vorauszahlung 15.09.2026: eigene Kontrolle 15.03.2027, nach UStAE 14.1 Absatz 3 Satz 4. Der spätere Abschluss verlängert sie nicht.
- Septemberabschluss 30.09.2026: leistungsbezogene Kontrolle 30.03.2027.
- PDF-Neuübermittlungsgrenze dieses Produkts: gesondert 31.12.2026.
- Vertragliches Zahlungsziel: 25.09.2026 bei 14 Tagen ab Ausstellung 11.09.2026, keine Aussage über Verzug oder Durchsetzbarkeit.

Nach Erteilung unverzüglich ergänzen und gesondert übermitteln. Die Nummernerteilung startet keine neue Sechsmonatsfrist. Die Rechnungsfristen sind keine pauschale zusätzliche Berichtigungsfrist. Ein unvollständiges Original gilt nicht allein durch Versand als ordnungsgemäß vervollständigt. Nach Frist-/Jahresablauf bleiben offene Aufgaben sichtbar; die weitere Formprüfung kann außerhalb des engen Produktwegs erforderlich sein.

## Getrennte Ergänzung und Übermittlung

Bestehende Endpunkte und Idempotenzregeln gelten unverändert:

1. Original bewusst über `POST /v1/invoices/:id/send` mit UUID-Schlüssel senden. Auch der Monats-Kombinationsfall läuft durch den gemeinsamen Originalversand; Registrierung und PDF-Frist werden davor geprüft. Provider-Annahme setzt `final` auf `sent`, während die Steuerergänzung separat offen bleibt.
2. Tatsächlich erteilte Steuerkennung desselben Ausstellers über `tax-supplements` bestätigen und archivieren.
3. Original und Ergänzung bewusst gemeinsam über den bestehenden Ergänzungsversand übermitteln.

Ergänzung und Versand ändern keine Originalbytes/-hashes, Preise, Leistungszeiträume, Monatsereignisse, Zahlungen oder Buchungen. Gleicher Schlüssel und identischer Auftrag erzeugen kein weiteres Dokument und keine weitere E-Mail; geänderter Auftrag liefert Konflikt. Laufende oder unklare Versandversuche blockieren neue Versuche. Provider-Annahme ist kein Zugangsnachweis. Erstellung der Ergänzung sendet nichts automatisch.

`tax_completion_status` und die konservative Mahnsperre des Pending-Tax-Wegs bleiben wirksam, auch nach vollständiger Zahlung. Der Kunde kann Berichtigung verlangen; ein Zurückbehaltungsrecht ist im Einzelfall zu prüfen. PDF-Zustimmung ist kein Verzicht auf Kundenrechte. Backup und Z3 erfassen Original, Monatsregistrierung/-ereignisse, Bank-/Belegbezüge, Ergänzung und Versandhistorie zusammen. Restore muss unter aktiven Integritätsguards erfolgen.

## Fachliche Quellen

Fachliche Vorprüfung vom 11.09.2026, UStAE angebotener Stand 02.06.2026. Die Einordnung des engen Kombinationswegs ist aus den allgemeinen Vorschriften abgeleitet, keine amtliche Einzelfallfreigabe.

- [§ 13 UStG](https://www.gesetze-im-internet.de/ustg_1980/__13.html): Leistung, gesondert vereinbarte Teilleistung und Vorauszahlung.
- [§ 14 UStG](https://www.gesetze-im-internet.de/ustg_1980/__14.html): Pflichtangaben, Form und Rechnungsfristen.
- [§ 15 UStG](https://www.gesetze-im-internet.de/ustg_1980/__15.html): Vorsteuer und tatsächliche Vorauszahlung.
- [§ 27 Absatz 38 UStG](https://www.gesetze-im-internet.de/ustg_1980/__27.html): Übergangsregeln für sonstige Rechnungen.
- [§ 31 Absatz 5 UStDV](https://www.gesetze-im-internet.de/ustdv_1980/__31.html): eindeutig zugeordnete Berichtigung.
- [§ 33 UStDV](https://www.gesetze-im-internet.de/ustdv_1980/__33.html): Kleinbetragsgrenze des gesamten Dokuments.
- [§ 252 HGB](https://www.gesetze-im-internet.de/hgb/__252.html): Realisation und zahlungsunabhängige Ertragszuordnung.
- [§ 108 AO](https://www.gesetze-im-internet.de/ao_1977/__108.html), [§ 187 BGB](https://www.gesetze-im-internet.de/bgb/__187.html), [§ 188 BGB](https://www.gesetze-im-internet.de/bgb/__188.html): gesetzliche Fristberechnung.
- [UStAE, vollständige BMF-Fassung](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/Umsatzsteuer-Anwendungserlass/Umsatzsteuer-Anwendungserlass-aktuell.pdf?__blob=publicationFile): Abschnitte 13.4, 13.5, 14.1, 14.8, 14.11 und 15.2a.
- [§ 273 BGB](https://www.gesetze-im-internet.de/bgb/__273.html): mögliches Zurückbehaltungsrecht.

Lokale synthetische Tests erteilen keine Freigabe für echte Kundenrechnungen, produktive Migrationen oder Versand. Der konkrete Abnahmenachweis ist getrennt vom Vertrag zu dokumentieren.
