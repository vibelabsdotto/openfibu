# Pflichtfelder: implementierter Backend-Vertrag und Elternintegration

Historischer Integrationshandoff. Die darin genannten Einzeltests und damaligen Testzahlen gehören nach der freigegebenen Testreduktion nicht mehr zum ausführbaren Restbestand. Aktuelle Abnahmegrenzen stehen in `../../../../../docs/CONTRACT.md#testumfang`; die nachstehenden Testberichte sind keine heutige Abdeckungszusage.

Ticket `3d78f86d-c2d3-81ea-89c0-d9360b0154cb`. Dieser Ordner enthält ausführbaren Backend-Code, keinen registrierten zweiten API-Pfad. Die bestehenden Controller, DTOs, Renderer und Services wurden wegen der exklusiven Schreibrechte nicht verändert. `store.pg.spec.ts` verwendet einen lokalen Testcontroller mit dem echten Store, echten Transaktionen, dem echten `FlatErrorFilter` und nativem PostgreSQL. Er ersetzt keinen Nachweis der produktiven Authentisierung oder der Web-/CLI-Verkabelung.

## Öffentliche Funktionen

- `prepareTemplate(input, currentContext): PreparedTemplate`
- `prepareDraft(input, currentContext): PreparedDraft`
- `mergeDraftUpdate(previous, patch, currentContext): PreparedDraft`
- `copyTemplateToDraft(template, request, currentContext): PreparedDraft`
- `inspectRequiredFields(snapshot, stage): FieldIssue[]`. Lesende Bestandsdiagnose ohne Vervollständigung.
- `recheckInvoice(snapshot, 'finalization' | 'send', options): void`. Prüft den tatsächlichen Snapshot. `options.authoritative` ist zwingend eine synchrone, echte Format-/Geschäftsfallprüfung, niemals ein vom HTTP-Client geliefertes Flag. Bei Versand ist zusätzlich `channel: 'email' | 'download'` erforderlich, bei E-Mail optional `to`. Der Store versendet nichts.
- `resolvePaymentTerms`, `resolveMonthPeriod`, `validateTemplatePeriod`.
- `RequiredFieldsStore`, Konstruktor mit `DatabaseService` oder strukturell kompatiblem `db`/`transaction`. Methoden `createTemplate`, `updateTemplate`, `getTemplate`, `createDraft`, `updateDraft`, `getDraft`, `copyTemplate` und `currentContext`. Alle Schreibmethoden nehmen als letztes Argument den authentisierten Akteur. Mandant kommt ausschließlich aus `tenantId()`.

Der Store implementiert Transaktion, Audit, mandantengebundene Kontakt-/Artikelprüfung, Versionskonflikt, Erstellung und Wiederholung tatsächlich. `getDraft` ist eine interne Rückleseform mit Datenbankfeldern, nicht der Ersatz für die bestehende öffentliche `InvoiceShape`-Darstellung. Die Elternintegration soll nach dem Schreiben die bestehende `invoices.get`-Darstellung benutzen und deren neue Felder ergänzen.

## Datenvertrag

```ts
type PaymentTerms =
  | { kind: 'relative'; anchor: 'issue_date'; days: number; text?: string }
  | { kind: 'fixed'; due_date: string; text?: string }
  | { kind: 'custom'; text: string; due_date?: string };

type TemplatePeriod =
  | { kind: 'month'; offset: number }
  | { kind: 'explicit' };
```

`relative.days` ist eine ausdrücklich angegebene Ganzzahl von 0 bis 3650. Diese Grenze ist eine Produktgrenze. 0 bedeutet bewusst sofortige Fälligkeit, nicht fehlende Eingabe. Kein Standard von 14 Tagen. Nur `anchor: 'issue_date'` wird automatisch berechnet. Es sind Kalendertage, keine Bankarbeitstage. UTC-Kalenderarithmetik verhindert Sommerzeitverschiebungen. Ein explizit mitgesendetes `due_date` muss genau dem Ergebnis entsprechen. Beim Update eines Rechnungsdatums ohne explizite Fälligkeit wird das bisher abgeleitete Datum neu berechnet. Bei `fixed` bleibt die Vereinbarung unverändert. `custom` bewahrt den tatsächlichen Vertragstext und kann ohne kalendarisch bekanntes Datum `due_date: null` ergeben. Kein Textparser und keine automatische Umwandlung der vorhandenen 14-Tage-Notiz.

