# Mitmachen

Danke, dass du OpenFibu verbessern willst.

## Vor dem ersten Code

1. Fehler als [Issue](https://github.com/vibelabsdotto/openfibu/issues/new/choose) melden. Ideen und größere Änderungen zuerst in den [Diskussionen](https://github.com/vibelabsdotto/openfibu/discussions/categories/ideas) beschreiben.
2. [AGENTS.md](AGENTS.md) lesen. Die Regeln gelten für Menschen und Agents gleich.
3. Fachbegriffe stehen in [docs/GLOSSARY.md](docs/GLOSSARY.md), API und Datenmodell in [docs/CONTRACT.md](docs/CONTRACT.md).

## Einrichten

Der lokale Start steht in der [README](README.md#lokal-starten).

## Pull Request

- Eigener Branch, ein Thema je Pull Request.
- `npm run typecheck`, `npm run lint`, `npm test` und `npm run build` laufen durch. Für die Website zusätzlich `npm run build --workspace apps/website`.
- Die CI prüft dasselbe noch einmal. Gemergt wird erst, wenn alle Checks grün sind.
- Neues Verhalten hat einen Test. Übersprungene Tests im Pull Request nennen.
- Steuerliche Änderungen nennen ihre Quelle (Gesetz, BMF-Schreiben, DATEV-Dokument) mit Stand.
- Bereits veröffentlichte Migrationen nie ändern, immer eine neue anlegen.
- Nur erfundene Testdaten. Keine echten Namen, IBANs, Belege oder Zugangsdaten.
- Keinen Code aus Projekten übernehmen, deren Lizenz nicht zur MIT-Lizenz passt, zum Beispiel GPL oder AGPL.

Mit einem Beitrag stellst du ihn unter die [MIT-Lizenz](LICENSE) dieses Projekts.
