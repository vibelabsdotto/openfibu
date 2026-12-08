# Tax and cash-report integration contract

Current calculation uses the `datev-v1` tax model and the version exported by `USTVA_MAPPING_VERSION`; the previous `ust-1a-2026-v4-explicit-rc-refunds` record below is historical. This is a local calculation contract, not a completed tax return, legal approval, verified Store contract, or transmission receipt.

## Current tax-model integration

Readers preserve `tax_category`, `tax_subcase`, rate status and nullable rate, deduction treatment/percentage/basis/reason, context and model/rule stamps. Unknown, not applicable and a known zero rate never collapse into one value. Model validation precedes technical/payment exclusions. Source fingerprints include all these values, generated tax-source IDs and same-tenant asset provenance. Capital-classification history remains history and is not applied as the new model.

`manual` taxable amounts are net. The source carries total VAT; persisted `manual-tax` pairs carry no separate tax case and refer to their source with `tax_source_booking_id`. The reader verifies their exact source/component set. UStVA counts only the source; source-side RC liability and confirmed deductible input VAT are calculated together. Bilanz/SuSa/GuV retain only physical debit/credit pairs.

EÜR uses actual cash-linked net and tax components, including domestic full/partial/non-deductible VAT, and retains the source and validation gates before exclusions. RC with a non-deductible share explicitly blocks with `euer_reverse_charge_non_deductible_cash_allocation_unsupported`; the current cash report cannot date that Finanzamt allocation safely. Asset-register cost checking uses net plus non-deductible VAT and requires the physical component set; unsupported acquisition sources return `asset_tax_cost_allocation_unsupported`. This does not expand the asset writer's supported acquisition workflow.

Technical asset disposals require `tax_rate IS NULL` plus `tax_rate_status='not-applicable'`, no tax case and no input-tax deduction. Numeric zero is not a substitute. Outside the UStVA preview only `posted` and `reversed` entries contribute; raw bank heads remain draft payment-role sources outside the journal. The UStVA preview additionally includes active drafts as a separately reported share (see report endpoints below).

The previous separate `input-rc-*` and third-country-only categories below describe historical implementation evidence, not current input values. Current incoming cases are `rc-incoming-eu-service` and `rc-incoming-foreign-service`. Their confirmed deduction is a field on the same case. Current WISO import does not classify from a key or account number; raw keys/type/rate/amount and original columns are retained in audit.

No tests, database access or services were run for this cutover. Historical execution records below do not verify the new calculation.

## Report endpoints and preserved history

- `GET /v1/ustva/preview?month=2026-MM|2026-QN&method=soll|ist` supports only the 2026 monthly and quarterly mapping. Formally valid periods of a later year without an official USt 1 A form fail with HTTP 409 `{error:'official_form_unavailable', reason:'official_form_<YYYY>_unavailable', year, supported_years, checked_at, message}` and no values (`form-years.ts`); `GET /v1/ustva/export` and filings reach the same block through the preview. Earlier years, malformed periods and unknown methods still fail with HTTP 400. `GET /v1/ustva/cases` lists `supported_years`. The response remains `status=preview`, `submission_ready=false`. The preview includes active drafts (`status=draft`, excluding workflow-removed rows) and reports them separately: `locked_booking_count`/`locked_totals` from `posted`/`reversed` rows (plus monthly services, which only count non-draft journal groups) versus `draft_booking_count`/`draft_totals`/`draft_ids` from drafts. A draft counts once its lock-time component plan is clean: the same component planner that gates the period lock (`inspectTaxComponents` in `bookings/tax-components.ts`) decides read-only, because persisted tax legs only materialize at lock. Plan-broken drafts stay `tax_components_incomplete` blockers and uncounted. Combined Kennziffern are the sum of both shares. `draft_ids` holds exactly the counted drafts (`draft_ids.length = draft_booking_count`); technical or out-of-scope draft rows appear only in `source_rows`. Drafts without complete tax facts stay visible as `blocking_issues`. Filing snapshots (`POST /v1/filings`) intentionally keep the posted-only calculation, so the lock behavior and archived records are unchanged.
- `GET /v1/ustva/cases` exposes the explicit incoming-service declarations, legal-ground labels, supported rate, entitlement meaning and Kennziffer mapping. It states `actual_contract_classification=user-declared-not-verified` and `transmission=false`.
- `GET /v1/euer?year=YYYY` is a diagnostic EUR cash working paper with evidenced asset-disposal deductions. Its `report_scope` is `cash-with-evidenced-disposal-deductions`, `annual_accounts=false`. It is not the UG's HGB annual account or a complete statutory EÜR filing.
- Dashboard and stats continue to use actual journal P&L through BilanzService. They are not cash receipts. Refunds do not reduce accrual revenue twice.
- UStVA fingerprints bind tenant, period, method, mapping version, all selected journal rows including excluded/blocked rows, immutable invoice/payment/correction/refund IDs, joined adjustment source records, and evidence integrity. Invoice joins use the immutable ID, not document number. Source records and earlier reports are not rewritten when a later refund is recorded. A file that loses integrity blocks calculation and changes the fingerprint.
- Filings keep their existing server-calculated immutable snapshot workflow. The report retains the transaction-bound executor for joined reads. No ELSTER, ZM, OSS or DATEV acceptance is implied.

