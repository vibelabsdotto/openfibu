# Sichern und wiederherstellen

Hier legst du eine vollständige Kopie deiner Buchhaltung an und spielst sie wieder ein. Von selbst sichert OpenFibu nur vor einem [Update](./aktualisieren.md), und dann nur die Datenbank ohne Belege.

Läuft OpenFibu bei dir in Coolify, gelten andere Befehle: [Sichern mit Coolify](./coolify.md#sichern).

## Was zur Sicherung gehört

Drei Teile, immer vom selben Zeitpunkt:

| Teil | Inhalt |
| --- | --- |
| Datenbank | Buchungen, Rechnungsdaten, Kontakte, Einstellungen |
| Belege | Die Originaldateien und deine ausgestellten Rechnungen |
| `.env` | Alle Passwörter und Schlüssel deiner Installation |

In der Datenbank stehen nur Verweise auf die Belege. Fehlt einer der Teile, ist die Sicherung unvollständig.

Der [Z3-Export](./export.md) ist keine Sicherung. Er ist für Prüfungen gedacht und lässt sich nicht wieder einspielen.

## Sichern

Gib im Ordner `openfibu` diese Befehle ein. Für jede Sicherung nimmst du einen neuen Ordner außerhalb von `openfibu`, zum Beispiel mit Datum im Namen.

```sh
mkdir ../sicherung
docker compose stop web api
docker compose exec postgres pg_dump -U postgres -Fc -f /tmp/openfibu.dump openfibu
docker compose cp postgres:/tmp/openfibu.dump ../sicherung/openfibu.dump
docker compose cp api:/data/uploads ../sicherung/belege
cp .env ../sicherung/openfibu.env
docker compose up -d --wait
```

OpenFibu ist währenddessen kurz nicht erreichbar. So passen Datenbank und Belege sicher zusammen.

Kontrolliere danach, ob im Ordner `sicherung` die Datei `openfibu.dump`, der Ordner `belege` und die Datei `openfibu.env` liegen und nicht leer sind.

Das gilt auch, wenn du einen [eigenen Ordner](./belegspeicher.md#eigener-ordner) für Belege eingetragen hast.

**Liegen deine Belege in einem [S3-Bucket](./belegspeicher.md#s3-bucket),** sichere zusätzlich den Bucket beim Anbieter. Der Ordner `belege` enthält nur, was vor dem Wechsel gespeichert wurde, und darf leer sein.

## Gut aufbewahren

- Kopiere die Sicherung auf ein anderes Gerät. Auf derselben Festplatte hilft sie dir bei einem Defekt nicht.
- Verschlüssele sie oder lege sie an einen geschützten Ort. Sie enthält deine ganze Buchhaltung und alle Geheimnisse.
- Behalte mehrere Stände. Einen Fehler bemerkst du manchmal erst nach Wochen.

Ein guter Rhythmus ist einmal pro Woche, vor jedem [Update](./aktualisieren.md) und nach jedem [festgeschriebenen Monat](./monat-festschreiben.md).

## Wiederherstellen

**Das ersetzt den heutigen Stand der Datenbank vollständig.** Du brauchst dieselbe oder eine neuere Version von OpenFibu als bei der Sicherung.

### Auf einem neuen Rechner vorbereiten

Installiere und starte [Docker](https://docs.docker.com/get-started/get-docker/). Lege die Sicherung als Ordner `sicherung` ab und gib daneben ein:

```sh
mkdir openfibu
cd openfibu
cp ../sicherung/openfibu.env .env
docker run --rm -v "${PWD}:/openfibu" ghcr.io/vibelabsdotto/openfibu-updater setup
```

`setup` lässt die Werte aus deiner Sicherung stehen und legt nur `compose.selfhost.yaml` daneben. Benutze hier nicht den Befehl mit `install.sh`, er würde eine leere Buchhaltung anlegen.

Stellst du auf demselben Rechner wieder her, brauchst du diesen Schritt nicht.

### Daten einspielen

Gib im Ordner `openfibu` ein:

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

Bricht ein Befehl mit einem Fehler ab, führe die folgenden nicht aus. Behebe zuerst die Ursache. Die Sicherung selbst wird dabei nicht verändert.

### Einen Stand von vor dem Update zurückholen

Vor jedem Update legt OpenFibu im Ordner `backups` einen Unterordner an. Sein Name nennt Zeitpunkt und alte Version. Damit kommst du auch zur alten Version zurück:

1. Kopiere `compose.selfhost.yaml` aus diesem Unterordner in den Ordner `openfibu` und ersetze die vorhandene Datei.
2. Spiele die Daten wie oben ein. Nimm dabei `openfibu.dump` aus dem Unterordner statt aus `../sicherung`.
3. Lass die Zeile mit `belege` weg. Deine Belege liegen noch an ihrem Platz.

## Prüfen, ob alles da ist

1. Melde dich mit deinem gewohnten Passwort an.
2. Öffne einige Belege und eine ausgestellte Rechnung.
3. Vergleiche die letzten Buchungen und den Kontostand mit deiner Erinnerung oder einem Kontoauszug.

Probiere das Wiederherstellen einmal auf einem zweiten Rechner aus, bevor du es brauchst. Erst dann weißt du, dass deine Sicherung taugt.

## Umzug auf einen anderen Server

Ein Umzug ist eine Sicherung auf dem alten und eine Wiederherstellung auf dem neuen Server.

1. Sichere auf dem alten Server und lass OpenFibu danach angehalten: `docker compose stop`.
2. Stelle auf dem neuen Server wieder her.
3. Ändert sich die Adresse, passe `OPENFIBU_URL` in `.env` an, bevor du startest. Mehr dazu unter [Domain und HTTPS](./domain-und-https.md).
4. Arbeite nur noch auf dem neuen Server weiter. Zwei Stände lassen sich nicht zusammenführen.

## Siehe auch

- [Belegspeicher](./belegspeicher.md)
- [Aktualisieren](./aktualisieren.md)
- [Export für Prüfungen](./export.md)
