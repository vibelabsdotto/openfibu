# VibeAccounting CLI

Plain ESM, Node >=22, keine Runtime-Abhängigkeiten. Der Einstieg ist `bin/vibe-accounting.js`. Aus dem Repository:

```sh
node apps/cli/bin/vibe-accounting.js --help
```

## Instanz und Ausgabe

`--instance` und `--json` dürfen vor, zwischen oder nach Befehlen stehen. Die Reihenfolge der Instanzauflösung ist `--instance`, `ACCOUNTING_INSTANCE`, `./.accounting/accounting.json`, `~/.config/vibe-accounting/config.json`.

`auth login --instance <url> --token <token>` prüft `/health` und `/v1/stats`. Erst danach speichert es Token und Instanz. Ein Token hat exakt das Format `va_` plus 48 kleine Hex-Zeichen. HTTPS ist erforderlich, außer für `localhost`, `127.0.0.1` und `::1`.

Konfigurationsordner erhalten `0700`. Konfigurationsdateien und Downloads werden über eine exklusive temporäre Datei mit `0600` atomar ersetzt. Symlink-Ziele werden abgelehnt. Kaputte JSON-Konfiguration wird nicht still überschrieben. `auth logout` entfernt lokale und globale Schlüssel derselben Instanz, damit ein verdeckter globaler Schlüssel nicht wieder aktiv wird.

`--json` gibt bei API-Befehlen den API-Body unverändert aus. Das ersetzt die historischen CLI-Hüllen wie `{instance, contacts, total}`. Paging-Metadaten bleiben erhalten. Lokale Befehle, `setup`, `number-ranges ensure` und Datei-Downloads haben eigene Ergebnisobjekte.

Fehler sind mit `--json` ein einzelnes JSON-Objekt auf stderr, stdout bleibt leer und der Exit-Code ist 1:

```json
{"error":"unprocessable","detail":"...","status":422,"unknown_fields":["typo"],"valid_fields":["name"]}
```

Token-Strings werden in Fehlermeldungen redigiert. Ein erfolgreicher HTTP-Status mit ungültigem JSON ist kein Erfolg. Health verlangt sowohl `ok: true` als auch `db: true`.

Unbekannte Flags, unbekannte Befehle, fehlende Optionswerte, unerwartete Positionals und unzulässige wiederholte Optionen scheitern vor HTTP. Wiederholbar sind `--item` und bei Kontakten `--type`/`--role`. Boolesche Optionen wie `--commit` konsumieren kein nachfolgendes Dateiar­gument.

## Einrichtung und Stammdaten

```sh
vibe-accounting setup --display-name "Beispiel UG" --legal-name "Beispiel UG" \
  --street "Beispielstrasse 1" --zip 10115 --city Berlin \
  --bank-name "Geschäftskonto" --skr-account 1800 \
  --receipt-prefix B --invoice-prefix R --quote-prefix A
vibe-accounting number-ranges list --json
vibe-accounting number-ranges ensure --kind quote --year 2026 --prefix A
vibe-accounting number-ranges next --kind receipt --json
vibe-accounting asset-categories --json
```

Setup legt fehlende eigene Firma, Kategorien, Bankkonto und getrennte `receipt`-, `invoice`- und `quote`-Nummernkreise an. Es füllt keine fachlich unbekannten Pflichtangaben aus. Bei sequenzieller Wiederholung entstehen keine Duplikate. Es ist keine atomare, konkurrierende Einrichtungstransaktion. `ensure --year` berücksichtigt das Jahr; `next` ist ein GET-Peek und verbraucht selbst keine Nummer.

Firma und Person werden bei `contact add` und `contact update` verschachtelt gesendet. `--legal-name`, `--tax-id`, `--tax-number`, `--commercial-register`, `--managing-director`, `--iban`, `--bic` und `--logo-path` gehören zu `company_details`. `--first-name`, `--last-name`, `--birth-date` und `--position` gehören zu `person_details`.

Adress-Flags ersetzen die vollständige Adressliste durch genau eine Adresse. Für mehrere Adressen oder bewusstes Leeren dienen `--addresses '<JSON-Array>'`, `--types '<JSON-Array>'`, `--roles '<JSON-Array>'`. `[]` leert die jeweilige Liste. JSON-Listen dürfen nicht mit deren einzelnen Flags kombiniert werden.

