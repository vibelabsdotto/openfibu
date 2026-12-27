# OpenFibu verwenden und betreiben

OpenFibu ersetzt keine Steuerberatung. Der Lieferumfang steht am Anfang von [CONTRACT.md](CONTRACT.md).

## Alltag

1. **Stammdaten prüfen.** Firmenanschrift, Rechnungsangaben, Bankkonto und Kontenzuordnung müssen zu deinem Unternehmen passen. Testdaten sind keine Firmeneinrichtung.
2. **Original hochladen.** Unter Dokumente den Beleg archivieren. Die Oberfläche zeigt die Beleg-UUID für Buchungen, Korrekturen und Anlagen. Ungeprüfte oder quarantänisierte Dateien nicht durch einen Ersatzstatus umgehen.
3. **Umsätze abrufen.** „Umsätze abrufen“ auf der Übersicht oder unter Umsätze holt alle Bankkonten auf einmal und übernimmt neue Umsätze. Verlangt eine Bank eine Freigabe, steht der Kontoname dabei. Unklare Umsätze bleiben unter Bankabruf stehen, bis du sie prüfst. Konten ohne Bankzugang füllst du dort mit einem Kontoauszug.
4. **Buchen.** Mit Bankumsatz unter Umsätze kontieren. Ohne Bankumsatz am Beleg „Buchen“ oder unter Buchhaltung, Buchungen „Buchung anlegen“ wählen und Betrag, Datum, Konten und Original angeben. Ohne Original zunächst ausdrücklich als Entwurf speichern. Festgeschriebene Buchungen durch begründetes Storno korrigieren, nicht überschreiben.
5. **Rechnung und Zahlung trennen.** Entwurf prüfen und finalisieren. Danach jede tatsächliche Zahlung mit Datum und eindeutigem Bank-/Kassenkonto erfassen. PDF und XRechnung bleiben als Original erhalten.
6. **Rückzahlung korrekt erfassen.** Bei einer bezahlten Rechnung zuerst die belegte Korrektur anlegen. Die tatsächliche Rückzahlung ist ein eigener Vorgang mit Zahlungsquelle und Nachweis. Historische Zahlungseingänge bleiben bestehen. Der unterstützte Korrekturgrund ist die vereinbarte Rückzahlung.
7. **Anlagen.** Zuerst die belegte Nettoanschaffung buchen. Bei der Anlage dieselbe Buchung, denselben Betrag und denselben Tag verwenden. Die Auswahl zeigt nur die vom vorhandenen Workflow unterstützten SKR04-Konten. Den AfA-Plan allein nicht mit einer gebuchten AfA verwechseln. Ein belegter Abgang bucht anteilige AfA und Restbuchwert; keine erfundenen Verkaufseinnahmen.
8. **Berichte und Z3-Export.** Berichte anhand der Konten und Originale prüfen. Einen Z3-Export nur im beauftragten Umfang herunterladen. Er ersetzt kein Backup: Datenbank, Upload-Volume und R2-Bucket sichert der Betreiber getrennt.

## Bewusste Grenzen