Vorlagen erlauben `relative` und `custom` ohne festen Fälligkeitstag. `fixed`, feste `issue_date`, `due_date`, `delivery_date`, `number` und `seller_snapshot` sind dort nicht zulässig. Der Name bleibt erforderlich.

Jede Vorlagenposition braucht `service_period`. `month.offset` ist ausdrücklich ganzzahlig von -120 bis 120, bezogen auf den bewusst ausgewählten `month: 'YYYY-MM'`. Es werden der erste und tatsächliche letzte Kalendertag dieses Monats bestimmt. `explicit` verlangt bei der Verwendung echte Eingaben. Keine Erkennung aus Beschreibung, Rechnungsdatum oder globalem Leistungsdatum.

Die Vorlagenkopie nimmt zusätzlich an:

```json
{
  "idempotency_key": "33333333-3333-4333-8333-333333333333",
  "expected_version": 1,
  "month": "2026-09",
  "seller_contact_id": "22222222-2222-4222-8222-222222222222",
  "issue_date": "2026-09-10",
  "service_periods": [
    { "service_period_start": "2026-08-24", "service_period_end": "2026-08-31" },
    { "service_period_start": "2026-09-01", "service_period_end": "2026-09-30" }
  ]
}
```

`service_periods` ist optional. Wenn vorhanden, enthält es genau einen vollständigen Eintrag pro Position, in Positionsreihenfolge. Ohne dieses Array lösen Monatsregeln die Daten auf; `explicit` bleibt ein Feldfehler. `payment_terms` kann ausdrücklich für diesen Entwurf abweichend gewählt werden. `due_date` und `delivery_date` sind keine pauschalen Kopierpflichtfelder mehr. Ein freiwilliges globales `delivery_date` wird nicht aus Einzelpositionen erzeugt und ersetzt diese nicht.

`[MONAT JAHR]` in einer Position verwendet bei einem innerhalb eines Monats liegenden tatsächlichen Zeitraum dessen Monat. So wird ein Offset -1 nicht mit dem Folgemonat beschriftet. Bei einem monatsübergreifenden Zeitraum und in der globalen Notiz bedeutet der Platzhalter den ausgewählten Vorlagenmonat. Die strukturierten Einzelzeiträume bleiben maßgeblich. Zeitraumauflösung behauptet niemals die Erbringung oder Vollendung einer Leistung.

Neue konkrete Positionen enthalten `service_period_start` und `service_period_end`, jeweils ein echter, kanonischer Tag `YYYY-MM-DD` mit Jahr 0001 bis 9999 und Beginn nicht nach Ende. Die optionalen TypeScript-Eingaben erhalten erst nach Prüfung einen gültigen Wert. Unterschiedliche und zukünftige geplante Positionen sind als Entwurf erlaubt.

Ein Produkttitel `name` oder eine Beschreibung, positive Menge, Einheit, Nettopreis und Steuersatz sind ausdrücklich anzugeben. Titel und Beschreibung bleiben getrennt; bei gültigem Titel wird eine fehlende Beschreibung als leere Zeichenfolge gespeichert. Siehe `../EDITOR-INTEGRATION.md` für den aktuellen Editor- und Anhangsvertrag. Preis 0 ist zulässig, ein fehlender Preis nicht. Menge 0 bleibt wie im bestehenden Rechnungsmodell unzulässig. Unterstützte explizite Steuersätze sind 0, 7, 19, auch als Dezimalstrings mit Null-Nachkommastellen. `0.19` wird nicht als 19 umgedeutet. Bei 0 braucht die Position `tax_exemption_reason`; das ist nur die dokumentierte Behandlung im Entwurf, keine Freigabe eines bislang nicht unterstützten steuerfreien Finalisierungswegs. Bei 7/19 ist eine Befreiungsbegründung widersprüchlich. Geldrechnung verwendet die vorhandenen `money`-/`invoice-math`-Funktionen mit SCALE=4. API-Eingaben mit zwei widersprüchlichen Preisrepräsentationen werden abgelehnt. Für Rundungsfreiheit beim Editieren allein `net_price` als exakten Minor-Unit-Wert senden, nicht zusätzlich die gerundete Anzeige `net_price_eur`.

