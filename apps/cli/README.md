# VibeAccounting CLI

Plain ESM, Node >=22, keine Runtime-Abhängigkeiten. Der Einstieg ist `bin/vibe-accounting.js`. Aus dem Repository:

```sh
node apps/cli/bin/vibe-accounting.js --help
```

## Instanz und Ausgabe

### Rechnungsvorlagen

`invoice-template --help` zeigt den Ablauf; `commands --json`, Completion und beide llms-Dokumente enthalten dieselben Befehle. Vorlagen speichern keine Ausstellerdaten, Termine oder Rechnungsnummern. Es gibt keine automatische Serie, Finalisierung, Buchung oder Mail.

```sh
vibe-accounting invoice-templates --page 1 --limit 25 --json
vibe-accounting invoice-template show '<vorlagen-uuid>' --json
vibe-accounting invoice-template add --name 'Monatliche Beratung' --idempotency-key '<eigene-uuid>' \
  --buyer-snapshot '{"name":"Kunde"}' \
  --items '[{"description":"Beratung [MONAT JAHR]","quantity":"1.2345","unit":"Std","net_price":1234567,"tax_rate":"19"}]' --json
vibe-accounting invoice-template update '<vorlagen-uuid>' --expected-version 1 --notes '[MONAT JAHR]' --json
vibe-accounting contacts --type own --json
vibe-accounting invoice-template create-draft '<vorlagen-uuid>' --expected-version 2 --idempotency-key '<andere-eigene-uuid>' \
  --month 2026-09 --seller-contact-id '<eigener-firmenkontakt-uuid>' \
  --issue-date 2026-09-09 --delivery-date 2026-09-30 --due-date 2026-10-14 --json
vibe-accounting invoice-template drafts '<vorlagen-uuid>' --page 1 --limit 25 --json
```

Die Beispiele enthalten lokale synthetische Platzhalter, keine Buchungsfreigabe. Zielinstanz vorher mit `context show` prüfen. `invoice-template list` ist Alias für `invoice-templates`, `get` für `show`, `list-drafts` für `drafts`. Alle IDs vollständig und unverändert angeben. `--contact-id null` löst die Kundenreferenz; `--items '[]'`, `--buyer-snapshot '{}'` und `--notes=` leeren das jeweilige Feld beim Update.

Kopieren aus einer vorhandenen Rechnung ist mit `invoice-template add --name '<name>' --idempotency-key '<uuid>' --from-invoice-json "$(vibe-accounting invoice show '<rechnungs-uuid>' --json)"` möglich. Die CLI übernimmt ausschließlich Kundenreferenz, Käufersnapshot, Notizen und Positionen. Verkäufer, Daten, Nummer, Ursprungs- und Positions-IDs sowie berechnete Summen bleiben draußen. Nicht gleichzeitig einzelne Kopierfelder übergeben. Käuferdaten und Positionen dürfen unvollständig sein.

Positionen als JSON erhalten vier Nachkommastellen. `net_price` sind sichere ganzzahlige SCALE=4 Minor Units und haben beim Kopieren Vorrang vor gerundetem `net_price_eur`. EUR-Preise als Dezimalstrings mit höchstens vier Nachkommastellen eingeben, etwa `"123.4567"`. Mengen und Steuersätze als Strings behalten. Negative Positionspreise sind nicht zulässig. Die CLI weist sie vor dem Schreiben ab, entsprechend der bestehenden Rechnungsvalidierung der API. `[MONAT JAHR]` ersetzt die API mit dem ausdrücklich gewählten Monat, etwa `September 2026`. Alle tatsächlichen Daten und der eigene Verkäufer bleiben separat Pflicht.

