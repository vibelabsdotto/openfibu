# Invoice posting and client contract

This replaces the legacy transit-account implementation. Authoritative implementation is `invoices.service.ts`; migrations are additive, including authorized `0014_invoice_corrections.sql`.

## Period-lock lifecycle

New invoice, payment, correction and refund account pairs are generated drafts with `journal_draft_version='period-lock-v1'` and null `posted_at`. There is no `bookings.posted_by` column. One economic command shares one `journal_group_id`: invoice ID for issuance, payment ID for payment, correction ID for credit/cancellation, refund ID for refund. The period lock alone posts these groups. The descriptions of immediate posting below describe the historical lifecycle, not the new writer.

Operational source reconciliation accepts posted originals or explicitly versioned generated drafts, never arbitrary drafts. Unpaid cancellation creates negative drafts with the existing physical `reversal_of` source column; it does not set the original's `status` or `reversed_by`. Period locking must perform that transition atomically. Actual refunds keep the existing source-payment/allocation relationships, not a cash-reversal link.

Invoice, payment, correction and refund readback adds `journal_status`, `journal_ids`, `journal` and `posted`. Payment settlement keeps `bank_booked`, which is false while its journal is draft. Invoice finalization/payment/cancellation status remains separate from journal status. Originals, archived hashes and historical rows are not rewritten.

Parent-owned SQL must admit exact versioned draft groups in invoice refund/credit/source completeness guards, preserve their financial/source fields against mutation or deletion, and allow only period-lock lifecycle transitions. Monthly services additionally require the changes documented in their integration contract.

## Actual journal pairs

- `invoice-revenue`: debtor -> revenue, amount NET, tax_amount VAT metadata. `invoice-vat`: debtor -> VAT due or deferred, amount VAT, tax_amount 0. Both are real ledger pairs posted atomically at finalization; reports must not synthesize further VAT legs.
- `invoice-payment`: bank -> debtor per allocated VAT group, amount allocated GROSS, tax_amount allocated VAT metadata. Every installment is posted on its actual `paid_at`; full payment does not post revenue again.
- `invoice-overpayment`: bank -> SKR04 3500 liability, no revenue or VAT. Extra consideration is never allocated beyond the invoice gross.
- `invoice-vat-transfer`: deferred -> due VAT, amount VAT, tax_amount 0, proportional to Ist payment. Revenue remains accrual-based.
- `seller_snapshot.tax_method` freezes validated `soll|ist`, default `soll`. SKR04 due VAT 3806/3801, deferred VAT 3816/3811, debtor 10000, overpayment liability 3500. Missing or ambiguous accounts fail closed.
- Monetary storage stays SCALE=4. Unit prices retain four decimals; invoice line net and VAT-group totals are HALF_UP rounded to cents consistently in stored totals, journal, PDF and EN16931 XML. Installment allocation retains SCALE=4 precision and exact residual units.
- Finalized invoices presently support explicit standard 7% and 19% groups. Zero-rate, exemption, RC, small-business and cross-border tax cases require explicit case/reason metadata and remain blocked, rather than guessing an exemption.

## Payment source gate

`POST /v1/invoices/:id/payments` checks the invoice's current-model journal before resolving a bank movement or writing payment, journal, status or audit rows. It reuses the source reconciliation check used by paid corrections and refunds, under the invoice and tenant journal locks.

- Frozen PDF/XML alone do not authorize new-model payments against the old transit-account journal. Missing or inconsistent invoice-linked revenue groups, or non-posted/reversed/non-SKR04 source rows, fail with HTTP 409 `legacy_invoice_requires_review`.
- Existing receipts must total the invoice-linked `invoice-payment` and `invoice-overpayment` journal amounts. A mismatch fails with HTTP 409 `invoice_payment_reconciliation_required`.
- The guard covers `final`, `sent`, `partial`, `overdue` and already `paid` invoices, including attempts to attach an imported bank movement. No legacy journal is backfilled or rewritten. Missing original artifacts still fail with `invoice_original_missing`.
- PostgreSQL regression fixtures populate the old `receivable`/`payment`/`settlement` model before migration `0013`, then apply the remaining real migrations. Rejected payments preserve the invoice, original bytes, items, receipts, journal, bank rows, document links, audit events and number ranges. Current-model partial/full/overpayments remain covered by the same suite.

