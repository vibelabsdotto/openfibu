# Belege

Ein Beleg ist der Nachweis zu einem Vorgang, zum Beispiel eine Eingangsrechnung, eine Quittung oder ein Vertrag. Hier lädst du Belege hoch, verknüpfst sie mit Umsätzen und Buchungen und findest heraus, wo noch einer fehlt.

Ein Beleg allein bucht nichts. Erst die [Buchung](./buchungen.md) wirkt auf Gewinn und Umsatzsteuer.

## Beleg hochladen

1. Öffne **Belege** und klicke auf **Beleg hochladen**.
2. Wähle die Originaldatei oder zieh sie in das Fenster. Möglich sind PDF, PNG, JPEG, XML, Text und ZIP bis 10 MB. Es ist immer genau eine Datei je Beleg.
3. Trage das **Belegdatum** ein. Gemeint ist das Datum, das auf dem Beleg steht, nicht das von heute.
4. Ergänze Gegenpartei, Betrag (brutto), Währung und Beschreibung. Je vollständiger, desto leichter findet OpenFibu später den passenden Umsatz.
5. Prüfe das Datum noch einmal und lade hoch. Danach lässt es sich nicht mehr ändern.

Die Belegnummer vergibt OpenFibu.

Sieht ein Beleg aus wie einer, den es schon gibt, weist OpenFibu dich darauf hin. Vergleiche beide. Ist es derselbe, lösche einen davon.

### Mit deinem Agenten

> Leg diese Rechnung als Beleg ab. Datum und Betrag stehen auf der ersten Seite.

```sh
openfibu document add --file ./rechnung.pdf --date 2026-10-05 \
  --counterparty "Beispiel GmbH" --amount 119 --info "Hosting Oktober"
```

Ohne `--date` nimmt der Befehl das heutige Datum. Sag deinem Agenten deshalb, dass er das Datum vom Beleg lesen soll.

## Was nach dem Hochladen fest ist

| Angabe | Änderbar? |
| --- | --- |
| Datei | Nein |
| Belegnummer | Nein |
| Belegdatum | Nein |
| Gegenpartei, Betrag, Währung, Beschreibung | Ja, im Beleg unter **Angaben** und dann **Angaben speichern** |

OpenFibu bewahrt das Original mit einer Prüfsumme auf. Daran erkennt es, ob die Datei seitdem verändert wurde.

Stimmt Datei oder Datum nicht, lösche den Beleg und lade ihn neu hoch. Das geht, solange keine festgeschriebene Buchung, keine Rechnung und kein anderer geschützter Vorgang ihn braucht. Ist **Löschen** gesperrt, steht der Grund daneben.

Löschen entfernt den Beleg wirklich. Einen Papierkorb gibt es nicht.

## Beleg mit einem Umsatz verknüpfen

Der schnellste Weg führt über den Umsatz:

1. Öffne **Umsätze** und wähle den Umsatz.
2. Klicke auf **Beleg zuordnen**.
3. Wähle **Neuer Beleg** für eine Datei von deinem Rechner oder **Vorhandener Beleg** für einen, der schon in OpenFibu liegt. Belege mit passendem Betrag stehen oben.
4. Bestätige die Zuordnung.

Umgekehrt geht es auch: Öffne den Beleg, klicke auf **Verknüpfen** und suche den Umsatz oder die Buchung. Ein Beleg kann zu mehreren Umsätzen gehören, etwa bei einer Rechnung in zwei Raten.

Verknüpfen ändert weder einen Betrag noch den Zahlungsstand.

### Mit deinem Agenten

> Ordne die Belege aus dem Oktober den passenden Umsätzen zu. Bei Zweifeln frag mich.

```sh
openfibu documents --from 2026-10-01 --to 2026-10-31
openfibu bookings --type bank --from 2026-10-01 --to 2026-10-31
openfibu booking link-doc --id <umsatz-id> --document-id <beleg-id>
```

Eine falsche Verknüpfung löst `openfibu booking unlink-doc` mit denselben Angaben.

## Beleg buchen

Ist die Rechnung noch nicht bezahlt oder hast du sie privat ausgelegt, gibt es keinen Umsatz auf dem Konto. Dann buchst du direkt vom Beleg aus:

1. Öffne den Beleg und klicke auf **Buchen**.
2. Wähle, wofür die Ausgabe war und wie sie bezahlt wurde.
3. Prüfe Betrag, Datum und Steuer und klicke auf **Als Entwurf speichern**.

Datum, Betrag und Text übernimmt OpenFibu vom Beleg. Die Felder erklärt die Seite [Buchungen](./buchungen.md).

Wird die Ausgabe über dein Geschäftskonto bezahlt, warte lieber auf den Umsatz und kontiere ihn dort. Sonst steht sie zweimal in den Büchern.

## Fehlende Belege finden

- **Bei den Umsätzen:** Öffne **Umsätze** und wähle den Schnellfilter **Ohne Beleg**. Umsätze mit dem Status „Zugeordnet, Beleg fehlt“ sind schon gebucht, ihnen fehlt nur der Nachweis.
- **Bei den Belegen:** Öffne **Belege** und filtere nach **Nicht verknüpft**. Das sind Belege, zu denen noch ein Umsatz oder eine Buchung fehlt.
- **Vor dem Monatsabschluss:** Ohne prüfbaren Beleg bleibt eine Buchung Entwurf, und ihr Monat lässt sich nicht sperren. Die Vorschau unter [Monat festschreiben](./monat-festschreiben.md) nennt die betroffenen Buchungen.

Mit deinem Agenten:

> Welche Ausgaben aus dem letzten Quartal haben noch keinen Beleg? Schreib mir eine Liste mit Datum, Empfänger und Betrag.

## Beleg herunterladen

Im Beleg liegt unter **Vorschau** die Ansicht der Datei. **Herunterladen** gibt dir das unveränderte Original.

```sh
openfibu document download --id <beleg-id> --out ./beleg.pdf
```

Alle Belege auf einmal bekommst du über den [Export](./export.md).

## Wenn etwas nicht klappt

| Problem | Lösung |
| --- | --- |
| Der Upload wird abgelehnt | Prüfe Dateityp und Größe. Fotos im HEIC-Format vorher als JPEG speichern. |
| Das Belegdatum ist falsch | Es ist fest. Beleg löschen und mit dem richtigen Datum neu hochladen. |
| **Löschen** ist gesperrt | Eine Buchung, ein Umsatz oder eine Rechnung verwendet den Beleg. Löse zuerst diese Verknüpfung. |
| Ein Beleg gehört zu einem Bankimport | Das ist das Original der Bank. Es bleibt als Nachweis erhalten und nimmt keine Angaben an. |
| Die Rechnung ist in Dollar | Trage Betrag und Währung wie auf dem Beleg ein. Gebucht wird der Eurobetrag, der vom Konto abging. |
