import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { currentTenant } from './tenant';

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
  quarantined: boolean;
  extracted_json?: { scan?: { status?: string } };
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
    { tax_amount: number | string; tax_rate: number | string } | undefined;
  if (!booking) throw new NotFoundException({ error: 'not_found' });
  if (input.kind === 'internal_exception') {
    const inputTax =
      await tx.execute(sql`select 1 from chart_of_accounts a join bookings b on b.tenant_id=a.tenant_id and a.id in (b.coa_id,b.counter_coa_id)
      where b.id=${bookingId} and b.tenant_id=${tenant} and ((a.framework='04' and a.number ~ '^140[0-9]$') or (a.framework='03' and a.number ~ '^157[0-9]$')) limit 1`);
    if (
      Number(booking.tax_amount) !== 0 ||
      Number(booking.tax_rate) !== 0 ||
      inputTax.rows.length
    )
      throw new ConflictException({
        error: 'booking_internal_evidence_no_vat',
      });
  }
  const result = await tx.execute(
    sql`select * from documents where tenant_id=${tenant} and id=${input.document_id} for share`,
  );
  const doc = result.rows[0] as DocumentRow | undefined;
  if (!doc) throw new NotFoundException({ error: 'not_found' });
  if (doc.quarantined || doc.extracted_json?.scan?.status !== 'clean')
    throw new ConflictException({ error: 'document_quarantined' });
  if (!doc.path || !doc.content_sha256 || Number(doc.bytes) < 1)
    throw new ConflictException({ error: 'document_original_missing' });
  const invalid = () =>
    new ConflictException({ error: 'document_integrity_failed' });
  const limit = 26214400;
  if (!Number.isInteger(Number(doc.bytes)) || Number(doc.bytes) > limit)
    throw invalid();
  const file = await open(
    doc.path,
    constants.O_RDONLY | constants.O_NOFOLLOW,
  ).catch(() => {
    throw new ConflictException({ error: 'document_original_missing' });
  });
  let bytes: Buffer;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size !== Number(doc.bytes)) throw invalid();
    const hash = createHash('sha256');
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const chunk of file.createReadStream({
      autoClose: false,
      highWaterMark: 65536,
    })) {
      const part = chunk as Buffer;
      length += part.length;
      if (length > limit || length > Number(doc.bytes)) throw invalid();
      hash.update(part);
      chunks.push(part);
    }
    if (
      length !== Number(doc.bytes) ||
      hash.digest('hex') !== doc.content_sha256
    )
      throw invalid();
    bytes = Buffer.concat(chunks, length);
  } catch {
    throw invalid();
  } finally {
    await file.close();
  }
  await tx.execute(
    sql`insert into booking_documents(tenant_id,booking_id,document_id) values(${tenant},${bookingId},${doc.id}) on conflict do nothing`,
  );
  const inserted =
    await tx.execute(sql`insert into booking_evidence(id,tenant_id,booking_id,kind,document_id,document_sha256,document_bytes,content_base64,booking_snapshot,reason,no_input_vat,reviewed_by)
    values(${randomUUID()},${tenant},${bookingId},${input.kind},${doc.id},${doc.content_sha256},${bytes.length},${bytes.toString('base64')},'{}'::jsonb,${input.reason ?? ''},${input.no_input_vat ?? false},${actor}) returning *`);
  const row = inserted.rows[0] as Record<string, unknown>;
  // Bytes stay in storage/export; HTTP returns the review identity and provenance.
  const { content_base64: _bytes, ...metadata } = row;
  void _bytes;
  return metadata;
}

