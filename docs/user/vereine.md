# Vereine

Hier ordnest du die Buchungen deines Vereins den steuerlichen Bereichen zu, erhebst Mitgliedsbeiträge, stellst Spendenbestätigungen aus und erstellst den Kassenbericht. Für gemeinnützige Stiftungen und GmbHs gilt das meiste genauso.

## Einrichten

1. Wähle unter **Einstellungen**, **Unternehmen** die passende Form, etwa „Eingetragener Verein (e. V.)“.
2. Schalte **Gemeinnützig** ein, wenn das Finanzamt das bestätigt hat. Danach steht in der Seitenleiste **Gemeinnützigkeit**, dazu **Mitglieder**.
3. Trage den Bescheid des Finanzamts ein. Ohne ihn kannst du keine Spendenbestätigung ausstellen. Im Browser gibt es dafür noch kein Feld, das erledigt dein Agent:

   ```sh
   openfibu company profile set --charitable-notice-kind exemption \
     --charitable-notice-date 2026-05-04 --charitable-purposes "Förderung des Sports" --dry-run
   ```

   `exemption` ist der Freistellungsbescheid, er gilt fünf Jahre. `determination` ist der Bescheid nach § 60a AO für neue Vereine, er gilt drei Jahre. Zeigt die Vorschau das Richtige, führt er den Befehl ohne `--dry-run` aus.

Ein Verein ohne Gemeinnützigkeit hat statt „Gemeinnützigkeit“ den Punkt **Bereiche** mit drei statt vier Bereichen. Rücklagen und Spenden entfallen dort.

## Die vier Bereiche

Das Finanzamt behandelt die Einnahmen eines gemeinnützigen Vereins unterschiedlich, je nachdem, woher sie kommen.

| Bereich | Was hineingehört | Steuer auf den Gewinn |
| --- | --- | --- |
| **Ideeller Bereich** | Beiträge, Spenden, Zuschüsse und die Kosten dafür | Keine |
| **Vermögensverwaltung** | Zinsen, Miete und Pacht | Keine |
| **Zweckbetrieb** | Einnahmen, die direkt zum Satzungszweck gehören, etwa Kursgebühren | Keine |
| **Wirtschaftlicher Geschäftsbetrieb** | Vereinsfest, Verkauf, Werbung | Erst wenn alle Einnahmen daraus über 50.000 € im Jahr liegen |

Bis 2025 lag die Grenze bei 45.000 €.

### Buchungen zuordnen

1. Öffne **Gemeinnützigkeit** und den Reiter **Bereiche**. Die Liste zeigt zuerst alles „Ohne Bereich“.
2. Prüfe die Vorschläge. Mit der Maus auf dem Vorschlag siehst du den Grund.
3. Übernimm sie gemeinsam oder wähle bei jeder Buchung den Bereich selbst. Mehrere Buchungen kannst du ankreuzen und zusammen zuordnen.

Das geht auch bei festgeschriebenen Buchungen, weil sich Konto und Betrag dabei nicht ändern.

> Ordne alle Buchungen aus 2026 ohne Bereich zu. Übernimm klare Fälle und frag mich beim Rest.

```sh
openfibu sphere bookings --year 2026 --sphere unassigned
openfibu sphere assign --booking-ids <id>,<id> --sphere ideal
```

Die Kürzel sind `ideal`, `assets` (Vermögensverwaltung), `purpose` (Zweckbetrieb) und `business` (wirtschaftlicher Geschäftsbetrieb).

## Mitglieder und Beiträge

### Mitglieder anlegen

Klicke unter **Mitglieder** auf **Mitglied anlegen** und trage Name, Beitrag, Turnus und Eintritt ein. Ist jemand ausgetreten, trage das Datum bei „Austritt“ ein, statt die Person zu löschen.

```sh
openfibu company partner add --role member --name "Kim Beispiel" \
  --fee-amount 60 --fee-interval yearly --joined-on 2026-01-01
```

### Beiträge erheben