Nach bestätigtem POST/PUT liest die CLI die genaue Vorlage bzw. Rechnung per GET zurück. Nur verifizierte Daten erscheinen auf stdout. Fehlgeschlagene oder widersprüchliche Rücklesung ist kein Erfolg. Nach Timeout, ungültiger Antwort oder Serverfehler zuerst `list/show` bzw. `drafts` lesen, nötigenfalls weitere Seiten bis `total` prüfen. Nie blind erneut schreiben oder einen neuen Schlüssel erzeugen. Identische UUID und Payload liefern das ursprüngliche Objekt; abweichende Payload wird abgewiesen. Änderungen nutzen `--expected-version` aus der letzten Rücklesung.

### Hilfe, Katalog und Agent-Dokumentation

`vibe-accounting invoice refund add --help` zeigt nur diesen Blattbefehl mit Typen, Pflichtfeldern, Bedingungen, Wirkung und Beispiel. `invoice --help` bleibt die Gruppenübersicht. `commands --json` liefert den versionierten, strukturierten Katalog aus derselben Metadatenquelle. `help invoice refund add` funktioniert ebenfalls.

Die bisherigen Pluralbefehle bleiben erhalten. Neu sind etwa `contact list`, `booking list`, `invoice list`, `document list`, `account list`, `quote list`, `asset list`, `filing list` und `worktime list`. Alle vorhandenen `show`-Befehle haben `get`, alle `rm`-Befehle `delete` als Alias. Beide Formen akzeptieren dieselbe ID positional oder mit `--id`, nicht beides.

```sh
vibe-accounting --version
vibe-accounting commands --json
vibe-accounting docs llms
vibe-accounting docs llms --full
# Bash, für diese Sitzung:
source <(vibe-accounting completion bash)
# Zsh nach compinit, für diese Sitzung:
source <(vibe-accounting completion zsh)
```

`version` und `--version` lesen die Paketversion. Completion kennt Befehle, blattspezifische Optionen und Enum-Werte, liest aber keine Konfiguration oder Tokens. `docs llms` erzeugt die kurze deutsche Agent-Anleitung, `--full` ergänzt den vollständigen Katalog. Die eingecheckten Dateien [llms.txt](llms.txt) und [llms-full.txt](llms-full.txt) werden mit `node apps/cli/scripts/docs.mjs` aus Metadaten regeneriert. Drift-Tests vergleichen die CLI-Ausgabe bytegenau mit diesen Dateien.

### Benannte Kontexte und Herkunft

```sh
vibe-accounting context add dev --url http://localhost:3020 --scope local
vibe-accounting context use dev --scope local
vibe-accounting context list --json
vibe-accounting context show --json
vibe-accounting context show dev --scope local --json
vibe-accounting contact list --context dev --json
vibe-accounting context remove dev --scope local
```

Kontexte enthalten nur `{"name":{"instance":"https://…"}}`, niemals Tokens. Lokal liegen sie in `./.accounting/contexts.json`, global in `~/.config/vibe-accounting/contexts.json`. Add, use und remove benötigen ausdrücklich `--scope local|global`. Ohne Scope lesen list und benannte show beide Stores; bei gleichen Namen gewinnt lokal. `--scope` schränkt diese Leseoperationen ein. Doppelte Namen im selben Scope sind ein Fehler, kein stilles Überschreiben.

`context use` speichert `context` in der Konfiguration des gewählten Scopes und entfernt dort eine bisherige `instance`. Ein aktiver Kontext wird ausschließlich im eigenen Scope aufgelöst; ein fehlender Kontext scheitert ohne Fallback. Gleichzeitiges `instance` und `context` in derselben Datei ist ein Konflikt. `context use` oder das bisherige `config set instance <url>` lösen ihn ausdrücklich auf. `context remove` entfernt eine passende aktive Auswahl desselben Scopes, aber keine Tokens. Danach gilt wieder die normale Auswahlsuche.

