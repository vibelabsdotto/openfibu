import { extractXrechnungBt, scanXml } from '../documents/invoice-format';
import type { InvoiceShape } from './invoices.service';
import {
  SMALL_BUSINESS_STATEMENT,
  smallBusinessInvoiceIssues,
  smallBusinessSettings,
} from './small-business';
import { buildXrechnungXml } from './invoices.service';
import { buildZugferdXml } from './zugferd-format';

/** Rechnung nach § 19 UStG, § 34a UStDV. Rein rechnerisch, ohne Datenbank. */
const invoice = {
  id: '11111111-1111-4111-8111-111111111111',
  document_type: 'invoice',
  number: 'RE-2026-0001',
  status: 'final',
  seller_snapshot: {
    name: 'Erika Muster',
    street: 'Musterstraße 1',
    zip: '10115',
    city: 'Berlin',
    country: 'DE',
    tax_number: '30/123/45678',
    email: 'rechnung@example.org',
    phone: '+49 30 123456',
    iban: 'DE89370400440532013000',
  },
  buyer_snapshot: {
    name: 'Kunde',
    street: 'Nebenweg 2',
    zip: '20095',
    city: 'Hamburg',
    country: 'DE',
  },
  issue_date: '2026-12-01',
  due_date: '2026-12-15',
  delivery_date: '2026-12-01',
  document_settings: {
    tax_regime: 'small_business',
    tax_exemption_reason: SMALL_BUSINESS_STATEMENT,
  },
  notes: '',
  net_total: 1000000,
  tax_total: 0,
  gross_total: 1000000,
  paid_sum: 0,
  items: [
    {
      id: '22222222-2222-4222-8222-222222222222',
      position: 1,
      name: 'Beratung',
      description: 'Beratung',
      quantity: '1',
      unit: 'Stk',
      net_price: 1000000,
      tax_rate: '0',
    },
  ],
} as unknown as InvoiceShape;

describe('small business invoice', () => {
  it('writes category E with the reason and no tax into ZUGFeRD', () => {
    const xml = buildZugferdXml(invoice);
    expect(xml).toContain(
      `<ram:ExemptionReason>${SMALL_BUSINESS_STATEMENT}</ram:ExemptionReason>`,
    );
    expect(xml).toContain('<ram:CategoryCode>E</ram:CategoryCode>');
    expect(xml).not.toContain('<ram:CategoryCode>S</ram:CategoryCode>');
  });

  it('refuses taxed lines, customers abroad and a missing tax number', () => {
    const paths = smallBusinessInvoiceIssues(
      {
        ...invoice,
        buyer_snapshot: { country: 'AT' },
        pending_tax: {},
      },
      [{ tax_rate: '19' }],
    ).map((i) => i.path);
    expect(paths).toEqual([
      'document_settings.place_of_supply',
      'pending_tax',
      'items.0.tax_rate',
    ]);
  });

  it('writes category E into XRechnung and takes a customer abroad only with the stated place', () => {
    const abroad = (place_of_supply?: 'domestic') =>
      buildXrechnungXml({
        ...invoice,
        buyer_snapshot: {
          ...invoice.buyer_snapshot,
          country: 'AT',
          email: 'kunde@example.org',
          buyer_reference: 'R-1',
        },
        document_settings: { ...invoice.document_settings, place_of_supply },
      });
    const xml = abroad('domestic');
    // Read back as an uploaded document: BT-1, not an ID of the CII context.
    expect(extractXrechnungBt(scanXml(xml))?.number).toBe(invoice.number);
    expect(xml).toContain(
      `<ram:TypeCode>VAT</ram:TypeCode>\n      <ram:ExemptionReason>${SMALL_BUSINESS_STATEMENT}</ram:ExemptionReason>`,
    );
    expect(xml).not.toContain('<ram:CategoryCode>S</ram:CategoryCode>');
    expect(xml).toContain('<ram:CountryID>AT</ram:CountryID>');
    expect(() => abroad()).toThrow();
  });

  it('presets the exemption only where nothing else was chosen', () => {
    expect(smallBusinessSettings(null, [{ tax_rate: '0' }])).toEqual({
      tax_regime: 'small_business',
      tax_exemption_reason: SMALL_BUSINESS_STATEMENT,
    });
    expect(smallBusinessSettings(null, [{ tax_rate: '19' }])).toBeNull();
    const abroad = {
      tax_regime: 'reverse_charge_eu' as const,
      tax_exemption_reason: 'x',
    };
    expect(smallBusinessSettings(abroad, [{ tax_rate: '0' }])).toBe(abroad);
  });
});
