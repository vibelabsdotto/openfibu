# Termine und Steuervorschau

Hier siehst du, welche Steuertermine anstehen, wie viel Geld du für Steuern zurücklegen solltest und wann du eine wichtige Umsatzgrenze erreichst.

Alle drei Ansichten brauchen dein Unternehmensprofil. Fehlt es, führt dich der Knopf **Rechtsform wählen** dorthin. Welche Formen es gibt, steht unter [Rechtsformen](./rechtsformen.md).

## Termine

### Im Browser

1. Öffne **Steuern** und den Reiter **Termine**. Die nächsten fünf stehen auch auf der **Übersicht**.
2. Mit **Offen** und **Alle** wählst du, ob erledigte Termine zu sehen sind. Daneben filterst du nach Bereich, etwa Umsatzsteuer oder Jahresabschluss.
3. „Warum?“ zeigt dir, aus welchem Gesetz der Termin kommt und ob er wegen eines Wochenendes oder Feiertags verschoben ist.
4. Hake ab, was du erledigt hast. Das geht nur als Inhaber.

Abhaken ist nur ein Merker. OpenFibu sendet dabei nichts an das Finanzamt und zahlt nichts. Eine Umsatzsteuermeldung, die du unter [Umsatzsteuer](./umsatzsteuer.md) als übermittelt erfasst hast, gilt automatisch als erledigt.

Trage in den Einstellungen dein Bundesland ein. Sonst kann OpenFibu regionale Feiertage nicht berücksichtigen.

### Mit deinem Agenten

> Welche Steuertermine habe ich in den nächsten vier Wochen, und was muss ich dafür noch vorbereiten?

```sh
openfibu deadlines --open true
openfibu deadlines --from 2027-01-01 --to 2027-03-31
```

Jeder Termin hat in der Ausgabe einen Schlüssel und einen Zeitraum. Damit hakt dein Agent ihn ab:

```sh
openfibu deadline done --key <schlüssel> --period <zeitraum> --note "Bezahlt am 10.02."
openfibu deadline reopen --key <schlüssel> --period <zeitraum>
```

### Übliche Termine

| Was | Fällig |
| --- | --- |
| Umsatzsteuer-Voranmeldung | 10. nach Ende des Zeitraums, mit Dauerfristverlängerung einen Monat später |
| Sondervorauszahlung bei monatlicher Meldung mit Dauerfristverlängerung | 10. Februar |
| Zusammenfassende Meldung | 25. nach Ende des Quartals |
| Vorauszahlung Einkommensteuer oder Körperschaftsteuer | 10. März, 10. Juni, 10. September, 10. Dezember |
| Vorauszahlung Gewerbesteuer | 15. Februar, 15. Mai, 15. August, 15. November |
| Steuererklärungen für das Jahr | 31. Juli des Folgejahres, mit Steuerberatung Ende Februar des Jahres danach |

Die Dauerfristverlängerung ist ein Antrag beim Finanzamt, der dir für jede Voranmeldung einen Monat mehr Zeit gibt. Hast du sie, schalte im Unternehmensprofil „Einen Monat mehr Zeit“ ein.

Vorauszahlungen betreffen dich nur, wenn das Finanzamt oder die Gemeinde sie in einem Bescheid festgesetzt hat. Die Beträge stehen dort. Dazu kommen je nach Rechtsform Termine für Aufstellung, Feststellung und Veröffentlichung des Jahresabschlusses.

Lohnsteuer und Sozialabgaben für Beschäftigte sind nicht dabei. Die Termine nennt dir dein Lohnprogramm.

## Steuervorschau

Die Vorschau schätzt die Steuer auf deinen Gewinn für das laufende Jahr. Entwürfe zählen mit, damit du früh etwas siehst.

1. Öffne **Steuern** und den Reiter **Vorschau**.
2. „Zum Zurücklegen“ zeigt, wie viel Geld du für Steuern beiseitelegen solltest.
3. Darunter steht die Aufteilung, je nach Rechtsform Gewerbesteuer, Körperschaftsteuer und Solidaritätszuschlag.
4. Steht unter „Noch zu klären“ der Hebesatz, trag ihn in den Einstellungen ein. Das ist der Prozentsatz deiner Gemeinde für die Gewerbesteuer. Du findest ihn auf ihrer Website.
5. „So ist gerechnet“ zeigt die einzelnen Schritte.

Unter „Genauer rechnen“ kannst du eigene Annahmen einsetzen: den erwarteten Gewinn im ganzen Jahr, Verluste aus Vorjahren und Ausgaben, die steuerlich nicht zählen. **Berechnen** zeigt das Ergebnis und speichert nichts.

```sh
openfibu tax forecast --year 2026
openfibu tax forecast --year 2026 --expected-profit 40000
```

Bist du Einzelunternehmer, Freiberufler oder an einer Personengesellschaft beteiligt, zahlst du auf den Gewinn außerdem Einkommensteuer. Sie ist **nicht** in der Vorschau, weil sie von deinem übrigen Einkommen abhängt. Leg dafür zusätzlich Geld zurück.

## Umsatzgrenzen

Im selben Reiter steht der Abschnitt „Grenzen“. „Bald erreicht“ erscheint ab 80 %, danach „Überschritten“. Du siehst nur die Grenzen, die zu deinem Unternehmen passen.

| Grenze | Wert | Was dann passiert |
| --- | --- | --- |
| **Kleinunternehmer** | 25.000 € im Vorjahr, 100.000 € im laufenden Jahr | Du musst Umsatzsteuer berechnen. Bei 100.000 € gilt das sofort, noch im laufenden Jahr |
| **Umsatzsteuer erst bei Zahlungseingang** | 800.000 € Umsatz im Vorjahr | Die Umsatzsteuer entsteht wieder mit der Leistung |
| **Bilanz statt Einnahmen und Ausgaben** | 800.000 € Umsatz oder 80.000 € Gewinn | Das Finanzamt kann dich zur Bilanz auffordern |
| **E-Rechnung an Unternehmen** | 800.000 € Umsatz in 2026 | Darüber brauchst du ab 2027 das E-Format, darunter ab 2028 |
| **Wirtschaftlicher Betrieb** | 50.000 € Einnahmen (bis 2025: 45.000 €) | Der Gewinn aus diesem Bereich eines gemeinnützigen Vereins wird steuerpflichtig |
| **Größenklasse** | Bilanzsumme, Umsatz und Beschäftigte | Für den Jahresabschluss gelten strengere Regeln |

Im Jahr der Gründung gilt für Kleinunternehmer von Anfang an die Grenze von 25.000 €. Wer in eine der ersten beiden Grenzen läuft, stellt seine Umsatzsteuer im Unternehmensprofil um und schreibt die nächsten Rechnungen entsprechend.

```sh
openfibu tax limits
openfibu tax vat
```

Ein guter Auftrag für jeden Monat:

> Prüf meine Umsatzgrenzen und sag mir, wann ich beim aktuellen Tempo eine davon erreiche.

## Weiter

- [Umsatzsteuer](./umsatzsteuer.md): die Meldung selbst
- [Jahresabschluss](./jahresabschluss.md): die genaue Steuerberechnung am Jahresende
- [Rechnungen](./rechnungen.md): E-Rechnungen schreiben
