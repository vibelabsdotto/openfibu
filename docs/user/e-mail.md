# E-Mail

Hier richtest du den Versand ein. Danach schickst du Rechnungen, Angebote und Mahnungen direkt aus OpenFibu, und „Passwort vergessen?“ funktioniert.

## Was ohne E-Mail geht

Alles andere. Du stellst Rechnungen aus, lädst das PDF herunter und sendest es mit deinem eigenen Mailprogramm. Einladungen für neue Benutzer verschickt OpenFibu nie selbst, dort bekommst du immer einen Link zum Weitergeben.

## Was du brauchst

OpenFibu sendet über Amazon SES, den E-Mail-Dienst von Amazon Web Services. Andere Anbieter und eigene SMTP-Server gehen derzeit nicht.

Bei Amazon richtest du drei Dinge ein:

1. **Absender bestätigen.** Bestätige in SES deine Domain oder die Adresse, von der die Rechnungen kommen sollen.
2. **Echten Versand freischalten.** Neue Konten dürfen zuerst nur an bestätigte Adressen senden. Den vollen Zugang beantragst du in SES.
3. **Zugangsschlüssel anlegen.** Lege einen eigenen Benutzer an, der nur E-Mails über SES senden darf, und erzeuge für ihn einen Schlüssel.

## In OpenFibu eintragen

1. Öffne die Datei `.env` im Ordner `openfibu` und trage alle vier Werte ein:

   ```text
   SES_ACCESS_KEY_ID=dein-schluessel
   SES_SECRET_ACCESS_KEY=dein-geheimnis
   SES_REGION=eu-central-1
   SES_FROM=OpenFibu <rechnung@example.com>
   ```

   `SES_REGION` ist die Region, in der du den Absender bestätigt hast. Fehlt einer der vier Werte, bleibt der Versand aus.
2. Starte neu:

   ```sh
   docker compose up -d --wait
   ```

3. Sende eine Rechnung an einen Testkontakt mit deiner eigenen E-Mail-Adresse und prüfe, ob sie ankommt.

Die Schlüssel trägst du selbst ein. Gib sie nicht deinem Agenten.

## Eine Rechnung senden

**Im Browser**

Öffne die Rechnung und klicke auf „Senden“. Ist sie noch ein Entwurf, wählst du zwischen „Nur ausstellen“ und „Ausstellen und senden“. Vorher siehst du, an welche Adresse sie geht, und wählst das Format.

**Mit deinem Agenten**

```text
Sende Rechnung 26R014 an die Adresse aus der Rechnung. Zeig mir vorher Empfänger und Betrag und warte auf mein Ja.
```

```sh
openfibu invoice send <id> --confirm-send --idempotency-key <uuid>
```

Ist die Rechnung noch ein Entwurf, stellt dieser Befehl sie vorher aus. Danach lässt sie sich nicht mehr ändern.

## Wer die E-Mail bekommt

OpenFibu nimmt die E-Mail-Adresse des Kunden aus der Rechnung. Pflege sie deshalb im Kontakt, bevor du die Rechnung schreibst.

Andere Adressen sowie Kopien (CC und BCC) sind zunächst gesperrt. Das verhindert, dass eine Rechnung aus Versehen an die falsche Stelle geht. Brauchst du sie, ergänze in `.env` diese Zeile und starte neu:

```text
EMAIL_ALLOW_FREE_RECIPIENTS=true
```

Das gilt nur für Inhaber. Je E-Mail sind höchstens 10 Kopien möglich.

## Grenzen

- Pro Tag gehen höchstens 20 E-Mails je Unternehmen raus. Danach meldet OpenFibu „Tageslimit für E-Mails erreicht.“
- OpenFibu weiß, ob Amazon die E-Mail angenommen hat. Ob sie beim Kunden angekommen ist oder gelesen wurde, weiß es nicht.
- Die Nachrichten sind reiner Text mit der Rechnung als Anhang.

## Wenn der Versand unklar ist

Bricht die Verbindung im falschen Moment ab, weiß OpenFibu nicht, ob die E-Mail rausging. Es sagt dir das und sendet nicht von selbst noch einmal.

1. Öffne die Rechnung und prüfe den Versandstatus.
2. Frag im Zweifel deinen Kunden oder sieh bei Amazon SES nach.
3. Sende erst dann erneut.

Dein Agent wiederholt in diesem Fall denselben Befehl mit demselben `--idempotency-key`. Damit geht keine zweite E-Mail raus.

## Wenn etwas nicht klappt

| Was du siehst | Was du tust |
| --- | --- |
| `email_not_configured` | Einer der vier Werte fehlt, oder du hast danach nicht neu gestartet. |
| `email_send_failed` | Amazon hat die E-Mail abgelehnt. Prüfe, ob der Absender bestätigt und der echte Versand freigeschaltet ist. |
| „Passwort vergessen?“ fehlt bei der Anmeldung | Der Versand ist noch nicht eingerichtet. |

## Siehe auch

- [Rechnungen](./rechnungen.md)
- [Angebote und Mahnungen](./angebote-und-mahnungen.md)
- [Benutzer und Passwörter](./benutzer.md)
