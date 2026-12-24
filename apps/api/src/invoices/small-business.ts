import { BadRequestException } from '@nestjs/common';
import {
  SMALL_BUSINESS_LEGAL_BASIS,
  type TaxFields,
} from '../common/tax-cases';
import type { DocumentSettings } from './document-settings';

/** Reference to the exemption, § 34a Satz 1 Nr. 5 UStDV. */
export const SMALL_BUSINESS_STATEMENT =
  'Steuerfrei nach § 19 UStG (Kleinunternehmer).';

interface SmallBusinessSource {
  document_type?: string | null;
  document_settings?: {
    currency?: string | null;
    place_of_supply?: string | null;
  } | null;
  seller_snapshot: Record<string, unknown>;
  buyer_snapshot: Record<string, unknown>;
  gross_total?: number | string | null;
  pending_tax?: unknown;
}

/** Facts of an invoice under § 19 UStG. The exemption covers supplies made in
 * Germany only (§ 19 Abs. 1, § 1 Abs. 1 Nr. 1 UStG). A customer abroad
 * therefore needs the issuer's statement of the place of supply: a service to
 * a business abroad is made there (§ 3a Abs. 2 UStG) and stays closed. */
export function smallBusinessInvoiceIssues(
  source: SmallBusinessSource,
  items: { tax_rate?: unknown }[],
): { path: string; code: string; message: string }[] {
  const issues: { path: string; code: string; message: string }[] = [];
  const add = (path: string, code: string, message: string) =>
    issues.push({ path, code, message });
  const buyerCountry = source.buyer_snapshot.country;
  if (source.seller_snapshot.country !== 'DE')
    add(
      'seller_snapshot.country',
      'unsupported',
      'Die Kleinunternehmerrechnung setzt einen Sitz in Deutschland voraus.',
    );
  if (
    buyerCountry != null &&
    buyerCountry !== '' &&
    buyerCountry !== 'DE' &&
    source.document_settings?.place_of_supply !== 'domestic'
  )
    add(
      'document_settings.place_of_supply',
      'required',
      'Der Kunde sitzt im Ausland. § 19 UStG gilt nur für Leistungen, die in Deutschland ausgeführt werden. Bestätige den Leistungsort Deutschland (place_of_supply domestic). Dienstleistungen an Unternehmen im Ausland gehören nicht dazu (§ 3a Abs. 2 UStG).',
    );
  const currency = source.document_settings?.currency;
  if (currency != null && currency !== 'EUR')
    add(
      'document_settings.currency',
      'unsupported',
      'Kleinunternehmerrechnungen gibt es nur in Euro.',
    );
  if (source.pending_tax)
    add(
      'pending_tax',
      'unsupported',
      'Ohne Steuernummer kann eine Kleinunternehmerrechnung nicht ausgestellt werden.',
    );
  if (
    !Number.isSafeInteger(Number(source.gross_total)) ||
    Number(source.gross_total) <= 0
  )
    add(
      'gross_total',
      'invalid',
      'Der Rechnungsbetrag muss größer als null sein.',
    );
  items.forEach((item, index) => {
    if (
      item.tax_rate == null ||
      item.tax_rate === '' ||
      Number(item.tax_rate) !== 0
    )
      add(
        `items.${index}.tax_rate`,
        'conflict',
        'Als Kleinunternehmer steht auf jeder Position 0 %.',
      );
  });
  return issues;
}

export function assertSmallBusinessScope(
  source: SmallBusinessSource,
  items: { tax_rate?: unknown }[],
): void {
  const issues = smallBusinessInvoiceIssues(source, items);
  if (issues.length)
    throw new BadRequestException({
      error: 'small_business_invoice_requirements',
      message: issues.map((entry) => entry.message).join(' '),
      issues,
    });
}

/** The invoice freezes the profile it relies on in its seller snapshot, so
 * later payments keep the same facts after a change of the profile. */
export function smallBusinessTaxFields(
  seller: Record<string, unknown>,
  base: TaxFields,
): TaxFields {
  if (
    typeof seller.tax_profile_id !== 'string' ||
    typeof seller.tax_profile_valid_from !== 'string'
  )
    throw new BadRequestException({ error: 'small_business_profile_required' });
  return {
    ...base,
    tax_category: 'small-business-sale',
    tax_subcase: 'domestic',
    tax_context: {
      legal_basis: SMALL_BUSINESS_LEGAL_BASIS,
      tax_profile_id: seller.tax_profile_id,
      tax_profile_valid_from: seller.tax_profile_valid_from,
    },
  };
}

/** What a new document takes over from the company profile: the VAT method
 * and, for a small business without taxed lines, the exemption. */
export function withVatProfile<
  T extends {
    seller_snapshot: Record<string, unknown>;
    document_settings?: DocumentSettings | null;
    items: { tax_rate: string | null }[];
  },
>(
  fields: T,
  profile: { vat_status: string; vat_method: string } | undefined,
): T {
  if (!profile) return fields;
  const result = { ...fields };
  if (profile.vat_status === 'regular')
    result.seller_snapshot = {
      ...fields.seller_snapshot,
      tax_method: fields.seller_snapshot.tax_method ?? profile.vat_method,
    };
  if (profile.vat_status === 'small_business')
    result.document_settings = smallBusinessSettings(
      fields.document_settings,
      fields.items,
    );
  return result;
}

/** Another chosen tax regime or a taxed line stays as entered. */
export function smallBusinessSettings(
  settings: DocumentSettings | null | undefined,
  items: { tax_rate: string | null }[],
): DocumentSettings | null {
  if (
    !['domestic', 'small_business'].includes(
      settings?.tax_regime ?? 'domestic',
    ) ||
    items.some((item) => item.tax_rate !== null && Number(item.tax_rate) !== 0)
  )
    return settings ?? null;
  return {
    ...settings,
    tax_regime: 'small_business',
    tax_exemption_reason:
      settings?.tax_exemption_reason?.trim() || SMALL_BUSINESS_STATEMENT,
  };
}
