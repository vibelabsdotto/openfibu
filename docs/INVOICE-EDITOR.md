# Erweiterte Rechnungserfassung und Vorschau

## Auftrag und Abgrenzung

Der Rechnungserfassungs-Drawer orientiert sich am ausdrücklich ausgewählten sevdesk-Editor. Beauftragt sind auch tatsächlich gespeicherte Empfängerangaben, Dokumenttexte, Positions- und Gesamtrabatte, Skontobedingungen, Währung und Steuerregelung. Eine rein optische Nachbildung mit wirkungslosen Feldern erfüllt diesen Auftrag nicht.

Der Rechnungsbereich verwendet eine TanStack-basierte Data Table. Ein Klick auf eine nicht interaktive Stelle einer Rechnungszeile öffnet den Drawer. Ein gewöhnlicher Entwurf ist dort unmittelbar bearbeitbar. Finalisierte Inhalte bleiben lesbar, nicht frei editierbar. Menü-, Download- und andere Zeilenaktionen öffnen den Drawer nicht zusätzlich. Die primäre Rechnungsaktion bleibt per Tastatur erreichbar.

Der Pill-Umschalter `Daten` / `Vorschau` wechselt die Ansicht ohne Speichern, Finalisieren oder Verlust ungespeicherter Eingaben. Erfolgreiches Speichern wird erst nach bestätigtem Rücklesen als Toast gemeldet. Pflichtfeldfehler, Versionskonflikte und unklare Schreibausgänge bleiben dauerhaft sichtbar. Beim Speichern aus der Vorschau führen Feldfehler zurück zur Dateneingabe.

Die Übernahme eines fremden Formulars hebt keine Buchhaltungs-, Mandanten-, Original- oder Periodenschutzregeln auf. Nicht fachlich unterstützte Steuer- und Währungsfälle müssen vor der jeweiligen Wirkung explizit abgewiesen werden. Die Wahl einer Währung ist keine Wechselkursumrechnung. Skonto ist eine bedingte Zahlungsvereinbarung, kein sofortiger Rabatt. Eine Auswahl in der Oberfläche ist kein Nachweis rechtlicher Zulässigkeit.

## Eingabeaufbau

1. **Empfänger:** optionale Kundensuche; Name, Straße, Anschriftzusatz, PLZ, Ort und eine durchsuchbare Länderwahl lassen sich auch ohne Kontakt ausfüllen. Kontaktstammdaten sind übernehmbare Ausgangswerte. Eine Rechnungsanschrift verändert nur diesen Entwurf, nicht still den Kontakt. Für zulässige Kleinbetragsrechnungen ist kein Empfänger erforderlich.
2. **Rechnungsinformationen:** Rechnungsdatum, Liefer-/Leistungsdatum beziehungsweise ausdrücklich angegebener Zeitraum, Rechnungsnummer als noch nicht vergebene Entwurfsnummer, Referenz und Zahlungsziel. Keine vorgezogene Vergabe einer endgültigen Rechnungsnummer.
3. **Kopftext:** Betreff und einleitender Text.
4. **Positionen:** Produkt/Leistung, Einzelpreis, Menge/Einheit, Umsatzsteuer und Zeilenbetrag sowie ergänzende Beschreibung. Abweichende Einzel-Leistungszeiträume sind nur bei Bedarf sichtbar; bereits gespeicherte Abweichungen bleiben erkennbar. Auswahl vorhandener Artikel ist eine ausdrückliche Übernahme. Preisansichten dürfen kanonische Nettoeinzelpreise nicht beim bloßen Umschalten runden oder verändern.
5. **Rabatte und Summen:** Positionsrabatte und Gesamtrabatt, Netto nach Rabatt, Steuergruppen, Gesamtbetrag. Keine Summierung verschiedener Währungen als EUR.
6. **Fußtext und weitere Optionen:** Zahlungs-/Schlusstext, Währung, Sprache, Zahlungsmethode, interne Kontaktperson, Kostenstelle des Kunden, Skontotage und -prozentsatz, ausdrücklich gewählte Umsatzsteuerregelung.

