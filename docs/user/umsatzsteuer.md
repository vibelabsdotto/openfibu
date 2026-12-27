# Umsatzsteuer

Hier prüfst du deine Umsatzsteuer-Voranmeldung, gehst einer Zahl bis zur Buchung nach und bringst die Werte zu ELSTER. OpenFibu rechnet und erstellt die Datei. Absenden musst du selbst in Mein ELSTER.

Die Umsatzsteuer-Voranmeldung (kurz UStVA) ist die Meldung ans Finanzamt, wie viel Umsatzsteuer du eingenommen und wie viel du selbst bezahlt hast. Die bezahlte Umsatzsteuer heißt Vorsteuer. Die Differenz überweist du oder bekommst sie zurück.

## Bevor du anfängst

Unter **Einstellungen**, **Unternehmen** legst du fest, wie du meldest:

- **Sollversteuerung**: Die Steuer entsteht mit der Leistung, auch wenn dein Kunde noch nicht bezahlt hat.
- **Istversteuerung**: Die Steuer entsteht erst mit dem Geldeingang. Das muss das Finanzamt erlaubt haben.
- **Zeitraum**: monatlich, vierteljährlich oder jährlich.

Ohne diese Angaben rechnet OpenFibu mit Sollversteuerung und Vierteljahren und schreibt das als Annahme dazu.

Damit die Zahlen stimmen, müssen alle Umsätze gebucht sein und die Belege dazugehören. Wie das geht, steht unter [Umsätze](./umsaetze.md) und [Belege](./belege.md).

## Voranmeldung prüfen

### Im Browser

1. Öffne **Steuern** und bleib im Reiter **Umsatzsteuer**.
2. Wähle Jahr und Zeitraum. Die Karte zeigt oben die Zahllast (du zahlst) oder den Überschuss (du bekommst zurück).
3. Schau auf die Hinweise in der Karte. „inkl. 3 Entwürfe“ bedeutet: Drei Buchungen sind noch änderbar, der Monat ist noch nicht gesperrt.
4. Klicke auf **Prüfhinweise ansehen**, wenn es welche gibt. Bei jedem Punkt führt **Öffnen** zur passenden Buchung.
5. Klappe in der Tabelle die Gruppen auf, etwa „Steuerpflichtige Umsätze“ oder „Abziehbare Vorsteuerbeträge“. Darunter stehen die einzelnen Kennzahlen, also die nummerierten Felder des amtlichen Formulars.

**Anders rechnen** zeigt dir zum Vergleich einen anderen Zeitraum oder die andere Besteuerungsart. Dabei wird nichts gespeichert.

### Mit deinem Agenten

> Prüf die Umsatzsteuer für das dritte Quartal 2026. Nenn mir die Zahllast, alle offenen Prüfhinweise und jede Buchung, der noch ein Beleg fehlt.

```sh
openfibu ustva preview --month 2026-Q3
openfibu ustva preview --month 2026-07 --method ist
```

`--month` nimmt einen Monat oder ein Quartal.

## Eine Kennzahl bis zur Buchung verfolgen

1. Klicke in der Karte auf **Abgabe und Formular**.
2. Unter „Formularwerte“ steht jede Kennzahl mit Zeile, Bezeichnung und Wert. Umsätze stehen dort in vollen Euro, Steuerbeträge mit Cent, so wie ELSTER es verlangt.
3. Unter „Quellbuchungen“ steht jede Buchung, die in die Meldung eingeht, mit Betrag und Steuer. Ein Klick öffnet sie.
4. Ist eine Buchung falsch, ändere sie, solange sie ein Entwurf ist. Danach in der Karte **Neu berechnen** klicken. Festgeschriebene Buchungen werden storniert und neu gebucht, siehe [Buchungen](./buchungen.md).

## An ELSTER übergeben

Der Ablauf steht im selben Fenster **Abgabe und Formular**:

