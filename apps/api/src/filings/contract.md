# Abgabeakte: Verbraucher-Vertrag

Dieser Vertrag konkretisiert `docs/CONTRACT.md` für API, Web, CLI und Export. Nur externe, vom Eigentümer dokumentierte Übermittlung. Kein ELSTER-Client und keine unabhängig verifizierte Behördenannahme.

## HTTP

Alle Pfade beginnen mit `/v1/filings`. GET benötigt Authentisierung und bei Tokens `read`. POST benötigt Eigentümerrolle und bei Tokens **beide** Scopes `write` und `admin`.

- `POST /`: `CreateFilingDto = { kind: 'ustva'; period: string; method: 'soll' | 'ist'; reason: string; replaces_id?: string; expected_snapshot_hash?: string }`. Weicht der berechnete Snapshot von `expected_snapshot_hash` ab, entsteht keine Akte: 409 `filing_stale`. `reason`: 1–2000 Zeichen, nicht nur Leerraum. UUIDs strikt validiert. Aktuell unterstützt der reale Berechner nur Monate und Quartale 2026, also `2026-01` bis `2026-12` und `2026-Q1` bis `2026-Q4`. Jahreszeiträume und andere Jahre liefern 400 `bad_period`. Keine Client-Summen, unbekannte Felder liefern 400. Erfolg 201 mit `FilingRecord`.
- `GET /?page=1&limit=25`: Integer `page >= 1`, `1 <= limit <= 100`; optional `kind=ustva`, `period`, `method=soll|ist`. Keine freien Sortier-/Filterausdrücke. Antwort `{ data: FilingRecord[]; total: number; page: number; limit: number }`, Sortierung `created_at DESC, id DESC`.
- `GET /:id`: 200 `FilingRecord`; fremde oder fehlende UUID 404 `not_found`.
- `POST /:id/events`: `{ type: 'submitted' | 'accepted' | 'rejected'; document_id: string; reference: string; note: string; expected_snapshot_hash?: string }`. Ein angegebenes `expected_snapshot_hash` ungleich `snapshot_hash` der Akte ergibt 409 `filing_stale`. `reference`: 1–200 Zeichen, `note`: 1–2000 Zeichen, jeweils nicht nur Leerraum. Erfolg 201 mit aktualisiertem `FilingRecord` einschließlich des neuen Ereignisses.

```ts
interface FilingRecord {
  id: string;
  tenant_id: string;
  kind: 'ustva';
  period: string;
  method: 'soll' | 'ist';
  version: number;                  // ab 1
  replaces_id: string | null;       // unmittelbare Vorgängerversion
  reason: string;
  created_by: string;               // authentisierte E-Mail
  created_at: string;               // UTC ISO-8601
  snapshot: UstvaSums;              // unverändert aus common/tax.ts
  snapshot_hash: string;            // SHA-256 des Berechner-Fingerprints
  official_form: UstvaOfficialForm | null; // beim Lesen aus snapshot abgeleitet, nie gespeichert
  source_booking_ids: string[];     // stabile Sortierung nach UUID
  status: 'prepared' | 'submitted' | 'accepted' | 'rejected'; // aus Ereignissen
  external_acceptance_verified: false;
  events: FilingEvent[];
}
interface FilingEvent {
  id: string;
  filing_id: string;
  tenant_id: string;
  type: 'submitted' | 'accepted' | 'rejected';
  document_id: string;
  document_sha256: string;
  document_bytes: number;
  reference: string;
  note: string;
  created_by: string;
  created_at: string;
}
```

`UstvaSums` bleibt die echte Struktur aus `apps/api/src/common/tax.ts`, einschließlich `mapping_version`, `source_rows`, Kennziffern, `blocking_issues`, `warn`, `status:'preview'` und `submission_ready:false`. Diese letzten beiden Felder kennzeichnen den Berechner und werden nicht zu einer amtlichen Versandfreigabe umgedeutet. Der äußere Aktenstatus dokumentiert ausschließlich die Benutzererklärung.

