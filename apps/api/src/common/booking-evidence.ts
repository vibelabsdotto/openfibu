import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import { readDocumentOriginal } from '../documents/document-storage';
import { currentTenant } from './tenant';
import { textArray } from './sql-arrays';
import { ordinaryAdvanceEvidence } from './invoice-source-evidence';
import { journalRows } from '../bookings/journal-read';

export interface BookingEvidenceDb {
  execute(query: unknown): Promise<{ rows: unknown[] }>;
}
export interface BookingEvidenceInput {
  kind: 'original' | 'internal_exception' | 'capture_review';
  document_id: string;
  reason?: string;
  no_input_vat?: boolean;
}
export interface BookingCapturePolicyInput {
  general_capture_days: number;
  draft_post_days: number;
  cash_coa_ids: string[];
  timezone: string;
  reason: string;
}
interface DocumentRow {
  id: string;
  path: string;
  content_sha256: string | null;
  bytes: number | string;
}
/** Byte validation without journal, evidence or audit writes. */
export async function readBookingOriginal(doc: DocumentRow, tenant: string) {
  if (!doc.path || !doc.content_sha256 || Number(doc.bytes) < 1)
    throw new ConflictException({ error: 'document_original_missing' });
  const invalid = () =>
    new ConflictException({ error: 'document_integrity_failed' });
  const limit = 26214400;
  if (!Number.isInteger(Number(doc.bytes)) || Number(doc.bytes) > limit)
    throw invalid();
  const bytes = await readDocumentOriginal(doc.path, tenant, limit).catch(
    (error: unknown) => {
      if (
        error instanceof RangeError ||
        (error instanceof HttpException && error.getStatus() === 413) ||
        (error as { code?: string })?.code === 'document_original_too_large'
      )
        throw invalid();
      throw new ConflictException({ error: 'document_original_missing' });
    },
  );
  if (
    bytes.length !== Number(doc.bytes) ||
    createHash('sha256').update(bytes).digest('hex') !== doc.content_sha256
  )
    throw invalid();
  return bytes;
}

export interface BookingEvidenceInspection {
  status: string;
  /** Only the writer may persist this explicitly selected valid original. */
  record_document_id: string | null;
  snapshot: unknown;
  reviews: unknown[];
  originals: Array<{
    id: string;
    hash: string | null;
    bytes: number;
    valid: boolean;
  }>;
}

/** Shared read-only decision used before posting and by the evidence writer.
 * Origin IDs must be resolved server-side within the same tenant, never supplied
 * by an HTTP client. Invoice attachments are not bookkeeping evidence. */
export async function inspectBookingEvidence(
  tx: BookingEvidenceDb,
  bookingId: string,
  tenant: string,
  originDocumentIds: string[] = [],
): Promise<BookingEvidenceInspection> {
  const found = await inspectBookingEvidences(
    tx,
    tenant,
    new Map([[bookingId, originDocumentIds]]),
  );
  return found.get(bookingId)!;
}

/** Same decision for many bookings (id to origin document IDs) in four queries.
 * `readable` remembers which originals passed the byte check, so a statement
 * shared by many bank rows is read once. */
