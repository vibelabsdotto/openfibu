import { ConflictException } from '@nestjs/common';
import {
  TAX_MODEL_VERSION,
  TAX_RULE_VERSION,
  NO_VAT_PURCHASE_RULE_VERSION,
  normalizeTaxFields,
} from '../common/tax-cases';
import { readTaxFields } from '../ustva/tax-source';

export const Z3_SCHEMA = 'vibeaccounting-gobd-z3/2';
export const TAX_BOOKING_COLUMNS = [
  'tax_category',
  'tax_subcase',
  'tax_rate_status',
  'tax_rate',
  'input_tax_deduction',
  'input_tax_deduction_percent',
  'input_tax_deduction_basis',
  'input_tax_deduction_reason',
  'tax_context',
  'tax_model_version',
  'tax_rule_version',
  'tax_source_booking_id',
] as const;

const incompatible = (details: Record<string, unknown>) => {
  throw new ConflictException({
    error: 'incompatible_tax_model',
    message:
      'Dieses Finanzpaket ist mit dem aktuellen Steuerfallmodell nicht kompatibel. Keine Umdeutung oder Teilwiederherstellung. Altpakete nur mit ihrer ursprünglichen Anwendung isoliert lesen.',
    expected_model: TAX_MODEL_VERSION,
    expected_rule: TAX_RULE_VERSION,
    ...details,
  });
};

/** Called before generating any replay statement or emitting a Z3 bundle.
 * Deliberately not a semantic posting gate: unresolved drafts must round-trip.
 */
export function assertTaxModelRows(rows: Record<string, unknown>[]): void {
  for (const row of rows) {
    const missing = TAX_BOOKING_COLUMNS.filter(
      (key) => !Object.hasOwn(row, key) || row[key] === undefined,
    );
    if (
      missing.length ||
      row.tax_model_version !== TAX_MODEL_VERSION ||
      ![TAX_RULE_VERSION, NO_VAT_PURCHASE_RULE_VERSION].includes(
        String(row.tax_rule_version),
      ) ||
      !['draft', 'posted', 'reversed'].includes(String(row.status))
    )
      incompatible({ booking_id: row.id, missing_columns: missing });
    try {
      normalizeTaxFields(readTaxFields(row));
    } catch {
      incompatible({
        booking_id: row.id,
        reason: 'invalid_persisted_tax_fields',
      });
    }
    if (
      (row.posting_kind === 'manual-tax') !==
      (row.tax_source_booking_id != null)
    )
      incompatible({
        booking_id: row.id,
        reason: 'invalid_tax_source_reference',
      });
  }
}

/** Metadata preflight works even for packages with no booking rows. */
export function assertTaxModelColumns(columns: string[]): void {
  const missing = TAX_BOOKING_COLUMNS.filter((key) => !columns.includes(key));
  if (missing.length) incompatible({ missing_columns: missing });
}
