# Document inspection and original preservation

## HTTP contract

`POST /v1/documents` accepts metadata or a multipart `file`, with a 10 MiB file limit. The service reads the stored bytes rather than trusting the supplied size, hash or validation metadata. A tenant row lock covers quota accounting, receipt-number allocation, insert and audit. Rejected multipart metadata never reaches disk. A failed insert removes only the newly created UUID file.

`GET /v1/documents/:id/file` requires a clean AV result and checks the stored byte count and SHA-256 before returning the verified buffer. Quarantined, missing or changed originals are not downloadable through this route.

`POST /v1/documents/:id/scan` is owner-only. It rechecks the original hash, invokes the configured scanner and validators, then saves the outcome and audit in one transaction. There is no force-release or user-supplied clean flag.

Document identity and original-file metadata cannot be changed through the update endpoint. Notes can change with an audit trail. Deletion remains disabled, including for unlinked originals. This conservative block does not implement retention classes, legal holds or a reviewed expiry/deletion procedure.

## Optional external tools

- `CLAMAV_HOST` enables ClamAV TCP INSTREAM. `CLAMAV_PORT` defaults to `3310`. Use a trusted private endpoint. The application sends bytes, not a path, and limits time and response size. Missing, failed or inconclusive scans retain quarantine.
- `KOSIT_VALIDATOR_JAR` and `KOSIT_SCENARIOS` enable real XML validation after a clean scan. `JAVA_BIN` defaults to `java`; `XMLLINT_BIN` defaults to `xmllint`.
- The reviewed standalone KoSIT version is `1.6.3`, pinned to release SHA-256 `799e64befca97d4080e03608c80b85dd5a5ecc5f4ae4f35d1116ec2855b9a7c9`. Other binaries fail closed pending review. Version 1.6.0 is not approved for untrusted XML. JAXP external-access restrictions apply independently of the version pin.
- `PDFDETACH_BIN` enables Poppler attachment extraction. Only one unambiguous, recognized invoice XML attachment is extracted. Extraction writes to bounded stdout rather than the embedded filename. The original PDF and extracted XML each retain their own hash and provenance.

No tools are installed or enabled by these source changes. Deploy the reviewed binary, complete ruleset, Java, xmllint, Poppler and a maintained AV service explicitly.

## Meaning of results

`extracted.scan` records the scanner, raw reply, timestamp, source hash and `clean`, `infected` or `unavailable` status. `extracted.validation` records the KoSIT assessment, unmodified report, report hash, source hash, validator version/digest and complete ruleset fingerprint. Missing tools produce `not_validated` or `error`, not a conformance claim.

Magic-byte checks and XML field hints are classification only. They do not prove EN 16931 or XRechnung compliance. KoSIT acceptance applies to the actual configured scenario and its report. A PDF containing an accepted XML invoice is labelled `pdf-with-invoice-xml`, not ZUGFeRD-conformant. PDF/A-3 and the full hybrid profile require separate validation.

Input XML is restricted to UTF-8. DTD, entity and external stylesheet declarations are rejected before the validator runs. Preserve rejected originals; do not convert rejection into an import/posting approval.

## Integration tests

`documents-postgres.spec.ts` uses a fresh schema on an explicitly supplied `VA_ISO_DB`. It never selects a default development or production database.

The optional real-tool cases require `KOSIT_VALIDATOR_JAR`, `KOSIT_SCENARIOS`, `VA_KOSIT_FIXTURE`, and for PDF extraction `PDFDETACH_BIN`. `VA_KOSIT_FIXTURE` must point to an approved synthetic invoice accepted by the configured ruleset. `VA_REAL_CLAMAV_PORT` enables a separate real ClamAV clean/EICAR HTTP case on loopback. Protocol-double tests are separate from the real-engine case.