Ohne expliziten Kontext bleibt die Reihenfolge `--instance > ACCOUNTING_INSTANCE > lokale Auswahl > globale Auswahl`. `--context` ist eine explizite Auswahl vor der Umgebung. **`--context` zusammen mit `--instance` ist verboten.** Entwicklungs- und Testagents verwenden ausschließlich lokale Instanzen gemäß AGENTS.md, niemals Produktion. Die frühere gehostete Smoke-Umgebung wurde entfernt. Tokens bleiben hostbasiert im bisherigen lokalen/globalen `instances.json`, lokal vor global; Kontextwechsel kopieren keine Schlüssel. `auth login --context dev --token-file <datei>` speichert einen geprüften Schlüssel im bisherigen lokalen/globalen Credential-Store, ohne die persistente Kontextauswahl zu ändern.

`config get --json` und `context show --json` liefern die aufgelöste URL, `source` und gegebenenfalls Kontext, Scope und Quelldatei. Sources sind `flag`, `context-flag`, `environment`, `local`, `global`, `local-context`, `global-context` oder `none`. Benanntes `context show <name>` verwendet `context-name`.

`doctor --json` ändert keine Konfigurationsdatei und sendet ausschließlich GET `/health` sowie bei gespeichertem Token GET `/v1/stats`. Es berichtet URL, Auswahlherkunft, Health und Tokenherkunft. Tokenzustände sind `missing`, `valid`, `invalid` bei 401, `forbidden` bei 403 und `unknown` bei anderen Fehlern. 403 kann fehlende Berechtigung bedeuten, nicht notwendig einen ungültigen Token. Keine Scopes oder Benutzeridentitäten werden erfunden. Diagnosebefunde selbst sind ein erfolgreicher Bericht mit Exit 0; ungültige Optionen/Konfiguration sind weiterhin Fehler mit Exit 1. Ohne URL lautet Health `unconfigured`.

### Sichere Token-Eingabe und Transport

Bevorzugt `auth login --token-stdin` mit einer Pipe aus einem Secret-Manager oder `auth login --token-file <datei>`. Genau eine Quelle aus `--token`, `--token-stdin`, `--token-file` ist erlaubt. Die Datei muss dem aktuellen Benutzer gehören, regulär und privat sein, ohne Symlink und ohne Gruppen-/Fremdrechte. Pipe und Datei erlauben genau einen abschließenden LF oder CRLF. Weitere Zeilen, Leerzeichen und Großbuchstaben werden nicht normalisiert, sondern abgelehnt. Keine interaktive Terminaleingabe und keine Tokenausgabe. Das bisherige `--token` bleibt kompatibel, ist wegen Shell-Historie und Prozessliste aber nicht empfohlen.

`--debug` ist eine boolesche globale Option. Sichere Transportdiagnose erscheint nur auf stderr als JSON-Zeilen mit Methode, Origin, Dauer, Status und Ergebnis, ohne Pfade, Querys, Header oder Payloads. Bei `--json --debug` können vor dem normalen Fehlerobjekt zusätzliche Diagnosezeilen stehen. `--timeout-ms <positive Ganzzahl>` akzeptiert 1 bis 2147483647 Millisekunden und überschreibt die Zeitgrenze einschließlich Antwortbody, Upload, Download und Health. Kein automatischer Retry und kein globales `--format`; das bestehende `report account-statement --format csv|json` bleibt lokal für diesen Befehl.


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

Firma und Person werden bei `contact add` und `contact update` verschachtelt gesendet. `--legal-name`, `--tax-id`, `--tax-number`, `--commercial-register`, `--managing-director`, `--registered-office`, `--iban`, `--bic` und `--logo-path` gehören zu `company_details`. `--first-name`, `--last-name`, `--birth-date` und `--position` gehören zu `person_details`.

`--registered-office` überträgt den bestätigten Satzungssitz unverändert in `company_details.registered_office`, nicht aus der Postanschrift abgeleitet. `--managing-director` enthält die vollständigen Namen aller Geschäftsführer. `--commercial-register` bleibt das kombinierte Textfeld für Registergericht und tatsächlich erteilte Nummer. Leerzeichen und mehrzeilige Werte bleiben unverändert; `--registered-office=` sendet ausdrücklich einen leeren Wert. Fehlende Angaben werden nicht erfunden. Die CLI ergänzt oder entfernt weder `i.G.` noch andere Teile der Firmierung.

