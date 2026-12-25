# OpenFibu CLI

Globale Konfiguration wird unter `~/.config/openfibu/` abgelegt. Solange dieser Ordner nicht existiert, bleibt ein vorhandenes `~/.config/vibe-accounting/` der globale Store für Instanzwahl, Kontexte und Tokens. Die CLI kopiert oder verschiebt dabei keine Zugangsdaten. `.accounting/`, `ACCOUNTING_INSTANCE` und das Tokenformat `va_` bleiben kompatibel.

Plain ESM, Node >=22, keine Runtime-Abhängigkeiten. Der Einstieg ist `bin/openfibu.js`. Aus dem Repository:

```sh
node apps/cli/bin/openfibu.js --help
```

## Instanz und Ausgabe

### Rechnungsvorlagen

`invoice-template --help` zeigt den Ablauf; `commands --json`, Completion und beide llms-Dokumente enthalten dieselben Befehle. Vorlagen speichern keine Ausstellerdaten, Termine oder Rechnungsnummern. Es gibt keine automatische Serie, Finalisierung, Buchung oder Mail.

```sh
openfibu invoice-templates --page 1 --limit 25 --json
openfibu invoice-template show '<vorlagen-uuid>' --json
openfibu invoice-template add --name 'Monatliche Beratung' --idempotency-key '<eigene-uuid>' \
  --contact-id '<eigener-kundenkontakt-uuid>' \
  --payment-terms '{"kind":"relative","anchor":"issue_date","days":14}' \
  --items '[{"description":"Beratung [MONAT JAHR]","quantity":"1.2345","unit":"Std","net_price":1234567,"tax_rate":"19","service_period":{"kind":"month","offset":0}}]' --json
openfibu invoice-template update '<vorlagen-uuid>' --expected-version 1 --notes '[MONAT JAHR]' --json
openfibu contacts --type own --json
openfibu invoice-template create-draft '<vorlagen-uuid>' --expected-version 2 --idempotency-key '<andere-eigene-uuid>' \
  --month 2026-09 --seller-contact-id '<eigener-firmenkontakt-uuid>' \
  --issue-date 2026-09-09 --json
openfibu invoice-template drafts '<vorlagen-uuid>' --page 1 --limit 25 --json
```

Die Beispiele enthalten lokale synthetische Platzhalter, keine Buchungsfreigabe. Zielinstanz vorher mit `context show` prüfen. `invoice-template list` ist Alias für `invoice-templates`, `get` für `show`, `list-drafts` für `drafts`. Alle IDs vollständig und unverändert angeben. Kundenbezug, vollständige Käuferanschrift, mindestens eine vollständige Position und wiederverwendbare `payment_terms` sind Pflicht. `--notes=` darf Notizen leeren. Kundenreferenz, Käuferpflichtfelder oder Positionen zu leeren wird im vollständigen Zielzustand feldbezogen abgelehnt. Altdaten bleiben mit `required_field_issues` lesbar; keine automatische Reparatur.

Kopieren aus `invoice show --json` verwendet `invoice-template add --name '<name>' --idempotency-key '<uuid>' --from-invoice-json '<JSON>' --template-periods '[{"kind":"month","offset":0}]'`. Für jede Quellposition eine bewusste wiederverwendbare Regel angeben. Die CLI übernimmt Kundenreferenz, Käufersnapshot, Notizen, Zahlungsvereinbarung und Positionen. Feste Zahlungsbedingungen ausdrücklich mit `--payment-terms` ersetzen. Verkäufer, konkrete Tage, Nummer, Ursprungs- und Positions-IDs sowie berechnete Summen bleiben draußen. Keine automatische Deutung der Quellzeiträume. Andere einzelne Kopierfelder nicht kombinieren.

Positionen als JSON erhalten vier Nachkommastellen. `net_price` sind sichere ganzzahlige SCALE=4 Minor Units und haben beim Kopieren Vorrang vor gerundetem `net_price_eur`. EUR-Preise als Dezimalstrings mit höchstens vier Nachkommastellen eingeben, etwa `"123.4567"`. Mengen und Steuersätze als Strings behalten. Negative Positionspreise sind nicht zulässig. Die CLI weist sie vor dem Schreiben ab, entsprechend der bestehenden Rechnungsvalidierung der API. `[MONAT JAHR]` ersetzt die API passend zur tatsächlichen Einzelperiode. `service_period` ist `{kind:"month",offset:0}` mit ganzzahligem Offset -120 bis 120 oder `{kind:"explicit"}`. Beim Kopieren löst die API Monatsregeln am gewählten Monat auf. `explicit` verlangt `--service-periods` mit genau einem vollständigen `service_period_start`/`service_period_end` je Position. Overrides gelten in Positionsreihenfolge. Rechnungsdatum und eigener Verkäufer bleiben ausdrücklich Pflicht; globale Fälligkeit und Leistungsdatum sind optional und werden nicht erfunden.

Nach bestätigtem POST/PUT liest die CLI die genaue Vorlage bzw. Rechnung per GET zurück. Nur verifizierte Daten erscheinen auf stdout. Fehlgeschlagene oder widersprüchliche Rücklesung ist kein Erfolg. Nach Timeout, ungültiger Antwort oder Serverfehler zuerst `list/show` bzw. `drafts` lesen, nötigenfalls weitere Seiten bis `total` prüfen. Nie blind erneut schreiben oder einen neuen Schlüssel erzeugen. Identische UUID und Payload liefern das ursprüngliche Objekt; abweichende Payload wird abgewiesen. Änderungen nutzen `--expected-version` aus der letzten Rücklesung.

### Vollständige Entwürfe und Pflichtfelder

```sh
openfibu invoice add --contact-id '<kunden-uuid>' --seller-contact-id '<eigener-aussteller-uuid>' \
  --issue-date 2026-12-25 --idempotency-key '<eigene-uuid>' \
  --payment-terms '{"kind":"relative","anchor":"issue_date","days":14}' \
  --items '[{"description":"Dezemberleistung","quantity":"1","unit":"Monat","net_price":300000,"tax_rate":"19","service_period_start":"2026-12-01","service_period_end":"2026-12-31"}]' --json
openfibu invoice show '<rechnungs-uuid>' --json
openfibu invoice update '<rechnungs-uuid>' --expected-version 1 \
  --payment-terms '{"kind":"custom","text":"Nach dokumentierter Abnahme"}' --json
openfibu invoice show '<rechnungs-uuid>' --json
```

Das sind synthetische Syntaxbeispiele, kein Auftrag. `draft_version` aus der Rücklesung ist `--expected-version`. Die API prüft den vollständigen gemergten Zielzustand, auch bei einer Teiländerung. Identischer Erstellungsschlüssel und Payload sind idempotent, geänderte Payload oder veraltete Version liefern HTTP 409. Keine automatische UUID, Wiederholung, Finalisierung oder Mail.

Jede Position benötigt Beschreibung, positive Menge, Einheit, ausdrücklich gewählten Nettopreis und Steuer sowie echte aufsteigende `service_period_start`/`service_period_end`. Preis 0 ist gültig. Steuer 0 braucht `tax_exemption_reason`; bei 7/19 ist diese Begründung widersprüchlich. `0.19` ist nicht 19 Prozent. `--item 'Text | Menge | Nettopreis EUR | Steuer | Einheit | Beginn | Ende | Befreiungsgrund'` ist wiederholbar. Text mit `|` als JSON übergeben. Updates/Kopien aus Rücklesedaten senden nur exakte `net_price`-Minorwerte, nicht zusätzlich gerundetes `net_price_eur`. Direkte Neuanlagen lassen widersprüchliche doppelte Preisangaben von der API ablehnen.

`payment_terms` ist eine tatsächliche Vereinbarung, kein stilles 14-Tage-Default:

- `{"kind":"relative","anchor":"issue_date","days":14}` berechnet Kalendertage ab Rechnungsdatum, auch über Jahreswechsel. 0 bis 3650 Tage sind ausdrücklich möglich. Eine Änderung des Rechnungsdatums berechnet die relative Fälligkeit neu.
- `{"kind":"fixed","due_date":"2027-01-15","text":"Vereinbarter Tag"}` bewahrt den festen Tag. Nicht in Vorlagen erlaubt.
- `{"kind":"custom","text":"Nach dokumentierter Abnahme"}` bewahrt den Vertragstext ohne künstlichen Tag. Optionaler `due_date` ist in konkreten Entwürfen erlaubt, in Vorlagen nicht.

| Stufe | Erforderlicher Zustand |
|---|---|
| Vorlage | Eigener Kunde mit vollständiger Anschrift, vollständige Positionen mit wiederverwendbaren Periodenregeln und Zahlungsbedingungen. Keine festen Rechnungsdaten oder Ausstellersnapshots. |
| Entwurf | Zusätzlich geprüfter eigener Aussteller, Rechnungsdatum und Einzelperioden. Fehlende Steuerkennung ist noch keine generelle Ausstellungserlaubnis. |
| Finalisierung | Tatsächlicher Snapshot, Format/Geschäftsfall, Identität und zulässige gesetzliche Ausnahmen. Geplante Daten beweisen keinen Abschluss. |
| Versand | Unverändertes Original und weiterhin zulässiger Formatweg; Empfänger-E-Mail erst bei E-Mail erforderlich. |

Diese Produktpflichten sind nicht gleichbedeutend mit gesetzlichen Pflichten zu 14 Tagen oder einem globalen Leistungsdatum. Kleinbetrags- und Pending-Tax-Prüfungen bleiben getrennt. HTTP 422 `invoice_required_fields` enthält `stage` und `fields` mit `path`, `code`, `message`, `requirement`. JSON-stderr bewahrt diese Felder, Klartext zeigt die Reparaturpfade. Lesen historischer unvollständiger Daten verändert diese nicht.

### Belegte monatliche Leistungen

`invoice finalize --monthly-services` ist ein eigener PDF-Weg für gewöhnliche inländische, gesondert vereinbarte Monatsleistungen in EUR, 19 %, Soll, SKR04. Volle vereinbarte Positionspreise bleiben bestehen, auch bei einem Teilmonat. Ein unter §33 zulässiger Kleinbetrag darf ohne Steuerkennung ausgestellt werden. Die Kombination mit `--pending-tax` benötigt den unten beschriebenen zusätzlichen Antrag und die getrennte Freigabe der formalen Unvollständigkeit. Kein allgemeiner Anzahlungs-, Ist-, Mischsteuer- oder Teilpreiskorrekturweg.

```sh
openfibu invoice finalize '<rechnungs-uuid>' --format pdf \
  --business-case domestic-standard --recipient-consent true \
  --monthly-services '{"idempotency_key":"<uuid>","domestic_monthly_service_confirmed":true,"separately_agreed_periods_confirmed":true,"evidence":{"document_id":"<original-uuid>","reason":"Geprüfte Monatsvereinbarung"},"completed_items":[{"item_id":"<august-position-uuid>","idempotency_key":"<andere-uuid>","evidence":{"document_id":"<abschlussbeleg-uuid>","reason":"Tatsächlicher Augustabschluss"}}]}' --json
openfibu invoice show '<rechnungs-uuid>' --json
openfibu invoice service-ledger '<rechnungs-uuid>' --json
openfibu invoice payment add '<rechnungs-uuid>' --paid-at 2026-09-10 \
  --idempotency-key '<uuid>' --source-bank-id '<bankbewegungs-uuid>' \
  --evidence '{"document_id":"<bankbeleg-uuid>","reason":"Geprüfter tatsächlicher Eingang"}' \
  --allocations '[{"item_id":"<positions-uuid>","gross":357000}]' --amount 35.7000 --json
openfibu invoice service-ledger '<rechnungs-uuid>' --json
```

`completed_items` ist optional und bestätigt nur tatsächliche, belegte Abschlüsse. Das Datum stammt aus dem gespeicherten Periodenende. Ohne Bestätigung bleibt die laufende Position Zahlungsanforderung, nicht automatisch realisierte GL-Forderung. Dokumentbytes lädt und prüft der Server aus eigener Originalablage. Keine Client-Bytes, Actor-, Tenant- oder Journalfelder. Keine fingierte Erbringung durch Zeitablauf.

Weitere Ereignisse verwenden `invoice service-event add '<rechnungs-uuid>' --idempotency-key '<uuid>' --command '<JSON>' --evidence '{"document_id":"<uuid>","reason":"Geprüfter Nachweis"}'`. `command` ist genau eine dieser Formen:

```json
{"type":"complete","item_id":"<uuid>","date":"2026-09-30","completed_confirmed":true}
{"type":"cancel","item_id":"<uuid>","date":"2026-09-15","nonperformance_confirmed":true}
{"type":"receipt","date":"2026-09-10","allocations":[{"item_id":"<uuid>","gross":357000}]}
{"type":"refund","item_id":"<uuid>","source_event_id":"<ursprungs-receipt-event-uuid>","date":"2026-09-20","gross":357000}
```

`receipt`/`refund` brauchen zusätzlich `--source-bank-id` der echten EUR-Bankbewegung mit demselben Datum. `gross` sind positive sichere ganze SCALE=4-Minorwerte, keine EUR-Strings. Explizite Allokationen müssen die ganze Bankbewegung abdecken; optionales `--amount` muss exakt passen. Kein zweiter Import- oder Legacy-Zahlungswriter. `source_event_id` ist das ursprüngliche Receipt-Ereignis, nicht die Zahlungs-ID.

`cancel` betrifft nur eine ganz unerbrachte, unrealisierte Position. Es erzeugt bei schon gezahlten Beträgen eine Bruttorückzahlungspflicht, keine tatsächliche Rückzahlung. Nur ein belegter `refund` korrigiert die entsprechende Umsatzsteuer. Keine Überzahlungen, pauschalen Legacy-Stornos oder Legacy-Refunds für registrierte Monatsrechnungen. Archivierte Originale und historische Zahlungen bleiben unverändert.

Alle Monatsmutationen einschließlich Finalisierung, Zahlung und Versand verlangen Owner mit Token-Scopes `write` und `admin`; Rücklesung und Anmeldung benötigen `read`. Nach Ereignissen das vollständige `{contract,state,events}` mit `service-ledger` lesen. Ohne Registrierung liefert die API einen Fehler, kein leeres Scheinkonto. Identischer Schlüssel und Payload sind idempotent, geänderter Inhalt liefert 409. Keine automatischen Retries. Bei unklarem Ausgang zuerst lesen und Schlüssel/Payload behalten. Versand erfolgt gesondert per `invoice send`.

### Hilfe, Katalog und Agent-Dokumentation

`openfibu invoice refund add --help` zeigt nur diesen Blattbefehl mit Typen, Pflichtfeldern, Bedingungen, Wirkung und Beispiel. `invoice --help` bleibt die Gruppenübersicht. `commands --json` liefert den versionierten, strukturierten Katalog aus derselben Metadatenquelle. `help invoice refund add` funktioniert ebenfalls.

Die bisherigen Pluralbefehle bleiben erhalten. Neu sind etwa `contact list`, `booking list`, `invoice list`, `document list`, `account list`, `quote list`, `asset list`, `filing list`. Alle vorhandenen `show`-Befehle haben `get`, alle `rm`-Befehle `delete` als Alias. Beide Formen akzeptieren dieselbe ID positional oder mit `--id`, nicht beides.

```sh
openfibu --version
openfibu commands --json
openfibu docs llms
openfibu docs llms --full
# Bash, für diese Sitzung:
source <(openfibu completion bash)
# Zsh nach compinit, für diese Sitzung:
source <(openfibu completion zsh)
```

`version` und `--version` lesen die Paketversion. Completion kennt Befehle, blattspezifische Optionen und Enum-Werte, liest aber keine Konfiguration oder Tokens. `docs llms` erzeugt die kurze deutsche Agent-Anleitung, `--full` ergänzt den vollständigen Katalog. Die eingecheckten Dateien [llms.txt](llms.txt) und [llms-full.txt](llms-full.txt) werden mit `node apps/cli/scripts/docs.mjs` aus Metadaten regeneriert.

### Benannte Kontexte und Herkunft

```sh
openfibu context add dev --url http://localhost:3020 --scope local
openfibu context use dev --scope local
openfibu context list --json
openfibu context show --json
openfibu context show dev --scope local --json
openfibu contact list --context dev --json
openfibu context remove dev --scope local
```

Kontexte enthalten nur `{"name":{"instance":"https://…"}}`, niemals Tokens. Lokal liegen sie in `./.accounting/contexts.json`, global in `~/.config/openfibu/contexts.json`. Add, use und remove benötigen ausdrücklich `--scope local|global`. Ohne Scope lesen list und benannte show beide Stores; bei gleichen Namen gewinnt lokal. `--scope` schränkt diese Leseoperationen ein. Doppelte Namen im selben Scope sind ein Fehler, kein stilles Überschreiben.

