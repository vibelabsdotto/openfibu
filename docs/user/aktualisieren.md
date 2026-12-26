# Aktualisieren

Hier holst du die neueste Version von OpenFibu. Deine Buchhaltung bleibt dabei erhalten, und die Datenbank wird automatisch angepasst.

## Vorher sichern

Mach zuerst eine [Sicherung](./sichern.md). Nach einem Update startet die alte Version mit der neuen Datenbank nicht mehr. Zurück kommst du nur über die Sicherung.

## Update einspielen

Gib im Ordner `openfibu` diese vier Befehle ein:

```sh
git pull
docker compose build --pull
docker compose stop web api
docker compose up -d --wait
```

1. `git pull` lädt den neuen Quelltext.
2. `build` baut OpenFibu neu. Währenddessen kannst du noch arbeiten.
3. `stop` hält Oberfläche und API an.
4. `up` passt zuerst die Datenbank an und startet dann alles wieder.

Melde dich danach an und sieh dir die Übersicht und ein paar Belege an.

## Einmalig nach dem Update von einer älteren Version

Ältere Versionen haben Rechnungen und Kopien von Belegen in der Datenbank gespeichert. Dieser Befehl legt sie zu den übrigen Belegen und macht die Datenbank kleiner:

```sh
docker compose run --rm files-move --dry-run
docker compose run --rm files-move
```

Der erste Aufruf zeigt nur, was passieren würde. Der zweite führt es aus. Jede Datei wird geprüft, bevor die Kopie in der Datenbank verschwindet. Du kannst den Befehl abbrechen und wiederholen.

Steht am Ende etwas unter `problems`, ist diese Datei unverändert geblieben. OpenFibu läuft auch ohne diesen Schritt normal weiter.

## Die CLI aktualisieren

Die CLI liegt im selben Ordner und ist nach `git pull` ebenfalls neu. Läuft dein Agent auf einem anderen Rechner, führe `git pull` auch dort aus. Lass ihn danach die Anleitung neu lesen:

```sh
openfibu docs llms
```

Hast du früher Umsätze mit `openfibu bank vivid` geholt: Diesen Befehl gibt es nicht mehr. Trage den Schlüssel einmal am [Bankzugang bei Vivid](./bankzugang-vivid.md) ein und benutze danach `openfibu bank sync`.

## Wenn das Update scheitert

Klappt die Anpassung der Datenbank nicht, bleibt die API aus. Deine Daten stehen dann noch auf dem letzten gültigen Stand.

1. Lies den Grund:

   ```sh
   docker compose ps -a
   docker compose logs db-upgrade
   ```

2. Wiederhole den Start, wenn der Grund behoben ist, zum Beispiel ein voller Datenträger:

   ```sh
   docker compose up -d --wait
   ```

3. Kommst du nicht weiter, suche oder melde den Fehler auf [GitHub](https://github.com/vibelabsdotto/openfibu/issues). Entferne vorher Namen, Beträge und Schlüssel aus den Meldungen.

| Was du siehst | Was du tust |
| --- | --- |
| `git pull` meldet lokale Änderungen | Du hast Dateien im Ordner geändert. `git status` zeigt, welche. Deine Einstellungen gehören in `.env`, die Datei fasst `git pull` nicht an. |
| Der Bau bricht ab | Prüfe freien Speicherplatz und Internetverbindung und wiederhole `docker compose build --pull`. |
| Im Browser erscheint noch die alte Oberfläche | Lade die Seite neu. |

## Zurück zur alten Version

Das geht nur mit einer Sicherung von vor dem Update. Hole zuerst den alten Quelltext zurück und folge dann der Anleitung zum [Wiederherstellen](./sichern.md). Alles, was du seit der Sicherung gebucht hast, fehlt danach.

## Siehe auch

- [Sichern und wiederherstellen](./sichern.md)
- [Installieren](./installieren.md)
