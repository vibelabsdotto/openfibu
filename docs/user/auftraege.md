# Fertige Aufträge

Hier findest du Aufträge, die du kopierst und deinem Agenten gibst. Unter jedem steht, was er dabei tut und was bei dir bleibt.

Dein Agent muss dafür [verbunden](./agent-verbinden.md) sein. Für die Fragen reicht ein Token mit „Nur lesen“, für alles andere braucht er „Lesen und buchen“. Den Umsatzabruf darf er nur im Namen eines Inhabers starten.

Die Befehle unter den Aufträgen gehören zur [CLI](./cli.md). Über [MCP](./mcp.md) benutzt dein Agent dieselben Funktionen und sucht sie sich selbst.

## Jede Woche

```text
Mach meine Buchhaltung für diese Woche.

1. Hol neue Umsätze von der Bank. Will die Bank eine Freigabe, sag mir Bescheid und mach mit dem Rest weiter.
2. Such zu jedem offenen Umsatz den passenden Beleg oder die passende Rechnung.
3. Lege die Buchung als Entwurf an und verknüpfe den Beleg.
4. Bist du bei Konto oder Steuer unsicher, buche nichts und lass den Umsatz offen.

Zeig mir am Ende eine Tabelle mit Datum, Empfänger, Betrag, Konto, Beleg und Grund. Darunter die offenen Fragen.
```

**Das tut der Agent.** Er benutzt vor allem diese Befehle:

```sh
openfibu bank sync --json
openfibu bookings --type bank --from 2026-09-01 --to 2026-09-07 --json
openfibu booking suggest --bank-id <umsatz-id> --json
openfibu documents --search "Muster Hosting" --json
openfibu booking entry add <umsatz-id> --help
```

**Das bleibt bei dir.** Du gibst die Bankfreigabe im Browser, beantwortest die Fragen und vergleichst die Entwürfe mit den Belegen.

## Belege nachtragen

```text
Im Ordner ~/Belege/September liegen Rechnungen und Quittungen.

- Prüfe zuerst, welche davon schon in OpenFibu liegen.
- Lade die fehlenden hoch, mit Datum, Aussteller, Rechnungsnummer und Bruttobetrag vom Beleg.
- Ist etwas nicht lesbar, rate nicht, sondern nenn mir die Datei.
- Ordne die neuen Belege danach den offenen Umsätzen zu, wenn Betrag und Aussteller eindeutig passen.

Sag mir zum Schluss, zu welchen Umsätzen noch ein Beleg fehlt. Lösche keine Dateien.
```

**Das tut der Agent.** Er sucht nach vorhandenen Belegen und legt neue ab:

```sh
openfibu documents --search "Muster Hosting" --json
openfibu document add hosting.pdf --date 2026-09-03 --counterparty "Muster Hosting" --number 4711 --amount 119.00 --json
openfibu booking link-doc <buchungs-id> --document-id <beleg-id>
```

**Das bleibt bei dir.** Fehlende Belege besorgst du aus Kundenkonten oder Postfächern, auf die dein Agent keinen Zugriff hat. Mehr dazu unter [Belege](./belege.md).

## Eine Rechnung schreiben

```text
Schreib einen Rechnungsentwurf für die Beispiel GmbH: 10 Stunden Beratung im September zu je 100 Euro netto, 19 % Umsatzsteuer, zahlbar in 14 Tagen.

Gibt es den Kunden noch nicht, frag mich nach Anschrift und E-Mail-Adresse. Erstell mir danach eine Vorschau als PDF. Stell die Rechnung nicht aus und sende nichts.
```

**Das tut der Agent.** Er sucht den Kunden, legt den Entwurf an und lädt die Vorschau:

```sh
openfibu contacts --search "Beispiel GmbH" --json
openfibu invoice add --contact-id <id> --issue-date 2026-09-30 \
  --item "Beratung | 10 | 100.00 | 19 | Std | 2026-09-01 | 2026-09-30" \
  --payment-terms '{"kind":"relative","anchor":"issue_date","days":14}' \
  --idempotency-key <uuid> --json
openfibu invoice preview --draft-id <id> --out entwurf.pdf
```

**Das bleibt bei dir.** Du prüfst Betrag, Zeitraum und Anschrift und stellst die Rechnung in OpenFibu aus. Danach lässt sie sich nur noch stornieren. Mehr dazu unter [Rechnungen](./rechnungen.md).

