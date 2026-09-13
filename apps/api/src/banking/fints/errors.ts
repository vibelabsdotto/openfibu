const messages = {
  fints_invalid_input: 'Die Angaben für den Bankabruf sind ungültig.',
  fints_invalid_state: 'Diese Fortsetzung passt nicht zum Bankvorgang.',
  fints_busy: 'Der Bankvorgang wird bereits bearbeitet.',
  fints_closed: 'Der Bankvorgang ist beendet.',
  fints_expired: 'Der Bankvorgang ist abgelaufen.',
  fints_bank_rejected:
    'Die Bank hat den Vorgang abgelehnt. Bitte Zugang und Freigabe bei der Bank prüfen.',
  fints_protocol_error:
    'Die Bankantwort ist unvollständig oder nicht unterstützt.',
  fints_parse_error:
    'Die Umsatzdaten konnten nicht vollständig und eindeutig gelesen werden.',
  fints_unsupported_challenge:
    'Dieses optische oder strukturierte TAN-Verfahren wird nicht unterstützt.',
  fints_tan_media_unavailable:
    'Für dieses TAN-Verfahren ist kein auswählbares Freigabegerät verfügbar.',
  fints_poll_too_early: 'Bitte die Wartezeit für die Bankfreigabe beachten.',
  fints_poll_limit: 'Die maximale Zahl der Freigabeprüfungen wurde erreicht.',
  fints_limit_exceeded:
    'Der Bankabruf überschreitet die zulässige Größe oder Seitenzahl.',
  fints_account_unavailable:
    'Das gewählte Konto ist nicht eindeutig verfügbar oder unterstützt keinen EUR-Umsatzabruf.',
  fints_dependency_error:
    'Die Banking-Bibliothek ist nicht verfügbar oder nicht kompatibel.',
} as const;
export type FintsErrorCode = keyof typeof messages;
const diagnosticReasons = [
  'session_work',
  'select_tan_method',
  'select_tan_media',
  'accept_response',
  'discover_accounts',
  'challenge_method_missing',
  'challenge_reference_missing',
  'tan_methods_missing',
  'tan_methods_limit',
  'account_list_invalid',
  'account_identity_invalid',
  'dialog_create',
  'dialog_start',
  'dialog_resume',
  'dialog_response',
  'message_encode',
  'transport_send',
  'message_decode',
  'segment_decode',
  'response_validate',
  'bank_answers_invalid',
  'message_envelope_missing',
  'unsupported_tan_segment',
  'unsupported_camt_segment',
  'unsupported_mt940_segment',
  'unsupported_balance_segment',
  'binary_prefix_invalid',
  'binary_length_limit',
  'binary_length_invalid',
  'binary_payload_truncated',
  'wire_escape_truncated',
  'binary_position_invalid',
  'binary_separator_invalid',
  'binary_trailing_bytes',
  'segment_terminator_missing',
  'segment_header_invalid',
  'encryption_envelope_invalid',
  'encryption_fields_invalid',
  'encryption_header_missing',
  'mt940_fields_invalid',
  'mt940_segment_invalid',
  'response_base64_invalid',
  'response_base64_noncanonical',
  'message_length_mismatch',
  'header_number_mismatch',
  'trailer_number_mismatch',
  'dialog_id_mismatch',
  'dialog_open_without_challenge',
  'dialog_result_missing',
  'dialog_ended_with_challenge',
] as const;
export type FintsDiagnosticReason = (typeof diagnosticReasons)[number];
type Diagnostic = {
  adapter_reason: FintsDiagnosticReason;
  adapter_origin: 'adapter_guard' | 'transport_error' | 'unexpected_exception';
  bank_return_codes?: number[];
  bank_return_codes_truncated?: true;
  request_segments?: string[];
};
const reasons: ReadonlySet<string> = new Set(diagnosticReasons);
const diagnosticRequestSegments: ReadonlySet<string> = new Set([
  'HKIDN',
  'HKVVB',
  'HKSYN',
  'HKSPA',
  'HKTAB',
  'HKSAL',
  'HKCAZ',
  'HKKAZ',
  'HKTAN',
  'HKEND',
]);
// No diagnostic properties or raw causes on serialized/public errors. Only this
// module can associate fixed markers with the exact error instance.
const diagnostics = new WeakMap<object, Diagnostic>();
export function fintsDiagnostic(error: unknown): Partial<Diagnostic> {
  const value =
    error && typeof error === 'object' ? diagnostics.get(error) : undefined;
  if (!value) return {};
  const copy = { ...value };
  if (value.bank_return_codes)
    copy.bank_return_codes = [...value.bank_return_codes];
  if (value.request_segments)
    copy.request_segments = [...value.request_segments];
  return copy;
}
function mark(
  error: Error,
  reason: FintsDiagnosticReason,
  origin: Diagnostic['adapter_origin'],
) {
  if (!diagnostics.has(error) && reasons.has(reason))
    diagnostics.set(error, { adapter_reason: reason, adapter_origin: origin });
  return error;
}
export class FintsError extends Error {
  constructor(readonly code: FintsErrorCode) {
    super(messages[code]);
    this.name = 'FintsError';
  }
}
export function fail(
  code: FintsErrorCode,
  reason?: FintsDiagnosticReason,
): never {
  const error = new FintsError(code);
  if (reason) mark(error, reason, 'adapter_guard');
  throw error;
}

