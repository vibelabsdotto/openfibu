import { BadRequestException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { normalizeTaxFields, type TaxFields } from '../common/tax-cases';

export const TAX_FIELD_NAMES = [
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
] as const;

/** Only these public facts are accepted. Versions are exclusively server stamps;
 * the rule version follows the effective tax date (tax_date, else booking_date). */
export function taxInput(
  dto: object,
  previous: Partial<TaxFields> | undefined,
  taxDate: string | null,
): TaxFields {
  const input: Record<string, unknown> = {};
  const body = dto as Record<string, unknown>;
  for (const name of TAX_FIELD_NAMES) {
    if (name === 'tax_model_version' || name === 'tax_rule_version') {
      if (Object.hasOwn(body, name))
        throw new BadRequestException({
          error: 'server_managed_tax_version',
          field: name,
        });
      continue;
    }
    if (body[name] !== undefined) input[name] = body[name];
  }
  if (typeof input.tax_rate === 'string') {
    if (!/^\d+(?:[.,]\d{1,2})?$/.test(input.tax_rate))
      throw new BadRequestException({ error: 'invalid_tax_rate' });
    input.tax_rate = Number(input.tax_rate.replace(',', '.'));
  }
  const fields = normalizeTaxFields(input, previous, taxDate);
  const { deduction_rounding, ...context } = fields.tax_context;
  void deduction_rounding;
  const share = fields.input_tax_deduction_percent;
  fields.tax_context =
    share !== null && share > 0 && share < 100
      ? { ...context, deduction_rounding: 'cent' }
      : context;
  return fields;
}

export function taxAssignments(fields: TaxFields) {
  return sql.join(
    TAX_FIELD_NAMES.map(
      (key) =>
        sql`${sql.identifier(key)} = ${key === 'tax_context' ? sql`${JSON.stringify(fields[key])}::jsonb` : sql`${fields[key]}`}`,
    ),
    sql`, `,
  );
}
export const taxInsertColumns = sql.join(
  TAX_FIELD_NAMES.map((key) => sql.identifier(key)),
  sql`, `,
);
export function taxInsertValues(fields: TaxFields) {
  return sql.join(
    TAX_FIELD_NAMES.map((key) =>
      key === 'tax_context'
        ? sql`${JSON.stringify(fields[key])}::jsonb`
        : sql`${fields[key]}`,
    ),
    sql`, `,
  );
}
