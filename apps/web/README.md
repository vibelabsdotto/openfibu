# OpenFibu: neues Frontend

Das npm-Workspace `@openfibu/web` liegt unter `apps/web`, zuvor `apps/web-next`, und verwendet Next.js App Router, React, Tailwind CSS und shadcn/ui. Das bisherige Frontend bleibt als `apps/legacy` bestehen. Keine alten Fachseiten, Styles oder Frontend-Abstraktionen werden importiert.

- `/sign-in`: E-Mail und Passwort. Keine Registrierung, Social-Logins oder Passwort-Reset-Links.
- `/`: serverseitig geschützte Startseite mit dem shadcn-Block `sidebar-07`, neutralem Nova-Design und leeren Inhaltsflächen. Das Benutzermenü zeigt den angemeldeten Benutzer und bietet Abmelden.
- Bestehende Konten und Sessions laufen weiter über Better Auth im Nest-Backend. Das Frontend enthält keinen eigenen Auth-Server und benötigt keine Auth-Secrets.

## Lokal starten

Aus dem Repository-Root, nachdem die Workspace-Abhängigkeiten zentral mit `npm ci` installiert wurden:

```sh
API_URL=http://localhost:3120 npm run dev:web
```

Adresse: `http://localhost:3020`.

**Das neue und das alte Frontend verwenden absichtlich denselben Port.** Sie liegen im Code nebeneinander, laufen lokal aber alternativ. So passen weiterhin die bestehende Better-Auth-Origin und die lokalen Cookies. Vor dem Start muss der bisherige Frontend-Prozess auf 3020 ausdrücklich gestoppt werden. Kein Script beendet oder startet andere Dienste automatisch.

Backend und PostgreSQL separat nach `AGENTS.md` starten, nur auf ausdrücklichen Auftrag. Das Frontend startet keine Datenbank und keinen Backend-Prozess. Für einen anderen Frontend-Port müssen auch `BETTER_AUTH_URL` bzw. die erlaubten Origins des Backends passend konfiguriert werden. Nicht einfach den Origin-Header im Proxy umschreiben.

`API_URL` ist die serverseitige Backend-Adresse und hat lokal den Standard `http://localhost:3120`. Next leitet `/api/auth/*` und `/v1/*` unverändert an das Backend weiter. Login und Abmelden bleiben im Browser same-origin. Die CLI kann weiterhin den Web-Ursprung als Instanz verwenden. Der serverseitige Session-Check verwendet dieselbe Backend-Adresse, `cache: no-store` und ein Timeout. Backend-Ausfälle werden als Fehler mit Wiederholen-Aktion angezeigt, nicht als erfolgreiche Abmeldung.

Es wurden keine Benutzer angelegt und keine bestehenden Zugangsdaten geändert. Neue lokale Konten bei Bedarf über den bestehenden Operator-Ablauf in `apps/api/src/auth/OPERATOR.md` provisionieren.

## Steuerfallmodell im vorhandenen Frontend

Journal, Festschreibungsvorschau, Bankquellen, Belegzuordnung und UStVA-Quellen lesen das Modell `datev-v1`. Steuerfall, Unterfall, Satzstatus, Prozentwert, Vorsteuerbehandlung, bestätigter Anteil, Grundlage, Begründung, Kontext, Buchungsrolle und Server-Regelversion bleiben getrennt. `null` wird nicht als 0 % angezeigt. Der aktive Buchungslebenszyklus umfasst nur `draft`, `posted` und `reversed`.

Bezeichnungen und Unterstützung kommen aus `GET /v1/bookings/tax-cases`. Erfassung, Festschreibung, Korrektur, UStVA und DATEV werden getrennt dargestellt. Ein Katalogeintrag ist keine Freigabe einer konkreten Kombination. Bei fehlendem Katalog bleiben gespeicherte IDs sichtbar, ohne daraus Unterstützung abzuleiten. Die vorhandene Festschreibungsprüfung bleibt serverseitig; die Rücklesung vergleicht sämtliche Steuerfelder einschließlich Kontext und Regelversion mit dem geprüften Auftrag.

Es gibt keinen neuen universellen Buchungseditor und keine neue Client-Steuerberechnung. Die Rechnungserfassung behält ihre bisherigen Dokument-/Positionsfelder. Ergänzende serverseitige Steuermetadaten werden gelesen, nicht als frei wählbare Schreibfelder in Rechnungskopien übernommen. Historische Kapitalentscheidungen bleiben separat lesbar und sind kein neuer Erfassungsweg.

Die DATEV-Umstellung wurde ohne laufende Web/API-Dienste bearbeitet. Typecheck, Lint und Build ersetzen weder Browser-Abnahme noch HTTP-Rückleseprüfung. Für diesen Auftrag werden keine Tests ausgeführt oder ergänzt.

## Prüfen

Aus dem Repository-Root:

```sh
npm test --workspace @openfibu/web
npm run typecheck --workspace @openfibu/web
npm run lint --workspace @openfibu/web
npm run build --workspace @openfibu/web
```

Vitest führt sechs Testdateien aus: Sessionabrufe, Banking-API, Bankimport, Banking-Navigation, Banking-Wizard und Rechnungseditor. Dazu gehören gemountete UI-Prüfungen. Der Sessiontest verwendet den echten Helper; HTTP und Next-Headers sind an ihren Grenzen gemockt. Diese Prüfungen ersetzen weder Browserlogin und Logout gegen die echte API noch eine vollständige Abnahme der Fachabläufe.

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

Das Dockerfile löst die vier Anwendungs-Workspaces API, CLI, Legacy und Web mit dem Root-Lockfile auf und kopiert auch workspace-lokale Abhängigkeiten. Das separate `apps/website` ist bewusst kein Build-Eingang dieses Images und wird nicht mit ausgeliefert. Es erzeugt Next-Standalone-Ausgabe und kopiert `.next/static`. Ein `public`-Verzeichnis ist optional, die Build-Stufe legt bei Bedarf ein leeres Verzeichnis an. Der Runner startet als unprivilegierter Benutzer mit `node apps/web/server.js`, `PORT=3000` und `HOSTNAME=0.0.0.0`. Der bestehende Healthcheck kann weiterhin `/sign-in` auf `127.0.0.1:3000` prüfen.

Next legt beide Proxy-Ziele zur Build-Zeit fest. Das Image übernimmt denselben `API_URL` als Runtime-Standard für den serverseitigen Session-Check. Eine bereits extern gesetzte Runtime-Variable muss dazu passen. Bei einem API-Zielwechsel das Image neu bauen und Build- und Runtime-Origin gemeinsam ändern; ein Runtime-Override allein ändert die Rewrites nicht. Die API benötigt weiterhin den öffentlichen Web-Ursprung für Better Auth und die erlaubten Origins. Das Web selbst enthält keine Auth-Secrets.

Ein Build oder ein isolierter Container-Smoke-Test belegt keine Anmeldung gegen die echte API. Login, Logout und erlaubte Origins benötigen eine eigene Prüfung im vorgesehenen Zielnetz. Die neue Oberfläche unter `apps/web` enthält die Fachseiten; `apps/legacy` bleibt getrennte Referenz und ist nicht das produktive Web-Image.
