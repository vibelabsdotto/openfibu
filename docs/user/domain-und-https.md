# Domain und HTTPS

Hier machst du OpenFibu unter einer eigenen Adresse erreichbar, zum Beispiel vom Handy oder von einem zweiten Rechner. Die Verbindung ist danach verschlüsselt.

Mit [Coolify](./coolify.md) brauchst du diese Seite nicht. Dort trägst du die Adresse beim Dienst ein.

## Bevor du anfängst

- OpenFibu läuft schon auf einem Server mit fester öffentlicher Adresse. Wie das geht, steht unter [Installieren](./installieren.md).
- Du hast eine Domain und darfst ihre DNS-Einträge ändern.
- **Dein eigener Zugang ist angelegt.** Solange es noch keinen Benutzer gibt, kann jeder, der die Seite erreicht, das erste Konto anlegen. Erledige das also vorher über SSH.

## Adresse einrichten

1. Lege bei deinem Domain-Anbieter einen DNS-Eintrag an, der auf deinen Server zeigt. Im Beispiel ist das `buchhaltung.example.com`.
2. Öffne die Ports 80 und 443 in der Firewall. Kein anderes Programm darf sie benutzen.
3. Trage in der Datei `.env` im Ordner `openfibu` diese beiden Werte ein:

   ```text
   OPENFIBU_URL=https://buchhaltung.example.com
   COMPOSE_PROFILES=https
   ```

   `OPENFIBU_URL` steht dort schon mit der alten Adresse. Ändere die Zeile, statt eine zweite anzulegen.
4. Starte neu:

   ```sh
   docker compose up -d --wait
   ```

OpenFibu startet nun zusätzlich Caddy. Das Programm holt ein Zertifikat für deine Domain und erneuert es selbst.

## Danach

Ab jetzt gilt nur noch die neue Adresse. Die alte öffnet zwar noch die Seite, aber die Anmeldung klappt dort nicht mehr.

- Melde dich im Browser neu an.
- Melde die CLI unter der neuen Adresse an. Sie speichert Tokens je Adresse:

  ```sh
  pbpaste | openfibu auth login --instance https://buchhaltung.example.com --token-stdin
  ```

- Benutzt du einen Kontext, ersetze darin die Adresse. Wie das geht, steht unter [CLI](./cli.md).

## Am Handy

Die Oberfläche passt sich kleinen Bildschirmen an. Öffne deine Adresse im Browser des Handys und melde dich an. Eine eigene App gibt es nicht.

## Wenn du schon einen Webserver betreibst

Laufen auf dem Server bereits nginx, Traefik oder ein eigener Caddy, sind die Ports 80 und 443 belegt. Dann übernimmt dein Webserver die Verschlüsselung:

1. Lass `COMPOSE_PROFILES` weg und trage nur `OPENFIBU_URL` ein.
2. Leite die Domain an `127.0.0.1:3080` weiter.
3. Lass deinen Webserver die Kopfzeile `X-Forwarded-For` selbst setzen und mitgeschickte Werte verwerfen. OpenFibu begrenzt damit Anmeldeversuche je Absender.

Ein Beispiel für nginx, das Zertifikat richtest du wie gewohnt ein:

```nginx
server {
  listen 443 ssl;
  server_name buchhaltung.example.com;

  client_max_body_size 25m;

  location / {
    proxy_pass http://127.0.0.1:3080;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $remote_addr;
  }
}
```

## Wenn etwas nicht klappt

| Was du siehst | Was du tust |
| --- | --- |
| Der Browser meldet ein ungültiges Zertifikat | Prüfe, ob der DNS-Eintrag schon auf deinen Server zeigt und Port 80 offen ist. Den Grund zeigt `docker compose logs https`. |
| Port 80 oder 443 ist belegt | Ein anderer Webserver läuft schon. Nimm den Weg oben. |
| Die Anmeldung springt immer wieder zurück | Die Adresse im Browser und `OPENFIBU_URL` müssen genau gleich sein. |
| Links in E-Mails zeigen auf `localhost` | `OPENFIBU_URL` steht noch auf dem alten Wert, oder du hast danach nicht neu gestartet. |

## Nächste Schritte

- [E-Mail einrichten](./e-mail.md)
- [Weitere Personen einladen](./benutzer.md)
- [Sichern](./sichern.md)
