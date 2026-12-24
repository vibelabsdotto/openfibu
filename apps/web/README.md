# OpenFibu Web

Das Workspace-Paket `@openfibu/web` verwendet React, TanStack Start mit Vite, den dateibasierten TanStack Router, TanStack Query und die bestehenden Tailwind- und shadcn-Komponenten. Die eigenständige Referenz in `apps/legacy` kann auf Port 3021 laufen.

## Lokal starten

Node ab Version 22 verwenden und die Workspace-Abhängigkeiten zentral mit `npm ci` installieren. Die lokale API und die vorhandene Entwicklungsdatenbank nach der Anleitung in `AGENTS.md` starten. Den Mailversand der lokalen API mit leerem `SES_ACCESS_KEY_ID` deaktivieren.

```sh
API_URL=http://localhost:3120 npm run dev:web
```

Das Web läuft unter `http://localhost:3020`. Der Dev-Zugang auf `/sign-in` erscheint nur im Vite-Entwicklungsmodus. Registrierung, Ersteinrichtung und Passwort-Reset richten sich nach dem Status der API. Der Betreiber legt den ersten Benutzer bei Bedarf über den Ablauf in `apps/api/src/auth/OPERATOR.md` an.

## Navigation und Daten

- Die Routen liegen in `src/routes`. Der Vite-Build erzeugt `src/routeTree.gen.ts`. Das Layout `_app` prüft die Sitzung beim Erstaufruf auf dem Server und hält die Seitenleiste beim Wechsel offen. Danach öffnet jede Seite sofort, die Sitzung wird beim Seitenwechsel und bei der Rückkehr in den Tab nebenher geprüft. Eine fehlende oder andere Anmeldung verwirft Seite und Cache. Eine nicht erreichbare API lässt geöffnete Formulare stehen, nur beim Erstaufruf erscheint die Fehlerseite mit erneuter Prüfung. Komponenten lesen die Sitzung über `useSession` aus `src/lib/use-session.ts`, nicht direkt über Better Auth.
- `src/router.tsx` erzeugt Router und QueryClient pro Anfrage. Links laden bei Fokus oder Zeigerkontakt vor. Listen verwenden Schlüssel aus Datenbereich, Identität und Abfrage. Die Standardfristen betragen 20 Sekunden bis zur Aktualisierung und fünf Minuten bis zum Entfernen inaktiver Daten. Schreibzugriffe invalidieren betroffene Ansichten. Die Bestätigung einer Änderung liest direkt aus der API.
- Beim Einrichten einer Bank genügt eine deutsche IBAN oder BLZ zur Bestimmung der Bankleitzahl. Einen eindeutigen HTTPS-Endpunkt kann die App aus verbundenen Zugängen derselben BLZ vorschlagen. Sonst wird die offizielle FinTS-Adresse der Bank benötigt. PIN und TAN aus dem laufenden Dialog bleiben außerhalb von URLs, Query-Cache und Browser-Speichern.
- Beim Abruf sind neue EUR-Umsätze vorausgewählt. Prüffälle werden einzeln bestätigt. Die Sammelauswahl gilt für sichtbare neue Umsätze. Nach unklarem Ergebnis wird der Stand gelesen, der Import wird nie automatisch wiederholt.

## Steuerfallmodell im vorhandenen Frontend

Journal, Festschreibungsvorschau, Bankquellen, Belegzuordnung und UStVA-Quellen lesen das Modell `datev-v1`. Steuerfall, Unterfall, Satzstatus, Prozentwert, Vorsteuerbehandlung, bestätigter Anteil, Grundlage, Begründung, Kontext, Buchungsrolle und Server-Regelversion bleiben getrennt. `null` wird nicht als 0 % angezeigt. Der aktive Buchungslebenszyklus umfasst nur `draft`, `posted` und `reversed`.

Bezeichnungen und Unterstützung kommen aus `GET /v1/bookings/tax-cases`. Erfassung, Festschreibung, Korrektur, UStVA und DATEV werden getrennt dargestellt. Ein Katalogeintrag ist keine Freigabe einer konkreten Kombination. Bei fehlendem Katalog bleiben gespeicherte IDs sichtbar, ohne daraus Unterstützung abzuleiten. Die vorhandene Festschreibungsprüfung bleibt serverseitig; die Rücklesung vergleicht sämtliche Steuerfelder einschließlich Kontext und Regelversion mit dem geprüften Auftrag.

Es gibt keinen neuen universellen Buchungseditor und keine neue Client-Steuerberechnung. Die Rechnungserfassung behält ihre bisherigen Dokument-/Positionsfelder. Ergänzende serverseitige Steuermetadaten werden gelesen, nicht als frei wählbare Schreibfelder in Rechnungskopien übernommen. Historische Kapitalentscheidungen bleiben separat lesbar und sind kein neuer Erfassungsweg.

## Prüfen

Aus dem Repository-Root:

```sh
npm test --workspace @openfibu/web
npm run typecheck --workspace @openfibu/web
npm run lint --workspace @openfibu/web
npm run build --workspace @openfibu/web
```

Vitest prüft unter anderem die Sitzungsgrenzen, den Streaming-Proxy, den Rechnungseditor und die Bankdialoge. Für den lokalen Production-Build nach dem Build anstelle von Vite `npm run start --workspace apps/web` ausführen.

## Docker und bestehender Deployment-Vertrag

Der externe Dockerfile-Pfad bleibt `/apps/web/Dockerfile`, der Build-Kontext bleibt der Repository-Root. Die bestehende Coolify-Ressource `openfibu-web` verwendet das umbenannte GitHub-Repository `vibelabsdotto/openfibu`. Produktionsadressen und interner API-Alias bleiben unverändert.

```sh
docker build -f apps/web/Dockerfile \
  --build-arg API_URL=http://api-service:3100 \
  --build-arg NEXT_PUBLIC_API_URL=https://accounting.example.test \
  --build-arg NEXT_PUBLIC_WEB_URL=https://accounting.example.test \
  -t openfibu-web .
```

Die Origins im Beispiel sind Platzhalter, keine produktive Konfiguration. `API_URL` muss ein expliziter HTTP(S)-Ursprung ohne Zugangsdaten, Pfad, Query oder Fragment sein. Er muss im Zielnetz zur API führen, niemals zum Web-Proxy selbst. Keine Secrets als Build-Argumente verwenden. Die bisherigen `NEXT_PUBLIC_*`-Build-Argumente bleiben akzeptiert; Browser-Auth und CLI benötigen keinen direkten öffentlichen API-Zugriff.

Der Runner enthält die gebaute Anwendung unter `dist` und curl. Er startet als Benutzer `node` mit `node dist/http.mjs`, `PORT=3000` und `HOSTNAME=0.0.0.0`. Der Healthcheck prüft `127.0.0.1:3000/sign-in`. `/health` prüft das Web und `/v1/health` zusätzlich die API samt Datenbank.

`gateway.mjs` leitet `/api/auth/*` und `/v1/*` im Entwicklungs- und Produktionsbetrieb an die feste API-Origin weiter. Der Server verwendet zur Laufzeit `API_URL` für Proxy und Sitzungsprüfung. Der Build-Wert ist der Standard im Image. Die öffentliche Web-Origin muss zu Better Auth und den erlaubten Origins der API passen. Die vier öffentlichen Build-Argumente für API, Web, Impressum und Datenschutz werden zentral in `vite.config.ts` abgebildet. Für das gezielte Rücklesen nach einer Bankänderung benötigt das Web die API mit `GET /v1/banking/connections/:id`.
