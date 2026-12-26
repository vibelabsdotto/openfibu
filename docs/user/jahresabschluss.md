# Jahresabschluss

OpenFibu führt dich Punkt für Punkt durch den Jahresabschluss: von offenen Buchungen über Steuern bis zu den fertigen Unterlagen für Finanzamt und Register. Am Ende hast du einen festgehaltenen Stand, der sich nicht mehr ändert.

Das funktioniert mit Bilanz (etwa GmbH, UG, KG) und mit EÜR (etwa Einzelunternehmen, GbR, Verein). Die Punkte unterscheiden sich, der Ablauf ist gleich.

## Bevor du anfängst

- Dein **Unternehmensprofil** ist ausgefüllt: Rechtsform, Steuernummer, Finanzamt, Hebesatz der Gemeinde. Siehe [Rechtsformen](./rechtsformen.md).
- Die [Umsätze](./umsaetze.md) des Jahres sind gebucht, die [Belege](./belege.md) zugeordnet.
- Die Abschreibungen sind gebucht, siehe [Anlagen](./anlagen.md). Das geht nur, solange der letzte Monat des Geschäftsjahres offen ist.
- Danach sind alle Monate des Jahres [festgeschrieben](./monat-festschreiben.md). Für die Abschlussbuchungen öffnet OpenFibu den letzten Monat selbst noch einmal.

Du brauchst die Rolle Inhaber.

## Schritt für Schritt im Browser

1. Öffne **Buchhaltung** und den Reiter **Jahresabschluss**. Wähle das Jahr.
2. Oben steht der nächste Schritt, dazu etwa „12 von 20 Punkten erledigt“. Der Knopf daneben bringt dich hin.
3. Arbeite die Punkte von oben nach unten ab. Beim Aufklappen siehst du, was fehlt und welche Zahlen dazugehören.
4. Beantworte unter **Fragen beantworten** die Fragen zum Jahr.
5. Bei einer Bilanz: Klicke bei „Abschlussbuchungen“ auf **Alles buchen**.
6. Klicke auf **Stand festhalten**. Das geht erst, wenn das Jahr vorbei ist.
7. Lade die Unterlagen herunter, unterschreibe sie und lade das PDF wieder hoch, wenn OpenFibu danach fragt.
8. Arbeite unter „Einreichen“ die Mappen ab.

### Punkte abhaken

Vieles prüft OpenFibu selbst, etwa ob jede Buchung einen Beleg hat. Anderes musst du ansehen und bestätigen, zum Beispiel ob offene Rechnungen noch bezahlt werden.

| Knopf | Wirkung |
| --- | --- |
| **Geprüft** | Du bestätigst den Punkt. Ändern sich danach die Zahlen, wird er wieder offen |
| **Trifft nicht zu** | Der Punkt entfällt. Du schreibst kurz dazu, warum |
| **Wieder öffnen** | Nimmt beides zurück |
| **Dort prüfen** | Springt zur passenden Seite, etwa zu den Anlagen |

### Häufige Punkte

| Punkt | Worum es geht |
| --- | --- |
| Bank und Kasse stimmen mit den Auszügen | Der Kontostand am letzten Tag muss in OpenFibu und bei der Bank gleich sein |
| Umsatzsteuer abgestimmt | Die Meldungen des Jahres passen zu den Buchungen |
| Zahlungen für das nächste Jahr abgegrenzt | Eine im Dezember bezahlte Jahresversicherung gehört nur anteilig ins alte Jahr |
| Rückstellungen gebildet und alte aufgelöst | Kosten, die sicher kommen, deren Rechnung aber noch fehlt |
| Abschreibungen gebucht | Siehe [Anlagen](./anlagen.md) |
| Privates ist getrennt | Nur ohne Bilanz: private Zahlungen zählen nicht als Ausgabe |
| Angaben ohne Zahlung eingetragen | Nur mit EÜR: Fahrten, Homeoffice, geplante Anschaffungen |

### Fragen beantworten

Die Fragen klären, was nicht in den Buchungen steht: Beschäftigte im Jahresdurchschnitt, Geschenke, privat Bezahltes für die Firma, Rechtsstreit, Verluste aus Vorjahren. Bei einem Ja fragt OpenFibu nach Betrag oder Einzelheiten. Suche dafür den letzten Steuerbescheid heraus.

### Abschlussbuchungen

Bei einer Bilanz schlägt OpenFibu die nötigen Buchungen vor: Abgrenzungen, die Rückstellung für die Kosten des Abschlusses, Steuern und bei der UG die gesetzliche Rücklage. Sie hängen voneinander ab. **Alles buchen** bucht sie deshalb in der richtigen Reihenfolge und sperrt danach den Monat.