## Frozen invoice correction/refund pairs

Read `../invoices/refund-contract.md` for the producer's exact accounts and HTTP request bodies. The producer supports documented full agreed cancellation of domestic EUR 7%/19% invoices and actual partial/full refunds of frozen receipt allocations.

| Journal role | Soll UStVA | Ist UStVA | EÜR |
| --- | --- | --- | --- |
| `invoice-revenue` | Net `amount`, VAT metadata | Ignore | Ignore |
| `invoice-payment` | Ignore | Gross minus VAT; actual receipt period | Gross minus VAT income; separate received VAT line |
| `invoice-credit-unpaid` | Negative net `amount`, negative VAT; agreement date | Ignore | Ignore |
| `invoice-refund` | Negative gross minus negative VAT; actual refund date | Same, including when the invoice's frozen method differs from the requested preview method | Same negative receipt net/VAT on actual refund date |
| `invoice-credit-paid`, `invoice-credit-vat`, `invoice-credit-vat-pending`, `invoice-credit-liability` | Ignore | Ignore | Ignore |
| `invoice-vat`, `invoice-vat-transfer`, `invoice-refund-vat` | Ignore | Ignore | Ignore |
| `invoice-overpayment`, `invoice-overpayment-refund` | Ignore | Ignore | Ignore |
| Legacy `invoice-cancellation` | Block, `paid_cancellation_requires_refund_evidence` | Block | Never invent a cash refund |

New adjustment rows require the actual same-tenant producer invoice, correction, refund/source allocation and archived evidence relationships. The reader verifies domestic scope, frozen original hashes, correction ground, exact signed amounts, dates, accounts, unique allocation rows, source receipt IDs, linked evidence hashes and bytes. Missing or inconsistent adjustment evidence returns `invoice_correction_refund_evidence_invalid`; it is not silently treated as an expense. EÜR derives the original revenue account from `invoice_id` and VAT group across reporting years.

The agreement reduces unpaid Soll consideration only. Returning received consideration changes the paid part on the actual evidenced refund dates. The refund does not reverse a receipt or change original PDF/XML bytes. No report fabricates VAT journal pairs to reconcile a source error.

## Historische Implementierungsdetails vor datev-v1

Die folgenden Abschnitte einschließlich ihrer Unterstützungs- und Ausführungsangaben sind historische Nachweise. Für den aktuellen Vertrag sind ausschließlich die Abschnitte oben und `docs/TAX-MODEL.md` maßgeblich.

### Explicit incoming service cases

These declarations apply only after the responsible user has established the actual contractual parties, B2B service, place of supply and entitlement. An archived file proves provenance and integrity, not that its contents establish those facts. Nothing maps Apple, Google, a supplier name or a §13b import key to one of these cases automatically.

| `tax_category` | Declared case | Supported rate | UStVA result |
| --- | --- | --- | --- |
| `rc-incoming-eu-service` | Recipient liability, UStG §3a(2), §13b(1), supplier in another EU Member State | 19% | Net basis Kz 46; liability Kz 47; no input deduction inferred |
| `rc-incoming-third-country-service` | Recipient liability, UStG §3a(2), §13b(2) Nr.1, third-country supplier | 19% | Net basis Kz 84; liability Kz 85; no input deduction inferred |
| `input-rc-eu-service` | Separately declared full business input entitlement under §15(1) Nr.4 for the EU incoming service | 19% | Only the separately posted input tax, Kz 67 |
| `input-rc-third-country-service` | Same separate entitlement for the third-country incoming service | 19% | Only the separately posted input tax, Kz 67 |

Use the existing booking API to explicitly select `tax_category`, `tax_rate`, `tax_amount` and the legally applicable `tax_date`, and link the archived original before posting. The reader requires a persisted tax date and readable same-tenant linked originals matching their hashes. The booking API's date defaults do not establish that a user actually reviewed the statutory tax point. The 19% declaration does not perform a substantive contract or deduction-entitlement review.

