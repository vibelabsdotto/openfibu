/** Internal boundary shared by every bank provider. Never serialize FintsStep or
 * FintsSession wholesale to HTTP. */
export interface FintsAccount {
  account_key: string;
  account_number: string;
  sub_account: string;
  iban: string;
  bic: string;
  name: string;
  holder: string;
  currency: string;
  can_sync: boolean;
  can_balance: boolean;
}

export interface FintsTransaction {
  account_key: string;
  booking_date: string;
  value_date: string | null;
  amount_eur: string;
  currency: string;
  counterparty_name: string;
  counterparty_iban: string;
  purpose: string;
  bank_reference: string;
  end_to_end_id: string;
  source_key: string;
  source_index: number;
  booked: boolean;
  /** Only for banks whose record ID survives corrections of all other fields. */
  fingerprint?: string;
}

export interface FintsSource {
  source_key: string;
  account_key: string;
  format: 'camt' | 'mt940' | 'vivid';
  bytes: Buffer;
}

export interface FintsBalance {
  account_key: string;
  amount_eur: string;
  currency: string;
  as_of: string;
}

export type FintsStepState =
  | 'select_tan_method'
  | 'select_tan_media'
  | 'tan_required'
  | 'approval_pending'
  | 'accounts_available'
  | 'preview_ready';

export interface FintsStep {
  state: FintsStepState;
  tan_methods?: { id: number; name: string; decoupled: boolean }[];
  tan_media?: string[];
  challenge?: { text: string; decoupled: boolean; retry_after_ms: number };
  accounts?: FintsAccount[];
  balances?: FintsBalance[];
  transactions?: FintsTransaction[];
  /** First booking day, when the bank reported late movements before the
   * requested period. */
  from?: string;
  sources?: FintsSource[];
  /** Only persist a validated allowlisted subset; never return in a public DTO. */
  banking_information?: Record<string, unknown>;
  selected_tan_method_id?: number;
  selected_tan_media_name?: string;
}

export interface FintsContinueInput {
  tan_method_id?: number;
  tan_media_name?: string;
  tan?: string;
}

export interface FintsSessionOptions {
  bank_id: string;
  bank_url: string;
  user_id: string;
  pin: string;
  product_id: string;
  product_version: string;
  banking_information?: Record<string, unknown>;
  tan_method_id?: number;
  tan_media_name?: string;
  signal?: AbortSignal;
}

export interface FintsSession {
  connect(): Promise<FintsStep>;
  sync(accounts: FintsAccount[], from: string, to: string): Promise<FintsStep>;
  continue(input: FintsContinueInput): Promise<FintsStep>;
  close(): Promise<void>;
}
