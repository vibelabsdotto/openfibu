# Bankanbindung

Dieser Zusatz zu CONTRACT.md beschreibt den lesenden Zugriff auf Bankkonten. Er ist Implementierungsvertrag, kein Nachweis einer Bankkompatibilität. Die Oberfläche gehört nach `apps/web`, die Bankkommunikation ausschließlich in die NestJS-API.

## Ein Abruf, mehrere Anbieter

Es gibt genau einen Abruf für alle Bankkonten. Woher die Umsätze kommen, entscheidet je Verbindung ein Anbieter (`apps/api/src/banking/banking.providers.ts`). Vorhanden sind FinTS (deutsche Banken mit Bankleitzahl) und Vivid (`vivid.ts`). Ein Anbieter beschreibt seine Eingabefelder, prüft die Adresse und öffnet eine Sitzung, die Konten, Umsätze, Salden und Originale liefert. Rechte, Zugangsdaten, Zeitraum, Vorschau, Dublettenprüfung, Übernahme und Audit liegen einmal im Bankdienst. Eine weitere Bank ist ein weiterer Anbieter, ohne neue Route, neuen CLI-Befehl oder neue Seite.

## Grenzen

- Nur Lesen, mehrere Verbindungen und Konten pro Mandant, Abruf auf ausdrücklichen Auftrag. Kein zentraler Banking-Proxy, kein Cronjob, Redis oder Dauer-Service.
- Ein API-Prozess verwaltet kurzlebige, höchstens zehn Minuten gültige Dialoge und den Stand des letzten Abrufs je Mandant. GET darf keinen Bankabruf auslösen.
- `FINTS_API_REPLICAS` hat den Standard `1`. Jeder andere oder ungültige Wert sperrt Banking mit `fints_single_process_required`.
- Zugangsdaten (Anmeldename und PIN, API-Schlüssel) liegen ausschließlich verschlüsselt in der Datenbank, siehe „Zugangsdaten“. TANs stehen nur im Request-Body und im flüchtigen Dialogspeicher. Beides nie in URLs, Query-Caches, Browser-Storage, Logs, Audit oder Export.
- `FINTS_PRODUCT_ID` ist Betreiberkonfiguration und nur für FinTS nötig. Ohne gültige Produkt-ID ist dieser Anbieter gesperrt, andere bleiben nutzbar. Lesen, Umbenennen, Zurücksetzen der TAN-Auswahl und Trennen gehen immer. Registrierung, Distributionsklärung und echte Bankabnahme sind externe Voraussetzungen.
- Die Adresse der Vivid-API steht fest im Code. Keine Eingabe kann einen gespeicherten Schlüssel an ein anderes Ziel schicken.
- Ausschließlich gebuchte EUR-Umsätze werden offene Bankköpfe. Vorgemerkte bleiben liegen und stoppen den Abruf nicht. Keine Festschreibung, keine Überweisung.

## Rechte und Fehler

Alle aktiven Banking-/Verbindungs-/Importaktionen verlangen `owner`. Grundsätzlich ist eine aktive Web-Session nötig; die im Abschnitt „Zugangsdaten“ genannten Abrufschritte akzeptieren zusätzlich den API-Token eines Inhabers mit passendem Scope. `GET /v1/banking/status` darf einer authentisierten Session `can_manage:false` liefern; es enthält keine Geheimnisse. Übrige Banking-Routen weisen Member und Tokens ab. Importierte Fachdaten folgen bestehenden Mandantenrechten.

Verbindungsvorgänge binden sich an die tatsächliche Auth-Session, nicht bloß an Benutzer-ID oder frei gesendete Header. Mandant bei jeder Abfrage, jeder Quelle und jedem Fremdschlüssel prüfen. Sessionstatus bei jeder Fortsetzung erneut authentisieren. Vorgänge abgelaufener/deaktivierter Sessions dürfen nicht fortgesetzt werden.

Fehler folgen `{error:string, message?:string, fields?:{path:string,message:string}[]}`. Nachrichten sind deutsch, bereinigt und ohne rohe Bankantwort. `409` kann einen aktiven konkurrierenden Vorgang, eine veraltete Vorschau oder einen konkreten Fachkonflikt bezeichnen. Clients unterscheiden erlaubte Fehlercodes; ein unbekannter Konflikt beweist weder einen Parallelvorgang noch die Notwendigkeit einer erneuten Anmeldung. `410` bezeichnet eine abgelaufene flüchtige Operation; `422` ungültige Felder; `503` fehlende Banking-Konfiguration. Konten/Importe aus fremden Mandanten nicht offenlegen.

