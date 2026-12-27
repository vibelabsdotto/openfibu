# Zahlungen und Korrekturen

Hier ordnest du Zahlungseingänge deinen Rechnungen zu und behebst Fehler in Rechnungen, die schon beim Kunden sind.

## Bankeingang zuordnen

1. Rufe die [Umsätze](./umsaetze.md) ab.
2. Öffne die Rechnung und klicke auf **Zahlung zuordnen**. Du landest bei den offenen Umsätzen.
3. Öffne den Zahlungseingang und wähle **Rechnung zuordnen**.
4. Suche die Rechnung nach Nummer oder Kunde.
5. Prüfe, was unter „Danach offen“ steht, und setze das Häkchen.
6. Klicke auf **Zahlung erfassen**.

OpenFibu bucht die Zahlung gegen die offene Rechnung. Buche den Eingang nicht zusätzlich als Einnahme, sonst zählt er doppelt.

### Mit deinem Agenten

> Gleich die Zahlungseingänge mit den offenen Rechnungen ab. Ordne eindeutige Treffer zu und leg mir den Rest als Liste vor.

```sh
openfibu invoice payment matches
openfibu invoice payment apply-match --bank-id <umsatz-id>
```

Eindeutig ist ein Treffer nur, wenn die Rechnungsnummer im Verwendungszweck steht und der Betrag genau dem offenen Rest entspricht. Alles andere ist ein Vorschlag, den OpenFibu nicht von selbst bucht.

## Wenn der Betrag nicht passt

| Fall | Was passiert | Was du tust |
| --- | --- | --- |
| Teilzahlung | Die Rechnung bleibt mit dem Rest offen. | Die nächste Zahlung genauso zuordnen. |
| Überzahlung | Der Mehrbetrag steht als Guthaben des Kunden. | Zurückzahlen, siehe unten. |
| Eine Überweisung für mehrere Rechnungen | Der ganze Betrag geht immer auf eine Rechnung. | Noch nicht möglich. Lass den Umsatz offen und kläre die Buchung mit deiner Steuerberatung. |
| Kunde zieht Skonto ab | Der Abzug bleibt als Rest offen. | OpenFibu bucht Skonto noch nicht automatisch. Lass den Rest von deiner Steuerberatung einordnen. |

## Zahlung ohne Bankumsatz erfassen

Hat der Kunde bar bezahlt, gibt es keinen Umsatz zum Zuordnen. Im Browser geht das noch nicht, dein Agent kann es:

> Die Beispiel GmbH hat die Rechnung am 12. November bar bezahlt, 119 Euro. Erfass das über das Kassenkonto.

```sh
openfibu accounts
openfibu invoice payment add <rechnungs-id> --amount 119 --paid-at 2026-11-12 \
  --bank-account-id <kassenkonto-id> --idempotency-key <neue-uuid>
```

Nutze das nicht für Zahlungen, die noch über den Bankabruf kommen.

**Prüfe Rechnung und Betrag, bevor du speicherst.** Eine erfasste Zahlung lässt sich nicht löschen oder auf eine andere Rechnung umhängen.

## Rechnung stornieren

Eine ausgestellte Rechnung änderst du nie direkt. Du stornierst sie und schreibst eine neue. Ein Storno gilt immer für die ganze Rechnung, eine Teilgutschrift gibt es noch nicht.

### Noch nicht bezahlt

1. Öffne die Rechnung und wähle **Weitere Aktionen → Stornieren**.
2. Gib eine Begründung ein. Sie steht auf der Stornorechnung.
3. Klicke auf **Stornieren**.
4. Lade die Stornorechnung unter **Herunterladen** und schick sie deinem Kunden.
5. Klicke auf **Neue Rechnung aus dieser**, korrigiere den Fehler und stell sie aus.

Die Stornorechnung bekommt eine eigene Nummer und das heutige Datum. Der laufende Monat muss dafür offen sein.

```sh
openfibu invoice update --id <rechnungs-id> --status cancelled --cancel-reason "Falsche Menge"
```

### Schon ganz oder teilweise bezahlt

Dann musst du dich mit dem Kunden zuerst über die Rückzahlung einigen, zum Beispiel per E-Mail.

1. Lade diese Vereinbarung unter **Belege** hoch.
2. Öffne die Rechnung und wähle **Weitere Aktionen → Stornieren**.
3. Wähle die Vereinbarung aus und trage ihr Datum und eine Begründung ein.
4. Klicke auf **Stornieren**.

Das bezahlte Geld steht jetzt als Guthaben des Kunden in der Buchhaltung. Es ist noch nicht zurückgezahlt.

## Geld zurückzahlen

OpenFibu überweist nichts. Du zahlst in deinem Banking zurück, danach hält dein Agent die Rückzahlung fest. Im Browser gibt es dafür noch kein Formular.

> Ich habe der Beispiel GmbH heute 119 Euro zur stornierten Rechnung zurücküberwiesen. Such den Umsatz und den Beleg und erfass die Rückzahlung. Zeig mir vorher, was du einträgst.

```sh
openfibu invoice show <rechnungs-id>
openfibu invoice correction show <rechnungs-id>
openfibu invoice refund add <rechnungs-id> --kind consideration --correction-id <storno-id> \
  --source-payment-id <zahlungs-id> --amount 119 --refunded-at 2026-11-20 \
  --bank-account-id <konto-id> --booking-id <umsatz-id> --document-id <beleg-id> \
  --reference "Rückzahlung Beratung" --reason "Rechnung storniert" \
  --idempotency-key <neue-uuid>
```

- **Nach einem Storno** gilt `--kind consideration` mit der ID des Stornos.
- **Bei einer Überzahlung** gilt `--kind overpayment` ohne `--correction-id`. Die Rechnung bleibt bestehen.

Das geht noch nicht bei Kleinunternehmern, bei EU-Rechnungen mit Reverse Charge und bei Rechnungen mit einzeln vereinbarten Monatsleistungen.

## Stornorechnung per E-Mail senden

Auch das macht dein Agent, sobald der [E-Mail-Versand](./e-mail.md) eingerichtet ist:

```sh
openfibu invoice correction send <rechnungs-id> --confirm-send --idempotency-key <neue-uuid>
```

## Wenn etwas nicht klappt

| Problem | Lösung |
| --- | --- |
| Die Rechnung fehlt in der Auswahl | Sie ist noch ein Entwurf, schon bezahlt oder storniert. |
| „Keine neue Zahlung aus diesem Umsatz“ | Der Umsatz ist schon gebucht, kein Eingang oder nicht in Euro. Lösche zuerst eine falsche Kontierung, falls sie noch ein Entwurf ist. |
| Storno wird abgelehnt | Meist ist der Monat des Stornodatums gesperrt. [Entsperre ihn](./monat-festschreiben.md) oder nimm bei bezahlten Rechnungen ein Datum in einem offenen Monat. |
| „Zahlungsauftrag noch ungeklärt“ | Klicke auf **Gespeicherten Stand prüfen**. So entsteht keine zweite Zahlung. |
| Kunde hat bezahlt, die Rechnung steht noch auf offen | Umsätze abrufen und die Zahlung zuordnen. |