Anlagekonten und rechtliche Eignung sind explizite Eingaben für `asset add`: `--movable-asset true|false`, `--fixed-asset-coa-id`, `--depreciation-coa-id`, optional `--independently-usable`, `--declining-rate`. `asset depreciate --id <id> --year <jahr>` ruft die periodische AfA-Buchung auf.

## Buchungen, Originale und Berichte

- `booking entry add --id <kopf> --amount <eur> ...` legt ein Split-Kind an. `booking post` schreibt fest, `booking reverse --reason` storniert. Die API prüft Konten, Ausgleich und Perioden.
- `periods`, `period lock --period YYYY-MM`, `period unlock --period YYYY-MM --reason <grund>` decken die Periodenrouten ab.
- `document add <datei> --date YYYY-MM-DD` lädt Originalbytes hoch. Ohne Datum verwendet die CLI das lokale heutige Datum. `document download --id <id> --out <datei>` verwendet `/:id/file`, nicht die Metadatenroute.
- `invoice update` und `quote update` unterstützen Positionen, Snapshots, Lieferdatum, Käuferreferenz und Status. EUR-Werte und Positionsmengen bleiben Dezimalstrings. Finalisierung, Zahlung, Versand und Original-PDF/XML sind eigene Befehle.
- `report` deckt SuSa, Kontenblatt, Bilanz, GuV, gesetzliche Rücklage, Kontennachweis und Anlagenverzeichnis ab. `report account-statement --format csv` verlangt `--out`. EÜR, Dashboard, offene Posten und UStVA-Vorschau bleiben separate Berichte.
- `export backup` und `export z3` speichern das vollständige JSON-Bundle samt Manifest und Teilen. Die CLI beweist damit keine Wiederherstellbarkeit. `export db` bleibt ausdrücklich deaktiviert, HTTP 410. DATEV benötigt beide Datumsgrenzen.

Das vollständige Methoden-/Pfadinventar steht in [ROUTES.md](ROUTES.md). Listen reichen `--page`, `--limit`, `--sort`, `--order`, `--search`, `--filters` weiter. Fehlende serverseitige Ausführung dieser Optionen bleibt eine API-Lücke, siehe [AUDIT.md](AUDIT.md). Die CLI erfindet keine Paging-Ergebnisse und lädt nicht implizit alle Seiten.

## Abschlussvorbereitung

```sh
vibe-accounting closecalc --year 2025 --json
vibe-accounting closings --year 2025 --page 1 --limit 25 --json
vibe-accounting closing add --year 2025 --reason "Vorbereitung zur Prüfung" --json
vibe-accounting closing show <paket-uuid> --json
vibe-accounting closing original <paket-uuid> --document-id <original-uuid> --out original.pdf
```

`closecalc`, auch `closing calculate`, liest die tatsächlichen API-Berichte für Eröffnungs-SuSa zum Vorjahresende, End-SuSa, Bilanz, GuV, Rücklage und Anlagenverzeichnis. Es gibt keinen separaten Preview-Endpunkt im Abschlussvertrag. Die CLI sammelt deshalb sechs GET-Antworten unverändert unter `reports`. Das Ergebnis ist ausdrücklich `atomic_snapshot: false`, `completed_hgb: false`, `submission_ready: false`. Es erzeugt kein Paket, keine Buchung und keine Freigabe. Wenn eine Abfrage scheitert, bleibt stdout leer. Für den unveränderlichen, transaktional erfassten Paketstand dient `closing add`.

`closing package` ist ein Alias für `closing add`; `closing list` für `closings`; `closing get` für `closing show`. Die Liste unterstützt nur `--year`, `--page` und `--limit`. Abruf und Erstellung geben das vollständige API-Objekt einschließlich Entscheidungen, Ereignissen, Hashes, Originalmanifest und Blockern aus.

