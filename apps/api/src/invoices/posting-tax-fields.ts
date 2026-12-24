import { BadRequestException } from '@nestjs/common';
import {
  TAX_MODEL_VERSION,
  taxRuleVersionFor,
  type TaxFields,
} from '../common/tax-cases';
import { euReverseChargeTaxFields } from './eu-reverse-charge';
import { smallBusinessTaxFields } from './small-business';

/** Internal components are not independent tax cases or zero-rate sales.
 * The rule version follows the posting's tax date. */
export function componentTaxFields(taxDate: string | null): TaxFields {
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
    tax_rule_version: taxRuleVersionFor({}, taxDate),
  };
}

/** Called only after the invoice's supported domestic, small business or EU
 * reverse-charge scope was validated. */
export function invoicePostingTaxFields(
  rate: number | undefined,
  seller: Record<string, unknown>,
  buyer: Record<string, unknown>,
  taxDate: string | null,
  taxRegime?: string | null,
): TaxFields {
  if (rate === undefined) return componentTaxFields(taxDate);
  if (taxRegime === 'reverse_charge_eu') {
    if (rate !== 0 || seller.country !== 'DE')
      throw new BadRequestException({ error: 'unsupported_invoice_tax_case' });
    return euReverseChargeTaxFields(buyer, componentTaxFields(taxDate));
  }
  if (taxRegime === 'small_business') {
    if (rate !== 0)
      throw new BadRequestException({ error: 'unsupported_invoice_tax_case' });
    return smallBusinessTaxFields(seller, componentTaxFields(taxDate));
  }
  if (
    ![7, 19].includes(rate) ||
    seller.country !== 'DE' ||
    (buyer.country != null && buyer.country !== '' && buyer.country !== 'DE')
  )
    throw new BadRequestException({ error: 'unsupported_invoice_tax_case' });
  return {
    ...componentTaxFields(taxDate),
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