export async function assertBookingEvidence(
  tx: BookingEvidenceDb,
  bookingId: string,
  tenant: string,
  actor = currentTenant().email,
): Promise<void> {
  await tx.execute(sql`select journal_lock_tenant(${tenant}::uuid)`);
  const state = await tx.execute(
    sql`select booking_evidence_status(b) as status from bookings b where tenant_id=${tenant} and id=${bookingId}`,
  );
  if (!state.rows[0]) throw new NotFoundException({ error: 'not_found' });
  if ((state.rows[0] as { status: string }).status !== 'missing') return;
  const linked =
    await tx.execute(sql`select d.id from booking_documents l join documents d on d.tenant_id=l.tenant_id and d.id=l.document_id
    where l.tenant_id=${tenant} and l.booking_id=${bookingId} and not exists(select 1 from booking_evidence e where e.tenant_id=l.tenant_id and e.booking_id=l.booking_id and e.document_id=l.document_id and e.kind='internal_exception') order by d.id`);
  for (const row of linked.rows as Array<{ id: string }>) {
    try {
      await addBookingEvidence(
        tx,
        bookingId,
        tenant,
        { kind: 'original', document_id: row.id },
        actor,
      );
      return;
    } catch (error) {
      if (!(error instanceof ConflictException)) throw error;
    }
  }
  throw new ConflictException({ error: 'booking_evidence_required' });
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

export interface BookingControlItem {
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
}
interface ControlRow {
  id: string;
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
): Promise<BookingControls> {
  const policy = await bookingCapturePolicy(tx, tenant);
  const asOfResult = await tx.execute(sql`select clock_timestamp() as as_of`);
  const asOf = iso((asOfResult.rows[0] as { as_of: Date | string }).as_of);
  const result =
    await tx.execute(sql`select b.*,posting.occurred_at as posted_at,booking_evidence_status(b) as evidence_status,cap.occurred_at as captured_at,cap.source_date,
    (select max(e.reviewed_at) from booking_evidence e where e.tenant_id=b.tenant_id and e.booking_id=b.id and e.kind='capture_review' and e.booking_snapshot=booking_evidence_snapshot(b) and booking_evidence_valid(e)) as review_at,
    (select to_jsonb(p) from booking_capture_policies p where p.tenant_id=b.tenant_id and p.created_at<=cap.occurred_at order by p.created_at desc,p.id desc limit 1) as policy,
    (select to_jsonb(p) from booking_capture_policies p where p.tenant_id=b.tenant_id order by p.created_at,p.id limit 1) as retrospective_policy
    from bookings b left join lateral(select a.occurred_at,a.after->>'booking_date' as source_date from audit_events a where a.tenant_id=b.tenant_id and a.entity_id=b.id and a.action='booking.db.insert' order by a.occurred_at,a.id limit 1) cap on true
    left join lateral(select a.occurred_at from audit_events a where a.tenant_id=b.tenant_id and a.entity_id=b.id and
      ((a.action='booking.db.insert' and a.after->>'status'='posted') or (a.action='booking.db.update' and a.before->>'status'='draft' and a.after->>'status'='posted'))
      order by a.occurred_at,a.id limit 1) posting on true
    where b.tenant_id=${tenant} order by b.booking_date,b.id`);
  const items: BookingControlItem[] = [];
  const blockers = new Map<string, string[]>();
  for (const row of result.rows as ControlRow[]) {
    const p = row.policy ?? row.retrospective_policy;
    const businessDate = row.source_date ?? day(row.booking_date);
    const captured = row.captured_at ? iso(row.captured_at) : null;
    const posted = row.posted_at ? iso(row.posted_at) : null;
    const generated = row.evidence_status === 'generated_source';
    const cash =
      !!p &&
      (p.cash_coa_ids.includes(row.coa_id ?? '') ||
        p.cash_coa_ids.includes(row.counter_coa_id ?? ''));
    const captureDue = p
      ? plusDays(businessDate, cash ? 0 : p.general_capture_days)
      : null;
    const postDue =
      p && captured
        ? plusDays(localDay(captured, p.timezone), p.draft_post_days)
        : null;
    const issues: string[] = [];
    if (row.evidence_status === 'missing')
      issues.push('booking_evidence_missing');
    if (!generated) {
      if (!p) issues.push('capture_policy_missing');
      else if (!row.policy) issues.push('capture_policy_missing_at_capture');
      if (!captured) issues.push('capture_history_gap');
      if (
        p &&
        captured &&
        captureDue &&
        localDay(captured, p.timezone) > captureDue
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
      if (
        reviewed &&
        [
          'capture_late',
          'posting_late',
          'capture_history_gap',
          'capture_policy_missing_at_capture',
        ].includes(code)
      )
        continue;
      blockers.set(code, [...(blockers.get(code) ?? []), row.id]);
    }
  }
  const actions: Record<string, string> = {
    booking_evidence_missing:
      'Originalbeleg verknüpfen und prüfen oder dokumentierten Eigenbeleg durch den Owner prüfen lassen.',
    capture_policy_missing:
      'Owner muss eine ausdrückliche Erfassungsrichtlinie dokumentieren.',
    capture_policy_missing_at_capture:
      'Fehlende damalige Richtlinie und nachträgliche Beurteilung dokumentiert prüfen.',
    capture_history_gap:
      'Unbekannten historischen Erfassungszeitpunkt offenlegen und dokumentiert prüfen.',
    capture_late:
      'Verspätung mit unverändertem Geschäftsdatum und Originalbeleg dokumentiert prüfen.',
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
  };
}
