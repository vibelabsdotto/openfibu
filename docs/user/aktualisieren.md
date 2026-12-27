# Aktualisieren

Hier holst du die neueste Version von OpenFibu. Das geht mit einem Klick. Deine Buchhaltung bleibt dabei erhalten, und die Datenbank wird automatisch angepasst.

Läuft OpenFibu bei dir in Coolify, gilt [diese Anleitung](./coolify.md#aktualisieren). Verwaltest du deine Container mit einem anderen Programm, lies [Andere Umgebungen](#andere-umgebungen).

## Im Browser

OpenFibu sieht zweimal am Tag nach, ob es eine neue Version gibt. Dann steht in der Seitenleiste neben „Einstellungen“ das Wort „Update“.

1. Öffne **Einstellungen → Updates**. Über „Was ist neu?“ liest du, was sich geändert hat.
2. Klicke auf „Jetzt aktualisieren“ und bestätige mit „Aktualisieren“.
3. Lass die Seite offen. Sie lädt neu, sobald OpenFibu wieder da ist.

Das kann nur ein [Inhaber](./benutzer.md). OpenFibu ist dabei für alle kurz nicht erreichbar, meist ein bis zwei Minuten. Speichere vorher, was offen ist.

## Im Terminal

Dasselbe Update startest du auch im Ordner `openfibu`:

```sh
docker compose exec updater update
```

Gibt es nichts Neues, sagt dir der Befehl das. Ob das Update geklappt hat, steht danach unter **Einstellungen → Updates**.

## Was dabei passiert

1. Die neue Version wird geladen. Währenddessen kannst du noch arbeiten.
2. OpenFibu hält an und sichert die Datenbank in den Ordner `backups`, dazu `.env` und `compose.selfhost.yaml`.
3. Die neue Version passt die Datenbank an und startet.

**Startet sie nicht, kommt die vorherige Version von selbst zurück,** zusammen mit den Daten von vor dem Update. Hat die neue Version schon einmal geöffnet, nimmt OpenFibu nichts zurück. Sonst ginge verloren, was seitdem jemand eingegeben hat.

In `backups` fehlen deine Belege. Mach deshalb weiter deine eigene [Sicherung](./sichern.md). OpenFibu löscht dort nichts. Brauchst du alte Stände nicht mehr, lösche sie selbst.

## Von einer Installation mit Git umsteigen

Hast du OpenFibu früher mit `git clone` geladen und selbst gebaut, stellst du einmal um. Mach zuerst eine [Sicherung](./sichern.md). Bleib dann in deinem bisherigen Ordner und gib ein:

```sh
git pull
docker compose pull
docker compose stop web api
docker compose up -d --wait
```

Datenbank, Belege und `.env` bleiben, wie sie sind. Ab dann aktualisierst du per Klick und brauchst `git pull` für OpenFibu nicht mehr. Den Befehl mit `install.sh` brauchst du dafür nicht.

## Einmalig bei älteren Daten

Hast du OpenFibu schon vor Version 0.1.0 benutzt, liegen Rechnungen und Kopien von Belegen vielleicht noch in der Datenbank. Dieser Befehl legt sie zu den übrigen Belegen und macht die Datenbank kleiner:

```sh
docker compose run --rm files-move --dry-run
docker compose run --rm files-move
```

Der erste Aufruf zeigt nur, was passieren würde. Der zweite führt es aus. Jede Datei wird geprüft, bevor die Kopie in der Datenbank verschwindet. Du kannst den Befehl abbrechen und wiederholen.

Steht am Ende etwas unter `problems`, ist diese Datei unverändert geblieben. OpenFibu läuft auch ohne diesen Schritt normal weiter.

## Die CLI aktualisieren

Die [CLI](./cli.md) kommt aus einem eigenen Ordner mit dem Quelltext. Das Update von OpenFibu ändert sie nicht. Hole dort die neueste Version:

```sh
cd openfibu-cli
git pull
```

Lass deinen Agenten danach die Anleitung neu lesen:

```sh
openfibu docs llms
```

Hast du früher Umsätze mit `openfibu bank vivid` geholt: Diesen Befehl gibt es nicht mehr. Trage den Schlüssel einmal am [Bankzugang bei Vivid](./bankzugang-vivid.md) ein und benutze danach `openfibu bank sync`.

## Ohne den Updater

Das Update erledigt der Dienst `updater`. Er hat Zugriff auf Docker, und das entspricht Administratorrechten auf dem Rechner. Deshalb erreicht ihn nur OpenFibu selbst, und er installiert nur das neueste Release von GitHub.

Willst du das nicht, trage `OPENFIBU_UPDATER=0` in `.env` ein und starte mit `docker compose up -d --wait` neu. Ein Update machst du dann von Hand:

1. Mach eine [Sicherung](./sichern.md).
2. Trage in `compose.selfhost.yaml` in allen Zeilen mit `ghcr.io/vibelabsdotto/` die neue Version ein, zum Beispiel `:1.2.3`.
3. Lade und starte sie:

   ```sh
   docker compose pull
   docker compose stop web api
   docker compose up -d --wait
   ```

Scheitert es, bleibt OpenFibu auf diesem Weg aus. Den Grund zeigt `docker compose logs db-roles db-upgrade files-check api`.

Welche Version läuft, sieht ein Inhaber auch ohne den Updater ganz unten in der Seitenleiste.

Hast du `compose.selfhost.yaml` selbst geändert, ersetzt ein Update per Klick deine Änderungen. Wie du sie in eine eigene Datei legst, steht unter [Selbst hosten](https://github.com/vibelabsdotto/openfibu/blob/main/docs/SELF-HOSTING.md#aktualisieren). Dort steht auch, wie du OpenFibu aus dem Quelltext baust.

## Andere Umgebungen

Der Knopf geht überall, wo OpenFibu mit Docker Compose läuft, auch wenn ein anderes Programm die Compose-Datei verwaltet. OpenFibu findet den Ordner selbst und ändert die Datei nicht. Es lädt nur die neuen Programme, sichert vorher die Datenbank und kehrt bei einem Fehler zur alten Version zurück. Drei Dinge müssen stimmen:

- **Der Dienst `updater` ist dabei** und hat Zugriff auf `/var/run/docker.sock`, so wie in unseren Compose-Dateien.
- **Alle Zeilen mit `ghcr.io/vibelabsdotto/` enden auf `:latest`.** Steht dort eine feste Version, bleibt sie.
- **Die Compose-Datei liegt als Datei auf dem Server.** Portainer behält sie bei sich. Dort fehlt der Knopf, und du aktualisierst in Portainer mit **Pull and redeploy**.

Ohne Docker, zum Beispiel bei Railway oder in Kubernetes, kann OpenFibu sich nicht selbst austauschen. Lade die neuen Images dann dort, wo du sie eingetragen hast.

## Wenn etwas nicht klappt

| Was du siehst | Was du tust |
| --- | --- |
| „Das Update auf … hat nicht geklappt“ | Meist läuft die vorherige Version weiter, das steht dann dabei. Den Grund liest du auf dem Server in der Datei `.update/update.log`. |
| OpenFibu ist nach einem abgebrochenen Update aus | `docker compose up -d --wait` startet es wieder. |
| „Hier gibt es kein Update per Klick“ | Der Updater ist aus oder erreicht Docker nicht. Prüfe in `.env`, ob dort `OPENFIBU_UPDATER=0` oder `HOSTED_SIGN_UP=true` steht. Warum er nichts anbietet, zeigt `docker compose logs updater`. Baust du OpenFibu selbst, gibt es ihn nicht. |
| „In deiner Compose-Datei steht eine feste Version“ | Trage bei allen Zeilen mit `ghcr.io/vibelabsdotto/` wieder `latest` ein und starte neu. |
| „In deiner Compose-Datei stehen andere Werte“ | Jemand hat Einstellungen geändert, die noch nicht gelten. Starte OpenFibu einmal neu und aktualisiere danach. |
| „Hier fehlt die Datei compose.selfhost.yaml“ | Das Update läuft nicht in dem Ordner, in dem OpenFibu installiert ist. Es wurde nichts geändert. |
| „GitHub ist gerade nicht erreichbar“ | Prüfe die Internetverbindung des Servers und versuche es später noch einmal. |

Kommst du nicht weiter, suche oder melde den Fehler auf [GitHub](https://github.com/vibelabsdotto/openfibu/issues). Entferne vorher Namen, Beträge und Schlüssel aus den Meldungen.

## Zurück zur alten Version

Nach einem gelungenen Update startet die alte Version mit der neuen Datenbank nicht mehr. Zurück kommst du nur über die Sicherung von vor dem Update. Wie das geht, steht unter [Einen Stand von vor dem Update zurückholen](./sichern.md#einen-stand-von-vor-dem-update-zurückholen). Alles, was du seit dem Update eingegeben hast, fehlt danach.

## Siehe auch

- [Sichern und wiederherstellen](./sichern.md)
- [Installieren](./installieren.md)
