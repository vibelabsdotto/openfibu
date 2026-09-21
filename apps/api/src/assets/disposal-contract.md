# Dated asset disposal contract

This is an implementation/integration contract, not a release or legal approval. Migration `0023_asset_disposals.sql` is additive. Do not rewrite 0018, regenerate historical schedules, or populate the legacy `assets.disposal_year` / `disposal_residual` fields.

## HTTP request

## Draft lifecycle addendum

New annual AfA and disposal commands create protected `draft` journal rows with `journal_draft_version='period-lock-v1'`, a shared `journal_group_id` per command, and null `posted_at`. There is no `bookings.posted_by` column. Only the period-lock workflow posts them. This supersedes immediate-posting statements below; legacy posted/reversed data is not rewritten.

Acquisition discovery/creation accepts a manual draft only with that exact version, a group ID, null posting metadata, valid tax classification and complete materialized tax components. Unversioned editable drafts are rejected. The asset writer consumes an acquisition; it does not generate another acquisition booking. Acquisition sources, annual AfA records and disposal sources/generated rows remain immutable under database guards.

Annual AfA retry returns `posted:false,pending:true,reason:'already_pending'` for an existing protected draft. New AfA returns `posted:false,pending:true`. Run, schedule, acquisition and disposal responses expose `journal_draft_version` and `journal_group_id`; schedules and disposal also expose `posted`/`pending`. Pending disposal has `book_value_after:null` and `planned_book_value_after:0`, not an actual zero carrying value. No-journal, zero-value disposal has no pending journal.

Asset register responses expose `acquisition_pending`, `disposal_pending` and `pending_journal_depreciation_years`. Existing `pending_depreciation_years` still means missing verified annual AfA, not necessarily a saved draft. Annual and cumulative financial totals exclude draft journal effects. Plans remain visible separately.

Report consumer inventory: `bilanz/bilanz.service.ts` supplies SuSa, balance sheet, income statement, reserve and asset register; the asset register now excludes drafts from financial amounts. `assets/assets.service.ts` and `bilanz/bilanz.controller.ts` consume that register; `closings/closings.service.ts` snapshots it. `euer/euer.service.ts` and `ustva/ustva.service.ts` already select posted/reversed journal rows. `stats/stats.service.ts` obtains financial revenue from Bilanz, while its source/workflow counts are not financial actuals. `ustva/tax-source.ts` and `bookings/journal-read.ts` resolve asset provenance without financial aggregation. Z3/backup must retain drafts and their relationships, not filter them out as if they were financial reports.

Required database integration remains outside this directory: acquisition guards, AfA/deferred-disposal guards, `asset_disposal_values`, `asset_disposal_snapshot`, sale-source validation and immutable booking guards must accept only explicit protected pending rows where needed. Archived disposal snapshots must not change when a source draft is later posted. Runtime database verification is not covered by the typecheck.

## Legacy HTTP details

`POST /v1/assets/:id/disposal` is an owner-only action. API tokens also need `write`. Normal tenant authentication and the global validation pipe apply. Success is `201`; the transaction must commit before the response succeeds.

```ts
{
  disposed_at: string; // actual YYYY-MM-DD, acquired_at <= day <= database CURRENT_DATE
  kind: 'scrapping' | 'invoiced-sale';
  reason: string; // nonblank, maximum 2000 characters
  document_id: string; // same-tenant archived original UUID
  residual_coa_id: string; // explicitly selected same-tenant SKR04 account UUID
  sale_invoice_id?: string; // required for invoiced-sale, forbidden for scrapping
  sale_revenue_booking_id?: string; // likewise
}
```

No `disposal_year`, `note`, `proceeds_eur`, bank/cash account, arbitrary amount, extraordinary depreciation or client snapshot is accepted. Service-level legacy callers receive `asset_disposal_dated_evidence_required`. The controller rejects unknown fields rather than treating an extra year or metadata note as a cash sale.

`GET /v1/assets/:id` now contains `disposal: DisposalDto | null`. `GET /v1/assets/:id/schedule` and the embedded schedule stop at the disposal year and show the actual disposal-year AfA. That row's `book_value_end` is the value immediately BEFORE residual derecognition. The disposal result's `book_value_after` is zero. The original full plan remains unchanged for audit.

## Response

`DisposalDto` in `assets/disposal.ts` is the exact public response. All money fields are safe integer SCALE=4 minor units.