1. **Monate prüfen**: Schreib die Monate des Zeitraums fest, damit sich nach der Meldung nichts mehr ändert. Siehe [Monat festschreiben](./monat-festschreiben.md).
2. **ELSTER-XML herunterladen**. Gibt es noch Entwürfe, fragt OpenFibu vorher nach.
3. Melde dich bei [Mein ELSTER](https://www.elster.de) an. Öffne „Formulare & Leistungen“, „Datenübernahme“, „XML-Import“ und lade die Datei hoch. Den Betrag in Kennzahl 83 rechnet ELSTER selbst aus.
4. Vergleiche die Werte mit OpenFibu und sende die Meldung in ELSTER ab. Speichere das Übertragungsprotokoll als PDF.
5. Klicke in OpenFibu auf **Als übermittelt erfassen**, lade das Protokoll hoch und trage das Transferticket ein. Das geht nur als Inhaber und nur ohne Entwürfe.

Danach steht in der Karte „Gemeldet am“, und der Termin gilt als erledigt.

Mit der CLI:

```sh
openfibu ustva export --month 2026-Q3 --out ./ustva-elster.xml
```

### Wann es keine Datei gibt

| Fall | Was du stattdessen tust |
| --- | --- |
| Deine Steuernummer kommt nicht aus Sachsen | Die Werte unter „Formularwerte“ in Mein ELSTER abtippen |
| Der Zeitraum liegt ab 2027 | Die Voranmeldung ist gesperrt, bis OpenFibu das amtliche Formular für das Jahr enthält. Buchen kannst du weiter. Spiel das nächste [Update](./aktualisieren.md) ein. Eilt es, lass deinen Agenten Umsätze und Steuer aus den Buchungen des Zeitraums zusammenstellen |
| Der Zeitraum liegt vor 2026 | OpenFibu zeigt die Werte aus deinen Buchungen, aber keine Formularwerte. Trage sie in ELSTER selbst ein |
| Du musst Kennzahl 39 (Sondervorauszahlung) oder 45 melden | Diese Felder in ELSTER von Hand ergänzen |

## Eine Meldung berichtigen

Ändern sich nach der Abgabe die Formularwerte, zeigt die Karte „Berichtigung nötig“. Lade in **Abgabe und Formular** die Datei für die Berichtigung herunter, sende sie über ELSTER und klicke auf **Berichtigung als übermittelt erfassen**. Die erste Meldung bleibt gespeichert.

```sh
openfibu ustva export --month 2026-Q3 --corrected --out ./ustva-berichtigt.xml
```

## Zusammenfassende Meldung

Hast du eine Dienstleistung an ein Unternehmen in einem anderen EU-Land berechnet, gehört sie zusätzlich in die Zusammenfassende Meldung. Das ist eine Liste deiner EU-Kunden mit USt-IdNr. und Summe. Sie ist am 25. nach Ende des Quartals fällig.

Im Browser gibt es dafür noch keine Seite. Dein Agent erledigt es über die CLI:

> Bereite die Zusammenfassende Meldung für das vierte Quartal 2026 vor und prüf, ob die Summe zur Voranmeldung passt.

```sh
openfibu zm preview --period 2026-Q4
openfibu zm export --period 2026-Q4 --out ./zm-elster.csv
```

Die CSV-Datei importierst du in Mein ELSTER. Sie enthält nur Dienstleistungen. Warenlieferungen in die EU, Dreiecksgeschäfte und Berichtigungen früherer Zeiträume trägst du dort selbst ein.

## Kleinunternehmer

Wer im Vorjahr höchstens 25.000 € und im laufenden Jahr höchstens 100.000 € umgesetzt hat, kann auf Umsatzsteuer verzichten. Steht das so in deinem Unternehmensprofil, zeigt der Reiter statt der Voranmeldung deinen Umsatz neben diesen Grenzen.

- Deine Rechnungen haben 0 % und den Hinweis auf § 19 UStG.
- Vorsteuer aus Einkäufen bekommst du nicht zurück.
- Kaufst du Leistungen im Ausland ein, kann trotzdem eine Meldung nötig sein. **Voranmeldung ansehen** zeigt die Werte.
- Rechnungen an EU-Unternehmen ohne Umsatzsteuer, Monatsleistungen und Rückzahlungen an Kunden kann OpenFibu für Kleinunternehmer noch nicht.

Den Stand liest dein Agent mit `openfibu tax vat`.

## EU und Ausland

| Fall | In OpenFibu |
| --- | --- |
| Software oder Dienstleistung von einem EU-Anbieter | Du schuldest die Steuer selbst und ziehst sie meist gleich wieder ab (Kennzahlen 46, 47 und 67) |
| Dieselbe Leistung von außerhalb der EU | Ebenso, mit den Kennzahlen 84, 85 und 67 |
| Ware von einem EU-Unternehmen | Innergemeinschaftlicher Erwerb, etwa Kennzahl 89, mit Vorsteuer in Kennzahl 61 |
| Deine Dienstleistung an ein EU-Unternehmen | Rechnung ohne Steuer als PDF oder ZUGFeRD, Kennzahl 21 und Zusammenfassende Meldung. Beide USt-IdNrn. sind nötig |
| Verkauf an Privatkunden in der EU über OSS | Nicht unterstützt. Melde ihn im OSS-Portal des Bundeszentralamts für Steuern |

Entscheidend ist, was auf dem Beleg steht. Eine Rechnung ohne Steuerbetrag ist nicht automatisch steuerfrei. Lass deinen Agenten bei solchen Belegen den Grund in die Buchung schreiben.

Diese Fälle berechnet OpenFibu nicht: Dreiecksgeschäfte, neue Fahrzeuge aus der EU, Durchschnittssätze für Landwirte, spätere Korrekturen der Vorsteuer nach § 15a UStG und zu Unrecht ausgewiesene Steuer nach § 14c UStG. Kommen sie bei dir vor, ergänze sie in ELSTER oder gib den Zeitraum an deine Steuerberatung.

## Weiter

- [Termine und Steuervorschau](./termine-und-steuervorschau.md): wann die Meldung fällig ist
- [Rechnungen](./rechnungen.md): Rechnungen an EU-Unternehmen schreiben
- [Jahresabschluss](./jahresabschluss.md): die Umsatzsteuererklärung für das ganze Jahr