Achtung bei `contact update`: Mit einem Firmenfeld wird `company_details` vollständig ersetzt; mit einem Personenfeld wird `person_details` vollständig ersetzt. Ausgelassene Felder innerhalb des gesendeten Details-Objekts werden gelöscht bzw. auf Standardwerte zurückgesetzt. Alle zu erhaltenden Steuer-, Bank-, Logo- und übrigen Detailwerte ausdrücklich mitsenden. Ohne Details-Flags bleibt das jeweilige Objekt unverändert. Vorher `contact show '<kontakt-id>' --json` prüfen und nachher erneut rücklesen; parallele Änderungen vermeiden. Die CLI führt kein automatisches GET/Merge/PUT aus.

`invoice add` übernimmt automatisch die aktuellen eigenen Verkäuferstammdaten serverseitig, wenn kein expliziter Verkäufer-Snapshot angegeben ist. Dafür ist kein manuelles Verkäufer-JSON nötig. Vor Ausstellung die übernommenen Daten prüfen. Änderungen am Kontakt verändern keine vorhandenen Rechnungssnapshots oder archivierten Originale.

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

## Nicht umsatzsteuerbare Stammkapitalentstehung

`booking add`, `booking update` und `booking entry add` reichen `--tax-category` unverändert als `tax_category` weiter. `non-taxable-capital` bezeichnet ausschließlich eine Bareinlageforderung bei Kapitalentstehung. Es ist weder ein steuerfreier noch ein mit 0 % besteuerter Umsatz. Zulässig ist nur eine `entry` in EUR mit SKR04 Soll 1298 an Haben 2900, Steuersatz 0 und Steuerbetrag 0. Die API prüft, dass beide Konto-IDs zum eigenen Mandanten und Rahmen 04 gehören. Die CLI ersetzt keine Konto-IDs durch Kontonummern und führt keine zusätzlichen Kontenabfragen durch.

Vor einer beauftragten Erstellung die Konto-IDs und den Originalbeleg prüfen. Das Beispiel verwendet Platzhalter, keinen Auftrag für Testbuchungen in Produktion:

```sh
vibe-accounting skr --framework 04 --search 1298 --json
vibe-accounting skr --framework 04 --search 2900 --json
vibe-accounting booking add --type entry --date '<tatsaechlicher-tag>' --amount '<belegter-eur-betrag>' \
  --coa '<eigene-konto-id-1298>' --counter-coa '<eigene-konto-id-2900>' \
  --tax-category non-taxable-capital --tax-rate 0 --tax-amount 0 --currency EUR \
  --status draft --document-id '<original-id>' --json
vibe-accounting booking show '<buchungs-id>'
vibe-accounting booking post '<buchungs-id>' --json
```

Widersprüchliche explizite `--tax-rate`- oder `--tax-amount`-Werte scheitern vor HTTP. Auch von null abweichende Nachkommastellen unterhalb SCALE=4 werden nicht weggerundet. Die CLI nullt keine Werte und ergänzt keine fehlenden Steuerfelder. Insbesondere `booking update --id <entwurf-id> --tax-category non-taxable-capital` lässt alle anderen Felder unverändert. Die API prüft den vollständigen Entwurf und weist vorhandene Konflikte ab. Gleiches gilt für Split-Erstellung und Festschreibung. Bankköpfe dürfen diese Kategorie nicht tragen.

Die spätere Einzahlung, etwa Soll 1800 an Haben 1298, bleibt `payment`. Bei einem Bankimport den vorhandenen Bankkopf verwenden und dessen verknüpfte Entry-Kontierung über `booking entry add --id <bankkopf-id> --amount <belegter-eur-betrag> --coa <eigene-konto-id-1800> --counter-coa <eigene-konto-id-1298> --tax-category payment --tax-rate 0 --tax-amount 0 --status draft` erfassen. Nur die festgeschriebene Entry-Zeile wirkt im Hauptbuch. Keinen zweiten Bankkopf und keine zusätzliche freie Zahlungsbuchung neben dieser Zeile anlegen.

