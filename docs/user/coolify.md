# Mit Coolify installieren

Hier bringst du OpenFibu auf einen Server, den du mit [Coolify](https://coolify.io) verwaltest. Coolify erzeugt die Passwörter und kümmert sich um HTTPS. Ohne Coolify nimm den [normalen Weg](./installieren.md).

## Was du brauchst

- **Coolify** mit einem verbundenen Server. Du bist dort Owner oder Admin, sonst fehlt dir das Terminal.
- **Eine Adresse,** zum Beispiel `buch.example.de`. Ihr DNS-Eintrag zeigt auf diesen Server.

## OpenFibu anlegen

1. Öffne in Coolify ein Projekt oder lege eines an.
2. Wähle **+ New** und dann **Docker Compose Empty**.
3. Öffne [compose.coolify.yaml](https://github.com/vibelabsdotto/openfibu/blob/release/compose.coolify.yaml), kopiere den ganzen Inhalt in das Feld und klicke auf **Save**.
4. Öffne bei `web` die Einstellung **Domains** und trage deine Adresse mit `https://` ein, zum Beispiel `https://buch.example.de:3000`. Steht dort schon eine Adresse von Coolify, ersetze sie. Die `:3000` am Ende sagt Coolify nur, wo OpenFibu im Container lauscht. Im Browser lässt du sie weg.
5. Klicke auf **Deploy**. Beim ersten Mal dauert das ein paar Minuten.

Warnt der Browser direkt danach vor dem Zertifikat, warte eine halbe Minute und lade neu. Coolify holt es erst beim Start.

`db-roles`, `db-backup`, `db-upgrade` und `files-check` beenden sich danach von selbst. Das ist richtig so. `postgres`, `api`, `web` und `updater` laufen weiter.

Nimm nicht die Datei `compose.selfhost.yaml`. Coolify würde dort Hinweistexte als Passwörter einsetzen.

## Deinen Zugang anlegen

**Mach das sofort nach dem Deploy.** Solange es noch keinen Benutzer gibt, kann jeder, der die Adresse kennt, das erste Konto anlegen.

1. Öffne beim Dienst in Coolify **Terminal** und wähle den Container, der mit `api-` beginnt.
2. Gib ein:

   ```sh
   node apps/api/dist/src/auth/first-owner.cli.js
   ```

3. Der Befehl fragt nach deiner E-Mail-Adresse und deinem Namen und zeigt dir dann einen Link.
4. Öffne den Link und lege ein Passwort mit mindestens 12 Zeichen fest. Er gilt 15 Minuten und nur einmal. Ist er abgelaufen, gib den Befehl noch einmal ein.

Danach fragt OpenFibu nach deinem Unternehmen. Weiter geht es unter [Einrichten](./einrichten.md).

## Zusatzdienste einschalten

Die Werte für [E-Mail](./e-mail.md), [FinTS](./bankzugang-fints.md) und andere Dienste trägst du nicht in eine Datei `.env` ein, sondern beim Dienst unter **Environment Variables**. Die Namen sind dieselben. Klicke danach auf **Restart**.

Werte, die mit `SERVICE_` beginnen, hat Coolify erzeugt. Ändere sie nicht. Mit anderen Passwörtern kommt OpenFibu nicht mehr an deine Daten.

## Wo deine Belege liegen

Coolify legt beim ersten Deploy ein Volume mit dem Namen `documents` an. Darin speichert OpenFibu Belege, ausgestellte Rechnungen und dein Logo. Du musst dafür nichts einrichten, und das Volume bleibt bei jedem Update erhalten.

Sollen die Belege stattdessen in einem S3-Bucket liegen, trage die sechs Werte aus [Belegspeicher](./belegspeicher.md#s3-bucket) unter **Environment Variables** ein und klicke auf **Restart**. Stimmt ein Wert nicht, startet `api` nicht. Den Grund liest du unter **Logs** bei `files-check`. Einen eigenen Ordner über `DOCUMENTS_DIR` gibt es in Coolify nicht.

Liegen schon Belege im Volume, bleiben sie lesbar. Mit diesem Befehl kopierst du sie hinterher. Öffne dafür **Terminal** und wähle den Container, der mit `api-` beginnt:

```sh
MIGRATION_DATABASE_URL="postgresql://openfibu_owner:$SERVICE_HEX_64_OWNER@postgres:5432/openfibu" node apps/api/dist/scripts/files-move.js --dry-run
```

So zeigt er nur, was passieren würde. Lass `--dry-run` weg, um wirklich zu kopieren. Zurück geht es genauso, und was die Ausgabe bedeutet, steht unter [Belegspeicher](./belegspeicher.md#in-einen-s3-bucket-oder-zurück).

## Aktualisieren

Welche Version läuft, steht in OpenFibu ganz unten in der Seitenleiste. Was neu ist, liest du bei den [Releases](https://github.com/vibelabsdotto/openfibu/releases).

**In OpenFibu:** Öffne **Einstellungen → Updates**, klicke auf „Jetzt aktualisieren“ und bestätige mit „Aktualisieren“. Lass die Seite offen, sie lädt danach neu. Das kann nur ein [Inhaber](./benutzer.md). Einrichten musst du dafür nichts. Startet die neue Version nicht, kommt die vorherige von selbst zurück, zusammen mit den Daten von vor dem Update.

**In Coolify:** Öffne beim Dienst das Menü neben **Restart** und wähle **Pull latest and restart**. Je nach Ansicht heißt es auch **Restart (pull latest)**. Ein einfaches **Restart** holt keine neue Version. Auf diesem Weg kehrt eine Version, die nicht startet, nicht von selbst zur alten zurück. So kommst du [zurück](#zurück-zur-alten-version).

Beides lädt dieselbe Version. OpenFibu ist dabei ein bis zwei Minuten nicht erreichbar. Deine Daten und deine Anmeldung bleiben.

Vor jedem Start sichert `db-backup` die Datenbank, die zehn neuesten Kopien bleiben. Belege sind nicht dabei, mach deshalb weiter deine eigene [Sicherung](#sichern).

Selten braucht eine neue Version auch eine neue `compose.coolify.yaml`. Das steht dann bei dem Release. Ersetze in diesem Fall vorher über **Edit Compose File** den ganzen Inhalt und klicke auf **Restart**.

**Der Knopf fehlt?** Dann hast du OpenFibu vor Version 0.1.4 angelegt. Ersetze einmal wie eben beschrieben den Inhalt durch die heutige [compose.coolify.yaml](https://github.com/vibelabsdotto/openfibu/blob/release/compose.coolify.yaml) und wähle **Pull latest and restart**.

## Zurück zur alten Version

Eine ältere Version startet mit der neuen Datenbank nicht. Du brauchst deshalb beides, die alte Version und die Kopie der Datenbank von davor. **Alles, was seit dem Update eingegeben wurde, fehlt danach.**

1. Öffne in Coolify das **Terminal** deines Servers und sieh nach, welche Kopien es gibt. Im Namen stehen Datum und Uhrzeit in UTC. Nimm die Kopie, die beim Update entstanden ist:

   ```sh
   ID=kennung-deines-dienstes
   docker exec postgres-$ID ls /backups
   ```

2. Spiele sie ein:

   ```sh
   KOPIE=openfibu-2026-12-31-120000.dump
   docker stop web-$ID api-$ID
   docker exec postgres-$ID dropdb -U postgres --if-exists openfibu
   docker exec postgres-$ID createdb -U postgres -O openfibu_owner openfibu
   docker exec postgres-$ID pg_restore -U postgres -d openfibu --exit-on-error /backups/$KOPIE
   ```

3. Trage über **Edit Compose File** in allen Zeilen mit `ghcr.io/vibelabsdotto/` statt `latest` die alte Version ein, zum Beispiel `:1.2.3`, und klicke auf **Restart**.

Solange dort eine feste Version steht, holt kein Update eine neue. Der Knopf in OpenFibu sagt dir das dann.

## Sichern

Zur Sicherung gehören Datenbank, Belege und die Werte aus Coolify, immer vom selben Zeitpunkt. Öffne in Coolify das **Terminal** deines Servers, nicht das eines Containers, oder verbinde dich über SSH.

Trage in der ersten Zeile die Kennung deines Dienstes ein. Das ist der Teil hinter `api-` im Namen des Containers. In der zweiten Zeile steht der Ordner für diese Sicherung. Nimm jedes Mal einen neuen.

```sh
ID=kennung-deines-dienstes
ZIEL=/root/openfibu-sicherung/2026-12-31
mkdir -p "$ZIEL"
docker stop web-$ID api-$ID
docker exec postgres-$ID pg_dump -U postgres -Fc -f /tmp/openfibu.dump openfibu
docker cp postgres-$ID:/tmp/openfibu.dump "$ZIEL/openfibu.dump"
docker cp api-$ID:/data/uploads "$ZIEL/belege"
cp /data/coolify/services/$ID/.env "$ZIEL/openfibu.env"
docker start api-$ID web-$ID
```

Kontrolliere danach, ob in dem Ordner `openfibu.dump`, `belege` und `openfibu.env` liegen und nicht leer sind. Liegen deine Belege in einem S3-Bucket, sichere ihn zusätzlich beim Anbieter. `belege` darf dann leer sein. Kopiere ihn dann auf ein anderes Gerät. Er enthält deine ganze Buchhaltung und alle Geheimnisse. Wie du ihn gut aufbewahrst, steht unter [Sichern](./sichern.md#gut-aufbewahren).

## Wiederherstellen

**Das ersetzt den heutigen Stand der Datenbank vollständig.** Du brauchst dieselbe oder eine neuere Version von OpenFibu als bei der Sicherung. `ID` und `ZIEL` sind dieselben Angaben wie beim Sichern.

```sh
ID=kennung-deines-dienstes
ZIEL=/root/openfibu-sicherung/2026-12-31
docker stop web-$ID api-$ID
docker exec postgres-$ID dropdb -U postgres --if-exists openfibu
docker exec postgres-$ID createdb -U postgres -O openfibu_owner openfibu
docker cp "$ZIEL/openfibu.dump" postgres-$ID:/tmp/openfibu.dump
docker exec postgres-$ID pg_restore -U postgres -d openfibu --exit-on-error /tmp/openfibu.dump
docker run --rm --user root --volumes-from api-$ID -v "$ZIEL/belege:/sicherung:ro" ghcr.io/vibelabsdotto/openfibu-api sh -c "cp -R /sicherung/. /data/uploads/ && chown -R node:node /data/uploads"
```

Bricht ein Befehl mit einem Fehler ab, führe die folgenden nicht aus. Hat alles geklappt, klicke in Coolify auf **Restart** oder, falls es dort steht, auf **Deploy**.

**Auf einem neuen Server** kopierst du die Sicherung dorthin und legst OpenFibu wie oben an, klickst aber noch nicht auf **Deploy**. Trage zuerst unter **Environment Variables** bei `SERVICE_HEX_64_AUTH` und `SERVICE_REALBASE64_32_FINTS` die Werte aus `openfibu.env` ein. Ohne sie sind gespeicherte Bankzugänge nicht mehr lesbar. Danach folgen **Deploy** und die Befehle von oben, mit der neuen Kennung.

## Was in Coolify anders ist

- **Die Compose-Datei gehört Coolify.** Ein Update tauscht nur die Programme aus und ändert diese Datei nie.
- **Der Dienst `updater` hat Zugriff auf Docker,** wie bei der normalen Installation. Das entspricht Administratorrechten auf dem Server. Deshalb erreicht ihn nur OpenFibu selbst, und er installiert nur das neueste Release von GitHub. Willst du das nicht, lösche über **Edit Compose File** beim `updater` die Zeile mit `docker.sock`. Dann aktualisierst du in Coolify.
- **Coolify gibt jedem Container alle Werte mit.** Auch `web` kennt dann zum Beispiel das Passwort der Datenbank. Bei der normalen Installation bekommt jeder Dienst nur, was er braucht.
- **Owner und Admins deines Teams in Coolify kommen an deine ganze Buchhaltung,** auch ohne Konto in OpenFibu. Prüfe, wer das ist.

## Wenn etwas nicht klappt

| Was du siehst | Was du tust |
| --- | --- |
| „In BETTER_AUTH_SECRET steht ein Hinweistext“ | Du hast `compose.selfhost.yaml` eingefügt. Lösche den Dienst und lege ihn mit `compose.coolify.yaml` neu an. |
| `api` startet nicht | Öffne beim Dienst **Logs** und dort `db-backup`, `db-upgrade` und `files-check`. Die letzte Zeile nennt den Grund. |
| „Das Update auf … hat nicht geklappt“ | Meist läuft die vorherige Version weiter, das steht dann dabei. Den Grund zeigt im **Terminal** des Containers, der mit `updater-` beginnt, der Befehl `cat /openfibu/.update/update.log`. |
| „In deiner Compose-Datei stehen andere Werte“ | Du hast in Coolify etwas geändert, das noch nicht gilt. Klicke auf **Restart** und aktualisiere danach. |
| „Das Passwort passt nicht zur vorhandenen Datenbank“ | Trage unter **Environment Variables** bei `SERVICE_HEX_64_POSTGRES` wieder den alten Wert ein. Er steht in deiner Sicherung in `openfibu.env`. |
| Du kommst nach der Anmeldung nicht weiter | Die Adresse bei `web` muss genau die sein, die du im Browser benutzt, mit `https://`. Klicke nach einer Änderung auf **Restart**. |
| Der Befehl für den Link meldet, OpenFibu sei schon eingerichtet | Es gibt bereits ein Konto. War das nicht deins, lösche den Dienst samt Daten und beginne neu. |

## Siehe auch

- [Agent verbinden](./agent-verbinden.md)
- [Benutzer](./benutzer.md)
- [Alle anderen Wege zur Installation](./installieren.md)
