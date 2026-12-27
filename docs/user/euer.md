# EÜR

Die Einnahmenüberschussrechnung (kurz EÜR) ist die einfache Art, den Gewinn zu ermitteln: Einnahmen minus Ausgaben. Hier liest du sie in OpenFibu und überträgst sie in die Anlage EÜR deiner Steuererklärung.

## Für wen sie gilt

Die EÜR nutzen Freiberufler, die meisten Einzelunternehmen, GbRs und viele Vereine. GmbH, UG, OHG und KG brauchen eine Bilanz. Was für dich eingestellt ist, steht unter **Einstellungen**, **Unternehmen** bei „Gewinnermittlung“. Einen Überblick gibt [Rechtsformen](./rechtsformen.md).

Es zählt der Tag, an dem Geld fließt. Eine Rechnung vom Dezember, die im Januar bezahlt wird, gehört ins neue Jahr.

## EÜR lesen

### Im Browser

1. Öffne **Steuern** und wähle den Reiter **EÜR**.
2. Stell oben das Jahr ein.
3. Lies von oben nach unten: Betriebseinnahmen, Betriebsausgaben, sonstige Positionen, Gewinn oder Verlust.
4. Kläre die Hinweise über der Tabelle, bevor du mit den Zahlen arbeitest.

Die EÜR zählt nur festgeschriebene Buchungen. Fehlt etwas, ist der Monat wahrscheinlich noch offen. Schreib ihn fest, siehe [Monat festschreiben](./monat-festschreiben.md), und klicke dann auf **Neu berechnen**.

### Mit deinem Agenten

> Zeig mir die EÜR für 2026. Welche Ausgaben sind gegenüber dem Vorjahr stark gestiegen, und welche Buchungen fehlen noch, weil ihr Monat offen ist?

```sh
openfibu euer --year 2026
openfibu period overview
```

`period overview` zeigt, welche Monate schon gesperrt sind.

## Hinweise verstehen

| Hinweis | Was dahintersteckt | Was du tust |
| --- | --- | --- |
| Berechnung unvollständig | Mindestens eine Buchung lässt sich nicht sicher zuordnen | **Buchung öffnen** und die Angabe ergänzen oder die Buchung stornieren und neu buchen |
| Vorgänge in Fremdwährung | Buchungen in Dollar oder anderer Währung. OpenFibu rechnet sie nicht um, sie fehlen in der Summe | Den Eurobetrag selbst ermitteln und bei der Übertragung berücksichtigen |
| Umsatzsteuer rund um den Jahreswechsel | Zahlungen ans Finanzamt kurz vor oder nach Neujahr können zum anderen Jahr gehören | Prüfen, für welchen Zeitraum die Zahlung war |

Für den letzten Punkt gibt es eine feste Regel: Umsatzsteuer, die du innerhalb von zehn Tagen um den Jahreswechsel zahlst und die auch in dieser Zeit fällig war, zählt zu dem Jahr, für das sie gilt.

Meldet OpenFibu, dass eine Zahlung gegen ein Verbindlichkeitskonto gebucht ist, fehlt der EÜR die Ausgabe. Storniere dann beide Buchungen und buche die Zahlung direkt auf das passende Ausgabenkonto. Dein Agent kann das übernehmen:

> Die EÜR meldet eine Zahlung gegen ein Verbindlichkeitskonto. Zeig mir die beiden Buchungen und schlag die Korrektur vor. Buche erst nach meinem Ja.

## In die Anlage EÜR übertragen

Die Anlage EÜR ist das amtliche Formular zur Steuererklärung. OpenFibu ordnet deine Konten den Zeilen zu. Das Formular ist für 2026 hinterlegt.

1. Scrolle im Reiter **EÜR** zu „Zeilen der Anlage EÜR 2026“.
2. Kläre zuerst, was unter „Noch zu klären“ steht. Diese Konten passen auf keine eindeutige Zeile und fehlen deshalb in den Summen.
3. Melde dich bei [Mein ELSTER](https://www.elster.de) an und öffne die Anlage EÜR für das Jahr.
4. Übertrage Zeile für Zeile Betrag und Kennzahl. Ist ein Teil einer Ausgabe nicht abziehbar, etwa bei Bewirtung, steht er gesondert dabei.
5. Vergleiche am Ende den Gewinn in ELSTER mit dem Gewinn in OpenFibu.

OpenFibu sendet die Anlage EÜR nicht an das Finanzamt. Auch eine Importdatei gibt es nicht.

## Was in keiner Zahlung steht

Manches mindert deinen Gewinn, ohne dass Geld vom Konto geht: Fahrten mit dem privaten Auto, die Pauschale fürs Homeoffice oder ein Investitionsabzugsbetrag für eine geplante Anschaffung. Diese Angaben stehen nicht im Reiter **EÜR**. Du trägst sie im [Jahresabschluss](./jahresabschluss.md) beim Punkt „Angaben ohne Zahlung eingetragen“ ein.

Dort bekommst du auch das Ausfüllblatt als PDF. Es enthält beides, deine Buchungen und diese Angaben. Nimm deshalb für die endgültige Erklärung das Ausfüllblatt aus dem Jahresabschluss.

Teure Anschaffungen wie ein Laptop oder eine Maschine zählen nicht sofort in voller Höhe. Sie werden über mehrere Jahre abgeschrieben, siehe [Anlagen](./anlagen.md).

## Mehrere Beteiligte

Bei einer GbR oder einer anderen Personengesellschaft zeigt der Reiter zusätzlich „Anteile am Ergebnis“. Grundlage sind die Beteiligten und Anteile aus den Einstellungen. Für das Finanzamt gibt es im Jahresabschluss die Mappe „Feststellungserklärung“ mit der Verteilung.

## Was noch nicht geht

- **Anlage EÜR für andere Jahre als 2026**: Die Rechnung selbst funktioniert, die Zeilennummern fehlen. Übertrage die Werte nach ihrer Bezeichnung.
- **Leistungen aus dem Ausland, deren Vorsteuer du nur zum Teil abziehen darfst**: Hier kann OpenFibu die EÜR nicht berechnen und sagt das. Gib den Fall an deine Steuerberatung.
- **Vermietung und Kapitalanlagen als Privatperson**: Dafür gibt es eigene Formulare (Anlage V und Anlage KAP), die OpenFibu nicht ausfüllt.

## Weiter

- [Jahresabschluss](./jahresabschluss.md): der geführte Weg bis zur Abgabe
- [Umsatzsteuer](./umsatzsteuer.md): Voranmeldung und Formularwerte
- [Export und Steuerberatung](./export.md): was du weitergeben kannst
