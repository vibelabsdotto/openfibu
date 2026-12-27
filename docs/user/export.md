# Export und Steuerberatung

Hier erfährst du, welche Daten du aus OpenFibu herausbekommst, was du deiner Steuerberatung gibst und was du bei einer Prüfung durch das Finanzamt brauchst.

## Welche Ausgabe wofür

| Ziel | Nimm |
| --- | --- |
| Das Finanzamt prüft deine Buchführung | Z3-Export |
| Deine Steuerberatung macht Abschluss oder Steuererklärung | Unterlagen aus dem Jahresabschluss, dazu Listen als CSV |
| Umzug auf einen anderen Server oder Schutz vor Datenverlust | [Sicherung](./sichern.md) |
| Import in DATEV | Gibt es nicht, siehe unten |

## Z3-Export für die Betriebsprüfung

Bei einer Prüfung darf das Finanzamt deine Buchführungsdaten auf einem Datenträger verlangen. Das heißt Z3-Zugriff. OpenFibu packt dafür alles in eine JSON-Datei:

- Beschreibung aller Felder
- Stammdaten mit ihren früheren Ständen
- Journal mit allen Buchungen
- Änderungsverlauf
- Originalbelege
- Prüfsummen, mit denen sich Veränderungen erkennen lassen

Nicht enthalten sind Benutzer, API-Tokens und Bankzugangsdaten.

### Im Browser

1. Öffne **Steuern** und den Reiter **Z3-Export**.
2. Klicke auf **Z3-Export herunterladen**.
3. Lass die Seite offen, bis der Download startet. Mit vielen Belegen dauert das einige Minuten.

Der Export umfasst immer alle Jahre. Ein einzelnes Jahr lässt sich nicht auswählen. Bricht er nach zwei Minuten ab, nimm die CLI.

### Mit deinem Agenten

> Erstell den Z3-Export für die Betriebsprüfung und sag mir, wo die Datei liegt.

```sh
openfibu export z3 --out ./z3-export.json
```

Dafür braucht er einen Token mit den Rechten `read` und `admin`, der einem Inhaber gehört. Wie du ihn anlegst, steht unter [Tokens und Rechte](./tokens-und-rechte.md).

OpenFibu prüft jeden Beleg beim Export. Fehlt eine Datei oder wurde sie verändert, bricht der Export mit einer Meldung ab. Stelle den Beleg dann aus deiner Sicherung wieder her.

## An die Steuerberatung übergeben

Frag zuerst, welche Form deine Steuerberatung möchte. Es gibt zwei Wege.

### Weg 1: Dateien schicken

| Datei | Wo |
| --- | --- |
| Jahresabschluss, Kontennachweis, Anlagenspiegel als PDF | **Buchhaltung**, Reiter **Jahresabschluss** |
| Ausfüllblätter für die Steuererklärungen als PDF und CSV | Ebenda, unter „Einreichen“ |
| Kontosalden zu einem Stichtag als CSV | CLI, siehe unten |
| Kapitalkonten der Gesellschafter als CSV | CLI, siehe unten |
| Alle Buchungen mit Belegen | Z3-Export |

```sh
openfibu report account-statement --as-of 2026-12-31 --format csv --out ./salden-2026.csv
openfibu report capital-accounts --year 2026 --format csv --out ./kapitalkonten-2026.csv
```

Weitere Auswertungen gibt die CLI als JSON aus. Dein Agent kann daraus eine Tabelle machen, wie deine Steuerberatung sie braucht:

| Befehl | Inhalt |
| --- | --- |
| `openfibu report trial-balance --as-of 2026-12-31` | Summen und Salden aller Konten |
| `openfibu report ledger --account <konto> --from 2026-01-01 --to 2026-12-31` | Alle Bewegungen eines Kontos |
| `openfibu report income-statement --from 2026-01-01 --to 2026-12-31` | Gewinn- und Verlustrechnung |
| `openfibu report balance-sheet --as-of 2026-12-31` | Bilanz |
| `openfibu report asset-register --year 2026` | Anlagen mit Abschreibung |

> Stell für meine Steuerberatung die Unterlagen für 2026 zusammen: Summen und Salden, GuV, Anlagen und eine Liste aller Buchungen ohne Beleg. Leg alles als CSV in einen Ordner.

Diese Auswertungen zählen festgeschriebene Buchungen. Sperr deshalb zuerst die Monate, siehe [Monat festschreiben](./monat-festschreiben.md).

### Weg 2: Zugang geben

Lade deine Steuerberatung als Benutzer ein. Sie sieht dann Buchungen, Belege und Auswertungen direkt. Welche Rolle passt, steht unter [Benutzer](./benutzer.md).

Arbeitet sie mit einem eigenen Agenten oder Programm, gib ihr einen Token, der nur lesen darf.

## Kein Anschluss an DATEV

OpenFibu erzeugt keine Datei für DATEV, also auch keinen Buchungsstapel zum Einlesen. In der Hilfe der CLI steht noch `export datev`. Diesen Befehl gibt es nicht, er endet mit „Unbekannter Befehl“. Dasselbe gilt für `export backup` und `export db`.

So kommst du trotzdem weiter:

- **Die Steuerberatung macht nur Abschluss und Erklärungen:** Summen, Salden und Unterlagen reichen meist. Die Konten folgen dem Kontenrahmen SKR04, den sie kennt.
- **Die Steuerberatung braucht einzelne Buchungen:** Lass deinen Agenten aus dem Z3-Export eine CSV mit Datum, Konto, Gegenkonto, Betrag und Text erstellen. Klär vorher die gewünschten Spalten und prüft gemeinsam eine kleine Menge.
- **Die Steuerberatung bucht alles in DATEV:** Dann führe die Bücher nur an einer Stelle. OpenFibu ist dafür nicht gedacht.

## Der Export ist keine Sicherung

Den Z3-Export kannst du nicht wieder in OpenFibu einlesen. Er ist zum Prüfen da. Für den Ernstfall brauchst du Datenbank, Belege und die Datei `.env` vom selben Zeitpunkt. Die Schritte stehen unter [Sichern](./sichern.md).

## Weiter

- [Jahresabschluss](./jahresabschluss.md): alle Unterlagen an einer Stelle
- [Tokens und Rechte](./tokens-und-rechte.md): Zugriff nur zum Lesen
- [Grenzen](./grenzen.md): was OpenFibu insgesamt nicht kann