Pakete brauchen `--year` als Kalenderjahr 1900 bis 9998 und `--reason`. Eine Folgeversion benötigt `--replaces-id <unmittelbare-vorgänger-uuid>`. `--decisions '<JSON-Array>'` enthält ausschließlich Objekte mit `kind`, `document_id`, `note` und optional `amount`. Unterstützt sind `fiscal_basis`, `opening`, `carryforward`, `result`, `reserve`, `notes`, `tax_reconciliation`, `reconciliations`. Doppelte Arten, unbekannte Felder oder unsichere Beträge werden vor HTTP abgelehnt. `amount` ist eine sichere ganzzahlige SCALE=4-Minor-Unit-Zahl, kein EUR-String. Ohne Entscheidungen wird explizit `[]` gesendet, fehlende Nachweise bleiben API-Blocker.

`closing event add <paket-uuid> --type approved_preparation|rejected --document-id <original-uuid> --reference <referenz> --note <notiz>` dokumentiert genau eine Eigentümerentscheidung. `approved_preparation` ist kein fertiger HGB-Abschluss, keine rechtliche Freigabe und keine Steuerübermittlung. `closing_blocked` bleibt Exit 1, mit `blocking_issues` auf JSON-stderr. Andere interne Fehlerfelder wie Dateipfade werden nicht kopiert. Veraltete Versionen und fehlende Nachweise werden nicht lokal übergangen.

`closing original` verlangt die Paket-ID, `--document-id` und `--out`. Es speichert die eingefrorenen Bytes erst nach Abgleich mit `X-Content-SHA256`. Fehlender/falscher Hash oder HTTP-Fehler lassen eine bestehende Zieldatei unverändert. Die CLI erzeugt das Original nicht neu. Lesen erfordert `read`; Paket- und Ereignisschreiben erfordern Eigentümerrolle und bei Tokens beide Scopes `write` und `admin`. Die CLI ergänzt keine Scopes und wechselt keine Identität.

## Korrektur und tatsächliche Rückzahlung

`invoice correction add <rechnungs-uuid> --issue-date YYYY-MM-DD --legal-ground agreed_repayment --reason <grund> --document-id <vereinbarungs-original-uuid> --vat-pending-account-id <konto-uuid>` erstellt eine belegte vollständige Korrektur. Das ausgewählte Konto ist nach Producer-Vertrag SKR04 1300. Die Korrektur zahlt kein Geld aus und löscht keine historische Zahlung. `invoice correction show|pdf|xml` liefert weiterhin die Korrekturoriginale, `invoice pdf|xml` die ursprüngliche Rechnung.

```sh
vibe-accounting invoice refunds <rechnungs-uuid> --json
vibe-accounting invoice refund add <rechnungs-uuid> \
  --source-payment-id <zahlungs-uuid> --kind consideration --correction-id <korrektur-uuid> \
  --amount 19,9900 --refunded-at 2026-09-02 --bank-account-id <bank-uuid> \
  --document-id <bankbeleg-uuid> --reference "Transaktion 0001" \
  --reason "Belegte Rückzahlung" --idempotency-key <neue-uuid> --json
```

`consideration` verlangt eine `--correction-id`. `overpayment` verbietet diese und korrigiert weder Erlös noch Umsatzsteuer. Optionales `--booking-id` ist die bereits importierte Bankzeile. `--source-payment-id` bleibt die historische Zahlung, nicht deren Bankbuchungs-ID. Beleg und Transaktionsreferenz sind Pflicht, ein Idempotenzschlüssel wird niemals automatisch ersetzt oder wiederholt. Die API kontrolliert Quellen, Mandant, Zeitfolge, Perioden, Originalbytes, Höchstbeträge und Wiederholungsschutz. `paid_sum` bleibt die historisch erhaltene Zahlung; `refunded_sum` und `credit_outstanding` sind eigene unverändert ausgegebene Werte.

Unterstützt sind EUR, deutsches 7%/19%-Geschäft mit eingefrorenem Soll-/Istverfahren und die dokumentierte vollständige Rückzahlungsvereinbarung. Teilzahlungen und Teilrückzahlungen sind möglich; Teilgutschriften, Aufrechnung, Forderungsausfall und andere rechtliche Gründe nicht. Kein frei wählbares Steuerdatum und keine automatische Rückzahlung über `invoice update --status cancelled`.