```ts
{
  id: string;
  asset_id: string;
  disposed_at: string;
  kind: 'scrapping' | 'invoiced-sale';
  reason: string;
  document_id: string;
  document_sha256: string;
  document_bytes: number;
  residual_coa_id: string;
  sale_invoice_id: string | null;
  sale_revenue_booking_id: string | null;
  book_value_start: number;
  depreciation_amount: number;
  depreciation_amount_eur: string;
  residual_book_value: number;
  residual_book_value_eur: string;
  book_value_after: 0;
  depreciation_booking_id: string | null;
  residual_booking_id: string | null;
  snapshot: Record<string, unknown>;
  created_by: string;
  created_at: string; // UTC ISO instant
}
```

## Persistence and posting

The one new table is `asset_disposals`, exported as `assetDisposals` from `db/assets_time.ts`. Its columns are the response fields except the derived EUR fields and `book_value_after`, plus `tenant_id`. `disposed_at` is DATE, `created_at` is TIMESTAMPTZ, identifiers are UUID, amounts and byte count are BIGINT, snapshot is JSONB, remaining fields are TEXT. `created_at` defaults to now. There are no UPDATE or DELETE endpoints.

There is one disposal per tenant/asset, one whole-asset link per sale invoice and per revenue booking, and unique depreciation/residual journal links. Seven composite tenant FKs reference asset, document, selected residual account, invoice, revenue journal, depreciation journal and residual journal. The two newly created journal links are DEFERRABLE INITIALLY DEFERRED. Deletion/truncation and all row mutations are forbidden. Source documents and account classification are retained. Standalone reversal of disposal journals and of linked sale revenue/VAT fails closed.

The transaction creates at most two actual balanced journal pairs:

| Role                          | Debit                                | Credit                             | Amount                                |
| ----------------------------- | ------------------------------------ | ---------------------------------- | ------------------------------------- |
| `asset-disposal-depreciation` | Asset's frozen depreciation account  | Asset's frozen fixed-asset account | Actual partial-year AfA               |
| `asset-disposal-residual`     | Explicitly selected residual account | Asset's frozen fixed-asset account | Actual remaining book value after AfA |

Both use the actual `disposed_at` as booking and tax date, `type='entry'`, `currency='EUR'`, zero `tax_rate` and `tax_amount`, and `tax_category='exempt-review'`. New rows use protected `status='draft'` with `journal_draft_version='period-lock-v1'` and the disposal's `journal_group_id`; they become `posted` only through period locking. Historical posted rows remain unchanged. Both reference the same archived original through `booking_documents`. Zero amounts create no fake zero journal. No bank/cash, receivable, sale proceeds, VAT or invoice payment is created by disposal.

Scrapping requires SKR04 6895. For invoiced sales, net proceeds below the actual residual require 6895; net proceeds equal to or above it require 4855. This includes fully depreciated assets, where the selected account is still checked although no residual pair is created. Existing fixed/AfA mappings remain 470/500 against 6220 or GWG 670 against 6260. SKR04 bank remains 1800, not the unrelated SKR03 bank number 1200. SKR04 1200 here is the invoice debtor account.

## Calculation and evidence scope

`asset_disposal_values(assets, date)` is the exact database calculator. It reproduces each preceding frozen annual amount and uses NUMERIC arithmetic with HALF_UP cent rounding. Any remaining sub-cent acquisition value is conserved. Convention `monthly-including-disposal-month-v1` includes acquisition and disposal months, capped by remaining useful-life months. Linear AfA uses frozen cost/useful life. Declining AfA uses the supported frozen rate, current opening book value and the same declining-to-linear transition as `computeSchedule`. GWG is immediate in its acquisition year, never month-prorated; later-year disposal of a fully posted GWG has no additional expense.

The monthly convention is explicit. No daily-precision or alternative fiscal-year policy is silently inferred. R 7.4(8) EStR requires partial-year AfA on disposal. Special fiscal years, building/vehicle regimes outside the supported accounts, extraordinary depreciation, pools, opening balances, parent/child disposals, private withdrawals, non-invoiced sales, disposal corrections and previously posted disposal-year AfA are unsupported. Prior positive annual AfA must already exist as reconciled immutable journal links. Legacy NULL plans remain review-required.

The API reads the actual archived file with `O_NOFOLLOW`, bounds it at 25 MiB, and verifies byte count and SHA-256. Missing, tampered, empty or oversized originals fail closed. A database row, filename or supplied hash alone is not proof. The owner attests the business meaning and actual disposal date via the reason and evidence. File authenticity, physical scrapping and independent storage retention cannot be inferred by the software.

An invoiced sale must be a same-tenant final/sent/partial/paid/overdue invoice, without a correction, with valid frozen PDF/XML hashes. Delivery and issue date must both equal disposal date. Exactly one item, quantity one, positive net amount, and an EXACT inventory-number token in its description must identify the whole asset. Exactly one original posted `invoice-revenue` pair and one `invoice-vat` pair must reconcile amount, rate, invoice IDs, dates and account direction. The supported original writer's 7% and 19% domestic rates are accepted, including deferred VAT for Ist. Multi-item allocation and other tax cases fail closed. Payment status does not turn this into a cash sale.

