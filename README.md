# OpenFibu

Buchhaltung für Selbstständige und kleine Unternehmen in Deutschland. Im Browser für Menschen, per CLI und API für Agents. Zum Selbsthosten, unter MIT-Lizenz.

Website: [openfibu.io](https://openfibu.io)

> OpenFibu ersetzt keine Steuerberatung. Es übermittelt nichts an ELSTER und erstellt keinen fertigen Jahresabschluss. Was geht und was nicht, steht in [docs/USAGE.md](docs/USAGE.md#bewusste-grenzen).

## Was es kann

- **Rechnungen und Angebote:** Entwurf, PDF, ZUGFeRD und XRechnung, Zahlungen, Korrekturen, Mahnungen
- **Belege:** Original hochladen, unverändert archivieren, mit Buchungen verknüpfen
- **Bankumsätze:** Abruf per FinTS oder Import, Vorschau vor der Übernahme, Erkennung von Duplikaten
- **Buchhaltung:** Journal nach SKR04, Anlagen mit Abschreibung, Monatssperre, Storno statt Überschreiben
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

Du brauchst Node.js ab 22 und Docker.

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

Die API läuft mit [Docker Compose](deploy/README.md): Ein kurzer Job aktualisiert die Datenbank, erst danach startet die API. Das Web-Image baut `apps/web/Dockerfile`, mit dem Repository-Root als Build-Kontext. Einrichtung und Betrieb stehen in [docs/USAGE.md](docs/USAGE.md), alle Werte in [apps/api/.env.example](apps/api/.env.example).

Einige technische Namen (`vibeaccounting_*`, `va_`) stammen aus einem früheren Projektnamen und bleiben für bestehende Installationen gleich.

## Bankkonto anbinden

OpenFibu spricht über FinTS direkt mit deiner Bank, ohne Server dazwischen. Ob FinTS und PIN/TAN freigeschaltet sind, hängt von der Bank ab.

1. **Produkt registrieren:** Registriere deine Installation bei der [FinTS-Leitstelle](https://www.fints.org/de/hersteller/produktregistrierung) und trage die Nummer als `FINTS_PRODUCT_ID` in der API ein.
2. **Eine API-Instanz betreiben:** `FINTS_API_REPLICAS=1`. Laufende Bankdialoge liegen im Arbeitsspeicher.
3. **Bank verbinden:** unter Einstellungen → Bankverbindungen. PIN nur eingeben, wenn die angezeigte Bankadresse stimmt.
4. **Umsätze abrufen:** Konten und Zeitraum wählen, in der Bank freigeben, Vorschau prüfen, übernehmen.

OpenFibu überweist nichts und schreibt nichts automatisch fest. TANs werden nie gespeichert, die PIN nur auf ausdrücklichen Wunsch und verschlüsselt. Details: [docs/BANKING-FINTS.md](docs/BANKING-FINTS.md).

## Prüfen

```sh
npm run typecheck
npm run lint
env -u DATABASE_URL -u ACCOUNTING_INSTANCE NODE_ENV=test DOCUMENT_STORAGE=local \
  VA_ISO_DB=postgres://postgres@127.0.0.1:55436/vibeaccounting_dev npm test
npm run build
```

Die Datenbanktests schreiben nur in eigene, zufällig benannte Schemas der lokalen Entwicklungsdatenbank.

## Mitmachen

[CONTRIBUTING.md](CONTRIBUTING.md) erklärt den Ablauf, [SECURITY.md](SECURITY.md) die Meldung von Sicherheitslücken.

## Lizenz

[MIT](LICENSE). Ausnahmen und fremde Bestandteile stehen in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