`invoice payment add` reicht jetzt auch `--bank-account-id` neben `--booking-id` und `--paid-at` weiter. Der Payment-DTO hat kein `document_id`. Zahlungsnachweise werden über `booking link-doc --id <buchungs-uuid> --document-id <original-uuid>` verknüpft, nicht durch ein erfundenes Zahlungsfeld. Angegebene Tage werden als wirkliche ISO-Kalendertage geprüft; positive EUR-Strings bleiben exakt erhalten, auch deutsches Format und vier Nachkommastellen. Die CLI wandelt keine Zahlung in Fließkommazahlen um.

## Datierten Anlagenabgang buchen

`asset dispose <anlagen-uuid> --disposed-at YYYY-MM-DD --kind scrapping --reason <grund> --document-id <original-uuid> --residual-coa-id <konto-uuid>` sendet die datierte belegte Abgangsaktion. Bei `--kind invoiced-sale` sind zusätzlich `--sale-invoice-id <uuid>` und `--sale-revenue-booking-id <uuid>` erforderlich. Bei Verschrottung sind beide verboten. Die Kontowahl bleibt explizit, SKR04 6895 für Verschrottung, bei Verkauf nach tatsächlichem Restbuchwert und Erlös 6895 oder 4855. Die API prüft die Klassifikation.

Die Aktion sendet weder Erlös noch Steuer noch Bankbetrag. Die bereits gebuchte Verkaufsrechnung bleibt die einzige Erlösquelle. `--year`, `--disposal-year`, `--note`, `--proceeds-eur` und beliebige Beträge sind keine akzeptierten Abgangseingaben. Auch `asset update` akzeptiert keine alten Abgangsjahrfelder. Privatentnahmen, freie Barverkäufe und andere nicht unterstützte Sonderfälle scheitern ausdrücklich; ein fehlender Unterstützungsweg gilt nicht als erledigte Buchung. `asset show` und `asset schedule` zeigen den vom Producer gelieferten Abgang beziehungsweise Plan.

Bei den neuen Finanzaktionen müssen UUIDs vollständig und unverändert vorliegen. Die CLI trimmt keine IDs, ergänzt keine Bindestriche und normalisiert keine Beweisreferenzen. Beträge, Datumswerte, Begründungen und Nachweise werden vor dem Request geprüft; fachliche Prüfung, Rollen und Scopes bleiben serverseitig.

## Buchungsnachweise und Erfassungskontrollen

Der während der Prüfung gelandete Vertrag `apps/api/src/bookings/evidence-contract.md` ergänzt `booking add` und `booking entry add` um `--document-id`. Damit kann die API die Originalverknüpfung und Festschreibung atomar prüfen. Ohne ausreichenden Nachweis wird ausdrücklich ein Entwurf mit `--status draft` angelegt. Die CLI ändert dabei keine Geschäfts- oder Steuerdaten.

- `booking controls [--from YYYY-MM-DD --to YYYY-MM-DD]` liefert die tatsächlichen Kontrollergebnisse einschließlich `history_gap`, Fristen, Nachweisstatus und Blockern unverändert. Es gibt keinen frei gesetzten Prüfzeitpunkt.
- `booking capture-policy` liest die aktuelle Richtlinie. `booking capture-policy add --general-capture-days 7 --draft-post-days 30 --cash-coa-ids '<JSON-UUID-Array>' --timezone Europe/Berlin --reason <begründung>` legt eine explizite interne Fristregel an. Die Beispielwerte sind keine gesetzlichen Standardfristen. Alle Felder sind Pflicht; Tage und UUID-Array werden typisiert, nicht als Strings gesendet.
- `booking evidence add <buchungs-uuid> --kind original|internal_exception|capture_review --document-id <original-uuid> [--reason <grund>] [--no-input-vat true|false]` reicht die Nachweiserklärung weiter. Die beiden Sonderarten brauchen einen Grund und Eigentümerrolle mit `write` und `admin`; `internal_exception` verlangt zusätzlich explizit `--no-input-vat true`. Die API prüft das tatsächliche Original und die fachliche Zulässigkeit. Die CLI kann weder einen Prüfer setzen noch eine Ausnahmegenehmigung vortäuschen.

