# Monthly-services backend: integration contract

Ticket `3d78f86d-c2d3-8102-8b8c-d2c89661ba2d`. Implemented in this directory and additive migration `../../../drizzle/0036_invoice_service_periods.sql`. Shared source files were not edited. This is a tested backend library, **not an enabled invoice route or a completed cross-channel ticket**.

## Period-lock lifecycle

All new receipt, completion, cancellation and refund journal pairs use `status='draft'`, null posting metadata, `journal_draft_version='period-lock-v1'` and `journal_group_id=event.id`. Immutable events and operational balances remain available before period lock. Returned events add `journal_state` from persisted rows; event JSON and historical hashes are not rewritten. The reader rejects unversioned drafts, missing groups and mismatched event/group identities.

The tax/cash report excludes entire draft event groups and reports `monthly_journal_draft` for affected periods. New calculations use `monthly-domestic-19-soll-v3-period-lock`; stored historical reports remain unchanged.

Parent SQL integration must update `monthly_service_journal_complete` to admit exact versioned draft groups, and `monthly_service_source_guard` to allow only the period-lock transition while retaining immutable account/amount/date/source/document relationships. `closing_monthly_report` must use the same posted-only event scope as the TypeScript report; no tax facts or cash allocations from unposted groups. Keep original event, payment and source-bank protections intact.

## Supported scope

- Explicitly confirmed ordinary domestic monthly services, separately agreed period fees, EUR, 19%, **Soll only**, SKR04. Seller and buyer country must be `DE`. `seller_snapshot.tax_method` must explicitly be `soll`; no default from a missing method.
- Each item has `service_period_start` / `service_period_end`, literal real `YYYY-MM-DD`, within one calendar month, including a partial first month with the complete agreed flat fee. No description parsing, proration or inferred completion.
- Requests for unperformed services remain open-item memoranda, not GL receivables or revenue. Completion is a separate owner-attested, evidenced event dated at the agreed period end. A completed prior August can be recorded during September issue, provided August is open.
- Positive cent amounts, stored in SCALE=4. Fractional quantities/unit prices resolve with exact half-up line cent rounding. VAT is allocated from cumulative invoice-group tax and cumulative payment ratios, with final residuals. Explicit item allocations must equal the entire bank movement. No guessed payment allocation.
- Real bank movements are required for receipts and refunds, with the exact date, EUR amount, matching mapped bank account and evidence link. A bank movement cannot also be an independently posted import entry. Bank movement heads are not GL entries.
- Cancellation covers a **wholly unperformed, not yet realized item**, including cancellation of one item in a mixed invoice. Paid amounts become a gross refund obligation. Actual dated source-receipt refunds correct VAT, never cancellation alone. Immutable original invoice and receipt rows remain.

Not supported: Ist, tax-method changes, 7%/mixed tax rates, foreign currency or cross-border cases, general project installments, overpayments, pre-issue receipts, netting/off-bank refunds, completing a period at a different date, partial performance/price reduction within a monthly item, correction after realization, historical reclassification, already posted legacy invoices, standalone final invoices generated without the parent financial integration, or the current `pending_tax` combination. They are not legally forbidden as a class; this module does not implement them.

## Public functions

`domain.ts`:

```ts
createContract(input: ContractInput): MonthlyState
transition(state: MonthlyState, command: MonthlyCommand, observedDate: string): Transition
summarize(events: Pick<Transition,'pairs'|'tax_facts'>[], period?: string)
// summarize returns period movements, NOT an as-of statutory balance sheet.
// period: YYYY, YYYY-MM, YYYY-Q1..Q4, or omitted for all movements.
```

`persistence.ts`:

```ts
registerMonthlyContractTx(exec: DbExecutor, ctx: MonthlyContext, input: RegisterInput)
appendMonthlyEventTx(exec: DbExecutor, ctx: MonthlyContext, input: AppendInput)
readMonthlyLedger(exec: DbExecutor, ctx: MonthlyContext, invoiceId: string)
```

`ctx = {tenant_id: authenticatedTenantId, actor: authenticatedOwnerEmail}`. Never accept either from request JSON. The database independently checks the current enabled owner. Replays with the same tenant/idempotency key and same canonical payload return the stored result. Changed payloads conflict. Both write functions require the actual **same-client READ COMMITTED transaction**. A local transaction-setting probe rejects accidental pooled/autocommit invocation before financial writes.

