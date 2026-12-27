# Installieren

Hier bringst du OpenFibu auf deinem Rechner oder Server zum Laufen. Danach öffnest du deine Buchhaltung im Browser und legst dein Passwort fest.

## Was du brauchst

- **Einen Rechner mit Intel-, AMD- oder 64-Bit-ARM-Prozessor.** Macs mit Apple-Chip gehören dazu.
- **Docker.** Docker startet fertige Programmpakete, ohne dass du Datenbank und Server einzeln einrichtest. Auf dem Mac und unter Windows installierst und startest du vorher [Docker Desktop](https://www.docker.com/products/docker-desktop/). Auf Linux kommt Docker mit dem Befehl unten, falls es fehlt.

## Auf Linux und macOS

Öffne ein Terminal und gib diesen Befehl ein:

```sh
curl -fsSL https://openfibu.io/install.sh | sh
```

Das passiert dabei:

1. Auf Linux installiert er Docker, falls es fehlt. Dafür kann er nach deinem Passwort fragen.
2. Er legt in deinem Benutzerordner den Ordner `openfibu` an.
3. Er erzeugt zufällige Passwörter und Schlüssel und schreibt sie in die Datei `.env`.
4. Er lädt OpenFibu, richtet die Datenbank ein und startet alles. Beim ersten Mal dauert das ein paar Minuten.
5. Er fragt nach deiner E-Mail-Adresse und deinem Namen und zeigt dir dann einen Link. Weiter geht es unter [Das erste Mal anmelden](#das-erste-mal-anmelden).

Du kannst das [Skript](https://github.com/vibelabsdotto/openfibu/blob/main/deploy/selfhost/install.sh) vorher lesen. Einen anderen Ordner gibst du am Ende an:

```sh
curl -fsSL https://openfibu.io/install.sh | sh -s -- /srv/openfibu
```

Gehört dir der Ort nicht, zum Beispiel `/srv`, fragt das Skript nach deinem Passwort und legt den Ordner für dich an.

Auf einem Rechner läuft immer nur ein OpenFibu. Gibt es schon eines in einem anderen Ordner, sagt dir das Skript, wo, und ändert nichts. Im selben Ordner kannst du es jederzeit noch einmal ausführen.

## Unter Windows oder Schritt für Schritt

Unter Windows gibst du diese fünf Befehle in der PowerShell ein. Auf Linux und macOS gehen sie auch, wenn du jeden Schritt selbst machen willst.

```sh
mkdir openfibu
cd openfibu
docker run --rm -v "${PWD}:/openfibu" ghcr.io/vibelabsdotto/openfibu-updater setup
docker compose up -d --wait
docker compose run --rm invite
```

1. `mkdir` und `cd` legen den Ordner `openfibu` an und wechseln hinein.
2. `setup` schreibt die Dateien `.env` und `compose.selfhost.yaml`. Rufst du es noch einmal auf, ergänzt es nur fehlende Werte.
3. `up` lädt OpenFibu, richtet die Datenbank ein und startet alles.
4. `invite` fragt nach deiner E-Mail-Adresse und deinem Namen und zeigt dir dann einen Link.

Lief OpenFibu auf diesem Rechner schon in einem anderen Ordner, benutze den weiter. Dieser Weg prüft das nicht für dich. Der neue Ordner hätte andere Passwörter als deine Datenbank, und OpenFibu würde nicht starten.

## Was im Ordner liegt

Alle Befehle in diesem Handbuch, die mit `docker compose` beginnen, gibst du im Ordner `openfibu` ein.

In der Datei `.env` stehen alle Geheimnisse deiner Installation. Gib sie nicht weiter und lösche sie nicht. Ohne sie kannst du gespeicherte Bankzugänge nicht mehr entschlüsseln.

Datenbank und Belege liegen nicht in diesem Ordner. Docker verwaltet sie. Eine Kopie des Ordners ist deshalb keine [Sicherung](./sichern.md).

## Das erste Mal anmelden

1. Öffne den Link, den dir die Installation gezeigt hat. Er gilt 15 Minuten und nur einmal.
2. Lege ein Passwort mit mindestens 12 Zeichen fest.
3. OpenFibu fragt dich nach deinem Unternehmen. Was dabei zählt, steht unter [Einrichten](./einrichten.md).

Ist der Link abgelaufen, hole im Ordner `openfibu` einen neuen:

```sh
docker compose run --rm invite
```

Ab jetzt findest du deine Buchhaltung unter <http://localhost:3080>. Benutze genau diese Adresse. Mit `127.0.0.1` klappt die Anmeldung nicht.

OpenFibu ist zunächst nur auf dem Rechner erreichbar, auf dem es läuft. Für den Zugriff von anderen Geräten brauchst du eine [eigene Domain mit HTTPS](./domain-und-https.md).

## Auf einem Server mit Coolify

Verwaltest du deinen Server mit Coolify, nimm keinen der Befehle von oben. Dafür gibt es eine eigene Datei: [Mit Coolify installieren](./coolify.md).

## Auf einem Server ohne Bildschirm

Leite die Adresse vor dem ersten Anmelden über SSH auf deinen eigenen Rechner um:

```sh
ssh -L 3080:localhost:3080 name@dein-server
```

Solange diese Verbindung offen ist, öffnest du den Link und <http://localhost:3080> im Browser auf deinem Rechner.

## Anhalten und wieder starten

| Was du willst | Befehl |
| --- | --- |
| Anhalten | `docker compose stop` |
| Wieder starten | `docker compose up -d --wait` |
| Nachsehen, was läuft | `docker compose ps -a` |
| Container entfernen, Daten behalten | `docker compose down` |

`docker compose down -v` löscht auch die Datenbank und alle Belege. Benutze es nur, wenn du wirklich alles wegwerfen willst.

## Zusatzdienste

OpenFibu läuft ohne weitere Konten. Diese Dienste kannst du später ergänzen:

| Funktion | Was du dafür brauchst | Bis dahin |
| --- | --- | --- |
| Rechnungen und Mahnungen per E-Mail senden | Amazon SES, siehe [E-Mail](./e-mail.md) | PDF herunterladen und selbst senden |
| Umsätze per FinTS abrufen, der Schnittstelle vieler deutscher Banken | Eine kostenlose Produkt-ID, siehe [Bankzugang mit FinTS](./bankzugang-fints.md) | [Kontoauszug hochladen](./kontoauszug.md) |
| E-Bilanz prüfen und senden | ERiC, die Software der Finanzverwaltung, siehe [E-Bilanz](./e-bilanz.md) | Datei herunterladen |
| Belege auf einem NAS oder bei Hetzner, AWS oder Cloudflare R2 speichern | Einen Ordner oder einen S3-Bucket, siehe [Belegspeicher](./belegspeicher.md) | Belege liegen im Docker-Volume `openfibu_documents` |

Die Werte trägst du in `.env` ein. Danach startest du mit `docker compose up -d --wait` neu.

Wo Belege liegen, entscheidest du am besten vor dem ersten Beleg.

## Wenn etwas nicht klappt

| Was du siehst | Was du tust |
| --- | --- |
| „Docker läuft nicht“ | Starte Docker Desktop und führe den Befehl noch einmal aus. |
| „Die Datei .env fehlt“ oder „no configuration file provided“ | Du bist nicht im Ordner `openfibu`. Wechsle mit `cd` hinein. |
| `permission denied` bei Docker auf Linux | Dein Benutzer darf Docker nicht direkt benutzen. Setze `sudo` vor den Befehl, zum Beispiel `sudo docker compose ps`. |
| Port 3080 ist belegt | Ändere in `.env` den Wert `OPENFIBU_PORT` und die Zahl in `OPENFIBU_URL`. Danach `docker compose up -d --wait`. |
| Ein Dienst startet nicht | `docker compose ps -a` zeigt, welcher. Den Grund nennt `docker compose logs db-roles db-upgrade files-check api`. |
| „OpenFibu ist auf diesem Rechner schon eingerichtet“ | Die Meldung nennt den Ordner. Wechsle dorthin, Updates machst du [in der App](./aktualisieren.md). |
| „In … fehlt die Datei .env“ oder „Das Passwort in .env passt nicht zur vorhandenen Datenbank“ | Dieser Ordner gehört nicht zu deinen Daten. Wechsle in den Ordner, in dem OpenFibu bisher lag, und gib `docker compose up -d --wait` ein. Gibt es ihn nicht mehr, lege die `.env` aus deiner [Sicherung](./sichern.md) in diesen Ordner. |
| `invite` meldet, OpenFibu sei schon eingerichtet | Es gibt bereits ein Konto. Melde dich damit an. Weitere Personen [lädst du in der App ein](./benutzer.md). |
| `invite` kann keinen Link erstellen | OpenFibu läuft noch nicht. Prüfe es mit `docker compose ps`. |
| Du kommst nach der Anmeldung nicht weiter | Prüfe die Adresse im Browser. Sie muss genau so in `.env` als `OPENFIBU_URL` stehen. |

## Nächste Schritte

- [Dein Unternehmen einrichten](./einrichten.md)
- [Deinen Agenten verbinden](./agent-verbinden.md)
- [Regelmäßig sichern](./sichern.md)
