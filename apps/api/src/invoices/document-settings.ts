import { computeInvoiceAmounts, type InvoiceDiscount } from './invoice-math';
import {
  issue,
  record,
  nonblank,
  type FieldIssue,
  RequiredFieldsError,
} from './required-fields/errors';

import { serviceTimingField, type ServiceTiming } from './service-period';

export type Discount = InvoiceDiscount;
export interface Recipient {
  name?: string | null;
  street?: string | null;
  zip?: string | null;
  city?: string | null;
  country?: string | null;
  address_extra?: string | null;
}
export interface DocumentSettings {
  service_timing?: ServiceTiming | null;
  subject?: string | null;
  header_text?: string | null;
  footer_text?: string | null;
  currency?: 'EUR' | 'USD' | 'GBP' | 'CHF';
  language?: 'de' | 'en';
  payment_method?:
    | 'bank_transfer'
    | 'cash'
    | 'direct_debit'
    | 'paypal'
    | 'credit_card'
    | 'netting'
    | 'cheque';
  contact_person?: string | null;
  cost_center?: string | null;
  cash_discount?: { days: number; percent: string } | null;
  discount?: Discount | null;
  tax_regime?:
    | 'domestic'
    | 'domestic_exempt'
    | 'reverse_charge'
    | 'reverse_charge_eu'
    | 'intra_community'
    | 'export'
    | 'non_taxable_abroad'
    | 'small_business';
  /** The issuer states that the supply is made in Germany (§§ 3, 3a UStG).
   * Needed for a small business invoice to a customer abroad. */
  place_of_supply?: 'domestic';
  tax_exemption_reason?: string | null;
}
const defaults = {
  currency: 'EUR',
  language: 'de',
  payment_method: 'bank_transfer',
  tax_regime: 'domestic',
} as const;
const enums = {
  currency: ['EUR', 'USD', 'GBP', 'CHF'],
  language: ['de', 'en'],
  payment_method: [
    'bank_transfer',
    'cash',
    'direct_debit',
    'paypal',
    'credit_card',
    'netting',
    'cheque',
  ],
  tax_regime: [
    'domestic',
    'domestic_exempt',
    'reverse_charge',
    'reverse_charge_eu',
    'intra_community',
    'export',
    'non_taxable_abroad',
    'small_business',
  ],
  place_of_supply: ['domestic'],
};
const textLimits = {
  subject: 300,
  header_text: 10000,
  footer_text: 10000,
  contact_person: 200,
  cost_center: 200,
  tax_exemption_reason: 2000,
};
function unknownKeys(
  value: Record<string, unknown>,
  allowed: string[],
  path: string,
  issues: FieldIssue[],
) {
  for (const key of Object.keys(value))
    if (!allowed.includes(key))
      issues.push(issue(`${path}.${key}`, 'forbidden'));
}
export function optionalText(
  value: unknown,
  path: string,
  max: number,
  issues: FieldIssue[],
): string | null {
  if (value === undefined || value === null) return null;
  if (
    typeof value !== 'string' ||
    value.length > max ||
    (value !== '' && !nonblank(value, max))
  ) {
    issues.push(issue(path, 'invalid'));
    return null;
  }
  return value;
}
export function discountField(
  value: unknown,
  path: string,
  issues: FieldIssue[],
): Discount | null {
  if (value === undefined || value === null) return null;
  const object = record(value);
  if (!object) {
    issues.push(issue(path, 'invalid'));
    return null;
  }
  unknownKeys(object, ['kind', 'value'], path, issues);
  if (!['percent', 'amount'].includes(String(object.kind)))
    issues.push(issue(`${path}.kind`, 'invalid'));
  if (
    typeof object.value !== 'string' ||
    object.value.length > 32 ||
    !/^\d+(?:\.\d{1,4})?$/.test(object.value)
  )
    issues.push(issue(`${path}.value`, 'invalid'));
  else if (object.kind === 'percent' && Number(object.value) > 100)
    issues.push(issue(`${path}.value`, 'invalid'));
  return {
    kind: object.kind as Discount['kind'],
    value: object.value as string,
  };
}
export function documentSettingsField(
  value: unknown,
  issues: FieldIssue[],
): DocumentSettings | null {
  if (value === undefined || value === null) return null;
  const object = record(value),
    path = 'document_settings';
  if (!object) {
    issues.push(issue(path, 'invalid'));
    return null;
  }
  unknownKeys(
    object,
    [
      ...Object.keys(enums),
      ...Object.keys(textLimits),
      'discount',
      'cash_discount',
      'service_timing',
    ],
    path,
    issues,
  );
  const output: Record<string, unknown> = { ...defaults };
  for (const [key, choices] of Object.entries(enums)) {
    if (object[key] === undefined || object[key] === null) continue;
    if (typeof object[key] !== 'string' || !choices.includes(object[key]))
      issues.push(issue(`${path}.${key}`, 'unsupported'));
    else output[key] = object[key];
  }
  for (const [key, max] of Object.entries(textLimits))
    if (object[key] !== undefined)
      output[key] = optionalText(object[key], `${path}.${key}`, max, issues);
  output.discount = discountField(object.discount, `${path}.discount`, issues);
  if (object.service_timing !== undefined)
    output.service_timing = serviceTimingField(object.service_timing, issues);
  output.cash_discount = null;
  if (object.cash_discount !== undefined && object.cash_discount !== null) {
    const cash = record(object.cash_discount);
    if (!cash) issues.push(issue(`${path}.cash_discount`, 'invalid'));
    else {
      unknownKeys(cash, ['days', 'percent'], `${path}.cash_discount`, issues);
      if (
        typeof cash.days !== 'number' ||
        !Number.isSafeInteger(cash.days) ||
        cash.days < 0 ||
        cash.days > 3650
      )
        issues.push(issue(`${path}.cash_discount.days`, 'invalid'));
      const cashIssues: FieldIssue[] = [];
      discountField(
        { kind: 'percent', value: cash.percent },
        `${path}.cash_discount`,
        cashIssues,
      );
      issues.push(
        ...cashIssues.map((field) => ({
          ...field,
          path: field.path.replace(/\.value$/, '.percent'),
        })),
      );
      output.cash_discount = { days: cash.days, percent: cash.percent };
    }
  }
  if (
    output.tax_regime !== 'domestic' &&
    !nonblank(output.tax_exemption_reason, 2000)
  )
    issues.push(issue(`${path}.tax_exemption_reason`));
  return output;
}
export function recipientField(
  value: unknown,
  issues: FieldIssue[],
): Recipient | null {
  if (value === undefined || value === null) return null;
  const object = record(value);
  if (!object) {
    issues.push(issue('recipient', 'invalid'));
    return null;
  }
  unknownKeys(
    object,
    ['name', 'street', 'zip', 'city', 'country', 'address_extra'],
    'recipient',
    issues,
  );
  for (const key of ['name', 'street', 'zip', 'city', 'country'])
    optionalText(
      object[key],
      `recipient.${key}`,
      key === 'zip' ? 32 : 300,
      issues,
    );
  if (
    object.country != null &&
    object.country !== '' &&
    (typeof object.country !== 'string' || !/^[A-Z]{2}$/.test(object.country))
  )
    issues.push(issue('recipient.country', 'invalid'));
  if (object.address_extra !== undefined)
    optionalText(object.address_extra, 'recipient.address_extra', 300, issues);
  return { ...object };
}
/** Settings objects replace as a whole; omitted top-level values survive PUT. */
/**
 * Monthly services post per service and month from undiscounted item nets.
 * How a line or invoice discount spreads over months and advances is an open
 * business question, so the monthly route rejects any discount. One rule for
 * the finalization pre-check, the contract registration and the write-free
 * draft diagnosis (`monthly_service_issues`).
 */