`context use` speichert `context` in der Konfiguration des gewählten Scopes und entfernt dort eine bisherige `instance`. Ein aktiver Kontext wird ausschließlich im eigenen Scope aufgelöst; ein fehlender Kontext scheitert ohne Fallback. Gleichzeitiges `instance` und `context` in derselben Datei ist ein Konflikt. `context use` oder das bisherige `config set instance <url>` lösen ihn ausdrücklich auf. `context remove` entfernt eine passende aktive Auswahl desselben Scopes, aber keine Tokens. Danach gilt wieder die normale Auswahlsuche.

Ohne expliziten Kontext bleibt die Reihenfolge `--instance > ACCOUNTING_INSTANCE > lokale Auswahl > globale Auswahl`. `--context` ist eine explizite Auswahl vor der Umgebung. **`--context` zusammen mit `--instance` ist verboten.** Entwicklungs- und Testagents verwenden ausschließlich lokale Instanzen gemäß AGENTS.md, niemals Produktion. Die frühere gehostete Smoke-Umgebung wurde entfernt. Tokens bleiben hostbasiert im bisherigen lokalen/globalen `instances.json`, lokal vor global; Kontextwechsel kopieren keine Schlüssel. `auth login --context dev --token-file <datei>` speichert einen geprüften Schlüssel im bisherigen lokalen/globalen Credential-Store, ohne die persistente Kontextauswahl zu ändern.

`config get --json` und `context show --json` liefern die aufgelöste URL, `source` und gegebenenfalls Kontext, Scope und Quelldatei. Sources sind `flag`, `context-flag`, `environment`, `local`, `global`, `local-context`, `global-context` oder `none`. Benanntes `context show <name>` verwendet `context-name`.

`doctor --json` ändert keine Konfigurationsdatei und sendet ausschließlich GET `/health` sowie bei gespeichertem Token GET `/v1/stats`. Es berichtet URL, Auswahlherkunft, Health und Tokenherkunft. Tokenzustände sind `missing`, `valid`, `invalid` bei 401, `forbidden` bei 403 und `unknown` bei anderen Fehlern. 403 kann fehlende Berechtigung bedeuten, nicht notwendig einen ungültigen Token. Keine Scopes oder Benutzeridentitäten werden erfunden. Diagnosebefunde selbst sind ein erfolgreicher Bericht mit Exit 0; ungültige Optionen/Konfiguration sind weiterhin Fehler mit Exit 1. Ohne URL lautet Health `unconfigured`.

### Sichere Token-Eingabe und Transport

Bevorzugt `auth login --token-stdin` mit einer Pipe aus einem Secret-Manager oder `auth login --token-file <datei>`. Genau eine Quelle aus `--token`, `--token-stdin`, `--token-file` ist erlaubt. Die Datei muss dem aktuellen Benutzer gehören, regulär und privat sein, ohne Symlink und ohne Gruppen-/Fremdrechte. Pipe und Datei erlauben genau einen abschließenden LF oder CRLF. Weitere Zeilen, Leerzeichen und Großbuchstaben werden nicht normalisiert, sondern abgelehnt. Keine interaktive Terminaleingabe und keine Tokenausgabe. Das bisherige `--token` bleibt kompatibel, ist wegen Shell-Historie und Prozessliste aber nicht empfohlen.

`--debug` ist eine boolesche globale Option. Sichere Transportdiagnose erscheint nur auf stderr als JSON-Zeilen mit Methode, Origin, Dauer, Status und Ergebnis, ohne Pfade, Querys, Header oder Payloads. Bei `--json --debug` können vor dem normalen Fehlerobjekt zusätzliche Diagnosezeilen stehen. `--timeout-ms <positive Ganzzahl>` akzeptiert 1 bis 2147483647 Millisekunden und überschreibt die Zeitgrenze einschließlich Antwortbody, Upload, Download und Health. Kein automatischer Retry und kein globales `--format`; das bestehende `report account-statement --format csv|json` bleibt lokal für diesen Befehl.


`--instance` und `--json` dürfen vor, zwischen oder nach Befehlen stehen. Die Reihenfolge der Instanzauflösung ist `--instance`, `ACCOUNTING_INSTANCE`, `./.accounting/accounting.json`, `~/.config/openfibu/config.json`.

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
openfibu setup --display-name "Beispiel UG" --legal-name "Beispiel UG" \
  --street "Beispielstrasse 1" --zip 10115 --city Berlin \
  --bank-name "Geschäftskonto" --skr-account 1800 \
  --receipt-prefix B --invoice-prefix R --quote-prefix A
openfibu number-ranges list --json
openfibu number-ranges ensure --kind quote --year 2026 --prefix A
openfibu number-ranges next --kind receipt --json
openfibu asset-categories --json
```

Setup legt fehlende eigene Firma, Kategorien, Bankkonto und getrennte `receipt`-, `invoice`- und `quote`-Nummernkreise an. Es füllt keine fachlich unbekannten Pflichtangaben aus. Bei sequenzieller Wiederholung entstehen keine Duplikate. Es ist keine atomare, konkurrierende Einrichtungstransaktion. `ensure --year` berücksichtigt das Jahr; `next` ist ein GET-Peek und verbraucht selbst keine Nummer.

Firma und Person werden bei `contact add` und `contact update` verschachtelt gesendet. `--legal-name`, `--tax-id`, `--tax-number`, `--commercial-register`, `--managing-director`, `--registered-office`, `--iban` und `--bic` gehören zu `company_details`. `--logo-path` ist dagegen ein separater Dateiupload, kein JSON-Detailfeld. `--first-name`, `--last-name`, `--birth-date` und `--position` gehören zu `person_details`.

`--registered-office` überträgt den bestätigten Satzungssitz unverändert in `company_details.registered_office`, nicht aus der Postanschrift abgeleitet. `--managing-director` enthält die vollständigen Namen aller Geschäftsführer. `--commercial-register` bleibt das kombinierte Textfeld für Registergericht und tatsächlich erteilte Nummer. Leerzeichen und mehrzeilige Werte bleiben unverändert; `--registered-office=` sendet ausdrücklich einen leeren Wert. Fehlende Angaben werden nicht erfunden. Die CLI ergänzt oder entfernt weder `i.G.` noch andere Teile der Firmierung.

Achtung bei anderen `contact update`-Aufträgen: Mit einem Firmenfeld wird `company_details` vollständig ersetzt; mit einem Personenfeld wird `person_details` vollständig ersetzt. Ausgelassene Detailwerte werden gelöscht bzw. auf Standardwerte zurückgesetzt. Alle zu erhaltenden Steuer-, Bank- und übrigen Detailwerte ausdrücklich mitsenden. Ein bereits gespeichertes Logo erhält die API bei Firmenupdates ohne `logo_path`. Ohne Details-Flags bleibt das jeweilige Objekt unverändert. Vorher `contact show '<kontakt-id>' --json` prüfen und nachher erneut rücklesen; parallele Änderungen vermeiden. Die CLI führt kein automatisches GET/Merge/PUT aus.

### Unternehmensform und Beteiligte

```sh
openfibu legal-forms --json
openfibu company profile --json
# Vorschau, schreibt nichts:
openfibu company profile set --valid-from 2026-01-01 --legal-form ug --share-capital 1000 --dry-run
# Danach denselben Befehl ohne --dry-run. Beteiligte einzeln:
openfibu company partner add --role shareholder --name "Beispiel Person" --contribution 1000
# Leeres Unternehmen in einem Schritt:
openfibu company setup --file einrichtung.json
```

Regeln, Vorschläge und nötige Konten kommen aus der API. Ein Wechsel der Form ist ein neuer Stand mit neuem `--valid-from`.

### Firmenlogo hochladen

```sh
openfibu contact update --id '<eigener-firmenkontakt-id>' --logo-path ./logo.png --instance http://localhost:3020 --json
openfibu contact show --id '<eigener-firmenkontakt-id>' --instance http://localhost:3020 --json
```

`--logo-path` lädt die tatsächlichen PNG- oder JPEG-Bytes mit passendem MIME-Typ über `POST /v1/contacts/:id/logo` hoch. Der Kontakt muss `entity_type: company` und Typ `own` haben. Höchstens 2 MB sind erlaubt, also 2097152 Bytes. Die API prüft zusätzlich die Bildstruktur, höchstens 2048 Pixel je Seite und 4000000 Pixel insgesamt. PNG muss 8 Bit haben, ohne Interlacing oder Animation. Fehlende, unlesbare, zu große und fremde Dateiformate liefern eine verständliche Fehlermeldung. Beschädigte Bilder lehnt die API ab.

Den Logoauftrag nicht mit anderen Kontaktänderungen kombinieren. Die CLI lehnt solche Kombinationen vor dem Schreiben ab, statt Stammdaten zu leeren oder zwei teilweise erfolgreiche Änderungen auszuführen. Bei `contact add` erst ohne Logo anlegen, danach separat hochladen. Ein gespeicherter `invoice-logo:…`-Wert ist kein Dateipfad und wird nicht als Upload akzeptiert.

Ein reiner Logoauftrag sendet kein JSON-PUT. Register, Geschäftsführer, Satzungssitz, Steuer- und Bankfelder bleiben unverändert. Die CLI liest den Kontakt und `GET /v1/contacts/:id/logo` zurück, vergleicht die Firmendetails und prüft Dateilänge und SHA-256. Erst danach erscheint Erfolg mit Exit-Code 0; `--json` liefert den zurückgelesenen Kontakt mit `company_details.logo_path`. Dieselbe Datei kann erneut hochgeladen werden. Nach Timeout oder fehlgeschlagener Rücklesung nicht blind wiederholen, sondern zuerst denselben Kontakt und seine Logo-Bytes prüfen.

Neue Rechnungsentwürfe mit diesem Verkäufer übernehmen das Logo für ihre PDF-Vorschau. Bereits gespeicherte Rechnungssnapshots und archivierte Originale werden durch den Upload nicht verändert.

`invoice add` übernimmt automatisch genau einen geprüften eigenen Firmenkontakt, wenn `--seller-contact-id` fehlt. Mehrere eigene Firmen verlangen die bewusste Auswahl per `--seller-contact-id`. Ein manuelles Verkäufer-JSON ersetzt den geprüften Bezug nicht. Vor Ausstellung die übernommenen Daten prüfen. Änderungen am Kontakt verändern keine vorhandenen Rechnungssnapshots oder archivierten Originale.

Adress-Flags ersetzen die vollständige Adressliste durch genau eine Adresse. Für mehrere Adressen oder bewusstes Leeren dienen `--addresses '<JSON-Array>'`, `--types '<JSON-Array>'`, `--roles '<JSON-Array>'`. `[]` leert die jeweilige Liste. JSON-Listen dürfen nicht mit deren einzelnen Flags kombiniert werden.

Anlagekonten und rechtliche Eignung sind explizite Eingaben für `asset add`: `--movable-asset true|false`, `--fixed-asset-coa-id`, `--depreciation-coa-id`, optional `--independently-usable`, `--declining-rate`. `asset depreciate --id <id> --year <jahr>` ruft die periodische AfA-Buchung auf.

## Buchungen, Originale und Berichte

- `booking entry add --id <kopf> --amount <eur> ...` legt ein Split-Kind an. `booking post` schreibt fest, `booking reverse --reason` storniert. Die API prüft Konten, Ausgleich und Perioden.
- `periods`, `period lock --period YYYY-MM`, `period unlock --period YYYY-MM --reason <grund>` decken die Periodenrouten ab.
- `document add <datei> --date YYYY-MM-DD` lädt Originalbytes hoch. Ohne Datum verwendet die CLI das lokale heutige Datum. `document download --id <id> --out <datei>` verwendet `/:id/file`, nicht die Metadatenroute.
- `invoice update` und `quote update` unterstützen Positionen, Snapshots, Lieferdatum, Käuferreferenz und Status. EUR-Werte und Positionsmengen bleiben Dezimalstrings. Finalisierung, Zahlung, Versand und Original-PDF/XML sind eigene Befehle.
- `report` deckt SuSa, Kontenblatt, Bilanz, GuV, gesetzliche Rücklage, Kontennachweis und Anlagenverzeichnis ab. `report account-statement --format csv` verlangt `--out`. EÜR, Dashboard, offene Posten und UStVA-Vorschau bleiben separate Berichte.
- `report statements --year YYYY` liest Bilanz und GuV in der Gliederung der Rechtsform, `report capital-accounts --year YYYY [--format csv --out <datei>]` die Kapitalkonten je Person.
- `appropriation preview --year YYYY` prüft die Ergebnisverwendung ohne zu schreiben. `appropriation add` bucht dieselben Angaben mit `--expected-fingerprint` und `--idempotency-key`, `appropriation reverse <id> --reason` nimmt alles zurück. `appropriations --year YYYY` listet sie.
- `export z3` speichert das vollständige GoBD-JSON-Bundle samt Manifest und Teilen.

`commands --json` zeigt den CLI-Befehlskatalog. Listen reichen `--page`, `--limit`, `--sort`, `--order`, `--search`, `--filters` weiter. Ob die API diese Optionen ausführt, muss am jeweiligen Endpunkt geprüft werden. Die CLI erfindet keine Paging-Ergebnisse und lädt nicht implizit alle Seiten.

## Steuerfälle, Vorsteuer und Stammkapital

Bei manuellen steuerpflichtigen Inlandsverkaufs-, Inlandskaufs- und RC-Buchungen bezeichnet `--amount` beziehungsweise `--amount-eur` die **Nettoquelle**. Die API erzeugt bei Festschreibung zusätzlich die tatsächlichen Steuerkomponenten. Bankimporte behalten den tatsächlichen Geldbetrag. Brutto nicht als Netto eingeben.

`booking tax-cases` liest ausschließlich `GET /v1/bookings/tax-cases`. Die Klartextanzeige nennt je Fall ID, Label, Unterfälle, zulässige Sätze, Vorsteuerbehandlungen und Pflichtfelder. Support für Erfassung, Festschreibung, Korrektur, UStVA und DATEV sowie `blocking_reason` stehen getrennt. `--json` liefert den vollständigen Katalog samt Modellversion und zusätzlichen Serverfeldern. Es gibt keine zweite festgeschriebene Fallliste in der CLI. Erfassungssupport ist keine Freigabe für Buchung, Meldung oder Export.

`booking add`, `booking update` und `booking entry add` übertragen dieselben getrennten Steuerangaben:

| CLI-Option | API-Feld | Eingabe |
| --- | --- | --- |
| `--tax-category` | `tax_category` | Fall-ID aus dem Katalog oder `null` für ungeklärt |
| `--tax-subcase` | `tax_subcase` | Konkrete Unterfall-ID oder `null` |
| `--tax-rate-status` | `tax_rate_status` | `known`, `not-applicable`, `unknown` |
| `--tax-rate` | `tax_rate` | Unveränderter Prozentstring oder `null` |
| `--input-tax-deduction` | `input_tax_deduction` | `deductible`, `not-deductible`, `to-apportion`, `not-applicable`, `unknown` |
| `--input-tax-deduction-percent` | `input_tax_deduction_percent` | Bestätigter Anteil als JSON-Zahl von 0 bis 100 oder `null` |
| `--input-tax-deduction-basis` | `input_tax_deduction_basis` | Bestätigte Grundlage oder `null` |
| `--input-tax-deduction-reason` | `input_tax_deduction_reason` | Begründung oder `null` |
| `--tax-context` | `tax_context` | JSON-Objekt mit fallabhängigen, vom Server validierten Angaben |
| `--posting-kind` | `posting_kind` | Technische Rolle `manual` oder ausdrücklich `payment` |

Nur das Literal `null` leert ein nullable Feld. Ausgelassene Update-Felder bleiben unberührt, auch beim Wechsel des Steuerfalls. `--tax-context '{}'` überträgt einen leeren Kontext; ein übergebenes Objekt ersetzt den Kontext ausdrücklich. Der Server prüft den vollständigen Zielzustand. Die CLI ergänzt weder Länder noch rechtliche Tatsachen, Kontometadaten oder steuerliche Freigaben.

`known` mit `--tax-rate 0` ist ein echter Nullsteuersatz. `not-applicable` und `unknown` benötigen dagegen `tax_rate: null`. Ein fehlender Satz wird nie als 0 angezeigt oder übertragen; 0.19 wird nicht zu 19 Prozent. `to-apportion` bleibt ohne bestätigten Anteil offen. Die CLI berechnet weder Reverse Charge noch Vorsteuer oder steuerliche Sonderfälle. `tax_model_version` und `tax_rule_version` sind ausschließlich Serverangaben, keine Schreiboptionen.

Neue Buchungen und Splits bleiben bis zur Periodensperre `draft`, auch mit beiden Konten. `--status posted` und der alte Einzelauftrag liefern `use_period_lock`, ohne zu schreiben. `posting_kind: payment` ersetzt keinen Steuerfall. `payment` und `exempt-review` werden als neue Fall-IDs abgewiesen; ungeklärt ist `tax_category: null`. Konten-, Beleg-, Perioden- und Fachprüfungen liegen bei der API.

### Inlandskauf ohne Umsatzsteuer, DATEV-Zuordnung 490

Der bestehende Fall `domestic-purchase` erfasst auch den belegten Inlandskauf ohne Umsatzsteuer und ohne Vorsteuerabzug. Die Kombination lautet `tax_rate_status: "not-applicable"`, `tax_rate: null`, `tax_amount: 0`, `input_tax_deduction: "not-deductible"`, `posting_kind: "manual"`. Der gewöhnliche Unterfall bleibt `ordinary` oder `null`. Kein sechster Kernfall, keine Kategorie `490` und kein fingierter Steuersatz `0`.

DATEV 490 bezeichnet ausschließlich die Exportzuordnung für bewusst keinen Vorsteuerabzug. Daraus folgt weder Umsatzsteuerfreiheit noch der Ausschluss von Reverse Charge. Ein bekannter Steuersatz von 7 oder 19 Prozent samt Steuerbetrag bleibt auch bei Nichtabzug erhalten. Tatsächliche RC-Fälle behalten ihren Steuerfall und ihre Steuerschuld. Konto, Anbieter oder Steuerbetrag 0 erlauben keine automatische Einordnung. Eine reine Kursdifferenz ist kein Inlandskauf. DATEV-Ausgaben bleiben insgesamt bis zur gesonderten Abnahme gesperrt.

Die folgenden Alternativen zeigen lokale Syntax, keinen Schreibauftrag. Nur eigene bestehende IDs und belegte Angaben einsetzen. Vorher den Serverkatalog und bei Änderungen denselben Entwurf lesen:

```sh
openfibu booking tax-cases --instance http://localhost:3020 --json
openfibu booking show '<entwurfs-id>' --instance http://localhost:3020 --json