```ts
const evidence = {
  document_id: actualArchivedDocumentId,
  content_base64: verifiedOriginalBytes.toString('base64'),
  reason: 'Specific owner-reviewed agreement/completion/correction evidence',
};
const register = {
  invoice_id: id, idempotency_key: requestKey,
  domestic_monthly_service_confirmed: true,
  separately_agreed_periods_confirmed: true,
  evidence,
};
const receipt = {
  invoice_id: id, idempotency_key: receiptKey,
  command: {type:'receipt', date:actualBankDate,
    allocations:[{item_id:augustItemId,gross:357000},
                 {item_id:septemberItemId,gross:357000}]},
  source_bank_id: actualBankHeadId, evidence: bankEvidence,
};
const completion = {
  invoice_id:id, idempotency_key:completionKey,
  command:{type:'complete', item_id:septemberItemId,
    date:'2026-09-30', completed_confirmed:true},
  evidence: actualCompletionEvidence,
};
const cancellation = {
  invoice_id:id, idempotency_key:cancelKey,
  command:{type:'cancel',item_id:septemberItemId,
    date:actualCorrectionDate,nonperformance_confirmed:true},
  evidence: archivedCancellationNotice,
};
const refund = {
  invoice_id:id,idempotency_key:refundKey,
  command:{type:'refund',item_id:septemberItemId,
    source_event_id:originalReceiptEventId,date:actualRefundDate,gross:357000},
  source_bank_id:actualOutgoingBankHeadId,evidence:refundEvidence,
};
```

`event_id` is generated server-side; `source_event_id` identifies the original receipt event, not `invoice_payments.id`. The stored event exposes its `invoice_payment_id` separately. `content_base64` is an internal integration input obtained from document storage, not a replacement for original-byte download/verification or a public assertion of actual performance. The evidence document must be byte/hash matching and tenant-bound. All custom entries receive the existing `booking_evidence` original review and audit.

`reporting.ts`:

```ts
readMonthlyTaxReport(exec, ctx, fromInclusive, toInclusive, 'soll')
// {mapping_version, tenant_id, from, to, method, sources,
//  blocking_issues, kz81_basis_19, kz81_tax_19, snapshot_hash}
```

The reader replays every immutable event and rejects changed state/pairs/facts. Unconfirmed elapsed item periods block filing instead of producing a fabricated completion. Its interval arithmetic accepts calendar years, but **does not claim a new official UStVA form version**. The shared UstvaService still limits forms to 2026 and is not wired to these facts yet.

## Exact parent changes

### 1. Shared schema and item IO

In `apps/api/src/db/sales.ts`, `invoiceItems` needs:

```ts
servicePeriodStart: date('service_period_start'),
servicePeriodEnd: date('service_period_end'),
```

In the shared item mapper/create/update/copy path and DTO, preserve input names `service_period_start` / `service_period_end`. Validation comes from the required-fields lane. Do not add a second payment-terms schema or backfill historical null dates. Migration 0036 alone owns these columns.

In `apps/api/src/db/ledger.ts`, model the nullable `monthlyServiceEventId: uuid('monthly_service_event_id')` column. Register both new tables in the shared schema/backup graph with their full SQL columns and tenant-composite references. Neither column should be exposed as a freely writable booking DTO field.

### 2. Finalization and lifecycle routes

In `InvoicesService.finalize`, keep number reservation, final original PDF generation/hash, header freeze and audit on the existing transaction. **Replace** the call to `postReceivableTx` for the explicitly selected monthly case, do not call both writers:

```ts
// Inside the existing transaction, after the final header/archive write:
if (monthlyRequest) {
  await registerMonthlyContractTx(tx, ctx, {...monthlyRequest, invoice_id:id, evidence:agreementEvidence});
  for (const attestation of actualCompletedItems) {
    await appendMonthlyEventTx(tx, ctx, {
      invoice_id:id, idempotency_key:attestation.idempotency_key,
      command:{type:'complete',item_id:attestation.item_id,
        date:attestation.service_period_end,completed_confirmed:true},
      evidence:attestation.verifiedEvidence,
    });
  }
} else {
  await this.postReceivableTx(tx, header, items, actor);
}
```

An August completion before the actual September issue date is not backdating the invoice. It is a separate dated service event. If its accounting month is locked, the whole finalization must roll back. No scheduler may invent attestations because the date passed. Add actual owner-only event commands under a proposed `POST /v1/invoices/:id/service-events`, and `GET /v1/invoices/:id/service-ledger`; new route names are proposals, not existing routes. For tokens require write/admin in addition to owner authorization. Map `MonthlyServiceError` to field-addressable 400/409 responses and unwrap database errors without disclosing SQL/payload/evidence bytes.

Route existing payment requests for registered monthly invoices exclusively through `appendMonthlyEventTx`. It creates `invoice_payments` itself; do not also invoke the old payment writer. Calculate UI `paid`/`partial` from retained actual allocations and canceled requested amounts, without changing archived financial totals. Show unperformed payment requests separately from recognized GL receivables. The legacy whole-invoice cancellation/refund route must reject monthly registrations and direct users to the supported item-cancellation path. The DB rejects legacy journal writes attached to registered monthly invoices.

