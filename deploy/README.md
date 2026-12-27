# Automatische API-Migrationen

Für eine neue eigene Installation nimm das [Selbsthost-Paket](../docs/SELF-HOSTING.md). Diese Seite beschreibt `docker-compose.yaml` für Umgebungen, in denen Datenbank, Netzwerk und Proxy schon laufen.

`docker-compose.yaml` startet die Images des neuesten Release:

- `db-backup` sichert die Datenbank in das Volume `backups`, bevor sie jemand ändert. Die zehn neuesten Kopien bleiben.
- `db-upgrade` führt `node apps/api/dist/scripts/db-upgrade.js` aus und beendet sich. Nur dieser Dienst bekommt `MIGRATION_DATABASE_URL` und `DB_RUNTIME_ROLE`.
- `api` startet erst nach einem erfolgreichen Job. Sie bekommt ausschließlich den eingeschränkten Zugang in `DATABASE_URL`. Ihr Produktionsstart prüft weiterhin Schema, Migrationsstand und effektive Rechte.
- `updater` bittet Coolify um ein Update, siehe [Update per Klick](#update-per-klick). Nur er bekommt den Schlüssel für Coolify.

PostgreSQL, das private Docker-Netz und das Upload-Volume bleiben extern. Der Compose-Stack erstellt keine Datenbank und löscht keine vorhandenen Daten. Erstinstallation und Updates verwenden dieselbe nummerierte Migrationskette. Ein Advisory Lock serialisiert Migrationen, Kataloginitialisierung, Rechtevergabe und Rücklesung. Bei einem Fehler bleibt die API aus. Kein automatischer Reset oder Rücksprung auf ein altes Image.

## Einmalige Einrichtung

Die Datenbank und getrennte Owner-/Runtime-Rollen müssen bereits existieren, siehe [Rollenvertrag](../apps/api/src/database/runtime-role-contract.md). Ein Datenbankbenutzer ist kein Anwendungsbenutzer. Den ersten Anwendungsbesitzer über den [Operator-Befehl](../apps/api/src/auth/OPERATOR.md) einladen und das Passwort auf `/accept-invitation` vergeben. Keine öffentliche Registrierung einschalten.

Die geschützte Deployment-Konfiguration benötigt:

- Operator: `MIGRATION_DATABASE_URL`, `DB_RUNTIME_ROLE`.
- HTTP: `DATABASE_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `CORS_ORIGIN`, `WEB_BASE_URL` und die tatsächlich benötigten Storage-/Mail-/OAuth-Werte aus dem API-Environment.
- Docker: `MIGRATION_NETWORK_MODE`, `APP_DOCKER_NETWORK`, `APP_DATA_VOLUME`, `APP_ROUTE_NAME`, `API_DOMAIN`.

`MIGRATION_NETWORK_MODE` bestimmt das Netzwerk ausschließlich des Operator-Jobs. `MIGRATION_NETWORK_MODE=container:<db-container>` setzen; ohne Einstellung gilt der in `docker-compose.yaml` hinterlegte Container. Der Job erreicht PostgreSQL weiterhin über `127.0.0.1`. Externe Datenbanken benötigen einen erreichbaren, geschützten Owner-Zugang mit passenden TLS-Einstellungen. Der HTTP-Dienst erhält diese Einstellung nicht.

`APP_DATA_VOLUME` benennt das vorhandene Docker-Volume, `APP_DOCKER_NETWORK` das vorhandene Netzwerk. Der interne API-Alias ist `vibeaccounting-api`; die separat betriebene Web-App verwendet `http://vibeaccounting-api:3100`. `API_DOMAIN` ist nur der API-Hostname, ohne Schema oder Pfad. Traefik benötigt die EntryPoints `http`/`https` und den Resolver `letsencrypt`.

## E-Bilanz einrichten

Ohne diese Schritte läuft alles außer Prüfen und Senden der E-Bilanz. ERiC, die Bibliothek der Finanzverwaltung, liegt weder dem Repository noch dem Abbild bei.

1. Auf [elster.de/entwickler](https://www.elster.de/entwickler) registrieren. Dort gibt es die Hersteller-ID und ERiC.
2. ERiC für Linux x86-64 ab Version 44 auf dem Server nach `/opt/eric` entpacken. Unterordner dürfen bleiben. Neben `libericapi.so` muss der Ordner `plugins` liegen.
3. Lesbar machen, die API läuft als Benutzer mit der Nummer 1000: `chmod -R a+rX /opt/eric`. Compose bindet den Ordner nur lesend ein.
4. In der Deployment-Konfiguration setzen, beide nur zur Laufzeit: `ERIC_HOME=/opt/eric` und `ELSTER_MANUFACTURER_ID=<Hersteller-ID>`.
5. Neu deployen. Im Jahresabschluss die Karte E-Bilanz öffnen und „Prüfen“ wählen. Das sendet nichts. Fehlt etwas, steht es dort.

Für eine neue ERiC-Version den Inhalt von `/opt/eric` ersetzen und die API neu starten. Nur eine Version im Ordner lassen.

## Standalone-Update

Nach Aktualisierung des Checkouts und einem geprüften Backup nach eigenem Sicherungskonzept:

```sh
ACCOUNTING_DEPLOY_ENV=/geschuetzter/pfad/production.env sh deploy/update-api.sh
```

Die Env-Datei nur für den Betreiber lesbar halten. Optional setzt `ACCOUNTING_COMPOSE_PROJECT` einen installationsspezifischen Projektnamen. Das Script lädt das neueste Release vor der Unterbrechung, stoppt die alte API, prüft den Stopp und erzeugt den Migrationsjob bei jedem Update neu. `--pull never` bindet den Start an die zuvor geladenen Images. Der Start wartet auf die API-Bereitschaft. Ein bloßes `docker compose up` ersetzt diesen Upgrade-Ablauf nicht, da es die alte API nicht zwingend vor der Migration stoppt.

## Dateien aus der Datenbank umziehen

Ab Migration `0080_files_in_document_storage` liegen Dateien nur noch im Dokumentenspeicher. Für eine Installation mit älteren Daten gilt diese Reihenfolge:

1. **Sichern**, Datenbank und Dokumentenspeicher vom selben Zeitpunkt.
2. **Migration** mit `db-upgrade`. Sie ändert nur das Schema und löscht keine Dateien.
3. **Neue API** starten. Sie liest beide Formen.
4. **Umzug** ansehen und ausführen:

   ```sh
   docker compose --file docker-compose.yaml --env-file .env run --rm files-move --dry-run
   docker compose --file docker-compose.yaml --env-file .env run --rm files-move
   ```

Der Umzug legt jede Datei in den Speicher, liest sie einmal zurück, vergleicht den Hash und leert erst danach die Kopie in der Datenbank. Der letzte Schritt nimmt dieselben Kopien aus dem Protokoll. Dort verschwindet nur der Dateiinhalt; Akteur, Zeit, Aktion, Prüfsummen und alle anderen Angaben bleiben. Je Mandant und Schritt hält ein eigener Protokolleintrag `files.move` Anzahl und Größe fest. Abbrechen und Wiederholen ist jederzeit möglich. Was nicht zu seiner Prüfsumme passt, bleibt stehen, erscheint unter `problems` und beendet den Lauf mit Exitcode 2. Festgehaltene Abschlüsse werden nie umgeschrieben; `frozen_snapshots` nennt nur, wie viele Dateien darin liegen.

Den Speicherplatz gibt PostgreSQL erst nach `VACUUM FULL` an das Betriebssystem zurück. Das sperrt die Tabellen und gehört in ein Wartungsfenster.

**Weg zurück:** Zwischen Migration und Umzug können Zeilen der neuen API schon auf den Speicher verweisen. Die alte API kann diese Dateien nicht lesen und startet mit dem neuen Migrationsstand nicht. Zurück geht es nur mit der Sicherung aus Schritt 1, und zwar Datenbank und Speicher zusammen.

## Betrieb mit Coolify

Für eine neue Installation nimm [`compose.coolify.yaml`](../compose.coolify.yaml) mit dem [Handbuch](../docs/user/coolify.md). Sie bringt Datenbank und Web-App mit und braucht nichts von dem, was hier folgt. Dieser Abschnitt gilt für `docker-compose.yaml` mit eigener Datenbank.

Die API-Ressource verwendet den Git-Build-Pack `dockercompose`, `/docker-compose.yaml` und **Raw Compose**. Web und Datenbank sind eigene Ressourcen. Raw Compose ist notwendig, weil Coolify im normalen Compose-Modus seine vollständige `.env` in jeden Dienst einbindet. Das würde die getrennte Credential-Zuweisung aufheben.

Nur nicht geheime Docker-/Routingwerte als Build- und Runtime-Variablen markieren. Verbindungs- und Auth-/Storage-Secrets bleiben runtime-only. Keine `env_file`-Einträge ergänzen und keine Owner-Variablen im HTTP-Environment. Compose verwendet gewöhnliche Interpolation, keine `${SECRET:?…}`-Prüfung, da Coolify beim Build noch keine Runtime-Secrets bereitstellt. Die Programme prüfen Pflichtwerte vor dem Betrieb.

### Nur feste Releases

Beide Ressourcen folgen dem Branch `release` statt `main`, und **Auto Deploy** ist aus. `release.yml` setzt den Branch bei jedem Release auf dessen Commit. Die API läuft mit den fertigen Images, die Web-App baut Coolify aus diesem Branch. So kommt nichts Unfertiges in die Installation, auch nicht bei einem erneuten Deploy.

### Update per Klick

Trage bei der API-Ressource zwei Werte nur zur Laufzeit ein:

- `UPDATE_WEBHOOK`: die **Deploy webhook URL** mit beiden Kennungen, `https://<coolify>/api/v1/deploy?uuid=<api>,<web>&force=false`.
- `UPDATE_TOKEN`: ein API-Token aus Coolify mit **Read** und **Deploy**, beschränkt auf diese beiden Ressourcen.

Danach zeigt OpenFibu unter Einstellungen, Updates den Knopf. Der `updater` löst beide Deployments aus und meldet das Update als fertig, wenn beide durch sind und die neue Version antwortet. Ohne die Werte bleibt der Weg über **Deploy** in Coolify.

Eine Kopie von `db-backup` spielst du in dieselbe Datenbank zurück. Vorher API und Web anhalten:

```sh
docker run --rm -v <resource-uuid>_backups:/backups:ro postgres:16-alpine ls /backups
docker run --rm -v <resource-uuid>_backups:/backups:ro --network container:<db-container> postgres:16-alpine \
  pg_restore -h 127.0.0.1 -U va_accounting_owner -d vibeaccounting --clean --if-exists --single-transaction /backups/<kopie>
```

### Start

Coolify lädt den neuen Stand vor dem Stoppen der alten API. Sein Stop-Versuch kann jedoch trotz eines Fehlers fortgesetzt werden. Deshalb muss der Custom-Start den erfolgreichen Writer-Stopp explizit prüfen. Für jede Installation die echte numerische `coolify.applicationId` und die Ressourcen-UUID aus dem bestehenden Container übernehmen:

```sh
sh -ec 'running=$(docker ps -q --filter label=coolify.applicationId=<application-id>); test -z "$running"' && docker compose --project-name <resource-uuid> --file docker-compose.yaml --env-file .env up -d --force-recreate --no-build --pull never
```

Die relativen Dateiangaben verweisen im Coolify-Helper auf dessen vorbereitete Compose-/Runtime-Konfiguration. Pre-/Post-Deployment-Hooks bleiben leer.

`restart: "no"` nimmt den beendeten Migrationsjob aus Coolifys aggregierter Dauerbetriebsgesundheit heraus. Das beweist keinen erfolgreichen Lauf: Der Exitcode muss null sein, und `service_completed_successfully` muss den API-Start sperren, wenn der Job scheitert.

## Abnahme und Fehlerfall

`node --test deploy/compose.test.mjs` prüft mit `docker compose config` und künstlichen Werten den Netzwerkmodus, die Rollentrennung und das externe Volume. Der Test startet keine Dienste und greift auf keine Datenbank zu.

Nach dem Deployment das tatsächliche Commit, beide Container, den erfolgreichen Job-Exitcode und `/health` prüfen. Den kompletten Migrationsledger und die Runtime-Rolle gegen den ausgelieferten Stand lesen. Ein erneutes Deployment muss den Job erneut ausführen, ohne Finanzdaten umzuschreiben oder Seeds zu verdoppeln.

`db-upgrade` nennt den Grund nach `database_upgrade_failed:`, zum Beispiel die abgelehnte Anmeldung oder den Namen der Migration, dazu nur den Fehlercode. Texte des Datenbanktreibers gibt der Job nie aus, sie können Zugangsdaten oder Buchungen enthalten.

Wenn eine Migration scheitert, wird ihre SQL-Datei samt Ledger-Eintrag zurückgerollt. Zuvor erfolgreich angewendete Dateien bleiben angewendet. Nicht manuell Einträge ergänzen, Schutzprüfungen entfernen oder das alte Image als automatischen Rollback starten. Das alte Image kann wegen seines abweichenden Migrationsstands nicht mehr startfähig sein.

`0050_tax_case_model.sql` ist ein ausdrücklich bestandsbeschränkter Übergang. Automatische Ausführung macht daraus keine bestandserhaltende Übernahme. Ein Reset bleibt ein separater, ausdrücklich genehmigter Operator-Eingriff und gehört nicht in den Startjob. Verlustrisiken vorher benennen und eine geprüfte Sicherung bereithalten.

## Release veröffentlichen

Installationen aus dem [Selbsthost-Paket](../docs/SELF-HOSTING.md) bekommen eine neue Version, sobald es auf GitHub ein Release gibt. Ein Tag auf `main` löst es aus:

```sh
git tag v1.2.3
git push origin v1.2.3
```

[`release.yml`](../.github/workflows/release.yml) baut die Images für Intel/AMD und ARM und fährt damit [`smoke.sh`](selfhost/smoke.sh): installieren, aktualisieren, ein absichtlich defektes Update zurücknehmen und `compose.coolify.yaml` starten, aktualisieren, sichern und wiederherstellen. Erst danach lädt es die Images hoch, setzt den Branch `release` und legt als Letztes das Release an. Scheitert ein Schritt, sieht keine Installation etwas davon.

Hat sich `compose.coolify.yaml` seit dem letzten Release geändert, schreib das in den Text des Release. Coolify lädt nur neue Images und behält die eingefügte Datei.

Nach dem allerersten Lauf einmalig die drei Pakete `openfibu-api`, `openfibu-web` und `openfibu-updater` in den Paketeinstellungen der Organisation auf öffentlich stellen. GitHub legt sie privat an, und ohne diesen Schritt kann niemand installieren.