## Stufenmatrix und rechtliche Abgrenzung

| Angabe | Vorlage | Neuer/geänderter Entwurf | Finalisierung | Versand |
|---|---|---|---|---|
| Eigener gültiger Kundenbezug | Produktpflicht, Kunde desselben Mandanten mit Typ customer | Ebenso, aktuelle Stammdaten | Snapshot prüfen, keine Kontaktänderung als Änderung des Originals behandeln | Eingefrorenen Snapshot prüfen |
| Name, Straße, PLZ, Ort, Land des Käufers | Produktpflicht | Produktpflicht | §14 im gewöhnlichen Fall; §33 hat weniger Mindestangaben, zusätzliche Produktpflicht bleibt | Keine Neuladung in eingefrorene Daten |
| Eigener Aussteller | Kein gespeicherter Verkäufer-Snapshot | Aktueller eigener Firmenkontakt, eindeutige Auswahl | Tatsächlicher Rechnungssnapshot und Formatpolicy | Original unverändert |
| Name/Anschrift des Ausstellers | Nicht eingefroren | Produktpflicht | §14/§33 | Originalprüfung |
| Steuerkennung | Nicht eingefroren | Fehlende Kennung erlaubt, vorhandene ungültige Werte abgelehnt | Autoritative Formatpolicy entscheidet Normalfall, Kleinbetrag oder bestätigten pending_tax-Sonderweg | Form-/Frist-/Originalprüfung bleibt zwingend |
| Mindestens eine vollständige Position | Produktpflicht | Produktpflicht | Leistungs-/Entgelt-/Steuerangaben auch gesetzlich | Tatsächlichen Snapshot prüfen |
| Strukturierter Leistungszeitraum | Relative Monatsregel oder explizite Eingabe-Regel | Pro Position erforderlich, keine Vollendungsbehauptung | §14 und tatsächlicher Geschäftsfall, Monatsbuchhaltung separat | Keine Änderung der Originalleistung |
| Rechnungsdatum | Feste Tage verboten | Ausdrücklich erforderlich | Ausstellungs-/Formatregeln bleiben bestehen | Originaldatum |
| Zahlungsvereinbarung | Wiederverwendbar und ausdrücklich | Relativ abgeleitet, fest oder eigener Text | Produktpflicht; nicht pauschal eine gesetzliche Pflicht zu 14 Tagen | Vereinbarung des Originals |
| Rechnungsnummer | Verboten | Keine echte Nummernvergabe, technischer bestehender DRAFT-UUID-Bezeichner | Ausschließlich bestehender Finalisierer | Originalnummer |
| Empfänger-E-Mail | Nicht erforderlich | Nicht erforderlich | Nicht pauschal erforderlich; formatspezifische Anforderungen bleiben | Nur für channel=email erforderlich; bestehende Empfängerpolicy bleibt zusätzlich |

Tragende Quellen wurden im bereitgestellten Rechtsbericht geprüft. Es wurde kein neuer individueller Rechtsfall freigegeben:

- §14 UStG: https://www.gesetze-im-internet.de/ustg_1980/__14.html
- §33 UStDV: https://www.gesetze-im-internet.de/ustdv_1980/__33.html, einschließlich 250 EUR Gesamtbrutto, nicht §3c/§6a/§13b.
- §31 Abs.5 UStDV: https://www.gesetze-im-internet.de/ustdv_1980/__31.html. Ergänzung beseitigt nicht rückwirkend die Tatsache einer unvollständigen Erstausstellung.
- §13 UStG: https://www.gesetze-im-internet.de/ustg_1980/__13.html. Rechnungsdatum, Leistungszeitraum und Vereinnahmung nicht gleichsetzen.
- HGB §252: https://www.gesetze-im-internet.de/hgb/__252.html. Ein geplantes Enddatum ist kein Realisierungsnachweis.

