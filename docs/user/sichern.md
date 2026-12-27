# Sichern und wiederherstellen

Hier legst du eine vollständige Kopie deiner Buchhaltung an und spielst sie wieder ein. OpenFibu sichert nicht von selbst.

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

**Liegen deine Belege bei Cloudflare R2,** sichere zusätzlich den Speicherbereich dort. Der Ordner `belege` enthält sie dann nicht.

## Gut aufbewahren

- Kopiere die Sicherung auf ein anderes Gerät. Auf derselben Festplatte hilft sie dir bei einem Defekt nicht.
- Verschlüssele sie oder lege sie an einen geschützten Ort. Sie enthält deine ganze Buchhaltung und alle Geheimnisse.
- Behalte mehrere Stände. Einen Fehler bemerkst du manchmal erst nach Wochen.

Ein guter Rhythmus ist einmal pro Woche, vor jedem [Update](./aktualisieren.md) und nach jedem [festgeschriebenen Monat](./monat-festschreiben.md).

## Wiederherstellen

**Das ersetzt den heutigen Stand der Datenbank vollständig.** Du brauchst dieselbe oder eine neuere Version von OpenFibu als bei der Sicherung.

Auf einem neuen Rechner bereitest du das so vor:

1. Installiere Docker und Git.
2. Lade OpenFibu mit `git clone` wie beim [Installieren](./installieren.md).
3. Führe `setup` nicht aus. Die Datei `.env` kommt aus der Sicherung.

Dann im Ordner `openfibu`:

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

Stellst du auf demselben Rechner mit derselben `.env` wieder her, lass die erste Zeile weg.

Bricht ein Befehl mit einem Fehler ab, führe die folgenden nicht aus. Behebe zuerst die Ursache. Die Sicherung selbst wird dabei nicht verändert.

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

- [Aktualisieren](./aktualisieren.md)
- [Export für Prüfungen](./export.md)