`account history`, `category history`, `contact history` und `skr history` unterstützen die gelandeten Historienrouten mit `--id`, `--page` und `--limit`. `ustva cases` liest die veröffentlichte Fallbeschreibung, ohne einen tatsächlichen Geschäftsfall zu klassifizieren oder zu übermitteln.

## Abgabeakte

`filings [--page --limit --kind --period --method]`, `filing show --id`, `filing add --kind ustva --period 2026-09 --method soll --reason <grund> [--replaces-id <id>]` und `filing event add --id <id> --type submitted|accepted|rejected --document-id <original-id> --reference <referenz> --note <notiz>` folgen dem Producer-Vertrag `apps/api/src/filings/contract.md`.

Diese Befehle dokumentieren externe Übermittlung und Rückmeldung. Sie versenden nichts an ELSTER und bestätigen keine behördliche Annahme. `external_acceptance_verified: false` und `submission_ready: false` bleiben unverändert. Das Original muss vorher archiviert sein. Die API prüft Mandant, Rolle, Scopes, Periode, Korrekturfolge und Ereignisreihenfolge. Der Producer-Vertrag unterstützt aktuell Monate und Quartale 2026. Jahresperioden und andere Jahre sind kein unterstützter Live-Pfad.

Die CLI-Adapter sind per HTTP-Fixture geprüft. Die inzwischen vorhandenen Filings- und Closings-Controller sind in `ROUTES.md` inventarisiert. Der echte API-/PostgreSQL-Lauf bleibt ein getrennter Nachweis. Tatsächliche Steuerübermittlung ist vom Nutzer ausgeschlossen, externe DATEV-Abnahme bleibt offen.

## Berechtigungen

Die CLI verwendet gespeicherte API-Tokens, keine Session-Cookies. Token-Neuanlage und Benutzerverwaltung verlangen aktuell eine Web-Session. Die zugehörigen Adapter bleiben adressierbar, reichen `session_required` aber als Fehler durch. Sie umgehen den Guard nicht. Bei `tokens create` werden optionale `--scopes '<JSON-Array>'` und `--expires-in-days` typisiert weitergereicht; damit wird die Sessionpflicht nicht aufgehoben.

`user accept-invitation --instance <url> --token <vai_...> --password-file <datei>` ist öffentlich. Es sendet keinen Authorization-Header. Die Passwortdatei muss eine reguläre Datei ohne Gruppen-/Weltrechte sein. Ihre Bytes werden als UTF-8 exakt gelesen, einschließlich Leerzeichen und Zeilenumbrüchen. Das Einladungstoken verlangt `vai_` plus 64 kleine Hex-Zeichen. Das Passwort erscheint nicht als Prozessargument.

## Release-Gates

Vom Repository-Root:

```sh
npm run typecheck --workspace apps/cli
npm run lint --workspace apps/cli
npm run test --workspace apps/cli
npm run build --workspace apps/cli
```

- `typecheck` ist bei dieser Plain-JavaScript-CLI ausdrücklich ein echter Node-ESM-Syntaxcheck, kein TypeScript-Compiler und kein statischer Typnachweis. `check:syntax` ist derselbe Check unter seinem fachlich richtigen Namen.
- `lint` führt ESLint aus, Warnungen lassen den Gate fehlschlagen. Die Entwicklungswerkzeuge kommen aus dem installierten Monorepo.
- `test` führt `node:test` aus. Jeder Verhaltenstest startet die echte CLI mit privatem HOME/cwd und generierten Tokens. HTTP-Tests nutzen einen echten Loopback-TCP-Server als Fixture. Der Routenvergleich liest zusätzlich die tatsächlichen Controller-Quelldateien.
- `build` prüft ESM-Syntax, lädt alle Command-Module und führt den Bin-Einstieg mit JSON-Hilfe in einem leeren privaten HOME aus. Die Source-Distribution benötigt keinen erzeugten Bundle.

Diese Gates sind kein PostgreSQL-/Nest-/Browser-E2E-Nachweis. Live-Ergebnisse und offene Pfade stehen getrennt in `AUDIT.md`.