## Tax and cash-basis readers

- Soll UStVA uses `invoice-revenue`: basis=amount. Ist uses `invoice-payment`: basis=amount-tax_amount. EÜR uses invoice-payment net and VAT, not accrual revenue, overpayment or VAT transfers.
- `invoice-cancellation` is RESERVED for legacy/newly audited rows only. It is not an actual refund and MUST NOT reduce taxable consideration automatically. Common tax currently blocks it with `paid_cancellation_requires_refund_evidence`.
- Unpaid cancellation reverses the original revenue/VAT pairs on the correction issue date; original and negated reversal both remain in their periods. No real bank receipt is reversed.
- Legacy `PUT {status:'cancelled'}` remains blocked after receipt with HTTP 409 `paid_cancellation_requires_refund`. The explicit evidenced `POST /:id/correction` and `POST /:id/refunds` workflow is now separate. Its exact signed ledger, legal date, evidence, supported-scope and reader contract is [refund-contract.md](refund-contract.md); it supersedes this document for paid credits/refunds. A correction never reverses a historical cash receipt.

## Numbering, originals and traceability

- Draft number is `DRAFT-<uuid>`, not a consumed legal number. Finalization allocates from separate invoice/quote ranges under transaction-scoped locks. Historical used ranges survive year rollover unchanged.
- `0014` changes invoice uniqueness to tenant+document_type+number and adds immutable original/item/payment/correction guards. Posted source content is never regenerated after payment or cancellation.
- Every new invoice journal row has `bookings.invoice_id`; payment legs also have `invoice_payment_id`, reversal legs have `invoice_correction_id`. All are tenant-safe deferred FKs. Parent must mirror these fields in owned `db/ledger.ts`.
- Audit records bind source invoice, payment, bookings, tax allocations and correction hashes to the same transaction. Hash-checked retrieval returns stored bytes unchanged.

## Correction API

`PUT /v1/invoices/:id` with `{ "status": "cancelled" }` atomically creates a full cancellation document for an unpaid finalized invoice. It has a fresh number from the invoice range, a unique `original_invoice_id`, positive credited net/tax/gross totals, CII type 381 with `InvoiceReferencedDocument/IssuerAssignedID`, and immutable hashed PDF/XML bytes. The existing original endpoints still return the original invoice.

- `GET /v1/invoices/:id/correction`: metadata, totals, original link, hashes and stored bytes; 404 if absent.
- `GET /v1/invoices/:id/correction/pdf`: stored `application/pdf`.
- `GET /v1/invoices/:id/correction/xrechnung`: stored `application/xml`.
- Repeating the cancelled status creates no duplicate document. The explicit correction endpoint rejects a second correction. Partial monetary credit notes, party changes, replacement invoices and dedicated correction mailing remain unsupported. Partial receipts and partial actual refunds of a full agreed cancellation are supported under refund-contract.md.

## Integration and verification boundaries

- Backup/Z3 must include `invoice_corrections`, new journal columns and deferred bookings/payment cycles. Restore must respect original-item guards; ordinary original mutation is not a restore mechanism. Parent/export lane owns restore integration.
- `db/sales.ts` includes the correction table; parent owns export registration from `db/schema.ts`.
- PostgreSQL tests execute every real migration in a fresh schema, not `CREATE TABLE LIKE`. They retain triggers and FKs; fresh tenants replace destructive resets.
- KoSIT tests accept `KOSIT_VALIDATOR_JAR`, `KOSIT_SCENARIOS`, `KOSIT_RESOURCES` and optional `VA_INVOICE_EVIDENCE_DIR`. They validate real persisted mixed-rate and fractional invoices, a real correction and a deliberately wrong total. Engine/config versions are in the saved validator reports.
- PostgreSQL/HTTP/CLI tests exercise the real Unosend adapter with native fetch mocked at the network boundary. They verify the fixed HTTPS URL, Bearer auth, disabled tracking, explicit content types and exact base64 frozen attachments, plus acceptance, rejection and ambiguous failures. They do not send provider email or prove external delivery/DKIM/SPF. Provider acceptance followed by DB failure remains an unknown delivery state, not a safe automatic retry.
