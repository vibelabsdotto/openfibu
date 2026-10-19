# Immutable invoice refund contract v1

Producer: `invoices.service.ts`, additive migration `0022_invoice_refunds.sql`. This document is the integration contract, not a claim that consumers or operational/legal approval are complete.

The empty-state cutover `0050_tax_case_model.sql` changes new journal tax metadata to `datev-v1` / `datev-v1-2026.1`. Tax-bearing invoice groups use `domestic-sale`, a known 7% or 19% rate and `input_tax_deduction='not-applicable'`. Non-tax components use a null category/subcase/rate and `not-applicable` rate/deduction status, never category `payment`. Deduction percentage/basis/reason are null; server-built context and both versions are explicit. Historical invoice/refund originals are not rewritten. The numeric `allocations.rate=0` marker for overpayment remains part of that separate allocation schema, not a journal zero tax rate.

## Supported facts and dates

Only EUR domestic German standard 7%/19% invoices, frozen `seller_snapshot.tax_method=soll|ist`, SKR04, full agreed cancellation with partial/full receipts and partial/full cash refunds. `legal_ground=agreed_repayment` means a documented agreement to return the consideration and extinguish the unpaid balance. The API requires the agreement original and reason. The original invoice and receipts remain unchanged. Special tax cases, §14c errors, bad debt, advance payments, independent return supplies, offsets, third-party repayments and partial credit notes are not inferred or supported. Unknown grounds fail closed.

UStAE 17.1(2), sentence 3: agreed return of already received consideration changes taxable consideration only to the extent and in the period it is actually returned. Therefore no paid VAT correction on merely issuing the credit document. Unpaid extinguished consideration is corrected on the documented agreement date. Paid consideration is corrected on each evidenced actual `refunded_at`. No client-supplied alternative VAT date. Source: https://amtliche-handbuecher.bundesfinanzministerium.de/usth/2023/A-Umsatzsteuergesetz/V-Besteuerung/Paragraf-17/inhalt.html . Other legal grounds require a separate reviewed implementation, never a guessed date.

## HTTP API

- `POST /v1/invoices/:id/correction`: `{issue_date:'YYYY-MM-DD', legal_ground:'agreed_repayment', reason:string, document_id:UUID, vat_pending_account_id:UUID}`. Creates the existing immutable full type-381 correction and marks the original cancelled, but does NOT refund cash. `vat_pending_account_id` explicitly selects same-tenant SKR04 1300 for the pending VAT adjustment asset. No current input-tax deduction is implied. Date cannot precede invoice or recorded receipts. Original bytes remain available at their existing endpoints. Optional `idempotency_key:UUID` uses the same command replay as `POST /:id/payments`: under the tenant journal lock, an audit `invoice.correction.committed` (entity `invoice_correction_command`, entity id = key) stores invoice id, correction id and the request hash in the correction transaction. Same key and same content returns the stored correction without writing; same key with another invoice or content → `409 idempotency_conflict`; invalid key → `400 bad_request` (`field: idempotency_key`; the DTO already requires a UUID). No migration. The web cancel dialog sends one key per opening and keeps the inputs locked after an unclear result.
- Existing `PUT {status:'cancelled'}` stays unpaid-only; paid callers must use the evidenced explicit endpoint.
- `GET /v1/invoices/:id/correction`, `/correction/pdf`, `/correction/xrechnung` retain their contract and expose legal/evidence fields.
- `POST /v1/invoices/:id/refunds`: `{source_payment_id:UUID, kind:'consideration'|'overpayment', correction_id?:UUID, amount_eur:string, refunded_at:'YYYY-MM-DD', bank_account_id:UUID, document_id:UUID, reference:string, reason:string, idempotency_key:UUID, booking_id?:UUID}`. All identifiers and original evidence belong to this tenant. Consideration requires this invoice's agreed-repayment correction. Overpayment has no correction_id and never affects revenue or VAT. Actual date must not precede source receipt or agreement, or exceed today. `reference` is the bank/cash transaction reference, unique per tenant/bank. Replaying a key is HTTP 409, including changed payload. Optional imported bank row must be unused, draft, EUR, exact negative amount/date/account; it becomes a parent of the actual cash legs, not another posted cash leg. Bank+reference prevents duplicate refunds without an imported row.
- `GET /v1/invoices/:id/refunds`: `{refunds:[], refunded_sum, refunded_sum_eur, credit_outstanding, credit_outstanding_eur}`. `paid_sum` remains historical received cash. Outstanding credit is received cash after a full cancellation, otherwise only overpayment, less actual refunds. A cancelled invoice's receivable is zero, not a new cash receipt.

## Tables and immutable links

`invoice_corrections` gains nullable `legal_ground`, `document_id`, `document_sha256`, `vat_pending_account_id`. Legacy unpaid corrections keep NULLs. New explicit corrections have all four populated and retain original immutable positive totals/PDF/XML/hash.

