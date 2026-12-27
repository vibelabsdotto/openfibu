# AGENTS.md — OpenFibu Monorepo

## Verbindliche Quellen

1. `docs/GLOSSARY.md` — Verbindliche Fachbegriffe und Abgrenzungen von Buchung, Banktransaktion, Beleg und Bankimport-Nachweis. **Vor Änderungen an diesen Abläufen lesen.** Technische Tabellenbezeichnungen ersetzen keine fachliche Definition.
2. `docs/CONTRACT.md` — API-Endpunkte, DB-Schema, CLI-Spec. **Nicht abweichen.**
3. `AGENTS.local.md`, falls vorhanden — Betriebsregeln der eigenen Installation (gitignored). Sie gelten zusätzlich.

## Namen und Kompatibilität

- Produktname: **OpenFibu**.
- CLI: `openfibu`, Token-Prefix `va_`, Env `ACCOUNTING_INSTANCE`, Config `~/.config/openfibu/`, lokal `./.accounting/`.
- Kompatibilität: Solange `~/.config/openfibu/` nicht existiert, verwendet die CLI einen vorhandenen Ordner `~/.config/vibe-accounting/` weiter, ohne Tokens zu kopieren. Datenbank-/Container-/Volume-Namen, Cookie-Namen, Wiederholungsschlüssel und Exportformat-IDs behalten ihre bisherige Bedeutung. Historische Originale, Migrationen und Prüfberichte werden nicht umgebrandet.
- Geld: Minor-Units INTEGER, SCALE=4 (1 Unit = 0,0001 EUR), ROUND_HALF_UP. API nimmt Euro-Dezimale entgegen, speichert BIGINT.

## Produktziel und erweiterbare Buchhaltung