## Snapshot and audit

`asset_disposal_snapshot(tenant_id, asset_id, document_id, invoice_id)` generates, and the deferred guard validates, these snapshot keys:

- `version: 1`, `convention`, `asset_id`, `inventory_number`, `acquired_at`, `cost`, `method`, `useful_life_years`, `declining_rate_pct`, `plan_version`, `plan_snapshot`, `acquisition_booking_id`, `fixed_asset_coa_id`, `depreciation_coa_id`.
- `prior_depreciations`, the exact rows ordered by year.
- `document`, with `id`, `number`, `date`, `sha256`, `bytes`.
- `sale_invoice`, null or `id`, `number`, `issue_date`, `delivery_date`, `net_total`, `tax_total`, `gross_total`, `pdf_sha256`, `xml_sha256`.
- `sale_journal`, the complete original invoice revenue/VAT rows ordered by UUID. Payments and later legitimate VAT transfers are not additional proceeds.

The disposal date, reason, document digest/bytes, selected residual account and newly created journal IDs are immutable columns on the containing record. Database `asset_disposal.db.insert` and application `asset.dispose` audits use the same transaction as both journal pairs and document links. An audit failure rolls back all of them. The database tenant journal lock serializes disposal with annual depreciation, reversals, period closure and relevant source changes. REPEATABLE READ mutations fail closed through the existing journal lock contract.

## Parent integration requirements

These consumers are outside this implementation's ownership. Their completion needs separate execution evidence.

1. Add both new posting roles to the shared tax type/catalog. UStVA must exclude both zero-tax disposal roles under Soll and Ist. Existing invoice proceeds and VAT remain the single tax source. Do not add sale tax based on `kind`, reason or snapshot. Test real UStVA before/after disposal.
2. Asset register, annual close and Anlagenspiegel must read `asset_disposals`. Include disposal-year `depreciation_amount` in AfA, NOT `residual_book_value`. Show cost disposals and cumulative AfA removal separately. Closing carrying value is zero only when `disposed_at <= report cutoff`; earlier reports remain unchanged. Preserve the plan and all historical annual links. Do not treat old year-only fields or historical NULL links as evidenced disposal.
3. Financial reports use actual journal pairs. Invoiced sales emitted on ordinary revenue accounts 4400/4300 remain unchanged. A reviewed financial-statement classification/reclassification of those existing proceeds is a separate closing decision, not an extra sale or cash entry. SKR04 4845/6885 existing 19% asset-sale revenue sources can also be linked. Do not label a generic sales ledger as a complete HGB asset-disposal classification without that review.
4. Add `assetDisposals` to the central `databaseSchema` object if a consumer uses that object rather than the schema re-export. Register 0023 in Drizzle journal metadata centrally. The actual SQL runner already discovers the file.
5. Z3 and backup must include `asset_disposals`, all seven relationships, both document links, exact source snapshot, acquisition/prior AfA journals, sale invoice/items/revenue/VAT and original document bytes. Recommended restore order is original audits first; tenant/accounts/documents/invoices/items/journal and booking_documents; assets; prior asset_depreciations; asset_disposals; periods last. Keep deferred guards enabled through COMMIT. Original snapshot content must not be rebuilt from mutable labels.
6. Restore audit evidence follows `common/audit-restore-contract.md`: exact original audit IDs/bytes plus exactly enumerated `restore.*` observations, including `restore.asset_disposal.db.insert`. Do not compare the entire restored audit table to source by simple equality, or ignore extra rows. The exporter must enumerate zero-count observations too, including `restore.number_range.allocate`. The former full asset-restore test was removed from the reduced test core; the remaining asset tests do not prove this contract end to end.
7. Web/CLI need the dated DTO and a clear unsupported-special-case path. No success status should be synthesized from asset metadata. No full-system or legal release claim follows from passing this slice.

## Sources checked

- EStG §7, https://www.gesetze-im-internet.de/estg/__7.html
- EStG §6(2), https://www.gesetze-im-internet.de/estg/__6.html
- R 7.4(8), https://amtliche-handbuecher.bundesfinanzministerium.de/esth/2024/A-Einkommensteuergesetz/II-Einkommen-2-24b/3-Gewinn-4-7i/Paragraf-7/r-7-4.html
- SKR04 residual account distinction, https://datenbank.nwb.de/Dokument/1058347/ and the repository's `seed/chart_of_accounts_skr04.json`.