export async function inspectBookingEvidences(
  tx: BookingEvidenceDb,
  tenant: string,
  requests: ReadonlyMap<string, readonly string[]>,
  readable = new Map<string, boolean>(),
): Promise<Map<string, BookingEvidenceInspection>> {
  const inspections = new Map<string, BookingEvidenceInspection>();
  const ids = [...requests.keys()];
  if (!ids.length) return inspections;
  const selected = sql`${textArray(ids)}::uuid[]`;
  const state =
    await tx.execute(sql`select b.id,booking_evidence_status(b) as status,
    booking_evidence_snapshot(b) as snapshot from bookings b where tenant_id=${tenant} and id=any(${selected})`);
  const states = new Map(
    (
      state.rows as Array<{ id: string; status: string; snapshot: unknown }>
    ).map(({ id, ...row }) => [id, row]),
  );
  const missing = [...states].flatMap(([id, row]) =>
    row.status === 'missing' ? [id] : [],
  );
  if (missing.length)
    for (const id of (
      await ordinaryAdvanceEvidence(tx, tenant, missing)
    ).keys())
      states.get(id)!.status = 'generated_source';
  const reviewRows =
    await tx.execute(sql`select booking_id,id,kind,document_id,document_sha256,document_bytes,
    booking_snapshot,reason,no_input_vat,reviewed_by,reviewed_at from booking_evidence
    where tenant_id=${tenant} and booking_id=any(${selected}) order by id`);
  const reviews = new Map<string, unknown[]>();
  for (const { booking_id, ...review } of reviewRows.rows as Array<
    Record<string, unknown> & { booking_id: string }
  >)
    reviews.set(booking_id, [...(reviews.get(booking_id) ?? []), review]);
  const origins = [...requests].flatMap(([id, documents]) =>
    documents.map((document) => [id, document]),
  );
  const documentRows = await tx.execute(sql`with wanted as (
      select booking_id,document_id from booking_documents
        where tenant_id=${tenant} and booking_id=any(${selected})
      union select * from unnest(${textArray(origins.map(([id]) => id))}::uuid[],${textArray(origins.map(([, document]) => document))}::uuid[]))
    select w.booking_id,d.id,d.path,d.content_sha256,d.bytes,
    exists(select 1 from booking_evidence e join bookings b on b.tenant_id=e.tenant_id and b.id=e.booking_id
      where e.tenant_id=${tenant} and e.booking_id=w.booking_id and e.document_id=d.id
      and e.kind in ('original','internal_exception') and e.booking_snapshot=booking_evidence_snapshot(b)
      and booking_evidence_valid(e)) as reviewed,
    exists(select 1 from booking_evidence e where e.tenant_id=${tenant}
      and e.document_id=d.id and e.kind='internal_exception') as internal
    from wanted w join documents d on d.tenant_id=${tenant} and d.id=w.document_id
      and d.kind<>'invoice_attachment'
    order by d.id`);
  const documents = new Map<
    string,
    Array<DocumentRow & { reviewed: boolean; internal: boolean }>
  >();
  for (const doc of documentRows.rows as Array<
    DocumentRow & { booking_id: string; reviewed: boolean; internal: boolean }
  >) {
    documents.set(doc.booking_id, [
      ...(documents.get(doc.booking_id) ?? []),
      doc,
    ]);
    if (readable.has(doc.id)) continue;
    let valid = false;
    try {
      await readBookingOriginal(doc, tenant);
      valid = true;
    } catch (error) {
      if (!(error instanceof ConflictException)) throw error;
    }
    readable.set(doc.id, valid);
  }
  for (const requested of ids) {
    const id = requested.toLowerCase();
    const row = states.get(id);
    if (!row) throw new NotFoundException({ error: 'not_found' });
    const linked = (documents.get(id) ?? []).map((doc) => ({
      ...doc,
      valid: readable.get(doc.id) === true,
    }));
    const shared = {
      ...row,
      originals: linked.map((doc) => ({
        id: doc.id,
        hash: doc.content_sha256,
        bytes: Number(doc.bytes),
        valid: doc.valid,
      })),
      reviews: reviews.get(id) ?? [],
    };
    const candidate =
      linked.find((doc) => doc.valid && !doc.internal)?.id ?? null;
    inspections.set(
      requested,
      row.status === 'generated_source' ||
        linked.some((doc) => doc.valid && doc.reviewed)
        ? { ...shared, record_document_id: null }
        : {
            ...shared,
            status: candidate ? 'original_available' : 'missing',
            record_document_id: candidate,
          },
    );
  }
  return inspections;
}
export interface BookingCapturePolicy extends BookingCapturePolicyInput {
  id: string;
  tenant_id: string;
  created_by: string;
  created_at: Date | string;
}
const day = (value: Date | string) =>
  value instanceof Date
    ? value.toISOString().slice(0, 10)
    : String(value).slice(0, 10);