# Neuer belegter Inlandskauf ohne Umsatzsteuer, Betrag vollständig auf der Hauptzeile
openfibu booking add --instance http://localhost:3020 \
  --type entry --date '<belegter-tag>' --amount '<belegter-eur-betrag>' \
  --coa '<sollkonto-id>' --counter-coa '<habenkonto-id>' --currency EUR \
  --document-id '<original-id>' --tax-category domestic-purchase --tax-subcase null \
  --tax-rate-status not-applicable --tax-rate null --tax-amount 0 \
  --input-tax-deduction not-deductible --posting-kind manual --json

# Alternativ einen tatsächlich falsch eingeordneten, bearbeitbaren Entwurf ändern
openfibu booking update '<entwurfs-id>' --instance http://localhost:3020 \
  --tax-category domestic-purchase --tax-subcase null \
  --tax-rate-status not-applicable --tax-rate null --tax-amount 0 \
  --input-tax-deduction not-deductible --input-tax-deduction-percent null \
  --input-tax-deduction-basis null --input-tax-deduction-reason null \
  --posting-kind manual --json

# Alternativ einen vorhandenen Bankkopf kontieren, keinen zweiten Zahlungsfluss anlegen
openfibu booking entry add '<bankkopf-id>' --instance http://localhost:3020 \
  --amount '<belegter-eur-betrag>' --coa '<sollkonto-id>' --counter-coa '<habenkonto-id>' \
  --document-id '<original-id>' --currency EUR \
  --tax-category domestic-purchase --tax-subcase ordinary \
  --tax-rate-status not-applicable --tax-rate null --tax-amount 0 \
  --input-tax-deduction not-deductible --posting-kind manual --json

openfibu booking show '<gespeicherte-entry-id>' --instance http://localhost:3020 --json
openfibu period preview --period '<YYYY-MM>' --instance http://localhost:3020 --json
```

`--tax-amount 0` sendet wie bisher `tax_amount_eur: "0"`; die API speichert den Steuerbetrag in Minor Units. Die CLI prüft bei der Rücklesung ausdrücklich `tax_amount: 0`, zusätzlich zu echtem JSON-`null`, Fall, Unterfall, Abzug und Rolle. Ausgelassene Update-Felder einschließlich `tax_context` bleiben unverändert. Nur fachlich unzutreffende Altangaben ausdrücklich leeren, nicht pauschal RC oder bekannte Umsatzsteuer entfernen.

Es gibt kein `booking --dry-run`. `booking show` liest nur, `period preview` prüft den vollständigen Periodenumfang ohne Schreiben. Die Vorschau ist kein Payload-Test für einen noch ungespeicherten Entwurf. Add, Update und Split schreiben Entwürfe; sie sperren keine Periode und erzeugen keine DATEV-Freigabe. Festgeschriebenes nur über den vorgesehenen Korrekturweg ändern.

### Belegte Stammkapitalvorgänge

Kapitalentstehung und tatsächliche Einzahlung sind wirtschaftlich getrennt. Das folgende Beispiel enthält Platzhalter und ist kein Auftrag für Testbuchungen oder Produktion:

```sh
openfibu booking tax-cases --json
openfibu skr --framework 04 --search 1298 --json
openfibu skr --framework 04 --search 2900 --json
openfibu booking add --type entry --date '<tatsaechlicher-tag>' --amount '<belegter-eur-betrag>' \
  --coa '<eigene-konto-id-1298>' --counter-coa '<eigene-konto-id-2900>' \
  --tax-category non-taxable-outside-exchange --tax-subcase share-capital-contribution \
  --tax-rate-status not-applicable --tax-rate null --tax-amount 0 \
  --input-tax-deduction not-applicable --input-tax-deduction-percent null \
  --input-tax-deduction-basis null --input-tax-deduction-reason null \
  --tax-context '{}' --posting-kind manual --currency EUR \
  --status draft --document-id '<original-id>' --json
openfibu booking show '<buchungs-id>' --json
```

Die spätere Einzahlung Soll 1800 an Haben 1298 verwendet denselben fachlichen Unterfall und `--posting-kind payment`. Einen vorhandenen Bankkopf über `booking entry add --id '<bankkopf-id>'` kontieren, nicht einen zweiten Bankeingang oder eine zusätzliche freie Zahlung anlegen. Für beide Vorgänge die tatsächlichen Konto-IDs und Originalnachweise verwenden. Nicht aus Betrag, Konto oder Steuerbetrag 0 auf den Sachverhalt schließen. Festschreibung erfolgt ausschließlich über `period preview` und den getrennten ausdrücklichen Auftrag `period lock`.

### Realisierte Kursdifferenzen

Wird eine Fremdwährungsrechnung in EUR beglichen, weicht der Bankbetrag vom gebuchten EUR-Betrag des Postens ab. Die Differenz ist kein Leistungsaustausch, keine Bankgebühr und kein Einkauf. Sie wird als eigener Bank-Split neben der Zahlung erfasst. Platzhalter, kein Auftrag für Testbuchungen oder Produktion:

```sh
openfibu skr --framework 04 --search 6880 --json
openfibu booking entry add --id '<bankkopf-id>' --amount '<belegte-differenz-eur>' \
  --coa '<eigene-konto-id-6880>' --counter-coa '<eigene-bankkonto-id>' \
  --tax-category non-taxable-outside-exchange --tax-subcase realized-exchange-difference \
  --tax-rate-status not-applicable --tax-rate null --tax-amount 0 \
  --input-tax-deduction not-applicable --input-tax-deduction-percent null \
  --input-tax-deduction-basis null --input-tax-deduction-reason null \
  --tax-context '{}' --posting-kind manual --document-id '<original-id>' --json
```

Ein Kursgewinn bucht Soll Bank an Haben 4840. Ein Bank-Split muss dieselbe Richtung wie die Kontobewegung haben (`bank_direction_mismatch`). Ein Gewinn bei einer ausgehenden Zahlung oder ein Verlust bei einem Zahlungseingang wird deshalb ohne Bankkopf gegen das Personen- oder Verbindlichkeitskonto gebucht, zum Beispiel Soll 3300 an Haben 4840. Gegenkonto darf Bank (18xx), Geldtransit 1360, Verrechnung 1460, Verbindlichkeiten 3300 oder ein Personenkonto sein. Die Kursdifferenz erscheint nicht in der UStVA. Andere Steuerfälle auf 4840/6880 werden mit `exchange_difference_account_reserved` abgelehnt.

### Verein, Stiftung, Genossenschaft, WEG und öffentliche Hand

Welche Befehle etwas liefern, entscheidet das Unternehmensprofil. Ohne passende Rechtsform antwortet der Server mit 409.

```sh
openfibu sphere bookings --sphere unassigned            # Buchungen ohne Bereich, mit Vorschlag
openfibu sphere assign --booking-ids '<id>,<id>' --sphere purpose
openfibu sphere report --year 2026 --format pdf --out ./kassenbericht.pdf
openfibu reserve add --year 2026 --kind free --amount 1200
openfibu donation candidates --year 2026
openfibu donation add --file ./spende.json              # Entwurf
openfibu donation issue --id '<id>'                     # Nummer, Inhalt und PDF stehen fest
openfibu fee add --kind membership --from 2026-01-01 --to 2026-12-31 --due-on 2026-01-31
openfibu fee post --id '<id>'
openfibu fee pay --id '<id>' --item-ids '<id>' --coa-id '<bankkonto-id>' --paid-on 2026-02-01
openfibu plan proposal --kind budget --year 2027
openfibu plan add --kind budget --year 2027 --file ./plan.json
openfibu plan resolve --id '<id>' --resolved-on 2026-11-20
openfibu public-business --year 2026
```

Vereine und Stiftungen ohne Gemeinnützigkeit haben ohne Bilanz drei Bereiche: `ideal`, `assets` und `business`. Zinsen gehören dort auf 7100, Miete auf 4860, einbehaltene Steuer auf 7630 und 7633. Fehlt sie, schlägt `openfibu closing proposals` sie vor, `openfibu closing book` legt den Entwurf an. Der Abschluss läuft wie bei allen über `openfibu closing year`.

Beiträge, Spenden, Zuschüsse und Hausgeld ohne Gegenleistung haben den Unterfall `member-contribution` (Haben 4090 bis 4095, Steuer 0). `--sphere` setzt den Bereich schon bei `booking add` und `booking entry add`.

### Sonstige nicht steuerbare Vorgänge

Geld ohne Leistungsaustausch, etwa eine Testüberweisung zur Kontoverifizierung, echter Schadensersatz oder eine Erstattung ohne Leistungsbezug, ist `non-taxable-outside-exchange` mit `tax_subcase: 'other-non-exchange'`. Pflicht ist `tax_context.reason`, eine Begründung von mindestens 10 Zeichen, warum kein Leistungsaustausch vorliegt. Ohne sie lehnt die API das Schreiben mit 422 `other_non_exchange_reason_required` ab. Platzhalter, kein Auftrag für Testbuchungen oder Produktion:

```sh
openfibu booking update --id '<split-id>' \
  --tax-category non-taxable-outside-exchange --tax-subcase other-non-exchange \
  --tax-rate-status not-applicable --tax-rate null --tax-amount 0 \
  --input-tax-deduction not-applicable \
  --tax-context '{"reason":"Testüberweisung zur Kontoverifizierung, kein Entgelt für eine Leistung"}' \
  --posting-kind manual --json
```

Zulässig sind manuelle EUR-Buchungen im SKR04: Ertrag Soll Bank (18xx), Geldtransit 1360, Verrechnung 1460 oder Personenkonto an Haben 4830, 4835, 4837, 4839 oder 4970, Aufwand Soll 6300 an Haben eines dieser Konten. Umsatzerlöskonten, 4836, Anlagenverkäufe, Zinsen und Einkaufsaufwand blockieren mit `invalid_other_non_exchange`. Entgeltminderungen, Erstattungen eines Einkaufs, Zuschüsse und ungeklärte Eingänge gehören nicht hierher; ungeklärte Vorgänge bleiben `tax_category: null`. Keine UStVA-, ZM- oder DATEV-Wirkung.

### Rücklesung und Journal

Nach Create, Update und Split liest die CLI automatisch die konkrete Buchung über `GET /v1/bookings/:id`. Sie vergleicht die Steuerangaben mit Auftrag und Schreibantwort, einschließlich `null`, Prozentwerten, Kontextobjekt, Rolle und serverseitigen Modell-/Regelversionen. Bei Splits muss die gelesene `parent_booking_id` zum gewählten Kopf passen. Storno liest sowohl Gegenbuchung als auch Ursprung und prüft die gegenseitigen Verweise. Erst bestätigte Rücklesung erzeugt Erfolgsausgabe; `--json` liefert das vollständige zurückgelesene API-Objekt. Bei fehlenden Feldern, abweichendem Zustand oder einem Lesefehler erscheint keine Erfolgsausgabe. Eine fehlgeschlagene Rücklesung nimmt einen bereits erfolgten Schreibvorgang nicht zurück. Vor einer Wiederholung zuerst lesen, niemals blind erneut schreiben.

`booking show` samt Splits, `bookings` und Kontierungsvorschläge zeigen Steuerfall, Unterfall, Satzstatus, Steuersatz, Vorsteuerbehandlung, Anteil, Grundlage, Begründung, Kontext, Rolle und Versionen getrennt. Fehlende Metadaten bleiben sichtbar unbekannt. Historische Klassifikationsentscheidungen werden getrennt von der ursprünglichen Kategorie gelesen, nicht als Neuanlageweg verwendet.

```sh
openfibu booking journal --lifecycle draft --from 2026-01-01 --to 2026-12-31 --page 1 --limit 25 --json
openfibu booking journal --sort booking_date --direction desc --json
openfibu booking journal show '<entry-id>' --json
```

Die Journalabfragen verwenden die bestehenden Endpunkte `/v1/bookings/journal` und `/v1/bookings/journal/:id`. Antworten bleiben unverändert, einschließlich aller Steuerfelder, Konten, Originalverweise, Pagination, Jahre, Historie und Blocker. Nur Journal-Entries, keine Bankköpfe oder zusätzliche berechnete Steuerzeilen. Der aktive Lebenszyklus und Filter enthält ausschließlich `draft`, `posted`, `reversed`. Bankzuordnung, `journal_status` und der kompatible Anzeigestatus `open|linked|ok` bleiben davon getrennt.

Rechnungspositionen behalten ihren bestehenden Prozent- und SCALE=4-Vertrag. `invoice show --json` und Vorlagenrücklesung behalten zusätzliche Servermetadaten. Beim Kopieren in eine neue Vorlage oder einen Rechnungsentwurf werden serverseitige Buchungs-/Steuermetadaten nicht als frei gewählte Steuerwirkung mitgeschrieben. Das bestehende Positionsfeld `tax_rate` und seine Nullwerte bleiben erhalten. Keine neue Steuerfinalisierung durch bloße Metadatenübernahme.

## Periodensperre

```sh
openfibu period preview --period 2026-01 --instance http://localhost:3020 --json
# Vorschau prüfen und vollständigen Auftrag samt Schlüssel vor POST aufbewahren.
openfibu period lock --period 2026-01 \
  --expected-fingerprint '<exakte-64-kleine-hexzeichen-aus-vorschau>' \
  --idempotency-key '<aufbewahrte-uuid>' --instance http://localhost:3020 --json
openfibu period lock-command --period 2026-01 \
  --idempotency-key '<dieselbe-uuid>' --instance http://localhost:3020 --json
