import { sql } from 'drizzle-orm';
import type { DbExecutor } from '../common/audit';
import { tenantId } from '../common/tenant';
import { workflowRecordFilter } from '../common/workflow-removal';
import { journalRows } from '../bookings/journal-read';
import { deductibleTaxAmount, taxCaseIssues } from '../common/tax-cases';
import { readTaxSource } from '../ustva/tax-source';

export interface AccountRef {
  id: string;
  number: string;
  name: string;
}
export interface DocumentRef {
  id: string;
  number: string | null;
  filename: string;
  date: string | null;
}
export interface AssetDocument extends DocumentRef {
  content_sha256: string | null;
  bytes: number | string;
  has_original: boolean;
}
export function documentRef(document: AssetDocument): DocumentRef {
  return {
    id: document.id,
    number: document.number,
    filename: document.filename,
    date: document.date,
  };
}

/** Reuse the journal's complete, tenant-scoped upstream evidence graph. */
export async function acquisitionDocuments(
  exec: DbExecutor,
  bookingIds: string[],
  activeOnly = false,
): Promise<Map<string, AssetDocument[]>> {
  const result = new Map<string, AssetDocument[]>();
  const tid = tenantId();
  for (let offset = 0; offset < bookingIds.length; offset += 100) {
    const entries = await journalRows(
      exec,
      tid,
      bookingIds.slice(offset, offset + 100),
    );
    const ids = [
      ...new Set(
        entries.flatMap((entry) =>
          entry.documents.map((document) => document.id),
        ),
      ),
    ];
    if (!ids.length) continue;
    const rows =
      await exec.execute(sql`select d.id,d.number,d.filename,d.date::text,d.content_sha256,d.bytes,
      (d.path<>'' and d.content_sha256 ~ '^[a-f0-9]{64}$' and d.bytes>0) as has_original
      from documents d where d.tenant_id=${tid}
        ${activeOnly ? sql`and ${workflowRecordFilter('document', sql`d.id`)}` : sql``}
        and d.id in (${sql.join(
          ids.map((id) => sql`${id}::uuid`),
          sql`,`,
        )}) order by d.id`);
    for (const entry of entries) {
      const related = new Set(entry.documents.map((document) => document.id));
      result.set(
        entry.id,
        (rows.rows as AssetDocument[]).filter((document) =>
          related.has(document.id),
        ),
      );
    }
  }
  return result;
}

export async function assetAccounts(
  exec: DbExecutor,
  ids?: string[],
  activeOnly = false,
): Promise<Map<string, AccountRef & { framework: string }>> {
  const result =
    await exec.execute(sql`select id,number,name,framework from chart_of_accounts
    where tenant_id=${tenantId()}
    ${activeOnly ? sql`and ${workflowRecordFilter('skr', sql`chart_of_accounts.id`)}` : sql``}
    ${
      ids
        ? ids.length
          ? sql`and id in (${sql.join(
              ids.map((id) => sql`${id}::uuid`),
              sql`,`,
            )})`
          : sql`and false`
        : sql``
    }
    order by id`);
  return new Map(
    (result.rows as Array<AccountRef & { framework: string }>).map((row) => [
      row.id,
      row,
    ]),
  );
}

export function accountRef(account: AccountRef | undefined): AccountRef | null {
  return account
    ? { id: account.id, number: account.number, name: account.name }
    : null;
}

/** Reviewed SKR04 pairs used by discovery and all existing asset writers. */
export function accountMappingMatches(
  asset: (AccountRef & { framework: string }) | undefined,
  depreciation: (AccountRef & { framework: string }) | undefined,
  method: string,
): boolean {
  return (
    !!asset &&
    !!depreciation &&
    asset.id !== depreciation.id &&
    asset.framework === '04' &&
    depreciation.framework === '04' &&
    (method === 'gwg'
      ? asset.number === '670'
      : ['470', '500'].includes(asset.number)) &&
    depreciation.number === (method === 'gwg' ? '6260' : '6220')
  );
}

/** Basis is the same signed, persisted net plus non-deductible tax used in the
 * actual asset ledger. Unknown entitlement or incomplete components never become zero. */
export function acquisitionCost(
  entry: Record<string, unknown> | undefined,
): number | null {
  if (
    !entry ||
    entry.posting_kind !== 'manual' ||
    entry.tax_source_booking_id != null ||
    ![
      'domestic-purchase',
      'rc-incoming-eu-service',
      'rc-incoming-foreign-service',
    ].includes(String(entry.tax_category)) ||
    entry.tax_components_valid !== true
  )
    return null;
  const source = readTaxSource(entry);
  if (taxCaseIssues(source, 'posting').length) return null;
  const cost =
    source.amount +
    source.tax_amount -
    deductibleTaxAmount(source.tax_amount, source);
  return Number.isSafeInteger(cost) && cost > 0 ? cost : null;
}

/** Only this explicit immutable draft contract may stand in for a posted source. */
export function protectedJournalDraft(entry: Record<string, unknown>): boolean {
  return (
    entry.status === 'draft' &&
    entry.journal_draft_version === 'period-lock-v1' &&
    typeof entry.journal_group_id === 'string' &&
    entry.posted_at == null
  );
}

/** Evidenced posted sources and protected, fully materialized drafts only. */
export function acquisitionMatches(
  entry: Record<string, unknown> | undefined,
  fixed: string,
  cost: number,
  acquiredAt: string,
): boolean {
  return (
    !!entry &&
    entry.type === 'entry' &&
    (entry.status === 'posted' || protectedJournalDraft(entry)) &&
    entry.currency === 'EUR' &&
    entry.coa_id === fixed &&
    !!entry.counter_coa_id &&
    entry.counter_coa_id !== fixed &&
    Number.isSafeInteger(cost) &&
    cost > 0 &&
    acquisitionCost(entry) === cost &&
    entry.booking_date === acquiredAt &&
    !entry.reversal_of &&
    !entry.reversed_by &&
    !['import', 'asset-depreciation'].includes(String(entry.posting_kind))
  );
}