const iso = (value: Date | string) =>
  value instanceof Date ? value.toISOString() : String(value);
const plusDays = (value: string, days: number) =>
  new Date(Date.parse(value + 'T00:00:00Z') + days * 86400000)
    .toISOString()
    .slice(0, 10);
const localDay = (value: Date | string, timezone: string) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(value));

/** The DB stores an immutable original copy, not a submitted hash claim. */
export async function addBookingEvidence(
  tx: BookingEvidenceDb,
  bookingId: string,
  tenant: string,
  input: BookingEvidenceInput,
  actor = currentTenant().email,
) {
  if (
    !['original', 'internal_exception', 'capture_review'].includes(input.kind)
  )
    throw new BadRequestException({ error: 'bad_request' });
  if (input.kind !== 'original') {
    if (currentTenant().role !== 'owner')
      throw new ForbiddenException({ error: 'owner_only' });
    if (
      (input.reason?.trim().length ?? 0) < 10 ||
      (input.kind === 'internal_exception' && input.no_input_vat !== true)
    )
      throw new BadRequestException({
        error: 'booking_evidence_reason_required',
      });
  }
  await tx.execute(sql`select journal_lock_tenant(${tenant}::uuid)`);
  const found = await tx.execute(
    sql`select * from bookings where tenant_id=${tenant} and id=${bookingId} for update`,
  );
  const booking = found.rows[0] as
    | {
        tax_amount: number | string;
        tax_rate: number | string | null;
        tax_rate_status: string;
        input_tax_deduction: string;
      }
    | undefined;
  if (!booking) throw new NotFoundException({ error: 'not_found' });
  if (input.kind === 'internal_exception') {
    const inputTax =
      await tx.execute(sql`select 1 from chart_of_accounts a join bookings b on b.tenant_id=a.tenant_id and a.id in (b.coa_id,b.counter_coa_id)
      where b.id=${bookingId} and b.tenant_id=${tenant} and ((a.framework='04' and a.number ~ '^140[0-9]$') or (a.framework='03' and a.number ~ '^157[0-9]$')) limit 1`);
    if (
      Number(booking.tax_amount) !== 0 ||
      !(
        (booking.tax_rate_status === 'not-applicable' &&
          booking.tax_rate === null) ||
        (booking.tax_rate_status === 'known' &&
          booking.tax_rate !== null &&
          Number(booking.tax_rate) === 0)
      ) ||
      !['not-applicable', 'not-deductible'].includes(
        booking.input_tax_deduction,
      ) ||
      inputTax.rows.length
    )
      throw new ConflictException({
        error: 'booking_internal_evidence_no_vat',
      });
  }
  const [row] = await storeEvidence(tx, tenant, [bookingId], input, actor);
  return row;
}

/** Links one checked original to bookings and stores its copy for each. The
 * caller holds the tenant lock and the booking rows. */
async function storeEvidence(
  tx: BookingEvidenceDb,
  tenant: string,
  bookingIds: readonly string[],
  input: BookingEvidenceInput,
  actor: string,
): Promise<Array<Record<string, unknown>>> {
  const result = await tx.execute(
    sql`select * from documents where tenant_id=${tenant} and id=${input.document_id} for share`,
  );
  const doc = result.rows[0] as DocumentRow | undefined;
  if (!doc) throw new NotFoundException({ error: 'not_found' });
  const bytes = await readBookingOriginal(doc, tenant);
  await tx.execute(
    sql`insert into booking_documents(tenant_id,booking_id,document_id) select ${tenant},id,${doc.id} from unnest(${textArray(bookingIds)}::uuid[]) as x(id) on conflict do nothing`,
  );
  // Bytes stay in storage/export; HTTP returns the review identity and provenance.
  const inserted =
    await tx.execute(sql`insert into booking_evidence(id,tenant_id,booking_id,kind,document_id,document_sha256,document_bytes,content_base64,booking_snapshot,reason,no_input_vat,reviewed_by)
    select x.id,${tenant},b.id,${input.kind},${doc.id},${doc.content_sha256},${bytes.length},${bytes.toString('base64')},booking_evidence_snapshot(b),${input.reason ?? ''},${input.no_input_vat ?? false},${actor}
    from unnest(${textArray(bookingIds.map(() => randomUUID()))}::uuid[],${textArray(bookingIds)}::uuid[]) as x(id,booking_id)
      join bookings b on b.tenant_id=${tenant} and b.id=x.booking_id
    returning id,tenant_id,booking_id,kind,document_id,document_sha256,document_bytes,booking_snapshot,reason,no_input_vat,reviewed_by,reviewed_at`);
  return inserted.rows as Array<Record<string, unknown>>;
}