An imported RC service amount is the supplier's net amount, not German VAT-inclusive gross. It therefore does not use the domestic import gross-minus-tax formula. The existing import mapper deliberately continues to emit ambiguous `reverse-charge` for a generic §13b key; it cannot infer direction or supplier location.

Old output `reverse-charge` blocks with `reverse_charge_direction_required`. Old `input-reverse-charge` blocks with `reverse_charge_entitlement_and_case_required`. Missing evidence/date blocks with `reverse_charge_case_evidence_required`; rates other than 19% block with `reverse_charge_service_rate_unsupported`. The source liability and actual input-tax journal pairs must be entered explicitly; the calculator does not create them.

## Asset-disposal integration

`asset-disposal-depreciation` and `asset-disposal-residual` are catalogued producer roles and UStVA-neutral. EÜR includes each persisted deduction once using the actual debit account and negative expense/revenue-adjustment sign. It requires the same-tenant immutable `asset_disposals` journal link, exact frozen amount/date/accounts, zero VAT, linked archived original and current byte/hash integrity. Missing evidence blocks with `asset_disposal_source_evidence_invalid`.

No disposal pair creates cash, sale revenue or VAT. Invoiced-sale receipts remain the invoice-payment source. The acquisition payment is not deducted a second time as an ordinary operating expense. Annual/deferred asset regimes outside `../assets/disposal-contract.md` and the complete statutory EÜR form remain outside this diagnostic report's claimed coverage.

## Seed and additive migration

The initial chart includes due VAT 3801 and deferred VAT 3811/3816 as well as existing 3806. `0025_required_tax_accounts.sql` inserts only missing 3801/3811/3816 into existing SKR04 tenant charts. It does not rename or change any existing account, and skips empty charts so bootstrap can create the complete JSON chart. It is idempotent. Previously applied migration files are unchanged. Central Drizzle journal registration belongs to the parent integration; the production SQL runner discovers the new file directly.

## Still unsupported or not closed

- No actual Store contracts were supplied. Apple/Google merchant-of-record, agency, deemed-supplier, gross/net settlement and fee classifications remain unverified. A standard incoming RC calculation is not Store-accounting completion.
- Outgoing EU B2B services, outgoing third-country services and domestic reverse-charge supplier cases do not yet have explicit end-to-end case workflows. They must not be relabelled as EU goods supplies.
- Reduced/zero/special-rate incoming RC services, partial input entitlement, §13b exceptions, advance payments, continuous-service tax points and other §13b grounds require separate reviewed implementation.
- Existing domestic/exempt/export/acquisition category arithmetic is not documentary validation of every exemption, acquisition, import-VAT entitlement or legal ground. Invoice finalization still supports only domestic 7%/19%. Zero rate does not by itself establish photovoltaic eligibility or exemption.
- Partial credit notes, bad-debt reductions, §14c, offsets, third-party repayments, independent return supplies and other refund legal grounds remain unsupported. No alternate tax date is guessed.
- Complete UStVA special fields, annual tax forms, ZM/OSS preparation, a full EÜR form, HGB/tax closing and taxonomy coverage are not claimed by this slice. Preview blockers do not mean these workflows are implemented.
- Actual tax transmission is expressly excluded. External DATEV acceptance remains open.

## Verification evidence

The following records are historical execution evidence. The report suites and their additional producer matrices have since been removed under the approved test reduction. They do not describe the current executable coverage, which is defined in `../../../../docs/CONTRACT.md`. At the time, the report fixtures executed the real migration set with triggers and composite tenant FKs rather than LIKE-table clones.

- Refund consumer RED: `gates/b2de4f97a32a4e19b7cbeb0061d8e5b0`, missing unpaid correction/refund totals and evidence blocking reproduced through actual invoice HTTP production.
- Empty-database bootstrap RED: `gates/4ce40f84edf648f296c972d660d9503b`, actual mixed-rate finalize failed due to missing required accounts. No manually inserted fixture account masked it.
- Explicit-case RED: `gates/31ead900c07a44ccb81f11bcb117b2e7`, ten missing case/mapping/ambiguity behaviors.
- Disposal diagnostic RED: `gates/952de42c137d446582758bafc599239d`, actual persisted deductions incorrectly omitted.
- Integrated GREEN: `gates/6292c8d5343c41b4800296f93d1e82b1`, 106/106 tests, 12 suites, no skips, no source changes during execution. This includes actual invoice/correction/refund HTTP, actual booking HTTP for explicit RC cases, file-corruption negatives, cross-tenant/duplicate rejection, full-migration report regressions and real empty-database bootstrap under Soll and Ist. Typecheck, scoped ESLint and production build passed, 26 build artifacts verified.
- Expanded producer reruns including `invoices-postgres`: `gates/a08cde8c38bb43d5a364899e6d8b7774` and `gates/c20ec9886db0488aa5d4ef30b7461fb8`, each 155/155 tests, 13 suites, no skips. Their outer runner intentionally returned 1 because another lane edited `release/workflow-schema.spec.ts` during the first run and `bookings/evidence-contract.md` during the second. No tested producer/consumer source changed. These are passing execution results, not a claim of whole-checkout stability.

