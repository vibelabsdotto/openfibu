# Buchhaltung: Journal und Anlagen

Freigegebener Umfang für das neue Frontend unter `/bookkeeping`: Tabs **Buchungen** und **Anlagen**, bestehende shadcn-/Base-UI-Komponenten und TanStack Table. Grundlage ist `.hermes/plans/plan-buchhaltung-2026-09-13.html`. Die unten beschriebenen Ergänzungen werden im aktuellen Auftrag implementiert; dieser Vertrag ist allein kein Laufzeitnachweis.

Keine neue freie Buchungserfassung, keine automatische Festschreibung, keine automatische Anschaffungsbuchung aus einem ungebuchten Beleg, keine Anlagenabgangserfassung und kein neuer Steuer-Sonderfall. Keine neuen Tests, Testframeworks oder Ersatz-Testskripte. Vorhandene Prüfungen und direkte lokale Browser-/HTTP-Prüfung bleiben Bestandteil der Abnahme. Keine Produktionseingriffe oder Deployments.

## Gemeinsame Regeln

Die neu beauftragte vollständige Umstellung auf die Periodensperre als einzigen Journalabschluss hat Vorrang vor den historischen Einzel-/Batch-Posting- und Sofort-AfA-Abläufen dieses Dokuments. Maßgeblich ist [CONTRACT.md, Periodensperre als gemeinsamer Journalabschluss](CONTRACT.md#periodensperre-als-gemeinsamer-journalabschluss). Historische Festschreibungen und bereits bestätigte Aufträge bleiben lesbar; das Entfernen eines Bedienwegs entfernt keine Historie. Die Umstellung gilt erst nach tatsächlicher Prüfung der betroffenen Fachabläufe als abgenommen.

- Der authentisierte Mandant ist die einzige Datenquelle. Benutzer-/Mandanten-/Sessionwechsel verwirft Auswahl, Detail und Vorschau. Schreibvorgänge prüfen dieselbe Identität vor und nach der Anfrage. Unklare Schreibantworten zuerst klären, nicht blind erneut ausführen.
- Geld bleibt SCALE=4, bestehende Minor-Unit-Berechnung und ROUND_HALF_UP. Euro-Strings dienen der Anzeige, nicht neuen Berechnungen im Browser.
- Bestehende `/v1/bookings`- und `/v1/assets`-Antworten bleiben kompatibel. Neue statische Routen stehen vor `:id`. Alle UUIDs, Datumswerte, Enums und Pagingwerte serverseitig validieren. Keine freien SQL-Sortierfragmente.
- In den folgenden Antwortformen sind `AccountRef = {id,number,name}` und `DocumentRef = {id,number,filename,date}`. Fehlende Beziehungen sind `null` bzw. leere Arrays, niemals erfundene Objekte.
- Alle Array-Ergebnisse haben stabile IDs. Pagination zählt denselben gefilterten Bestand; gleiche Sortierwerte erhalten einen ID-Tiebreaker.

## Journal lesen

`GET /v1/bookings/journal`

Query: `search`, `lifecycle=draft|posted|reversed`, `from`, `to`, `coa`, `origin=manual|invoice|payment|asset|import|correction|other`, `currency`, `page` ab 1, `limit` 1 bis 100, `sort=booking_date|amount|document_number`, `direction=asc|desc`. Standard: alle Jahre/Status, Datum absteigend, Seite 1, 25 Zeilen.

Antwort: `{ items: JournalRow[], total, page, page_size, years: number[] }`. `years` sind die verfügbaren Journaljahre des Mandanten, unabhängig von der gerade geladenen Seite.

`JournalRow`:
- `id`, `booking_date`, `tax_date`, `document_number`, `notes`, `currency`.
- `amount` als Minor-Integer, `amount_eur`, `tax_amount` als Minor-Integer, `tax_amount_eur`, `tax_rate`.
- `lifecycle`, `posting_kind`, `origin`, `created_at`, `updated_at`, `posted_at: string|null`, `reversal_of: string|null`, `reversed_by: string|null`.
- `tax_category`, `tax_subcase`, `tax_rate_status`, `input_tax_deduction`, `input_tax_deduction_percent`, `input_tax_deduction_basis`, `input_tax_deduction_reason`, `tax_context`, `tax_model_version`, `tax_rule_version` gemäß [Steuerfallmodell](TAX-MODEL.md). Nicht anwendbare/unbekannte Sätze bleiben `null`, nicht numerische Null. Historische Klassifikationsmetadaten sind keine neue Steuerauswahl.
- `debit_account: AccountRef|null`, `credit_account: AccountRef|null`, `contact: {id,name}|null`.
- `sources: {kind:'invoice'|'booking'|'bank'|'asset'|'document'|'import',id,label}[]`, `documents: DocumentRef[]`.

Jeder vorhandene `type=entry` genau einmal. Kein Gegenbuchungsfilter, keine Bankköpfe, keine nochmal aufgefalteten Kinder. Auch Steuerzeilen, Umbuchungen, Stornos und Altbestand bleiben erreichbar. `status:'ok'` ist kein Festschreibungsnachweis. Konten-/Vorzeichenwirkung entspricht der bestehenden serverseitigen Journalinterpretation einschließlich Import und Generalumkehr; die UI berechnet keine neue Richtung.

Suche über Belegnummer, Buchungstext, Kontakt, Kontonummer und Kontoname. `coa` trifft beide Seiten. Herkunft wird aus vorhandenen typisierten Beziehungen und `posting_kind` abgeleitet, nicht aus Notiztexten. Originale über Rechnung, Zahlung, Anschaffung und AfA-Ursprung mit auflösen und deduplizieren. Keine fremden Originale und keine leere direkte Belegliste als Beweis für fehlenden Nachweis verwenden.

`GET /v1/bookings/journal/:id`

Antwort: `JournalRow & { history: {id,action,actor,created_at,reason}[], issues: {code,message}[] }`. Nur Journal-Entries. Historie aus vorhandenen Auditdaten; keine frei erfundenen Statusereignisse. Ursprünge öffnen die konkreten vorhandenen Detailansichten. Bankquellen können über das bestehende `GET /v1/bookings/:id` gelesen werden, sind weiterhin keine Journalzeilen.

## Festschreibung

`POST /v1/bookings/posting-preview` mit `{ ids: UUID[] }`, 1 bis 100 eindeutige IDs.

Antwort: `{ ids: string[], fingerprint: string, can_post: boolean, items: JournalRow[], blocking_issues: {id,code,message}[], warning_issues: {id,code,message}[] }`.

Vorschau ist schreibfrei. Alle adressierten IDs gehören zum aktuellen Mandanten. Fachprüfung gemeinsam mit dem echten Writer: Entry-Typ, Entwurfsstatus, zwei verschiedene vorhandene Konten, Betrag, Steuerkonsistenz, offene Periode, tatsächliche Nachweise. `GET /v1/bookings/controls` ist kein Ersatz dafür. Fehlende fremde IDs geben keine fremden Details preis. Der Fingerprint bindet relevante Buchungsfelder, Nachweise und Periodenbedingungen. Falls vorhandene Prüfhelfer schreiben, zunächst einen gemeinsam verwendeten schreibfreien Prüfkern herauslösen.

`POST /v1/bookings/posting` mit `{ids: UUID[], expected_fingerprint: string, idempotency_key: UUID}`.

Antwort: `{ ids: string[], posted: true, replayed: boolean }`.

Nur die exakte Auswahl, eine Transaktion inklusive vorhandener Journal-Locks, Fachprüfungen und Audit. Keine unabhängige Schleife über HTTP-Einzelposts. Ein Blocker oder veralteter Fingerprint rollt die gesamte Auswahl zurück. Ein identischer wiederholter Auftrag liefert sein bestätigtes Ergebnis; derselbe Schlüssel mit anderem Inhalt wird abgewiesen. Wiederholungsschutz ist mandantengebunden und dauerhaft, etwa über ein eindeutig adressiertes vorhandenes Auditereignis unter dem Journal-Mandantenlock. Keine unnötige zweite Journaltabelle.

`GET /v1/bookings/posting/:key` liefert `{ids,posted:true,replayed:true}|null` für den aktuellen Mandanten zur Klärung ungewisser Antworten. Null bedeutet kein bestätigter Abschluss; ein noch laufender ursprünglicher Request kann später committen. Nur derselbe idempotente Auftrag darf wieder aufgenommen werden.

Bekannte neue Fehlercodes: `posting_changed`, `posting_blocked`, `idempotency_conflict`, `entry_required`; weitere vorhandene Fachcodes bleiben erhalten. Blocker liefern konkrete ID/Code/Message-Paare. Die UI verwendet sichere eigene deutsche Meldungen. Normale Schreibrechte gelten, kein pauschales Owner-only.

Das bestehende Einzel-Posting sowie direktes Festschreiben über Create und Update verwenden denselben Prüfkern einschließlich Entry-Typguard. Create und Update ändern zunächst den Entwurf und führen die Festschreibung innerhalb derselben Transaktion aus. Keine Bankquelle darf über diese Pfade festgeschrieben werden. Journal-Mandantenlock stets vor Buchungszeilenlocks nehmen, auch bei Bearbeitung, Storno und Belegverknüpfung. Bestehende Import-/Rechnungswriter und fachliche Korrekturwege bleiben unverändert.

UI: Checkboxen für Entwürfe, Kopfcheckbox nur aktuelle Seite. Auswahl bei Filter-/Seiten-/Identitätswechsel löschen. Vorschau bindet exakt die Auswahl. Dialog nennt Anzahl, Zeitraum und Unveränderbarkeit. Nach Commit alle adressierten IDs zurücklesen. Erst dann Toast und Aktualisierung der Tabellen. Keine automatische Periodensperre.

## Anlagen lesen

`GET /v1/assets/register?year=YYYY&search=&status=active|depreciated|disposed&page=1&limit=25`

Antwort: `{items: AssetRegisterRow[],total,page,page_size,year,years:number[],issues:{code,message}[]}`.

`AssetRegisterRow` erweitert das vorhandene `AssetDto` um:
- `category_name: string|null`, `asset_status:'active'|'depreciated'|'disposed'`.
- `planned_depreciation: number|null`, `posted_depreciation:number`, `book_value:number|null`, `book_value_start:number|null`, jeweils Minor-Units.
- `reconciliation_status:'reconciled'|'review_required'`, `pending_depreciation_years:number[]`, `disposed_at:string|null`.
- `documents:DocumentRef[]`, `fixed_asset_account:AccountRef|null`, `depreciation_account:AccountRef|null`.

Jahresbestand bis 31.12., nur tatsächlich bis zu diesem Stichtag angeschaffte Anlagen. Planbetrag und gebuchte AfA getrennt. Tatsächliche Buchwerte und Abstimmhinweise aus derselben Logik wie `/v1/reports/asset-register?year=YYYY`, keine zweite Browserberechnung. Bei fehlender gesicherter Basis kein erfundener bestätigter Buchwert. Voll abgeschrieben ist nicht gleich abgegangen; Abgang nach dem ausgewählten Stichtag darf den historischen Status nicht ändern.

`GET /v1/assets/:id` bleibt additiv kompatibel mit vorhandenem AssetDto, `schedule`, `children`, `disposal`; ergänzt `documents:DocumentRef[]`, `fixed_asset_account:AccountRef|null`, `depreciation_account:AccountRef|null`. Schedule bleibt die vorhandene `ScheduleDto`-Form mit `year,amount,amount_eur,book_value_start,book_value_start_eur,book_value_end,book_value_end_eur,posted,booking_id`.

## Anlage erfassen

`GET /v1/assets/acquisitions?search=&document_id=&page=1&limit=25`

Antwort: `{items: Acquisition[],total,page,page_size}`.

`Acquisition = {id,booking_date,amount,amount_eur,currency,document_number,notes,fixed_asset_account:AccountRef,depreciation_account:AccountRef,allowed_methods:('linear'|'declining'|'gwg')[],documents:DocumentRef[]}`.

Nur tatsächlich geeignete, noch nicht einer Anlage zugeordnete, festgeschriebene Anschaffungen des Mandanten. Voraussetzungen aus dem vorhandenen `checkAcquisition` und Kontenmapping gemeinsam verwenden. Steuer, Eröffnungsbestände oder Importvorzeichen nicht erraten. Ein sichtbarer Belegbezug ist erforderlich; über vorhandene Ursprünge belegte Anschaffungen sind zulässig. Suche nach Beleg, Text, Datum und Betrag. `document_id` ermöglicht den zusätzlichen Einstieg aus einem Beleg, ohne eine ungeeignete Buchung zu wählen.

`POST /v1/assets/preview` mit der bestehenden `CreateAssetDto`-Form. Antwort `{schedule:ScheduleDto[],fingerprint:string}`. Validiert dieselben Voraussetzungen, Felder, Konten und Methoden wie Create. Keine Datenänderung, keine Inventarnummernvergabe und keine Audit-Schreibwirkung. Die vorhandene `computeSchedule`-Fachlogik gemeinsam verwenden.

`POST /v1/assets` akzeptiert additiv `expected_fingerprint?: string`. Das neue UI übermittelt den Wert aus der gerade gültigen Vorschau. Bestehende Aufrufer bleiben kompatibel. Bei veränderter Grundlage `asset_preview_changed`; doppelte Anschaffungszuordnung bleibt gesperrt. Wiederholung eines unklaren Create zuerst durch Liste und exakte `booking_id` klären, nicht eine zweite Anlage anlegen. Name, Anschaffung, Wert, Methode, Dauer, Konten und Plan zurücklesen.

Das bestehende Kategorien-API liefert die Kategorieauswahl. Kategorie/Dauer dürfen vorgeschlagen, aber nicht heimlich als fachliche Freigabe gespeichert werden. Inventarnummer erst bei Create. Keine neue AfA-Methode, keine Preis-/Rechenlogik aus Lexware übernehmen. Der Vertragstext aus dem historischen v1-Modell zu freiem Live-Plan, optionaler Anschaffung und frei änderbaren Finanzfeldern gilt nicht für diesen aktuellen Ablauf.

Bestehendes `PUT /v1/assets/:id` bleibt auf Name/Notiz begrenzt, DELETE bleibt gesperrt. `POST /v1/assets/:id/depreciations {year}` schreibt weiterhin ausdrücklich und sofort die Jahres-AfA zum 31.12. fest. Dialog nennt diese Wirkung, Jahr, Betrag und Konten. Anschaffung, Vorjahres-AfA und Periodenschutz bleiben aktiv; nach Aktion Anlage und Journalzeile erneut lesen. Bei Timeout Zustand und konkretes Jahr prüfen. Vorhandene Abgänge nur lesbar, nicht als Statusschalter.

## UI-Komposition und Prüfgrenzen

Seitenkopf und unterstrichene Tabs aus Rechnungen, Table/Filter/Pagination aus Rechnungen und Belegen. Rechts öffnender echter Drawer, mobil volle Breite, native Tabellen- und Tastatursemantik, Menüauslöser getrennt vom Zeilenklick, Fokus zurück zum Auslöser. Lange Tabellen innerhalb ihres Bereichs scrollbar. Keine Charts/Kennzahlenkarten. Lade-, Leer-, Fehler- und Disabled-Zustände. Keine falsche Erfolgsmeldung durch verspätete Requests.

Direkte lokale Abnahme umfasst vollständige IDs/Pagination, Herkunft und Originalbeleg, Einzel-/Batch-Posting inklusive Blocker/Konflikt/Wiederholung, Anlagenerstellung mit Vorschau/Zurücklesen sowie einmalige AfA und deren Journalzeile. Keine neuen Tests schreiben. Vorhandene Prüfungen gemäß AGENTS.md ausführen; übersprungene oder blockierte Prüfungen separat nennen.