/** Keep only validated numeric protocol codes and fixed request names. Never
 * accept answer objects, text, parameters, references or serialized messages. */
export function rejectBank(
  codes: readonly unknown[],
  requestSegments: readonly unknown[],
  reason: 'response_validate' | 'dialog_response' = 'response_validate',
): never {
  const error = new FintsError('fints_bank_rejected');
  if (reason !== 'response_validate' && reason !== 'dialog_response')
    throw error;
  const uniqueCodes = [
    ...new Set(
      codes.filter(
        (code): code is number =>
          typeof code === 'number' &&
          Number.isInteger(code) &&
          code >= 0 &&
          code <= 9999,
      ),
    ),
  ].sort((a, b) => b - a);
  diagnostics.set(error, {
    adapter_reason: reason,
    adapter_origin: 'adapter_guard',
    // Errors precede warnings/success codes, even in an overlong response.
    bank_return_codes: uniqueCodes.slice(0, 32),
    ...(uniqueCodes.length > 32
      ? { bank_return_codes_truncated: true as const }
      : {}),
    request_segments: [
      ...new Set(
        requestSegments.filter(
          (segment): segment is string =>
            typeof segment === 'string' &&
            diagnosticRequestSegments.has(segment),
        ),
      ),
    ],
  });
  throw error;
}

/** Public boundary errors never retain raw causes, request bodies or bank text. */
export function sanitizedError(
  error: unknown,
  reason: FintsDiagnosticReason = 'session_work',
): Error & { code: string } {
  if (error instanceof FintsError) {
    mark(error, reason, 'adapter_guard');
    return error;
  }
  if (
    error instanceof Error &&
    error.name === 'FintsTransportError' &&
    'code' in error &&
    typeof error.code === 'string' &&
    /^fints_[a-z_]+$/.test(error.code)
  ) {
    mark(error, reason, 'transport_error');
    return error as Error & { code: string };
  }
  const sanitized = new FintsError('fints_protocol_error');
  mark(sanitized, reason, 'unexpected_exception');
  return sanitized;
}

/** Identify the failing boundary without retaining or inspecting bank prose. */
export function diagnose<T>(reason: FintsDiagnosticReason, work: () => T): T {
  try {
    return work();
  } catch (error) {
    throw sanitizedError(error, reason);
  }
}
export async function diagnoseAsync<T>(
  reason: FintsDiagnosticReason,
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw sanitizedError(error, reason);
  }
}
