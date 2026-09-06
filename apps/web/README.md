# VibeAccounting Web

Next.js App Router mit deutscher Buchhaltungsoberfläche. Die API bleibt Autorität für Mandant, Rolle, Periodensperren, Beträge, Originalnachweise und unveränderliche Zustände.

## Arbeitsabläufe

- `/closings` erstellt echte unveränderliche Abschlussvorbereitungen. Acht dokumentierte Entscheidungen benötigen vorhandene Beleg-UUIDs und Notizen. Vier Betragsentscheidungen nehmen EUR mit bis zu vier Nachkommastellen entgegen und senden sichere SCALE=4-Integer. Fehlende Entscheidungen bleiben Sperrgründe. Folgeversionen verweisen auf den unmittelbaren Vorgänger. Die Eigentümerentscheidung benötigt ein Original, Referenz und Notiz. Originaldownloads lesen die eingefrorenen Paketbytes.
- Rechnungsdetails trennen Original-PDF/XML, Korrekturrechnung, historische Zahlungseingänge, offene Rückzahlungsverbindlichkeit und tatsächliche Rückzahlungen. Die alte unbelegte Status-Stornierung wird bei bezahlten oder teilbezahlten Rechnungen nicht angeboten. Korrektur und Rückzahlung sind getrennte ausdrückliche Formulare. Kein Banktransfer wird ausgelöst. Wiederholungsschlüssel bleiben nach unsicherem Ausgang erhalten; erneutes Lesen und Abgleich sind vor Wiederholung erforderlich.
- Anlagendetails buchen einen tatsächlichen Abgangstag mit Originalbeleg und Restbuchwertkonto. Verschrottung und belegter Rechnungsverkauf verwenden ausschließlich den datierten DTO. Kein freier Erlösbetrag, kein bloßes Abgangsjahr und keine zweite Verkaufs-/Steuerbuchung. Originalplan, anteilige AfA, Restbuchwertausbuchung und Journal-IDs bleiben sichtbar.
- Eigentümerkontrollen stammen aus der tatsächlich gelesenen Sessionrolle. Fehlende oder unbekannte Rollen erhalten keine neuen Eigentümeraktionen. UI-Kontrollen ersetzen keine API-Autorisierung.
- Belege zeigen AV/Quarantäne getrennt von XML-Validierung. Die Beleg-UUID wird für Entscheidungs-, Rückzahlungs- und Abgangsnachweise benötigt. Quarantäne ist kein manueller Freigabeschalter. Originale sind nicht über die UI löschbar.

Verbindliche Erzeugerverträge liegen in `apps/api/src/closings/contract.md`, `invoices/refund-contract.md`, `assets/disposal-contract.md` und `common/audit-restore-contract.md`. Keine Abschlussbuchungen, HGB-/Steuerfreigabe, amtliche Taxonomie oder elektronische Übermittlung werden hier behauptet. Tatsächliche Steuerübermittlung ist ausgeschlossen; externe DATEV-Abnahme bleibt offen. Wiederherstellung ist ein administrativer Ablauf in einer separaten leeren Umgebung, kein Web-Upload.

## Same-origin-Proxy und Docker

Build-Kontext ist der Repository-Root. Das Dockerfile kopiert die Manifeste aller gegenwärtigen Workspaces, API, CLI und Web, vor `npm ci` und auch in die Build-Stufe. Root-Lockfile und `.dockerignore` werden zentral verwaltet. Neue Workspaces müssen in beiden Docker-Stufen ergänzt werden. Das Image startet als unprivilegierter Benutzer mit `node apps/web/server.js` auf Port 3000. Der Bildbau und ein echter Container-Smoke-Test gehören zum zentralen Release-Gate.

Beispiel mit Platzhalter-Origins, keine produktive Konfiguration:

```sh
docker build -f apps/web/Dockerfile \
  --build-arg API_URL=http://api-service:3100 \
  --build-arg NEXT_PUBLIC_WEB_URL=https://accounting.example.test \
  -t vibeaccounting-web .
docker run --rm -p 3000:3000 \
  -e API_URL=http://api-service:3100 \
  vibeaccounting-web
```

`api-service` muss im tatsächlichen Containernetz erreichbar sein. Das Beispiel richtet dieses Netz nicht ein. Keine Zugangsdaten in API_URL, Image oder öffentliche Build-Args schreiben.

Wichtig: `next.config.ts` legt `/api/auth/*` und `/v1/*` als Rewrites zur **Build-Zeit** fest. Eine Änderung von API_URL nur zur **Runtime** ändert diese Rewrites nicht. SSR liest API_URL zur Laufzeit. Deshalb bei einem Zielwechsel das Image **neu bauen** und denselben API-Ursprung zur Runtime setzen. Unterschiedliche Ziele würden Browser- und SSR-Anfragen auf verschiedene APIs leiten. Nicht den Web-Proxy als API_URL verwenden, sonst entsteht eine Schleife. Docker verlangt einen expliziten HTTP(S)-API-Ursprung ohne Pfad. Lokale Builds außerhalb von Docker haben weiterhin den Entwicklungs-Fallback `http://localhost:3120`.

Browseranfragen bleiben relativ zum Web-Ursprung. `NEXT_PUBLIC_API_URL` ist nur ein historischer Fallback, nicht erforderlich bei gesetztem serverseitigen API_URL. Better Auth benötigt auf der API den externen **Web-Ursprung** als BETTER_AUTH_URL sowie denselben erlaubten CORS-/Origin-Ursprung. Cookies bleiben host-only. SSR leitet den Session-Cookie an die interne API weiter. API-URL, Cookie-Flags, Login, Logout und Origin-Abweisung müssen im tatsächlichen Zielnetz geprüft werden. Ein erfolgreicher Next-Build beweist diese Laufzeitverbindung nicht.

## Prüfungen

```sh
npm test --workspace=@vibe-accounting/web
npm run test:rtl --workspace=@vibe-accounting/web
npm run typecheck --workspace=@vibe-accounting/web
npm run lint --workspace=@vibe-accounting/web
npm run build --workspace=@vibe-accounting/web
```

`npm test` führt beide Pflicht-Gates aus, zuerst `test:contracts`, dann `test:rtl`. Ein fehlendes RTL-Laufzeitsystem lässt damit auch das normale Workspace-/Root-Testgate fehlschlagen. `test:contracts` enthält Node-Komponenten-/Ereignis- und Serverseiten-Vertragstests. Deren kleiner Harness ersetzt React-Scheduling und HTTP. Sie sind keine DOM-/Browser- oder PostgreSQL-Evidenz.

`test:rtl` rendert reale React-Komponenten mit React Testing Library und jsdom und betätigt beschriftete Formulare, Schaltflächen und Downloads. HTTP bleibt eine kontrollierte Testgrenze. Benötigt zentral installierte Entwicklungsabhängigkeiten `@testing-library/react`, `@testing-library/user-event` und `jsdom`. Fehlende Abhängigkeiten führen zu einem echten Testfehler, nicht zu einem Skip. Solange dieses Gate nicht ausgeführt wurde, ist RTL nicht als bestanden zu zählen. Der zentrale Parent besitzt Installation, Lockfile und echte gemeinsame Browser/API-E2E.

`AUDIT.md` dokumentiert die tatsächlich ausgeführten Gates und verbleibenden Grenzen. Mockantworten, Downloadfixtures, Tests und Build sind keine Rechtsfreigabe oder Behauptung produktiver Originalintegrität.