1. Öffne den Reiter **Beiträge** und klicke auf **Beiträge erheben**.
2. Wähle Zeitraum und Fälligkeit. Die Vorschau zeigt, wer wie viel zahlt.
3. Klicke auf **Entwurf anlegen**. Einzelne Beträge kannst du im Entwurf noch ändern.
4. Klicke auf **Fällig stellen**.
5. Kommt Geld an, öffne den Lauf, kreuze die Mitglieder an, wähle den Bankumsatz und klicke auf **Zahlung buchen**.

```sh
openfibu fee preview --kind membership --from 2026-01-01 --to 2026-12-31
openfibu fee add --kind membership --from 2026-01-01 --to 2026-12-31 --due-on 2026-02-01
openfibu fee post <lauf>
openfibu fee pay <lauf> --item-ids <betrag>,<betrag> --bank-booking-id <umsatz>
```

Einen Einzug per Lastschrift löst OpenFibu nicht aus. Zieh die Beiträge über deine Bank ein und ordne danach den Zahlungseingang zu.

## Spendenbestätigungen

1. Öffne **Gemeinnützigkeit** und den Reiter **Spenden**. Unter „Noch ohne Bestätigung“ stehen gebuchte Spenden, die einem Kontakt zugeordnet sind.
2. Klicke auf **Bestätigen**, oder auf **Neu** für eine Spende ohne Buchung.
3. Wähle die Art: Geldspende, Sachspende oder Verzicht auf Erstattung. Mehrere Geldspenden einer Person ergeben eine Sammelbestätigung.
4. Prüfe Anschrift, Zweck und bei einem Freistellungsbescheid den Zeitraum darin.
5. Klicke auf **Ausstellen** und lade das PDF herunter.

Mit dem Ausstellen bekommt die Bestätigung eine Nummer und lässt sich nicht mehr ändern. Ist etwas falsch, klicke auf **Ungültig machen**, lass dir das Original zurückgeben und stell eine neue aus.

```sh
openfibu donation candidates --year 2026
openfibu donation issue <id>
openfibu donation pdf <id> --out ./spendenbestaetigung.pdf
```

## Rücklagen

Gemeinnützige Vereine müssen ihr Geld grundsätzlich bis zum Ende des übernächsten Jahres ausgeben. Das entfällt, wenn alle Einnahmen im Jahr höchstens 100.000 € betragen (bis 2025: 45.000 €). Will der Verein für etwas sparen, bildest du im Reiter **Rücklagen** mit **Rücklage bilden** eine Rücklage. OpenFibu zeigt, wie viel er frei zurücklegen darf und was noch auszugeben ist. Eine Buchung entsteht dabei nicht.

```sh
openfibu reserve add --year 2026 --kind project --amount 5000 \
  --purpose "Neues Vereinsheim" --planned-until 2029
```

## Kassenbericht

1. Ordne alle Buchungen zu. Fehlt etwas, steht das im Reiter **Bericht** ganz oben.
2. Prüfe Einnahmen, Ausgaben und Überschuss je Bereich und die beiden Grenzen.
3. Lade **Kassenbericht (PDF)** oder **CSV** herunter.

```sh
openfibu sphere report --year 2026 --format pdf --out ./kassenbericht.pdf
```

Den Bericht zum Unterschreiben für die Mitgliederversammlung, den Tätigkeitsbericht und die Werte für das Finanzamt bekommst du im [Jahresabschluss](./jahresabschluss.md). Dort legst du auch das Protokoll der Versammlung ab.

## Was nicht geht

- Bestätigungen für Spenden, die der Verein an andere Organisationen weiterleitet
- der Rechenschaftsbericht politischer Parteien für den Bundestag
- der Abschluss für das Jahr, in dem die Gemeinnützigkeit wegfällt. Gib ihn an eine Steuerberatung

## Weiter

- [Rechtsformen](./rechtsformen.md)
- [Umsatzsteuer](./umsatzsteuer.md): gilt für Vereine mit Umsatzsteuer genauso