Ungeklärte Nullsteuerfälle bleiben `exempt-review`. Weder Betrag noch Konten oder 0 % lösen automatisch die neue Kategorie aus. Menschenlesbare Listen, Details, Split-Zeilen und Schreibbestätigungen unterscheiden Kapitalentstehung, Zahlung und ungeklärte Zuordnung anhand der zurückgegebenen Kategorie. `--json` bleibt die unveränderte API-Antwort.

Die UStVA schließt gültige Kapitalentstehung ohne Kennziffer, Umsatz oder Steuer aus, hält sie aber in `source_rows` und im Fingerprint fest. Fehlerhafte Kapitaldaten und `capture_policy_missing` bleiben Blocker. Die Kategorie ersetzt keine Belege, Erfassungsrichtlinie oder Periodenprüfung. Fehler erzeugen weiterhin Exit 1 und keine Erfolgsausgabe.

### Festgeschriebene Kapital-Altbuchung

`booking capital preview --id '<buchungs-id>'` liest den aktuellen Fingerprint und Originalnachweis. `booking capital show --id '<buchungs-id>'` liefert eine vorhandene unveränderliche Entscheidung oder `null`. `booking capital classify --id '<buchungs-id>' --document-id '<original-id>' --reason '<gepruefte-begruendung>' --expected-fingerprint '<aktueller-fingerprint>'` erstellt ausdrücklich eine ergänzende Klassifikationsentscheidung für den belegten EUR-Altfall SKR04 1298 an 2900, `exempt-review` zu `non-taxable-capital`, Steuer null. Nur ein Owner mit den Token-Scopes `write` und `admin` darf diese Aktion ausführen. Ein produktiver Lauf benötigt einen gesonderten Auftrag.

Originalbuchung, Konten, Beträge und ursprüngliche Kategorie bleiben unverändert. Nach der Aktion die Entscheidung mit `booking capital show`, die Buchung und die betroffenen UStVA-Perioden erneut lesen. Kein Journal-PUT, kein blindes Wiederholen und kein Storno als Ersatz für die Klassifikationsentscheidung. Fremde Belege, gesperrte Perioden, veraltete Fingerprints, ungeeignete Buchungen und Wiederholungen bleiben Fehler. Den Zielserver immer ausdrücklich mit `--instance` wählen; lokale Tests ausschließlich auf `http://localhost:3020`.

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

## PDF-Finalisierung und Steuernummer-Ergänzung

Der verbindliche Umfang steht in [INVOICE-TAX-SUPPLEMENTS.md](../../docs/INVOICE-TAX-SUPPLEMENTS.md). `invoice finalize <invoice-id>` bleibt ohne Body beim bisherigen XRechnung-Weg. `--invoice-format xrechnung` sendet nur `{format:"xrechnung"}`. Der ausdrücklich gewählte PDF-Weg lautet:

```sh
vibe-accounting invoice finalize '<invoice-id>' --invoice-format pdf \
  --business-case domestic-standard --recipient-consent true \
  --instance http://localhost:3020 --json
vibe-accounting invoice show '<invoice-id>' --instance http://localhost:3020 --json
vibe-accounting invoice pdf '<invoice-id>' --out original.pdf --instance http://localhost:3020
```

Die beiden Bestätigungen sind nur bei PDF zulässig und dort Pflicht. Der Payload ist exakt `{format:"pdf",business_case:"domestic-standard",recipient_consent:true}`. Kein globales `--format`, keine PDF-Finalisierung von Quotes. Die API entscheidet über die Eignung; die CLI erfindet keine Zustimmung und keine steuerliche Freigabe.

