# Grenzen

Hier steht, was OpenFibu nicht macht und welchen Weg du stattdessen gehst. So merkst du es vor dem Start und nicht kurz vor einer Frist.

OpenFibu ist ein Werkzeug und keine Steuerberatung. Für die Richtigkeit deiner Buchhaltung und für deine Fristen bist du selbst verantwortlich. Frag bei ungewöhnlichen Fällen eine Steuerberatung.

## Was bei einer Lücke passiert

Einen Fall, den OpenFibu fachlich noch nicht abdeckt, kannst du oft als Entwurf erfassen. Festschreiben lässt er sich dann nicht, und OpenFibu nennt dir den Grund. So landet nichts unbemerkt falsch in deiner Buchhaltung.

## Finanzamt und Behörden

| Was nicht geht | Dein Weg |
| --- | --- |
| Umsatzsteuer-Voranmeldung senden | Werte aus OpenFibu in ELSTER eintragen, siehe [Umsatzsteuer](./umsatzsteuer.md) |
| Datei für ELSTER außerhalb von Sachsen | Werte von Hand eintragen. Die Datei gibt es nur für sächsische Steuernummern. |
| Voranmeldung für andere Jahre als 2026 berechnen | Für 2027 kommt sie mit einem [Update](./aktualisieren.md), sobald das amtliche Formular vorliegt und geprüft ist. Bis dahin ermittelst du die Werte aus deinen Buchungen und trägst sie in ELSTER ein. |
| Steuererklärungen senden | OpenFibu bereitet die Werte vor, du trägst sie in ELSTER ein |
| Einkommensteuer berechnen | Eigenes Steuerprogramm oder Steuerberatung. Den Gewinn liefert die [EÜR](./euer.md). |
| Bilanz beim Unternehmensregister hinterlegen | Unterlagen aus dem [Jahresabschluss](./jahresabschluss.md) dort selbst hochladen |

**E-Bilanz.** Das ist die Bilanz in dem Format, das das Finanzamt verlangt. OpenFibu erstellt die Datei. Senden kann es sie nur, wenn du ERiC einrichtest, die Software der Finanzverwaltung. Mit dem echten ERiC ist das Senden noch nicht geprüft. Der Weg steht unter [E-Bilanz](./e-bilanz.md).

## Geld und Bank

- **Keine Überweisungen.** OpenFibu liest Umsätze und bezahlt nichts. Rechnungen bezahlst du im Onlinebanking.
- **Nur Bankkonten in Euro.** Konten in anderen Währungen lassen sich nicht abrufen. Bewertungen in Fremdwährung zum Jahresende rechnet OpenFibu nicht.
- **Nicht jede Bank geht per Abruf.** Dann lädst du einen [Kontoauszug](./kontoauszug.md) hoch.

## Rechnungen

- **Ausstellen im Browser nur in Euro und für das Inland.** Unterstützt sind die Steuersätze 7 % und 19 %, für Kleinunternehmer 0 %. ZUGFeRD ist ein PDF mit eingebetteten Daten, XRechnung eine reine Datendatei.
- **Rechnungen an Firmen in anderen EU-Ländern,** bei denen der Kunde die Steuer schuldet, gehen nur über CLI oder API.
- **Kein automatischer Versand jeden Monat.** Eine Vorlage oder die letzte Rechnung hilft dir beim nächsten Entwurf. Ausstellen und senden musst du jede einzeln.
- **Versand nur über Amazon SES.** Ohne diesen Dienst lädst du das PDF herunter, siehe [E-Mail](./e-mail.md).

## Buchhaltung

- **Nur der Kontenrahmen SKR04.** Ein Kontenrahmen ist die Liste der Buchungskonten. SKR03 wird nicht unterstützt.
- **Keine Lohnabrechnung.** Löhne rechnest du in einem Lohnprogramm ab oder lässt es machen. Die fertige Abrechnung buchst du in OpenFibu.
- **Kein Import aus anderen Programmen.** Wie du trotzdem umsteigst, steht in den [häufigen Fragen](./faq.md).
- **Keine DATEV-Schnittstelle.** Deine Steuerberatung bekommt einen eigenen Zugang oder den [Export](./export.md).

## Jahresabschluss und Rechtsformen

- **Kein Anhang und kein Lagebericht.** Das sind Textteile, die größere Gesellschaften zusätzlich brauchen. Lass sie von einer Steuerberatung erstellen.
- **Keine Sonder- und Ergänzungsbilanzen.** Sie betreffen einzelne Gesellschafter einer Personengesellschaft.
- **Einige Formen nur teilweise.** Für Versicherungsvereine gibt es keinen Jahresabschluss. Bei der KGaA und bei Zweigniederlassungen ausländischer Unternehmen fehlt die E-Bilanz. Was für deine Form geht, steht unter [Rechtsformen](./rechtsformen.md).

## Zugang und Betrieb

- **Keine gehostete Version.** Du [installierst](./installieren.md), [aktualisierst](./aktualisieren.md) und [sicherst](./sichern.md) selbst.
- **Keine Anmeldung mit zweitem Faktor.** Benutze ein langes, einmaliges Passwort. Wer mehr Schutz braucht, macht OpenFibu nur über ein VPN erreichbar.
- **Keine Rolle nur zum Lesen.** Das geht nur bei [Tokens](./tokens-und-rechte.md), nicht bei Personen.
- **Keine App fürs Handy.** Im Browser des Handys funktioniert OpenFibu.
- **Nicht für Kanzleien.** Du kannst mehrere Firmen getrennt führen, aber nicht in einem Konto zwischen ihnen wechseln.

## Dein Agent

- **Er kann sich irren.** Vergleiche seine Entwürfe mit dem Beleg, bevor du einen Monat festschreibst.
- **Was er liest, geht an seinen Anbieter.** OpenFibu hat darauf keinen Einfluss.
- **Manches geht nur im Browser.** Dazu gehören Bankzugänge, TANs und das Senden der E-Bilanz.

## Etwas fehlt dir?

Sieh auf [GitHub](https://github.com/vibelabsdotto/openfibu/issues) nach, ob es schon jemand gemeldet hat, oder beschreibe deinen Fall. Nimm dafür erfundene Namen und Beträge.