```

`period preview` ruft ausschließlich `GET /v1/periods/:period/lock-preview` auf. Auswahl sind alle aktiven Entry-Entwürfe, deren Buchungsmonat **oder effektiver Steuermonat** zur Periode gehört. Effektives Steuerdatum ist `tax_date ?? booking_date`. Daher gehören auch Buchungen anderer Monate zur Auswahl. Ausgabe enthält beide Daten, exakte IDs, Fingerprint, Steuerkomponenten, Blocker und Warnungen unverändert.

`period lock` sendet ausschließlich den ausdrücklich bestätigten Auftrag an `POST /v1/periods/:period/lock-commit`: `{version:"period-lock-v1",expected_fingerprint,idempotency_key,note?}`. Fingerprint bleibt exakt erhalten, Schlüssel muss eine UUID sein, Notiz höchstens 500 Zeichen. Keine automatische Vorschau, kein automatisches Commit aus einem Lesebefehl, kein Retry. Owner erforderlich, Tokens brauchen `write` und `admin`; für Vorschau/Rücklesung `read` und `admin`. Für die Rücklesung nach Commit sind daher ebenfalls Leserechte erforderlich.

Nach Commit liest die CLI `GET /v1/periods/:period/lock-commands/:key`, prüft Version, Periode, exakte IDs, `committed`, aktuellen Sperrzustand gegen `GET /v1/periods` sowie jede betroffene Zeile über `GET /v1/bookings/journal/:id` als `posted` oder `reversed`. Erst danach erscheint der gelesene Auftrag auf stdout. Fehler ergeben keine Erfolgsausgabe. Ein Lesefehler rollt keinen bereits gespeicherten Auftrag zurück. Bei unklarem Ausgang genau `period lock-command` mit derselben Periode und demselben Schlüssel lesen. `null` beweist nicht, dass ein laufender Auftrag gescheitert ist. Payload und Schlüssel behalten; niemals automatisch mit neuem Schlüssel wiederholen.

`committed:true` bezeichnet den historischen Auftrag, `locked` den aktuellen Zustand. Nach `period unlock --period YYYY-MM --reason '<belegte-begründung>'` kann deshalb `locked:false` zurückkommen. Replay sperrt nicht erneut und bucht keine späteren Ergänzungen. Dafür sind neue Vorschau und neuer Schlüssel nötig. Entsperren ändert keine bestehenden Journalzeilen.

Alle neuen Journalbuchungen aus Rechnungen, Zahlungen, Korrekturen, Erstattungen, Monatsleistungen, Anlagen und Gegenbuchungen bleiben bis zur Periodensperre Entwürfe. Generierte Quellbuchungen bleiben geschützt, nicht frei editierbar. Historische Antworten und Versionen bleiben unverändert; aus einer erfolgreichen Quelloperation folgt keine Festschreibung. Periodensperre ist kein Jahresabschluss, keine Einreichung oder Bestätigung rechtlicher Vollständigkeit.

## Jahresabschluss

Mit Bilanz und ohne (EÜR, Vereine, Eigentümergemeinschaft). Enden im selben Jahr mehrere Geschäftsjahre, wählt `--ends-on YYYY-MM-DD` eines über seinen letzten Tag. `next` nennt immer den nächsten Schritt, `signature` was zu unterschreiben ist (`null`: nichts).

```sh
openfibu closing year --year 2026 --json
openfibu closing questions --year 2026
openfibu closing answer --year 2026 --answers '{"employees":0,"gifts":false}'
openfibu closing input --year 2026 --kind deferrals --data '{"items":[]}'
openfibu closing item --year 2026 --key bank --status done --fingerprint <aus closing year>
openfibu closing proposals --year 2026
openfibu closing book --year 2026 --key <vorschlag>
openfibu closing add --year 2026 --reason "Jahresabschluss"
openfibu closing ebilanz --year 2026
openfibu closing ebilanz check --year 2026
openfibu closing file --year 2026 --name openfibu-ebilanz-2026.xbrl --out ebilanz.xbrl
openfibu closing file <id> --name jahresabschluss.pdf --out jahresabschluss.pdf
openfibu closing event add <id> --type approved_preparation --document-id <unterschriebenes-pdf> --reference "JA 2026" --note "Unterschrieben"
openfibu closing submit <id> --package corporate_tax --submitted-on 2027-03-12 --document-id <protokoll>
openfibu closing submissions --year 2026
```

Ohne Bilanz (`"kind":"cash"`) gibt es keine Vorschläge und keine Abschlussbuchungen, dafür Angaben ohne Zahlung und die Verteilung:

```sh
openfibu closing input --year 2026 --kind euer_lines --data '{"items":[{"key":"home_office_days","amount":600}]}'
openfibu closing input --year 2026 --kind partner_amounts --data '{"items":[{"partner_id":"<uuid>","prior":6000,"special":0,"share":null}]}'
```

`closing book` legt nur einen Entwurf an. Festgeschrieben wird mit `period preview` und `period lock`. Beträge in `--answers` und `--data` sind EUR, Beträge in der Ausgabe Minor-Units. Eine leere Liste heißt: es gibt keine. Vor `submission_ready: true` ist nichts zum Einreichen bereit. Eine Korrektur ist ein neuer Stand mit `--replaces-id`; danach alle nötigen Mappen erneut festhalten. Die CLI sendet nichts an Behörden. `closing ebilanz` zeigt die E-Bilanz mit Konten, Fehlern und früheren Sendungen (`--report opening` für die Eröffnungsbilanz), `closing ebilanz check` prüft sie mit ERiC, ohne zu senden. Ohne `ERIC_HOME` und `ELSTER_MANUFACTURER_ID` auf dem Server antwortet die Prüfung mit `409 ebilanz_sending_not_set_up`. Senden kann nur der Inhaber im Browser mit Zertifikat und PIN; ein Token bekommt `403 session_required`. `closing --help` erklärt jeden Schritt.

## Abschlussvorbereitung

Ohne geführten Abschluss, zum Beispiel ohne Unternehmensprofil:

```sh
openfibu closecalc --year 2025 --json
openfibu closings --year 2025 --page 1 --limit 25 --json
openfibu closing add --year 2025 --reason "Vorbereitung zur Prüfung" --json
openfibu closing show <paket-uuid> --json
openfibu closing original <paket-uuid> --document-id <original-uuid> --out original.pdf
```

`closecalc`, auch `closing calculate`, liest die tatsächlichen API-Berichte für Eröffnungs-SuSa zum Vorjahresende, End-SuSa, Bilanz, GuV, Rücklage und Anlagenverzeichnis. Es gibt keinen separaten Preview-Endpunkt im Abschlussvertrag. Die CLI sammelt deshalb sechs GET-Antworten unverändert unter `reports`. Das Ergebnis ist ausdrücklich `atomic_snapshot: false`, `completed_hgb: false`, `submission_ready: false`. Es erzeugt kein Paket, keine Buchung und keine Freigabe. Wenn eine Abfrage scheitert, bleibt stdout leer. Für den unveränderlichen, transaktional erfassten Paketstand dient `closing add`.

`closing package` ist ein Alias für `closing add`; `closing list` für `closings`; `closing get` für `closing show`. Die Liste unterstützt nur `--year`, `--page` und `--limit`. Abruf und Erstellung geben das vollständige API-Objekt einschließlich Entscheidungen, Ereignissen, Hashes, Originalmanifest und Blockern aus.

Pakete brauchen `--year` als Kalenderjahr 1900 bis 9998 und `--reason`. Eine Folgeversion benötigt `--replaces-id <unmittelbare-vorgänger-uuid>`. `--decisions '<JSON-Array>'` enthält ausschließlich Objekte mit `kind`, `document_id`, `note` und optional `amount`. Unterstützt sind `fiscal_basis`, `opening`, `carryforward`, `result`, `reserve`, `notes`, `tax_reconciliation`, `reconciliations`. Doppelte Arten, unbekannte Felder oder unsichere Beträge werden vor HTTP abgelehnt. `amount` ist eine sichere ganzzahlige SCALE=4-Minor-Unit-Zahl, kein EUR-String. Ohne Entscheidungen wird explizit `[]` gesendet, fehlende Nachweise bleiben API-Blocker.

`closing event add <paket-uuid> --type approved_preparation|rejected --document-id <original-uuid> --reference <referenz> --note <notiz>` dokumentiert genau eine Eigentümerentscheidung. `approved_preparation` ist kein fertiger HGB-Abschluss, keine rechtliche Freigabe und keine Steuerübermittlung. `closing_blocked` bleibt Exit 1, mit `blocking_issues` auf JSON-stderr. Mitgelieferte `warning_issues` bleiben getrennte nicht blockierende Hinweise; beide Listen geben nur `code`, `action` und stringförmige `ids` weiter. Andere interne Fehlerfelder wie Dateipfade werden nicht kopiert. Veraltete Versionen und fehlende Nachweise werden nicht lokal übergangen.

`closing original` verlangt die Paket-ID, `--document-id` und `--out`. Es speichert die eingefrorenen Bytes erst nach Abgleich mit `X-Content-SHA256`. Fehlender/falscher Hash oder HTTP-Fehler lassen eine bestehende Zieldatei unverändert. Die CLI erzeugt das Original nicht neu. Lesen erfordert `read`; Paket- und Ereignisschreiben erfordern Eigentümerrolle und bei Tokens beide Scopes `write` und `admin`. Die CLI ergänzt keine Scopes und wechselt keine Identität.

## ZUGFeRD ausstellen und Originale herunterladen

ZUGFeRD enthält die strukturierten Rechnungsdaten als CII-XML im Hybrid-PDF. Die Formatwahl gehört zur Ausstellung, nicht zu `invoice add` oder `invoice update`. Ein bestehender Entwurf verwendet denselben Finalisierungsweg wie XRechnung und PDF:

```sh
openfibu invoice show '<rechnungs-uuid>' --json
openfibu invoice finalize '<rechnungs-uuid>' --format zugferd --json
openfibu invoice show '<rechnungs-uuid>' --json
openfibu invoice pdf '<rechnungs-uuid>' --out ./rechnung.pdf --json
openfibu invoice xml '<rechnungs-uuid>' --out ./factur-x.xml --json
```

Das Beispiel beschreibt einen ausdrücklichen Ausstellungsauftrag, keinen Versand. Vorher Zielinstanz mit `context show` prüfen und tatsächliche Rechnungsdaten kontrollieren. Nachher `invoice_format: "zugferd"`, Nummer und Status derselben ID zurücklesen. `--invoice-format zugferd` ist gleichwertig zu `--format zugferd`; beide Optionen gemeinsam sind unzulässig. Ohne Formatwahl gilt das gespeicherte Format des Entwurfs: neue Entwürfe tragen ZUGFeRD, ältere XRechnung. PDF und XRechnung bleiben wählbar.

Alternativ kann `invoice send '<entwurfs-uuid>' --invoice-format zugferd --confirm-send --idempotency-key '<versand-uuid>'` den Entwurf ausstellen und den Versand ausdrücklich beauftragen. Bereits ausgestellte Originale ohne Formatflags senden. Eine andere Formatwahl liefert `invoice_format_locked`. Ein Providerfehler kann die Rechnung bereits ausgestellt hinterlassen. Bei unklarem Ausgang zuerst dieselbe Rechnung zurücklesen, Schlüssel und Payload behalten und nicht automatisch wiederholen. Provider-Annahme ist kein Zustellnachweis.

Der unterstützte ZUGFeRD-Umfang ist EN 16931 für gewöhnliche inländische Rechnungen mit Verkäufer und Käufer in DE, EUR und 7 % oder 19 % Umsatzsteuer. Vollständige Pflichtangaben einschließlich Verkäufer-Steuerkennung bleiben nötig; eine Leitweg-ID ist nicht erforderlich. ZUGFeRD und XRechnung bilden Positionstitel und -beschreibung, Positions- und Gesamtrabatt, Betreff, Einleitung, Schlusstext, Skonto, Ansprechperson, Kostenstelle, Referenz oder Leitweg-ID, Adresszusatz und Zahlungsart ab. Gesperrt bleiben Fremdwährungen, andere Steuerregeln, 0 %, Kreditkarte, Online-Zahlung, Verrechnung, Scheck und Lastschrift bei XRechnung (`422 invoice_required_fields`, `requirement: format`). Angebote, der besondere Monatsleistungsweg mit `--monthly-services` und `--pending-tax` laufen nicht über ZUGFeRD. `--business-case domestic-standard` und `--recipient-consent` gehören ausschließlich zum reinen PDF-Weg. `--force` ersetzt keine XML-Pflichtangaben und schaltet keine Formatprüfung aus.

### EU-Reverse-Charge-Rechnung (sonstige B2B-Leistung)

```sh
openfibu invoice finalize '<rechnungs-uuid>' --format zugferd --business-case eu-reverse-charge --json
openfibu invoice finalize '<rechnungs-uuid>' --format pdf --business-case eu-reverse-charge --json
```

Für sonstige Leistungen an Unternehmer in einem anderen EU-Staat (§ 3a Abs. 2 UStG, Steuerschuld beim Empfänger nach § 13b UStG). Die Wahl ist ausdrücklich und wird nie aus Land, Kundenname oder 0 % abgeleitet. Pflicht sind die USt-IdNr. des Leistenden (`DE` plus neun Ziffern), ein Empfänger in einem EU-Staat außer DE mit USt-IdNr. seines Staats (Griechenland `EL`), EUR und 0 % auf allen Positionen mit Befreiungs- bzw. Reverse-Charge-Hinweis an der Position oder in `document_settings.tax_exemption_reason`. Fehlt etwas, antwortet die API mit `400 eu_reverse_charge_requirements` und `issues[].path`; der Entwurf bleibt unverändert. Die Rechnung trägt den Vermerk „Steuerschuldnerschaft des Leistungsempfängers“ und die USt-IdNr. des Empfängers, ZUGFeRD mit Kategorie `AE` (`VATEX-EU-AE`). `document_settings.tax_regime` wird beim Ausstellen `reverse_charge_eu`. Nicht kombinierbar mit `--recipient-consent`, `--force`, `--pending-tax`, `--monthly-services` oder XRechnung. Die Forderung wird 10000 an 4336 im Steuerfall `eu-b2b-service` gebucht und erscheint im Leistungszeitraum in UStVA Kz 21 und in der ZM (`zm preview`), bei Soll- und Ist-Versteuerung. Zahlungen vor Leistungsende (`prepayment_requires_separate_workflow`) sowie Storno, Gutschrift und Rückzahlung solcher Rechnungen (`eu_reverse_charge_correction_unsupported`) sind noch nicht freigegeben.

`invoice pdf` lädt bei einer ausgestellten ZUGFeRD-Rechnung das unveränderte archivierte Hybrid-PDF über `/pdf`. `invoice xml` liest zuerst das Rechnungsformat und lädt ZUGFeRD-XML über `/zugferd-xml`, nicht über `/xrechnung`. XRechnungen behalten den bisherigen XML-Endpunkt. Reine PDF-Originale und unbekannte Formate liefern `invoice_format_not_supported`, ohne bestehende Dateien umzuwandeln oder nach Fehlern einen anderen Downloadweg zu versuchen. Bei Entwürfen bleibt `invoice pdf` eine gewöhnliche PDF-Vorschau und `invoice xml` die vorhandene XML-Vorschau, keine Ausstellung. Der historische Befehl `invoice correction xml` verwendet weiterhin `/correction/xrechnung` für das Korrektur-XML, auch bei einem ZUGFeRD-Storno.

## Gewöhnliche PDF-Rechnung ohne XRechnung

Der verbindliche Umfang steht in [INVOICE-TAX-SUPPLEMENTS.md](../../docs/INVOICE-TAX-SUPPLEMENTS.md). PDF ist ein eigener Normalweg, nicht nur der Sonderweg bei beantragter Steuernummer. Es werden weder XRechnung-XML noch Leitweg-ID oder KoSIT-Prüfung benötigt. Steuerkennung, Rechnungsdaten, Zustimmung und die unten beschriebenen fachlichen Grenzen bleiben geprüft.

`invoice add` und `invoice update` erfassen den Entwurf. `--items`, `--payment-terms` und `--document-settings` nehmen JSON entgegen. PDF wird erst beim `finalize` oder `send` ausdrücklich gewählt. Zustimmung nur nach tatsächlicher Zustimmung bestätigen, nicht aus E-Mail oder Anschrift ableiten. `invoice_format`, `pdf_business_case` und `pdf_recipient_consent` sind lesbare Ausstellungsdaten, keine add/update-Felder.

Ein vorhandener Entwurf lässt sich versioniert bearbeiten und als PDF ausstellen. Beispielsyntax, kein Versandauftrag. Platzhalter durch vorhandene IDs und eine eigene Versand-UUID ersetzen:

```sh
openfibu invoice update '<invoice-id>' --expected-version '<draft_version>' --notes '<notiz>' --json
openfibu invoice show '<invoice-id>' --json
openfibu invoice finalize '<invoice-id>' --invoice-format pdf \
  --business-case domestic-standard --recipient-consent true --json
