import { BadRequestException } from '@nestjs/common';
import {
  TAX_MODEL_VERSION,
  TAX_RULE_VERSION,
  type TaxFields,
} from '../common/tax-cases';

/** Internal components are not independent tax cases or zero-rate sales. */
export function componentTaxFields(): TaxFields {
  return {
    tax_category: null,
    tax_subcase: null,
    tax_rate_status: 'not-applicable',
    tax_rate: null,
    input_tax_deduction: 'not-applicable',
    input_tax_deduction_percent: null,
    input_tax_deduction_basis: null,
    input_tax_deduction_reason: null,
    tax_context: {},
    tax_model_version: TAX_MODEL_VERSION,
    tax_rule_version: TAX_RULE_VERSION,
  };
}

/** Called only after the invoice's supported domestic scope was validated. */
export function invoicePostingTaxFields(
  rate: number | undefined,
  seller: Record<string, unknown>,
  buyer: Record<string, unknown>,
): TaxFields {
  if (rate === undefined) return componentTaxFields();
  if (
    ![7, 19].includes(rate) ||
    seller.country !== 'DE' ||
    (buyer.country != null && buyer.country !== '' && buyer.country !== 'DE')
  )
    throw new BadRequestException({ error: 'unsupported_invoice_tax_case' });
  return {
    ...componentTaxFields(),
    tax_category: 'domestic-sale',
    tax_rate_status: 'known',
    tax_rate: rate,
    tax_context: {
      supplier_country: 'DE',
      tax_country: 'DE',
      reporting_scheme: 'ustva',
      ...(buyer.country === 'DE' ? { customer_country: 'DE' } : {}),
    },
  };
}
