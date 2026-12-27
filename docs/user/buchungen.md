# Buchungen

Eine Buchung hält fest, was ein Vorgang in deiner Buchhaltung bewirkt: von welchem Konto auf welches, wie viel und mit welcher Steuer. Hier lernst du, eine Buchung ohne Bankumsatz anzulegen, zu korrigieren und mehrere auf einmal zu erfassen.

Die meisten Buchungen entstehen nebenbei, wenn du [Umsätze](./umsaetze.md) kontierst oder [Rechnungen](./rechnungen.md) ausstellst. Alle stehen unter **Buchhaltung** im Reiter **Buchungen**.

## Soll und Haben in einem Absatz

Jede Buchung nennt zwei Konten. Im **Soll** steht, wohin der Wert geht, im **Haben**, woher er kommt. Kaufst du Software vom Bankkonto, steht das Softwarekonto im Soll und die Bank im Haben. OpenFibu verwendet den Kontenrahmen SKR04, eine verbreitete Liste mit nummerierten Konten.

## Entwurf und festgeschrieben

| Status | Was er bedeutet |
| --- | --- |
| Entwurf | Zählt in Vorschauen mit. Du kannst ihn noch löschen. |
| Festgeschrieben | Endgültig. Ändern und löschen geht nicht mehr, nur stornieren. |
| Storniert | Durch eine Gegenbuchung aufgehoben. Beide bleiben sichtbar. |

Neue Buchungen sind immer Entwürfe. Festgeschrieben werden sie nur, wenn du ihren Monat sperrst, siehe [Monat festschreiben](./monat-festschreiben.md). Einzelne Buchungen lassen sich nicht festschreiben.

## Ausgabe ohne Bankumsatz buchen

Das brauchst du, wenn du etwas privat bezahlt hast, bar bezahlst oder eine Rechnung erst später überweist.

1. Öffne **Buchhaltung** und klicke auf **Buchung anlegen**. Liegt der Beleg schon in OpenFibu, öffne ihn und klicke auf **Buchen**. Dann sind Datum, Betrag und Text ausgefüllt.
2. Lass bei „Was buchst du?“ die Auswahl **Ausgabe** stehen.
3. Wähle unter „Wofür?“ das Konto, etwa Bürobedarf oder Miete.
4. Wähle unter „Wie bezahlt?“ den passenden Weg aus der Tabelle unten.
5. Trage den Bruttobetrag und das Buchungsdatum ein. Machst du eine EÜR (Gewinnermittlung nach Zahlungen), zählt der Tag, an dem du bezahlt hast.
6. Prüfe Steuerfall, Steuersatz und Vorsteuerabzug.
7. Schreib einen kurzen Buchungstext, etwa „Hosting Dezember“.
8. Klicke auf **Als Entwurf speichern**.

| „Wie bezahlt?“ | Wann |
| --- | --- |
| **Noch offen** | Die Rechnung ist noch nicht bezahlt. Kommt der Umsatz von der Bank, gleichst du sie dort aus. Bei einer EÜR gibt es diese Auswahl nicht, weil erst die Zahlung zählt. |
| **Selbst ausgelegt** | Du oder ein Gesellschafter hat aus eigener Tasche bezahlt. |
| **Kasse** | Bar aus der Firmenkasse. |
| **Bankkonto** | Nur, wenn dieser Umsatz nicht über den Bankabruf kommt. Sonst zählt er doppelt. |
| **Anderes Konto** | Alles Übrige, zum Beispiel ein Verrechnungskonto. |

OpenFibu zeigt nur die Wege, die zu deiner Rechtsform passen.

Für alles, was keine Ausgabe ist, wählst du **Andere Buchung** und gibst Sollkonto und Habenkonto selbst an.

### Mit deinem Agenten

> Ich habe am 5. Oktober Druckerpapier für 59,50 Euro privat bezahlt. Der Beleg liegt schon in OpenFibu. Buch das als Entwurf und zeig mir vorher Konten und Steuer.

```sh
openfibu booking add --type entry --date 2026-10-05 --amount 50 --tax-amount 9.50 \
  --coa <sollkonto-id> --counter-coa <habenkonto-id> --document-id <beleg-id> \
  --tax-category domestic-purchase --tax-rate-status known --tax-rate 19 \
  --input-tax-deduction deductible --posting-kind manual --notes "Druckerpapier"
```

`--amount` ist hier der Nettobetrag, die Steuer steht in `--tax-amount`. Die Konten samt ID liefert `openfibu skr`.

## Steuerfall wählen