/** The review rows posting and period lock write: each original is read and
 * stored once per statement, however many bookings share it. */
export async function addOriginalEvidence(
  tx: BookingEvidenceDb,
  tenant: string,
  items: ReadonlyArray<{ booking_id: string; document_id: string }>,
  actor: string,
): Promise<void> {
  if (!items.length) return;
  await tx.execute(sql`select journal_lock_tenant(${tenant}::uuid)`);
  const found = await tx.execute(
    sql`select id from bookings where tenant_id=${tenant} and id=any(${textArray(items.map((item) => item.booking_id))}::uuid[]) order by id for update`,
  );
  if (found.rows.length !== items.length)
    throw new NotFoundException({ error: 'not_found' });
  const byDocument = new Map<string, string[]>();
  for (const item of items)
    byDocument.set(item.document_id, [
      ...(byDocument.get(item.document_id) ?? []),
      item.booking_id,
    ]);
  for (const [document_id, bookingIds] of byDocument)
    await storeEvidence(
      tx,
      tenant,
      bookingIds,
      { kind: 'original', document_id },
      actor,
    );
}

export async function assertBookingEvidence(
  tx: BookingEvidenceDb,
  bookingId: string,
  tenant: string,
  actor = currentTenant().email,
): Promise<void> {
  await tx.execute(sql`select journal_lock_tenant(${tenant}::uuid)`);
  const inspection = await inspectBookingEvidence(tx, bookingId, tenant);
  if (inspection.status === 'missing')
    throw new ConflictException({ error: 'booking_evidence_required' });
  if (inspection.record_document_id)
    await addBookingEvidence(
      tx,
      bookingId,
      tenant,
      { kind: 'original', document_id: inspection.record_document_id },
      actor,
    );
}

/**
 * Same evidence decision the posting writer uses (`inspectPosting`): linked and
 * origin documents of the journal row, read and hash-/size-checked. Returns
 * the ids whose only gap is the review row that posting/period lock writes.
 */
export async function evidenceReadyAtPosting(
  tx: BookingEvidenceDb,
  tenant: string,
  ids: string[],
): Promise<Map<string, string>> {
  const ready = new Map<string, string>();
  if (!ids.length) return ready;
  const readable = new Map<string, boolean>();
  // `journalRows` takes at most 100 IDs; a month can hold more bank rows.
  for (let i = 0; i < ids.length; i += 100) {
    const batch = ids.slice(i, i + 100);
    // Journal rows exist for entries only; bank heads carry their bank
    // original as directly linked document.
    const origins = new Map(
      (await journalRows(tx, tenant, batch)).map((row) => [
        row.id,
        row.documents.map((d) => d.id),
      ]),
    );
    const checks = await inspectBookingEvidences(
      tx,
      tenant,
      new Map(batch.map((id) => [id, origins.get(id) ?? []])),
      readable,
    );
    for (const [id, check] of checks)
      if (check.status === 'original_available' && check.record_document_id)
        ready.set(id, check.record_document_id);
  }
  return ready;
}