Unterstützt sind nur gewöhnliche inländische, abgeschlossene Leistungen in EUR mit 7 % oder 19 % Umsatzsteuer. Aussteller und Käufer müssen in DE liegen; der Aussteller bestätigt Geschäftsfall und Zustimmung des Empfängers. Eine Anschrift oder ein Steuersatz allein genügt nicht. Ausgeschlossen sind §§ 3c, 6a und 13b UStG, grenzüberschreitende Umsätze, steuerfreie und Kleinunternehmerfälle, Anzahlungen, Gutschriften, B2G und sonstige Sonderfälle.

Bei positiver Rechnungssumme bis einschließlich 250 EUR brutto dürfen beide Nummern fehlen. Dieser unterstützte Kleinbetrags-PDF-Weg bleibt auch nach 2026 möglich. Käufer, Leistungsdatum und übrige Rechnungsdaten bleiben Pflicht. Ab 250,01 EUR bleibt eine Neurechnung ohne Steuernummer oder USt-IdNr. mit `missing_seller_tax_id` gesperrt. Auch bei Kleinbeträgen müssen nichtleere Nummern die unterstützte Syntax erfüllen. Keine Platzhalter, private Steuer-ID, bewusst unvollständige Neuausstellung oder künstliche Aufteilung.

Über 250 EUR unterstützt diese Version nur Leistungs- und Rechnungsdaten vom 01.01.2025 bis 31.12.2026 sowie tatsächliche Ausstellung/Übermittlung spätestens 31.12.2026. Die Verlängerung 2027 bei höchstens 800.000 EUR Vorjahresumsatz wird nicht automatisch angenommen. Nach Fristablauf bleiben archivierte Downloads möglich, neuer Versand des Standard-PDF-Wegs nicht. Ein Download ist kein Übermittlungsnachweis. Die API archiviert bei PDF kein unvollständiges XRechnung-XML; `invoice xml` meldet `invoice_format_not_supported`. Nicht implementierte wirtschaftliche PDF-Korrektur/Stornowege bleiben gesperrt.

### Separaten Ergänzungsbeleg anlegen und prüfen

Genau eine Ergänzung pro Original ergänzt eine fehlende, tatsächlich erteilte Nummer desselben Ausstellers. Bestehende Angaben werden nicht ersetzt. Bei vorhandener Alternativnummer oder Kleinbetrag ist die Ergänzung freiwillig, keine Nachholung einer zuvor fehlenden Pflichtangabe. Originalbytes, Snapshots, Nummernkreis, Journal, Leistung, Entgelt, Steuer und Zahlungen bleiben unverändert. Entwürfe stattdessen bearbeiten. Der Ergänzungsweg unterstützt nur nachgewiesene PDF-Geschäftsfallfreigaben, keine strukturierten, hybriden oder unbekannten Originalformate. Ein einfaches PDF ist keine korrigierte XRechnung.

```sh
vibe-accounting invoice tax-supplement list '<invoice-id>' --instance http://localhost:3020 --json
vibe-accounting invoice tax-supplement add '<invoice-id>' \
  --kind tax_number --value '<tatsaechlich-erteilte-steuernummer>' \
  --reason '<gepruefte-begruendung-mit-mindestens-zehn-zeichen>' \
  --number-assignment-confirmed true --idempotency-key '<erstellungsschluessel-uuid>' \
  --instance http://localhost:3020 --json
vibe-accounting invoice tax-supplement show '<invoice-id>' --supplement-id '<supplement-uuid>' \
  --instance http://localhost:3020 --json
vibe-accounting invoice tax-supplement pdf '<invoice-id>' --supplement-id '<supplement-uuid>' \
  --out ergaenzung.pdf --instance http://localhost:3020 --json
```

`--kind tax_number` erlaubt 2–3/3/4–5 Ziffern mit Schrägstrichen oder 13 Ziffern. `--kind vat_id` erlaubt `DE` plus neun Ziffern. Keine private 11-stellige Steuer-ID und kein „beantragt“. IDs, Nummern und Begründungen werden nicht normalisiert. `--reason` braucht 10 bis 2000 Zeichen und darf nicht nur Leerraum enthalten. `--number-assignment-confirmed true` bestätigt ausdrücklich tatsächliche Erteilung und denselben Aussteller. Die technische Syntaxprüfung ist keine amtliche Gültigkeits- oder Zuordnungsprüfung. Serverzeitpunkt, Akteur und Originalreferenzen sind keine CLI-Eingaben.