`official_form` ist die abgeleitete Formularsicht USt 1 A 2026 (volle Euro für Bemessungsgrundlagen, Cent für Steuer). Sie wird bei jedem Lesen aus dem gespeicherten Snapshot berechnet, verändert weder Snapshot noch Hash und ist für Snapshots ohne Schema 2026 `null`. Regeln: [../ustva/report-contract.md](../ustva/report-contract.md#amtliche-formularwerte-ust-1-a-2026).

## Zustände und Fehler

Eine Meldeaktenkette ist `(tenant_id, kind, period)`. Die Methodenwahl steht auf jeder Version. Bereits vorhandene Kette ohne `replaces_id`, falsche/nicht neueste Vorgängerversion oder fremde Periode: 409 `filing_version_conflict`. Fremde Vorgänger: 404. Folgeversionen ersetzen keine gespeicherten Bytes.

`submitted` ist genau einmal und nur für die neueste Version erlaubt. Journal/Fingerprint müssen noch übereinstimmen, sonst 409 `filing_stale`. Berechner-Klärungsfälle blockieren den Versand mit 409 `filing_blocked`. Vorheriger Versand für `accepted`/`rejected` erforderlich. Genau ein terminales Ereignis; ungültiger Übergang: 409 `filing_event_conflict`. Nach neuer Version kann eine externe Rückmeldung zur alten, tatsächlich versandten Version weiterhin erfasst werden.

Jedes Ereignis benötigt ein vorhandenes Dokument desselben Mandanten mit lesbarem Original. Die API prüft SHA-256 und Länge gegen die tatsächlichen Bytes, begrenzt auf 25 MiB. Fehlendes Dokument 404, fehlendes/inkonsistentes Original 409 `filing_evidence_invalid`. Übergröße 413 `payload_too_large`. Weder Dateiname noch Inhalt werden als amtliche Echtheitsprüfung gewertet. Keine Upload-Bytes oder Serverpfade im Ereignis-DTO.

## SQL und Export

Migration `0017_filing_records.sql` erzeugt drei Tabellen:

- `filing_records`: UUID `id` PK; `tenant_id` UUID FK; `kind`, `period`, `method` TEXT; `version` INTEGER; `replaces_id` UUID NULL; `reason`, `created_by` TEXT; `created_at` TIMESTAMPTZ; `snapshot` JSONB; `snapshot_hash` TEXT.
- `filing_sources`: `(tenant_id, filing_id, booking_id)` UUID composite PK; composite FKs auf `filing_records(tenant_id,id)` und `bookings(tenant_id,id)`.
- `filing_events`: UUID `id` PK; `tenant_id`, `filing_id`, `document_id` UUID; `type`, `document_sha256`, `reference`, `note`, `created_by` TEXT; `document_bytes` BIGINT; `created_at` TIMESTAMPTZ. Composite FKs auf Akte und Dokument. Eindeutig höchstens ein Versand und ein terminales Ereignis pro Akte.

Alle drei Tabellen sind UPDATE-/DELETE-/TRUNCATE-geschützt. INSERT-Historie liegt transaktional in `audit_events`, Entity `filing`, `filing_source`, `filing_event`. Export-/Backup-Reihenfolge: vorhandene Originaldokumente und Buchungen, dann `filing_records` nach `version ASC`, `filing_sources`, `filing_events` mit Versand vor Rückmeldung. Akten und ihre vollständigen Ursprungsbuchungs-Verbindungen müssen innerhalb derselben READ-COMMITTED-Transaktion wiederhergestellt werden. Deferred-Constraints prüfen die exakte Gleichheit zwischen `snapshot.source_rows[*].id` und `filing_sources`; nachträgliche fremde Quellen sind verboten. `audit_events` wie beim vorhandenen Restore zuerst. Keine Geheimnisse; Dokumentbytes über bestehende Originalexportlogik mitnehmen. Die Felder `status`, `source_booking_ids`, `events`, `external_acceptance_verified` sind API-Projektionen und keine SQL-Spalten.

## Konsistenz

Der Fingerabdruck nimmt Quellzeilen ganz auf. Später ergänzte optionale Spalten zählen nur mit gesetztem Wert (`ustva/row-shape.ts`), sonst fehlen sie wie vor ihrer Migration. Eine vor Migration 0067 vorbereitete Akte bleibt so `submitted`-fähig, solange sich die Quellen nicht tatsächlich geändert haben.

Die API verwendet den echten `UstvaService` mit einem ausschließlich an den laufenden Transaktionsclient gebundenen DatabaseService-Adapter. Der Berechner läuft unverändert. Journal- und rechnungsbezogene Lesequellen werden während Erzeugung und Versandprüfung per PostgreSQL SHARE-Tabellenlock gegen konkurrierende Writes geschützt. Aktenänderungen werden pro Mandant/Meldekette serialisiert. Kein globaler Singleton wird umgebogen. Diese konservativen kurzen Locks blockieren Journalwrites während der Aktenoperation und sind ein bewusstes Skalierungslimit.
