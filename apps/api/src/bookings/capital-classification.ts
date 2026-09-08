import { ConflictException, NotFoundException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import type { DbExecutor } from '../common/audit';
import { readDocumentOriginal } from '../documents/document-storage';

export interface CapitalClassification {
  id: string;
  tenant_id: string;
  booking_id: string;
  document_id: string;
  evidence_id: string;
  previous_category: 'exempt-review';
  effective_category: 'non-taxable-capital';
  source_snapshot: Record<string, unknown>;
  source_hash: string;
  reason: string;
  created_by: string;
  created_at: string;
}
export interface CapitalClassificationInput {
  reason: string;
  document_id: string;
  expected_fingerprint: string;
}
interface Original {
  path: string;
  document_sha256: string;
  document_bytes: number;
}
export async function capitalOriginalValid(
  original: Original,
  tenant: string,
): Promise<boolean> {
  if (
    !original.path ||
    !Number.isInteger(original.document_bytes) ||
    original.document_bytes < 1 ||
    original.document_bytes > 26214400
  )
    return false;
  const bytes = await readDocumentOriginal(
    original.path,
    tenant,
    26214400,
  ).catch(() => null);
  return (
    !!bytes &&
    bytes.length === original.document_bytes &&
    createHash('sha256').update(bytes).digest('hex') ===
      original.document_sha256
  );
}
export async function capitalClassificationGet(
  tx: DbExecutor,
  id: string,
  tenant: string,
) {
  const result =
    await tx.execute(sql`select to_jsonb(c) as decision from bookings b
    left join booking_capital_classifications c on c.tenant_id=b.tenant_id and c.booking_id=b.id
    where b.tenant_id=${tenant} and b.id=${id}`);
  if (!result.rows.length) throw new NotFoundException({ error: 'not_found' });
  return (result.rows[0] as { decision: CapitalClassification | null })
    .decision;
}
async function source(
  tx: DbExecutor,
  id: string,
  tenant: string,
  document?: string,
) {
  await tx.execute(sql`select journal_lock_tenant(${tenant}::uuid)`);
  const result =
    await tx.execute(sql`select capital_classification_eligible(b) eligible,
    exists(select 1 from booking_capital_classifications c where c.tenant_id=b.tenant_id and c.booking_id=b.id) as classified,
    exists(select 1 from accounting_periods p where p.tenant_id=b.tenant_id and p.locked and p.period in (to_char(b.booking_date,'YYYY-MM'),to_char(coalesce(b.tax_date,b.booking_date),'YYYY-MM'))) locked
    from bookings b where b.tenant_id=${tenant} and b.id=${id} for update`);
  const booking = result.rows[0] as
    { eligible: boolean; classified: boolean; locked: boolean } | undefined;
  if (!booking) throw new NotFoundException({ error: 'not_found' });
  if (booking.classified)
    throw new ConflictException({ error: 'capital_classification_exists' });
  if (!booking.eligible)
    throw new ConflictException({ error: 'capital_classification_ineligible' });
  if (booking.locked) throw new ConflictException({ error: 'period_locked' });
  if (document) {
    const owned = await tx.execute(
      sql`select id from documents where tenant_id=${tenant} and id=${document} for share`,
    );
    if (!owned.rows.length) throw new NotFoundException({ error: 'not_found' });
  }
  const evidence =
    await tx.execute(sql`select e.id as evidence_id,e.document_id,e.document_sha256,e.document_bytes,d.path,
    capital_classification_snapshot(b,e) as snapshot,
    encode(sha256(convert_to(capital_classification_snapshot(b,e)::text,'UTF8')),'hex') as fingerprint
    from bookings b join booking_evidence e on e.tenant_id=b.tenant_id and e.booking_id=b.id
    join documents d on d.tenant_id=e.tenant_id and d.id=e.document_id
    where b.tenant_id=${tenant} and b.id=${id} and e.kind='original'
      and e.booking_snapshot=booking_evidence_snapshot(b) and booking_evidence_valid(e)
      ${document ? sql`and e.document_id=${document}` : sql``}
    order by e.reviewed_at,e.id limit 1 for share of d`);
  const original = evidence.rows[0] as
    | (Original & {
        evidence_id: string;
        document_id: string;
        snapshot: Record<string, unknown>;
        fingerprint: string;
      })
    | undefined;
  if (!original || !(await capitalOriginalValid(original, tenant)))
    throw new ConflictException({
      error: 'capital_classification_evidence_invalid',
    });
  return original;
}
export async function capitalClassificationPreview(
  tx: DbExecutor,
  id: string,
  tenant: string,
) {
  const original = await source(tx, id, tenant);
  return {
    booking_id: id,
    document_id: original.document_id,
    previous_category: 'exempt-review',
    effective_category: 'non-taxable-capital',
    expected_fingerprint: original.fingerprint,
  };
}
export async function capitalClassificationCreate(
  tx: DbExecutor,
  id: string,
  tenant: string,
  input: CapitalClassificationInput,
  actor: string,
) {
  const original = await source(tx, id, tenant, input.document_id);
  if (input.expected_fingerprint !== original.fingerprint)
    throw new ConflictException({ error: 'capital_classification_stale' });
  const inserted =
    await tx.execute(sql`insert into booking_capital_classifications
    (id,tenant_id,booking_id,document_id,evidence_id,previous_category,effective_category,source_snapshot,source_hash,reason,created_by)
    select ${randomUUID()},${tenant},${id},${input.document_id},${original.evidence_id},'exempt-review','non-taxable-capital',capital_classification_snapshot(b,e),${original.fingerprint},${input.reason},${actor}
    from bookings b join booking_evidence e on e.tenant_id=b.tenant_id and e.booking_id=b.id
    where b.tenant_id=${tenant} and b.id=${id} and e.id=${original.evidence_id}
    returning to_jsonb(booking_capital_classifications) as decision`);
  return (inserted.rows[0] as { decision: CapitalClassification }).decision;
}

export interface CapitalDisplaySource extends Original {
  id: string;
  valid: boolean;
}
export const capitalDisplayProjection = sql`(select jsonb_build_object('id',c.id,'valid',capital_classification_valid(c),'path',d.path,'document_sha256',e.document_sha256,'document_bytes',e.document_bytes)
  from booking_capital_classifications c join booking_evidence e on e.tenant_id=c.tenant_id and e.id=c.evidence_id join documents d on d.tenant_id=c.tenant_id and d.id=c.document_id
  where c.tenant_id=bookings.tenant_id and c.booking_id=bookings.id) as capital_display`;
export async function validateCapitalDisplay(
  rows: Array<{ capital_display?: CapitalDisplaySource | null }>,
  tenant: string,
) {
  for (const row of rows)
    if (
      row.capital_display?.valid &&
      !(await capitalOriginalValid(row.capital_display, tenant))
    )
      row.capital_display.valid = false;
}
