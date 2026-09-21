import { sql } from 'drizzle-orm';
import type { TaxFields } from '../common/tax-cases';
import type { UstvaInput } from '../common/tax';

export function databaseText(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (
    typeof value === 'number' ||
    typeof value === 'bigint' ||
    typeof value === 'boolean'
  )
    return String(value);
  throw new TypeError('invalid_database_text');
}

/** Read persisted facts without writer defaults, reclassification or restamping.
 * Invalid values remain invalid so taxCaseIssues can report them before filters.
 */
export function readTaxFields(row: Record<string, unknown>): TaxFields {
  const text = (value: unknown) => (value == null ? null : databaseText(value));
  const decimal = (value: unknown) => {
    if (value == null) return null;
    if (typeof value === 'number') return value;
    return typeof value === 'string' && value.trim() !== ''
      ? Number(value)
      : NaN;
  };
  let context: unknown = row.tax_context;
  if (typeof context === 'string') {
    try {
      context = JSON.parse(context) as unknown;
    } catch {
      /* Preserve invalid input for the semantic gate. */
    }
  }
  return {
    tax_category: text(row.tax_category),
    tax_subcase: text(row.tax_subcase),
    tax_rate_status: databaseText(
      row.tax_rate_status,
    ) as TaxFields['tax_rate_status'],
    tax_rate: decimal(row.tax_rate),
    input_tax_deduction: databaseText(
      row.input_tax_deduction,
    ) as TaxFields['input_tax_deduction'],
    input_tax_deduction_percent: decimal(row.input_tax_deduction_percent),
    input_tax_deduction_basis: text(row.input_tax_deduction_basis),
    input_tax_deduction_reason: text(row.input_tax_deduction_reason),
    tax_context: context as TaxFields['tax_context'],
    tax_model_version: databaseText(row.tax_model_version),
    tax_rule_version: databaseText(row.tax_rule_version),
  };
}

/** b is always the same-tenant booking alias. */
export const taxSourceColumns = sql`b.tax_category, b.tax_subcase, b.tax_rate_status, b.tax_rate,
  b.input_tax_deduction, b.input_tax_deduction_percent, b.input_tax_deduction_basis,
  b.input_tax_deduction_reason, b.tax_context, b.tax_model_version, b.tax_rule_version,
  b.tax_source_booking_id,
  case
    when b.posting_kind='manual-tax' then exists(select 1 from bookings source
      where source.tenant_id=b.tenant_id and source.id=b.tax_source_booking_id
        and booking_tax_components_valid(source))
    when b.posting_kind='manual' and b.tax_category in ('domestic-sale','domestic-purchase','rc-incoming-eu-service','rc-incoming-foreign-service')
      then booking_tax_components_valid(b)
    else null
  end as tax_components_valid`;

/** Technical asset provenance is derived from authoritative same-tenant links,
 * not supplied by a report caller or guessed from posting_kind.
 */
export const assetSourceColumns = sql`
  coalesce(
    (select d.asset_id from asset_depreciations d where d.tenant_id=b.tenant_id and d.booking_id=b.id),
    (select d.asset_id from asset_disposals d where d.tenant_id=b.tenant_id and b.id in (d.depreciation_booking_id,d.residual_booking_id))
  ) as asset_id,
  (select d.id from asset_disposals d where d.tenant_id=b.tenant_id and b.id in (d.depreciation_booking_id,d.residual_booking_id)) as asset_disposal_id`;

export function readTaxSource(row: Record<string, unknown>): UstvaInput {
  const money = (value: unknown) => {
    if (value == null || value === '')
      throw new RangeError('unsafe_money_amount');
    const amount = Number(value);
    if (!Number.isSafeInteger(amount))
      throw new RangeError('unsafe_money_amount');
    return amount;
  };
  const day = (value: unknown) =>
    value instanceof Date
      ? value.toISOString().slice(0, 10)
      : databaseText(value);
  const source = { ...row };
  if (source.invoice_service_payments == null)
    delete source.invoice_service_payments;
  else if (Array.isArray(source.invoice_service_payments))
    source.invoice_service_payments = source.invoice_service_payments.map(
      (payment: Record<string, unknown>) => readTaxSource(payment),
    );
  return {
    ...source,
    ...readTaxFields(row),
    id: String(row.id),
    posting_kind: databaseText(row.posting_kind),
    amount: money(row.amount),
    tax_amount: money(row.tax_amount),
    booking_date: day(row.booking_date),
    tax_date: row.tax_date == null ? null : day(row.tax_date),
    import_direction:
      row.import_direction == null ? undefined : Number(row.import_direction),
  };
}
