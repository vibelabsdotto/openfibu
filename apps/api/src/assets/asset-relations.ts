import { sql } from 'drizzle-orm';
import type { DbExecutor } from '../common/audit';
import { tenantId } from '../common/tenant';
import { journalRows } from '../bookings/journal-read';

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
): Promise<Map<string, AccountRef & { framework: string }>> {
  const result =
    await exec.execute(sql`select id,number,name,framework from chart_of_accounts
    where tenant_id=${tenantId()}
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

/** No VAT, opening balance or imported-sign inference. */
export function acquisitionMatches(
  entry: Record<string, unknown> | undefined,
  fixed: string,
  cost: number,
  acquiredAt: string,
): boolean {
  return (
    !!entry &&
    entry.type === 'entry' &&
    entry.status === 'posted' &&
    entry.currency === 'EUR' &&
    entry.coa_id === fixed &&
    !!entry.counter_coa_id &&
    entry.counter_coa_id !== fixed &&
    Number.isSafeInteger(cost) &&
    cost > 0 &&
    Number(entry.amount) === cost &&
    Number(entry.tax_amount) === 0 &&
    entry.booking_date === acquiredAt &&
    !entry.reversal_of &&
    !entry.reversed_by &&
    !['import', 'asset-depreciation'].includes(String(entry.posting_kind))
  );
}