### 3. PDF policy/rendering

Do not remove `delivery_date` safeguards globally. Add one explicit monthly domestic PDF-policy branch that consumes the structured item data and confirmations above. Keep seller/buyer, real issue date, unique number, EUR/19%, receiver consent, §33 whole-invoice gross threshold, transition-period form conditions and invalid-present-tax-ID checks. Do not set `completed_single_period_confirmed` for an ongoing service.

Render each item using its original period and truthfully indicate:
- `Abgeschlossene Monatsleistung: 24.08.2026 bis 31.08.2026`, only if actual evidence is supplied on issue.
- `Vorausabrechnung, voraussichtlicher Leistungszeitraum: 01.09.2026 bis 30.09.2026`, if not yet complete.

The current `pending_tax` branch remains rejected by `monthly_pending_tax_combination_unsupported`. Parent must coordinate a separately tested future contract before removing this gate. Number-only supplementation must never call either monthly write function. Preserve final original bytes during every payment/completion/cancellation/refund and send the stored original separately through the existing provider/sink path.

### 4. Real account and tax readers

Required SKR04 account mapping is frozen per contract:

| Role | Number |
|---|---|
| receivable | 10000 |
| revenue | 4400 |
| advances | 3272 |
| VAT due | 3806 |
| VAT correction pending asset | 1300 |
| refund liability | 3500 |
| bank | account ID of the evidenced bank head |

The pending asset is a separate non-tax-reporting clearing amount, not an already exercisable VAT reimbursement. Gross refund obligation and still-due tax must both remain visible until actual refund. Account setup is a parent prerequisite: the module rejects a missing account, it does not silently seed a partial chart or change an existing account classification. Add these accounts to the **real fresh chart seed plus additive backfill**, then prove the empty-database migration/seed lifecycle.

All generated entries have `posting_kind = monthly-service-receipt|complete|cancel|refund`, `tax_category=null`, `tax_subcase=null`, `tax_rate_status='not-applicable'`, `tax_rate=null`, `input_tax_deduction='not-applicable'`, no deduction percentage/basis/reason and `tax_amount=0`. They carry `tax_context={}`, `tax_model_version='datev-v1'` and `tax_rule_version='datev-v1-2026.1'`. Actual VAT is a separate real account pair. The immutable event's `tax_facts` carry its reporting basis/tax. Add the role names to the shared typing/restore allowlist, never allow manual callers to spoof them.

The existing BilanzService/GuV reads the actual account pairs and is exercised in the native test. **The existing UstvaService ignores these custom `payment` rows. Parent integration is blocking.** Merge `readMonthlyTaxReport` into the real UstvaService, filing transaction-bound calculator and annual-preparation source sets. Add its Kz81 base/tax exactly once using checked integer accumulation; add all blockers and full immutable source metadata to fingerprints. Do not transform tax facts into pretend journal rows, do not add the old invoice-revenue/payment amounts again, and do not produce synthetic VAT account legs in Bilanz/SuSa. EÜR/dashboard cash readers also require explicit classification of taxable receipt allocations versus refunds. No official filing acceptance is implied by the monthly reader.

### 5. Guards, exports and privileges

Migration 0036 is additive and loaded by the existing SQL-file migration runner. It includes full same-tenant FKs, immutable contract/event/document/source-bank guards, period locking, independent SQL transition reconstruction and deferred event/journal/payment completeness. Repeated or changed events cannot create a second tax/payment entry. Raw no-effect completion payloads are rejected before commit; detached evidence-only financial events fail at commit. No original events are overwritten.

Parent must add `invoice_service_contracts`, `invoice_service_events` and `bookings.monthly_service_event_id` to `database/schema.ts`, `export/export-backup.ts`, export/restore field graphs, `scripts/db-privileges.ts` and tests. Order restore carefully: contracts require frozen invoice/items and documents; events reference invoice payments and bank heads, while generated bookings reference events. Use the same transaction and deferred constraints. **This lane has not implemented or proved restore replay of the new event chronology**: actor/current-time/period guards intentionally have no blanket restore bypass. Do not mark export/restore support complete until the parent tests the real roundtrip and defines owner-history replay safely.

### 6. Parent acceptance run

Execute real Nest endpoints, built local CLI and browser with an own native database and loopback HTTP mail sink. Cover September 2026 issue, August/September mixed document, missing tax ID under §33, final PDF visual inspection, unchanged hashes, explicit completion evidence, bank import plus payment duplicate rejection, future/unconfirmed and mixed-rate negatives, owner/token/tenant restrictions, UstvaService/filing merged sources, backup/restore and account seed lifecycle. This lane deliberately did not start/restart dev servers, send mail or modify the four example drafts.