`recheckInvoice` benötigt die vorhandene Formatpolicy und erteilt selbst keine Steuerkennungsbefreiung. Der historische `pending_tax`-Antragsweg läuft unverändert über `acceptPendingTax`. Seine Einzelzeitraum- und Vollendungsbestätigung bleiben für diese alten und neu ausdrücklich gewählten Antragsrequests verbindlich. Der getrennte Owner-Override unten erfindet keine solchen Bestätigungen.

### Owner-Force ohne Antragsnachweis

`POST /v1/invoices/:id/finalize` und `POST /v1/invoices/:id/send` akzeptieren `force: true`. Ausschließlich Owner, bei Token zusätzlich `write` und `admin`. `false` oder Weglassen ändern den Normalweg nicht. Die Flag überspringt nur die Anwendungssperre für fehlende Verkäufer-Steuernummer und USt-IdNr. Sie bestätigt weder einen Antrag noch abgeschlossene Leistungen, Empfängerzustimmung oder einen Vorsteueranspruch.

Für eine gewöhnliche unvollständige Rechnung lautet der Request:

```json
{"force":true,"format":"pdf","business_case":"domestic-standard","recipient_consent":true}
```

PDF-Zustimmung muss tatsächlich vorliegen. Ohne ausreichende Kennung liefert XRechnung `force_requires_pdf`; keine automatische Formatänderung und kein ungültiges XML. Für `/send` bleibt zusätzlich ein UUID-`idempotency_key` erforderlich; `to`, `cc` und `bcc` behalten ihre Empfängerpolicy. Ein Entwurf wird atomar mit der Versandreservierung ausgestellt. Provideraufruf erst nach Commit, bei Ablehnung bleibt das ausgestellte Original erhalten. Annahme durch den Provider bedeutet keine Zustellung. Die Rechnung bleibt wie im bestehenden Pending-Weg `final`, der Versandstand steht separat in `delivery_status`.

Die Flag erfordert keinen zusätzlichen Antragstag, kein Finanzamt, keine Referenz, keinen Upload, keine Vollendungsbestätigung und keinen Freitextgrund. Bei tatsächlich fehlender Pflichtkennung speichert der Server `pending_tax: {mode:'owner_force',override_reason_code:'missing_seller_tax_id',accepted_at,accepted_by,completion_due_date}` im Original und im bestehenden `invoice.finalize`-Audit. Die Kontrollfrist wird aus den eingegebenen Leistungsdaten abgeleitet, nicht als Leistungsabschluss oder gesetzliche Fristverlängerung bestätigt. Der Owner-Override übernimmt keine Einschränkung auf einen einzigen bereits bestätigten Kalendermonat aus dem alten Antragsweg. Alle normalen Pflichtdaten, Steuerfälle, PDF-Fristen, Periodensperren, Konten-/Betragsprüfungen, Originalprüfsummen und Mandantengrenzen bleiben verbindlich. `force` zusammen mit `pending_tax` oder `monthly_services` wird als `force_combination_unsupported` abgelehnt; registrierte Monatsleistungen behalten ihren eigenen Writer.

Der Finalize-Replay bindet dieselbe Rechnungs-ID an denselben Force-/Formatrequest. Es entstehen keine zweite Nummer oder Buchung. Historische Pending-Fingerprints behalten exakt ihre bisherige Kanonisierung, da das neue Feld nur bei `force: true` eingeht. Existierende Snapshots, Hashes und Originalbytes werden nicht verändert. Bei vorhandener ausreichender Kennung oder Kleinbetrags-PDF wird keine unnötige Pending-Aufgabe angelegt.

Das PDF nennt die formale Unvollständigkeit. § 31 Abs. 5 UStDV erlaubt eine zugeordnete Berichtigung, keine Befreiung von Pflichtangaben und keine Vorsteuerzusage. GET/LIST behalten `needs_supplement`; die bestehende spätere Ergänzung und ihr gesonderter Versand bleiben möglich, auch bei positionsbezogenem Leistungszeitraum ohne globales Leistungsdatum. Ergänzen ändert weder Original noch Journal.

## Feldfehler

