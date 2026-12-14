# Banking document API

Import `DocumentsService` through the existing `DocumentsModule`. Methods use the current tenant context and require owner role. Banking remains responsible for owner authorization, including scoped tokens for imported Vivid pages.

```ts
import type { PoolClient } from 'pg';
import type { DbExecutor } from '../common/audit';

type BankDocumentTransaction = DbExecutor | Pick<PoolClient, 'query'>;
type BankSourceFormat = 'camt' | 'mt940' | 'vivid';
interface StageBankSourceInput {
  bytes: Buffer;
  format: BankSourceFormat;
  date: string; // YYYY-MM-DD, e.g. requested statement end date
}
interface BankSourceDocument {
  document_id: string;
  path: string;
  sha256: string;
  bytes: number;
  format: BankSourceFormat;
  media_type: 'application/xml' | 'text/plain' | 'application/json';
}

// No nested transaction, COMMIT, implicit booking or auto-linking.
DocumentsService.stageBankSource(
  tx: BankDocumentTransaction,
  input: StageBankSourceInput,
): Promise<BankSourceDocument>;

// Re-read same-tenant document on tx; re-read stored original bytes and
// verify hash, byte count, bank_source kind, media and targeted content.
DocumentsService.verifyBankSourceOriginal(
  tx: BankDocumentTransaction,
  documentId: string,
  expectedSha256: string,
): Promise<BankSourceDocument>;

// Call after inserting an open bank booking and its bank_transactions
// source relation. Uses the same tx, verifies original again, inserts
// booking_documents and ordinary immutable booking_evidence.
DocumentsService.attachBankSourceEvidence(
  tx: BankDocumentTransaction,
  bookingId: string,
  documentId: string,
  expectedSha256: string,
): Promise<void>;
```

`stageBankSource` copies raw bytes before async work, validates CAMT namespace/envelope, MT940 statement envelope or Vivid JSON page, applies existing storage limits and quota, stores through `putDocumentOriginal`, inserts a document and safe audit on the supplied client, and verifies original bytes before returning. It never calls invoice XML validation. Generated filenames contain only a random document UUID. Metadata uses `documents.kind='bank_source'`, `original_format='camt'|'mt940'|'vivid'`, and `extracted_json.media_type`. Generic non-bank format validation remains separate.

Implementation and real PostgreSQL integration are in place. `src/export/banking-backup.pg.spec.ts` stages on a checked-out `PoolClient`, attaches ordinary booking evidence, verifies exact bytes, tests rollback, and replays the exported backup into a second random schema. Both raw `PoolClient.query` and existing transaction `.execute` handles were exercised. The schema includes `documents.kind`. Bank originals remain immutable.

Any method error must abort and roll back the caller's whole transaction. Storage is not transactional: ambiguous failures may leave an unreferenced immutable object. Do not delete staged originals on an uncertain commit or delete any recorded history. No automatic destructive cleanup is exposed. Call `verifyBankSourceOriginal` for every selected source immediately before the enclosing commit, including sources not attached to a booking.

Bank import capture requires no capture policy and does not apply journal-period admission to the source date. Historical sources in locked months keep their original dates and bytes. `attachBankSourceEvidence` links only an existing draft bank head to its verified source, without posting an Entry or creating an invoice payment. Later journal posting remains a separate guarded action; importing evidence does not unlock a period or rewrite the persisted preview.

No scanner service or successful malware-check status is required or recorded. CAMT format validation still requires `xmllint`; invalid or unavailable format validation blocks staging. Expected errors are sanitized codes, never source text, credentials or raw bank errors.
