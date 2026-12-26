import { HttpException } from '@nestjs/common';

// Exact codes only. Prefix/regex matching would allow credentials disguised as
// an error code into logs. Never read messages, stacks, SQL, bodies or bank text.
const codes = new Set([
  'fints_invalid_input',
  'fints_invalid_state',
  'fints_busy',
  'fints_closed',
  'fints_expired',
  'fints_bank_rejected',
  'fints_protocol_error',
  'fints_parse_error',
  'fints_unsupported_challenge',
  'fints_tan_media_unavailable',
  'fints_poll_too_early',
  'fints_poll_limit',
  'fints_limit_exceeded',
  'fints_account_unavailable',
  'fints_dependency_error',
  'fints_invalid_endpoint',
  'fints_endpoint_forbidden',
  'fints_dns_failed',
  'fints_transport_failed',
  'fints_redirect_rejected',
  'fints_http_error',
  'fints_request_too_large',
  'fints_response_too_large',
  'fints_timeout',
  'fints_aborted',
  'fints_transport_closed',
  'fints_single_process_required',
  'fints_credentials_key_missing',
  'fints_credentials_key_changed',
  'fints_credentials_unreadable',
  'vivid_key_invalid',
  'vivid_address_not_allowed',
  'vivid_scope_missing',
  'vivid_plan_missing',
  'vivid_access_denied',
  'vivid_rate_limited',
  'vivid_unreachable',
  'vivid_response_invalid',
  'vivid_account_missing',
  'credentials_missing',
  'no_bank_connection',
  'fints_product_id_missing',
  'fints_product_version_missing',
  'account_mapping_changed',
  'account_not_discovered',
  'account_not_supported',
  'account_selection_required',
  'approval_poll_limit',
  'approval_poll_too_early',
  'bank_account_already_linked',
  'bank_account_identity_mismatch',
  'bank_account_identity_missing',
  'bank_balance_incomplete',
  'bank_balance_invalid',
  'bank_challenge_invalid',
  'bank_endpoint_confirmation_required',
  'bank_import_discard_unconfirmed',
  'bank_import_removal_blocked',
  'bank_import_removal_unconfirmed',
  'bank_result_incomplete',
  'bank_result_invalid',
  'bank_source_entry_repeated',
  'bank_source_mismatch',
  'bank_source_validator_unavailable',
  'bank_source_invalid',
  'bank_source_storage_failed',
  'bank_transaction_removed',
  'bank_transaction_restore_unconfirmed',
  'banking_capacity_reached',
  'cash_not_supported',
  'commit_conflict',
  'invalid_bank',
  'connection_busy',
  'connection_disconnected',
  'connection_not_connected',
  'connection_reauthentication_required',
  'existing_bank_account_required',
  'import_discarded',
  'import_not_committed',
  'import_not_preview',
  'invalid_action',
  'invalid_bank_endpoint',
  'invalid_bank_id',
  'invalid_continuation',
  'invalid_date',
  'invalid_date_range',
  'invalid_field',
  'invalid_fields',
  'invalid_id',
  'invalid_operation_state',
  'invalid_pagination',
  'invalid_review_selection',
  'invalid_selection',
  'invalid_skr_account',
  'invalid_tan_media',
  'invalid_tan_method',
  'invalid_version',
  'not_found',
  'no_imported_transactions',
  'operation_active',
  'operation_busy',
  'operation_cancelled',
  'operation_expired',
  'operation_inactive',
  'owner_only',
  'preview_stale',
  'session_expired',
  'session_required',
  'tan_required',
  'transaction_not_importable',
  'transaction_not_in_preview',
  'transaction_review_required',
  'unauthorized',
  'forbidden',
  '23505',
  '23503',
  '23514',
  '40001',
  '40P01',
]);

function ownValue(value: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor && 'value' in descriptor ? descriptor.value : undefined;
}
function known(value: unknown): value is string {
  return typeof value === 'string' && codes.has(value);
}

/** Bounded projection, including wrapped Drizzle causes; never serialize errors. */
export function bankingErrorCode(error: unknown): string {
  try {
    const seen = new Set<object>();
    let current = error;
    for (let depth = 0; depth < 5; depth++) {
      if (!current || typeof current !== 'object' || seen.has(current)) break;
      seen.add(current);
      if (current instanceof HttpException) {
        const response: unknown =
          HttpException.prototype.getResponse.call(current);
        const code =
          response && typeof response === 'object'
            ? ownValue(response, 'error')
            : response;
        if (known(code)) return code;
      }
      const code = ownValue(current, 'code');
      if (known(code)) return code;
      current = ownValue(current, 'cause');
    }
  } catch {
    // Accessor/proxy errors must not change the operation or expose their text.
  }
  return 'unclassified_error';
}