`list` liefert das vollständige Array, auch `[]`; es ist in diesem Vertrag nicht paginiert. `show` und Alias `get` liefern den vollständigen Eintrag. `add` sendet ausschließlich `{kind,value,reason,number_assignment_confirmed:true,idempotency_key}` und gibt die vollständige API-Antwort aus. Nach Schreiben denselben Eintrag mit `show` auf derselben Instanz zurücklesen. Diese GET-Rücklesung ist ein ausdrücklicher Folgeschritt, kein automatischer CLI-Request. `pdf` prüft `X-Content-SHA256` vor atomarer Speicherung mit `0600`; fehlender oder falscher Hash lässt eine bestehende Datei unverändert. `invoice pdf` bleibt der Download des unveränderten Originals.

Erstellung und Versand benötigen Owner und bei Tokens beide Scopes `write` und `admin`; Anmeldung und Rücklesung benötigen `read`. `commands --json` enthält diese Anforderungen als `permissions.role` und `permissions.tokenScopes`, ohne eine Berechtigung des angemeldeten Tokens zu behaupten. Tokens werden weiterhin über die berechtigte Web-Session unter `/settings/tokens` ausgestellt.

Nach verlorenem Response zuerst `list`/`show` lesen. Derselbe Erstellungsschlüssel mit identischem Payload liefert den bereits archivierten Beleg. Abweichender Payload mit demselben Schlüssel liefert `idempotency_conflict`, ein zweiter Erstellungsschlüssel nach vorhandener Ergänzung `tax_supplement_exists`. Keine automatisch neuen Schlüssel, kein blindes Wiederholen.

### Versand bleibt ein eigener Auftrag

`add` versendet keine automatische Mail. Erst nach Prüfung und ausdrücklichem Versandauftrag:

```sh
vibe-accounting invoice tax-supplement send '<invoice-id>' --supplement-id '<supplement-uuid>' \
  --idempotency-key '<versandschluessel-uuid>' --instance http://localhost:3020 --json
vibe-accounting invoice tax-supplement show '<invoice-id>' --supplement-id '<supplement-uuid>' \
  --instance http://localhost:3020 --json
```

Optionales `--to <email>` reicht genau einen unveränderten Empfänger weiter. Der Body enthält nur `{idempotency_key,to?}`. Die API wendet Empfängerpolicy und gemeinsames Tageslimit an und hängt unverändertes Original-PDF samt Ergänzungs-PDF an. Der Original-Zahlungsstatus bleibt erhalten. Die CLI sendet nicht automatisch erneut und gibt `delivery_status` und `send_attempts` unverändert aus.

Derselbe Versand-Schlüssel löst keinen zweiten Versand aus. `sending` und `unknown` blockieren auch neue Schlüssel. Timeout oder Prozessabbruch ist kein bedenkenlos wiederholbarer Fehlschlag. Nur nach bestätigter Ablehnung ist ein bewusster neuer Versuch möglich. Nach `smtp_accepted` bleibt Neuversand gesperrt. Zustände sind `not_sent|sending|smtp_accepted|failed|unknown`. `smtp_accepted` ist ein historischer Kompatibilitätswert für die bestätigte Annahme durch den Versanddienst. Der Versand erfolgt über die Unosend-HTTPS-API, ohne SMTP-Fallback. Provider-Annahme beweist keinen Zugang und bedeutet nicht „zugestellt“. Ergänzung garantiert weder Vorsteuerabzug noch automatische UStVA-Korrektur und erlaubt keine Rückdatierung.

Die CLI-Verhaltenstests verwenden einen lokalen HTTP-Fixtureserver, keine echte API-Datenbank. Nest-/PostgreSQL-/Unosend-End-to-End-Verifikation ist ein separater Nachweis. Keine Produktionsmigration, kein Deployment und keine echten Kundenmails ohne gesonderten Auftrag.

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

