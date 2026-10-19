# Document inspection and original preservation

## HTTP contract

`GET /v1/documents` and `GET /v1/documents/:id` add `links: DocumentLink[]` to every document, including `bank_source` originals. Each link is `{type:'booking'|'invoice', id:string, number:string, date:string, label:string, booking_type?:string}`. Booking links add the stored `booking_type`; `bank` identifies a bank transaction, not a posted journal entry. The existing `type` enum stays unchanged. Unlinked documents return `[]`. A single SQL query batches all direct `booking_documents` and `invoice_attachments` relationships for the selected documents. Document, relationship and target must belong to the authenticated tenant. Parent bookings, invoice-generated originals and equal file hashes do not imply extra relationships.

Documents also carry optional structured receipt fields (migration 0067): `counterparty` (`''` when not recorded), `total_amount` (minor units, scale 10000, gross amount in the receipt currency), `total_amount_eur` (the same amount with two decimals, named after the `amount_eur` convention) and `currency` (ISO 4217). Upload and `PUT` accept `counterparty`, `total_amount_eur` and `currency`; omitted fields keep their value, `''` or null clears. An amount without a currency is rejected. Bank originals do not take these fields. The API never derives them from `info`, the filename or the original; clients use them for display and for ranking receipts by amount.

Link IDs identify the actual target. Booking numbers come from `document_number`, dates from `booking_date`, and labels from short notes or the booking type. Invoice numbers and dates come from `number` and `issue_date`; missing draft values stay empty. Invoice labels identify `Rechnung` or `Angebot` and include the buyer snapshot name when available. Quotes share the invoice table and use `type:'invoice'` if an attachment relationship exists; this read contract does not permit new quote attachments. Links are ordered by business date descending, then type and target ID. Metadata write responses reread the exact document within their transaction, including current links and deletion metadata.

`GET /v1/bookings` forwards `page` and `limit` to the existing list service. Defaults remain page 1 and limit 50, with the existing maximum of 100. This changes pagination only, not booking filters or financial rules.

`POST /v1/documents` accepts metadata or a multipart `file`, with a 10 MiB file limit. The controller passes the in-memory file into the existing creation service. The service snapshots and inspects the actual bytes before storage, rather than trusting supplied sizes, hashes or validation metadata. Magic-byte and MIME allowlists reject unsupported content. The tenant journal lock, then the tenant row lock, cover quota accounting, receipt-number allocation, insert and audit, in the same lock order as number-range administration. Rejected metadata, quota and number conflicts do not create an original. New stored bytes are read back and checked before the document and audit commit. Existing path-based service callers keep ownership of their originals.

Without an active `receipt` range matching the document year or a yearless fallback, creation continues the newest year-bound `receipt` range: it inserts a range for the document year with the same prefix and letter and a counter starting at 0, inside the same locks, like invoices at the turn of the year. Only when the tenant has no `receipt` range at all does creation assign `BELEG-YYYY-MM-DD-<full document UUID>`; the date comes from the supplied document date. Existing fallback numbers and already assigned numbers are never rewritten. Configured ranges retain their existing format and transactional counter. Exact-year ranges take precedence over yearless ranges. Multiple eligible ranges, or several ranges in the newest year when one has to be continued, return HTTP 409 `ambiguous_number_range`; invalid or exhausted counters return HTTP 409 `invalid_number_range`. Both include `kind:'receipt'`, `tenant_id`, `year` and a German corrective message without paths or IDs. Manual and generated numbers still pass the same `document_number_conflict` check.

If creation fails before COMMIT, only its successfully created original is removed. A lost COMMIT acknowledgement first reacquires the same tenant lock and checks the exact document ID and storage reference. Recorded originals are preserved; an unavailable readback also preserves bytes. HTTP 409 `document_upload_outcome_unknown` supplies the document ID and instructs clients to read it back rather than retry automatically. A confirmed rollback followed by a failed delete returns `document_upload_cleanup_failed`; a failed storage write returns `document_storage_failed`. Local partial writes are removed only after a successful exclusive open proved ownership. Local open collisions and failed conditional R2 puts never delete another original.

Database and object storage are not one transaction. A permanently failing cleanup, an ambiguous R2 PUT or process termination after storage can still leave an unreferenced object. This change does not add a durable recovery queue or claim crash-atomic storage. Bank-source staging and invoice-attachment lifecycles remain separate and unchanged.

`GET /v1/documents/:id/file` requires authentication and the document's tenant context. It checks the stored byte count and SHA-256 before returning the verified buffer. Missing or changed originals are not downloadable through this route. Bank originals also pass their format and media-type checks again.

There is no antivirus provider, scanner configuration or quarantine gate. Uploads, downloads and bank evidence do not depend on a scan result, and the API does not claim a successful malware check. `POST /v1/documents/:id/scan` no longer exists. The public document shape omits `quarantined` and historical `extracted.scan` metadata. The historical database column, stored JSON and audit records remain untouched. New inserts and explicit document projections do not use the retired column.

Document identity and original-file metadata cannot be changed through the update endpoint. Notes can change with an audit trail.

### Deleting unused register entries

List/get responses add `can_delete:boolean` and `delete_block_reason:string|null`. The compact reason contract is `bank_source`, `invoice_attachment`, `booking_linked`, `invoice_linked`, `retained_evidence`, or `document_referenced`. Only an ordinary `kind='document'` with no current or retained use returns `can_delete:true` and a null reason. The list is advisory, not permission to bypass the DELETE checks.

