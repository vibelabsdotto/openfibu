# Umsätze

Ein Umsatz ist eine echte Bewegung auf deinem Bankkonto. Hier holst du Umsätze von der Bank, ordnest sie Rechnungen und Belegen zu und legst fest, wie sie gebucht werden.

Der Abruf allein bucht nichts. Ein Umsatz zählt erst in deiner Buchhaltung, wenn er zugeordnet oder kontiert ist. Kontieren heißt: festlegen, auf welches Konto der Buchhaltung er gehört und wie er besteuert wird.

## Umsätze abrufen

Voraussetzung ist ein [Bankzugang über FinTS](./bankzugang-fints.md), ein [Zugang für Vivid](./bankzugang-vivid.md) oder ein [Kontoauszug als Datei](./kontoauszug.md).

1. Öffne **Umsätze** und klicke auf **Umsätze abrufen**.
2. Wartet eine Bank auf dich, steht das beim Konto. Bestätige in der Banking-App oder gib die TAN ein.
3. Du kannst das Fenster schließen, der Abruf läuft weiter.

Der erste Abruf reicht 30 Tage zurück, jeder weitere beginnt kurz vor dem letzten Stand. Ältere holst du im selben Fenster unter **Ältere Umsätze holen**.

Abrufen kann nur der Inhaber. OpenFibu holt nur gebuchte Umsätze in Euro.

### Mit deinem Agenten

> Hol die neuen Umsätze und kontiere alles, was wie im letzten Monat aussieht. Den Rest legst du mir vor.

```sh
openfibu bank sync
openfibu dashboard worklist
```

`dashboard worklist` zeigt, wie viele Umsätze noch offen sind.

## Unklares prüfen

Neue, eindeutige Umsätze übernimmt OpenFibu sofort. Was es nicht sicher einordnen kann, bleibt liegen, zum Beispiel zwei gleich hohe Zahlungen am selben Tag.

1. Klicke nach dem Abruf auf den Hinweis „Umsätze zu klären“ oder öffne den Reiter **Bankabruf** und dort den Import.
2. Sieh dir unter „Bitte prüfen“ den Grund an.
3. Wähle nur aus, was wirklich zusätzlich in deine Bücher gehört, und übernimm die Auswahl.

## Den Überblick behalten

Jeder Umsatz hat einen Status:

| Status | Bedeutung |
| --- | --- |
| Offen | Noch nichts zugeordnet, oder nur ein Teil |
| Zugeordnet, Beleg fehlt | Gebucht, aber ohne Nachweis |
| Erledigt bis Monatsabschluss | Alles da. Die Buchung ist ein Entwurf, bis du den Monat sperrst. |
| Festgeschrieben | Endgültig |

Oben filterst du mit **Alle**, **Ohne Beleg** und **Offen**. Unter **Filter** grenzt du nach Zeitraum, Bankkonto, Beleg und Festschreibung ein. Die Suche findet Gegenpartei, Zweck und Beleg.

## Einen Umsatz bearbeiten

Öffne den Umsatz mit einem Klick. Unter „Verbuchen“ stehen die passenden Wege:

| Was es ist | Weg |
| --- | --- |
| Ein Kunde hat deine Rechnung bezahlt | **Rechnung zuordnen** |
| Du bezahlst eine Rechnung, die schon als offen gebucht ist | **Verbindlichkeit ausgleichen** |
| Es gibt schon einen passenden Buchungsentwurf mit gleichem Betrag | **Buchung zuordnen** |
| Alles andere, etwa Software, Miete oder Bankgebühren | **Neu kontieren** |

Steht im Verwendungszweck die Nummer genau einer offenen Rechnung und stimmt der Betrag, ordnet OpenFibu die Zahlung selbst zu. Mehr dazu unter [Zahlungen und Korrekturen](./zahlungen-und-korrekturen.md).

### Neu kontieren

1. Klicke bei **Neu kontieren** auf **Kontieren**.
2. Gibt es einen Vorschlag aus einer früheren Buchung, prüfe ihn und klicke auf **Übernehmen**.
3. Sonst wählst du das Konto. Bei einer Ausgabe ist es das Sollkonto, bei einer Einnahme das Habenkonto. Das Bankkonto steht schon auf der anderen Seite.
4. Lass den vollen Betrag vom Umsatz stehen. Die Umsatzsteuer rechnet OpenFibu heraus.
5. Wähle Steuerfall und Steuersatz laut Beleg.
6. Hänge den Beleg an und schreib einen kurzen Buchungstext.
7. Lies die Vorschau und klicke auf **Als Entwurf speichern**.

Bis zur Monatssperre kannst du den Entwurf löschen und neu kontieren.

### Mit deinem Agenten

Dein Agent sieht sich zuerst an, wie du ähnliche Umsätze gebucht hast, prüft dann ohne zu schreiben und legt erst danach den Entwurf an:

```sh
openfibu booking suggest --bank-id <umsatz-id>
openfibu booking bulk preview --bank-ids <umsatz-id> --coa <konto-id> \
  --tax-category domestic-purchase --tax-rate-status known --tax-rate 19 \
  --input-tax-deduction deductible --posting-kind manual --document-id <beleg-id>
```

Mit `booking bulk apply`, denselben Angaben und der Prüfsumme aus der Vorschau speichert er. Welche Steuerfälle es gibt, zeigt `openfibu booking tax-cases`.

## Mehrere Umsätze auf einmal

Für gleichartige Umsätze wie Kontogebühren oder ein Monatsabo:

1. Setze in der Liste Häkchen vor die Umsätze, höchstens 100.
2. Klicke auf **Gemeinsam kontieren**.
3. Wähle ein Konto und die Steuerangaben. Sie gelten für alle.
4. Prüfe die Vorschau und speichere.

Passt ein Umsatz nicht, wird keiner gebucht.

## Umsatz aufteilen

Manchmal steckt in einer Zahlung mehr als eine Sache, etwa Büromaterial und ein Fachbuch mit anderem Steuersatz.

1. Kontiere zuerst einen Teilbetrag: Trage bei **Betrag vom Umsatz (EUR)** nur diesen Teil ein.
2. Speichere. Der Umsatz bleibt offen und zeigt unter „Noch zuzuordnen“ den Rest.
3. Kontiere den Rest genauso.

**Rechnung zuordnen** und **Buchung zuordnen** gehen nur, solange von dem Umsatz noch nichts verteilt ist.

## Beleg anhängen

Klicke im Umsatz auf **Beleg zuordnen** und lade die Datei hoch oder wähle einen vorhandenen Beleg. Fehlende Belege findest du mit dem Filter **Ohne Beleg**. Alles Weitere steht unter [Belege](./belege.md).

## Wenn etwas nicht klappt

| Problem | Lösung |
| --- | --- |
| Ein Umsatz fehlt | Er ist vielleicht erst vorgemerkt oder liegt unter **Bankabruf** zur Prüfung. |
| „Bank und Bücher weichen ab“ | Ein Umsatz fehlt, ist doppelt, oder der Anfangsbestand stimmt nicht. Vergleiche mit dem Kontoauszug. |
| Die Vorschau zeigt „Gesperrt“ | Der Grund steht darunter, meist fehlt eine Steuerangabe oder der Monat ist gesperrt. |
| Ein importierter Umsatz lässt sich nicht löschen | Nimm unter **Bankabruf** den ganzen Import zurück. Einzeln geht das nur bei von Hand angelegten Umsätzen ohne Buchung. |
| Eine Zahlung ist falsch zugeordnet | Sieh unter [Zahlungen und Korrekturen](./zahlungen-und-korrekturen.md) nach. |