## API

Die folgenden JSON-Formen sind der verbindliche gemeinsame Vertrag von API und Web. Optionale Felder dürfen fehlen. Listenantworten sind `{items: T[], total:number}`; bei umfangreicher Historie `?page=1&limit=50` mit begrenztem Limit.

### Status und Verbindungen

- `GET /v1/banking/status` → `{configured:boolean, can_manage:boolean, reason:string|null, product_version:string, credential_storage:{available:boolean, reason:'fints_credentials_key_missing'|null}, banks:Bank[]}`. `configured` heißt: mindestens ein Anbieter ist nutzbar. `Bank` = `{id, name, description, available, reason, address:Field[], credentials:Field[]}`, `Field` = `{name, label, hint?, secret?, numeric?}`. Das Web zeigt beim Verbinden genau diese Felder. Fehlende FinTS-ID: `reason:'fints_product_id_missing'`. Instanzkonfiguration ist keine Live-Bankprüfung.
- `GET /v1/banking/connections` → Connection-Liste.
- `POST /v1/banking/connections` mit `{bank?, name, …Felder des Anbieters}` → Connection, HTTP 201. `bank` ist standardmäßig `fints` (`bank_id`, `bank_url`, `user_id`, `pin`); `vivid` braucht nur `api_key`. Kein Bankkontakt. Die Zugangsdaten werden im selben Schritt verschlüsselt gespeichert. Gibt es für dieselbe Bank schon eine Verbindung ohne Zugangsdaten, wird sie samt Konten weiterbenutzt. `bank_id` exakt acht Ziffern, `bank_url` öffentliches HTTPS-Ziel ohne URL-Credentials, Fragment und Sonderport. Das Web zeigt die Domain vor der PIN-Eingabe.
- `PATCH /v1/banking/connections/:id` mit `{name?:string, reset_tan?:boolean}` → Connection. Bei aktivem Dialog ablehnen. Kein Austausch der Bankadresse in einer bestehenden authentisierten Verbindung.
- `DELETE /v1/banking/connections/:id` → `{id,status:'disconnected'}`. Zugangswerte und Dialogzustand entfernen, Finanzhistorie und Kontenstamm erhalten.

Connection:

```ts
{
  id: string; name: string; bank: string; // Anbieter: 'fints' | 'vivid'
  bank_id: string; bank_url: string;
  user_id_hint: string;
  status: 'draft' | 'connected' | 'disconnected' | 'error';
  selected_tan_method_id: number | null;
  selected_tan_media_name: string | null;
  last_sync_at: string | null;
  credentials: { stored: boolean; updated_at: string | null };
  accounts: LinkedAccount[];
}
// Kein vollständiges BankingInformation/FinTSConfig in dieser Antwort.
// LinkedAccount:
{
  id: string; bank_account_id: string; account_key: string;
  name: string; iban: string; currency: string; can_sync: boolean;
  last_sync_at: string | null;
  balance_eur?: string | null; balance_as_of?: string | null;
}
```

### Abruf aller Konten

- `POST /v1/banking/sync` mit `{from?, to?, account_ids?, preview?}`, alles optional → HTTP 202 mit dem Stand. Ruft alle verbundenen Banken gleichzeitig ab. Läuft schon ein Abruf des Mandanten, kommt dessen Stand zurück, ein zweiter startet nicht. `account_ids` sind `bank_accounts.id`. Ohne verbundene Bank `409 no_bank_connection`, für ein Konto ohne Bankzugang `422 account_not_supported`.
- `GET /v1/banking/sync` → derselbe Stand zum Mitlesen, ohne Bankwirkung.

```ts
{
  id: string|null; preview: boolean; started_at: string|null;
  state: 'idle'|'running'|'waiting'|'completed'|'incomplete';
  accounts: { // jedes Bankkonto gleich aufgebaut
    id: string; name: string; iban: string;
    connection_id: string|null; connection_name: string|null;
    state: 'manual'|'idle'|'setup_required'|'running'|'waiting'|'done'|'failed';
    from: string|null; to: string|null;
    gap: {from: string; to: string}|null; // liefert die Bank nicht mehr
    new: number; duplicate: number;
    review: number; review_import_id: string|null; import_id: string|null;
    last_sync_at: string|null; last_transaction_date: string|null;
    balance_eur: string|null; balance_as_of: string|null;
    difference_eur: string|null; // Bankstand minus Bücher
    operation: Operation|null; // nur bei waiting
    error: {code: string; message: string}|null;
  }[];
}
```