export async function bookingCapturePolicy(
  tx: BookingEvidenceDb,
  tenant: string,
): Promise<BookingCapturePolicy | null> {
  const result = await tx.execute(
    sql`select * from booking_capture_policies where tenant_id=${tenant} order by created_at desc,id desc limit 1`,
  );
  return (result.rows[0] as BookingCapturePolicy) ?? null;
}
export async function addBookingCapturePolicy(
  tx: BookingEvidenceDb,
  tenant: string,
  input: BookingCapturePolicyInput,
) {
  if (currentTenant().role !== 'owner')
    throw new ForbiddenException({ error: 'owner_only' });
  if (
    !Number.isInteger(input.general_capture_days) ||
    input.general_capture_days < 0 ||
    input.general_capture_days > 366 ||
    !Number.isInteger(input.draft_post_days) ||
    input.draft_post_days < 1 ||
    input.draft_post_days > 366 ||
    input.reason.trim().length < 10
  )
    throw new BadRequestException({ error: 'bad_request' });
  const zone = await tx.execute(
    sql`select 1 from pg_timezone_names where name=${input.timezone}`,
  );
  if (!zone.rows.length)
    throw new BadRequestException({
      error: 'booking_capture_timezone_invalid',
    });
  for (const id of input.cash_coa_ids) {
    const account = await tx.execute(
      sql`select 1 from chart_of_accounts where id=${id} and tenant_id=${tenant}`,
    );
    if (!account.rows.length)
      throw new NotFoundException({ error: 'not_found' });
  }
  const inserted =
    await tx.execute(sql`insert into booking_capture_policies(id,tenant_id,general_capture_days,draft_post_days,cash_coa_ids,timezone,reason,created_by)
    values(${randomUUID()},${tenant},${input.general_capture_days},${input.draft_post_days},${sql`ARRAY[${sql.join(
      input.cash_coa_ids.map((id) => sql`${id}::uuid`),
      sql`, `,
    )}]::uuid[]`},${input.timezone},${input.reason},${currentTenant().email}) returning *`);
  return inserted.rows[0] as BookingCapturePolicy;
}