```json
{
  "error": "invoice_required_fields",
  "stage": "draft",
  "fields": [
    { "path": "items.0.service_period_end", "code": "required", "message": "Bitte vollständig angeben.", "requirement": "product" }
  ]
}
```

HTTP 422, keine Eingabewerte im Fehler. Der bestehende `FlatErrorFilter` reicht diese Form bereits unverändert durch. Fehlende/fremde/nicht als Kunde verfügbare Referenzen liefern denselben nicht unterscheidbaren Kontaktfehler. Datenobjekte fremder Mandanten bleiben 404. `inspectRequiredFields` kann unverändert gelesene Altdaten diagnostizieren. Eine Teiländerung darf nur gespeichert werden, wenn ihr vollständiger zusammengeführter Zielzustand gültig ist. Keine automatische Bestandsreparatur, Finalisierung oder Löschung.

## Genaue Elternintegration

### Persistenz und Darstellung

1. Migration 0036 des Monatsagents vor dem Store aktivieren. Der Store setzt deren `invoice_items.service_period_start/end` voraus und definiert sie nicht selbst.
2. Eigene Migration `0037_invoice_required_fields.sql` einbinden. Neu sind `invoices.payment_terms`, `seller_contact_id`, `draft_version`, `invoice_templates.payment_terms`, `invoice_items.tax_exemption_reason`, `invoice_required_field_requests` samt Guards. Historische Zahlungs-/Leistungsdaten bleiben null. Keine fiktiven Werte oder Datennachpflege.
3. `src/db/sales.ts`/Schema ergänzen. `InvoiceRow`, `InvoiceShape`, `ItemRow`, `mapHeader`, `mapItem`, `insertItems`, TemplateRow/shape und Listen enthalten die neuen Felder. Bei `mapItem` die beiden echten Zeiträume und Befreiungsbegründung nicht verlieren. Alte Lesepfade bleiben zugänglich.
4. Runtime-Privileges um SELECT/INSERT für `invoice_required_field_requests` und notwendige EXECUTE-Rechte für `invoice_payment_terms_valid` ergänzen. Keine UPDATE/DELETE-Freigabe für Requests. Backup/Z3/Restore um neue Felder, Requesttabelle und ihre Reihenfolge nach Rechnungen ergänzen. Eigene neue Guards plus bestehende Freeze-Guards gemeinsam prüfen. Diese Integrationen sind in diesem Child nicht erledigt.

### Schreibpfade ohne verschachtelte Transaktionen

Im bestehenden `InvoicesService` den Store einmal aus demselben DatabaseService erzeugen, keine neue Datenbankverbindung und kein zweiter Nummernkreis:

```ts
import { RequiredFieldsStore } from './required-fields/store';
private readonly requiredFields: RequiredFieldsStore;
constructor(private readonly databaseService: DatabaseService) {
  this.requiredFields = new RequiredFieldsStore(databaseService);
}
```

Für Invoice-Create statt der bisherigen Vorprüfung/INSERT-Blöcke, Quote unverändert getrennt behandeln:

```ts
const saved = await this.requiredFields.createDraft({ ...dto }, actor);
return this.get(String(saved.id));
```

Für inhaltliches Invoice-Draft-Update den bisherigen Transaktionsblock ersetzen, nicht darin eine zweite Transaktion starten:

```ts
const saved = await this.requiredFields.updateDraft(id, { ...dto }, actor);
return this.get(String(saved.id));
```

Bestehende getrennte Status-/Storno-/Quote-Aktionen nicht über diesen Inhalts-Writer schicken. Der Store prüft nochmals unter Row-Lock, dass das Ziel ein Invoice-Draft ist. `expected_version` wird aus der aktuellen `draft_version` mitgeschickt. Ein veralteter Entwurf führt zu `draft_version_conflict` 409. Direkte Entwurfsanlage verlangt zusätzlich `idempotency_key: UUID`. Identischer Schlüssel/identische Payload liefert das ursprüngliche Objekt, andere Payload 409. Der Request-FK verhindert unbemerktes Löschen und Neuanlegen derselben Anfrage. Den bisherigen DELETE-Weg entsprechend als konfliktbehaftet behandeln.