openfibu invoice show '<invoice-id>' --json
openfibu invoice send '<invoice-id>' --confirm-send --idempotency-key '<versand-uuid>' --json
openfibu invoice show '<invoice-id>' --json
openfibu invoice pdf '<invoice-id>' --out original.pdf --json
```

Alternativ einen gewöhnlichen Entwurf direkt mit `invoice send '<invoice-id>' --invoice-format pdf --business-case domestic-standard --recipient-consent true --confirm-send --idempotency-key '<versand-uuid>' --json` ausstellen und senden. Der API-Body enthält `format:"pdf", business_case:"domestic-standard", recipient_consent:true` plus Versanddaten. Kein `--pending-tax` nötig. Ohne Formatwahl bleibt für Entwürfe XRechnung der Standard. Ein Providerfehler lässt die Rechnung ausgestellt, daher zuerst zurücklesen und nicht blind wiederholen. Ausgestellte Originale ohne Formatflags senden; eine abweichende Formatwahl liefert `409 invoice_format_locked`. Format und archivierte Bytes bleiben erhalten. Downloads versenden nichts, ein Entwurfs-PDF ist noch kein ausgestelltes Original.

### Leistungszeitpunkt im Entwurf

`--document-settings` übermittelt das JSON-Objekt unverändert. Unter `service_timing` unterstützt die API `{ "mode":"date" }` mit `--delivery-date`, `{ "mode":"range" }` mit `--service-period-start` und `--service-period-end`, `{ "mode":"month", "month":"YYYY-MM" }` oder `{ "mode":"issue_date" }`. `service_timing:null` entfernt die explizite Moduswahl. Gewünschte übrige Dokumenteinstellungen im JSON beibehalten. Bei Moduswechsel inaktive Wurzeldaten ausdrücklich mit `--delivery-date null`, `--service-period-start null` und `--service-period-end null` löschen. Positionszeiträume bleiben eigenständige Überschreibungen; die CLI erfindet und entfernt sie nicht. Ein Leistungsmonat bestätigt keinen Abschluss. Auch zukünftige Leistungsdaten sind möglich; Abrechnung vor Leistung ist keine Bestätigung der Erbringung. Weder Daten zurückdatieren noch einen anderen Modus wählen, um fehlende Tatsachen zu umgehen. `issue_date` nur ausdrücklich wählen, wenn Leistungs- und Rechnungsdatum tatsächlich übereinstimmen. Leere `required_field_issues` beweisen keine Finalisierbarkeit.

Vor einer Änderung `invoice show '<invoice-id>' --json` lesen. Die folgenden Befehle sind alternative Beispiele für einen bestehenden Entwurf, keine Folge von Reparaturen. Platzhalter durch bestätigte Angaben und die aktuelle `draft_version` ersetzen, übrige gewünschte Dokumenteinstellungen im JSON ergänzen. Der CLI-Adapter ändert keine bestehenden Daten ohne ausdrückliche Flags.

```sh
# Bestätigter einzelner Leistungstag
openfibu invoice update '<invoice-id>' --expected-version '<draft_version>' \
  --document-settings '{"service_timing":{"mode":"date"}}' \
  --delivery-date '<YYYY-MM-DD>' --service-period-start null --service-period-end null --json

# Bestätigter Leistungszeitraum
openfibu invoice update '<invoice-id>' --expected-version '<draft_version>' \
  --document-settings '{"service_timing":{"mode":"range"}}' \
  --delivery-date null --service-period-start '<YYYY-MM-DD>' --service-period-end '<YYYY-MM-DD>' --json

# Bestätigter Leistungsmonat, keine erfundenen exakten Leistungstage
openfibu invoice update '<invoice-id>' --expected-version '<draft_version>' \
  --document-settings '{"service_timing":{"mode":"month","month":"YYYY-MM"}}' \
  --delivery-date null --service-period-start null --service-period-end null --json

# Nur bei bestätigter Übereinstimmung mit dem bestehenden Rechnungsdatum
openfibu invoice update '<invoice-id>' --expected-version '<draft_version>' \
  --document-settings '{"service_timing":{"mode":"issue_date"}}' \
  --delivery-date null --service-period-start null --service-period-end null --json
```

Bei `missing_service_timing` oder Leistungsfeldern in `invoice_required_fields` nennt die Klartextausgabe die Korrekturmöglichkeiten. Für diese Fehler erhält `--json` den vollständigen Serverbody in `server_response`, zusätzlich zu den bisherigen Feldern `error`, `detail`, `status` und gegebenenfalls `stage` und `fields`. Die bestehende Token-Redaktion bleibt aktiv. Serverpfade, Codes und weitere Details auswerten; bei fehlenden tatsächlichen Angaben nachfragen. Nach einer ausdrücklichen Änderung dieselbe ID zurücklesen. Finalisierung und Versand bleiben getrennte Schreibaufträge.

`--json` liefert unveränderte API-Ergebnisse und strukturierte Fehler. `commands --json` dokumentiert die Optionen samt Typen. `invoice show` zeigt im Klartext Format, PDF-Geschäftsfall und Zustimmung. Fehlende Zustimmung wird nicht als Zustimmung dargestellt. Nach jedem Schreiben dieselbe ID zurücklesen.

Alternativ kann die Formatwahl erst ausdrücklich bei Finalisierung erfolgen. `--invoice-format xrechnung` sendet nur `{format:"xrechnung"}`. Der ausdrücklich gewählte PDF-Weg lautet:

```sh
openfibu invoice finalize '<invoice-id>' --invoice-format pdf \
  --business-case domestic-standard --recipient-consent true \
  --instance http://localhost:3020 --json
openfibu invoice show '<invoice-id>' --instance http://localhost:3020 --json
openfibu invoice pdf '<invoice-id>' --out original.pdf --instance http://localhost:3020
```

Die beiden Bestätigungen sind nur bei PDF zulässig und dort Pflicht. Der Payload ist exakt `{format:"pdf",business_case:"domestic-standard",recipient_consent:true}`. `--format` ist für `invoice finalize` eine Alternative zu `--invoice-format`, nie beide gemeinsam. Kein globales `--format`, keine PDF-Finalisierung von Quotes. Die API entscheidet über die Eignung; die CLI erfindet keine Zustimmung und keine steuerliche Freigabe.

Der Standardweg ohne `--monthly-services` unterstützt nur gewöhnliche inländische, abgeschlossene Leistungen in EUR mit 7 % oder 19 % Umsatzsteuer. Der Monatsweg oben erlaubt ausdrücklich vereinbarte laufende Monatsleistungen, aber nur EUR/19%/Soll/SKR04 mit belegten Bestätigungen. Aussteller und Käufer müssen in DE liegen; der Aussteller bestätigt Geschäftsfall und Zustimmung des Empfängers. Eine Anschrift oder ein Steuersatz allein genügt nicht. Ausgeschlossen sind §§ 3c, 6a und 13b UStG, grenzüberschreitende Umsätze, steuerfreie und Kleinunternehmerfälle, allgemeine Anzahlungen außerhalb des Monatswegs, Gutschriften, B2G und sonstige Sonderfälle.

Bei positiver Rechnungssumme bis einschließlich 250 EUR brutto dürfen beide Nummern fehlen. Dieser unterstützte Kleinbetrags-PDF-Weg bleibt auch nach 2026 möglich. Käufer, Leistungsdatum und übrige Rechnungsdaten bleiben Pflicht. Ab 250,01 EUR bleibt der Normalweg ohne Steuernummer oder USt-IdNr. mit `missing_seller_tax_id` gesperrt. Der ausdrückliche Owner-Auftrag mit `--force` und der belegte `--pending-tax`-Weg unten sind getrennte Wege für unvollständige Originale. Auch bei Kleinbeträgen müssen nichtleere Nummern die unterstützte Syntax erfüllen. Keine Platzhalter, private Steuer-ID oder künstliche Aufteilung. Den §33-Weg ohne `--pending-tax` verwenden.

Über 250 EUR unterstützt diese Version nur Leistungs- und Rechnungsdaten vom 01.01.2025 bis 31.12.2026 sowie tatsächliche Ausstellung/Übermittlung spätestens 31.12.2026. Die Verlängerung 2027 bei höchstens 800.000 EUR Vorjahresumsatz wird nicht automatisch angenommen. Nach Fristablauf bleiben archivierte Downloads möglich, neuer Versand des Standard-PDF-Wegs nicht. Ein Download ist kein Übermittlungsnachweis. Die API archiviert bei PDF kein unvollständiges XRechnung-XML; `invoice xml` meldet `invoice_format_not_supported`. Nicht implementierte wirtschaftliche PDF-Korrektur/Stornowege bleiben gesperrt.

### Ausdrücklicher Auftrag trotz fehlender Verkäufer-Steuerkennung

`invoice finalize --force` und `invoice send --force` für einen Entwurf übertragen zusätzlich `force:true`. Das ist eine ausdrückliche Owner-Entscheidung ausschließlich zur fehlenden eigenen Steuernummer oder USt-IdNr. Der Nutzerauftrag genügt für dieses Opt-in. Dafür sind weder Finanzamt, Antragsdatum, Referenz noch ein zusätzlicher Nachweis Pflicht. `--force` liefert selbst keinen Nachweis und keine gesetzliche Ausnahme. Es bestätigt weder einen Antrag noch abgeschlossene Leistungen oder Empfängerzustimmung. Keine solchen Angaben erfinden.

`--force` ist boolesch, auch `--force=true` ist möglich. Ohne Flag oder mit `--force=false` sendet die CLI kein `force`-Feld. Die Option gilt nur für diese beiden Befehle, nicht global, nicht bei `invoice add`, `invoice update` oder Quotes. Owner und Token-Scopes `write` und `admin` bleiben serverseitig Pflicht; Anmeldung und Rücklesung benötigen `read`. Der Katalog nennt diese bedingten Rechte, ohne sie für den gespeicherten Token zu behaupten.

Alle übrigen Pflicht-, Format-, Steuer-, Perioden- und Versandprüfungen bleiben aktiv. Ohne Formatwahl gilt das gespeicherte Format des Entwurfs (neue Entwürfe ZUGFeRD, ältere XRechnung); die XML-Validierung lässt sich mit `--force` nicht ausschalten. Bei tatsächlich fehlender Steuerkennung unterstützt die API den Override nur für PDF, sonst meldet sie `force_requires_pdf`. PDF-Geschäftsfall und tatsächliche Empfängerzustimmung bleiben getrennte, ehrliche Entscheidungen. Ein fehlgeschlagener Auftrag löst weder einen automatischen Force-Versuch noch einen Formatwechsel aus.

Alternative Syntaxbeispiele, kein Auftrag. Die PDF-Optionen nur wählen, wenn Geschäftsfall und tatsächliche Zustimmung vorliegen:

```sh
# Nur ausstellen, nicht senden
openfibu invoice finalize '<invoice-id>' --force --invoice-format pdf \
  --business-case domestic-standard --recipient-consent true \
  --instance http://localhost:3020 --json
openfibu invoice show '<invoice-id>' --instance http://localhost:3020 --json

# Alternativ einen Entwurf ausdrücklich ausstellen UND senden
openfibu invoice send '<entwurfs-id>' --force --invoice-format pdf \
  --business-case domestic-standard --recipient-consent true \
  --confirm-send --idempotency-key '<eigene-versand-uuid>' \
  --instance http://localhost:3020 --json
openfibu invoice show '<entwurfs-id>' --instance http://localhost:3020 --json
```

Der Finalisierungspayload ist `{format:"pdf",business_case:"domestic-standard",recipient_consent:true,force:true}`. Beim Entwurfsversand kommt der ausdrücklich angegebene `idempotency_key` samt optionalen Empfängern hinzu. Die API verlangt diese eigene UUID für den Versand des unvollständigen Originals. Die CLI verlangt bei Angabe des Schlüssels zusätzlich `--confirm-send`, die getrennte Versandentscheidung und kein Antrags- oder Leistungsnachweis. Die CLI erzeugt weder UUIDs noch `pending_tax`-Antragsdaten oder `monthly_services`-Bestätigungen. Bei Finalisierung ist `--force` nicht mit `--pending-tax`, dessen Antrags-/Zeitraumflags oder `--monthly-services` kombinierbar. Der bisherige Pending-Tax-Weg bleibt für tatsächlich belegte Antragsdaten bestehen, mit seinen eigenen Anforderungen.

Die API auditiert die Owner-Entscheidung und verfolgt eine fehlende Pflichtangabe als offene Ergänzung, `pending_tax.mode:"owner_force"` und `override_reason_code:"missing_seller_tax_id"`. Das sind keine Antragsdaten. Original, offene Ergänzung und Versandstatus mit `invoice show --json` getrennt zurücklesen. Eine formal unvollständige Rechnung wird durch `--force` nicht ordnungsgemäß. Keine Vorsteuerzusage, keine Fristverlängerung und kein frei gesetztes Erledigt-Flag. Ergänzung und deren Übermittlung bleiben eigene Aufträge. Provider-Annahme ist kein Zustellnachweis. Ausgestellte Originale werden mit `--force` weder umgeschrieben noch erneut freigegeben.

Nur `missing_seller_tax_id` oder der genaue gesetzliche Pflichtfeldfehler für `seller_snapshot.tax_number` bzw. `seller_snapshot.tax_id` bei Finalisierung/Versand erhalten den Hinweis auf diese Option. Käuferdaten, ungültige Nummern und andere Pflichtfelder erhalten keinen pauschalen Force-Hinweis. Bei unklarem Ausgang zuerst dieselbe ID auf derselben Instanz lesen, Schlüssel und vollständigen Payload behalten. Kein automatischer erneuter Schreib- oder Versandversuch.

### Sonderweg bei tatsächlich beantragter Steuernummer

Das Original bleibt **formal unvollständig**. Antrag und Bestätigungen ersetzen keine erteilte Nummer und sind keine behördliche oder steuerliche Freigabe. Beide Nummern müssen tatsächlich noch nicht erteilt und die Steuerfelder leer sein. Eine bereits erteilte eigene Steuernummer oder USt-IdNr. gehört in den Normalweg.

Ohne `--monthly-services` werden nur abgeschlossene Leistungen in EINEM bestätigten Kalendermonatszeitraum unterstützt. Alle Positionen müssen zu diesem Zeitraum gehören. Laufende Monate, Vorausabrechnungen, Anzahlungen und gemischte Leistungszeiträume sind ausgeschlossen, auch bei Kleinbeträgen. Keine vor Vollendung eingegangenen Zahlungen. Diese Produktgrenzen sind keine pauschalen gesetzlichen Verbote. Eine Abschlussbestätigung darf nicht fehlende Leistungs- oder Vorauszahlungslogik ersetzen. Daten nicht ändern, um eine laufende Leistung als abgeschlossen erscheinen zu lassen.

Im eigenständigen Einzelzeitraumweg gelten gewöhnlicher inländischer B2B-Umsatz, EUR, 7 % oder 19 %, Aussteller und Käufer DE. Leistungsvollendung in 2025/2026 und tatsächliche Ausstellung/Übermittlung in 2026. Die API prüft den heutigen Berliner Tag als `issue_date`, `delivery_date == service_period_end`, echte aufsteigende Datumswerte im selben Kalendermonat und Ende spätestens heute. `application_date` darf weder nach heute noch nach dem Ausstellungsdatum liegen. Die erste Sonderausstellung nach der kalendarischen Sechsmonatsfrist wird abgewiesen. Die CLI berechnet weder steuerliche Perioden noch serverseitige Fristen aus der Arbeitsplatzuhr.

Beispielsyntax, kein Auftrag für vorhandene Entwürfe. Platzhalter vor Verwendung durch geprüfte Tatsachen und eigene, dauerhaft aufbewahrte UUIDs ersetzen:

```sh
openfibu invoice finalize '<invoice-id>' --format pdf \
  --business-case domestic-standard --recipient-consent true --pending-tax \
  --application-date '<tatsaechlicher-antragstag-YYYY-MM-DD>' \
  --tax-office '<zustaendiges-finanzamt>' \
  --application-reference '<referenz-des-tatsaechlich-eingereichten-antrags>' \
  --confirm-application --confirm-incomplete \
  --service-period-start '<tatsaechlicher-beginn-YYYY-MM-DD>' \
  --service-period-end '<tatsaechliches-ende-YYYY-MM-DD>' \
  --confirm-completed-single-period --idempotency-key '<finalisierungsschluessel-uuid>' \
  --instance http://localhost:3020 --json