Ein ausdrücklich gewähltes globales Liefer-/Leistungsdatum oder ein globaler Zeitraum gilt automatisch für Positionen ohne eigene Abweichung, auch für später hinzugefügte Zeilen. Ein zusätzlicher Übernahmeknopf ist nicht erforderlich. Unterschiedliche vorhandene Einzelzeiträume bleiben erhalten, bis der Nutzer sie bewusst ersetzt. Daten werden nicht aus Freitext erfunden. Bei einer eindeutigen eigenen Firma entfällt der Auswahlschritt. Ein zusätzliches Notizfeld wird für neue Rechnungen nicht angeboten; vorhandene zusätzliche PDF-Texte bleiben als solche sichtbar und erhalten.

## Datenvertrag

Die Erweiterung betrifft gewöhnliche Rechnungsentwürfe. Die bestehende `idempotency_key`-Pflicht bei POST und `expected_version`-Pflicht bei PUT bleiben bestehen. Unbekannte Felder werden abgewiesen. Teiländerungen dürfen nicht übermittelte Werte nicht löschen. Historischer Bestand ohne neue Werte bleibt lesbar.

### `document_settings`

Ein optionales strukturiertes Objekt auf der Rechnung enthält:

- `subject`, `header_text`, `footer_text`: Dokumenttexte. Texte werden als Text behandelt, nicht als ausführbares HTML. Rich-Text-Bedienelemente dürfen nur angeboten werden, wenn Formatierung wirklich gespeichert und sicher gerendert wird.
- `currency`: Dokumentwährung. Der bestehende Domänenumfang umfasst `EUR`, `USD`, `GBP`, `CHF`. Weitere Codes benötigen eine konsistente Betrags-, Rundungs- und Ausgabeunterstützung; die gesamte sevdesk-Währungsliste ist damit noch nicht automatisch implementiert.
- `language`: `de` oder `en`. Nicht übersetzte Sprachvarianten dürfen nicht vorgetäuscht werden.
- `payment_method`: `bank_transfer`, `direct_debit`, `cash`, `netting`, `cheque`, `paypal` sowie gegebenenfalls kompatibel beibehaltenes `credit_card`. Die Auswahl initiiert keine Überweisung oder Lastschrift.
- `contact_person`: Rechnungsmetadatum, keine Änderung von Mitarbeiterdaten.
- `cost_center`: Kostenstelle des Kunden (vom Kunden vorgegeben, BT-19). Sie steht im PDF und im XML und ist keine eigene Kostenstelle; die Anwendung kontiert damit nichts.
- `cash_discount`: null oder `{ days: number, percent: string }`. Tage und Prozentsatz werden validiert. Der Rechnungsbruttobetrag bleibt ungekürzt.
- `discount`: null oder `{ kind: 'percent' | 'amount', value: string }`. `amount` ist ein Betrag in Haupteinheiten der Dokumentwährung, kein SCALE4-Integer. Kein Rabatt über dem zugrunde liegenden Betrag.
- `tax_regime`: `domestic`, `domestic_exempt`, `reverse_charge`, `reverse_charge_eu`, `intra_community`, `export`, `non_taxable_abroad`, `small_business` und nur bei vorhandener vollständiger Fachunterstützung `oss`.
- `tax_exemption_reason`: gemeinsame Begründung für entsprechende Nullsteuerfälle. Die bewusste Auswahl einer Steuerregel synchronisiert die Positionssteuersätze und zeigt den gemeinsamen Hinweis. Eigene Positionshinweise bleiben erhalten. Beim bloßen Speichern oder Rücklesen werden Eingaben nicht still umgedeutet. Die Auswahl täuscht keine fachliche Finalisierungsfreigabe vor.

Ohne neue Einstellungen entspricht die vorhandene Ausgabe Deutsch/EUR. API und Frontend müssen fehlende Altfelder und explizite kompatible Standardwerte beim Bestätigungsrücklesen gleich behandeln, ohne ungespeicherte Änderungen zu übersehen.

### Empfänger und Positionen