Gate paths are relative to `.hermes/reports/evidence/closure-2026-09-05/`. HTTP integration uses a real loopback Nest server and the real PostgreSQL service, not stub producer endpoints. Its middleware supplies a synthetic owner context; it is not an independent authentication audit.

## Primary references checked

- BMF USt 1 A / USt 1 E 2026, official form and instructions, especially Kz 46/47, 84/85 and 67: https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/2025-12-29-vordruckmuster-USt-voranmeldung-2026.pdf?__blob=publicationFile&v=2
- UStG §13b, recipient liability and distinct EU/other foreign-service tax points: https://www.gesetze-im-internet.de/ustg_1980/__13b.html
- UStG §15, separate entitlement and exclusions: https://www.gesetze-im-internet.de/ustg_1980/__15.html
- Agreed-repayment timing reference and exact frozen producer restriction: `../invoices/refund-contract.md`, which cites UStAE 17.1(2).

## Amtliche Formularwerte USt 1 A 2026

`GET /v1/ustva/preview` liefert neben den centgenauen Summen `official_form` (Version `ust-1a-2026-form-v1`). Abgabeakten liefern dasselbe Feld, abgeleitet aus ihrem gespeicherten Snapshot. Implementierung: `official-form-2026.ts`.

Grundlage ist das BMF-Schreiben vom 29.12.2025 mit Vordruck USt 1 A 2026 und Anleitung USt 1 E 2026: Bemessungsgrundlagen „nur Beträge in vollen Euro“ ohne Centbeträge, Umsatzsteuer- und Vorsteuerbeträge stets mit Cent.

- Bemessungsgrundlagen (Kz 81, 86, 87, 35, 41, 43, 89, 93, 90, 95, 46, 84): Centbeträge entfallen, Abschneiden Richtung null. Gilt auch für negative Werte.
- Steuer ohne eigene Kennzahl (Zeilen 13, 14, 25, 26): Satz auf die volle-Euro-Grundlage. Das Ergebnis ist bei 19 % und 7 % exakt in Cent. Die centgenaue Journalsteuer bleibt in den Summen erhalten.
- Steuer mit eigener Kennzahl (36, 47, 85, 98) und Vorsteuer (66, 61, 62, 67): centgenauer Journalwert, kaufmännisch auf Cent gerundet. §13b-Steuer wird nicht aus der abgerundeten Grundlage neu berechnet.
- Zeile 37 summiert die Formularsteuer, Zeile 45 zieht die Vorsteuer ab, Zeile 48 und Kz 83 folgen. `kz83_difference_to_journal` weist die Abweichung zur centgenauen Rechenvorschau aus.
- `fields` enthält alle Kennzahlen ungleich null und stets Kz 83, `computed` die berechneten Zeilen ohne Kennzahl und die Summenzeilen.
- Nicht modelliert und nie befüllt sind alle Kennzahlen ohne Quelle in der Berechnung (`not_modelled`), u. a. Sondervorauszahlung Kz 39, nicht steuerbare Umsätze Kz 45 und steuerfreie Umsätze ohne Vorsteuerabzug Kz 48. Kz 21 (Zeile 35, sonstige Leistungen nach § 18b Satz 1 Nr. 2) kommt aus `kz21_eu_b2b_service_basis` (Fall `eu-b2b-service`, nur `manual` und `invoice-revenue`); gespeicherte Snapshots ohne dieses Feld führen Kz 21 weiter als `not_modelled`. Neue Berechnungen mit diesem Fall tragen das Mapping-Suffix `+eu-b2b-kz21-v1`. Diese Angaben sind vor einer Abgabe gesondert zu prüfen. Ein von null abweichender `exempt_review_sum` setzt `blocked` mit `exempt_review_unresolved`.
- Blocker der Berechnung erscheinen als `blocked`/`blocking_reasons`, Entwürfe als `contains_drafts`. Die Werte bleiben eine Vorschau ohne Übermittlung, ohne festgesetzte Zahllast und ohne ELSTER-Annahme.

## Zusammenfassende Meldung (`zm.ts`, Version `zm-2026-v1`)