- **Produktziel ist eine agent-native Alternative zu sevdesk.** Der erste Anwendungsfall begrenzt weder Rechtsformen noch Mandanten oder Geschäftsfälle. Der Lieferumfang in `docs/CONTRACT.md` ist eine Ausbaustufe.
- **Bestehende Abläufe erweitern, keine parallelen Sonderwege bauen.** Vor einer Erweiterung den vorhandenen End-to-End-Ablauf samt Schreibern, Lesern und Clients nachvollziehen. Zusätzliche Fälle über klar begrenzte Daten, Prüfungen und Regeln in diesen Ablauf integrieren. Gemeinsame Schritte wie Berechtigungen, Validierung, Persistenz, Statusübergänge, Idempotenz, Audit und externe Aufrufe bleiben an einer Stelle; weder einen vollständigen Ablauf kopieren noch einen zweiten Service, Endpunkt oder Statusmechanismus allein für einen Sonderfall einführen. Gemeinsame Logik bei Bedarf aus dem bestehenden Ablauf herauslösen, nicht zusätzlich daneben implementieren. Ein getrennter Ablauf benötigt eine tatsächlich andere fachliche Verantwortung und eine vorab im Issue begründete Ausnahme. Bei Zusammenführungen bestehende Historie und Wiederholungsschlüssel weiter lesen, konkurrierende Writer entfernen und Normalfall sowie Sonderfälle über denselben tatsächlichen Ausführungspfad prüfen.
- **Erweiterungen dürfen keine historischen Finanzdaten umschreiben.** Neue Fälle, Konten, Steuersätze, Formularjahre und Integrationen werden ergänzt. Bereits verwendete fachliche IDs behalten ihre Bedeutung; neue Bedeutung braucht eine neue nachvollziehbare Regelversion oder ID. Deaktivierte Fälle bleiben historisch lesbar und im zulässigen Korrekturweg referenzierbar.
- **Die Begriffe getrennt halten:** Buchungskonto/Kontenrahmen, freie organisatorische Kategorie, fachlicher Steuerfall, Steuersatz, Vorsteuerabzug, ertragsteuerlicher Betriebsausgabenabzug und buchungstechnische Rolle sind verschiedene Angaben. Rechnung, Leistung, Zahlung und Meldung sind verschiedene Ereignisse. Weder aus Steuerbetrag null noch allein aus Anbietername, Kontoname oder Zahlungswährung eine Steuerbehandlung ableiten.
- **Steuerprofile sind mandanten- und zeitbezogen.** Rechtsform, Gewinnermittlung EÜR/Bilanz, Regel-/Kleinunternehmerbesteuerung, Soll-/Istbesteuerung, Niederlassung und Meldepflichten nicht als globale Defaults fest verdrahten. Bestätigte Voraussetzungen und ihre Gültigkeit erhalten; eine neue Profileinstellung deutet alte Vorgänge nicht rückwirkend um.
- **Kleiner typisierter Fallkatalog statt frei programmierbarer Steuerengine.** Pro unterstütztem Fall Voraussetzungen, benötigte Belege/Tatsachen, zulässige Kontenwirkung, Steuerentstehung, Vorsteuerberechtigung, Korrekturweg und unterstützte Ausgaben definieren. UStVA-/ZM-/OSS-/DATEV-Zuordnungen sind getrennte, zeitbezogene Adapter, nicht die Identität des Geschäftsfalls. Zusätzliche Kombinationen erst nach fachlicher Abgrenzung freigeben.
- **Snapshots und Regelversionen ausdrücklich unterscheiden.** Historische Snapshots anhand ihres damaligen Schemas und ihrer damaligen Kanonisierung lesen und prüfen. Ein neues optionales Feld darf alte Originale/Hashes nicht ungültig machen. Keine Alt-Snapshots oder Hashes mit dem aktuellen Schema neu schreiben; keinen Integritätsfehler durch pauschales Ignorieren von Feldern kaschieren. Für erkennbare Altformate gezielte kompatible Leser vorsehen.
- **Fehler bleiben korrigierbar.** Technischer Schemafehler, fehlender Nachweis, Integritätsfehler und falsche fachliche Einordnung sind unterschiedliche Befunde. Technische Leserfehler nicht durch Geldbuchungen reparieren. Fachliche Korrekturen erhalten Ursprung, Grund, Akteur, tatsächlichen Erfassungszeitpunkt und maßgebendes Ereignis-/Steuerdatum; Korrekturen müssen selbst nachvollziehbar korrigierbar sein. Zusatzentscheidungen ersetzen keine nötige Konten-/Betrags-/Steuerbuchung. Kein verstecktes Journal-Update und keine universelle Einmal-Entscheidungssperre.
- **Alte Berichte erhalten, neue Berechnungen kennzeichnen.** Archivierte Abgabe-/Abschlussstände bleiben unverändert samt Quellen- und Regelbezug. Eine fachlich notwendige Neuberechnung oder Berichtigung bekommt einen unterscheidbaren Folgestand; ein behobener Rechenfehler darf weder still die alte Akte ersetzen noch dauerhaft als richtig konserviert werden. Bestehende Journal-, Audit-, Perioden- und Abgabeaktenmechanismen wiederverwenden, kein zweites allgemeines Event-System bauen.
- **Nicht unterstützt ist ein expliziter Zustand.** Einen Beleg/Entwurf erfassen zu können bedeutet nicht, ihn festschreiben, finalisieren, melden oder exportieren zu können. Den konkreten nicht unterstützten Schritt mit maschinenlesbarem Grund und Bearbeitungsweg sperren. Unbekannte Fälle nie als `payment`, steuerfrei, Nullsteuersatz oder nicht steuerbar aus der Prüfung entfernen. Bestehende echte Fremdsystembuchungen nicht ohne belegte Bedeutung umklassifizieren.
- **Agent-native bedeutet derselbe geprüfte Fachvertrag für API, CLI und Web.** Unterstützte Fälle, fehlende Voraussetzungen und geplante Buchungs-/Steuerwirkung strukturiert ausgeben. Vorschlag, schreibfreie Prüfung und ausdrückliche Schreibaktion trennen; Versionsprüfung, Wiederholungsschutz, Berechtigungen und exaktes Zurücklesen am Fachvorgang durchsetzen. Ein Agent darf keine neue Steuerregel erfinden oder aus einer Leseanfrage eine Festschreibung, Zahlung oder Steuerübermittlung ableiten.
- **Abdeckung pro Geschäftsfall belegen, nicht pro Enum zählen.** Erfassung, Originalnachweis, Kontierung, Festschreibung, Korrektur, Berechnung/Export und historische Rücklesung bilden die Abnahmegrenze. Ein Dropdown, PDF-Hinweis oder vorhandener Rechenzweig ist keine Ende-zu-Ende-Unterstützung. sevdesk-Parität nur für tatsächlich belegte Funktionen behaupten; native Funktion, Steuerberater-/DATEV-Export und noch nicht unterstützte Funktion getrennt ausweisen. Bestehende Prüfungen verwenden und reale Abläufe verifizieren.