`DELETE /v1/documents/:id` acquires `journal_lock_tenant` before locking the exact tenant document `FOR UPDATE`. Under READ COMMITTED it rechecks every installed foreign key, including unknown and cross-schema references with CASCADE or SET NULL, and the known non-FK/history references. Bank-source originals and invoice attachments remain protected even without links. All booking links, including drafts, invoice attachments/corrections/refunds, booking evidence and capital classifications, closing/tax records, asset disposal/plan evidence, monthly-service sources and retained audit/snapshot identities block deletion. Removing a draft link does not erase its append-only history and therefore does not necessarily make the document unused.

Success is `{ok:true,id:string,deleted:true}` only after actual row deletion and its audit have committed together. A linked or retained document returns HTTP 409 with `{error:'document_locked',delete_block_reason:<reason>}`; missing or foreign-tenant IDs return 404. The audit retains the full prior row, original path, bytes/hash metadata, actor and deletion disposition. Audit failure rolls the deletion back. No links are removed, no original storage bytes are deleted, no receipt number is rewound and no financial history is rewritten. This is not a physical purge or a retention-expiry/legal-hold workflow.

The tenant journal lock serializes booking-link/evidence writers with deletion. Document share/key-share locks and installed FKs protect the remaining constrained writers.

## Optional external tools

- `KOSIT_VALIDATOR_JAR` and `KOSIT_SCENARIOS` enable real XML validation. The document service invokes this inspection independently of any malware service. `JAVA_BIN` defaults to `java`; `XMLLINT_BIN` defaults to `xmllint`.
- The reviewed standalone KoSIT version is `1.6.3`, pinned to release SHA-256 `799e64befca97d4080e03608c80b85dd5a5ecc5f4ae4f35d1116ec2855b9a7c9`. Other binaries fail closed pending review. Version 1.6.0 is not approved for untrusted XML. JAXP external-access restrictions apply independently of the version pin.
- `PDFDETACH_BIN` enables Poppler attachment extraction. Only one unambiguous, recognized invoice XML attachment is extracted. Extraction writes to bounded stdout rather than the embedded filename. The original PDF and extracted XML each retain their own hash and provenance. Extracted invoice XML goes through the same XML validator.

No tools are installed or enabled by these source changes. Deploy the reviewed binary, complete ruleset, Java, xmllint and Poppler explicitly where their validation or extraction is needed.

## Meaning of results

`extracted.validation` records the KoSIT assessment, unmodified report, report hash, source hash, validator version/digest and complete ruleset fingerprint. Missing tools produce `not_validated` or `error`, not a conformance claim. Missing PDF extraction configuration is reported as such.

Magic-byte checks and XML field hints are classification only. They do not prove EN 16931 or XRechnung compliance or absence of malware. KoSIT acceptance applies to the actual configured scenario and its report. A PDF containing an accepted XML invoice is labelled `pdf-with-invoice-xml`, not ZUGFeRD-conformant. PDF/A-3 and the full hybrid profile require separate validation.

Input XML is restricted to UTF-8 before execution of the configured validator. DTD, entity and external stylesheet declarations are rejected before the validator runs. Preserve rejected originals; do not convert rejection into an import/posting approval.

## Bank-source originals

`DocumentsService.stageBankSource`, `verifyBankSourceOriginal` and `attachBankSourceEvidence` accept the existing transaction executor or a checked-out PostgreSQL client. They never open or commit another transaction. The exact interface and call order are documented in `../banking/document-contract.md`.

This path stores `kind='bank_source'` with `original_format='camt'|'mt940'` and generated filenames. CAMT requires UTF-8, no DTD/entities/stylesheets, well-formed XML and a CAMT 052/053/054 namespace with its matching statement/report/notification envelope. Bounded `xmllint --nonet` reads stdin and emits only a boolean; raw parser diagnostics are discarded. MT940 requires a complete statement envelope and opening/closing balances, with bounded text content and supported field tags. These are original-format checks, not an invoice validator or full financial/XSD conformance claim. FinTS parsing, transaction normalization and pagination completeness remain adapter duties.

The declared media type is `application/xml` for CAMT and `text/plain` for MT940. It is inferred from verified format, not supplied by the caller. Owner/tenant checks, quota, maximum size, exact byte count and SHA-256 remain mandatory. Bank-source originals are immutable and never pass through invoice validation. Storage failures return sanitized codes, never original content or raw bank replies. A failed enclosing DB transaction can leave an unreferenced immutable storage object; no automatic deletion risks a recorded original after an uncertain commit.

`bank-source.spec.ts` checks format and logging boundaries, and `../export/banking-backup.pg.spec.ts` covers stored bytes, same-client evidence insertion, rollback and backup replay on isolated schemas. Local CAMT tests execute the available `xmllint`; they are not a live-bank acceptance test.

## Verification scope

`documents-no-av.spec.ts` exercises the real document service, local original storage, tenant context, upload classification and hash/length checks with a doubled SQL executor. It checks uploads without a scanner, validator invocation, quota and magic-byte rejection, unchanged historical metadata, exact bank-original staging and verification, owner/tenant checks, and removal of the scan method/route. KoSIT and Poppler are deliberately unconfigured in these cases, so their missing-tool results are checked rather than reported as validation success. This is not a PostgreSQL or HTTP end-to-end test.

The general document PostgreSQL and real-validator suites have been removed under the approved test reduction. `document-storage.spec.ts` retains exact storage bytes, private reference handling, bounded reads and local path checks. The booking evidence and capital-classification suites exercise particular original-file and rollback paths. These are not real KoSIT, Poppler or complete upload/download workflow acceptance. The optional production tools above still require separate deployment and verification.