`recipient` ist null oder eine ausdrückliche rechnungsspezifische Anschrift `{ name, street, zip, city, country, address_extra? }`. Die Mandantenzugehörigkeit des zugeordneten Kunden bleibt verbindlich. Verkäufer- und Käufer-Snapshots finalisierter Rechnungen werden nicht umgeschrieben.

Positionen behalten bestehende Felder einschließlich `article_id`, Einzelperioden und SCALE4-`net_price`. Ergänzt werden `name` als Produkttitel und optional `discount` im selben Rabattformat. Beschreibung und Name dürfen beim Wiederöffnen oder Speichern nicht wechselseitig überschrieben werden.

### Anhänge

`document_ids` enthält die explizit ausgewählten Datei-IDs dieser Rechnung. Neue reine Anhänge benötigen weder Belegdatum noch Belegnummernkreis und erzeugen keinen eigenständigen Buchhaltungsbeleg. Die gemeinsame authentisierte Originalablage nimmt PDF, PNG oder JPEG bis 5 MiB auf. Bereits geeignete Belege lassen sich weiterhin auswählen. Die Zuordnung wird erst beim bestätigten Entwurfsspeichern wirksam. Bereits hochgeladene Originale bleiben beim Verwerfen oder Entfernen einer Zuordnung erhalten; kein implizites Löschen.

Die API validiert Mandant, Dokumentoriginal, Länge, Format und Prüfsumme. Ein Virenscanner ist nicht erforderlich. Fremde oder unbestätigte Originale sind nicht zuordenbar. Anlage und Aktualisierung der Beziehungen gehören zur gleichen Transaktion und Versionsprüfung wie die Rechnungsfelder. Finalisierte Zuordnungen und Originalidentitäten sind unveränderlich. Vorschauanforderungen dürfen weder hochladen noch Beziehungen anlegen. Unklare Uploadantworten werden nicht automatisch wiederholt.

### Geld und Rundung

Nettoeinzelpreis mal Menge wird mit der bestehenden ROUND_HALF_UP-Regel berechnet und je Zeile auf die Rechnungspräzision gerundet. Danach folgt der begrenzte Positionsrabatt. Ein Gesamtrabatt wird proportional und deterministisch auf die verbleibenden Positionen beziehungsweise Steuergruppen verteilt. Rundungsreste müssen exakt verteilt werden. Summe der Zuweisungen entspricht genau dem Gesamtrabatt; Zeilen und Steuerbasen werden nicht negativ. Steuer wird je Gruppe ROUND_HALF_UP berechnet. Web-Vorschau, API-Beträge, PDF und etwaige spätere Buchung müssen denselben Betrag verwenden.

Die neuen Felder sind Bestandteil des Idempotenzvergleichs und des bestätigenden Rücklesens. Ein anderer Rabatt, Empfänger, Text oder Währung darf nicht als erfolgreicher identischer Schreibauftrag gelten.

## Reine PDF-Vorschau

`POST /v1/invoices/preview` nimmt die aktuellen Entwurfsfelder ohne `idempotency_key` oder `expected_version` entgegen. Optional bindet `invoice_id` den Abruf an einen eigenen bestehenden Entwurf. Die API rendert mit demselben PDF-Renderer wie die gespeicherte Rechnung und kennzeichnet das Dokument sichtbar als Entwurf.

- Authentisiert, mandantengebunden, Antwort `application/pdf`, `Content-Disposition: inline`, `Cache-Control: no-store`.
- Keine Rechnung, Nummer, Buchung, Originaldatei, Idempotenzanforderung oder Audit-Schreibaktion wird erzeugt oder geändert.
- Unvollständige Angaben bleiben in der erkennbaren Entwurfsvorschau fehlend. Fehlende Preise oder Mengen werden nicht als vollständige Nullbeträge dargestellt. Ungültige Geldwerte ergeben nachvollziehbare Feldfehler. Die Vorschau ist keine ausstellbare Rechnung und ersetzt keine Finalisierungsprüfung.
- Die Oberfläche sendet Änderungen verzögert, bricht veraltete Anforderungen ab und zeigt bei neuem ungültigem Stand kein altes PDF als aktuelle Vorschau.
- Object-URLs werden beim Ersetzen und Verlassen freigegeben. PDF-Daten werden weder an externe Renderer noch an andere Konten übertragen.
- Bei finalisierten Rechnungen bleibt `GET /v1/invoices/:id/pdf` das unveränderte, gehashte Original. Keine Neuerzeugung als angebliches Original.
- Angebote nutzen `POST /v1/quotes/preview` mit demselben Renderer. Der Angebotseditor zeigt im Tab „Vorschau“ die Live-Vorschau seiner aktuellen Eingaben. Der Drawer beschriftet das PDF eines gespeicherten Entwurfs als „Gespeicherter Entwurf“ und nur ausgestellte Rechnungen und versendete Angebote als „Archiviertes Original“.

