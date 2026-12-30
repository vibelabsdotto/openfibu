# Rechnungen

Hier schreibst du eine Rechnung, stellst sie als E-Rechnung aus und schickst sie an deinen Kunden. OpenFibu vergibt die Nummer und bucht den Umsatz gleich mit.

## Bevor du anfängst

- **Firmendaten:** Unter **Einstellungen → Unternehmen** müssen Name, Anschrift, Steuernummer oder USt-IdNr., E-Mail-Adresse und Telefon stehen, dazu die IBAN, wenn Kunden überweisen. Fehlt etwas, zeigt der Editor „Firmenprofil unvollständig“. Siehe [Einrichten](./einrichten.md).
- **E-Mail-Versand:** Zum Senden aus OpenFibu brauchst du einen eingerichteten [E-Mail-Versand](./e-mail.md). Ohne ihn lädst du die Rechnung herunter und verschickst sie selbst.

## Rechnung schreiben

1. Öffne **Rechnungen** und klicke auf **Rechnung erstellen**.
2. Wähle den Kunden aus deinen Kontakten oder gib die Anschrift direkt ein. Gab es schon eine Rechnung, holst du ihre Zeilen mit **Positionen übernehmen**.
3. Prüfe Rechnungsdatum und Zahlungsziel.
4. Wähle das Leistungsdatum, also wann du die Arbeit erbracht hast: am Rechnungsdatum, an einem Datum, im Zeitraum oder in einem Monat. Es gehört auf jede Rechnung.
5. Trage die Positionen ein: Leistung, Preis, Steuersatz, Menge und Einheit. Du kannst netto oder brutto rechnen.
6. Sieh dir im Reiter **Vorschau** das fertige Dokument an.
7. Klicke auf **Entwurf speichern** oder **Weiter zum Ausstellen**.

Das geht außerdem:

| Du willst | So geht es |
| --- | --- |
| Positionen mit verschiedenen Zeiträumen | **Eigener Leistungszeitraum** in der Position |
| Nachlass geben | **Rabatt** je Position oder **Gesamtrabatt** |
| Gespeicherte Leistungen einfügen | **Aus Produkten** |
| Text vor oder nach den Positionen | **Betreff und Einleitung**, **Schlusstext** |
| Einen Hinweis hervorheben | Wörter in Einleitung oder Schlusstext markieren und auf **Hervorheben** klicken. Im PDF stehen sie fett und rot. Ein zweiter Klick nimmt es zurück. |
| Englische Rechnung, Skonto, Ansprechperson, Leitweg-ID | **Weitere Optionen** |

Ein Entwurf hat noch keine Nummer. Du kannst ihn beliebig ändern oder löschen.

### Mit deinem Agenten

> Schreib der Beispiel GmbH einen Rechnungsentwurf über 10 Stunden Beratung im Oktober zu je 100 Euro netto, 14 Tage Zahlungsziel. Zeig mir die Vorschau und stell noch nichts aus.

```sh
openfibu contacts --type customer --search "Beispiel GmbH"
openfibu invoice add --contact-id <kunden-id> --issue-date 2026-11-02 \
  --payment-terms '{"kind":"relative","anchor":"issue_date","days":14}' \
  --item "Beratung | 10 | 100 | 19 | Std | 2026-10-01 | 2026-10-31" \
  --idempotency-key <neue-uuid>
openfibu invoice preview --draft-id <rechnungs-id> --out ./vorschau.pdf
```

Eine Position besteht aus Text, Menge, Nettopreis, Steuersatz, Einheit, Beginn und Ende der Leistung.

Zum Hervorheben setzt dein Agent zwei Sternchen um die Wörter, zum Beispiel im Schlusstext:

```sh
openfibu invoice add … --document-settings '{"footer_text":"**Neue Bankverbindung:** Bitte nur noch auf die IBAN unten überweisen."}'
```

## Format wählen

Eine E-Rechnung enthält ihre Daten so, dass die Software des Empfängers sie lesen kann. Das Format wählst du beim Ausstellen, danach steht es fest.

| Format | Wofür |
| --- | --- |
| **ZUGFeRD** | Der Normalfall. Ein PDF, in dem die Daten eingebettet sind. |
| **XRechnung** | Für Behörden. Eine XML-Datei, dazu ein PDF zum Lesen. Braucht die Leitweg-ID (Empfängernummer der Behörde) und eine E-Mail-Adresse des Kunden. |
| **Nur PDF** | Ohne maschinenlesbare Daten, mit Zustimmung des Empfängers. Über 250 € brutto geht das nur bis 31. Dezember 2026. |

