# Angebote und Mahnungen

Hier schreibst du ein Angebot, machst daraus eine Rechnung und erinnerst Kunden, die nicht rechtzeitig zahlen. Beides findest du im Menü **Rechnungen**.

## Angebot schreiben

1. Öffne **Rechnungen** und den Reiter **Angebote**. Klicke auf **Angebot erstellen**.
2. Wähle den Kunden und trage Angebotsdatum und „Gültig bis“ ein.
3. Füge die Positionen hinzu. Das geht wie bei [Rechnungen](./rechnungen.md), auch mit Rabatten und hervorgehobenem Text.
4. Klicke auf **Angebot speichern**.

Das Angebot ist jetzt ein Entwurf. Mit **Bearbeiten** änderst du es, solange es niemand bekommen hat. Zahlungsart, Skonto und Anhänge gibt es bei Angeboten nicht. Sie kommen erst in die Rechnung.

### Mit deinem Agenten

> Erstell der Beispiel GmbH ein Angebot über einen Workshop für 1.200 Euro netto, gültig bis Ende November. Zeig mir das PDF.

```sh
openfibu quote add --contact-id <kunden-id> --valid-until 2026-11-30 \
  --item "Workshop | 1 | 1200 | 19"
openfibu quote preview --draft-id <angebots-id> --out ./angebot.pdf
```

## Angebot verschicken

1. Öffne das Angebot und wähle **Status ändern → Als versendet markieren**. OpenFibu vergibt die Nummer und speichert das PDF. Ab dann ist der Inhalt fest.
2. Klicke auf **Senden** oder lade das PDF herunter und schick es selbst.

Die Reihenfolge überrascht: **Senden** erscheint erst nach dem ersten Schritt. Für den Versand aus OpenFibu brauchst du einen eingerichteten [E-Mail-Versand](./e-mail.md).

Danach hältst du fest, wie es ausgeht:

| Status | Bedeutung |
| --- | --- |
| Entwurf | Noch änderbar |
| Versendet | Beim Kunden, Inhalt fest |
| Angenommen | Der Kunde hat zugesagt |
| Abgelehnt | Der Kunde hat abgesagt |
| Abgelaufen | Die Frist ist vorbei. Diesen Status setzt du selbst. |

```sh
openfibu quotes --status sent
openfibu quote update --id <angebots-id> --status accepted
```

## Aus dem Angebot eine Rechnung machen

1. Öffne das Angebot und klicke auf **In Rechnung umwandeln**.
2. Bestätige. OpenFibu legt einen Rechnungsentwurf mit denselben Positionen an.
3. Ergänze Leistungsdatum und Zahlungsziel und stell die Rechnung aus.

```sh
openfibu quote convert --id <angebots-id>
```

Das Angebot bleibt erhalten und lässt sich danach nicht mehr löschen. Umwandeln kannst du Entwürfe sowie versendete und angenommene Angebote, aber keine abgelehnten oder abgelaufenen. Ein umgewandelter Entwurf lässt sich nicht mehr bearbeiten.

## Überfällige Rechnungen finden

Der Reiter **Überfällig** zeigt alle Rechnungen, deren Zahlungsziel vorbei ist, mit offenem Betrag und letzter Mahnung.

Ordne zuerst neue Zahlungseingänge zu, sonst mahnst du Kunden, die schon bezahlt haben. Wie das geht, steht unter [Zahlungen und Korrekturen](./zahlungen-und-korrekturen.md).

## Erinnern und mahnen

Es gibt drei Stufen: Zahlungserinnerung, Mahnung und letzte Mahnung. OpenFibu schlägt die nächste vor.

1. Klicke im Reiter **Überfällig** auf **Erinnern** oder **Mahnen**. Die Knöpfe gibt es auch in der geöffneten Rechnung.
2. Prüfe Stufe, Empfänger und Text der E-Mail.
3. Klicke auf **Erinnern und senden** oder **Mahnen und senden**.

Mit deinem Agenten:

> Gleich zuerst die Zahlungseingänge ab. Zeig mir dann alle überfälligen Rechnungen und den Text der Erinnerung für jede. Schick erst etwas, wenn ich zustimme.

```sh
openfibu reminder overdue
openfibu reminder preview --invoice-id <rechnungs-id> --level 1
openfibu reminder send --invoice-id <rechnungs-id> --level 1 --idempotency-key <neue-uuid>
```

### Per Post oder Telefon gemahnt

Klicke im selben Fenster auf **Als gemahnt markieren** und gib das Datum an. OpenFibu merkt sich die Stufe und verschickt nichts.

```sh
openfibu reminder mark --invoice-id <rechnungs-id> --level 2 --date 2026-11-20 --notes "Per Post"
```

## Was Mahnungen nicht tun

- **Kein automatischer Versand.** Jede Mahnung löst du oder dein Agent aus.
- **Keine Gebühren und Zinsen.** OpenFibu berechnet und bucht keine Mahngebühren oder Verzugszinsen.
- **Kein gerichtliches Mahnverfahren.** Das beantragst du beim Mahngericht. Rechnung und Mahnverlauf lieferst du aus OpenFibu.

## Wenn etwas nicht klappt

| Problem | Lösung |
| --- | --- |
| „Erst die Rechnung senden“ | OpenFibu mahnt nur Rechnungen, die als versendet gelten. Verschicke die Rechnung zuerst. |
| Die Stufe wurde schon versendet | Nimm die nächste Stufe oder setze das Häkchen **Stufe erneut senden**. |
| Der Kunde hat bezahlt, steht aber unter **Überfällig** | Der Zahlungseingang ist noch nicht zugeordnet. |
| **Bearbeiten** fehlt beim Angebot | Es ist schon versendet. Lege ein neues Angebot an. |
| Der Versand scheitert | Prüfe die Adresse und den [E-Mail-Versand](./e-mail.md). Derselbe Auftrag mit demselben Schlüssel verschickt nichts doppelt. |