## Ein Positionseditor

`InvoiceItemsFields` dient Rechnung, Angebot und Vorlage. Optionale Positionsfelder blendet ein Editor über `hidden` aus (`"discount"`, `"service_period"`); dann fehlt nur der Hinzufügen-Knopf, gespeicherte Werte bleiben sichtbar. `renderItemExtras(item, index)` setzt eigene Felder in jede Position, die Vorlage nutzt das für „Leistungszeitraum“ und „Monat einfügen“. Neue Positionen schlagen 19 % vor. `PaymentFields` blendet mit `showDuePreview={false}` die Fälligkeitsvorschau aus (Angebote, Vorlagen). Vorlage und „Rechnungsentwurf erstellen“ nutzen denselben Editor mit `kinds={["relative","custom"]}`, `customDueDate={false}` und `allowNone={false}`, weil eine Vorlage weder festes Datum noch Fälligkeit bei „Individuell“ speichert. Die Abbildung steht in `lib/invoice-templates.ts` (`templateTermsForm`, `templateTermsPayload`) und deutet gespeicherte Vorlagen nicht um: „In Tagen“ bleibt Tage plus optionaler Zahlungshinweis (der Hinweis bleibt beim Speichern erhalten, früher fiel er weg), „Individuell“ bleibt der vereinbarte Text. Keine Migration; eine Vorlage ändert sich erst, wenn jemand sie speichert. Der Entwurfsdialog startet die Abweichung mit dem Zahlungsziel der Vorlage und zeigt die Fälligkeit ab dem gewählten Rechnungsdatum.

Angebote haben Positionstitel, Positions- und Gesamtrabatt, Betreff, Einleitung und Schlusstext wie Rechnungen. Ältere Angebotspositionen ohne Titel zeigt der Editor mit der ersten nichtleeren Beschreibungszeile als „Leistung“; Leerzeilen davor entfallen, der Rest der Beschreibung bleibt samt Leerzeilen erhalten. Beim nächsten Speichern stehen Titel und Beschreibung getrennt.

Der Angebotseditor hält pro Öffnung einen Wiederholungsschlüssel und sendet beim Ändern die geladene `draft_version` mit. Bei `409 draft_version_conflict` bleiben die Eingaben stehen, „Neu laden“ holt die aktuelle Fassung. Kommt keine Antwort an, zeigt er „Ergebnis unklar“ und sperrt das Formular; „Erneut prüfen“ sendet beim Anlegen denselben Stand mit demselben Schlüssel und liest beim Ändern zuerst zurück, sodass kein zweites Angebot und keine doppelte Änderung entsteht.

## Verifikation und verbleibende Grenzen

Eine Funktionsabnahme erfordert tatsächliches Speichern und Rücklesen aller angebotenen Felder, Vergleich der Rabatt-/Steuerbeträge, Prüfung des PDF-Inhalts sowie Desktop-/Mobil- und Tastaturbedienung. Unsaved-Preview darf dabei keine Schreibwirkung haben. Unveränderte Archive und die vorhandenen Schutzmechanismen werden separat geprüft.

Dieser Vertrag beschreibt den beauftragten Sollumfang. Er ist kein Abschlussbericht und behauptet weder vollständige sevdesk-Funktionsparität noch eine allgemeine Freigabe für OSS, Wechselkursbuchungen, Skontozahlungen, Rich-Text-Layouts, Dateianhänge oder den Versand neuer Sonderfälle, solange deren tatsächliche Implementierung und Prüfung fehlt.