openfibu invoice show '<invoice-id>' --instance http://localhost:3020 --json
```

- `--confirm-application` bestätigt den tatsächlich eingereichten Antrag. Finanzamt braucht 3 bis 200 Zeichen, Referenz 3 bis 500 Zeichen, jeweils nicht nur Leerraum. Die Referenz ist kein Steuerfeld.
- `--confirm-incomplete` bestätigt Pflichtmangel, Ergänzungspflicht, Fristen und Kundenrisiko. Kunden können Berichtigung und gegebenenfalls Zurückhaltung der Zahlung verlangen, nicht zwingend nur des Steueranteils. Keine Vorsteuerzusage, Zahlungsgarantie oder Fristverlängerung.
- `--confirm-completed-single-period` bestätigt alle Positionen, tatsächliche Vollendung in dem einen Zeitraum und keine vorzeitigen Zahlungen. Die CLI setzt diese Flags nie automatisch. Bare Flags oder `=true` sind möglich, `false` ist keine Freigabe. `--recipient-consent true` bleibt die etablierte Schreibweise mit Wert.

Der API-Body enthält `format`, `business_case`, `recipient_consent` und genau dieses verschachtelte Objekt:

```json
{
  "pending_tax": {
    "application_date": "YYYY-MM-DD",
    "tax_office": "Finanzamt ...",
    "application_reference": "Referenz des eingereichten Antrags",
    "application_confirmed": true,
    "incomplete_invoice_confirmed": true,
    "service_period_start": "YYYY-MM-DD",
    "service_period_end": "YYYY-MM-DD",
    "completed_single_period_confirmed": true,
    "idempotency_key": "UUID"
  }
}
```

Die API bestimmt `accepted_at`, `accepted_by` und `completion_due_date`. Die CLI sendet keine frei gesetzten Erfolgsflags, Geldwerte oder Steuerperioden. Sonderfinalisierung und Versand benötigen Owner und beide Token-Scopes `write` und `admin`; `read` ist zusätzlich für Anmeldung und Rücklesung nötig. `commands --json` veröffentlicht bedingte Rechte unter `conditionalPermissions`, ohne diese für den vorhandenen Token zu behaupten.

Finalisierung versendet nichts. Nach einer Mutation den konkreten Eintrag auf derselben Instanz zurücklesen. Die CLI führt hier keine automatische GET-Rücklesung aus. Bei unklarem Ausgang zuerst `invoice show` lesen, Schlüssel und Payload beibehalten. Identische Wiederholung liefert dasselbe Original; anderer Payload oder Schlüssel kollidieren, keine neue Nummer oder Forderung. Keine still erzeugte UUID.

### Monatsleistungen und beantragte Steuernummer kombinieren

Eine Rechnung darf abgeschlossene und laufende Monatspositionen enthalten. Der zusätzliche Sonderweg bleibt auf Inland B2B, EUR, 19 %, Soll, SKR04 und den zulässigen PDF-Übergang in 2026 beschränkt. Er hebt weder Pflichtfelder noch Nachweise, Berechtigungen oder Periodensperren auf. Keine Freigabe für XRechnung oder allgemeine Projektabschläge. Das Original bleibt formal unvollständig; Kundenrechte, fehlende Vorsteuerzusage und konservative Mahnsperre gelten weiter.

Beispielsyntax ausschließlich für geprüfte lokale Testdaten. Alle Platzhalter durch die eigenen gespeicherten IDs, Nachweise und dauerhaft aufbewahrte UUIDs ersetzen:

```sh
openfibu invoice finalize '<rechnungs-uuid>' --format pdf \
  --business-case domestic-standard --recipient-consent true \
  --monthly-services '{"idempotency_key":"<monats-uuid>","domestic_monthly_service_confirmed":true,"separately_agreed_periods_confirmed":true,"evidence":{"document_id":"<vertragsbeleg-uuid>","reason":"Geprüfte gesonderte Monatsentgelte"},"completed_items":[{"item_id":"<august-position-uuid>","idempotency_key":"<abschluss-uuid>","evidence":{"document_id":"<abschlussbeleg-uuid>","reason":"Tatsächlicher Augustabschluss"}}]}' \
  --pending-tax --application-date '2026-09-01' \
  --tax-office 'Finanzamt Teststadt' --application-reference 'TEST-ANTRAG-MONATSABO' \
  --confirm-application --confirm-incomplete --idempotency-key '<pending-uuid>' \
  --instance http://localhost:3020 --json
openfibu invoice show '<rechnungs-uuid>' --instance http://localhost:3020
openfibu invoice service-ledger '<rechnungs-uuid>' --instance http://localhost:3020 --json
```

`--monthly-services` überträgt den gesamten vorhandenen Monatsauftrag unverändert. Der separate Pending-Auftrag enthält `service_scope: 'monthly_services'`, `application_date`, `tax_office`, `application_reference`, `application_confirmed: true`, `incomplete_invoice_confirmed: true` und seinen eigenen `idempotency_key`. Die CLI leitet `service_scope` nur aus der ausdrücklich gewählten Kombination ab; kein frei setzbares Scope-Flag. Die API prüft die tatsächliche Monatsregistrierung.

`--service-period-start`, `--service-period-end` und `--confirm-completed-single-period` sind in der Kombination verboten, auch mit `false`. Antrag und bewusste Unvollständigkeit bleiben getrennte Freigaben. Nur `monthly_services.completed_items` bestätigt tatsächlich abgeschlossene Einzelpositionen. September bleibt laufend, wenn ausschließlich August bestätigt wurde. Kein globales Leistungsdatum und keine automatische Vollendung durch Zeitablauf.

Monatsregistrierung, Pending-Auftrag und jeder Einzelabschluss haben jeweils eigene UUIDs. Einen unklaren Schreibausgang zuerst mit `invoice show` und `invoice service-ledger` auf derselben Instanz klären. Alle Schlüssel und den vollständigen Payload beibehalten. Keine automatischen Retries, Mails oder zusätzlichen Legacy-Buchungen. Originalversand, belegte Zahlung, belegter Abschluss, Ergänzung und Ergänzungsversand verwenden die bestehenden getrennten Befehle.

### Beträge und konservative Kontrollen rücklesen

`invoice show|get`, `invoices` und die Finalisierungsantwort unterscheiden die unveränderte Originalsumme von den offenen Teilbeträgen. `payment_request_remaining` heißt "Noch angefordert, nicht realisiert" und enthält ausschließlich den offenen Anteil noch nicht realisierter Positionen, nicht den gesamten offenen Rechnungsbetrag. `recognized_receivable_remaining` ist die realisierte Hauptbuchforderung offen. `refund_due` ist die offene Rückzahlung. Alle drei sind SCALE=4-Minor-Units. Die CLI formatiert ganze Integerstrings ohne Fließkommapräzisionsverlust und leitet fehlende Werte nicht aus der Originalsumme oder `remaining` ab.

Bei der synthetischen Rechnung mit je 129,99 EUR netto und 24,70 EUR USt pro Position fordert das Original 309,38 EUR. Die API liefert je nach belegtem Abschluss und ausdrücklich allokierter Zahlung:

| Stand | Noch angefordert, nicht realisiert | Realisierte Hauptbuchforderung offen |
|---|---|---|
| Nur August abgeschlossen, keine Zahlung | 154,69 EUR | 154,69 EUR |
| August und September abgeschlossen, keine Zahlung | 0,00 EUR | 309,38 EUR |
| Nur August abgeschlossen, Teilzahlung mit 50,00 EUR auf August und 25,00 EUR auf September | 129,69 EUR | 104,69 EUR |

Null beim noch nicht realisierten Teilbetrag bedeutet deshalb nicht, dass die Rechnung bezahlt ist. Zahlung und Septemberabschluss verändern die zurückgelesenen Beträge, nicht das Original. Die CLI berechnet keinen zusätzlichen Gesamtbetrag. Die tatsächlichen Journalwirkungen prüft die API, nicht der CLI-Formatter.

`tax_completion_deadlines` enthält `{item_id, kind: 'service'|'advance', basis_date, control_date, confirmed}` je Leistungs- oder Vorauszahlungsfrist. `tax_completion_due_date` ist die früheste aktuelle konservative Vollständigkeitskontrolle. `pending_tax.completion_due_date` bleibt davon getrennt die unveränderliche ursprüngliche Kontrolle. Alle Werte kommen aus der API, nicht aus der Arbeitsplatzuhr.

Eine laufende Leistungsfrist ist vorläufig, `confirmed: false` bestätigt keine Erbringung. Eine Vorauszahlungsfrist beruht auf dem tatsächlichen Vereinnahmungstag. Für die Fixture ergibt August die konservative Kontrolle 28.02.2027, September vorläufig 30.03.2027, eine September-Vorauszahlung vom 15.09.2026 zusätzlich 15.03.2027. September verlängert die Augustkontrolle nicht. Das sind keine exakten gesetzlichen Fristenden. Wegen des Sonntags kann das gesetzliche Augustfristende hier der 01.03.2027 sein.

Nach tatsächlicher Nummernerteilung unverzüglich ergänzen und separat übermitteln, nicht bis zum Kontrolldatum warten. Die PDF-Neuübermittlungsgrenze 31.12.2026 ist eine zusätzliche Produktgrenze, keine verlängerte Leistungsfrist. Offene Ergänzungen bleiben nach deren Ablauf sichtbar und brauchen gesonderte Formprüfung. Provider-Annahme ist kein Zustellnachweis. Unbekannte Fristen, Beträge und Bestätigungen werden als unbekannt angezeigt, nicht als erledigt.

### Offene Ergänzungen und Originalversand verfolgen

`invoices`, `invoice list` und `invoice show|get` zeigen den serverseitigen Pflichtstatus getrennt von Zahlungsstatus und Originalversand. `--json` behält alle API-Felder unverändert. `pending_tax.completion_due_date` bleibt auch nach Ablauf und Jahreswechsel sichtbar. Im Einzelzeitraumweg liegt die konservative Kontrolle sechs Kalendermonate nach tatsächlicher Vollendung. Im kombinierten Monatsweg gelten zusätzlich die oben beschriebenen aktuellen Einzelfristen. Der Antrag verlängert keine Frist.

| `tax_completion_status` | Bedeutung |
| --- | --- |
| `not_required` | Keine Pflicht-Ergänzung erforderlich, etwa §33 |
| `needs_supplement` | Steuernummer-Ergänzung erforderlich |
| `needs_transmission` | Ergänzung erstellt, Übermittlung ausstehend |
| `transmission_unknown` | Ergänzungsübermittlung unklar, nicht erneut senden |
| `provider_accepted` | Ergänzung vom Provider angenommen, kein Zustellnachweis |

Originalversand hat ein eigenes `delivery_status` mit `not_sent`, `sending`, `provider_accepted`, `failed` oder `unknown`. Fehlende Angaben sind unbekannt, nicht automatisch erfolgreich. Auch ein bezahltes Original kann noch eine offene Ergänzungspflicht haben. Ergänzung anlegen und kontrolliert übermitteln, nicht nur herunterladen. Original-Provider-Annahme schließt die Ergänzungsaufgabe nicht.

Nach eigener Prüfung und ausdrücklichem Versandauftrag:

```sh
openfibu invoice send '<invoice-id>' --pending-tax --confirm-send \
  --idempotency-key '<original-versandschluessel-uuid>' \
  --instance http://localhost:3020 --json
openfibu invoice show '<invoice-id>' --instance http://localhost:3020 --json
```

`--confirm-send` bestätigt den Versand des formal unvollständigen Originals. `--pending-tax` beim Versand erzwingt lokal UUID und Bestätigung, geht aber nicht in den API-Body. Ein angegebener `--idempotency-key` verlangt auch ohne dieses Flag `--confirm-send`. Der Body ist nur `{idempotency_key,to?}`. Ohne neue Flags bleibt der bestehende Normalversand erhalten; die API verlangt bei Pending-Originalen dennoch immer einen Schlüssel. Kein Berechtigungs- oder Idempotenz-Bypass durch Weglassen des Flags.

Der eigene Versand-Schlüssel bleibt bei Wiederholung derselbe. Der Server sendet mit demselben Schlüssel nicht erneut. `sending`, `unknown` und `provider_accepted` blockieren neue Schlüssel. Erst bei bestätigtem `failed` darf ein ausdrücklich neuer Versuch eine neue UUID verwenden. Timeout/Abbruch ist unklar, kein Anlass für einen automatischen Retry. Original-PDF ohne XML, keine automatische Ergänzung. Empfängerpolicy und gemeinsames Tageslimit gelten. Provider-Annahme ist kein Zustellnachweis.

Bei drohender/abgelaufener Frist oder ungeklärter Nummernvergabe Finanzamt/Steuerberatung einschalten. Alternativen sind beschleunigte Nummernerteilung, Verwendung einer bereits erteilten eigenen Alternativnummer, vereinbartes Warten bis zur tatsächlichen Vollendung oder fachlich korrekte Vorausabrechnung außerhalb dieses Produktwegs samt korrekter Verbuchung. Kein bloßes Umbenennen in Proforma und keine künstliche Aufteilung größerer Leistungen. Nach 2026 bleibt die Aufgabe offen; die spätere Formfrage braucht Prüfung statt automatischer PDF-Heilung.

### Bearbeitbaren Ergänzungsentwurf prüfen und finalisieren

Ein Ergänzungsentwurf ist vom ausgestellten Rechnungsoriginal getrennt. Er erfüllt noch keine offene Ergänzungspflicht und hat keine archivierten Ergänzungsbytes. Nur `kind`, `value`, `reason` und `number_assignment_confirmed` sind bearbeitbar. `add` und `update` erzeugen weder einen finalen Beleg noch eine Mail. Das Original, seine Snapshots und Hashes, Nummernkreis, Journal, Leistung, Entgelt, Steuer, Zahlungen und Perioden bleiben unverändert.

```sh
openfibu invoice tax-supplement draft list '<invoice-id>' --instance http://localhost:3020 --json
openfibu invoice tax-supplement draft add '<invoice-id>' \
  --kind tax_number --value '<tatsaechlich-erteilte-steuernummer>' \
  --reason '<gepruefte-begruendung-mit-mindestens-zehn-zeichen>' \
  --number-assignment-confirmed false --idempotency-key '<entwurfsanlage-uuid>' \
  --instance http://localhost:3020 --json
openfibu invoice tax-supplement draft show '<invoice-id>' --draft-id '<draft-uuid>' \
  --instance http://localhost:3020 --json
# Nach Prüfung der tatsächlichen Nummernerteilung alle vier Felder übertragen.
# Version unverändert aus dem aktuellen show übernehmen, keine Bestätigung erfinden.
openfibu invoice tax-supplement draft update '<invoice-id>' --draft-id '<draft-uuid>' \
  --kind tax_number --value '<tatsaechlich-erteilte-steuernummer>' \
  --reason '<gepruefte-begruendung-mit-mindestens-zehn-zeichen>' \
  --number-assignment-confirmed true --expected-version '<aktuelle-version>' \
  --idempotency-key '<entwurfsaenderung-uuid>' --instance http://localhost:3020 --json
openfibu invoice tax-supplement draft show '<invoice-id>' --draft-id '<draft-uuid>' \
  --instance http://localhost:3020 --json
openfibu invoice tax-supplement draft check '<invoice-id>' --draft-id '<draft-uuid>' \
  --instance http://localhost:3020 --json
openfibu invoice tax-supplement draft preview '<invoice-id>' --draft-id '<draft-uuid>' \
  --out ergaenzung-entwurf.pdf --instance http://localhost:3020 --json
# Nur mit ausdrücklichem Finalisierungsauftrag und aktueller geprüfter Version.
openfibu invoice tax-supplement draft finalize '<invoice-id>' --draft-id '<draft-uuid>' \
  --expected-version '<gepruefte-aktuelle-version>' --idempotency-key '<finalisierungs-uuid>' \
  --finalization-confirmed true --instance http://localhost:3020 --json
openfibu invoice tax-supplement draft show '<invoice-id>' --draft-id '<draft-uuid>' \
  --instance http://localhost:3020 --json
openfibu invoice tax-supplement show '<invoice-id>' \
  --supplement-id '<finalized_supplement_id-aus-entwurf>' --instance http://localhost:3020 --json