export function monthlyServiceDiscountIssues(
  settings: { discount?: unknown } | null | undefined,
  items: { discount?: unknown }[],
): FieldIssue[] {
  const fields: FieldIssue[] = [];
  if (settings?.discount)
    fields.push(issue('document_settings.discount', 'unsupported', 'product'));
  items.forEach((item, index) => {
    if (item.discount)
      fields.push(issue(`items.${index}.discount`, 'unsupported', 'product'));
  });
  return fields;
}

export function assertEditorFinalization(
  header: {
    document_settings?: DocumentSettings | null;
    recipient?: Recipient | null;
  },
  items: {
    discount?: Discount | null;
    name?: string | null;
    tax_rate?: unknown;
  }[],
  format: 'pdf' | 'xrechnung' | 'zugferd',
  /** Finalization with `monthly_services`: the monthly route has no discounts. */
  monthlyServices = false,
): void {
  const fields: FieldIssue[] = monthlyServices
    ? monthlyServiceDiscountIssues(header.document_settings, items)
    : [];
  const settings = documentSettingsField(header.document_settings, fields);
  recipientField(header.recipient, fields);
  // Real limits: no FX ledger, no zero-rate line and no non-domestic tax
  // case except the EU reverse charge (eu-reverse-charge.ts) and the small
  // business (small-business.ts), which check their own facts.
  if (settings?.currency && settings.currency !== 'EUR')
    fields.push(issue('document_settings.currency', 'unsupported', 'format'));
  const taxFree = ['reverse_charge_eu', 'small_business'].includes(
    settings?.tax_regime ?? '',
  );
  if (settings?.tax_regime && settings.tax_regime !== 'domestic' && !taxFree)
    fields.push(issue('document_settings.tax_regime', 'unsupported', 'format'));
  items.forEach((item, index) => {
    if (
      item.tax_rate != null &&
      item.tax_rate !== '' &&
      (Number(item.tax_rate) === 0) !== taxFree
    )
      fields.push(issue(`items.${index}.tax_rate`, 'unsupported', 'format'));
  });
  // Line and document discounts, titles, texts, contact person, cost centre,
  // cash discount, address extra and language are mapped into ZUGFeRD and
  // XRechnung (e-invoice-content.ts). Payment means without the data the XML
  // needs stay blocked: cards (BG-18) everywhere, direct debit in ZUGFeRD and
  // XRechnung. The model has no mandate reference (BT-89) and no creditor ID
  // (BT-90), so the XML could not announce the debit (BR-DE-30/31, SEPA
  // pre-notification). Direct debit therefore stays PDF-only.
  if (format !== 'pdf') {
    const method = settings?.payment_method ?? 'bank_transfer';
    if (!['bank_transfer', 'cash'].includes(method))
      fields.push(
        issue('document_settings.payment_method', 'unsupported', 'format'),
      );
    const percent = settings?.cash_discount?.percent;
    if (
      format === 'xrechnung' &&
      typeof percent === 'string' &&
      (percent.split('.')[1] ?? '').replace(/0+$/, '').length > 2
    )
      fields.push(
        issue(
          'document_settings.cash_discount.percent',
          'unsupported',
          'format',
        ),
      );
  }
  if (fields.length) throw new RequiredFieldsError('finalization', fields);
}
export { computeInvoiceAmounts };
