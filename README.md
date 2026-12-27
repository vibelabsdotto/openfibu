<p align="center">
  <a href="https://openfibu.io">
    <img src="./.github/readme/logo.svg" width="80" height="80" alt="OpenFibu-Logo: eine Palme wächst aus einem Beleg" />
  </a>
</p>

<h1 align="center">OpenFibu</h1>

<p align="center">Die Open-Source-Buchhaltung, in der dein Agent mitarbeitet.</p>

<p align="center">
  <a href="#installieren"><strong>Installieren</strong></a> ·
  <a href="https://openfibu.io">Website</a> ·
  <a href="https://openfibu.io/docs">Handbuch</a> ·
  <a href="./apps/cli/README.md">CLI</a> ·
  <a href="https://github.com/vibelabsdotto/openfibu/discussions">Diskussionen</a>
</p>

<p align="center">
  <a href="https://openfibu.io">
    <img src="./.github/readme/hero.webp" width="100%" alt="OpenFibu im Browser mit den Bankumsätzen einer Beispielfirma, daneben der Finanzverlauf auf dem Handy" />
  </a>
</p>

OpenFibu ist eine Buchhaltung für Selbstständige und kleine Unternehmen in Deutschland, die auf deinem eigenen Rechner oder Server läuft. Dein Agent sammelt Belege, ordnet Umsätze zu und bereitet Buchungen vor. Was verbindlich wird, entscheidest du.

Er arbeitet über MCP, die CLI oder die API. Es geht also mit ChatGPT, Claude, Claude Code, Codex und jedem anderen Agent, der MCP spricht oder Befehle ausführen kann. Ohne Agent bedienst du alles im Browser.

<sub>**English:** OpenFibu is self-hosted, open-source bookkeeping for freelancers and small companies in Germany, built for people and their agents. The app and docs are in German.</sub>

## Was du bekommst

- **Rechnungen und Angebote.** PDF, ZUGFeRD und XRechnung, dazu Zahlungen, Korrekturen und Mahnungen.
- **Belege.** Original hochladen, unverändert archivieren, mit Umsatz und Buchung verknüpfen.
- **Ein Abruf für alle Konten.** Direkt bei deiner Bank über FinTS oder Vivid, sonst als Kontoauszug. Doppelte Umsätze erkennt OpenFibu.
- **Richtige Buchführung.** Journal nach SKR04, Anlagen mit Abschreibung, Monatssperre. Korrigiert wird per Storno, nicht durch Überschreiben.
- **Steuern.** EÜR, Umsatzsteuer-Voranmeldung und Zusammenfassende Meldung. Die Voranmeldung gibt es für Sachsen auch als Datei zum Import in ELSTER.
- **Jahresabschluss.** Schritt für Schritt nach deiner Rechtsform, mit Bilanz und GuV oder EÜR, Unterlagen als PDF und der Datei für die E-Bilanz.
- **MCP-Server.** Eingebaut unter `/mcp`. Lesen, Entwürfe und Verbindliches sind getrennte Werkzeuge, damit dein Agent vor dem Festschreiben fragt.
- **Agent-CLI.** Jeder Befehl kann JSON ausgeben. Tokens lassen sich auf Lesen beschränken und laufen ab.
- **Offen.** MIT-Lizenz, deine Daten liegen bei dir, und der Z3-Export gibt sie komplett wieder heraus.

<table>
  <tr>
    <td width="50%"><img src="./.github/readme/verlauf.webp" alt="Übersicht mit Erträgen und Aufwendungen, Umsatzsteuer und nächsten Terminen" /><br /><sub>Übersicht mit Verlauf und Terminen</sub></td>
    <td width="50%"><img src="./.github/readme/rechnungen.webp" alt="Liste der Ausgangsrechnungen mit offenen und bezahlten Beträgen" /><br /><sub>Rechnungen, offen und bezahlt</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="./.github/readme/buchhaltung.webp" alt="Journal mit Buchungen und Konten" /><br /><sub>Journal nach SKR04</sub></td>
    <td width="50%"><img src="./.github/readme/steuern.webp" alt="Umsatzsteuer-Voranmeldung mit Kennzahlen" /><br /><sub>Umsatzsteuer-Voranmeldung</sub></td>
  </tr>