```

`draft list` liefert das vollständige Array einschließlich finalisierter Entwürfe, ohne Paging, leer als `[]`. `draft show` und Alias `get` liefern den aktuellen Entwurf mit `id`, `invoice_id`, `original_number`, `original_issue_date`, `original_pdf_sha256`, den vier bearbeitbaren Feldern, `voluntary`, `status:'draft'|'finalized'`, positiver `version`, `created_by`, `created_at`, `updated_at`, `finalized_supplement_id`, `issue_date` und `pdf_sha256`. Vor Finalisierung sind die letzten drei Felder `null`. Die CLI erhält zusätzliche Antwortfelder unverändert.

`--number-assignment-confirmed false` ist bei Entwurfsanlage und Änderung erlaubt. Es bestätigt keine Erteilung und blockiert die Finalisierung. `true` darf nur die tatsächlich erteilte Nummer desselben Ausstellers bestätigen. Für beide Wege gelten die unten dokumentierte unveränderte Nummernsyntax und `--reason` mit 10 bis 2000 Zeichen, nicht nur Leerraum. `update` ist ein vollständiges `PUT` mit allen vier bearbeitbaren Feldern, kein Teil-Update. Originalfelder, `issue_date`, `voluntary`, Status, Akteur und Hashes sind keine Schreiboptionen.

`check` ist ausschließlich lesend. Es liefert `{draft_id,version,can_finalize,blocking_issues:[{code}],voluntary}`. Fehlende oder unbekannte Felder gelten nicht als Freigabe. `can_finalize:true` ist eine Prüfung des aktuellen Stands, keine Reservierung. `preview` lädt ein aktuelles, ausdrücklich als Entwurf markiertes PDF mit privatem Modus `0600`. Es ist kein archivierter Ergänzungsbeleg und kein Übermittlungsnachweis. Der Preview-Endpunkt liefert keinen Archivhash `X-Content-SHA256`; die CLI verlangt ihn nicht. Bei `invoice tax-supplement pdf` bleibt die Prüfung des finalen Archivhashes zwingend.

`--expected-version` muss eine positive sichere Ganzzahl aus dem aktuellen `show` oder `check` sein. Zwischen Vorschau und Finalisierung können Änderungen erfolgen. Bei `tax_supplement_version_conflict` zuerst `draft show` lesen, Änderungen vergleichen und `check`/`preview` erneut ausführen. Erst nach neuer ausdrücklicher Entscheidung die aktuelle Version und eine neue UUID verwenden. Die CLI passt keine Version automatisch an.

`finalize` verlangt `--finalization-confirmed true`. Die API prüft Version und Eignung des Originals erneut, archiviert die Ergänzung unveränderlich und setzt `issue_date` auf den tatsächlichen Finalisierungstag. Die Antwort liefert `status:'finalized'`, `finalized_supplement_id` und `pdf_sha256`. Den aktuellen Entwurf und genau diesen finalen Beleg auf derselben Instanz zurücklesen. Eine erfolgreiche Schreibantwort ersetzt diese GET-Prüfung nicht; die CLI führt sie nicht automatisch aus. Unvollständige oder widersprüchliche Schreibantworten liefern `invalid_response`, keinen behaupteten Erfolg.

`tax_supplement_draft_finalized` bedeutet, den Entwurf zurückzulesen und den vorhandenen finalen Beleg zu nutzen. Bei `tax_supplement_draft_exists` zuerst `draft list`/`show`, bei `tax_supplement_exists` die finale `list`/`show` lesen. Keine zweite Anlage versuchen. Ein finalisierter Entwurf ist nicht weiter bearbeitbar. Die bestehenden PDF-Eignungsgrenzen und freiwillige Ergänzung bei Alternativnummer oder Kleinbetrag gelten unverändert. Entwürfe beeinflussen `tax_completion_status` nicht. Finalisierung allein ist weiterhin keine Übermittlung.

#### Wiederholungsschlüssel und unklarer Schreibausgang

Jede Anlage, Änderung und Finalisierung braucht eine ausdrücklich gewählte UUID. Derselbe Schlüssel mit identischem vollständigem Payload liefert das damalige Ergebnis. Ein anderer Payload mit demselben Schlüssel liefert `idempotency_conflict`. Keine automatisch erzeugten oder ersetzten Schlüssel und keine automatischen Retries. Bei verlorenem Response, Timeout, Serverfehler oder `invalid_response` zuerst den verwendeten Auftrag lesen:

```sh
openfibu invoice tax-supplement draft command '<invoice-id>' \
  --idempotency-key '<verwendete-auftrags-uuid>' --instance http://localhost:3020 --json
```

Die Antwort ist `null` oder `{idempotency_key,operation:'create'|'update'|'finalize',draft,supplement_id}`. `draft` ist das unveränderliche historische Ergebnis dieses Auftrags, nicht zwingend der aktuelle Entwurf. Danach den aktuellen Entwurf mit `draft show` und bei Finalisierung den finalen Beleg mit `show --supplement-id` lesen. `null` bedeutet nur, dass noch kein gespeichertes Ergebnis gefunden wurde. Es beweist nicht, dass kein Auftrag läuft. Allenfalls denselben vollständigen Payload samt erwarteter Version und Schlüssel bewusst wiederholen, niemals blind einen neuen Schlüssel wählen oder die Version ändern.

Alle neuen Schreibbefehle benötigen Owner und Token-Scopes `write` und `admin`. Lesen einschließlich `check`, `preview` und `command` braucht `read`. `commands --json`, Blatthilfe, Bash/Zsh-Completion und beide generierten llms-Dokumente enthalten die Befehle, Pflichtflags, Booleschen Werte und Berechtigungen. Strukturierte Konfliktantworten bleiben unter `server_response` im JSON-Fehler erhalten. Ein Agent darf aus `check`, einem Download oder einer offenen Pflicht keinen Finalisierungs- oder Versandauftrag ableiten.

| CLI-Befehl | API-Methode und Pfad |
| --- | --- |
| `draft list` | `GET /v1/invoices/:id/tax-supplements/drafts` |
| `draft add` | `POST /v1/invoices/:id/tax-supplements/drafts` |
| `draft show|get` | `GET /v1/invoices/:id/tax-supplements/drafts/:draftId` |
| `draft update` | `PUT /v1/invoices/:id/tax-supplements/drafts/:draftId` |
| `draft check` | `GET /v1/invoices/:id/tax-supplements/drafts/:draftId/check` |
| `draft preview` | `GET /v1/invoices/:id/tax-supplements/drafts/:draftId/preview` |
| `draft finalize` | `POST /v1/invoices/:id/tax-supplements/drafts/:draftId/finalize` |
| `draft command` | `GET /v1/invoices/:id/tax-supplements/draft-commands/:key` |

`draft add` sendet `{kind,value,reason,number_assignment_confirmed:boolean,idempotency_key}`. `draft update` sendet dieselben Felder plus `expected_version`. `draft finalize` sendet ausschließlich `{expected_version,idempotency_key,finalization_confirmed:true}`. Anschließend bleibt `invoice tax-supplement send` ein eigener ausdrücklicher Auftrag mit der finalen `finalized_supplement_id` als `--supplement-id`, nicht der Entwurfs-ID. Es gibt keinen Entwurfsversand.

### Legacy-Ergänzungsbeleg unmittelbar finalisieren

`invoice tax-supplement add` behält seinen bestehenden Vertrag. Es finalisiert und archiviert die Ergänzung sofort unveränderlich, ohne einen bearbeitbaren Entwurf anzulegen. Kein automatischer Versand. Für Bearbeitung vor der Archivierung den obigen `draft`-Ablauf verwenden. Legacy-`add` ist keine Abkürzung zum Entwurf und keine automatische Alternative nach einem Entwurfsfehler.

Genau eine Ergänzung pro Original ergänzt eine fehlende, tatsächlich erteilte Nummer desselben Ausstellers. Bestehende Angaben werden nicht ersetzt. Bei vorhandener Alternativnummer oder Kleinbetrag ist die Ergänzung freiwillig, keine Nachholung einer zuvor fehlenden Pflichtangabe. Originalbytes, Snapshots, Nummernkreis, Journal, Leistung, Entgelt, Steuer und Zahlungen bleiben unverändert. Entwürfe stattdessen bearbeiten. Der Ergänzungsweg unterstützt nur nachgewiesene PDF-Geschäftsfallfreigaben, keine strukturierten, hybriden oder unbekannten Originalformate. Ein einfaches PDF ist keine korrigierte XRechnung.

```sh
openfibu invoice tax-supplement list '<invoice-id>' --instance http://localhost:3020 --json
openfibu invoice tax-supplement add '<invoice-id>' \
  --kind tax_number --value '<tatsaechlich-erteilte-steuernummer>' \
  --reason '<gepruefte-begruendung-mit-mindestens-zehn-zeichen>' \
  --number-assignment-confirmed true --idempotency-key '<erstellungsschluessel-uuid>' \
  --instance http://localhost:3020 --json
openfibu invoice tax-supplement show '<invoice-id>' --supplement-id '<supplement-uuid>' \
  --instance http://localhost:3020 --json
openfibu invoice tax-supplement pdf '<invoice-id>' --supplement-id '<supplement-uuid>' \
  --out ergaenzung.pdf --instance http://localhost:3020 --json
```

`--kind tax_number` erlaubt 2–3/3/4–5 Ziffern mit Schrägstrichen oder 13 Ziffern. `--kind vat_id` erlaubt `DE` plus neun Ziffern. Keine private 11-stellige Steuer-ID und kein „beantragt“. IDs, Nummern und Begründungen werden nicht normalisiert. `--reason` braucht 10 bis 2000 Zeichen und darf nicht nur Leerraum enthalten. `--number-assignment-confirmed true` bestätigt ausdrücklich tatsächliche Erteilung und denselben Aussteller. Die technische Syntaxprüfung ist keine amtliche Gültigkeits- oder Zuordnungsprüfung. Serverzeitpunkt, Akteur und Originalreferenzen sind keine CLI-Eingaben.

`list` liefert das vollständige Array, auch `[]`; es ist in diesem Vertrag nicht paginiert. `show` und Alias `get` liefern den vollständigen Eintrag. `add` sendet ausschließlich `{kind,value,reason,number_assignment_confirmed:true,idempotency_key}` und gibt die vollständige API-Antwort aus. Nach Schreiben denselben Eintrag mit `show` auf derselben Instanz zurücklesen. Diese GET-Rücklesung ist ein ausdrücklicher Folgeschritt, kein automatischer CLI-Request. `pdf` prüft `X-Content-SHA256` vor atomarer Speicherung mit `0600`; fehlender oder falscher Hash lässt eine bestehende Datei unverändert. `invoice pdf` bleibt der Download des unveränderten Originals.

Erstellung und Versand benötigen Owner und bei Tokens beide Scopes `write` und `admin`; Anmeldung und Rücklesung benötigen `read`. `commands --json` enthält diese Anforderungen als `permissions.role` und `permissions.tokenScopes`, ohne eine Berechtigung des angemeldeten Tokens zu behaupten. Tokens stellt der Owner in der Web-Session unter `/settings/tokens` aus oder per `token create` mit einem Owner-Token, der `write` und `admin` hat.

Nach verlorenem Response zuerst `list`/`show` lesen. Derselbe Erstellungsschlüssel mit identischem Payload liefert den bereits archivierten Beleg. Abweichender Payload mit demselben Schlüssel liefert `idempotency_conflict`, ein zweiter Erstellungsschlüssel nach vorhandener Ergänzung `tax_supplement_exists`. Keine automatisch neuen Schlüssel, kein blindes Wiederholen.

### Versand bleibt ein eigener Auftrag

`add` versendet keine automatische Mail. Erst nach Prüfung und ausdrücklichem Versandauftrag:

```sh
openfibu invoice tax-supplement send '<invoice-id>' --supplement-id '<supplement-uuid>' \
  --idempotency-key '<versandschluessel-uuid>' --instance http://localhost:3020 --json
openfibu invoice tax-supplement show '<invoice-id>' --supplement-id '<supplement-uuid>' \
  --instance http://localhost:3020 --json
```

Optionales `--to <email>` reicht genau einen unveränderten Empfänger weiter. Der Body enthält nur `{idempotency_key,to?}`. Die API wendet Empfängerpolicy und gemeinsames Tageslimit an und hängt unverändertes Original-PDF samt Ergänzungs-PDF an. Der Original-Zahlungsstatus bleibt erhalten. Die CLI sendet nicht automatisch erneut und gibt `delivery_status` und `send_attempts` unverändert aus.

Derselbe Versand-Schlüssel löst keinen zweiten Versand aus. `sending` und `unknown` blockieren auch neue Schlüssel. Timeout oder Prozessabbruch ist kein bedenkenlos wiederholbarer Fehlschlag. Nur nach bestätigter Ablehnung ist ein bewusster neuer Versuch möglich. Nach `smtp_accepted` bleibt Neuversand gesperrt. Zustände sind `not_sent|sending|smtp_accepted|failed|unknown`. `smtp_accepted` ist ein historischer Kompatibilitätswert für die bestätigte Annahme durch den Versanddienst. Der Versand erfolgt über Amazon SES (API v2), ohne Fallback. Provider-Annahme beweist keinen Zugang und bedeutet nicht „zugestellt“. Ergänzung garantiert weder Vorsteuerabzug noch automatische UStVA-Korrektur und erlaubt keine Rückdatierung.

Die CLI-Verhaltenstests verwenden einen lokalen HTTP-Fixtureserver, keine echte API-Datenbank. Nest-/PostgreSQL-/SES-End-to-End-Verifikation ist ein separater Nachweis. Keine Produktionsmigration, kein Deployment und keine echten Kundenmails ohne gesonderten Auftrag.

## Korrektur und tatsächliche Rückzahlung

`invoice correction add <rechnungs-uuid> --issue-date YYYY-MM-DD --legal-ground agreed_repayment --reason <grund> --document-id <vereinbarungs-original-uuid> --vat-pending-account-id <konto-uuid>` erstellt eine belegte vollständige Korrektur. Mit `--idempotency-key <uuid>` liefert ein Neuversuch nach unklarem Ausgang dieselbe Korrektur statt einer zweiten. Das ausgewählte Konto ist nach Producer-Vertrag SKR04 1300. Die Korrektur zahlt kein Geld aus und löscht keine historische Zahlung. `invoice correction show|pdf|xml` liefert weiterhin die Korrekturoriginale, `invoice pdf|xml` die ursprüngliche Rechnung.

```sh
openfibu invoice refunds <rechnungs-uuid> --json
openfibu invoice refund add <rechnungs-uuid> \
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

## Vivid Business per API