## Offene Rechnungen nachfassen

```text
Welche Rechnungen sind überfällig? Nenn mir Kunde, Betrag, Tage im Verzug und ob ich schon gemahnt habe. Prüfe vorher, ob die Zahlung bei den Umsätzen schon eingegangen ist. Sende keine Mahnung.
```

**Das tut der Agent.** Er vergleicht Rechnungen und Zahlungen:

```sh
openfibu reminder overdue --json
openfibu invoice payment matches --json
```

**Das bleibt bei dir.** Du entscheidest, wen du mahnst. Der Versand steht unter [Angebote und Mahnungen](./angebote-und-mahnungen.md).

## Am Monatsende

```text
Bereite den September zum Festschreiben vor.

- Sind alle Umsätze da und vollständig zugeordnet?
- Hat jede Ausgabe einen Beleg?
- Gibt es doppelte Buchungen oder Beträge, die aus dem Rahmen fallen?
- Passen Konto und Steuer zum Beleg?

Korrigiere eindeutige Fehler in Entwürfen und nenn mir jede Änderung. Alles andere legst du mir als Frage vor. Sperre den Monat nicht.
```

**Das tut der Agent.** Er geht alle Buchungen des Monats durch:

```sh
openfibu dashboard worklist --json
openfibu bookings --type bank --from 2026-09-01 --to 2026-09-30 --json
openfibu bookings --type entry --from 2026-09-01 --to 2026-09-30 --json
```

**Das bleibt bei dir.** Du öffnest den Monat unter **Buchhaltung → Monate**, siehst alles durch und schreibst ihn fest. Ab dann ist er endgültig. Der Ablauf steht unter [Monat festschreiben](./monat-festschreiben.md).

## Voranmeldung vorbereiten

```text
Bereite die Umsatzsteuer-Voranmeldung für September vor.

Nenn mir jede Kennzahl mit Betrag und erkläre in einem Satz, woraus sie entsteht. Vergleiche mit dem Vormonat und sag mir, was auffällt. Welche Buchungen sind noch Entwurf oder ungeklärt? Übermittle nichts.
```

Meldest du alle drei Monate, schreibst du statt „September“ zum Beispiel „das dritte Quartal“.

**Das tut der Agent.** Er berechnet die Werte und prüft die Buchungen dahinter:

```sh
openfibu ustva preview --month 2026-09 --json
openfibu ustva preview --month 2026-Q3 --json
```

**Das bleibt bei dir.** Du trägst die Werte in ELSTER ein, sendest sie ab und bezahlst. Danach hältst du die Abgabe in OpenFibu fest. Wie das geht, steht unter [Umsatzsteuer](./umsatzsteuer.md).

## Fragen an deine Zahlen

Diese Aufträge ändern nichts. Du kannst sie jederzeit stellen:

```text
Wofür habe ich dieses Jahr am meisten ausgegeben? Nenn mir die zehn größten Posten mit Summe.
```

```text
Vergleiche Einnahmen und Ausgaben der letzten drei Monate. Was hat sich verändert und warum?
```

```text
Welche Abos bezahle ich? Nenn mir Anbieter, Betrag und Rhythmus.
```

```text
Wer schuldet mir noch Geld, und welche Rechnungen muss ich selbst noch bezahlen?
```

**Das tut der Agent.** Er liest die Auswertungen und rechnet daraus die Antwort:

```sh
openfibu dashboard --year 2026 --json
openfibu open-items --json
openfibu report income-statement --from 2026-01-01 --to 2026-09-30 --json
```

Lass dir zu wichtigen Zahlen die Buchungen nennen. Sind noch Umsätze offen oder Entwürfe nicht festgeschrieben, soll er das dazusagen.

## Eigene Aufträge schreiben

- **Zeitraum nennen.** „September 2026“ ist besser als „neulich“.
- **Grenze setzen.** Schreib dazu, was er nicht tun soll, etwa ausstellen, senden oder sperren.
- **Unsicherheit erlauben.** „Lass den Punkt offen und frag mich“ verhindert geratene Buchungen.
- **Nachweis verlangen.** Beleg und Grund zu jeder Buchung machen deine Prüfung schnell.

## Siehe auch

- [Umsätze zuordnen](./umsaetze.md)
- [Tokens und Rechte](./tokens-und-rechte.md)
- [CLI](./cli.md)