</table>

<sub>Alle Bilder zeigen eine erfundene Beispielfirma.</sub>

## Installieren

Auf einem Linux-Server oder Mac:

```sh
curl -fsSL https://openfibu.io/install.sh | sh
```

Das Skript fragt nach deiner E-Mail-Adresse und deinem Namen und zeigt einen Link. Öffne ihn, lege dein Passwort fest und richte dein Unternehmen ein. OpenFibu läuft auf <http://localhost:3080> und ist nur auf deinem Rechner erreichbar. Für Windows sind es [fünf kurze Befehle](docs/SELF-HOSTING.md#starten).

Neue Versionen installierst du mit einem Klick unter Einstellungen, Updates. Vorher wird die Datenbank gesichert, und wenn die neue Version nicht startet, kommt die alte zurück.

Eigene Domain, E-Mail, Sichern und Selbstbauen stehen in [docs/SELF-HOSTING.md](docs/SELF-HOSTING.md). Wer Datenbank und Proxy schon selbst betreibt, findet die Einzelteile in [deploy/README.md](deploy/README.md) und alle Werte in [apps/api/.env.example](apps/api/.env.example).

### Agent verbinden

**Über MCP:** Lege in OpenFibu unter Einstellungen → Benutzer und Zugriff einen API-Token an und trage ihn in deinem Agent ein, hier in Claude Code:

```sh
claude mcp add --transport http openfibu http://localhost:3080/mcp --header "Authorization: Bearer <dein-token>"
```

Mit eigener Domain verbindest du auch ChatGPT und Claude im Browser, ohne Token: [Agents über MCP verbinden](docs/MCP.md).

**Über die CLI:** Sie liegt in diesem Repository, braucht nur Node.js ab 22 und meldet sich mit einem API-Token an:

```sh
git clone https://github.com/vibelabsdotto/openfibu.git openfibu-cli
cd openfibu-cli
node apps/cli/bin/openfibu.js auth login --instance http://localhost:3080 --token <dein-token>
node apps/cli/bin/openfibu.js commands --json
```

Der letzte Befehl listet alles auf, was dein Agent tun kann. Die Kurzfassung für Agents steht in [apps/cli/llms.txt](apps/cli/llms.txt).

## Bankkonto anbinden

OpenFibu spricht direkt mit deiner Bank, ohne Server dazwischen: über FinTS mit den meisten deutschen Banken und über einen API-Schlüssel mit Vivid. Ob FinTS freigeschaltet ist, hängt von der Bank ab.