Die [Vivid-API](https://api.prime.vivid.money/sme-integration/docs/) liefert ein rollierendes Fenster von 90 Tagen. Der Rechner mit der CLI braucht eine freigegebene Ausgangs-IP und `VIVID_API_KEY` aus dem Secret-Speicher für diesen Prozess. Leserechte für Konten und Umsätze reichen. In OpenFibu ein aktives EUR-Bankkonto mit eindeutiger IBAN wählen. `--account` bezeichnet hier die OpenFibu-Bankkonto-ID. Die CLI gleicht die IBAN mit den sichtbaren Vivid-Konten ab und ruft nur die Seiten für deren eindeutige Konto-ID ab. FinTS bleibt separat.

```sh
openfibu --json bank vivid --account <bankkonto-id> --local
openfibu --json bank vivid --account <bankkonto-id>
openfibu --json bank import commit --id <import-id>
```

- **Quellvorschau** mit `--local` liest den Kontostamm und zeigt Datum und Betrag direkt aus Vivid. Sie sendet keine Originale an OpenFibu und prüft keine dortigen Dubletten.
- **Gespeicherte Vorschau** ohne Zusatz speichert Originalseiten und die feste Kontoverknüpfung bei der ersten Übernahme in die Vorschau. Die Antwort enthält `import_id` und die Dublettenprüfung. Ein Inhaber-Token mit `read` und `write` ist dafür erforderlich.
- **Einzelner automatisierter Aufruf** mit `openfibu --json bank vivid --account <bankkonto-id> --commit` holt neu ab und übernimmt aus dieser Vorschau nur `new`. Bereits gespeicherte Vorschauen gezielt über ihre Import-ID übernehmen. Bei unklarer Antwort zuerst `bank imports` und `bank import show --id <import-id>` prüfen.
- **Grenzen** gelten für den gesamten Abruf. Bei fehlerhafter Seite oder mehr als 1 MiB JSON für die OpenFibu-API bricht die CLI vor dem Upload ab. Nur abgeschlossene EUR-Umsätze kommen infrage. `excluded` zählt nicht abgeschlossene Datensätze. Eine Übernahme erzeugt offene Bankköpfe ohne automatische Rechnungszuordnung oder Journalbuchung.

## Bankabruf per FinTS

Der Inhaber hinterlegt Anmeldename und PIN einmal in der Web-App unter Einstellungen, Bankzugänge (`/settings/banking`). Sie werden verschlüsselt gespeichert; kein Token kann sie lesen oder setzen.

```sh
openfibu --json bank sync --commit          # einziger Bankzugang, alle abrufbaren Konten, ab letztem Abruf
openfibu --json bank sync --from 2026-11-01 --to 2026-11-30   # nur Vorschau
openfibu --json bank continue --id <vorgangs-id> --commit     # nach Freigabe in der Banking-App
openfibu --json bank import commit --id <import-id>
```

`status` ist `imported`, `preview`, `no_transactions`, `approval_required` (Freigabe in der Banking-App nötig) oder `action_required` (TAN-Verfahren wählen oder TAN in der Web-App). `counts` trennt `new`, `duplicate`, `skipped` (review/unsupported, Grund in `skipped[]`) und `imported`. Der Commit legt offene Bankköpfe an, keine Journalbuchung; Dubletten entstehen nicht erneut. Zeiträume älter als 90 Tage verlangen bei vielen Banken eine zusätzliche Freigabe.

## Bankquelle, Zuordnung und Journal

Ein importierter Bankkopf ist die Bankquelle, keine festgeschriebene Journalbuchung. `bookings` und `booking show` zeigen die vom Server gelieferten Zustände getrennt:

- `allocation_status` gilt nur für Bankköpfe und beschreibt die Zuordnung als `unassigned`, `partial` oder `complete`.
- `journal_status` gilt nur für Bankköpfe und beschreibt ihre verknüpften Entries als `unposted`, `partial` oder `posted`. Vollständige Zuordnung bedeutet nicht automatisch Festschreibung.
- Der bisherige `status` mit `open`, `linked` oder `ok` und der eigene `lifecycle` bleiben erhalten. `linked` bedeutet keine Festschreibung. Entries haben für die beiden Bankfelder `null`; maßgeblich bleibt ihr eigener `lifecycle`.

Bei älteren Servern bleiben fehlende oder unbekannte Felder unbekannt. Die CLI leitet keinen Journalstatus aus Bankkopf-Status, Konten oder vorhandenen Verknüpfungen ab. `--json` bewahrt das vollständige API-Objekt, einschließlich verknüpfter Entries und historischer Angaben.

## Buchungsnachweise und optionale Erfassungskontrollen

Der während der Prüfung gelandete Vertrag `apps/api/src/bookings/evidence-contract.md` ergänzt `booking add` und `booking entry add` um `--document-id`. Damit kann die API die Originalverknüpfung prüfen. Jede neue Buchung bleibt bis zur Periodensperre ein Entwurf, auch mit ausreichendem Nachweis. Die CLI ändert dabei keine Geschäfts- oder Steuerdaten.

- `booking controls [--from YYYY-MM-DD --to YYYY-MM-DD]` trennt echte Nachweis-, Journal- und offene Zuordnungsprobleme in `blocking_issues` von nicht blockierenden, handlungsfähigen Frist- und Historienhinweisen in `warning_issues` und rein rückblickenden Hinweisen (`capture_late`, `capture_policy_missing_at_capture`) in `info_issues`. `evidence_status: original_linked` bedeutet: gültiges Original verknüpft, die Prüfzeile entsteht beim Festschreiben bzw. bei der Periodensperre (Bankköpfe); kein Blocker. Die lesbare Ausgabe zeigt getrennte Abschnitte; `--json` erhält alle Felder unverändert. `policy`, `items`, `issues`, `capture_reviewed`, Fristen und `history_gap` bleiben als tatsächliche historische Kontrolldaten sichtbar. Einzelne historische Codes oder ein fehlendes `capture_reviewed` sind keine pauschale Sperre. Fehlende Kontrollarrays älterer Server bleiben unbekannt. Es gibt keinen frei gesetzten Prüfzeitpunkt.
- `booking capture-policy` liest die aktuelle optionale Richtlinie oder `null`. Eine Richtlinie ist keine Voraussetzung für Bankimport, Festschreibung oder UStVA. `booking capture-policy add --general-capture-days 7 --draft-post-days 30 --cash-coa-ids '<JSON-UUID-Array>' --timezone Europe/Berlin --reason <begründung>` bleibt für ausdrücklich gewünschte interne Fristregeln verfügbar. Nur bei diesem optionalen Schreibauftrag sind alle Felder Pflicht; Tage und UUID-Array werden typisiert, nicht als Strings gesendet. Ohne Auftrag werden weder Standardwerte geraten noch Richtlinien automatisch angelegt.
- `booking evidence add <buchungs-uuid> --kind original|internal_exception|capture_review --document-id <original-uuid> [--reason <grund>] [--no-input-vat true|false]` reicht die Nachweiserklärung weiter. Die beiden Sonderarten brauchen einen Grund und Eigentümerrolle mit `write` und `admin`; `internal_exception` verlangt zusätzlich explizit `--no-input-vat true`. Die API prüft das tatsächliche Original und die fachliche Zulässigkeit. Die CLI kann weder einen Prüfer setzen noch eine Ausnahmegenehmigung vortäuschen. `capture_review` ist freiwillige historische Dokumentation, kein Pflichtschritt zum Entsperren. Routinevorgänge mit ausreichenden Originalnachweisen brauchen keine zusätzliche Owner-Einzelprüfung.

`account history`, `category history`, `contact history` und `skr history` unterstützen die gelandeten Historienrouten mit `--id`, `--page` und `--limit`. `ustva cases` liest die veröffentlichte Fallbeschreibung, ohne einen tatsächlichen Geschäftsfall zu klassifizieren oder zu übermitteln.

## Optionale historische Erfassungsrichtlinie mit Owner-Token

Nur für eine ausdrücklich gewünschte interne Richtlinie. Der Bankimport und gewöhnliche beleggestützte Buchungen benötigen diesen Einrichtungsweg nicht.

1. Den Token als Owner des Zielmandanten anlegen: in der zugehörigen Web-Instanz unter **Einstellungen → API-Tokens** (`/settings/tokens`) oder per `openfibu token create` mit einem vorhandenen Owner-Token, der selbst `read`, `write` und `admin` hat. Per CLI bekommt der neue Token höchstens die Scopes und die Laufzeit des aufrufenden Tokens (siehe `token create --help`).
2. Einen neuen, erkennbar benannten Token anlegen. Die Owner-Option mit den expliziten Scopes `read`, `write`, `admin` wählen und die Laufzeit wählen: standardmäßig 30 Tage, befristet 1 bis 90 Tage oder ausdrücklich **Unbegrenzt, kein automatischer Ablauf**. Unbegrenzte Tokens bleiben bis zum Widerruf gültig, sofern Konto, Rolle und Scopes den Zugriff weiter erlauben. Bei Verlust sofort widerrufen; bestehende Tokens werden nicht verlängert. Standard bleibt nur Lesen. `admin` gewährt weitere Owner-Aktionen, nicht nur die Richtlinie; es ersetzt weder `write` noch `read` und macht einen Nicht-Owner nicht zum Owner.
3. Den einmalig angezeigten Token über den sicheren Credential-Weg in einer eigenen privaten Datei mit Modus `0600` speichern. Keine Secrets in Shell-Historie, Tickets oder Logs. Die Metadatenliste zeigt die gewählten Scopes und das Ablaufdatum oder **Unbegrenzt** (`expiresAt: null`).
4. Auf derselben Instanz anmelden, die vorhandene Richtlinie lesen und erst dann den freigegebenen Schreibauftrag ausführen. Die folgende Befehlsfolge zeigt ausschließlich die lokale Entwicklungsinstanz. Für Produktion ist ein gesondert freigegebener Operator-Lauf nötig; niemals Testtokens oder Testbuchungen dort anlegen.

```sh
openfibu auth login --instance http://localhost:3020 --token-file /privater/pfad/owner-token
openfibu booking capture-policy --instance http://localhost:3020 --json
openfibu booking capture-policy add --instance http://localhost:3020 \
  --general-capture-days 7 --draft-post-days 30 --cash-coa-ids '[]' \
  --timezone Europe/Berlin \
  --reason "Wöchentliche Belegsicherung und zeitnaher Abschluss; frühere gesetzliche Steuer-/Abschlussfristen gehen vor." --json
openfibu booking capture-policy --instance http://localhost:3020 --json
openfibu booking controls --instance http://localhost:3020 --json
```

Die Werte 7/30, `[]` und `Europe/Berlin` sind ausschließlich Beispiele, keine freigegebenen Mandanteneinstellungen oder gesetzlichen Standardfristen. Fristen, Zeitzone und Barkassenliste nur nach tatsächlicher interner Entscheidung ausdrücklich setzen. Im POST-Ergebnis und anschließenden GET müssen ID, Werte und Begründung übereinstimmen. Kontrollen separat prüfen. Fehlende Originalnachweise bleiben unabhängig zu klären. Historische Erfassungslücken und interne Fristüberschreitungen bleiben Hinweise, keine durch die Richtlinie erledigten oder zum Entsperren zwingend einzeln zu bestätigenden Prüfungen. Jede Anlage ergänzt die Historie mit tatsächlichem Zeitpunkt und handelndem Benutzer. Nie rückdatieren. Nach einem Timeout oder unklarem Ergebnis zuerst zurücklesen, nicht blind erneut POST senden.

Schreiben benötigt Owner plus `write` und `admin`. Anmeldung, Richtlinien-GET und Kontrollen benötigen `read`. Bei `insufficient_scope` oder `owner_only` gibt die CLI konkrete Hilfe auf stderr und Exit 1 zurück. Sie erzeugt weder Ersatzberechtigungen noch Wiederholungsrequests. `token create` mit einem Owner-Token vergibt höchstens dessen eigene Scopes und Laufzeit. Bestehende Tokens werden nicht automatisch erweitert. Nach bestätigtem Wechsel nicht mehr benötigte Tokens über den vorgesehenen Weg widerrufen.

## Mahnen, Vorschauen und Übersichten

```sh
openfibu reminder overdue --json
openfibu reminder preview --invoice-id '<uuid>' --level 1 --json
openfibu reminder send --invoice-id '<uuid>' --level 1 --idempotency-key '<uuid>' --json
openfibu reminder mark --invoice-id '<uuid>' --level 2 --date 2026-10-15 --json
openfibu invoice tax-supplement open --json
openfibu quote preview --draft-id '<uuid>' --out ./angebot.pdf
openfibu invoice preview --draft-id '<uuid>' --out ./rechnung-vorschau.pdf
openfibu period overview --json
openfibu dashboard worklist --json
openfibu dashboard --basis journal --include-drafts --json
openfibu report trial-balance --as-of 2026-09-30 --include-drafts --json
```

`reminder send` legt die Mahnung an und versendet sie in einem Schritt. `reminder mark` markiert ohne E-Mail mit eigenem Datum; `reminder add` ist ein Alias dafür und verlangt ebenfalls `--date`. Die Vorschauen schreiben nichts, sind aber POST-Anfragen: Der Token braucht dafür `write`. `period overview` verlangt wie die Monatssperre Inhaber und `read` plus `admin`. `invoice tax-supplement batch finalize|send` verlangt Inhaber, `write` und `admin`.

`invoice update <id> --status cancelled --cancel-reason <grund>` storniert eine ausgestellte Rechnung mit eigenem Grund. `contact update --expected-updated-at <updated_at>` und `article update --expected-version <version>` übernehmen den zuletzt gelesenen Stand; weicht er ab, kommt `409 stale_record` mit dem aktuellen Wert. Bei Produkten ist `version` ein 32-stelliger Hexwert, kein Zähler.

`document update` ändert nur Info, Gegenpartei, Betrag und Währung. `--date` und `--number` lehnt die CLI ab, ohne etwas zu senden, weil die API Belegnummer und Belegdatum nach dem Upload sperrt.

`ustva export` braucht kein `--tax-state` mehr; ohne Angabe leitet die API das Steuernummernschema aus Steuernummer und PLZ des eigenen Firmenkontakts ab (derzeit nur Sachsen). `ustva cases --json` nennt in `supported_years` die Jahre mit amtlichem Vordruck. Für spätere Jahre antwortet die API mit `409 official_form_unavailable`; die CLI zeigt deren `message` und `supported_years`.

## Abgabeakte

`filings [--page --limit --kind --period --method]`, `filing show --id`, `filing add --kind ustva --period 2026-09 --method soll --reason <grund> [--replaces-id <id>] [--expected-snapshot-hash <hash>]` und `filing event add --id <id> --type submitted|accepted|rejected --document-id <original-id> --reference <referenz> --note <notiz> [--expected-snapshot-hash <hash>]` folgen dem Producer-Vertrag `apps/api/src/filings/contract.md`.

`--expected-snapshot-hash` (64 kleine Hexzeichen) bindet den Auftrag an den geprüften Stand: bei `filing add` der `snapshot_hash` aus `ustva preview --json`, bei `filing event add` der `snapshot_hash` der Akte aus `filing show`. Weicht der Stand ab, antwortet die API `409 filing_stale` und speichert nichts.

Diese Befehle dokumentieren externe Übermittlung und Rückmeldung. Sie versenden nichts an ELSTER und bestätigen keine behördliche Annahme. `external_acceptance_verified: false` und `submission_ready: false` bleiben unverändert. Das Original muss vorher archiviert sein. Die API prüft Mandant, Rolle, Scopes, Periode, Korrekturfolge und Ereignisreihenfolge. Der Producer-Vertrag unterstützt aktuell Monate und Quartale 2026. Jahresperioden und andere Jahre sind kein unterstützter Live-Pfad.

Der reduzierte CLI-Testkern enthält keine vollständige Filings-/Closings-Adapterprüfung. Das tatsächliche API-/PostgreSQL-Verhalten benötigt einen getrennten Nachweis. Tatsächliche Steuerübermittlung ist vom Nutzer ausgeschlossen, externe DATEV-Abnahme bleibt offen.

## Berechtigungen

Die CLI verwendet gespeicherte API-Tokens, keine Session-Cookies. GET braucht den Scope `read`, jeder POST, PUT, PATCH und DELETE `write`, auch schreibfreie Vorschauen. Die Blatthilfe (`<befehl> --help`) und `commands --json` (`permissions`) nennen die Berechtigung je Befehl. Bankzugänge, Passwörter und Sessions bleiben in der Inhaber-Web-Session; für Bankaktionen gibt es keine CLI-Befehle.

## Benutzer, Einladungen und Tokens

Benutzer, Einladungen und Tokens lassen sich mit dem Token eines Owners verwalten, der den Scope `admin` hat. Zum Lesen braucht er zusätzlich `read`, für Änderungen `write`.

```sh
openfibu users --json
openfibu user invite --email kollegin@example.com --role member
openfibu user update --id '<user-id>' --role owner
openfibu user update --id '<user-id>' --disabled true
openfibu invitations --json
openfibu invitation revoke --id '<invitation-id>'
openfibu tokens --json
openfibu token create --name 'Agent Buchhaltung' --scopes '["read","write"]' --expires-in-days 14 --json > /privater/pfad/agent-token.json
openfibu token revoke --id '<token-id>'
```

Die alten Namen `tokens ls`, `tokens create` und `tokens revoke` bleiben als Aliase gültig, ebenso `user list`, `invitation list` und `token list`.

`user invite` gibt das Einladungstoken (`vai_` plus 64 Hexzeichen) genau einmal auf stdout aus. Im Klartext erscheint es als Einladungslink `<instanz>/accept-invitation?code=…`, mit `--json` im Feld `invite_token` der Rohantwort. Später ist es nicht mehr abrufbar; bei Verlust die Einladung widerrufen und neu einladen. `user update` ändert `role` und `disabled`. Die API lehnt die Änderung der eigenen Inhaberrolle ab (`400 cannot_change_self`) und schützt den letzten aktiven Owner (`400 last_owner`). Eine vorhandene E-Mail liefert `409 user_exists`.

`tokens` zeigt eigene Tokens, ein Owner-Token mit `admin` alle Tokens des Mandanten. `token create` gibt den neuen Token (`va_` plus 48 Hexzeichen) genau einmal auf stdout aus, mit `--json` im Feld `token`. Er steht nie auf stderr oder in der `--debug`-Ausgabe; Fehlertexte redigieren `va_…` und `vai_…`. Zwei Schutzregeln der API gelten für die Anlage per Token:

- `--scopes` darf nur Scopes enthalten, die der aufrufende Token selbst hat. Sonst `403 token_scope_exceeded`.
- Der neue Token darf nicht später ablaufen als der aufrufende, und ein befristeter Token kann keinen unbefristeten anlegen (`--no-expiry`). Sonst `403 token_expiry_exceeded`. Ohne `--expires-in-days` gelten 30 Tage; läuft der eigene Token früher ab, `--expires-in-days` innerhalb seiner Restlaufzeit angeben.

Die deutsche `message` der API gibt die CLI bei Fehlern aus, im JSON-Fehler als Feld `message`. Bei `insufficient_scope`, `owner_only`, `cannot_change_self`, `last_owner` und den beiden Token-Regeln folgt ein kurzer Hinweis. Nach einem unklaren Ausgang von `user invite` oder `token create` zuerst `invitations` bzw. `tokens` lesen; das Geheimnis lässt sich nicht erneut abrufen, also gegebenenfalls widerrufen und neu anlegen.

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
- `test` führt `node:test` mit einem reduzierten Kern für Parser/JSON, private Credentials, ausgewählte Payload-/Dateipfade, Originalintegrität, kontrollierten Originalversand und Transportdiagnosen aus. CLI-Prozesstests nutzen privates HOME/cwd und generierte Tokens; Transporttests rufen den echten HTTP-Client direkt auf. HTTP-Antworten kommen von einem Loopback-TCP-Fixtureserver. Es gibt keinen vollständigen Routenvergleich und keine flächendeckenden Feature-, Hilfe- oder Dokumentationsmatrizen.
- `build` prüft ESM-Syntax, lädt alle Command-Module und führt den Bin-Einstieg mit JSON-Hilfe in einem leeren privaten HOME aus. Die Source-Distribution benötigt keinen erzeugten Bundle.

Diese Gates belegen nur die konkret ausgeführten Fälle, keine vollständige CLI-Abdeckung und kein PostgreSQL-/Nest-/Browser-E2E. Fachliche und externe Freigaben benötigen eigene tatsächliche Nachweise.
