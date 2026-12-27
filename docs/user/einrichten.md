# Einrichten

Hier sagst du OpenFibu, was für ein Unternehmen du hast. Davon hängt ab, welche Konten, Fristen und Steuerseiten du siehst und ob du Rechnungen ausstellen kannst.

## Bevor du anfängst

Lege dir diese Angaben bereit:

- Name und Anschrift deines Unternehmens
- Steuernummer oder USt-IdNr. (deine Umsatzsteuer-Nummer, sie beginnt mit DE)
- bei GmbH, UG und anderen eingetragenen Formen: Registergericht und Registernummer
- der Brief vom Finanzamt, in dem steht, wie oft du Umsatzsteuer meldest

Fehlt dir etwas, kannst du trotzdem beginnen. Das Finanzamt lässt sich überspringen, und alles andere kannst du später ändern.

## Die Fragen beim ersten Start

Nach der ersten Anmeldung öffnet sich die Einrichtung von selbst. Mit „Weiter“ und „Zurück“ bewegst du dich durch die Schritte. Je nach Rechtsform siehst du mehr oder weniger davon.

1. **Was für ein Unternehmen hast du?** Suche deine Rechtsform, etwa GmbH, Freiberufler oder Verein. Bist du unsicher, wähle „Ich weiß es nicht“ und beantworte drei Fragen. Welche Formen es gibt, steht unter [Rechtsformen](./rechtsformen.md).
2. **Dein Unternehmen.** Name, Anschrift, Tätigkeit und Gründungsdatum. Als Einzelunternehmer gibst du deinen Vor- und Nachnamen an, weil er auf Rechnungen stehen muss.
3. **Register und Leitung.** Diese Frage kommt nur, wenn deine Form in ein Register gehört. Bist du noch in Gründung, wähle „Noch nicht eingetragen“.
4. **Umsatzsteuer.** Der wichtigste Schritt, mehr dazu im nächsten Abschnitt.
5. **Finanzamt.** Steuernummer, Finanzamt, Bundesland und Gemeinde. Das Bundesland brauchst du für Feiertage und Fristen, die Gemeinde für die Gewerbesteuer.
6. **Beteiligte und Kapital.** Zum Beispiel Gesellschafter und Stammkapital bei einer GmbH.
7. **Buchführung.** Wie du den Gewinn ermittelst, wann dein Geschäftsjahr beginnt und ob dich eine Steuerberatung vertritt. Mit Steuerberatung gelten längere Fristen.

Am Ende steht „Alles eingerichtet“. Von dort kannst du direkt eine Bank verbinden, eine Rechnung schreiben oder einen Beleg hochladen.

## Umsatzsteuer richtig beantworten

**Berechnest du Umsatzsteuer?** Kleinunternehmer dürfen darauf verzichten, solange der Umsatz im Vorjahr höchstens 25.000 € und im laufenden Jahr höchstens 100.000 € beträgt. Auf ihren Rechnungen steht dann keine Umsatzsteuer.

**Wann ist sie fällig?**

- Wenn die Leistung erbracht ist. Das ist die normale Regel und heißt Sollbesteuerung.
- Wenn der Kunde bezahlt hat. Das heißt Istbesteuerung. Du brauchst dafür die Zustimmung des Finanzamts.

**Wie oft meldest du sie?** Monatlich, alle drei Monate oder einmal im Jahr. Übernimm, was dir das Finanzamt mitgeteilt hat.

**Einen Monat mehr Zeit** wählst du nur, wenn du eine Dauerfristverlängerung beantragt hast. Damit gibst du jede Voranmeldung einen Monat später ab.

## Gewinn ermitteln

| Auswahl | Für wen |
| --- | --- |
| Einnahmen und Ausgaben | Freiberufler und viele Einzelunternehmer. Das Ergebnis ist die [EÜR](./euer.md), die Einnahmenüberschussrechnung. |
| Bilanz | GmbH, UG und alle, die dazu verpflichtet sind. Am Jahresende steht ein [Jahresabschluss](./jahresabschluss.md). |
| Einfache Aufzeichnungen | Formen ohne Pflicht zu den beiden anderen, zum Beispiel manche Vereine. |

OpenFibu zeigt nur, was zu deiner Rechtsform passt, und markiert den üblichen Weg mit „Empfohlen“.

## Rechnungsdaten vervollständigen

Damit du Rechnungen ausstellen kannst, öffne **Einstellungen → Unternehmen**. Die Karte „Bereit zum Ausstellen“ zeigt, was noch fehlt.

1. Ergänze im Firmenprofil Anschrift, Steuernummer oder USt-IdNr., E-Mail-Adresse und Telefon. E-Mail und Telefon sind bei E-Rechnungen Pflicht.
2. Trage unter „Konto auf Rechnungen“ die IBAN ein, auf die Kunden zahlen. Ist die Bank schon verbunden, hilft „Aus Bankkonto übernehmen“.
3. Klicke auf „Firmenprofil speichern“.
4. Lade dein Logo hoch, wenn du eins hast. Es muss ein PNG oder JPEG sein.

Neue Rechnungen übernehmen diese Angaben. Schon ausgestellte Rechnungen bleiben, wie sie sind.

## Bankkonto verbinden

Öffne **Umsätze → Bankzugänge** und wähle „Bank verbinden“. Die Anleitungen dazu:

- [Bankzugang mit FinTS](./bankzugang-fints.md) für Sparkassen, Volksbanken und viele andere
- [Bankzugang bei Vivid](./bankzugang-vivid.md)
- [Kontoauszug hochladen](./kontoauszug.md), wenn deine Bank keinen der beiden Wege anbietet

## Rechnungsnummern festlegen

OpenFibu vergibt die Nummern selbst, zum Beispiel `26R001` für die erste Rechnung 2026. Welche als nächste kommt, siehst du unter **Einstellungen → Unternehmen → Nummernkreise**. Eine Nummer ist erst verbraucht, wenn du die Rechnung ausstellst.

Kommst du mitten im Jahr von einer anderen Software, soll deine Zählung weiterlaufen. Das geht über die CLI, den Kommandozeilenbefehl von OpenFibu. Sieh zuerst nach, ob es für dieses Jahr schon einen Nummernkreis für Rechnungen (`invoice`) gibt:

```sh
openfibu number-ranges list --json
```

Gibt es noch keinen, legst du ihn mit der zuletzt benutzten Nummer an. Hier war das Rechnung 41:

```sh
openfibu number-ranges ensure --kind invoice --prefix R --year 2026 --current 41
```

Gibt es ihn schon, änderst du ihn mit seiner ID. Zurückdrehen lässt sich die Zählung nicht:

```sh
openfibu number-ranges update --id <id> --current 41
```

Die nächste Rechnung heißt dann `26R042`. Für Angebote heißt die Art `quote`, für Belege `receipt`.

## Später etwas ändern

Ziehst du um, wechselst du die Rechtsform oder meldest du die Umsatzsteuer anders, öffne **Einstellungen → Unternehmen** und klicke auf „Ändern“. Mit „Gilt ab“ legst du fest, ab wann die neue Angabe zählt. Alles davor bleibt unverändert.

Dein Agent kann dir den aktuellen Stand zeigen:

```text
Lies mein Unternehmensprofil in OpenFibu und sag mir, welche Angaben für Rechnungen und Voranmeldung noch fehlen. Ändere nichts.
```

```sh
openfibu company profile --json
```

## Nächste Schritte

- [Deinen Agenten verbinden](./agent-verbinden.md)
- [Die erste Rechnung schreiben](./rechnungen.md)
- [Umsätze zuordnen](./umsaetze.md)