## Ausstellen und senden

1. Klicke auf **Weiter zum Ausstellen** oder öffne den Entwurf.
2. Prüfe Format, Empfänger, Betreff und Text. Eine Kopie geht an die Adressen unter CC oder BCC.
3. Klicke auf **Ausstellen und senden**. Mit **Nur ausstellen** entsteht die Rechnung ohne E-Mail.

Beim Ausstellen, auch Finalisieren genannt, bekommt die Rechnung ihre Nummer, und PDF und XML werden gespeichert. OpenFibu legt die passende Buchung als Entwurf an. **Ab dann lässt sich die Rechnung nicht mehr ändern oder löschen.** Fehler behebst du mit einem Storno, siehe [Zahlungen und Korrekturen](./zahlungen-und-korrekturen.md).

Mit deinem Agenten:

> Die Vorschau passt. Stell die Rechnung als ZUGFeRD aus und schick sie an die Adresse aus der Rechnung.

```sh
openfibu invoice finalize <rechnungs-id> --invoice-format zugferd
openfibu invoice send <rechnungs-id> --confirm-send --idempotency-key <neue-uuid>
```

`send` verschickt sofort. Trenne die beiden Schritte im Auftrag, wenn du vorher noch einmal prüfen willst.

## Herunterladen und wiederverwenden

In der geöffneten Rechnung findest du unter **Herunterladen** das PDF und die XML-Datei. Unter **Weitere Aktionen** stehen **Duplizieren**, **Als Vorlage speichern** und **Stornieren**. Bei Monatsrechnungen legt **Nächste Rechnung** den Entwurf für den Folgemonat an.

```sh
openfibu invoice pdf <rechnungs-id> --out ./rechnung.pdf
openfibu invoice xml <rechnungs-id> --out ./rechnung.xml
```

## Vorlagen für wiederkehrende Rechnungen

1. Öffne **Rechnungen → Vorlagen** und klicke auf **Vorlage anlegen**.
2. Gib Name, Kunde und Positionen ein. Als Leistungszeitraum wählst du zum Beispiel „Abrechnungsmonat“ oder „Vormonat“. Mit **Monat einfügen** steht der Monat automatisch im Text.
3. Zum Abrechnen wählst du an der Vorlage **Rechnungsentwurf erstellen**, dann Monat und Rechnungsdatum, und klickst auf **Entwurf erstellen**.

OpenFibu stellt daraus nie von selbst Rechnungen aus. Soll das jeden Monat passieren, gib deinem Agenten einen [wiederkehrenden Auftrag](./auftraege.md). Vorlagen ohne erstellte Entwürfe kannst du löschen.

## Was noch nicht geht

| Fall | Ausweg |
| --- | --- |
| Rechnung in Fremdwährung | In Euro ausstellen |
| Umsatzsteuer anderer EU-Länder (OSS) | Außerhalb von OpenFibu abrechnen und melden |
| Leistung an EU-Firmen mit Reverse Charge | Nur über die CLI: `invoice finalize` mit `--business-case eu-reverse-charge`, als ZUGFeRD oder PDF. Ein Storno ist noch nicht möglich. |
| Kleinunternehmer mit Dienstleistung an Firmen im Ausland | Noch nicht möglich. Inlandsrechnungen mit 0 % und Hinweistext gehen. |
| Automatischer Versand zu einem Termin | Auftrag an deinen Agenten |

## Wenn etwas nicht klappt

| Problem | Lösung |
| --- | --- |
| „Firmenprofil unvollständig“ | Fehlende Angaben unter **Einstellungen → Unternehmen** ergänzen. |
| Ausstellen wird abgelehnt, weil der Monat gesperrt ist | Rechnungsdatum in einen offenen Monat legen. |
| XRechnung lässt sich nicht wählen oder ausstellen | Leitweg-ID unter **Weitere Optionen** und E-Mail-Adresse des Kunden eintragen. |
| Badge „Nicht versendet“ | Die Rechnung ist ausgestellt, aber noch nicht verschickt. Öffnen und auf **Senden** klicken. |
| Unklar, ob die E-Mail rausging | Erst den Versandstand in der Rechnung ansehen, dann erneut senden. |