Ist der Monat schon gesperrt, fragt OpenFibu nach einem Grund, öffnet ihn und sperrt ihn gleich wieder. Fehlt der Knopf, steht daneben, was vorher zu erledigen ist.

## Mit deinem Agenten

> Führ mich durch den Jahresabschluss 2026. Erledige, was du aus den Buchungen belegen kannst, und sammle alle Fragen an mich in einer Liste. Buche erst, wenn ich zugestimmt habe.

Dein Agent braucht einen Token mit den Rechten `write` und `admin`, der einem Inhaber gehört. Er geht so vor:

```sh
openfibu closing year --year 2026 --json
openfibu closing questions --year 2026
openfibu closing answer --year 2026 --answers '{"employees":0,"gifts":false}'
openfibu closing proposals --year 2026
openfibu closing book --year 2026 --reason "Abschlussbuchungen 2026"
openfibu closing add --year 2026 --reason "Jahresabschluss 2026"
```

`closing year` nennt immer den nächsten Schritt und den Befehl dazu. `closing add` hält den Stand fest. Einzelne Unterlagen lädt er so, vor dem Festhalten als Entwurf:

```sh
openfibu closing file --year 2026 --name jahresabschluss.pdf --out ./jahresabschluss.pdf
```

## Unterlagen und Unterschrift

| Unterlage | Für wen |
| --- | --- |
| Jahresabschluss zum Unterschreiben | Mit Bilanz |
| Beschluss über Feststellung und Ergebnis | GmbH, UG und andere, deren Gesellschafter den Abschluss beschließen |
| Kapitalkonten | Einzelunternehmen mit Bilanz und Personengesellschaften |
| Kontennachweis, Anlagenspiegel, Überleitung zur Steuerbilanz | Mit Bilanz, als Anlagen |
| Kassenbericht und Tätigkeitsbericht | Gemeinnützige Vereine, siehe [Vereine](./vereine.md) |

Musst du nach dem Festhalten etwas ändern, korrigiere die Buchung und klicke auf **Neuen Stand festhalten**. Der alte bleibt lesbar.

## Einreichen

Unter „Einreichen“ gibt es für jeden Empfänger eine Mappe mit Frist, Anleitung („So geht es“) und Dateien.

| Mappe | Weg |
| --- | --- |
| E-Bilanz | Eigene Vorschau, siehe [E-Bilanz](./e-bilanz.md) |
| Körperschaftsteuer, Gewerbesteuer, Umsatzsteuer, Anlage EÜR, Feststellungserklärung | Werte aus dem Ausfüllblatt in Mein ELSTER abtippen |
| Bilanz hinterlegen oder Abschluss offenlegen | Über publikations-plattform.de. Du musst dich dort einmal ausweisen, fang früh an |

Nach dem Absenden klickst du auf **Einreichung festhalten** und lädst das Protokoll hoch. OpenFibu sendet diese Erklärungen nicht selbst.

Ist das amtliche Formular für das Jahr noch nicht erschienen, stammen die Zeilennummern aus dem Vorjahr. Das steht dann auf dem Ausfüllblatt.

## Gewinn verwenden

Was mit dem Gewinn passiert, entscheidest du nach dem Abschluss: ausschütten, zurücklegen oder ins nächste Jahr übernehmen.

1. Öffne **Steuern** und den Reiter **Ergebnis verwenden**.
2. Sieh dir den Vorschlag an und klicke auf **Prüfen und buchen**.
3. Trage Ausschüttung, Tag des Beschlusses und Tag der Auszahlung ein und lade den Beschluss als Beleg hoch.
4. Buche. Die Buchungen sind Entwürfe, bis du den Monat sperrst.

```sh
openfibu appropriations --year 2026
openfibu appropriation preview --year 2026 --distribution 10000
```

Auf eine Ausschüttung behält die Gesellschaft Kapitalertragsteuer ein. Den Termin zeigt [Termine](./termine-und-steuervorschau.md). Die Kirchensteuermerkmale der Gesellschafter musst du selbst abfragen.

## Was nicht unterstützt ist

- **Anhang und Lagebericht** schreibt OpenFibu nicht. Kleinstgesellschaften brauchen meist keinen, größere erstellen beide selbst.
- **Ohne Bilanz**: abweichendes Geschäftsjahr, Unternehmen in Auflösung sowie Vermietung und Kapitalanlagen.
- **Versicherungsvereine** und **politische Parteien**.
- **Umsatzsteuererklärung mit EU-Waren, Ausfuhren oder besonderen Steuersätzen**: Die Mappe bleibt offen und nennt, welche Werte du selbst ergänzen musst.

In diesen Fällen übergibst du die Zahlen an deine Steuerberatung, siehe [Export](./export.md).
