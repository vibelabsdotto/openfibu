import { ConflictException } from '@nestjs/common';

/** Banking is opt-in by column, so future client/config fields cannot leak. */
export const BANK_EXPORT_COLUMNS: Readonly<Record<string, readonly string[]>> =
  {
    bank_connections: [
      'id',
      'tenant_id',
      'name',
      'bank_id',
      'bank_url',
      'status',
      'last_sync_at',
      'created_at',
      'updated_at',
    ],
    bank_account_links: [
      'id',
      'tenant_id',
      'connection_id',
      'bank_account_id',
      'account_key',
      'account_identity',
      'account_number',
      'sub_account',
      'iban',
      'bic',
      'name',
      'holder',
      'currency',
      'can_sync',
      'can_balance',
      'active',
      'last_sync_at',
      'balance_eur',
      'balance_as_of',
      'created_at',
      'updated_at',
    ],
    bank_sync_runs: [
      'id',
      'tenant_id',
      'connection_id',
      'status',
      'version',
      'from_date',
      'to_date',
      'commit_hash',
      'created_at',
      'committed_at',
    ],
    bank_sources: [
      'id',
      'tenant_id',
      'run_id',
      'document_id',
      'source_key',
      'account_link_id',
      'sha256',
      'format',
    ],
    bank_transactions: [
      'id',
      'tenant_id',
      'run_id',
      'account_link_id',
      'bank_account_id',
      'account_identity',
      'source_id',
      'source_entry_key',
      'identity_key',
      'fingerprint',
      'bank_reference',
      'booking_date',
      'value_date',
      'amount',
      'amount_decimal',
      'currency',
      'counterparty_name',
      'counterparty_iban',
      'purpose',
      'booked',
      'status',
      'review_reason',
      'booking_id',
      'created_at',
    ],
  };
export const BANK_RESTORE_DEPENDENCIES: Readonly<
  Record<string, readonly string[]>
> = {
  bank_connections: ['tenants'],
  bank_account_links: ['bank_connections', 'bank_accounts'],
  bank_sync_runs: ['bank_connections', 'bank_account_links'],
  bank_sources: ['bank_sync_runs', 'documents', 'bank_account_links'],
  bank_transactions: [
    'bank_sources',
    'bank_sync_runs',
    'bank_account_links',
    'bank_accounts',
    'bookings',
  ],
};
export const BANK_ACCESS_COLUMNS = [
  'user_id',
  'banking_info',
  'selected_tan_method_id',
  'selected_tan_media_name',
] as const;

export function isExportColumn(table: string, column: string): boolean {
  return (
    !BANK_EXPORT_COLUMNS[table] || BANK_EXPORT_COLUMNS[table].includes(column)
  );
}

/** Restore access is always disabled, without mutating source rows or dedupe history. */
export function bankRestoreRow(
  table: string,
  row: Record<string, unknown>,
): Record<string, unknown> {
  const projected = BANK_EXPORT_COLUMNS[table]
    ? Object.fromEntries(
        BANK_EXPORT_COLUMNS[table].map((column) => [column, row[column]]),
      )
    : row;
  if (table === 'bank_connections')
    return {
      ...projected,
      status: 'disconnected',
      ...Object.fromEntries(
        BANK_ACCESS_COLUMNS.map((column) => [column, null]),
      ),
    };
  if (table === 'bank_account_links') return { ...projected, active: false };
  return projected;
}

const sensitive =
  /^(?:.*(?:pin|tan|userid)|username|bankinginfo(?:rmation)?|selectedtan.*|tan(?:media.*|method.*)|.*challenge.*|.*config.*|.*client.*|.*login.*|.*password.*|.*secret.*|.*token.*)$/i;
function safeBankSnapshot(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(safeBankSnapshot);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !sensitive.test(key.replace(/[_-]/g, '')))
        .map(([key, child]) => [key, safeBankSnapshot(child)]),
    );
  return value;
}

/** Preserve audit IDs/events but never retain access data in banking snapshots. */
export function projectBankAudit(
  row: Record<string, unknown>,
): Record<string, unknown> {
  if (
    !/^(?:bank_|banking(?:\.|$))/.test(String(row.entity)) &&
    !/(?:^|\.)(?:bank_|banking\.)/.test(String(row.action))
  )
    return row;
  const out = { ...row };
  for (const key of ['before', 'after']) {
    const value = row[key];
    if (typeof value === 'string') {
      try {
        out[key] = JSON.stringify(safeBankSnapshot(JSON.parse(value)));
      } catch {
        throw new ConflictException({ error: 'bank_audit_export_invalid' });
      }
    } else out[key] = safeBankSnapshot(value);
  }
  return out;
}