1. **Nur für FinTS, Produkt registrieren:** Registriere deine Installation bei der [FinTS-Leitstelle](https://www.fints.org/de/hersteller/produktregistrierung) und trage die Nummer als `FINTS_PRODUCT_ID` in `.env` ein.
2. **Eine API-Instanz betreiben:** Mit der Installation oben ist das so. Laufende Bankdialoge liegen im Arbeitsspeicher.
3. **Bank verbinden:** unter Einstellungen → Bankzugänge. PIN nur eingeben, wenn die angezeigte Bankadresse stimmt.
4. **Umsätze abrufen:** ein Klick für alle Konten. Verlangt die Bank eine Freigabe, bestätigst du sie in der Banking-App. Neue Umsätze werden übernommen, unklare zeigt OpenFibu zur Prüfung.

OpenFibu überweist nichts und schreibt nichts automatisch fest. TANs werden nie gespeichert, Zugangsdaten nur verschlüsselt. Details: [docs/BANKING-FINTS.md](docs/BANKING-FINTS.md).

## „Moment, was verkauft ihr mir hier?“

Nichts. Wir haben OpenFibu für unsere eigene Firma gebaut, weil wir die Buchhaltung an einen Agent abgeben wollten, ohne die Kontrolle zu verlieren. Es gibt keine gehostete Version und kein Abo.

Gefällt dir die Richtung nicht mehr, hast du mit dem Quellcode alles, um deine eigene Version zu bauen.

## Was es nicht kann

OpenFibu ersetzt keine Steuerberatung, und von allein reicht es nichts ein. Eine DATEV-Schnittstelle und Lohnabrechnung gibt es nicht. Die ganze Liste steht unter [Bewusste Grenzen](docs/USAGE.md#bewusste-grenzen).

## Doku

- [Handbuch](https://openfibu.io/docs): alles für den Alltag
- [Selbst hosten](docs/SELF-HOSTING.md)
- [Verwenden und betreiben](docs/USAGE.md)
- [Bankabruf über FinTS](docs/BANKING-FINTS.md)
- [Agents über MCP verbinden](docs/MCP.md)
- [CLI für Agents](apps/cli/README.md)
- [Begriffe](docs/GLOSSARY.md)

Die ganze Liste steht in [docs/README.md](docs/README.md).

## Am Code arbeiten

| Ordner | Inhalt |
| --- | --- |
| `apps/web` | Web-App (TanStack Start, React, Tailwind CSS) |
| `apps/api` | API (NestJS, PostgreSQL, Drizzle, Better Auth) |
| `apps/cli` | CLI `openfibu` ohne Abhängigkeiten |
| `apps/website` | Website und Blog (Astro) |
| `apps/docs` | Handbuch auf openfibu.io/docs (Blume), Texte in `docs/user` |

### Lokal starten

Für die Arbeit am Code. Du brauchst Node.js ab 22 und Docker.

```sh
npm ci
docker compose -f compose.local.yaml up -d --wait postgres
mkdir -p .accounting data/uploads
cat > .accounting/dev.env <<EOF
NODE_ENV=development
HOST=localhost
PORT=3120
DATABASE_URL=postgres://postgres@localhost:55436/vibeaccounting_dev
DOCUMENT_STORAGE=local
UPLOAD_DIR=$PWD/data/uploads
BETTER_AUTH_SECRET=$(openssl rand -hex 32)
BETTER_AUTH_URL=http://localhost:3020
CORS_ORIGIN=http://localhost:3020
API_URL=http://localhost:3120
NEXT_PUBLIC_API_URL=http://localhost:3020
NEXT_PUBLIC_WEB_URL=http://localhost:3020
EOF
chmod 600 .accounting/dev.env
```

Danach in zwei Terminals:

```sh
set -a; . ./.accounting/dev.env; set +a; npm run dev:api
```

```sh
set -a; . ./.accounting/dev.env; set +a; npm run dev:web
```

Die API legt beim ersten Start Tabellen und Kontenplan an. Den ersten Benutzer richtest du über den [Operator-Befehl](apps/api/src/auth/OPERATOR.md) ein. Die App läuft auf `http://localhost:3020`.

Wer schon ein Datenbank-Volume mit anderem Benutzer hat, setzt `VA_LOCAL_POSTGRES_USER` in der lokalen `.env`.

### Prüfen

```sh
npm run typecheck
npm run lint
env -u DATABASE_URL -u ACCOUNTING_INSTANCE NODE_ENV=test DOCUMENT_STORAGE=local \
  VA_ISO_DB=postgres://postgres@127.0.0.1:55436/vibeaccounting_dev npm test
npm run build
node --test deploy/*.test.mjs deploy/selfhost/*.test.mjs
```

Die Datenbanktests schreiben nur in eigene, zufällig benannte Schemas der lokalen Entwicklungsdatenbank.

Die Tests für Bankdateien brauchen `xmllint`. Unter Debian und Ubuntu steckt es im Paket `libxml2-utils`.

Einige technische Namen (`vibeaccounting_*`, `va_`) stammen aus einem früheren Projektnamen und bleiben für bestehende Installationen gleich.

## Mitmachen

Kleine, klar umrissene Korrekturen haben die besten Chancen. Größere Änderungen besprechen wir vorher.

- Lies [CONTRIBUTING.md](CONTRIBUTING.md), bevor du einen Fehler meldest oder einen Pull Request öffnest.
- Ideen gehören in die [Diskussionen](https://github.com/vibelabsdotto/openfibu/discussions/categories/ideas).
- Sicherheitslücken bitte nur privat melden, siehe [SECURITY.md](SECURITY.md).

## Lizenz

Der Quellcode steht unter der [MIT-Lizenz](LICENSE). Fremde Bestandteile und Ausnahmen stehen in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Name und Logo „OpenFibu“ gehören nicht dazu. Wenn du eine eigene Version veröffentlichst, nimm bitte einen eigenen Namen und ein eigenes Logo.