Fachliche Grundlage der Historienregeln: [§ 146 Abs. 4 AO](https://www.gesetze-im-internet.de/ao_1977/__146.html), [§ 239 Abs. 3 HGB](https://www.gesetze-im-internet.de/hgb/__239.html) und GoBD Rz. 64, 93, 111. Die konkrete Versionierungsarchitektur ist unsere technische Entscheidung, keine gesetzlich vorgeschriebene Tabellenstruktur. Fallübersichten und Recherchestände gehören in Projektdokumente, nicht als ständig wachsender Detailkatalog in diese Datei.

## Arbeitsweise

- Teile: `apps/api` | `apps/web` | `apps/cli` | `apps/website` | `apps/docs`. Keine Imports zwischen Apps.
- `apps/website` (Marketing und Blog) ist eigenständig: Root-Gates decken es nicht ab. Typecheck, Lint, Test und Build jeweils mit `--workspace apps/website` ausführen. Blog-Regeln in `apps/website/content/blog/AGENTS.md`.
- Das Handbuch für Benutzer liegt in `docs/user/*.md` und erscheint auf openfibu.io/docs (`apps/docs`, vom Website-Build mitgebaut). Ändert sich ein beschriebener Ablauf, Befehl oder eine Beschriftung, die Seite im selben Pull Request anpassen. Neue Seiten im Inhaltsverzeichnis von `docs/user/README.md` eintragen, daraus entsteht die Seitenleiste.
- Commits scopen: `git add <pfad>`, niemals `git commit -a`.
- Typecheck, Tests und Build des geänderten Teils müssen grün sein.
- Keine Secrets committen. `.env*` ist gitignored; nur `.env.example` mit Platzhaltern.
- Kein Code, keine Texte und keine Daten aus Projekten mit unpassender Lizenz (GPL, AGPL oder ohne Lizenz) übernehmen.

## Datenbank-Regeln: dumme DB

- Die Datenbank bildet ausschließlich das Datenmodell ab: Tabellen, Spalten,
  Fremdschlüssel, einfache CHECKs (Enums/Wertebereiche), Indizes.
- Keine Geschäftsregeln in SQL: keine Trigger-/Funktions-Guards für
  Journal-Unveränderbarkeit, Evidence, Delete-Policy, Perioden oder Steuern;
  keine Hash-Pins in Migrationen. Durchsetzung liegt in der API (`apps/api`).
- Single Source of Truth für Tabellen ist `apps/api/src/database/schema.ts`
  (re-exportiert die Slices unter `apps/api/src/db/`); DDL-Wahrheit sind
  generierte Migrationen, kein Hand-SQL.
- Prozess: Schema in TS ändern → `npm run db:generate --workspace apps/api`
  (drizzle-kit, Diff gegen `drizzle/meta`) → generiertes SQL prüfen, nur für
  Seeds/nicht abbildbares DDL eine `--custom`-Migration dazu → committen →
  Deploy fährt `db-upgrade`. Runner ist ausschließlich Drizzles `migrate()`
  (Ledger `public.__drizzle_migrations`, History aus `drizzle/meta/_journal.json`).
  History append-only; angewendetes SQL nie umschreiben; Migrationen
  idempotent/konvergent halten (IF NOT EXISTS), nie fail-closed auf einen
  Dev-Stand pinnen.
- Ältere Migrationen enthalten noch Guard-Funktionen und Pins. Keine neuen Pins; Abbau nur über konvergente Replacement-Migrationen.
  `db:generate` erzeugt nur echte Schemadiffs. Die Ledger-Tabellen gehören nicht ins App-Schema und stehen in keinem Snapshot.
- Watch-Betrieb (`npm run dev:api`): Die API liest Migrationen immer aus dem
  Quellordner `apps/api/drizzle/` (nicht aus `dist/`); neue Dateien wirken
  beim nächsten Neustart ohne Handkopie. Jeder Neustart wendet offene
  Migrationen sofort an: eine Datei nach `db:generate` vor dem nächsten
  Neustart fertig prüfen, eine `--custom`-Datei im selben Befehl befüllen,
  der sie anlegt. Eine schon angewendete Datei nie nachträglich ändern (die
  Lineage-Prüfung vergleicht den Hash und verweigert dann den Start).

## Lokale Entwicklung

- Einrichtung und Start stehen in der [README](README.md#lokal-starten). Web **3020**, API **3120**, PostgreSQL 16 in Docker auf Loopback-Port **55436**.
- Einzige lokale Datenbank ist `vibeaccounting_dev` im Container `vibeaccounting-dev-postgres`. Keine zusätzlichen Datenbanken, Container oder nativen Cluster aufbauen. ESLint meldet `CREATE/DROP DATABASE` in `apps/api/{src,scripts}`.
- Vorhandene Entwicklungsdaten bleiben erhalten: kein `down -v`, kein Drop, Truncate oder Reset. Neue Testvorgänge ergänzen, den Bestand nicht ersetzen. Blockiert eine Migration am Bestand, den Blocker melden.
- Trust-Auth gilt nur für diese lokale Datenbank. Keine Ports ins LAN oder Internet öffnen.
- Vor dem Start laufende Prozesse, Ports und `/health` prüfen und vorhandene Dev-Server weiterverwenden.
- R2-, Mail- und Google-Zugangsdaten bleiben lokal leer. Mit leerem `SES_ACCESS_KEY_ID` verschickt die API keine E-Mails. Nie Secrets oder Tokens aus Produktion verwenden.
- In `development` gegen Loopback migriert und seedet die API beim Start selbst. Den ersten Besitzer über `apps/api/src/auth/OPERATOR.md` anlegen, nicht über SQL.
- `/sign-in` zeigt im Entwicklungsmodus den Block „Dev-Zugang“ mit einem Button je aktivem Benutzer. Die API registriert den Endpunkt nur bei `NODE_ENV=development`, `HOST=localhost`, Loopback-Auth-URL und Loopback-Datenbank (`apps/api/src/auth/dev-login.ts`); in Produktion existiert er nicht.
- Lokale CLI-Konfiguration: `.accounting/accounting.json` → `http://localhost:3020`. `ACCOUNTING_INSTANCE` kann sie übersteuern; bei Tests die lokale Instanz explizit angeben.

```sh
curl -fsS http://localhost:3120/health  # erwartet ok:true, db:true
curl -fsS -o /dev/null -w '%{http_code}\n' http://localhost:3020/sign-in # 200
node apps/cli/bin/openfibu.js --instance http://localhost:3020 --json contacts
```

### PostgreSQL-Integrationstests

Die Suiten verlangen `VA_ISO_DB=postgres://<benutzer>@127.0.0.1:55436/vibeaccounting_dev` (geprüft in `apps/api/src/database/testing/dev-database.ts`), ohne Fallback auf `DATABASE_URL`. Sie arbeiten in test-eigenen Schemas oder mit Rollback, legen keine Datenbanken an und ändern keine Rechte im Schema `public`. Der vollständige Aufruf steht in der [README](README.md#prüfen).

Root-Typecheck, Lint, Tests und Build laufen für `apps/api`, `apps/cli` und `apps/web`. Skips und fehlende Validatoren separat nennen; übersprungene Tests sind nicht bestanden. Neue Tests sind erwünscht, wo sie Verhalten deterministisch absichern.

## Checks und Verifikation

- ESLint je App (`eslint.config.mjs`, Altlasten in `eslint-suppressions.json`, nicht erweitern) erzwingt: keine Imports zwischen Apps, kein `CREATE/DROP DATABASE`, keine Kommentare mit workaround, hack, quick fix, temporary, for now (Ursache beheben statt kommentieren), kein ungenutztes `eslint-disable`. Neue Verstöße beheben, nicht unterdrücken.
- Änderungen an `main` laufen über Pull Requests. `.github/workflows/ci.yml` prüft dort Typecheck, Lint, Tests mit PostgreSQL, Build und Website. Gemergt wird per Squash oder Rebase, wenn alle Checks grün sind.
- Feature-Map unter `docs/feature-map.md` ist das Vokabular für Runtime-Verifikation; Nachweis vor "fertig".

## Stil

- TypeScript strict. ESLint flat config.
- Keine überflüssigen Abstraktionen; kleinster funktionierender Slice zuerst, dann härten.
- Tests sind Teil der Arbeit.
- Deutsch für User-facing Texte (Buchhaltung ist deutschsprachig), Code/IDs englisch.
