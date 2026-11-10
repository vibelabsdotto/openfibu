# ZUGFeRD-Rechnungen

## Umfang

ZUGFeRD ergänzt die bestehende Rechnungsausstellung um ein Hybrid-PDF mit eingebettetem CII-XML im Profil EN 16931. Es ist keine zusätzliche Buchung und kein eigener Versandablauf.

ZUGFeRD ist das Standardformat für neue Rechnungen. PDF und XRechnung bleiben wählbar.

Unterstützt werden gewöhnliche inländische Rechnungen in EUR, mit Aussteller und Käufer in DE und normalen Steuersätzen von 7 oder 19 Prozent. Der bestehende Rechnungsprüfpfad bleibt maßgebend. Eine Steuernummer oder USt-IdNr. ist erforderlich. Ein Datum, ein Leistungsmonat oder ein konkreter Leistungszeitraum können im bestehenden Datenmodell angegeben werden; solche Angaben erweitern nicht die steuerlich unterstützten Fälle.

### Feldabbildung (ZUGFeRD und XRechnung, EN 16931)

Beide Formate nutzen denselben Inhalt (`apps/api/src/invoices/e-invoice-content.ts`) und dieselbe Geldberechnung wie PDF, Buchung und UStVA (`computeInvoiceAmounts`, Cent-Rundung HALF_UP, Steuer je Satz einmal gerundet).

| Editorfeld | XML |
| --- | --- |
| Positionstitel / Beschreibung | BT-153 Item name / BT-154 Item description (ohne Titel: Beschreibung als BT-153) |
| Positionsrabatt | BG-27 (BT-136 Betrag, bei Prozent BT-137/BT-138, Grund BT-139 und Code 95); BT-131 = Menge × Preis − Positionsrabatt |
| Gesamtrabatt | BG-20 je Steuersatz (BT-92, BT-95/BT-96, Grund BT-97, Code 95), anteilig nach größtem Rest wie in PDF und Buchung; BT-106 Summe BT-131, BT-107 Summe BG-20, BT-109 = BT-106 − BT-107 |
| Betreff, Einleitung, Zusatztext, Schlusstext | BT-22 Notes in dieser Reihenfolge |
| Skonto | BT-20; ZUGFeRD als Text, XRechnung als `#SKONTO#TAGE=n#PROZENT=n.nn#` mit Zeilenumbruch (BR-DE-18). XRechnung lehnt mehr als zwei Nachkommastellen ab statt zu runden |
| Ansprechperson | BT-41 im Verkäuferkontakt BG-6 (sonst Firmenname) |
| Kostenstelle des Kunden (vom Kunden vorgegeben) | BT-19 Buyer accounting reference, im PDF als „Kostenstelle des Kunden“ |
| Referenz oder Leitweg-ID | BT-10 (bei XRechnung Pflicht) |
| Adresszusatz | BT-51 |
| Zahlungsart | BT-81: Überweisung 58 (mit IBAN), Barzahlung 10 |

Gesperrt bleiben mit maschinenlesbarem Grund (`invoice_required_fields`, `requirement: format`): Fremdwährungen, andere Steuerregime, 0 Prozent, Kreditkarte, Online-Zahlung, Verrechnung, Scheck sowie Lastschrift bei ZUGFeRD und XRechnung. Für eine Lastschrift (BT-81 59) gehören Mandatsreferenz (BT-89) und Gläubiger-ID (BT-90) in die Rechnung, bei XRechnung ist das Pflicht (BR-DE-30/31). Das Datenmodell führt beides nicht, deshalb geht Lastschrift nur als Nur-PDF. Ebenfalls ausgeschlossen sind Angebote, der gesonderte Monatsleistungs-/Vorauszahlungsablauf und der Pending-Tax-Weg bei noch nicht erteilter Steuerkennung. Der PDF-Ergänzungsweg unterstützt keine ZUGFeRD-Originale. Ein Kleinbetrag hebt die technischen Voraussetzungen des ZUGFeRD-Wegs nicht auf.

## Ausstellung und Originalschutz

`POST /v1/invoices/:id/finalize` erhält `{ "format": "zugferd" }` oder lässt `format` aus. Ohne Formatwahl gilt das gespeicherte Format des Entwurfs: neue Entwürfe tragen `zugferd`, ältere Entwürfe behalten ihr gespeichertes `xrechnung`; nichts wird still umgestellt. Die Zusatzfelder `business_case` und `recipient_consent` gehören ausschließlich zum einfachen PDF-Weg und werden mit ZUGFeRD abgewiesen.

Finalisierung, Nummernvergabe, bestehende Journalwirkung, Originalarchivierung und Audit laufen in derselben Transaktion. Das gespeicherte Format lautet `invoice_format: "zugferd"`; Hybrid-PDF und XML besitzen getrennte SHA-256-Hashes. `pdf_business_case` bleibt null, `pdf_recipient_consent` false. Das eingebettete `factur-x.xml` entspricht dem separat archivierten XML.