- **Zeitraum:** je Konto ab dem letzten übernommenen Stand mit drei Tagen Überlappung, beim ersten Mal 30 Tage. Tage mit nie übernommenen Umsätzen aus alten, nicht verworfenen Vorschauen ziehen den Beginn zurück, soweit die Bank noch liefert (FinTS 365, Vivid 89 Tage). Was davor liegt, steht als `gap` am Konto.
- **Übernahme:** Neue, eindeutige Umsätze werden sofort offene Bankköpfe, eindeutige Rechnungszahlungen werden bei jeder Bank gleich zugeordnet. `review`-Fälle bleiben im Importlauf offen, der Lauf bleibt dann `preview`. Mit `preview:true` wird nichts übernommen.
- **Ausfall:** Jede Bank läuft für sich. Scheitert eine oder wartet sie auf eine Freigabe, werden die anderen fertig und übernommen. Die App-Freigabe fragt der Server selbst bei der Bank ab und übernimmt danach, auch wenn kein Client mehr mitliest.
- **Abgleich:** `difference_eur` ist der Bankstand minus Buchsaldo desselben Tages samt noch nicht zugeordneter Umsätze. Null heißt: kein Umsatz fehlt oder ist doppelt. Während eines Abrufs und bei mehreren Konten auf einem Sachkonto `null`.
- Der Stand liegt im Prozessspeicher. Nach einem Neustart ist er `idle`, übernommene Umsätze stehen in der Datenbank.

### Vorgang bei der Bank

- `POST /v1/banking/connections/:id/operations` mit `{action:'connect'}` → Operation, HTTP 202 mit `state:'running'`, ohne auf Bank-I/O zu warten. Verwendet die gespeicherten Zugangsdaten (`409 credentials_missing`, wenn keine vorliegen). Nur Web-Session. Kein automatischer Login-Retry.
- `GET /v1/banking/operations/:id` → Operation, ohne Bankwirkung.
- `POST /v1/banking/operations/:id/continue` mit genau einer zum Zustand passenden Auswahl `{tan_method_id:number}` oder `{tan_media_name:string}` oder `{tan:string}` → HTTP 200 mit Operation im Zustand `running`. Fortschritt per GET lesen. Bei `approval_pending` wartet der Server selbst im Takt der Bank; `{}` liefert nur den Stand.
- `POST /v1/banking/operations/:id/cancel` → Operation mit `cancelled`, temporäre Geheimnisse verwerfen.
- `PUT /v1/banking/connections/:id/accounts` mit `{operation_id:string,accounts:{account_key:string,bank_account_id?:string,name?:string,skr_account?:string}[]}` → Connection. Die Konten müssen aus dem angegebenen eigenen `accounts_available`-Vorgang stammen. Bestehenden Nicht-Kassen-Kontenstamm zuordnen oder nach geprüfter Identität anlegen, ohne `skr_account` mit dem ersten freien Konto von 1800 bis 1889. Pro Fachkonto höchstens ein aktiver Bankzugang. Erfolgreicher Connect erst nach Rücklesen bestätigen.

Operation:

```ts
{
  id: string; connection_id: string; action: 'connect'|'sync';
  state: 'running'|'select_tan_method'|'select_tan_media'|'tan_required'|
    'approval_pending'|'accounts_available'|'preview_ready'|'completed'|
    'failed'|'expired'|'cancelled';
  expires_at: string;
  tan_methods?: {id:number,name:string,decoupled:boolean}[];
  tan_media?: string[];
  challenge?: {text:string,decoupled:boolean,retry_after_ms:number};
  accounts?: DiscoveredAccount[];
  import_id?: string;
  error?: {code:string,message:string};
}
// DiscoveredAccount:
{
  account_key:string; account_number:string; sub_account:string;
  iban:string; bic:string; name:string; holder:string;
  currency:string; can_sync:boolean; can_balance:boolean;
}
```

