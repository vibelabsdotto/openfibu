# Period lock API

Owner-only routes under the existing `/v1/periods` guard. API tokens additionally need the existing method scope and `admin`. Additive migration `0062_period_lock_drafts.sql`; no historical data rewrite.

## Preview

`GET /v1/periods/:period/lock-preview`, with `period=YYYY-MM`, is a repeatable-read, read-only transaction.

Response:

```ts
{
  version: 'period-lock-v1';
  period: string;
  period_state: { period: string; locked: boolean; locked_at: string | null; locked_by: string | null; note: string };
  fingerprint: string;
  ids: string[];
  can_lock: boolean;
  blocking_issues: Array<{ id: string; code: string; message: string }>;
  warning_issues: Array<{ id: string; code: string; message: string; related?: { type: 'document' | 'booking' | 'invoice'; id: string } }>;
  items: JournalRow[];
  tax_components: Array<TaxComponent & { tax_source_booking_id: string }>;
  unlock_mode: 'additions_only';
}
```

Selection is every active `type=entry,status=draft` row whose booking month **or effective tax month** equals the target. Effective tax date is `tax_date ?? booking_date`. Selection expands recursively to complete protected economic groups, tax sources/components and draft reversal originals. The UI must disclose both dates and these exact selected IDs. A draft booked in another month can therefore be included. Bank source heads and historical removed drafts are not journal candidates. A removed parent blocks its selected child through the existing posting validator.

All posting validators, original-integrity checks, account/tax rules and machine-readable blocking reasons are reused from `posting.ts`. A locked target adds `period_locked`. Liability settlement: for every ordinary document linked to a selected draft, a payable account (SKR04 3300, creditors 70000–99999) whose `payment` debits exceed its credits adds `liability_settled_twice`; a `payment` debit without any credit from the same document adds `liability_settlement_without_open_item`. Both block the lock (`id` = settlement booking) because 3300 would stay in debit. Drafts with fractions of a cent add `fraction_of_cent`; `POST /v1/bookings/whole-cents` rounds them in one step. Remainders below one cent from posted bookings add `posted_fraction_of_cent`, a warning for companies with a balance sheet that blocks only the last month of the fiscal year; `POST /v1/bookings/rounding-difference` clears them. `possible_duplicate_booking` and `invoice_draft_maybe_booked` are warnings with `related`, never blockers. Empty unlocked periods can be locked. More than 100 entries are inspected/written in internal batches within one transaction, not partial commands. Selection membership and each posting fingerprint are bound to the tenant, version and target period state.

## Explicit commit

`POST /v1/periods/:period/lock-commit`:

```json
{
  "version": "period-lock-v1",
  "expected_fingerprint": "<64 lowercase hexadecimal characters from preview>",
  "idempotency_key": "<UUID>",
  "note": "Optional, at most 500 characters"
}
```

Commit takes the tenant journal lock before reads, checks replay, recomputes the selection and validation, posts all selected drafts with the existing `writePosting` implementation and generated tax components, then locks the period. Evidence, posting, period state and command audit are in the same transaction. Any failure rolls everything back.

Response:

```ts
{
  version: 'period-lock-v1';
  period: string;
  ids: string[]; // the original draft IDs, not additional generated tax rows
  committed: true;
  replayed: boolean;
  locked: boolean; // CURRENT period state, not a permanent historical claim
  period_state: { period: string; locked: boolean; locked_at: string | null; locked_by: string | null; note: string };
  unlock_mode: 'additions_only';
}
```

Conflicts: `period_lock_changed` for stale previews or failed journal readback, `period_lock_blocked` with `blocking_issues` for invalid drafts, and `idempotency_conflict` for a changed period/version/fingerprint/note under an existing key. Malformed DTOs return 400. Unsupported service-level versions return `period_lock_version_unsupported`.

## Exact readback and uncertain responses

`GET /v1/periods/:period/lock-commands/:key` returns the command response with `replayed:true`, or JSON `null`. It checks the same tenant and period and verifies that all recorded draft IDs still exist as posted/reversed journal entries. `null` is not proof that an in-flight commit failed. This answer already proves the lock, so a client does not read the entries one by one. Persist the complete payload and key before POST. After an ambiguous response, read this exact command; do not generate a new key or automatically resend. A deliberately retried identical command is idempotent.

A later unlock leaves `committed:true` but returns the current `locked:false`. Replaying the old command does not relock the period or post later additions. A new lock requires a new preview and command key. The readback does not claim that a later lock cycle is this command's original cycle.

## Compatibility and scope

The old `POST /:period/lock` never posts drafts. It now rejects relevant active drafts with `409 period_lock_preview_required`; otherwise it retains its period-only write and response shape. New explicit posting commands and create/update `status:posted` reject with `409 use_period_lock`. A previously confirmed idempotent posting command can still replay its original result. Ordinary create/kontierung remains draft.

Unlock still requires a reason and now acquires the tenant lock before its write. It changes only the period state, never posted entries, timestamps, original hashes or reversal history. Existing posted entries remain immutable; corrections use the existing reversal/addition workflow.

Invoice finalization, payments/corrections/refunds, monthly events, asset depreciation/disposal and reversals now create protected drafts. The exact discriminator is `journal_draft_version:'period-lock-v1'` with `journal_group_id:UUID`, not draft status alone. Ordinary drafts and historical drafts do not acquire this discriminator retroactively. Protected rows cannot be edited/deleted through ordinary booking routes. The lock transaction posts complete groups and applies reciprocal original/reversal transitions. Unlock never returns these rows to draft.

Invoice/payment/correction/refund responses add `journal_status`, `journal_ids`, `journal`, `posted`. Draft settlement returns `bank_booked:false`. Asset responses add `pending`, `posted`, `journal_draft_version`, `journal_group_id`; the register exposes `acquisition_pending`, `disposal_pending`, `pending_journal_depreciation_years`. Pending disposal returns `book_value_after:null`, `planned_book_value_after:0`. See invoice/asset contracts for detailed row shapes. Official financial reports exclude pending drafts.

Migration and ordinary-tax/invoice-cancellation flows have been exercised transactionally with rollback. This is not a full acceptance of all specialized asset/monthly/refund workflows.

Period lock is not an annual closing, filing approval, bank reconciliation or confirmation of legal completeness. Existing closing/filing controls remain separate.

## Monatsübersicht

`GET /v1/periods/overview` ist schreibfrei und liefert je Monat mit Buchungen oder Sperrhistorie: `period`, Zustand `open|locked`, Anzahl Entwürfe und festgeschriebener Buchungen, Buchungsvolumen, Sperrnotiz sowie den Sperr-/Entsperrverlauf mit Begründung und Zeitpunkt. Dazu `vat_return` `{period, submitted_on, open_step, hint}`: was zwischen Umsatzsteuer-Voranmeldung und Monatssperre noch fehlt (`lock_months` oder `record_submission`). Die Web-Monatsübersicht nutzt diesen Endpunkt; festgeschrieben wird weiterhin ausschließlich über `lock-preview` und `lock-commit`.