Ein ausgestelltes Original lässt sich nicht in ein anderes Format umwandeln. Seine Downloads verwenden die archivierten und hashgeprüften Bytes. Neue Regeln oder Layoutänderungen schreiben keine alten Originale um.

## Vorschau und Downloads

| Endpunkt | Entwurf | Ausgestellte Rechnung |
| --- | --- | --- |
| `GET /v1/invoices/:id/pdf` | Gewöhnliche PDF-Vorschau | Archiviertes PDF, bei ZUGFeRD das Hybrid-PDF |
| `GET /v1/invoices/:id/zugferd` | Schreibfreie Hybrid-PDF-Vorschau | Archiviertes ZUGFeRD-Hybrid-PDF |
| `GET /v1/invoices/:id/zugferd-xml` | Als Entwurf gekennzeichnetes CII-XML | Archiviertes ZUGFeRD-XML |
| `GET /v1/invoices/:id/xrechnung` | XRechnung-Vorschau | Nur archivierte XRechnung, kein ZUGFeRD-XML |

Ein Vorschauabruf stellt nichts aus, verbraucht keine Rechnungsnummer und versendet nichts. Ein Vorschaufehler ist keine Erlaubnis, still auf ein anderes Format auszuweichen. ZUGFeRD-Downloads eines bereits anders ausgestellten Originals liefern `invoice_format_not_supported`.

## Versand und Storno

ZUGFeRD verwendet den bestehenden ausdrücklichen Versandauftrag mit dessen Empfängerprüfung, CC/BCC, Wiederholungsschutz und Audit. Die Anhänge stammen aus dem Archiv. Ein gewöhnlicher Entwurf kann dabei durch ausdrücklich gewähltes `format: "zugferd"` ausgestellt werden; ein bestehendes Original darf sein Format nicht wechseln. Provider-Annahme ist weiterhin kein Zustellnachweis.

Der vorhandene zulässige Stornoweg erzeugt bei einem ZUGFeRD-Original ebenfalls Hybrid-PDF und CII, mit Dokumenttyp `381`, Ursprungsnummer und Stornogrund. Der Stornobeleg übernimmt Texte, Rabatte und Sprache, aber kein Skonto (kein BT-20-Skontotext, kein `#SKONTO#`) und keine Lastschrift-Ankündigung. War das Original eine Lastschrift, nennt der Storno Überweisung (BT-81 58) mit der IBAN des Ausstellers; ohne gültige IBAN nennt das PDF keine Zahlungsart. Das ursprüngliche PDF/XML bleibt erhalten, ältere Stornobelege werden nicht neu erzeugt. Wirtschaftliche Zulässigkeit und Buchungswirkung bestimmt weiterhin der bestehende Korrekturvertrag.

Der Stornobeleg wird ausdrücklich mit `POST /v1/invoices/:id/correction/send` (CLI `invoice correction send <invoice-id> --confirm-send --idempotency-key <uuid>`) versandt, über denselben Versandvertrag samt Empfängerpolicy, CC/BCC, Wiederholungsschutz, Tagesquote und Audit. Angehängt wird das archivierte Hybrid-PDF, bei XRechnung zusätzlich das Storno-XML; der Mailtext nennt Storno- und Originalnummer. Rechnung und Storno werden getrennt verfolgt, Original und Ersatzrechnung nicht im selben Versand gebündelt.

Stornodownloads bleiben kompatibel unter `GET /v1/invoices/:id/correction/pdf` und `GET /v1/invoices/:id/correction/xrechnung`. Der historische Name des zweiten Pfads bezeichnet bei ZUGFeRD das archivierte Storno-CII, nicht eine Umwandlung in XRechnung.

## Technische Prüfung

Der Adapter verwendet die gepinnte Bibliothek `@stackforge-eu/factur-x@1.4.1`. Deren Serialisierung wird gezielt für vierstellige Einzelpreise, Positionszeiträume, Positionsrabatte (BG-27), die Kostenstelle (BT-19) und fehlende tatsächliche Lieferdaten ergänzt. Das erzeugte XML wird vor der Einbettung gegen das Factur-X-XSD geprüft. Die Anwendung prüft zuvor die Summenkonsistenz mit ihrer bestehenden Geldberechnung.

Eingebettete Schriften, RGB-OutputIntent und PDF/A-3-Metadaten sind Teil der Ausgabe. Ihre bloße Anwesenheit ersetzt keine unabhängige PDF/A- oder Factur-X-Konformitätsprüfung. Eine Formatprüfung bestätigt auch keine steuerliche Eignung unbekannter Geschäftsfälle. Konkrete Validatorversionen und Ausführungsnachweise gehören in den jeweiligen internen Prüfbericht.