export interface BankLifecycle {
  allocation_status: 'unassigned' | 'partial' | 'complete' | null;
  journal_status: 'unposted' | 'partial' | 'posted' | null;
}
export interface BookingControlItem extends BankLifecycle {
  booking_id: string;
  lifecycle: string;
  business_date: string;
  captured_at: string | null;
  posted_at: string | null;
  policy_id: string | null;
  capture_due_on: string | null;
  post_due_on: string | null;
  cash: boolean;
  evidence_status: string;
  history_gap: boolean;
  issues: string[];
  capture_reviewed: boolean;
}
export interface BookingControls {
  as_of: string;
  policy: BookingCapturePolicy | null;
  items: BookingControlItem[];
  total: number;
  blocking_issues: Array<{ code: string; action: string; ids: string[] }>;
  warning_issues: Array<{ code: string; action: string; ids: string[] }>;
  /** Retrospective, not actionable history; also kept in `items[].issues`. */
  info_issues: Array<{ code: string; action: string; ids: string[] }>;
}
interface ControlRow {
  id: string;
  type: string;
  bank_lifecycle: BankLifecycle;
  mapped_cash: boolean;
  status: string;
  booking_date: Date | string;
  created_at: Date | string;
  posted_at: Date | string | null;
  coa_id: string | null;
  counter_coa_id: string | null;
  evidence_status: string;
  captured_at: Date | string | null;
  source_date: string | null;
  review_at: Date | string | null;
  policy: BookingCapturePolicy | null;
  retrospective_policy: BookingCapturePolicy | null;
}
/** No clock parameter: callers cannot hide lateness by supplying an old as-of. */
export async function bookingControls(
  tx: BookingEvidenceDb,
  tenant: string,
  cutoff: string | null = null,
): Promise<BookingControls> {
  const policy = await bookingCapturePolicy(tx, tenant);
  const asOfResult = await tx.execute(sql`select clock_timestamp() as as_of`);
  const asOf = iso((asOfResult.rows[0] as { as_of: Date | string }).as_of);
  const result =
    await tx.execute(sql`select b.*,booking_bank_lifecycle(b,${cutoff}::date) as bank_lifecycle,
    exists(select 1 from bank_accounts ba where ba.tenant_id=b.tenant_id and ba.is_cash and
      (ba.id=b.bank_account_id or exists(select 1 from chart_of_accounts a where a.tenant_id=b.tenant_id and a.number=ba.skr_account and a.id in (b.coa_id,b.counter_coa_id)))) as mapped_cash,
    posting.occurred_at as posted_at,booking_evidence_status(b) as evidence_status,cap.occurred_at as captured_at,cap.source_date,
    (select max(e.reviewed_at) from booking_evidence e where e.tenant_id=b.tenant_id and e.booking_id=b.id and e.kind='capture_review' and e.booking_snapshot=booking_evidence_snapshot(b) and booking_evidence_valid(e)) as review_at,
    (select to_jsonb(p) from booking_capture_policies p where p.tenant_id=b.tenant_id and p.created_at<=cap.occurred_at order by p.created_at desc,p.id desc limit 1) as policy,
    (select to_jsonb(p) from booking_capture_policies p where p.tenant_id=b.tenant_id order by p.created_at,p.id limit 1) as retrospective_policy
    from bookings b left join lateral(select a.occurred_at,a.after->>'booking_date' as source_date from audit_events a where a.tenant_id=b.tenant_id and a.entity_id=b.id and a.action='booking.db.insert' order by a.occurred_at,a.id limit 1) cap on true
    left join lateral(select a.occurred_at from audit_events a where a.tenant_id=b.tenant_id and a.entity_id=b.id and
      ((a.action='booking.db.insert' and a.after->>'status'='posted') or (a.action='booking.db.update' and a.before->>'status'='draft' and a.after->>'status'='posted'))
      order by a.occurred_at,a.id limit 1) posting on true
    where b.tenant_id=${tenant}
      and not va_workflow_is_removed(b.tenant_id,'booking',b.id)
    order by b.booking_date,b.id`);
  const advanceEvidence = await ordinaryAdvanceEvidence(tx, tenant);
  const lockedResult = await tx.execute(
    sql`select period from accounting_periods where tenant_id=${tenant} and locked`,
  );
  const locked = new Set(
    (lockedResult.rows as Array<{ period: string }>).map((r) => r.period),
  );
  // A draft entry or a bank head in an open period whose valid original is
  // linked is not missing evidence: posting resp. period lock writes the
  // review. Posted rows and heads of locked periods still need a review.
  const pendingReview = await evidenceReadyAtPosting(
    tx,
    tenant,
    (result.rows as ControlRow[])
      .filter(
        (row) =>
          row.evidence_status === 'missing' &&
          !advanceEvidence.has(row.id) &&
          ((row.type === 'entry' && row.status === 'draft') ||
            (row.type === 'bank' &&
              !locked.has(day(row.booking_date).slice(0, 7)))),
      )
      .map((row) => row.id),
  );
  const items: BookingControlItem[] = [];
  const blockers = new Map<string, string[]>();
  const warnings = new Map<string, string[]>();
  const infos = new Map<string, string[]>();
  for (const row of result.rows as ControlRow[]) {
    if (row.evidence_status === 'missing' && advanceEvidence.has(row.id))
      row.evidence_status = 'generated_source';
    if (row.evidence_status === 'missing' && pendingReview.has(row.id))
      row.evidence_status = 'original_linked';
    const p = row.policy ?? row.retrospective_policy;
    const businessDate = row.source_date ?? day(row.booking_date);
    const captured = row.captured_at ? iso(row.captured_at) : null;
    const posted = row.posted_at ? iso(row.posted_at) : null;
    const generated = row.evidence_status === 'generated_source';
    const bank = row.type === 'bank';
    const cash =
      row.mapped_cash ||
      (!!p &&
        (p.cash_coa_ids.includes(row.coa_id ?? '') ||
          p.cash_coa_ids.includes(row.counter_coa_id ?? '')));
    // Imported bank history only dates local intake, not business capture.
    // Explicit cash mappings retain daily capture without an owner policy.
    const captureDue = cash
      ? businessDate
      : !bank && p
        ? plusDays(businessDate, p.general_capture_days)
        : null;
    const postDue =
      !bank && p && captured
        ? plusDays(localDay(captured, p.timezone), p.draft_post_days)
        : null;
    const issues: string[] = [];
    if (row.evidence_status === 'missing')
      issues.push('booking_evidence_missing');
    if (bank) {
      if (row.bank_lifecycle.allocation_status !== 'complete')
        issues.push('bank_allocation_incomplete');
      if (row.bank_lifecycle.journal_status !== 'posted')
        issues.push('bank_journal_unposted');
    } else if (row.status === 'draft') issues.push('unposted_sources');
    if (!generated) {
      if (p && !row.policy) issues.push('capture_policy_missing_at_capture');
      if (!captured) issues.push('capture_history_gap');
      if (
        captured &&
        captureDue &&
        localDay(captured, cash ? 'Europe/Berlin' : p!.timezone) > captureDue
      )
        issues.push('capture_late');
      if (p && postDue) {
        if (row.status === 'draft' && localDay(asOf, p.timezone) > postDue)
          issues.push('draft_overdue');
        if (posted && localDay(posted, p.timezone) > postDue)
          issues.push('posting_late');
      }
    }
    const reviewed =
      !!row.review_at &&
      new Date(row.review_at).getTime() >=
        Math.max(
          captured ? Date.parse(captured) : 0,
          posted ? Date.parse(posted) : 0,
        );
    items.push({
      booking_id: row.id,
      ...row.bank_lifecycle,
      lifecycle: row.status,
      business_date: businessDate,
      captured_at: captured,
      posted_at: posted,
      policy_id: p?.id ?? null,
      capture_due_on: captureDue,
      post_due_on: postDue,
      cash,
      evidence_status: row.evidence_status,
      history_gap: !captured,
      issues,
      capture_reviewed: reviewed,
    });
    for (const code of issues) {
      const target = [
        'capture_late',
        'capture_policy_missing_at_capture',
      ].includes(code)
        ? infos
        : ['posting_late', 'capture_history_gap', 'draft_overdue'].includes(
              code,
            )
          ? warnings
          : blockers;
      target.set(code, [...(target.get(code) ?? []), row.id]);
    }
  }
  const actions: Record<string, string> = {
    booking_evidence_missing:
      'Originalbeleg verknüpfen und prüfen oder dokumentierten Eigenbeleg durch den Owner prüfen lassen.',
    bank_allocation_incomplete:
      'Bankbewegung vollständig und betrags-/währungsgleich den tatsächlichen Buchungssätzen zuordnen.',
    bank_journal_unposted:
      'Zugeordnete Buchungssätze mit gültigen Originalnachweisen tatsächlich festschreiben; der Bankumsatz selbst ist kein Journalentwurf.',
    unposted_sources:
      'Offene oder historisch nicht verifiziert festgeschriebene Buchungssätze anhand der Originale klären.',
    capture_policy_missing_at_capture:
      'Nachträglich erfasste interne Richtlinie; sie belegt keine damalige Vorgabe.',
    capture_history_gap:
      'Historischer Erfassungszeitpunkt ist nicht nachgewiesen; keine Zeitangabe ergänzen oder zurückdatieren.',
    capture_late:
      'Erfassung nach dem ausgewiesenen Kontrolltermin; Geschäftsdatum und Originalnachweis unverändert behalten.',
    posting_late:
      'Verspätete Festschreibung dokumentiert prüfen; Originaldaten behalten.',
    draft_overdue:
      'Überfälligen Entwurf prüfen und tatsächlich festschreiben oder begründet im bestehenden Workflow entfernen.',
  };
  return {
    as_of: asOf,
    policy,
    items,
    total: items.length,
    blocking_issues: [...blockers].map(([code, ids]) => ({
      code,
      action: actions[code],
      ids,
    })),
    warning_issues: [...warnings].map(([code, ids]) => ({
      code,
      action: actions[code],
      ids,
    })),
    info_issues: [...infos].map(([code, ids]) => ({
      code,
      action: actions[code],
      ids,
    })),
  };
}
