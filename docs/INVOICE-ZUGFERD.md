# ZUGFeRD-Rechnungen

## Umfang

ZUGFeRD ergänzt die bestehende Rechnungsausstellung um ein Hybrid-PDF mit eingebettetem CII-XML im Profil EN 16931. Es ist keine zusätzliche Buchung und kein eigener Versandablauf.

Unterstützt werden gewöhnliche inländische Rechnungen in EUR, mit Aussteller und Käufer in DE, normalen Steuersätzen von 7 oder 19 Prozent und Überweisung. Der bestehende Rechnungsprüfpfad bleibt maßgebend. Eine Steuernummer oder USt-IdNr. ist erforderlich. Ein Datum, ein Leistungsmonat oder ein konkreter Leistungszeitraum können im bestehenden Datenmodell angegeben werden; solche Angaben erweitern nicht die steuerlich unterstützten Fälle.

Ausgeschlossen bleiben Angebote, Fremdwährungen, Rabatte, zusätzliche Steuerregime, der gesonderte Monatsleistungs-/Vorauszahlungsablauf und der Pending-Tax-Weg bei noch nicht erteilter Steuerkennung. Der PDF-Ergänzungsweg unterstützt keine ZUGFeRD-Originale. Ein Kleinbetrag hebt die technischen Voraussetzungen des ZUGFeRD-Wegs nicht auf.

## Ausstellung und Originalschutz

`POST /v1/invoices/:id/finalize` erhält ausdrücklich `{ "format": "zugferd" }`. Ohne Formatwahl bleibt XRechnung der Standard. Die Zusatzfelder `business_case` und `recipient_consent` gehören ausschließlich zum einfachen PDF-Weg und werden mit ZUGFeRD abgewiesen.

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

Der vorhandene zulässige Stornoweg erzeugt bei einem ZUGFeRD-Original ebenfalls Hybrid-PDF und CII, mit Dokumenttyp `381`, Ursprungsnummer und Stornogrund. Das ursprüngliche PDF/XML bleibt erhalten. Wirtschaftliche Zulässigkeit und Buchungswirkung bestimmt weiterhin der bestehende Korrekturvertrag.

Stornodownloads bleiben kompatibel unter `GET /v1/invoices/:id/correction/pdf` und `GET /v1/invoices/:id/correction/xrechnung`. Der historische Name des zweiten Pfads bezeichnet bei ZUGFeRD das archivierte Storno-CII, nicht eine Umwandlung in XRechnung.

## Technische Prüfung

Der Adapter verwendet die gepinnte Bibliothek `@stackforge-eu/factur-x@1.4.1`. Deren Serialisierung wird gezielt für vierstellige Einzelpreise, Positionszeiträume und fehlende tatsächliche Lieferdaten korrigiert. Das erzeugte XML wird vor der Einbettung gegen das Factur-X-XSD geprüft. Die Anwendung prüft zuvor die Summenkonsistenz mit ihrer bestehenden Geldberechnung.

Eingebettete Schriften, RGB-OutputIntent und PDF/A-3-Metadaten sind Teil der Ausgabe. Ihre bloße Anwesenheit ersetzt keine unabhängige PDF/A- oder Factur-X-Konformitätsprüfung. Eine Formatprüfung bestätigt auch keine steuerliche Eignung unbekannter Geschäftsfälle. Konkrete Validatorversionen und Ausführungsnachweise gehören in den jeweiligen internen Prüfbericht.