- Unterstützte Rechnung-/Zahlungs-/Steuerfälle verwenden. Für nicht unterstützte Sonderfälle keine Standardbuchung oder Standard-Umsatzsteuer erzwingen.
- **Jahresabschluss:** OpenFibu führt je nach Rechtsform durch Bilanz und GuV oder EÜR und erstellt die Unterlagen als PDF, Ausfüllhilfen für die Steuererklärungen und die Datei der E-Bilanz. Anhang und Lagebericht schreibt es nicht. Versicherungsvereine sind nicht unterstützt, weitere Ausnahmen stehen in [CONTRACT.md](CONTRACT.md#geführter-jahresabschluss).
- **Einreichen:** An ELSTER geht nur die E-Bilanz, und nur mit selbst eingerichtetem ERiC. Mit dem echten ERiC ist das noch nicht geprüft. Steuererklärungen, Umsatzsteuer-Voranmeldung und Offenlegung beim Unternehmensregister reichst du selbst ein.
- DATEV-Schnittstelle und Lohnabrechnung gibt es nicht.
- Die ältere Abschlussvorbereitung ist optional. Fehlende Unterlagen, ungeprüfte Quellen und Differenzen bleiben Sperrgründe. Für ihre Freigabe benötigen nicht automatisch erzeugte Quellen zusätzlich eine dokumentierte Erfassungsprüfung. Die laufende Belegerfassung benötigt kein Abschlussprojekt.
- MFA- und Datenschutz-Verwaltungssysteme sind nicht enthalten. Zugriff beschränken und getrennte Zugangsdaten verwenden.
- Der Kontenstamm ist eine Auswahl, kein vollständig fachlich abgenommener DATEV-Kontenrahmen. Benutzerdefinierte oder historische Konten werden nicht automatisch umbenannt. Die Seed-Bezeichnung von 1300 wurde für neue Initialisierungen korrigiert.

Unterstützte und ausgeschlossene Anlagenfälle stehen im [Anlagenabgangsvertrag](../apps/api/src/assets/disposal-contract.md). Grenzen der Audit-Herkunft und privilegierter Zugriffe stehen im [Restore-Vertrag](../apps/api/src/common/audit-restore-contract.md).

## Start und Aktualisierung

Der einfache Weg mit Docker steht in [SELF-HOSTING.md](SELF-HOSTING.md). Dieser Abschnitt gilt für eigene Umgebungen, in denen Datenbank und Proxy schon laufen.

Node.js ab 22 und PostgreSQL werden vorausgesetzt. Zugangsdaten kommen aus der bestehenden sicheren Konfiguration, nicht aus diesem Dokument. Lokale Entwicklung und Produktivbetrieb nicht vermischen.

```sh
npm run build --workspace apps/api
npm run build --workspace apps/web
```

Beim Web-Build muss `API_URL` auf die vorgesehene API zeigen. Der Build-Wert ist der Standard im Image, zur Laufzeit gilt `API_URL` des Containers. Das Frontend liegt unter `apps/web`; sein externer Dockerfile-Pfad bleibt `/apps/web/Dockerfile` mit dem Repository-Root als Build-Kontext. Lokale Entwicklung läuft mit `npm run dev:api` und `npm run dev:web`.

Für Produktion verbindet [Docker Compose](../deploy/README.md) den automatischen Migrationsjob mit dem API-Start. Die API-Ressource erhält zwei Dienste aus demselben Quellstand, keine zusätzliche dauerhafte Anwendung:

1. Release-Umfang prüfen, Datenbank und Originale nach eigenem Sicherungskonzept sichern.
2. Das Deployment baut zuerst den neuen Stand und stoppt anschließend die alte API. Ein expliziter Writer-Stopp-Check sperrt die Migration, falls die alte API weiterläuft.
3. Der kurzlebige Job führt `npm run db:upgrade --workspace apps/api` beziehungsweise das kompilierte `db-upgrade.js` aus. Er hält einen Advisory Lock über Migrationen, Kataloginitialisierung, Rechtevergabe und Rücklesung. Erfolg: `database_upgrade_verified`.
4. Docker startet die API erst nach Job-Exitcode 0, separat mit Runtime-Zugang und `NODE_ENV=production`. Keine Owner-Verbindung im API-Container. Bei Fehler bleibt der Start gesperrt, ohne Reset oder automatischen Rollback.
5. Beim Erststart den Besitzer einladen und das Passwort auf `/accept-invitation` setzen: im [Selbsthost-Paket](SELF-HOSTING.md) mit einem Befehl, sonst über den [Operator-Befehl](../apps/api/src/auth/OPERATOR.md). Keine öffentliche Registrierung einschalten.
6. Ausgelieferten Commit, Migrationsstand, Rechte, `/health` und regulären Login prüfen. Keine Testbuchungen im echten Bestand.

Der [Deployment-Ablauf](../deploy/README.md) beschreibt Raw Compose für Coolify und den Standalone-Updatebefehl. Der [Rollenvertrag](../apps/api/src/database/runtime-role-contract.md) bleibt maßgeblich für Rechte und Wiederherstellung. `db:migrate` und `db:grant-runtime` bleiben kompatible Operator-Einzelbefehle, sind aber nicht mehr zwei manuelle Schritte bei regulären Deployments.

## Originale und Wiederherstellung

Der Z3-Export enthält Fachdaten, Beziehungen, Historie und Originalbytes samt Prüfsummen (GoBD-Datenzugriff, kein Restore-Format). Betriebliche Wiederherstellung läuft über Datenbankbackups in eine **leere, getrennte Ziel-Datenbank**, niemals über den laufenden Bestand. Auth-Zugänge werden separat eingerichtet.

Originaldateien an den im wiederhergestellten Bestand gespeicherten Pfaden bereitstellen. Im Container gehört dazu das dauerhaft gemountete `/data`-Volume. Datenbank und Dokumentenspeicher gehören zusammen: beide vom selben Zeitpunkt sichern und wiederherstellen. Geschützte Belegpfade nicht per SQL nachträglich umschreiben. Eine freie Pfadmigration ist kein Bestandteil dieses Restore-Ablaufs. Originalhashes, Zeilenzahlen und zusätzliche Restore-Historie anschließend prüfen.

Bei `s3://<bucket>/<tenant-id>/<object-id>` und dem älteren `r2://…` die dekodierten Originalbytes nach Hashprüfung in genau diesen Bucket unter dem Schlüssel `<tenant-id>/<object-id>` hochladen, nicht ins Dateisystem. Bucketname, Tenant-UUID und Objektschlüssel müssen unverändert bleiben. Wiederherstellung unter einem anderen Bucketnamen oder als anderer Tenant wird nicht unterstützt. Ein Recovery-Konto mit identischem Bucketnamen und angepasstem `S3_ENDPOINT` oder `R2_ENDPOINT` ist nicht end-to-end geprüft. Bestehende Objekte nicht ungeprüft überschreiben.

Neue Uploads verwenden mit `DOCUMENT_STORAGE=s3` einen privaten Bucket bei einem beliebigen S3-Anbieter. `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID` und `S3_SECRET_ACCESS_KEY` sind ausschließlich Runtime-Konfiguration mit bucket-begrenztem Zugang. `DOCUMENT_STORAGE=r2` mit `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID` und `R2_SECRET_ACCESS_KEY` bleibt gültig. Beide lesen auch die Verweise des anderen, wenn der Bucket derselbe ist. Die lokale Entwicklung verwendet `DOCUMENT_STORAGE=local`, keine Produktionszugänge. Das bisherige Upload-Volume bleibt für lokale Altbelege gemountet; deren Pfade werden nicht migriert. Ein vollständiges Betriebsbackup umfasst Datenbank, Altbelege und die Originale im Bucket gemeinsam.

Bekannte Betriebsgrenze: Bei unklar gescheiterten Uploads oder fehlgeschlagener Fehlerbereinigung können nicht referenzierte Objekte im Bucket verbleiben. Eine automatische Bereinigung gibt es nicht; solche Objekte sind nicht im Fachbackup enthalten. Keine pauschale Bucket-Löschung zur Bereinigung verwenden.

Regeln für lokale Tests stehen in [AGENTS.md](../AGENTS.md), der Testumfang in [CONTRACT.md](CONTRACT.md#testumfang).

## Betrieb auf einem Server

- Tests und Testbelege gehören in die lokale Umgebung, niemals in den echten Bestand.
- Der Web-Build verwendet dieselbe öffentliche Origin für `NEXT_PUBLIC_API_URL` und `NEXT_PUBLIC_WEB_URL`. `API_URL` zeigt intern auf die API. Die HTTPS-Session ist hostgebunden.
- Healthchecks in Containern verwenden `127.0.0.1`, nicht `localhost`: API-Port 3100 mit `/health`, Web-Port 3000 mit `/sign-in`. Das vermeidet IPv6-Verbindungsfehler des Alpine-Healthchecks.
- Der API-Prozess erhält ausschließlich die Runtime-Datenbankrolle und Laufzeit-Secrets, keine Owner-Verbindung und keine Secrets als Build-Argumente.