Der Steuerfall sagt, warum Umsatzsteuer anfällt oder nicht. Er hängt am Beleg, nicht am Konto.

| Steuerfall | Typisch für |
| --- | --- |
| Eingangsrechnung Inland | Einkauf in Deutschland, mit 19 %, 7 % oder ohne Umsatzsteuer |
| Steuerpflichtiger Inlandsumsatz | Einnahme in Deutschland mit Umsatzsteuer |
| Kleinunternehmerumsatz | Einnahme ohne Umsatzsteuer nach § 19 UStG |
| Reverse Charge Eingangsleistung | Rechnung aus dem Ausland ohne Umsatzsteuer, etwa Software aus Irland. Du meldest die Steuer selbst. |
| Nicht umsatzsteuerbarer Vorgang | Privateinlage, Darlehen, Schadensersatz |

- **Vorsteuerabzug** heißt, dass du die gezahlte Umsatzsteuer vom Finanzamt zurückbekommst. Kleinunternehmer dürfen das nicht, OpenFibu stellt es bei ihnen passend ein.
- **Steuerdatum:** Bleibt es leer, gilt das Buchungsdatum. Bei manchen Fällen ist es Pflicht, meist ist es der Tag der Leistung.
- **„Noch nicht buchbar“:** Solche Fälle kennt OpenFibu, kann sie aber noch nicht buchen. Speichern bleibt gesperrt. Weiche nicht auf einen anderen Steuerfall aus. Lass den Umsatz offen und kläre ihn mit deiner Steuerberatung.

Die vollständige Liste zeigt `openfibu booking tax-cases`. Mehr dazu unter [Umsatzsteuer](./umsatzsteuer.md).

## Entwurf ändern oder löschen

Öffne die Buchung und klicke auf **Löschen**. Danach legst du sie richtig neu an. Ändern kann dein Agent einen Entwurf auch direkt:

```sh
openfibu booking update --id <buchungs-id> --notes "Druckerpapier Oktober"
```

Entwürfe, die OpenFibu aus einer Rechnung, einer Zahlung oder einer Anlage erzeugt hat, sind geschützt. Korrigiere dort, wo sie entstanden sind.

## Festgeschriebene Buchung stornieren

Ein Storno löscht nichts. OpenFibu legt eine zweite Buchung mit umgekehrtem Vorzeichen an, und beide bleiben im Journal.

1. Öffne die Buchung und klicke auf **Stornieren**.
2. Prüfe das Datum der Gegenbuchung. Vorgeschlagen ist der Tag der Buchung. Ist dieser Monat gesperrt, nimmt OpenFibu den ersten offenen Tag danach.
3. Gib eine Begründung mit mindestens 10 Zeichen ein.
4. Bestätige und lege die richtige Buchung neu an.

```sh
openfibu booking reverse --id <buchungs-id> --reason "Falsches Konto gewählt"
```

Die Gegenbuchung ist ein Entwurf, bis du ihren Monat sperrst. Bis dahin kannst du sie löschen, dann gilt die ursprüngliche Buchung wieder.

Gehört die Buchung zu einer Rechnung, stornierst du die Rechnung, siehe [Zahlungen und Korrekturen](./zahlungen-und-korrekturen.md).

## Sammelbuchung

Viele gleichartige Umsätze buchst du in einem Schritt: Häkchen setzen, **Gemeinsam kontieren**, ein Konto und ein Steuerfall für alle. Die Schritte stehen unter [Umsätze](./umsaetze.md). Das geht mit höchstens 100 Umsätzen, und entweder werden alle gebucht oder keiner.

Buchungen ohne Bankumsatz legst du einzeln an. Eine Sammelbuchung mit mehreren Konten in einem Buchungssatz gibt es nicht. Teile sie in einzelne Buchungen auf oder lass das deinen Agenten tun.

## Wenn etwas nicht klappt

| Problem | Lösung |
| --- | --- |
| „Es fehlt noch: …“ | Fülle die genannten Felder aus. Erst dann lässt sich speichern. |
| Der Monat ist gesperrt | Nimm ein Datum in einem offenen Monat oder [entsperre den Monat](./monat-festschreiben.md). |
| Das Bankkonto fehlt in der Auswahl | Es steht unter **Anderes Konto** oder ist noch nicht angelegt, siehe [Bankzugang](./bankzugang-fints.md). |
| Der Beleg ist in Dollar | Trage den Eurobetrag ein und schreib den Kurs in die Herleitung. |
| **Stornieren** fehlt | Die Buchung ist noch ein Entwurf, schon storniert oder gehört zu einer Rechnung. |
