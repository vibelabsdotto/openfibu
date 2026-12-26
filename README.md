# OpenFibu

Buchhaltung für Selbstständige und kleine Unternehmen in Deutschland. Im Browser für Menschen, per CLI und API für Agents. Zum Selbsthosten, unter MIT-Lizenz.

Website: [openfibu.io](https://openfibu.io)

## Schnellstart

Du brauchst [Docker](https://docs.docker.com/get-started/get-docker/) und [Git](https://git-scm.com/downloads). Die Befehle sind auf Linux, macOS und Windows gleich.

```sh
git clone https://github.com/vibelabsdotto/openfibu.git
cd openfibu
docker compose -f deploy/selfhost/setup.yaml run --rm setup
docker compose up -d --build --wait
docker compose run --rm invite
```

Der letzte Befehl zeigt einen Link. Öffne ihn, lege dein Passwort fest und richte dein Unternehmen ein. OpenFibu läuft auf <http://localhost:3080>, nur auf deinem Rechner erreichbar.

Eigene Domain, E-Mail, Bankabruf, Aktualisieren und Sichern: [docs/SELF-HOSTING.md](docs/SELF-HOSTING.md).

> OpenFibu ersetzt keine Steuerberatung. Es führt durch den Jahresabschluss, aber nicht für jeden Fall, und von allein reicht es nichts ein. Was geht und was nicht, steht in [docs/USAGE.md](docs/USAGE.md#bewusste-grenzen).

## Was es kann

- **Rechnungen und Angebote:** Entwurf, PDF, ZUGFeRD und XRechnung, Zahlungen, Korrekturen, Mahnungen
- **Belege:** Original hochladen, unverändert archivieren, mit Buchungen verknüpfen
- **Bankumsätze:** ein Abruf für alle Konten (FinTS und Vivid) oder Kontoauszug als Datei, Erkennung von Duplikaten
- **Buchhaltung:** Journal nach SKR04, Anlagen mit Abschreibung, Monatssperre, Storno statt Überschreiben
- **Jahresabschluss:** Schritt für Schritt nach deiner Rechtsform mit Bilanz und GuV oder EÜR, Unterlagen als PDF, Ausfüllhilfen für die Steuererklärungen, Datei für die E-Bilanz
- **Auswertungen:** EÜR, UStVA-Vorschau mit ELSTER-XML zum Import, Zusammenfassende Meldung, Z3-Export
- **Agents:** jede Funktion auch als CLI-Befehl mit JSON-Ausgabe und eingeschränkten API-Tokens

## Aufbau

| Ordner | Inhalt |
| --- | --- |
| `apps/web` | Web-App (TanStack Start, React, Tailwind CSS) |
| `apps/api` | API (NestJS, PostgreSQL, Drizzle, Better Auth) |
| `apps/cli` | CLI `openfibu` ohne Abhängigkeiten |
| `apps/website` | Website und Blog (TanStack Start) |

## Lokal starten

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

## Selbst hosten

Der einfache Weg ist der [Schnellstart](#schnellstart), Einzelheiten stehen in [docs/SELF-HOSTING.md](docs/SELF-HOSTING.md). Wer Datenbank und Proxy schon selbst betreibt, findet die Einzelteile in [deploy/README.md](deploy/README.md) und alle Werte in [apps/api/.env.example](apps/api/.env.example).

Einige technische Namen (`vibeaccounting_*`, `va_`) stammen aus einem früheren Projektnamen und bleiben für bestehende Installationen gleich.

## Bankkonto anbinden

OpenFibu spricht direkt mit deiner Bank, ohne Server dazwischen: über FinTS mit den meisten deutschen Banken und über einen API-Schlüssel mit Vivid. Ob FinTS freigeschaltet ist, hängt von der Bank ab.

1. **Nur für FinTS, Produkt registrieren:** Registriere deine Installation bei der [FinTS-Leitstelle](https://www.fints.org/de/hersteller/produktregistrierung) und trage die Nummer als `FINTS_PRODUCT_ID` in `.env` ein.
2. **Eine API-Instanz betreiben:** Im Schnellstart ist das so. Laufende Bankdialoge liegen im Arbeitsspeicher.
3. **Bank verbinden:** unter Einstellungen → Bankzugänge. PIN nur eingeben, wenn die angezeigte Bankadresse stimmt.
4. **Umsätze abrufen:** ein Klick für alle Konten. Verlangt die Bank eine Freigabe, bestätigst du sie in der Banking-App. Neue Umsätze werden übernommen, unklare zeigt OpenFibu zur Prüfung.

OpenFibu überweist nichts und schreibt nichts automatisch fest. TANs werden nie gespeichert, Zugangsdaten nur verschlüsselt. Details: [docs/BANKING-FINTS.md](docs/BANKING-FINTS.md).

## Prüfen

```sh
npm run typecheck
npm run lint
env -u DATABASE_URL -u ACCOUNTING_INSTANCE NODE_ENV=test DOCUMENT_STORAGE=local \
  VA_ISO_DB=postgres://postgres@127.0.0.1:55436/vibeaccounting_dev npm test
npm run build
node --test deploy/*.test.mjs deploy/selfhost/*.test.mjs
```

Die Datenbanktests schreiben nur in eigene, zufällig benannte Schemas der lokalen Entwicklungsdatenbank.

## Mitmachen

[CONTRIBUTING.md](CONTRIBUTING.md) erklärt den Ablauf, [SECURITY.md](SECURITY.md) die Meldung von Sicherheitslücken.

## Lizenz

[MIT](LICENSE). Ausnahmen und fremde Bestandteile stehen in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