- Quelle ist dieselbe UStVA-Berechnung (`ustva.preview(period, 'soll', true)`), keine zweite Abfrage. Gruppiert werden nicht blockierte Zeilen des Falls `eu-b2b-service` (`isEuB2bServiceSupply`) nach `tax_context.vat_id`; das Länderkennzeichen ist der Präfix der USt-IdNr.
- Summen je USt-IdNr. in vollen Euro, Cent abgeschnitten wie bei den UStVA-Bemessungsgrundlagen; `journal_minor` behält den centgenauen Wert. Art der Leistung `S`, Kennzeichen sonstige Leistung `1`.
- Gesperrt (`blocked`), wenn das amtliche Formular blockiert, die ZM-Summe nicht Kz 21 entspricht (`zm_ustva_kz21_mismatch`) oder mehr als 1500 Zeilen entstehen (`zm_csv_line_limit`). Blocker und Entwürfe werden auf Zeilen des Falls eingeschränkt ausgewiesen.
- CSV `elster-csv`: Kopf `#v3.0`, `#ve3.2.1`, Spaltenzeile, je Empfänger `USt-IdNr.,Summe,S`, CRLF. Nicht modelliert: innergemeinschaftliche Lieferungen (`L`), Dreiecksgeschäfte (`D`), Berichtigungen früherer Meldezeiträume, Übermittlung.

## Jahr 2027: Formular, ELSTER-Schema, Regelversion (Stand 18.10.2026)

- Kein amtliches Vordruckmuster USt 1 A 2027 veröffentlicht (BMF-Liste Umsatzsteuer, BMF-Schreiben/Allgemeines; das Muster 2026 kam am 29.12.2025). UStVA-Zeiträume 2027 sind deshalb mit `official_form_2027_unavailable` gesperrt. Freigabe erst mit BMF-Schreiben und eigener `official-form-2027.ts`; `USTVA_FORM_YEARS` dann ergänzen.
- Kein UStVA-2027-Stand von ERiC/Mein ELSTER veröffentlicht (ELSTER-Veröffentlichungstermine, Stand 10.07.2026; 2026 kam mit ERiC 43.2 am 24.11.2025). `buildUstvaElsterXml` erzeugt den Namespace `…/ustva/v{Jahr}` nur für `ELSTER_USTVA_SCHEMA_YEARS` (`2026`), sonst `elster_schema_unavailable`.
- Kontierung 2027 ist seit 18.10.2026 mit der Regelversion `datev-v1-2027.1` freigegeben. Fachlich gelten § 12 Abs. 1/2 und § 13b Abs. 1, Abs. 2 Nr. 1 UStG ohne beschlossene Änderung zum 1.1.2027, der Regierungsentwurf JStG 2026 ändert die unterstützten Fälle nicht, die DATEV-Steuerschlüssel-Tabelle 2027 meldet (vorläufig) keine Änderungen zu 2026. 2027.1 hat deshalb denselben Inhalt wie 2026.1 und 2026.2. Die Datenbank prüft seit 0068/0069 nur noch die Form der Regelversion; welche Version zu welchem Steuerdatum gehört, entscheidet `common/tax-cases.ts`. `tax_rule_period_unsupported` gilt ab 2028.
- Die UStVA 2027 bleibt trotzdem gesperrt (`official_form_2027_unavailable`): Kontierung und Formular sind getrennte Freigaben. Das Web zeigt die `message` der 409-Antwort und baut die Jahresauswahl aus `GET /v1/ustva/cases.supported_years` plus dem Jahr des aufgerufenen Zeitraums. Die CLI soll beides genauso übernehmen.
- Recheck vor dem 31.12.2026: JStG 2026 verkündet und ohne Wirkung auf die unterstützten Fälle? DATEV-Steuerschlüssel-Tabelle 2027 final (15.2, 30.12.2026)? SKR04-Kontenrahmenänderungen 2026/2027 (ab Mitte Dezember) gegen die Konten des Fallkatalogs geprüft? BMF-Vordruckmuster USt 1 A 2027 und ERiC/Mein-ELSTER-Stand UStVA 2027 erschienen? Quellen: `.hermes/reports/ux-pass-2026-10-18/fix2-w8.md`.

## Anzeigeangaben zu Quellbuchungen

`GET /v1/ustva/preview` liefert neben `official_form` das Feld `source_labels: Record<booking_id, { document_number, notes, account, counter_account }>` (Konten als „Nummer Name“, fehlende Werte `null`). Es ist eine reine Lesesicht für Web und CLI, nicht Teil von Snapshot, Fingerprint oder Abgabeakte.
