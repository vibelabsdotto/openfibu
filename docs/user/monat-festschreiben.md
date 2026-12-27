# Monat festschreiben

Am Monatsende prüfst du deine Buchungen und sperrst den Monat. Damit werden alle Entwürfe endgültig, also festgeschrieben. Das ist der einzige Weg, Buchungen festzuschreiben.

Sperren kann nur der Inhaber.

## Wann du sperrst

Sperre einen Monat, wenn er vorbei ist und alle Umsätze da sind. Ein guter Rhythmus ist einmal im Monat, bevor du die Umsatzsteuer-Voranmeldung abgibst. OpenFibu zwingt dich nicht dazu, erinnert dich aber an den nächsten offenen Monat.

Das Sperren ist kein [Jahresabschluss](./jahresabschluss.md).

## Vorher aufräumen

1. Rufe die [Umsätze](./umsaetze.md) ab und kläre alles, was auf **Offen** steht.
2. Filtere nach **Ohne Beleg** und ergänze fehlende [Belege](./belege.md).
3. Prüfe, ob alle Rechnungen des Monats ausgestellt sind.

Mit deinem Agenten:

> Prüf, ob der Oktober fertig zum Festschreiben ist. Liste auf, was noch fehlt. Sperr noch nichts.

```sh
openfibu period overview
openfibu period preview --period 2026-10
```

Beide Befehle ändern nichts. Der Agent braucht dafür einen Token des Inhabers mit den Rechten `read` und `admin`.

## Vorschau prüfen

1. Öffne **Buchhaltung** und den Reiter **Monate**.
2. Klicke auf den Monat oder auf **Prüfen und sperren**.
3. Vergleiche Umsatzsteuer, Vorsteuer und Zahllast mit dem, was du erwartest. Die Zahllast ist der Betrag, den du dem Finanzamt schuldest.
4. Geh die Liste der Buchungen durch. Ein Klick öffnet die einzelne Buchung.

In der Liste können Buchungen aus anderen Monaten stehen. Das ist richtig so: Es zählen Buchungsdatum und Steuerdatum, und zusammengehörige Zeilen werden immer gemeinsam festgeschrieben.

### Blocker und Hinweise

**Blocker** verhindern das Sperren. **Hinweise** sind Bitten, noch einmal hinzusehen, etwa bei möglichen Doppelbuchungen.

| Meldung | Was du tust |
| --- | --- |
| Ein Originalnachweis fehlt | Beleg hochladen und verknüpfen. |
| Soll- oder Habenkonto fehlt | Buchung öffnen und im Ursprung vervollständigen. |
| Steuerliche Behandlung ungeklärt | Steuerfall und Steuersatz laut Beleg nachtragen. |
| Entwürfe mit Bruchteilen eines Cents | Auf **Auf ganze Cent stellen** klicken und die neuen Beträge prüfen. |
| Rundungsdifferenz offen | Auf **Rundungsdifferenz buchen** klicken. Sperrt nur den letzten Monat des Geschäftsjahres. |

Hast du etwas geändert, klicke auf **Vorschau neu laden**.

## Sperren

1. Schreib bei Bedarf eine Notiz, zum Beispiel „UStVA übermittelt“.
2. Setze das Häkchen, dass du die Buchungen geprüft hast.
3. Klicke auf **Festschreiben und sperren**.

OpenFibu schreibt alle Buchungen fest und sperrt den Monat in einem Schritt. Klappt etwas nicht, wird nichts geändert.

Mit deinem Agenten:

> Der Oktober ist geprüft. Schreib ihn fest und zeig mir danach den Stand.

```sh
openfibu period lock --period 2026-10 \
  --expected-fingerprint <pruefsumme-aus-der-vorschau> --idempotency-key <neue-uuid>
```

Die Prüfsumme sorgt dafür, dass nur festgeschrieben wird, was in der Vorschau stand. Der Schlüssel verhindert, dass derselbe Auftrag zweimal läuft. Der Token braucht die Rechte `write` und `admin`. Willst du diesen Schritt selbst machen, gib deinem Agenten kein `admin`, siehe [Tokens und Rechte](./tokens-und-rechte.md).

## Was danach nicht mehr geht

| Vorhaben | Nach dem Sperren |
| --- | --- |
| Buchung in dem Monat ändern oder löschen | Nein, nur stornieren |
| Neue Buchung mit Datum in dem Monat | Erst nach dem Entsperren |
| Rechnung mit Datum in dem Monat ausstellen | Erst nach dem Entsperren |
| Umsätze von der Bank holen | Ja, sie sind noch keine Buchungen |
| Belege hochladen und ansehen | Ja |
| Berichte und Export | Ja |

Einen Fehler korrigierst du meist, ohne zu entsperren: Storniere die Buchung. OpenFibu legt die Gegenbuchung in den ersten offenen Monat danach.

## Monat wieder öffnen

Das brauchst du nur, wenn etwas in diesem Monat nachgetragen werden muss.

1. Öffne **Buchhaltung → Monate** und klicke auf den gesperrten Monat.
2. Gib eine Begründung ein. Sie steht danach im Verlauf.
3. Klicke auf **Entsperren**.

```sh
openfibu period unlock --period 2026-10 --reason "Beleg nachgereicht"
```

Festgeschriebene Buchungen bleiben festgeschrieben. Du kannst neue ergänzen und falsche stornieren. Danach prüfst und sperrst du den Monat erneut, mit einer neuen Vorschau.

Hast du für den Monat schon eine Umsatzsteuer-Voranmeldung abgegeben, prüfe danach, ob sich die Zahlen geändert haben. Dann ist eine berichtigte Meldung fällig, siehe [Umsatzsteuer](./umsatzsteuer.md).

## Wenn etwas nicht klappt

| Problem | Lösung |
| --- | --- |
| „Die Vorschau hat sich geändert“ | Seit dem Öffnen kam etwas dazu. Vorschau neu laden und noch einmal prüfen. |
| „Sperre Oktober 2026 noch offen“ | Die Antwort des Servers kam nicht an. Klicke auf **Prüfen** und dann auf **Gespeicherten Stand prüfen**. |
| Der Monat ist leer | Du kannst ihn trotzdem sperren. |
| Der Agent bekommt eine Ablehnung | Sein Token gehört keinem Inhaber oder hat kein `admin`. |