`InvoiceTemplatesService.create/update/createDraft` dürfen auf denselben Store delegieren. Der bestehende Konstruktor hat bereits DatabaseService und InvoicesService. `createDraft` ruft `requiredFields.copyTemplate(id, {...dto}, actor)` und anschließend `invoices.get(String(saved.id))` auf. `get/list/drafts` behalten ihre bestehende Authentisierung/Paginierung; `payment_terms` in `shape()` ergänzen. Alte leere Vorlagen müssen vor der ersten neuen Verwendung vollständig repariert werden.

Alternativ kann der Elternagent ausschließlich die Prepare-/Merge-Funktionen in die bestehenden Transaktionen setzen. Dann müssen CurrentContext, neue Persistenzfelder, Idempotenz und Versionsprüfung aus dem Store übernommen werden. Keine zweite konkurrierende Schreibimplementierung daneben aktiv lassen.

Bei einer Aktualisierung werden Name/Anschrift/Steuerkennung aktueller Stammdaten übernommen. Eine bestehende explizite `tax_method` bleibt beim selben über `seller_contact_id` identifizierten Aussteller erhalten, solange der aktuelle geprüfte Kontext keine eigene Methode vorgibt. Käuferreferenz bleibt beim selben Kunden erhalten. Für neue Entwürfe und Altentwürfe ohne verlässlichen Ausstellerbezug muss die Elternintegration die tatsächlich konfigurierte Soll-/Ist-Methode in den geprüften Verkäuferkontext liefern. `currentContext` liest keine im Kontaktschema nicht existierende Steuermethoden-Einstellung und erfindet sie nicht.

### DTOs und globale ValidationPipe

- Neue Invoice-Create-Felder `seller_contact_id`, `payment_terms`, `idempotency_key`; Update zusätzlich `expected_version`.
- InvoiceItemDto zusätzlich `service_period_start`, `service_period_end`, `tax_exemption_reason`.
- Template-Items zusätzlich `service_period`, TemplateFieldsDto zusätzlich `payment_terms`.
- CreateTemplateDraftDto `delivery_date`/`due_date` optional, neue `payment_terms`/`service_periods`. `month`, `issue_date`, `expected_version`, `idempotency_key` weiter explizit.
- Die bestehende globale ValidationPipe verwandelt eigene class-validator-Fehler noch in generisches bad_request. Damit die Pflichtfeldprüfung auch bei falschen Typen feldadressierbar bleibt, entweder diese bekannten Domain-Felder mit `@Allow()` bis zum Servervalidator durchlassen oder eine getestete feldbezogene `exceptionFactory` für diese DTOs ergänzen. Whitelist/forbidNonWhitelisted nicht abschalten. Ohne diesen Schritt sind die im Testcontroller nachgewiesenen Feldfehler noch nicht automatisch im produktiven Controller erreichbar.

### Finalisierung, Versand und Perioden

In `freezeTx`, nach dem Laden der tatsächlichen Items und nach der bestehenden ausdrücklich geprüften Pending-Annahme, aber vor Nummernvergabe/PDF/Buchung:

```ts
recheckInvoice({ ...header, items: items.map(it => ({
  ...it, net_price: Number(it.net_price)
})) }, 'finalization', {
  authoritative: () => assertFinalizable(header, items, dto.format === 'pdf'),
});
```

Die aktuelle `assertFinalizable`-/PDF-/XRechnung-Logik verlangt noch ein globales Leistungsdatum. Der Elternagent muss diese Stellen mit dem Monatsagent auf echte Einzelperioden umstellen. Kein künstliches gemeinsames Datum als Workaround. Historische `net_price_eur`-Anzeigen nicht als zweite maßgebliche Preisquelle an diesen Recheck geben.

Vor dem normalen Versand und auch vor der Pending-Versandreservierung den archivierten Header samt tatsächlichen Items unter demselben Lock prüfen:

```ts
recheckInvoice({ ...original, items: checkedItems }, 'send', {
  channel: 'email',
  to: resolvedRecipient,
  authoritative: () => {
    assertInvoiceOriginal(original);
    if (original.invoice_format === 'pdf') assertPdfScope(original);
    // Hier zusätzlich vorhandene Format-/Geschäftsfallpflichten unverändert ausführen.
  },
});
```