`invoice_refunds`: `id,tenant_id,invoice_id,source_payment_id,correction_id,kind,amount,refunded_at,bank_account_id,bank_coa_id,document_id,document_sha256,reference,reason,idempotency_key,source_booking_id,allocations,created_at`. Amount is positive SCALE=4. `allocations` is an immutable array `{source_booking_id,rate,gross,net,tax}` where every allocation references one original receipt ledger row. Aggregate gross equals amount, net+tax equals gross; overpayment allocations have rate/tax zero. Cumulative refund per source/kind never exceeds original allocated receipt amount. Triggers/FKs enforce tenant/source/date/cap/immutability; invoice lock serializes correction/payment/refund, source-bank lock prevents competing consumption. Required audit writes share the transaction and failure rolls everything back.

`bookings.invoice_refund_id` references `(tenant_id,id)` of `invoice_refunds`, deferred. All refund/correction rows retain `invoice_id`; paid-source rows also retain `invoice_payment_id`; consideration rows carry `invoice_correction_id`. No refund uses `reversal_of` or edits a historical receipt. Parent must mirror the new column in `db/ledger.ts`.

## Exact real journal pairs and readers

A negative amount uses the stated debit/credit accounts as a signed pair. Do not synthesize extra tax legs.

At the agreement/correction date, per original VAT group:

| posting_kind | Debit | Credit | amount | tax_amount/category | UStVA/EÜR |
| --- | --- | --- | --- | --- | --- |
| invoice-credit-unpaid | debtor 10000 | original revenue 4400/4300 | negative unpaid net | negative unpaid VAT, domestic rate | Soll basis=amount/VAT=tax_amount; Ist/EÜR ignore |
| invoice-credit-paid | debtor 10000 | original revenue 4400/4300 | negative received net | 0/null | all tax/cash readers ignore; real accrual revenue decreases |
| invoice-credit-vat | debtor 10000 | due VAT for Soll, deferred VAT for Ist | negative unpaid VAT | 0/null | ignore |
| invoice-credit-vat-pending | explicitly selected 1300 | debtor 10000 | positive paid VAT | 0/null | ignore, not deductible input VAT |
| invoice-credit-liability | debtor 10000 | liability 3500 | positive allocated paid gross | 0/null | ignore |

Unpaid+paid net/VAT come from actual frozen receipt group allocations, not a newly recomputed cash amount. Original overpayment liability already exists and is not created again. Accrual revenue is corrected once at credit creation; receipt remains historically posted; paid due VAT is untouched until actual refund.

At actual refund date, per source allocation:

| posting_kind | Debit | Credit | amount | tax_amount/category | UStVA/EÜR |
| --- | --- | --- | --- | --- | --- |
| invoice-refund | bank/cash | liability 3500 | negative gross | negative VAT, domestic rate | BOTH Soll/Ist basis=amount-tax_amount, VAT=tax_amount; EÜR same negative cash net/VAT |
| invoice-refund-vat | due VAT 3806/3801 | pending VAT account from correction | positive VAT | 0/null | ignore; clears pending asset, no new earnings |
| invoice-overpayment-refund | bank/cash | liability 3500 | negative gross | 0/null | ignore |

`invoice-refund` must not be processed as a generic expense or counted with its VAT leg a second time. Generic manual posting must not be allowed to claim these producer-only posting kinds. Consumer checks should require immutable same-tenant refund/source/correction/evidence links. `invoice-cancellation` remains a blocked legacy non-evidenced tax case.

## Parent integrations, outside producer ownership

- Tax/common: add these exact kinds; count `invoice-credit-unpaid` only Soll and `invoice-refund` BOTH methods, honor persisted refund date, use signed gross-minus-tax; ignore the other kinds. EÜR counts only actual consideration refund cash. Report source queries must project/join refund links and evidence, not guess from amount.
- Bilanz/GuV: use real signed journal pairs; credit reduces accrual earnings once, refund does not. Pending asset 1300 and liability 3500 remain visible until paid.
- Export/backup/Z3: include `invoice_refunds`, correction evidence columns, booking refund FK, originals of referenced documents and immutable allocations. Restore cycles require deferred FKs and the existing guarded restore mechanism. Restore original invoice/payment receipt rows and the optional draft bank source before refund records; restore the refund's child cash/VAT rows after its record, because the source-bank guard rejects previously consumed bank parents. Deferred credit/refund completeness guards require all exact legs, booking-document links and original `invoice.credit`/`invoice.refund` audit events by COMMIT. Export is not ELSTER.
- Drizzle journal/schema and ledger column registration remain parent-owned; no applied migration rewrite.
- CLI/Web: explicit credit and refund forms/actions, separate credit balance from actual refunded cash, mandatory legal ground/date/evidence/accounts/reference. Never map the old Cancel button to an automatic refund. No arbitrary tax-date input.
