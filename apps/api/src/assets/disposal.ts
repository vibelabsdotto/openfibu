import { ConflictException, NotFoundException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { readDocumentOriginal } from '../documents/document-storage';
import type { DbExecutor } from '../common/audit';
import { tenantId } from '../common/tenant';
import { assertWorkflowRecordActive } from '../common/workflow-removal';
import { toEur } from '../money';

export interface DisposeAssetInput {
  disposed_at?: unknown;
  kind?: unknown;
  reason?: unknown;
  document_id?: unknown;
  residual_coa_id?: unknown;
  sale_invoice_id?: unknown;
  sale_revenue_booking_id?: unknown;
  // Legacy callers get a dated-proof requirement, never an invented date.
  disposal_year?: unknown;
  note?: unknown;
}
export interface DisposalDto {
  id: string;
  posted: boolean;
  pending: boolean;
  journal_draft_version: string | null;
  journal_group_id: string | null;
  asset_id: string;
  disposed_at: string;
  kind: 'scrapping' | 'invoiced-sale';
  reason: string;
  document_id: string;
  document_sha256: string;
  document_bytes: number;
  residual_coa_id: string;
  sale_invoice_id: string | null;
  sale_revenue_booking_id: string | null;
  book_value_start: number;
  depreciation_amount: number;
  depreciation_amount_eur: string;
  residual_book_value: number;
  residual_book_value_eur: string;
  book_value_after: 0 | null;
  planned_book_value_after: 0;
  depreciation_booking_id: string | null;
  residual_booking_id: string | null;
  snapshot: Record<string, unknown>;
  created_by: string;
  created_at: string;
}
export function mapDisposal(row: Record<string, unknown>): DisposalDto {
  return {
    id: row.id as string,
    posted: row.posted === true,
    pending: row.pending === true,
    journal_draft_version: row.journal_draft_version as string | null,
    journal_group_id: row.journal_group_id as string | null,
    asset_id: row.asset_id as string,
    disposed_at: row.disposed_at as string,
    kind: row.kind as DisposalDto['kind'],
    reason: row.reason as string,
    document_id: row.document_id as string,
    document_sha256: row.document_sha256 as string,
    document_bytes: Number(row.document_bytes),
    residual_coa_id: row.residual_coa_id as string,
    sale_invoice_id: row.sale_invoice_id as string | null,
    sale_revenue_booking_id: row.sale_revenue_booking_id as string | null,
    book_value_start: Number(row.book_value_start),
    depreciation_amount: Number(row.depreciation_amount),
    depreciation_amount_eur: toEur(Number(row.depreciation_amount)),
    residual_book_value: Number(row.residual_book_value),
    residual_book_value_eur: toEur(Number(row.residual_book_value)),
    book_value_after: row.posted === true ? 0 : null,
    planned_book_value_after: 0,
    depreciation_booking_id: row.depreciation_booking_id as string | null,
    residual_booking_id: row.residual_booking_id as string | null,
    snapshot: row.snapshot as Record<string, unknown>,
    created_by: row.created_by as string,
    created_at: new Date(row.created_at as string | Date).toISOString(),
  };
}
export async function readDisposal(
  exec: DbExecutor,
  assetId: string,
): Promise<DisposalDto | null> {
  const result = await exec.execute(
    sql`select d.*,d.disposed_at::text as disposed_at,
      ((d.depreciation_booking_id is null or p.status in ('posted','reversed'))
        and (d.residual_booking_id is null or r.status in ('posted','reversed'))) as posted,
      exists(select 1 from bookings b where b.tenant_id=d.tenant_id
        and b.id in (d.depreciation_booking_id,d.residual_booking_id) and b.status='draft'
        and b.journal_draft_version='period-lock-v1' and b.journal_group_id is not null
        and b.posted_at is null) as pending,
      coalesce(p.journal_draft_version,r.journal_draft_version) as journal_draft_version,
      coalesce(p.journal_group_id,r.journal_group_id) as journal_group_id
      from asset_disposals d
      left join bookings p on p.tenant_id=d.tenant_id and p.id=d.depreciation_booking_id
      left join bookings r on r.tenant_id=d.tenant_id and r.id=d.residual_booking_id
      where d.tenant_id=${tenantId()} and d.asset_id=${assetId}`,
  );
  return result.rows.length
    ? mapDisposal(result.rows[0] as Record<string, unknown>)
    : null;
}

/** Verify actual archived bytes, not a filename or user-provided digest. The
 * row lock lasts through journal/evidence commit. An OS administrator can
 * still alter files later; storage retention/backup remains an operator duty. */
export async function disposalEvidence(
  exec: DbExecutor,
  documentId: string,
): Promise<{ hash: string; bytes: number }> {
  await assertWorkflowRecordActive(exec, 'document', documentId);
  const result = await exec.execute(
    sql`select path,bytes,content_sha256 from documents where tenant_id=${tenantId()} and id=${documentId} for share`,
  );
  const doc = result.rows[0] as
    | {
        path: string;
        bytes: number;
        content_sha256: string;
      }
    | undefined;
  if (!doc) throw new NotFoundException({ error: 'not_found' });
  const invalid = () =>
    new ConflictException({ error: 'asset_disposal_evidence_invalid' });
  if (
    !doc.path ||
    !/^[a-f0-9]{64}$/.test(doc.content_sha256 ?? '') ||
    Number(doc.bytes) < 1 ||
    Number(doc.bytes) > 26214400
  )
    throw invalid();
  const content = await readDocumentOriginal(
    doc.path,
    tenantId(),
    26214400,
  ).catch(() => {
    throw invalid();
  });
  const digest = createHash('sha256').update(content).digest('hex');
  if (content.length !== Number(doc.bytes) || digest !== doc.content_sha256)
    throw invalid();
  return { hash: digest, bytes: content.length };
}