`resolvedRecipient` muss aus der bestehenden Empfängerpolicy kommen, nicht aus einem frei akzeptierten UI-Feld. Archivierte Downloads historischer unvollständiger Originale nicht über einen neuen Schreib-/Versand-Recheck sperren. `channel: 'download'` bezeichnet einen ausdrücklich geprüften alternativen Ausgabeweg, nicht eine rückwirkende Forderung, alte Originale zu ändern.

PDF/XML müssen pro Position den tatsächlichen oder voraussichtlichen Zeitraum darstellen. Kein completion-Flag aus Datum oder Verstreichen von Zeit setzen. Kein finaler Versandtest dieser Verdrahtung wurde in diesem Child behauptet.

## Akzeptanzabdeckung

| Ticketkriterium | Lokaler Nachweis | Noch beim Elternagent |
|---|---|---|
| 1 Stufenmatrix/Hilfe | Diese Matrix, Pflichtfeld-/Payment-Unit-Tests | Root-CONTRACT, Hilfe, Web und CLI konsistent aktualisieren |
| 2 Feldadressierte Create/Update-Fehler | Unit-Matrix, echte HTTP 422, eigene/fremde/unbekannte Kontakte, reale DB-Rollbacks | Bestehende DTO-/Pipe-Integration |
| 3 Monatsvorlage erstellen/bearbeiten/kopieren | Native PG/HTTP, Version 1→2, exakte Preise, Monatsregel, Jahreswechsel | Bestehende Routen und Clients |
| 4 Einheitlicher konkreter Zielzustand | Direkte Anlage und Copy rufen denselben `prepareDraft` auf; pro Item echte Tage; keine Datumsinferenz | PDF/XML und Monatsbuchhaltung anschließen |
| 5 14 Tage und Alternativen | Monats-/Jahres-/Schaltjahr-/Sommerzeitgrenzen, 0/7/30/90 Tage, fixed/custom, Date-Update | Web-Vorschau/CLI-Ausgabe |
| 6 Kleinbetrag/pending_tax | Fehlende Kennung blockiert Draft nicht; ungültige Kennung blockiert; Pflicht-Formatcallback; Pending-Periodenkonsistenz | Echte kombinierte Kleinbetrag-/Pending-Finalisierung und Versand mit vorhandener Policy; keine Ausnahme neu freigegeben |
| 7 Altdaten lesen/reparieren | Unveränderte Legacy-Rücklesung, gezielte vollständige Reparatur, ungültiger Zielzustand atomar abgelehnt | Legacy-Vorlageneditor, Reparaturhinweise und öffentliche Lesedarstellung |
| 8 Recheck tatsächlicher Snapshot | Unit-Tests, Pflichtcallback/Versandkanal, Empfänger nur für E-Mail, keine Kontaktneuladung bei Recheck | Calls vor beiden echten Finalisierungs-/Versandwegen und Originalrenderer |
| 9 API/CLI/Web E2E, Wiederholung/Konkurrenz | 16 native PG-/Testcontroller-HTTP-Fälle, Idempotenz, Versionsrennen, Cross-Tenant, echter Auditfehler-Rollback | Vollständige AppModule-Auth-/API-/CLI-/Browser-E2E, echte finale Artefakte, kombinierter Backup-/Restore-/Runtime-Role-Test |
| 10 Keine Produktion/keine echten Rechnungen | Exakt lokaler Test-DSN, zufällige eigene Datenbank, synthetische Kontakte, keine Mailfunktion | Weiterhin keine Deployment-/Produktionsfreigabe |

Der native Test baut die committed Migrationen bis 0034 auf und führt die echte 0037 aus. Die beiden Monatsdatenspalten werden im Test nur als deklarierter 0036-Vertrag angelegt. Deshalb beweist dieser Test nicht das Zusammenspiel mit den in paralleler Arbeit entstandenen Migrationen 0035/0036. Diese ehrliche Integrationsgrenze darf beim gemeinsamen Abschluss nicht fehlen.