Der Browser behandelt Bank-Challenge-Text als Text. Unbekannte optische Verfahren/Challengeformate werden klar abgewiesen statt unsicher interpretiert. Die Auswahl eines TAN-Verfahrens kann eine zweite Synchronisierung erfordern. Auch Saldo/Umsatzabruf kann eine neue Challenge auslösen. Keine automatische Auswahl des ersten Kontos/Verfahrens.

### Import

- `GET /v1/banking/imports` → Liste von ImportSummary, mandantengebunden, neueste zuerst.
- `GET /v1/banking/imports/:id` → ImportDetail.
- `POST /v1/banking/imports/:id/commit` mit `{version:number,transaction_ids:string[],reviewed_ids?:string[]}` → ImportDetail. Ausschließlich gespeicherte Datensätze dieser Vorschau übernehmen, nie Beträge aus dem Commit-Request. Review-Fälle verlangen eigene ausdrückliche Auswahl/Bestätigung. Bereits importierte Identitäten dürfen auch mit Review nicht erneut angelegt werden. Wiederholter identischer Commit liefert das bestehende Ergebnis; widersprüchliche Wiederholung 409. Commit auf eine verworfene Vorschau → `409 import_discarded`.
- `POST /v1/banking/imports/:id/discard` mit `{version?:number}` → `{ok:true,id,discarded:true,replayed:boolean,import:ImportDetail}`. Fachaktion für offene Vorschauen (`status:'preview'` → `'discarded'`), kein Löschen: Vorschauzeilen, Bankoriginale und Historie bleiben erhalten. Unter Mandanten-Journalsperre, Audit `banking.import.discard`. Wiederholung auf eine verworfene Vorschau liefert denselben Stand mit `replayed:true`. Abweichende `version` → `409 preview_stale`; übernommene oder fehlgeschlagene Läufe → `409 import_not_preview`. Owner-Web-Session wie alle Bankaktionen, kein API-Token.

Der Commit benötigt keine Erfassungsrichtlinie und keine allgemeine Owner-Erfassungsbegründung. Die ausdrückliche Bestätigung konkreter Dubletten-/Identitätsprüffälle über `reviewed_ids` bleibt davon unabhängig erforderlich. Bankoriginale und Vorschau liegen bereits vor der Übernahme vor; die Übernahme legt ausschließlich Bankquellen mit `type:'bank'` an, keine Journalzeilen und keine Rechnungszahlungen. Historische Quellen sind auch bei gesperrter Journalperiode erfassbar, ohne Buchungs-/Valutadaten zu verschieben oder die Periodensperre für spätere Journalbuchungen aufzuheben.

Die Rücklesung über `/v1/bookings` trennt `allocation_status:'unassigned'|'partial'|'complete'` und `journal_status:'unposted'|'partial'|'posted'`. `status:'linked'` bleibt aus Kompatibilitätsgründen erhalten und bedeutet nicht festgeschrieben. Bankquellen werden im Abschluss auf Originalintegrität und vollständige tatsächlich gebuchte Zuordnung geprüft, nicht auf die Festschreibung des Bankkopfs selbst. Optionale interne Fristen sind Hinweise; fehlende Policy ist kein Import- oder Abschlussblocker. Details stehen im vorrangigen Abschnitt „Erfassung, Zuordnung und Journal getrennt“ des Hauptvertrags.

```ts
// ImportSummary
{
 id:string; connection_id:string; connection_name:string;
 status:'preview'|'committed'|'failed'|'discarded'; version:number;
 from:string; to:string; created_at:string;
 counts:{new:number,duplicate:number,review:number,unsupported:number,imported:number};
}
// ImportDetail = ImportSummary & {items: ImportItem[]}
// ImportItem
{
 id:string; bank_account_id:string; account_name:string;
 booking_date:string; value_date:string|null;
 amount:number; amount_eur:string; currency:string;
 counterparty_name:string; counterparty_iban:string; purpose:string;
 status:'new'|'duplicate'|'review'|'unsupported'|'imported';
 review_reason:string|null; booking_id:string|null;
}
```

Beträge SCALE=4/ROUND_HALF_UP wie im Hauptvertrag. Exakte Dezimalquelle erhalten, nicht nur gerundete JS-Floats. Mehrseitige CAMT-/MT940-Antworten vollständig abholen, Originalbytes mit Hash archivieren. Parserfehler, fehlende Teile oder fatale Bankcodes blockieren auch bei gleichzeitigem Freigabecode. Nur vollständige erfolgreiche Abrufe aktualisieren `last_sync_at`.

