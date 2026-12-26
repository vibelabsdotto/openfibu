# Installieren

Hier bringst du OpenFibu auf deinem Rechner oder Server zum Laufen. Danach öffnest du deine Buchhaltung im Browser und legst dein Passwort fest.

## Was du brauchst

- **Docker.** Docker startet fertige Programmpakete, ohne dass du Datenbank und Server einzeln einrichtest. Unter Windows und macOS nimmst du [Docker Desktop](https://www.docker.com/products/docker-desktop/), unter Linux die Docker Engine mit Compose.
- **Git.** Damit lädst du den Quelltext und später jede neue Version.
- **Einen Rechner mit Intel-, AMD- oder 64-Bit-ARM-Prozessor.** Macs mit Apple-Chip gehören dazu.

Unter Windows gibst du die Befehle in der PowerShell ein. Docker Desktop muss dabei laufen.

## In fünf Befehlen starten

```sh
git clone https://github.com/vibelabsdotto/openfibu.git
cd openfibu
docker compose -f deploy/selfhost/setup.yaml run --rm setup
docker compose up -d --build --wait
docker compose run --rm invite
```

Das passiert dabei:

1. `git clone` lädt OpenFibu in den Ordner `openfibu`.
2. `cd openfibu` wechselt in diesen Ordner. Alle späteren Befehle gibst du ebenfalls hier ein.
3. `setup` erzeugt zufällige Passwörter und Schlüssel und schreibt sie in die Datei `.env`. Rufst du es noch einmal auf, ergänzt es nur fehlende Werte.
4. `up` baut OpenFibu, richtet die Datenbank ein und startet alles. Beim ersten Mal dauert das einige Minuten.
5. `invite` fragt nach deiner E-Mail-Adresse und deinem Namen und zeigt dir dann einen Link.

In der Datei `.env` stehen alle Geheimnisse deiner Installation. Gib sie nicht weiter und lösche sie nicht. Ohne sie kannst du gespeicherte Bankzugänge nicht mehr entschlüsseln.

## Das erste Mal anmelden

1. Öffne den Link aus dem letzten Befehl. Er gilt 15 Minuten und nur einmal.
2. Lege ein Passwort mit mindestens 12 Zeichen fest.
3. OpenFibu fragt dich nach deinem Unternehmen. Was dabei zählt, steht unter [Einrichten](./einrichten.md).

Ist der Link abgelaufen, rufe `docker compose run --rm invite` noch einmal auf.

Ab jetzt findest du deine Buchhaltung unter <http://localhost:3080>. Benutze genau diese Adresse. Mit `127.0.0.1` klappt die Anmeldung nicht.

OpenFibu ist zunächst nur auf dem Rechner erreichbar, auf dem es läuft. Für den Zugriff von anderen Geräten brauchst du eine [eigene Domain mit HTTPS](./domain-und-https.md).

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
| Belege bei Cloudflare R2 speichern | `DOCUMENT_STORAGE=r2` und vier Werte mit `R2_` | Belege liegen im Docker-Volume `openfibu_documents` |

Die Werte trägst du in `.env` ein. Danach startest du mit `docker compose up -d --build --wait` neu.

Entscheide dich vor dem ersten Beleg, wo Belege liegen sollen. Schaltest du später um, ziehen vorhandene Belege nicht mit.

## Wenn etwas nicht klappt

| Was du siehst | Was du tust |
| --- | --- |
| „Zuerst einrichten“ | Führe den Befehl mit `setup` aus. |
| Port 3080 ist belegt | Ändere in `.env` den Wert `OPENFIBU_PORT` und die Zahl in `OPENFIBU_URL`. Danach `docker compose up -d --wait`. |
| Ein Dienst startet nicht | `docker compose ps -a` zeigt, welcher. Den Grund nennt `docker compose logs db-upgrade api`. |
| `invite` meldet, OpenFibu sei schon eingerichtet | Es gibt bereits ein Konto. Melde dich damit an. Weitere Personen [lädst du in der App ein](./benutzer.md). |
| `invite` kann keinen Link erstellen | OpenFibu läuft noch nicht. Prüfe es mit `docker compose ps`. |
| Du kommst nach der Anmeldung nicht weiter | Prüfe die Adresse im Browser. Sie muss genau so in `.env` als `OPENFIBU_URL` stehen. |

## Nächste Schritte

- [Dein Unternehmen einrichten](./einrichten.md)
- [Deinen Agenten verbinden](./agent-verbinden.md)
- [Regelmäßig sichern](./sichern.md)
