# OpenFibu Web

Das Workspace-Paket `@openfibu/web` verwendet React, TanStack Start mit Vite, den dateibasierten TanStack Router, TanStack Query und die bestehenden Tailwind- und shadcn-Komponenten.

## Lokal starten

Node ab Version 22 verwenden und die Workspace-Abhängigkeiten zentral mit `npm ci` installieren. Die lokale API und die vorhandene Entwicklungsdatenbank nach der [README](../../README.md#lokal-starten) starten. Den Mailversand der lokalen API mit leerem `SES_ACCESS_KEY_ID` deaktivieren.

```sh
API_URL=http://localhost:3120 npm run dev:web
```

Das Web läuft unter `http://localhost:3020`. Der Dev-Zugang auf `/sign-in` erscheint nur im Vite-Entwicklungsmodus. Registrierung, Ersteinrichtung und Passwort-Reset richten sich nach dem Status der API. Der Betreiber legt den ersten Benutzer bei Bedarf über den Ablauf in `apps/api/src/auth/OPERATOR.md` an.

## Navigation und Daten

- Die Routen liegen in `src/routes`. Der Vite-Build erzeugt `src/routeTree.gen.ts`. Das Layout `_app` prüft die Sitzung beim Erstaufruf auf dem Server und hält die Seitenleiste beim Wechsel offen. Danach öffnet jede Seite sofort, die Sitzung wird beim Seitenwechsel und bei der Rückkehr in den Tab nebenher geprüft. Eine fehlende oder andere Anmeldung verwirft Seite und Cache. Eine nicht erreichbare API lässt geöffnete Formulare stehen, nur beim Erstaufruf erscheint die Fehlerseite mit erneuter Prüfung. Komponenten lesen die Sitzung über `useSession` aus `src/lib/use-session.ts`, nicht direkt über Better Auth.
- `src/router.tsx` erzeugt Router und QueryClient pro Anfrage. Jede Abfrage steht einmal in `src/lib/*queries.ts`, ihr Schlüssel enthält Mandant, Benutzer und die `/v1`-Adresse. Seite, Reiter, Fenster und Vorausladen teilen sich so dieselbe Antwort.
- Gespeicherte Antworten erscheinen sofort und werden nach 20 Sekunden im Hintergrund neu gelesen. Sie bleiben für die ganze Sitzung im Speicher, nie auf der Festplatte. Unveränderte Antworten bestätigt die API mit 304 (`src/lib/sign-in.ts`).
- Jede Anfrage nennt die bestätigte Anmeldung (`x-openfibu-sign-in`). Passt das Sitzungscookie nicht dazu, antwortet `gateway.mjs` mit 409, und die Seite verwirft alle Daten. Das gilt auch für andere Tabs.
- Vorausgeladen wird bei Zeigerkontakt und Fokus, die Hauptseiten außerdem nacheinander, sobald nichts mehr lädt. Nach einer Reihe von Schreibvorgängen geschieht das einmal, in einem verborgenen Tab gar nicht. Ab 300 Anfragen je Route und Minute ruht das Vorausladen, die API erlaubt 600. Sperrvorschau und Jahresabschluss werden nur für den geöffneten oder berührten Eintrag gelesen.
- Ein Schreibvorgang macht nur die Abfragen ungültig, die er ändern kann (`affects` in `src/lib/changes.ts`). Entwürfe, Zuordnungen und Beleglinks erscheinen schon während des Speicherns (`src/lib/ahead.ts`). Scheitert das Speichern, verschwindet die Anzeige wieder, und das Formular kommt mit Eingabe und Grund zurück. Festschreiben, Sperren, Zahlen und Senden warten immer auf die Bestätigung.
- Schreibvorgänge mit demselben offenen Auftrag laufen nacheinander (`src/lib/in-order.ts`). Als Bestätigung gilt die Antwort des Servers. Geht sie verloren, wird der Auftrag über seinen Schlüssel oder den gespeicherten Stand geklärt. Originale lädt der Browser nur zum Ansehen und Herunterladen. Eine Prüfsumme berechnet er nur beim Hochladen.
- Beim Einrichten einer Bank genügt eine deutsche IBAN oder BLZ zur Bestimmung der Bankleitzahl. Einen eindeutigen HTTPS-Endpunkt kann die App aus verbundenen Zugängen derselben BLZ vorschlagen. Sonst wird die offizielle FinTS-Adresse der Bank benötigt. PIN und TAN aus dem laufenden Dialog bleiben außerhalb von URLs, Query-Cache und Browser-Speichern.
- Beim Abruf sind neue EUR-Umsätze vorausgewählt. Prüffälle werden einzeln bestätigt. Die Sammelauswahl gilt für sichtbare neue Umsätze. Nach unklarem Ergebnis wird der Stand gelesen, der Import wird nie automatisch wiederholt.

## Steuerfallmodell im vorhandenen Frontend

Journal, Festschreibungsvorschau, Bankquellen, Belegzuordnung und UStVA-Quellen lesen das Modell `datev-v1`. Steuerfall, Unterfall, Satzstatus, Prozentwert, Vorsteuerbehandlung, bestätigter Anteil, Grundlage, Begründung, Kontext, Buchungsrolle und Server-Regelversion bleiben getrennt. `null` wird nicht als 0 % angezeigt. Der aktive Buchungslebenszyklus umfasst nur `draft`, `posted` und `reversed`.

Bezeichnungen und Unterstützung kommen aus `GET /v1/bookings/tax-cases`. Erfassung, Festschreibung, Korrektur, UStVA und DATEV werden getrennt dargestellt. Ein Katalogeintrag ist keine Freigabe einer konkreten Kombination. Bei fehlendem Katalog bleiben gespeicherte IDs sichtbar, ohne daraus Unterstützung abzuleiten. Die vorhandene Festschreibungsprüfung bleibt serverseitig; der Browser vergleicht das gemeldete Ergebnis mit dem Auftrag.

Es gibt keinen neuen universellen Buchungseditor und keine neue Client-Steuerberechnung. Die Rechnungserfassung behält ihre bisherigen Dokument-/Positionsfelder. Ergänzende serverseitige Steuermetadaten werden gelesen, nicht als frei wählbare Schreibfelder in Rechnungskopien übernommen. Historische Kapitalentscheidungen bleiben separat lesbar und sind kein neuer Erfassungsweg.

## Prüfen

Aus dem Repository-Root:

```sh
npm test --workspace @openfibu/web
npm run typecheck --workspace @openfibu/web
npm run lint --workspace @openfibu/web
npm run build --workspace @openfibu/web
```

Vitest prüft unter anderem die Sitzungsgrenzen, den Streaming-Proxy, den Rechnungseditor, die Bankdialoge, die Datenschicht und die Bestätigung von Schreibvorgängen. Für den lokalen Production-Build nach dem Build anstelle von Vite `npm run start --workspace apps/web` ausführen.

## Docker

Das Image baut `apps/web/Dockerfile` mit dem Repository-Root als Build-Kontext.

```sh
docker build -f apps/web/Dockerfile \
  --build-arg API_URL=http://api-service:3100 \
  --build-arg NEXT_PUBLIC_API_URL=https://accounting.example.test \
  --build-arg NEXT_PUBLIC_WEB_URL=https://accounting.example.test \
  -t openfibu-web .
```

Die Origins im Beispiel sind Platzhalter, keine produktive Konfiguration. `API_URL` muss ein expliziter HTTP(S)-Ursprung ohne Zugangsdaten, Pfad, Query oder Fragment sein. Er muss im Zielnetz zur API führen, niemals zum Web-Proxy selbst. Keine Secrets als Build-Argumente verwenden. Die bisherigen `NEXT_PUBLIC_*`-Build-Argumente bleiben akzeptiert; Browser-Auth und CLI benötigen keinen direkten öffentlichen API-Zugriff.

Der Runner enthält die gebaute Anwendung unter `dist` und curl. Er startet als Benutzer `node` mit `node dist/http.mjs`, `PORT=3000` und `HOSTNAME=0.0.0.0`. Der Healthcheck prüft `127.0.0.1:3000/sign-in`. `/health` prüft das Web und `/v1/health` zusätzlich die API samt Datenbank.

`gateway.mjs` leitet `/api/auth/*`, `/v1/*`, `/mcp` und `/.well-known/oauth-*` im Entwicklungs- und Produktionsbetrieb an die feste API-Origin weiter. Der Server verwendet zur Laufzeit `API_URL` für Proxy und Sitzungsprüfung. Der Build-Wert ist der Standard im Image. Die öffentliche Web-Origin muss zu Better Auth und den erlaubten Origins der API passen. Die vier öffentlichen Build-Argumente für API, Web, Impressum und Datenschutz werden zentral in `vite.config.ts` abgebildet. `IMPRINT_URL` und `PRIVACY_URL` zur Laufzeit gehen vor den Build-Werten für Impressum und Datenschutz. Ohne beides zeigt die App keine Links. Für das gezielte Rücklesen nach einer Bankänderung benötigt das Web die API mit `GET /v1/banking/connections/:id`.