## Erfassungsrichtlinie mit Owner-Token

1. In der zugehörigen Web-Instanz mit dem Owner-Konto des Zielmandanten anmelden und **Einstellungen → API-Tokens** unter `/settings/tokens` öffnen. Ein vorhandener Token ersetzt diese Web-Session nicht.
2. Einen neuen, erkennbar benannten Token anlegen. Die Owner-Option mit den expliziten Scopes `read`, `write`, `admin` wählen und die Laufzeit wählen: standardmäßig 30 Tage, befristet 1 bis 90 Tage oder ausdrücklich **Unbegrenzt, kein automatischer Ablauf**. Unbegrenzte Tokens bleiben bis zum Widerruf gültig, sofern Konto, Rolle und Scopes den Zugriff weiter erlauben. Bei Verlust sofort widerrufen; bestehende Tokens werden nicht verlängert. Standard bleibt nur Lesen. `admin` gewährt weitere Owner-Aktionen, nicht nur die Richtlinie; es ersetzt weder `write` noch `read` und macht einen Nicht-Owner nicht zum Owner.
3. Den einmalig angezeigten Token über den sicheren Credential-Weg in einer eigenen privaten Datei mit Modus `0600` speichern. Keine Secrets in Shell-Historie, Tickets oder Logs. Die Metadatenliste zeigt die gewählten Scopes und das Ablaufdatum oder **Unbegrenzt** (`expiresAt: null`).
4. Auf derselben Instanz anmelden, die vorhandene Richtlinie lesen und erst dann den freigegebenen Schreibauftrag ausführen. Die folgende Befehlsfolge zeigt ausschließlich die lokale Entwicklungsinstanz. Für Produktion ist ein gesondert freigegebener Operator-Lauf nötig; niemals Testtokens oder Testbuchungen dort anlegen.

```sh
vibe-accounting auth login --instance http://localhost:3020 --token-file /privater/pfad/owner-token
vibe-accounting booking capture-policy --instance http://localhost:3020 --json
vibe-accounting booking capture-policy add --instance http://localhost:3020 \
  --general-capture-days 7 --draft-post-days 30 --cash-coa-ids '[]' \
  --timezone Europe/Berlin \
  --reason "Wöchentliche Belegsicherung und zeitnaher Abschluss; frühere gesetzliche Steuer-/Abschlussfristen gehen vor." --json
vibe-accounting booking capture-policy --instance http://localhost:3020 --json
vibe-accounting booking controls --instance http://localhost:3020 --json
```

Die Werte 7/30, `[]` und `Europe/Berlin` sind die für diesen Auftrag freigegebene interne Richtlinie bei fehlender betrieblich geführter Barkasse, keine gesetzlichen Standardfristen. Im POST-Ergebnis und anschließenden GET müssen ID, Werte und Begründung übereinstimmen. Kontrollen separat prüfen. Fehlende Originalnachweise und historische Erfassungslücken sind keine durch die Richtlinie erledigten Prüfungen. Jede Anlage ergänzt die Historie mit tatsächlichem Zeitpunkt und handelndem Benutzer. Nie rückdatieren. Nach einem Timeout oder unklarem Ergebnis zuerst zurücklesen, nicht blind erneut POST senden.

Schreiben benötigt Owner plus `write` und `admin`. Anmeldung, Richtlinien-GET und Kontrollen benötigen `read`. Bei `insufficient_scope` oder `owner_only` gibt die CLI konkrete Hilfe auf stderr und Exit 1 zurück. Sie erzeugt weder Ersatzberechtigungen noch Wiederholungsrequests. `tokens create` kann auch mit einem Admin-Token keine neuen Tokens erzeugen; die API verlangt dafür weiterhin eine Web-Session. Bestehende Tokens werden nicht automatisch erweitert. Nach bestätigtem Wechsel nicht mehr benötigte Tokens über den vorgesehenen Weg widerrufen.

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
