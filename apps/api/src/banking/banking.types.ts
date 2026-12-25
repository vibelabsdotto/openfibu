import type {
  FintsAccount,
  FintsContinueInput,
  FintsSession,
  FintsSessionOptions,
} from './fints/types';

/** `agent`: an owner API token may run this step (fetch and import only). */
export type BankingAccess = 'session' | 'agent';
/** Matches the adapter's systemId contract. Never retain nested FinTS config. */
export function bankingInformation(
  value: unknown,
): { systemId: string } | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const systemId = (value as Record<string, unknown>).systemId;
  if (
    typeof systemId === 'string' &&
    systemId.length >= 1 &&
    systemId.length <= 35 &&
    !/[^A-Za-z0-9 ._-]/.test(systemId)
  )
    return { systemId };
}
export interface BankingAdapter {
  create(options: FintsSessionOptions): Promise<FintsSession>;
  validateEndpoint(url: string): Promise<string>;
}
export interface ConnectionInput {
  name: string;
  bank_id: string;
  bank_url: string;
}
export interface SyncInput {
  /** Omitted: every account continues where its last fetch ended. */
  from?: string;
  to?: string;
  account_ids?: string[];
  /** Only look: nothing is taken over. */
  preview?: boolean;
}
export interface MappingInput {
  operation_id: string;
  accounts: {
    account_key: string;
    bank_account_id?: string;
    name?: string;
    skr_account?: string;
  }[];
}
export interface CommitInput {
  version: number;
  transaction_ids: string[];
  reviewed_ids?: string[];
}
export interface BankingRecoveryAction {
  action: 'restore_bank_transaction';
  method: 'POST';
  path: string;
  booking_id: string;
}
/** Public state only. Immutable bank_transactions retain their raw status. */
export type ImportItemStatus = TransactionRow['status'] | 'removed';
export type ContinueInput = FintsContinueInput;
export type OperationState =
  | 'running'
  | 'select_tan_method'
  | 'select_tan_media'
  | 'tan_required'
  | 'approval_pending'
  | 'accounts_available'
  | 'preview_ready'
  | 'completed'
  | 'failed'
  | 'expired'
  | 'cancelled';
export interface Operation {
  id: string;
  connection_id: string;
  action: 'connect' | 'sync';
  state: OperationState;
  expires_at: string;
  tan_methods?: { id: number; name: string; decoupled: boolean }[];
  tan_media?: string[];
  challenge?: { text: string; decoupled: boolean; retry_after_ms: number };
  accounts?: FintsAccount[];
  import_id?: string;
  transaction_count?: number;
  error?: { code: string; message: string };
}
export interface ConnectionRow {
  id: string;
  name: string;
  bank_id: string;
  bank_url: string;
  user_id: string | null;
  banking_info: unknown;
  status: 'draft' | 'connected' | 'disconnected' | 'error';
  selected_tan_method_id: number | null;
  selected_tan_media_name: string | null;
  last_sync_at: Date | null;
}
export interface LinkRow extends FintsAccount {
  id: string;
  connection_id: string;
  bank_account_id: string;
  account_identity: string;
  active: boolean;
  last_sync_at: Date | null;
  balance_eur: string | null;
  balance_as_of: Date | null;
}
export interface RunRow {
  id: string;
  connection_id: string;
  connection_name: string;
  bank_id: string;
  status: 'preview' | 'committed' | 'failed' | 'discarded';
  version: number;
  from_date: Date | string;
  to_date: Date | string;
  created_at: Date;
  commit_hash: string | null;
}
export interface TransactionRow {
  id: string;
  bank_account_id: string;
  account_name: string;
  account_identity: string;
  identity_key: string;
  fingerprint: string;
  bank_reference: string | null;
  booking_date: Date | string;
  value_date: Date | string | null;
  amount: string | number;
  amount_decimal: string;
  currency: string;
  counterparty_name: string;
  counterparty_iban: string;
  purpose: string;
  status: 'new' | 'duplicate' | 'review' | 'unsupported' | 'imported';
  review_reason: string | null;
  booking_id: string | null;
  source_id: string;
  source_key: string;
  document_id: string;
  sha256: string;
}
/** One bank account with everything the collective fetch needs to know. */
export interface SyncAccountRow {
  id: string;
  name: string;
  iban: string;
  skr_account: string;
  link_id: string | null;
  connection_id: string | null;
  connection_name: string | null;
  bank_id: string | null;
  online: boolean;
  stored: boolean;
  last_sync_at: Date | null;
  balance_eur: string | null;
  balance_as_of: Date | null;
  /** Last fetch of any connection this account ever had. */
  covered_at: Date | null;
  last_booking_date: Date | string | null;
  /** Days with movements that were fetched but never taken over. */
  open_days: string[];
  review_count: number;
  review_import_id: string | null;
}