Dedupe ist kontobezogen. Stabile Bankreferenz verwenden, `NOTPROVIDED`/leere/wiederverwendete Werte ausschließen. Fallback-Fingerprint muss identische Mehrfachumsätze erhalten; nicht bloß Datum+Betrag oder globale Listenposition als ID. Änderungen/Überschneidungen mit WISO/Altbestand ohne sicher bekannte Kontoidentität bleiben prüfpflichtig. Bankbewegung und Ledger-Entry nicht verwechseln.

## Zugangsdaten

Jede Verbindung braucht gespeicherte Zugangsdaten. Ohne `FINTS_CREDENTIALS_KEY` lässt sich keine Bank verbinden oder abrufen.

- `PUT /v1/banking/connections/:id/credentials` mit den `credentials`-Feldern des Anbieters (`{user_id, pin}` oder `{api_key}`) → Connection. `DELETE /v1/banking/connections/:id/credentials` → Connection. Nur Inhaber mit Web-Session, nie per API-Token (`403 session_required`), nicht während eines aktiven Vorgangs, nicht für getrennte Verbindungen. Audit `banking.credentials.store` bzw. `.delete` nur mit `{stored, replaced|removed}`.
- Gespeichert wird ausschließlich AES-256-GCM-Chiffrat in `bank_connection_credentials`, gebunden an Mandant und Verbindung (AAD), mit Schlüsselfingerabdruck `key_id`. Der Schlüssel kommt aus `FINTS_CREDENTIALS_KEY` (32 Bytes base64) der Server-Umgebung, nie aus DB oder Repo, und gilt für alle Anbieter. Ohne gültigen Schlüssel `503 fints_credentials_key_missing`; ein geänderter Schlüssel ergibt `409 fints_credentials_key_changed` und verlangt neue Eingabe. Trennen löscht die Zugangsdaten.
- Keine Route gibt Login, PIN, API-Schlüssel, Chiffrat oder Teile davon zurück, auch nicht maskiert; `Connection.credentials` enthält nur `stored` und `updated_at`, `user_id_hint` ist dann leer. Logs, Fehlermeldungen, Audit und Exporte enthalten keine Werte. Die Tabelle ist wie `api_tokens` von Backup und Z3 ausgeschlossen; nach einem Restore werden Zugangsdaten neu eingetragen.
- Owner-API-Token (Scope `read` für GET, `write` für POST) dürfen: `GET status`, `GET connections`, `GET sync`, `POST sync`, `GET operations/:id`, `POST operations/:id/continue` ohne `tan`, `POST operations/:id/cancel`, `GET imports`, `GET imports/:id`, `POST imports/:id/commit`. Eine TAN, Verbinden, Ändern und Trennen, Zugangsdaten, Kontenzuordnung, Rücknahme, Verwerfen und Wiederaufnahme bleiben Web-Session. Jede Prüfung liest Token und Inhaberrolle live aus PostgreSQL, auch in den Transaktionen von Vorschau und Commit.
- Ein `connect`-Vorgang gehört der startenden Web-Session, andere erhalten `404`. Einen Abruf darf jeder Inhaber des Mandanten mitlesen und freigeben. Audit von Vorschau, Fehlschlag und Commit trägt bei Tokens `via:'token', token_id`.

### Vivid

