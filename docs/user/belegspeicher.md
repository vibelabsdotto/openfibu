# Belegspeicher

Hier legst du fest, wo OpenFibu deine Dateien ablegt: hochgeladene Belege, ausgestellte Rechnungen und dein Logo. Trägst du nichts ein, liegen sie auf dem Rechner, auf dem OpenFibu läuft. Dann brauchst du diese Seite nicht.

## Welcher Speicherort passt

| Speicherort | Passt, wenn | Was du einträgst |
| --- | --- | --- |
| Docker-Volume | du einfach loslegen willst | Nichts, das ist der Standard |
| [Eigener Ordner](#eigener-ordner) | du eine zweite Festplatte oder ein NAS hast oder die Dateien selbst sehen willst | `DOCUMENTS_DIR` |
| [S3-Bucket](#s3-bucket) | dein Server wenig Platz hat oder die Belege bei einem Anbieter liegen sollen | `DOCUMENT_STORAGE=s3` und fünf Werte |

S3 ist eine Schnittstelle, über die Programme Dateien bei Anbietern wie Hetzner, AWS oder Cloudflare R2 ablegen. Ein Bucket ist dein Speicherbereich dort.

Die Datenbank bleibt immer auf deinem Rechner. Entscheide dich am besten vor dem ersten Beleg. Wie du später wechselst, steht [weiter unten](#den-speicherort-wechseln).

## Eigener Ordner

1. Lege den Ordner an. Unter Linux muss er dem Benutzer mit der Nummer 1000 gehören, denn mit dieser Nummer läuft OpenFibu:

   ```sh
   sudo mkdir -p /mnt/nas/openfibu
   sudo chown 1000:1000 /mnt/nas/openfibu
   ```

   Auf dem Mac und unter Windows genügt ein gewöhnlicher Ordner.
2. Öffne die Datei `.env` im Ordner `openfibu` und trage den vollen Pfad ein:

   ```text
   DOCUMENTS_DIR=/mnt/nas/openfibu
   ```

3. Starte neu:

   ```sh
   docker compose up -d --wait
   ```

OpenFibu legt darin den Ordner `uploads` an. Die Dateien haben dort zufällige Namen ohne Endung. Benenne nichts um und lösche nichts, sonst findet OpenFibu den Beleg nicht mehr.

Liegt der Ordner auf einem NAS, muss es verbunden sein, bevor OpenFibu startet.

## S3-Bucket

Du brauchst einen Bucket, der nicht öffentlich ist, und einen Schlüssel, der darin lesen und schreiben darf. Adresse und Region hängen vom Anbieter ab:

| Anbieter | `S3_ENDPOINT` | `S3_REGION` |
| --- | --- | --- |
| Hetzner, Falkenstein | `https://fsn1.your-objectstorage.com` | `fsn1` |
| Cloudflare R2 | `https://<konto-id>.r2.cloudflarestorage.com` | `auto` |
| AWS, Frankfurt | `https://s3.eu-central-1.amazonaws.com` | `eu-central-1` |

Andere Anbieter mit S3-Schnittstelle gehen genauso. In `S3_ENDPOINT` steht nur die Adresse, ohne den Namen des Buckets.

### Hetzner

1. Öffne in der Hetzner Console dein Projekt und dort **Object Storage**. Klicke auf **Create Bucket**, wähle Standort und Namen und stelle **Visibility** auf **private**.
2. Öffne **Security**, dann **S3 Credentials**, und klicke auf **Generate credentials**. Kopiere beide Schlüssel sofort. Den Secret Key zeigt Hetzner nur einmal.
3. Trage alles in `.env` ein:

   ```text
   DOCUMENT_STORAGE=s3
   S3_ENDPOINT=https://fsn1.your-objectstorage.com
   S3_REGION=fsn1
   S3_BUCKET=meine-belege
   S3_ACCESS_KEY_ID=dein-access-key
   S3_SECRET_ACCESS_KEY=dein-secret-key
   ```

   Für Nürnberg ersetzt du `fsn1` in beiden Zeilen durch `nbg1`, für Helsinki durch `hel1`.
4. Starte neu:

   ```sh
   docker compose up -d --wait
   ```

Der Schlüssel gilt für alle Buckets des Projekts. Liegt dort noch anderes, lege für OpenFibu ein eigenes Projekt an.

### Cloudflare R2

1. Lege im Cloudflare-Dashboard unter **R2 object storage** einen Bucket an.
2. Klicke dort unter **Account Details** bei **API Tokens** auf **Manage** und erstelle ein Token mit der Berechtigung **Object Read & Write**, beschränkt auf diesen Bucket. Kopiere beide Schlüssel sofort, Cloudflare zeigt sie nur einmal.
3. Trage in `.env` dieselben sechs Zeilen ein wie bei Hetzner, mit Adresse und Region aus der Tabelle oben. Für Buckets mit EU-Standort lautet die Adresse `https://<konto-id>.eu.r2.cloudflarestorage.com`.
4. Starte neu:

   ```sh
   docker compose up -d --wait
   ```

Benutzt du schon `DOCUMENT_STORAGE=r2` mit den Werten `R2_…`, musst du nichts ändern.

### Eigener S3-Server

Auch ein Server, den du selbst betreibst, geht, zum Beispiel Garage oder SeaweedFS. In deinem eigenen Netz darf die Adresse mit `http://` beginnen. `localhost` funktioniert nicht, denn damit meint OpenFibu seinen eigenen Container. Nimm den Namen oder die IP-Adresse des Rechners.

## Ob alles stimmt

Bei jedem `docker compose up` legt OpenFibu eine kleine Testdatei ab, liest sie und löscht sie wieder. Passt etwas an den Werten nicht, startet OpenFibu nicht. Den Grund nennt dieser Befehl:

```sh
docker compose logs files-check
```

Ist der Anbieter nur gerade nicht erreichbar, startet OpenFibu trotzdem. Belege kannst du dann erst wieder hochladen und öffnen, wenn er antwortet. Bis dahin speichert OpenFibu keinen halben Beleg und vergibt keine Rechnungsnummer.

## Den Speicherort wechseln

Mach vorher eine [Sicherung](./sichern.md).

### Vom Docker-Volume in einen eigenen Ordner

Kopiere zuerst die vorhandenen Dateien. Gib im Ordner `openfibu` ein:

```sh
docker compose stop web api
docker compose cp api:/data/. /mnt/nas/openfibu
```

Unter Linux gibst du den Ordner danach wieder frei:

```sh
sudo chown -R 1000:1000 /mnt/nas/openfibu
```

Trage dann `DOCUMENTS_DIR` ein, starte neu und öffne ein paar alte Belege. Das Docker-Volume bleibt unverändert liegen.

### In einen S3-Bucket oder zurück

1. Trage den neuen Ort in `.env` ein:
   - **In den Bucket:** die sechs Zeilen für S3. Lass `DOCUMENTS_DIR` stehen, wenn du es benutzt.
   - **Zurück auf deinen Rechner:** `DOCUMENT_STORAGE=local`. Lass die Zeilen mit `S3_` noch stehen, damit OpenFibu die Dateien dort abholen kann.
2. Starte neu:

   ```sh
   docker compose up -d --wait
   ```

   Neue Dateien gehen ab jetzt an den neuen Ort. Die alten öffnest du weiter wie gewohnt.
3. Kopiere die alten Dateien hinterher:

   ```sh
   docker compose run --rm files-move --dry-run
   docker compose run --rm files-move
   ```

Der erste Aufruf zeigt nur, was passieren würde. Der zweite kopiert. OpenFibu vergleicht dabei jede Datei mit ihrer Prüfsumme und liest sie am neuen Ort noch einmal. Du kannst den Befehl abbrechen und wiederholen und dabei weiterarbeiten.

Am Ende steht unter `copied`, wie viele Dateien kopiert wurden, und unter `in_place`, wie viele schon am neuen Ort lagen. Ist `problems` leer, ist alles umgezogen. Sonst steht dort je Datei der Grund:

| Grund | Bedeutung |
| --- | --- |
| `file_missing` | Die Datei liegt an keinem der beiden Orte. Hole sie aus einer Sicherung. |
| `content_differs_from_hash` | Die Datei wurde nach dem Speichern verändert oder beschädigt. OpenFibu kopiert sie nicht. Hole sie aus einer Sicherung. |
| `name_not_movable` | Eine Datei aus einer sehr alten Version. Sie bleibt auf deinem Rechner und lesbar. |

Die Dateien am alten Ort löscht OpenFibu nie:

- **Nach dem Wechsel in den Bucket** liest OpenFibu sie weiter vom Rechner, solange sie dort liegen. Brauchst du den Platz, ist `problems` leer und hast du eine Sicherung, dann lösche sie:

  ```sh
  docker compose exec api sh -c "rm -rf /data/uploads/*"
  ```

- **Nach dem Wechsel zurück** kannst du die Zeilen mit `S3_` entfernen, neu starten und den Bucket beim Anbieter löschen.

### In einen anderen Bucket

Hole die Dateien erst zurück auf deinen Rechner und bringe sie dann in den neuen Bucket. Das sind zwei Durchgänge wie oben.

## Wenn etwas nicht klappt

| Meldung in `docker compose logs files-check` | Was du tust |
| --- | --- |
| „Für den Belegspeicher fehlt: …“ | Trage die genannten Werte in `.env` ein. Für S3 brauchst du alle fünf. |
| „… ist nur die Adresse des Anbieters“ | Lösche in `S3_ENDPOINT` alles nach dem Namen des Servers. Der Bucket gehört in `S3_BUCKET`. |
| „… gibt es keinen Bucket …“ | Vergleiche Schreibweise und Standort mit den Angaben beim Anbieter. |
| „… lehnt den Zugang … ab“ | Vergleiche Bucket und Adresse mit den Angaben beim Anbieter und kopiere beide Schlüssel neu. Prüfe, ob der Schlüssel in diesem Bucket lesen und schreiben darf. |
| „OpenFibu darf im Ordner für Belege nicht schreiben“ | Gib den Ordner unter Linux mit `sudo chown -R 1000:1000 <ordner>` frei. |
| „… antwortet gerade nicht“ | Warte ab oder sieh auf der Statusseite des Anbieters nach. Bleibt es dabei, prüfe `S3_ENDPOINT` auf Tippfehler. |

## Siehe auch

- [Sichern](./sichern.md)
- [Installieren](./installieren.md)
- [Belege](./belege.md)
