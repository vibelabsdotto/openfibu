# OpenFibu selbst hosten

OpenFibu läuft komplett auf deinem eigenen Rechner oder Server: Datenbank, API und Web-App in Docker. Alle Befehle hier sind auf Linux, macOS und Windows gleich.

## Starten

Auf einem Linux-Server oder Mac genügt ein Befehl:

```sh
curl -fsSL https://openfibu.io/install.sh | sh
```

Er installiert auf Linux Docker, falls es fehlt, legt den Ordner `~/openfibu` an, startet OpenFibu und fragt nach deiner E-Mail-Adresse und deinem Namen. Einen anderen Ordner gibst du so an: `… | sh -s -- /srv/openfibu`. Darfst du dort nichts anlegen, fragt das Skript nach deinem Passwort und legt den Ordner für dich an. Auf dem Mac installierst und startest du vorher [Docker Desktop](https://docs.docker.com/get-started/get-docker/). Läuft OpenFibu schon in einem anderen Ordner, nennt das Skript ihn und ändert nichts. Du kannst das [Skript](../deploy/selfhost/install.sh) vorher lesen.

Unter Windows, oder wenn du lieber jeden Schritt selbst machst, brauchst du Docker mit Compose ab 2.24. Diese Befehle sind in der PowerShell und auf Linux und macOS gleich:

```sh
mkdir openfibu
cd openfibu
docker run --rm -v "${PWD}:/openfibu" ghcr.io/vibelabsdotto/openfibu-updater setup
docker compose up -d --wait
docker compose run --rm invite
```

OpenFibu läuft auf Intel, AMD und ARM mit 64 Bit, zum Beispiel auf einem Mac mit Apple-Chip.

1. `setup` erzeugt zufällige Passwörter und Schlüssel und schreibt sie in die Datei `.env`. Daneben legt es `compose.selfhost.yaml` ab. Ein zweiter Lauf ergänzt nur, was fehlt, und ändert nie einen vorhandenen Wert.
2. `up` lädt OpenFibu, richtet die Datenbank ein und startet alles. Beim ersten Mal dauert das ein paar Minuten. Auf einem Rechner läuft nur ein OpenFibu: Ein zweiter Ordner hätte andere Passwörter als die Datenbank und startet nicht.
3. `invite` fragt nach deiner E-Mail-Adresse und deinem Namen und zeigt einen Link. Öffne ihn, lege dein Passwort fest, danach beginnt die Einrichtung deines Unternehmens. Der Link gilt 15 Minuten und nur einmal. Ist er abgelaufen, führe den Befehl noch einmal aus.

OpenFibu läuft dann auf <http://localhost:3080>. Nutze genau diese Adresse, mit `127.0.0.1` klappt die Anmeldung nicht. Von außen ist nichts erreichbar.

Läuft OpenFibu auf einem Server ohne Bildschirm, öffne auf deinem eigenen Rechner einen Tunnel und dann dieselbe Adresse:

```sh
ssh -L 3080:localhost:3080 name@dein-server
```

**Mit Coolify:** Nimm [`compose.coolify.yaml`](../compose.coolify.yaml) statt dieser Befehle. Der ganze Weg samt Aktualisieren und Sichern steht im [Handbuch](user/coolify.md). `compose.selfhost.yaml` geht dort nicht, weil Coolify die Fehlertexte für fehlende Werte als Werte einsetzt.

Die Datei `.env` enthält alle Geheimnisse deiner Installation. Gib sie nicht weiter und lösche sie nicht. Alle Befehle auf dieser Seite führst du in diesem Ordner aus.

## Eigene Domain mit HTTPS

Lege zuerst deinen Zugang an. Solange es noch keinen Benutzer gibt, kann jeder, der die Seite erreicht, das erste Konto erstellen.

1. Richte bei deinem Domain-Anbieter einen Eintrag ein, der auf deinen Server zeigt, zum Beispiel `buch.example.de`.
2. Gib die Ports 80 und 443 in der Firewall frei. Sie dürfen nicht schon belegt sein.
3. Ändere in `.env` die erste Zeile und schalte die zweite ein:

   ```sh
   OPENFIBU_URL=https://buch.example.de
   COMPOSE_PROFILES=https
   ```

4. Übernimm die Werte:

   ```sh
   docker compose up -d --wait
   ```

Das Zertifikat holt und erneuert [Caddy](https://caddyserver.com) von selbst. Danach gilt nur noch die neue Adresse.

Hast du schon einen eigenen Reverse Proxy, lass `COMPOSE_PROFILES` aus, setze nur `OPENFIBU_URL` und leite auf `127.0.0.1:3080` weiter. Der Proxy muss `X-Forwarded-For` selbst setzen und mitgeschickte Werte verwerfen. Leite die ganze Adresse weiter, auch `/mcp` und `/.well-known/`, und lass Anfragen bis 15 MB zu.

Mit HTTPS kannst du ChatGPT und Claude direkt verbinden: [Agents über MCP verbinden](MCP.md).

## Was ohne Zusatzdienste geht

Alles außer den Funktionen in dieser Tabelle. Trage die Werte in `.env` ein und führe `docker compose up -d --wait` aus.

| Funktion | Werte in `.env` | Ohne diese Werte |
| --- | --- | --- |
| Rechnungen und Mahnungen per E-Mail senden, Passwort per E-Mail zurücksetzen (Amazon SES) | `SES_ACCESS_KEY_ID`, `SES_SECRET_ACCESS_KEY`, `SES_REGION`, `SES_FROM`, alle vier | PDF herunterladen und selbst senden |
| Umsätze von Banken mit FinTS abrufen, siehe [Bankabruf](BANKING-FINTS.md) | `FINTS_PRODUCT_ID`, kostenlos bei der [FinTS-Leitstelle](https://www.fints.org/de/hersteller/produktregistrierung) | Vivid geht auch so, für andere Banken Kontoauszug als Datei hochladen |
| E-Bilanz prüfen und an ELSTER senden | `ERIC_DIR`, `ELSTER_MANUFACTURER_ID`, siehe unten | Datei der E-Bilanz herunterladen |
| Mit Google anmelden | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Mit E-Mail und Passwort anmelden |
| Belege in einem eigenen Ordner speichern, zum Beispiel auf einem NAS | `DOCUMENTS_DIR`, voller Pfad | Belege liegen auf deinem Rechner im Docker-Volume `openfibu_documents` |
| Belege in einem S3-Bucket speichern, zum Beispiel bei Hetzner, AWS oder Cloudflare R2 | `DOCUMENT_STORAGE=s3`, `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, alle sechs | Wie oben |
| Links auf Impressum und Datenschutz | `IMPRINT_URL`, `PRIVACY_URL` | Keine Links |

**Banken verbinden:** Das geht in der App unter Einstellungen, Bankzugänge. Die Zugangsdaten liegen verschlüsselt mit `FINTS_CREDENTIALS_KEY`, den `setup` erzeugt. Für Vivid brauchst du dort einen API-Schlüssel. Beschränkst du ihn auf IP-Adressen, trage die öffentliche IP-Adresse deines Servers ein. Ältere Installationen riefen Vivid über `openfibu bank vivid` ab. Diesen Befehl gibt es nicht mehr: Trage den Schlüssel einmal am vorhandenen Bankzugang ein und ersetze geplante Aufrufe durch `openfibu bank sync`.

**Speicherort der Belege:** Entscheide dich am besten vor dem ersten Beleg. Ein eigener Ordner muss unter Linux dem Benutzer 1000 gehören. Beim Start schreibt, liest und löscht OpenFibu eine Testdatei. Stimmen die Werte nicht, startet es nicht, und `docker compose logs files-check` nennt den Grund. Wechselst du später, bleiben vorhandene Belege lesbar, und `docker compose run --rm files-move` kopiert sie an den neuen Ort. `DOCUMENT_STORAGE=r2` mit den Werten `R2_…` gilt weiter. Anleitung für Hetzner und R2: [Belegspeicher](user/belegspeicher.md).

**E-Bilanz senden:** Registriere dich auf [elster.de/entwickler](https://www.elster.de/entwickler). Dort bekommst du die Hersteller-ID und die Bibliothek ERiC. Entpacke ERiC für Linux x86-64 ab Version 44 in einen Ordner, mache ihn lesbar (`chmod -R a+rX <ordner>`) und trage den vollen Pfad als `ERIC_DIR` ein. Auf ARM-Geräten läuft ERiC nicht. Mit dem echten ERiC ist das Senden noch nicht geprüft, wähle deshalb zuerst „Prüfen“.

## Aktualisieren

Gibt es eine neue Version, steht in OpenFibu neben „Einstellungen“ das Wort „Update“. Ein Inhaber öffnet Einstellungen, Updates und klickt auf „Jetzt aktualisieren“. Im Terminal geht dasselbe so:

```sh
docker compose exec updater update
```

1. Die neue Version wird geladen, während OpenFibu weiterläuft.
2. OpenFibu hält an, und die Datenbank wird in den Ordner `backups` gesichert, zusammen mit `.env` und `compose.selfhost.yaml`.
3. Die neue Version bringt die Datenbank auf ihren Stand und startet. Das dauert meist ein bis zwei Minuten.

Startet sie nicht, kommen die vorherige Version und die gesicherte Datenbank von selbst zurück. Den Grund findest du in `.update/update.log`. Hat die neue Version schon einmal geöffnet, wird nichts zurückgenommen, damit keine Eingabe verloren geht.

Die Sicherungen in `backups` löscht OpenFibu nicht. Sie enthalten keine Belege und ersetzen deine eigene [Sicherung](#sichern) nicht.

**Zugriff auf Docker:** Das Update erledigt der Dienst `updater`. Er hat Zugriff auf Docker, und das entspricht Administratorrechten auf diesem Rechner. Deshalb erreicht ihn nur die API, und er nimmt nur einen Auftrag an: das neueste Release von GitHub installieren. Zweimal am Tag fragt er dort nach, ob es eines gibt. Ohne ihn geht es auch: Trage `OPENFIBU_UPDATER=0` in `.env` ein und führe `docker compose up -d --wait` aus.

**Ohne den Updater aktualisieren:** Sichere zuerst deine Daten. Trage dann in `compose.selfhost.yaml` bei allen Zeilen mit `ghcr.io/vibelabsdotto/` die neue Version ein, zum Beispiel `:1.2.3`, und starte neu:

```sh
docker compose pull
docker compose stop web api
docker compose up -d --wait
```

Schlägt die Aktualisierung der Datenbank fehl, bleibt die API aus. Den Grund nennt die letzte Zeile von `docker compose logs db-upgrade`. Ein älterer Stand von OpenFibu startet mit einer neueren Datenbank nicht mehr. Der Weg zurück ist die Sicherung.

**Eigene Änderungen an Compose:** Ein Update ersetzt `compose.selfhost.yaml`. Schreibe deine Änderungen in eine zweite Datei und nenne beide in `.env`: `COMPOSE_FILE=compose.selfhost.yaml:compose.own.yaml`, unter Windows zusätzlich `COMPOSE_PATH_SEPARATOR=:`.

**Installation aus einem Git-Ordner umstellen:** Wer OpenFibu bisher mit `git clone` und `--build` betreibt, sichert die Daten und führt im selben Ordner einmal das hier aus. Datenbank, Belege und `.env` bleiben. Danach kommen Updates wie oben, `git pull` brauchst du nicht mehr.

```sh
git pull
docker compose pull
docker compose stop web api
docker compose up -d --wait
```

**Einmalig bei älteren Daten:** Versionen vor dem ersten Release haben Rechnungen und Belegkopien in der Datenbank gespeichert. Dieser Befehl legt sie zu den Belegen und leert die Kopien in der Datenbank. Mit `--dry-run` am Ende zeigt er nur, was er tun würde.

```sh
docker compose run --rm files-move
```

Er prüft jede Datei, bevor er die Kopie leert, und lässt sich jederzeit abbrechen und wiederholen. Steht am Ende etwas unter `problems`, ist diese Datei unverändert geblieben. Ohne den Befehl läuft OpenFibu normal weiter.

## Sichern

Datenbank, Belege und `.env` gehören zusammen. In der Datenbank stehen nur Verweise und Prüfsummen, die Belege und ausgestellten Rechnungen selbst liegen im Dokumentenspeicher. Sichere und stelle beides immer vom selben Zeitpunkt wieder her. Nimm für jede Sicherung einen neuen Ordner außerhalb von `openfibu`:

```sh
mkdir ../sicherung
docker compose stop web api
docker compose exec postgres pg_dump -U postgres -Fc -f /tmp/openfibu.dump openfibu
docker compose cp postgres:/tmp/openfibu.dump ../sicherung/openfibu.dump
docker compose cp api:/data/uploads ../sicherung/belege
cp .env ../sicherung/openfibu.env
docker compose up -d --wait
```

Bewahre die Sicherung geschützt und auf einem anderen Gerät auf. Sie enthält deine Buchhaltung und alle Geheimnisse. Liegen Belege in einem S3-Bucket, sichere ihn zusätzlich. Der Z3-Export in OpenFibu ist keine Sicherung.

## Wiederherstellen

Das ersetzt den heutigen Stand der Datenbank vollständig. Nötig ist derselbe oder ein neuerer Stand von OpenFibu als bei der Sicherung. Auf einem neuen Rechner zuerst Docker installieren, einen leeren Ordner anlegen, `openfibu.env` als `.env` hineinkopieren und darin den Befehl mit `setup` von oben ausführen. Er lässt deine Werte stehen.

```sh
docker compose stop web api
docker compose up -d --wait postgres
docker compose exec postgres dropdb -U postgres --if-exists openfibu
docker compose exec postgres createdb -U postgres openfibu
docker compose run --rm db-roles
docker compose cp ../sicherung/openfibu.dump postgres:/tmp/openfibu.dump
docker compose exec postgres pg_restore -U postgres -d openfibu --exit-on-error /tmp/openfibu.dump
docker compose run --rm --no-deps --user root -v ../sicherung/belege:/sicherung:ro api sh -c "cp -R /sicherung/. /data/uploads/ && chown -R node:node /data/uploads"
docker compose up -d --wait
```

Öffne danach ein paar Belege und vergleiche die letzten Buchungen. Eine Sicherung, die du nie zurückgespielt hast, ist nicht geprüft.

Eine Sicherung aus `backups` spielst du genauso zurück, nur ohne die Zeile mit den Belegen.

## Wenn etwas nicht klappt

| Problem | Lösung |
| --- | --- |
| „Die Datei .env fehlt“ | Bist du im Ordner von OpenFibu? Sonst den Befehl mit `setup` von oben ausführen |
| Nach einem abgebrochenen Update ist OpenFibu aus | `docker compose up -d --wait`. Was passiert ist, steht in `.update/update.log` |
| Port 3080 ist belegt | In `.env` `OPENFIBU_PORT` und den Port in `OPENFIBU_URL` ändern, dann `docker compose up -d --wait` |
| Etwas startet nicht | `docker compose ps -a` zeigt, was steht. `docker compose logs db-roles db-upgrade files-check api` zeigt den Grund |
| „Das Passwort in .env passt nicht zur vorhandenen Datenbank“ | Du bist in einem zweiten Ordner. Führe `docker compose up -d --wait` in dem Ordner aus, in dem OpenFibu bisher lag, oder nimm die `.env` aus deiner Sicherung |
| `invite` sagt, OpenFibu ist schon eingerichtet | Melde dich mit deinem Konto an. Es wurde nichts geändert |
| Passwort vergessen, ohne E-Mail-Versand | Richte den E-Mail-Versand ein und nutze „Passwort vergessen“ |

- Anhalten: `docker compose stop`. Wieder starten: `docker compose up -d --wait`.
- `docker compose down` entfernt nur die Container, deine Daten bleiben. `docker compose down -v` löscht auch Datenbank und Belege.

## So ist es aufgebaut

[`compose.selfhost.yaml`](../compose.selfhost.yaml) startet nacheinander:

1. `postgres`: PostgreSQL 16, nur im internen Docker-Netz erreichbar.
2. `db-roles`: legt zwei Datenbankzugänge an, einen für Aktualisierungen und einen mit weniger Rechten für den Betrieb.
3. `db-upgrade`: bringt die Datenbank auf den Stand des Programms und beendet sich.
4. `files-check`: prüft mit einer Testdatei, ob sich Belege speichern lassen, und beendet sich.
5. `api`: bekommt nur den Zugang mit weniger Rechten.
6. `web`: der einzige Dienst mit einem Port auf deinem Rechner, gebunden an `127.0.0.1`.
7. `updater`: installiert neue Versionen, siehe [Aktualisieren](#aktualisieren).

`https` läuft nur mit eigener Domain, `invite` und `files-move` nur auf deinen Befehl. Die Rechte der beiden Zugänge stehen im [Rollenvertrag](../apps/api/src/database/runtime-role-contract.md).

## Selbst bauen

Willst du OpenFibu verändern oder aus dem Quellcode bauen, brauchst du zusätzlich [Git](https://git-scm.com/downloads):

```sh
git clone https://github.com/vibelabsdotto/openfibu.git
cd openfibu
docker compose -f deploy/selfhost/setup.yaml run --rm setup
docker compose -f compose.selfhost.yaml -f compose.build.yaml up -d --build --wait
```

Damit alle anderen Befehle auf dieser Seite dazu passen, trage in `.env` `COMPOSE_FILE=compose.selfhost.yaml:compose.build.yaml` ein. Aktualisiert wird mit Git: Daten sichern, `git pull`, `docker compose build --pull`, `docker compose stop web api`, `docker compose up -d --wait`.