- Der Inhaber legt in Vivid einen API-Schlüssel an, der Konten und Umsätze lesen darf. Er gilt höchstens 180 Tage und braucht einen bezahlten Tarif.
- Eine Beschränkung auf IP-Adressen ist bei Vivid freiwillig. Wer sie setzt, trägt die öffentliche IP-Adresse des Servers ein, auf dem OpenFibu läuft. Sonst folgt `vivid_address_not_allowed`.
- Übernommen werden Umsätze mit `state: completed` in EUR. Buchungstag ist `show_at`, ersatzweise `created_at`, in Europe/Berlin. Die Umsatz-ID von Vivid bleibt die Identität, auch wenn sich Beschreibungen ändern. Originalseiten liegen als `bank_source` im Format `vivid` mit SHA-256.
- Quelle: [Vivid Business API](https://api.prime.vivid.money/sme-integration/docs/).

## Daten und Originale

Die Tabellen heißen `bank_connections`, `bank_account_links`, `bank_sync_runs`, `bank_sources` und `bank_transactions`. `bank_accounts` bleibt Fachstamm; `bookings.bank_account_id` ordnet Bankköpfe zu und ist für Altdaten nullable. Jede dauerhafte Beziehung ist tenant-sicher abgesichert. Flüchtige PIN/TAN/Challenges/Clientobjekte gehören in keine dieser Tabellen. Zugangsdaten liegen ausschließlich verschlüsselt in `bank_connection_credentials`.

`bank_connections.banking_info` enthält ausschließlich eine validierte `{systemId}`. Erfolgreiche Kontenzuordnung und vollständig gespeicherte Abrufe aktualisieren sie atomar. Der FinTS-Adapter verwendet sie beim nächsten Abruf; BPD/UPD werden neu abgerufen. Ungültige Metadaten werden verworfen. TAN-Reset und Trennen löschen den Cache. Öffentliche DTOs und Exporte enthalten ihn nicht.

Originale ausschließlich über vorhandenen Dokumentenspeicher. Dokumentart für Banknutzdaten, erlaubte MIME-Typen und Contentvalidierung gezielt ergänzen; CAMT ist keine XRechnung. Datensätze, offener Bankkopf, Quellenbezug und Audit in einer Transaktion committen. Vor Commit Originalexistenz/Hash prüfen. Keine BookingsService-Auto-Link-/Posting-Abkürzung.

Backup-/Prüfexport-Allowlist, FK-Reihenfolge und Dokumentexport müssen neue Fachtabellen abdecken. Persistierbare Bankparameter, Login-Kennung und gewählte TAN-Medien werden nur über explizite Exportprojektion ausgelassen; Fachhistorie, Quellen, IDs und Dedupe bleiben erhalten. Restore-Verbindungen sind getrennt und verlangen erneute Authentisierung. Trennen/Restore dürfen keine finanzielle Historie löschen.

## Interne Adaptergrenze

`apps/api/src/banking/fints/types.ts` definiert die Sitzung, die jeder Anbieter liefert: `FintsSessionOptions`, `FintsSession`, `FintsStep`, `FintsAccount`, `FintsTransaction`, `FintsSource` und `FintsBalance`. `apps/api/src/banking/fints/index.ts` exportiert `createFintsSession(options): Promise<FintsSession>` und `validateBankEndpoint(url): Promise<string>`.

Der Adapter kapselt lib-fints und transiente Weiterführung vollständig. `connect` liefert nächste erforderliche Aktion oder Konten; `sync` verarbeitet ausgewählte Konten, Saldo und Umsätze einschließlich weiterer Challenges und liefert `preview_ready` mit Originalen und normalisierten Zeilen. `continue` setzt den vorherigen tatsächlichen Geschäftsvorfall fort. `close` beendet bestmöglich den Bankdialog und wirft Referenzen auf Zugangsdaten ab. Adapter-Fehler tragen einen stabilen `code`, aber keine rohen Bank-/HTTP-Antworten.

Eigener abgesicherter Transport muss bei jedem Verbindungsaufbau HTTPS/TLS und tatsächliche DNS-Ziele prüfen: keine privaten, Loopback-, Link-local-, Metadaten-, Multicast-/reservierten IPv4-/IPv6-Adressen, keine Redirects, begrenzte Zeit/Antwortgröße/Seitenzahl. Bankparameter dürfen die bestätigte Bankadresse nicht überschreiben. Keine globalen fetch-/console-Monkeypatches. Kleine reproduzierbare lib-fints-Patches sind zulässig, inklusive Lizenz-/Source-Hinweisen und Nachweis im Produktions-Build.

## Lokale Abnahme und Scope

Vorhandene npm-/Jest-/Vitest-Werkzeuge verwenden, kein neuer Testrunner. Gezielte Regressionen für Adapter-, Mandanten-/Session-, Import- und Restorefehler ergänzen. Laufzeitnachweise klar von Offline-Fixtures und Live-Bankzugriff trennen. Kein Testlogin mit erfundener Produkt-ID und keine Bank-Credentials im Chat.

PostgreSQL-Prüfungen ausschließlich am vorhandenen Docker-Postgres mit exakt `VA_ISO_DB=postgres://postgres@127.0.0.1:55436/vibeaccounting_dev`; zufälliges eigenes Schema und ausschließlich eigene Testdaten. Setup/Cleanup vor Ausführung lesen. Keine Produktionstests, keine Commits/Pushes/Deployments ohne gesonderten Auftrag.
