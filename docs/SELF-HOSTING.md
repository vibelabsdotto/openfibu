# OpenFibu selbst hosten

OpenFibu läuft komplett auf deinem eigenen Rechner oder Server: Datenbank, API und Web-App in Docker. Alle Befehle hier sind auf Linux, macOS und Windows gleich.

## Was du brauchst

- [Docker Desktop](https://docs.docker.com/get-started/get-docker/) auf Windows oder macOS, Docker Engine mit Compose auf Linux. Nimm eine aktuelle Version, geprüft ist Compose 5.8.
- [Git](https://git-scm.com/downloads).
- Einen PC mit Intel- oder AMD-Prozessor oder ein ARM-Gerät mit 64 Bit, zum Beispiel einen Mac mit Apple-Chip.

Unter Windows die Befehle in der PowerShell ausführen. Docker Desktop muss laufen.

## Starten

```sh
git clone https://github.com/vibelabsdotto/openfibu.git
cd openfibu
docker compose -f deploy/selfhost/setup.yaml run --rm setup
docker compose up -d --build --wait
docker compose run --rm invite
```

1. `setup` erzeugt zufällige Passwörter und Schlüssel und schreibt sie in die Datei `.env`. Ein zweiter Lauf ergänzt nur, was fehlt, und ändert nie einen vorhandenen Wert.
2. `up` baut OpenFibu, richtet die Datenbank ein und startet alles. Beim ersten Mal dauert das einige Minuten.
3. `invite` fragt nach deiner E-Mail-Adresse und deinem Namen und zeigt einen Link. Öffne ihn, lege dein Passwort fest, danach beginnt die Einrichtung deines Unternehmens. Der Link gilt 15 Minuten und nur einmal. Ist er abgelaufen, führe den Befehl noch einmal aus.

OpenFibu läuft dann auf <http://localhost:3080>. Nutze genau diese Adresse, mit `127.0.0.1` klappt die Anmeldung nicht. Von außen ist nichts erreichbar.

Läuft OpenFibu auf einem Server ohne Bildschirm, öffne auf deinem eigenen Rechner einen Tunnel und dann dieselbe Adresse:

```sh
ssh -L 3080:localhost:3080 name@dein-server
```

Die Datei `.env` enthält alle Geheimnisse deiner Installation. Gib sie nicht weiter und lösche sie nicht. Git ignoriert sie.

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

Alles außer den Funktionen in dieser Tabelle. Trage die Werte in `.env` ein und führe `docker compose up -d --build --wait` aus.

| Funktion | Werte in `.env` | Ohne diese Werte |
| --- | --- | --- |
| Rechnungen und Mahnungen per E-Mail senden, Passwort per E-Mail zurücksetzen (Amazon SES) | `SES_ACCESS_KEY_ID`, `SES_SECRET_ACCESS_KEY`, `SES_REGION`, `SES_FROM`, alle vier | PDF herunterladen und selbst senden |
| Umsätze von Banken mit FinTS abrufen, siehe [Bankabruf](BANKING-FINTS.md) | `FINTS_PRODUCT_ID`, kostenlos bei der [FinTS-Leitstelle](https://www.fints.org/de/hersteller/produktregistrierung) | Vivid geht auch so, für andere Banken Kontoauszug als Datei hochladen |
| E-Bilanz prüfen und an ELSTER senden | `ERIC_DIR`, `ELSTER_MANUFACTURER_ID`, siehe unten | Datei der E-Bilanz herunterladen |
| Mit Google anmelden | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Mit E-Mail und Passwort anmelden |
| Belege bei Cloudflare R2 speichern | `DOCUMENT_STORAGE=r2` und die vier Werte `R2_…` | Belege liegen auf deinem Rechner im Docker-Volume `openfibu_documents` |
| Links auf Impressum und Datenschutz | `IMPRINT_URL`, `PRIVACY_URL` | Keine Links |

**Banken verbinden:** Das geht in der App unter Einstellungen, Bankzugänge. Die Zugangsdaten liegen verschlüsselt mit `FINTS_CREDENTIALS_KEY`, den `setup` erzeugt. Für Vivid brauchst du dort einen API-Schlüssel. Beschränkst du ihn auf IP-Adressen, trage die öffentliche IP-Adresse deines Servers ein. Ältere Installationen riefen Vivid über `openfibu bank vivid` ab. Diesen Befehl gibt es nicht mehr: Trage den Schlüssel einmal am vorhandenen Bankzugang ein und ersetze geplante Aufrufe durch `openfibu bank sync`.

Entscheide dich vor dem ersten Beleg für den Speicherort. Vorhandene Belege ziehen beim Umschalten nicht um.

**E-Bilanz senden:** Registriere dich auf [elster.de/entwickler](https://www.elster.de/entwickler). Dort bekommst du die Hersteller-ID und die Bibliothek ERiC. Entpacke ERiC für Linux x86-64 ab Version 44 in einen Ordner, mache ihn lesbar (`chmod -R a+rX <ordner>`) und trage den vollen Pfad als `ERIC_DIR` ein. Auf ARM-Geräten läuft ERiC nicht. Mit dem echten ERiC ist das Senden noch nicht geprüft, wähle deshalb zuerst „Prüfen“.

## Aktualisieren

Sichere zuerst deine Daten. Dann im Ordner `openfibu`:

```sh
git pull
docker compose build --pull
docker compose stop web api
docker compose up -d --wait
```

Die Datenbank wird aktualisiert, bevor die API startet. Schlägt das fehl, bleibt die API aus und deine Daten bleiben auf dem letzten gültigen Stand. Den Grund zeigt `docker compose logs db-upgrade`. Ein älterer Stand von OpenFibu startet mit einer neueren Datenbank nicht mehr. Der Weg zurück ist die Sicherung.

**Einmalig nach diesem Update:** Ältere Versionen haben Rechnungen und Belegkopien in der Datenbank gespeichert. Dieser Befehl legt sie zu den Belegen und leert die Kopien in der Datenbank. Mit `--dry-run` am Ende zeigt er nur, was er tun würde.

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

Bewahre die Sicherung geschützt und auf einem anderen Gerät auf. Sie enthält deine Buchhaltung und alle Geheimnisse. Liegen Belege bei R2, sichere den Bucket zusätzlich. Der Z3-Export in OpenFibu ist keine Sicherung.

## Wiederherstellen

Das ersetzt den heutigen Stand der Datenbank vollständig. Nötig ist derselbe oder ein neuerer Stand von OpenFibu als bei der Sicherung. Auf einem neuen Rechner zuerst Docker und Git installieren und das Repository klonen, aber `setup` nicht ausführen.

```sh
cp ../sicherung/openfibu.env .env
docker compose build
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

Stellst du auf demselben Rechner mit derselben `.env` wieder her, lass die erste Zeile weg.

## Wenn etwas nicht klappt

| Problem | Lösung |
| --- | --- |
| „Zuerst einrichten“ | `docker compose -f deploy/selfhost/setup.yaml run --rm setup` ausführen |
| Port 3080 ist belegt | In `.env` `OPENFIBU_PORT` und den Port in `OPENFIBU_URL` ändern, dann `docker compose up -d --wait` |
| Etwas startet nicht | `docker compose ps -a` zeigt, was steht. `docker compose logs db-upgrade api` zeigt den Grund |
| `invite` sagt, OpenFibu ist schon eingerichtet | Melde dich mit deinem Konto an. Es wurde nichts geändert |
| Passwort vergessen, ohne E-Mail-Versand | Richte den E-Mail-Versand ein und nutze „Passwort vergessen“ |

- Anhalten: `docker compose stop`. Wieder starten: `docker compose up -d --wait`.
- `docker compose down` entfernt nur die Container, deine Daten bleiben. `docker compose down -v` löscht auch Datenbank und Belege.

## So ist es aufgebaut

[`compose.selfhost.yaml`](../compose.selfhost.yaml) startet nacheinander:

1. `postgres`: PostgreSQL 16, nur im internen Docker-Netz erreichbar.
2. `db-roles`: legt zwei Datenbankzugänge an, einen für Aktualisierungen und einen mit weniger Rechten für den Betrieb.
3. `db-upgrade`: bringt die Datenbank auf den Stand des Programms und beendet sich.
4. `api`: bekommt nur den Zugang mit weniger Rechten.
5. `web`: der einzige Dienst mit einem Port auf deinem Rechner, gebunden an `127.0.0.1`.

`https` läuft nur mit eigener Domain, `invite` und `files-move` nur auf deinen Befehl. Die Rechte der beiden Zugänge stehen im [Rollenvertrag](../apps/api/src/database/runtime-role-contract.md).
